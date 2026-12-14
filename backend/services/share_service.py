"""Share a playlist by link (`/listen/p/<token>` on the website, `ytmusic.ShareLink`).

- Your own playlist: `ensure_playlist_link` gives it one stable, unguessable token (created on the first share,
  the same one afterwards). The link always shows the playlist as it is now.
- A list Marrow builds (made-for-you mixes) or a catalog playlist: `snapshot_link` stores what the owner sees
  (title, cover, track JSON) under a token that stays the same for that source; sharing again refreshes it.
- `read(token, viewer)` = what the link shows: name, cover, owner, songs (the app's track JSON). Anyone with the
  token may read it (the app still asks for a login before anything plays).
- `save_copy(token, viewer)` = "Save to your library": a normal playlist of the viewer's own.
"""

import re
import secrets

from django.db import IntegrityError, transaction

from domain.interfaces import UpstreamError
from ytmusic.models import LocalPlaylist, ShareLink

from . import library_service

MAX_SNAPSHOT_TRACKS = 500
_THEME_PATH = re.compile(r"/theme/[A-Za-z0-9_./-]{1,200}")
_SOURCE = re.compile(r"[A-Za-z0-9_:.\-]{1,96}")


def _bad(message: str, status: int = 400, code: str = "BAD_REQUEST") -> UpstreamError:
    return UpstreamError(code, message, status=status, source="marrow")


def new_token() -> str:
    return secrets.token_urlsafe(16)  # 22 chars, 128 bits


def link_json(link: ShareLink) -> dict:
    return {"token": link.token, "path": f"/p/{link.token}"}


def ensure_playlist_link(p: LocalPlaylist) -> ShareLink:
    link = ShareLink.objects.filter(playlist=p).first()
    if link:
        return link
    try:
        with transaction.atomic():
            return ShareLink.objects.create(token=new_token(), user_id=p.user_id, playlist=p)
    except IntegrityError:  # shared twice at the same moment: keep the first token
        return ShareLink.objects.get(playlist=p)


def _clean_track(t) -> dict | None:
    if not isinstance(t, dict):
        return None
    vid = t.get("videoId")
    if not isinstance(vid, str) or not 0 < len(vid) <= 16:
        return None
    artists = [{"name": str(a.get("name") or "")[:200], "browseId": a.get("browseId") if isinstance(a.get("browseId"), str) else None}
               for a in (t.get("artists") or []) if isinstance(a, dict)][:10]
    album = t.get("album") if isinstance(t.get("album"), dict) else None
    thumbs = [x for x in (t.get("thumbnails") or []) if isinstance(x, str) and len(x) <= 1000][-1:]
    dur = t.get("durationS")
    return {
        "videoId": vid,
        "title": str(t.get("title") or vid)[:500],
        "artists": artists,
        "album": {"name": str(album.get("name") or "")[:500], "browseId": album.get("browseId") if isinstance(album.get("browseId"), str) else None} if album else None,
        "durationS": int(dur) if isinstance(dur, (int, float)) and 0 < dur < 86_400 else None,
        "thumbnails": thumbs,
        "videoType": t.get("videoType") if isinstance(t.get("videoType"), str) else None,
    }


def _clean_snapshot_image(value) -> str:
    """A mix's own art ("/theme/..."), a catalog cover (https URL) or a playlist cover (skull / data URL)."""
    if not value:
        return ""
    if not isinstance(value, str):
        raise _bad("image must be a string")
    if _THEME_PATH.fullmatch(value) and ".." not in value:
        return value
    if value.startswith("https://") and len(value) <= 1000:
        return value
    raise _bad("image must be a /theme/ path or an https URL")


def snapshot_link(user, body: dict) -> ShareLink:
    source = body.get("source")
    if not isinstance(source, str) or not _SOURCE.fullmatch(source):
        raise _bad("source is required (e.g. mix:daily-mix)")
    title = str(body.get("title") or "").strip()[:255]
    if not title:
        raise _bad("title is required")
    raw = body.get("tracks")
    if not isinstance(raw, list) or not raw:
        raise _bad("tracks must be a non-empty list")
    tracks, seen = [], set()
    for t in raw[:MAX_SNAPSHOT_TRACKS]:
        c = _clean_track(t)
        if c and c["videoId"] not in seen:
            seen.add(c["videoId"])
            tracks.append(c)
    if not tracks:
        raise _bad("no track has a videoId")
    image = _clean_snapshot_image(body.get("image"))
    fields = {"title": title, "image": image, "tracks": tracks}
    link = ShareLink.objects.filter(user=user, source=source).first()
    if link:
        for k, v in fields.items():
            setattr(link, k, v)
        link.save(update_fields=[*fields, "updated_at"])
        return link
    try:
        with transaction.atomic():
            return ShareLink.objects.create(token=new_token(), user=user, source=source, **fields)
    except IntegrityError:
        link = ShareLink.objects.get(user=user, source=source)
        ShareLink.objects.filter(pk=link.pk).update(**fields)
        return link


def owner_json(user) -> dict:
    return {"username": user.username, "displayName": getattr(user, "display_name", "") or user.username,
            "avatar": getattr(user, "avatar", "") or None}


def _get(token: str) -> ShareLink:
    link = (ShareLink.objects.select_related("user", "playlist").filter(token=token).first()
            if isinstance(token, str) and 0 < len(token) <= 32 else None)
    if link is None:
        raise _bad("This link doesn't lead anywhere (the playlist was deleted or the link is wrong)", 404, "NOT_FOUND")
    return link


def read(token: str, viewer=None) -> dict:
    link = _get(token)
    if link.playlist_id:
        p = link.playlist
        items = list(p.items.select_related("song", "song__album"))
        tracks = [library_service.song_json(i.song) for i in items]
        title, image, kind = p.title, p.image, "playlist"
    else:
        tracks = [{**t, "liked": False, "isLive": False} for t in link.tracks]
        title, image, kind = link.title, link.image, "snapshot"
    if viewer is not None and tracks:
        mine = library_service.liked_ids(viewer, [t["videoId"] for t in tracks])
        for t in tracks:
            t["liked"] = t["videoId"] in mine
    first_thumb = next((t["thumbnails"][-1] for t in tracks if t.get("thumbnails")), "")
    return {
        "token": link.token,
        "kind": kind,  # "playlist" = live, "snapshot" = a mix / catalog list as it was when shared
        "source": link.source or None,
        "title": title,
        "image": image,
        "thumbnail": first_thumb,
        "owner": owner_json(link.user),
        "isOwner": viewer is not None and viewer.id == link.user_id,
        "count": len(tracks),
        "updatedAt": link.updated_at,
        "tracks": tracks,
    }


def save_copy(token: str, viewer) -> LocalPlaylist:
    data = read(token, viewer)
    try:
        image = library_service.clean_image(data["image"]) if data["image"] else None
    except UpstreamError:  # a mix's art or a catalog cover: the copy gets a skull of its own
        image = None
    with transaction.atomic():
        p = library_service.create_playlist(viewer, data["title"], image)
        library_service.add_to_playlist(p, data["tracks"])
    from . import push_triggers  # push to the owner: "<name> saved your playlist"
    push_triggers.on_playlist_saved(_get(token), viewer)
    return p
