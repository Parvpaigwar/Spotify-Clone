"""Songs, likes and local playlists in the ORM (≈ SimpMusic SongRepository / LocalPlaylistRepository).
Songs are a shared catalog; likes and playlists always belong to one user (`user` argument)."""

import base64
import binascii
import re

from django.db import transaction
from django.utils import timezone

from common import media_store
from common.skulls import SKULL_SET, random_skull
from common.text import best_thumbnail
from domain.interfaces import UpstreamError
from domain.models import Track
from ytmusic.models import Album, LikedSong, LocalPlaylist, LocalPlaylistItem, Song

from .writer import background


def _song_fields(t: Track) -> dict:
    fields = {
        "title": t.title[:500],
        "artists": [{"name": a.name, "browseId": a.browse_id} for a in t.artists],
        "thumbnail": best_thumbnail(t.thumbnails),
        "is_live": t.is_live,
    }
    if t.duration_s:
        fields["duration_s"] = t.duration_s
    if t.video_type:
        fields["video_type"] = t.video_type.value
    return fields


def remember_tracks(tracks: list[Track]) -> None:
    """Upsert songs column by column ("ignore on conflict, then update specific columns"): likes stay intact.
    Done on the background writer: browsing must never wait for (or fail on) these writes."""
    tracks = list(tracks)
    if tracks:
        background(lambda: _remember(tracks))


@transaction.atomic
def _remember(tracks: list[Track]) -> None:
    for t in tracks:
        if not t.video_id or not t.title:
            continue
        fields = _song_fields(t)
        if t.album and t.album.browse_id:
            album, _ = Album.objects.get_or_create(browse_id=t.album.browse_id, defaults={"title": t.album.name[:500]})
            fields["album"] = album
        Song.objects.update_or_create(video_id=t.video_id, defaults=fields)


def upsert_song_json(data: dict) -> Song:
    """A track as the frontend sends it (camelCase track JSON)."""
    video_id = data.get("videoId")
    defaults = {
        "title": (data.get("title") or video_id)[:500],
        "artists": data.get("artists") or [],
        "thumbnail": (data.get("thumbnails") or [""])[-1] if isinstance(data.get("thumbnails"), list) else data.get("thumbnail", ""),
    }
    if data.get("durationS"):
        defaults["duration_s"] = int(data["durationS"])
    song, _ = Song.objects.update_or_create(video_id=video_id, defaults=defaults)
    return song


def song_json(s: Song, liked: bool = False) -> dict:
    return {
        "videoId": s.video_id,
        "title": s.title,
        "artists": s.artists,
        "album": {"name": s.album.title, "browseId": s.album.browse_id} if s.album_id else None,
        "durationS": s.duration_s,
        "thumbnails": [s.thumbnail] if s.thumbnail else [],
        "videoType": s.video_type or None,
        "isLive": s.is_live,
        "liked": liked,
    }


def liked(user) -> list[dict]:
    likes = LikedSong.objects.filter(user=user).select_related("song", "song__album").order_by("-liked_at", "-id")
    return [song_json(like.song, liked=True) for like in likes]


def liked_ids(user, video_ids) -> set:
    return set(LikedSong.objects.filter(user=user, song_id__in=list(video_ids)).values_list("song_id", flat=True))


def set_liked(user, video_id: str, value: bool, track: dict | None = None) -> None:
    if not value:
        LikedSong.objects.filter(user=user, song_id=video_id).delete()
        return
    song = upsert_song_json({**(track or {}), "videoId": video_id}) if track else Song.objects.filter(video_id=video_id).first()
    if song is None:
        song = Song.objects.create(video_id=video_id, title=video_id)
    LikedSong.objects.get_or_create(user=user, song=song)


def playlists(user) -> list[dict]:
    return [playlist_json(p, with_items=False) for p in LocalPlaylist.objects.filter(user=user).order_by("-created_at")]


MAX_IMAGE_BYTES = 400 * 1024
_DATA_URL = re.compile(r"data:image/(jpeg|png|webp);base64,([A-Za-z0-9+/=\s]+)", re.S)
_MAGIC = {"jpeg": (b"\xff\xd8\xff",), "png": (b"\x89PNG\r\n\x1a\n",), "webp": (b"RIFF",)}


def clean_image(value) -> str:
    """A playlist cover from a request: None/"" -> a random skull; a "/theme/..." path must be in the skull list;
    a data:image/(jpeg|png|webp);base64 URL must decode to a real image of at most 400 KB; an https URL is accepted
    only when it is one of Marrow's own Cloudinary pictures (common.media_store, "marrow/..."), never another host.
    Validation only: `store_image` then moves a data URL to Cloudinary (when configured)."""
    if value is None or value == "":
        return random_skull()
    if not isinstance(value, str):
        raise UpstreamError("BAD_REQUEST", "image must be a string", status=400, source="marrow")
    if value.startswith("/theme/"):
        if value not in SKULL_SET:
            raise UpstreamError("BAD_REQUEST", "Unknown cover", status=400, source="marrow")
        return value
    if value.startswith("https://"):
        if not media_store.is_own_url(value):
            raise UpstreamError("BAD_REQUEST", "image must be a skull path, a data URL or a Marrow picture", status=400, source="marrow")
        return value
    if len(value) > MAX_IMAGE_BYTES * 4 // 3 + 4096:  # too big before decoding anything
        raise UpstreamError("PAYLOAD_TOO_LARGE", "Cover image must be at most 400 KB", status=413, source="marrow")
    m = _DATA_URL.fullmatch(value)
    if not m:
        raise UpstreamError("BAD_REQUEST", "image must be a skull path or a JPEG/PNG/WebP data URL", status=400, source="marrow")
    try:
        raw = base64.b64decode(re.sub(r"\s", "", m.group(2)), validate=True)
    except (binascii.Error, ValueError):
        raise UpstreamError("BAD_REQUEST", "Cover image is not valid base64", status=400, source="marrow") from None
    if len(raw) > MAX_IMAGE_BYTES:
        raise UpstreamError("PAYLOAD_TOO_LARGE", "Cover image must be at most 400 KB", status=413, source="marrow")
    if not raw.startswith(_MAGIC[m.group(1)]) or (m.group(1) == "webp" and raw[8:12] != b"WEBP"):
        raise UpstreamError("BAD_REQUEST", "Cover image is not a valid image", status=400, source="marrow")
    return "data:image/%s;base64,%s" % (m.group(1), base64.b64encode(raw).decode())


# ---------- pictures on Cloudinary (common/media_store.py) ----------
# Avatars: marrow/avatars/<user id>; playlist covers: marrow/covers/<user id>/<playlist id>. The DB keeps only the URL.
# Not configured (tests, local dev without keys) -> data URLs stay in the DB exactly as before.
def avatar_prefix(user_id) -> str:
    return f"marrow/avatars/{user_id}"


def cover_prefix(user_id) -> str:
    return f"marrow/covers/{user_id}"


def owns_image(url: str, prefix: str) -> bool:
    """`url` is our Cloudinary picture stored at `prefix` itself or inside the folder `prefix/` (an avatar
    "marrow/avatars/5" is not "marrow/avatars/51")."""
    if not media_store.is_own_url(url):
        return False
    pid = media_store.public_id_of(url) or ""
    return pid == prefix or pid.startswith(prefix + "/")


def data_url_bytes(value: str) -> bytes | None:
    m = _DATA_URL.fullmatch(value or "")
    return base64.b64decode(re.sub(r"\s", "", m.group(2))) if m else None


def store_image(value: str, prefix: str, name: str | None = None) -> str:
    """`value` already went through clean_image. When Cloudinary is configured: a data URL is uploaded to
    "<prefix>/<name>" (or "<prefix>" itself when name is None), and another listener's Marrow picture (a saved copy
    of a shared playlist) is copied there, so deleting theirs never breaks ours. Returns what to store."""
    if not media_store.is_configured():
        return value
    folder, public_id = (prefix.rsplit("/", 1) if name is None else (prefix, name))
    if value.startswith("data:"):
        return media_store.upload_image(data_url_bytes(value), folder, public_id) or value
    if value.startswith("https://") and not owns_image(value, prefix if name is None else f"{prefix}/{name}"):
        try:
            return media_store.upload_image(value, folder, public_id) or value
        except UpstreamError:  # the original stays usable; the copy just points at it
            return value
    return value


def release_image(old: str, new: str, prefix: str) -> None:
    """Delete the replaced / removed picture `old` from Cloudinary, but only when it was this owner's (under
    `prefix`) and the new value is not the same picture (an overwrite keeps the public id)."""
    if not old or old == new or not owns_image(old, prefix):
        return
    if new and media_store.public_id_of(old) == media_store.public_id_of(new):
        return
    transaction.on_commit(lambda: media_store.delete_image(old))


def set_cover(p: LocalPlaylist, value) -> None:
    """New cover for one of the user's playlists (null/"" -> a new random skull); the old upload is deleted."""
    old = p.image
    p.image = store_image(clean_image(value), cover_prefix(p.user_id), str(p.id))
    p.save(update_fields=["image"])
    release_image(old, p.image, cover_prefix(p.user_id))


def delete_playlist(p: LocalPlaylist) -> None:
    old = p.image
    p.delete()
    release_image(old, "", cover_prefix(p.user_id))


def create_playlist(user, title: str, image=None) -> LocalPlaylist:
    title = (title or "").strip() or f"My Playlist #{LocalPlaylist.objects.filter(user=user).count() + 1}"
    p = LocalPlaylist.objects.create(user=user, title=title[:255], image=clean_image(image))
    _upload_new_cover(p)
    return p


def _upload_new_cover(p: LocalPlaylist) -> None:
    """A just-created playlist's data URL / borrowed picture -> its own Cloudinary cover (needs the id first).
    Upload failed -> the playlist is removed again and the 502 goes to the client."""
    if not media_store.is_configured() or not p.image.startswith(("data:", "https://")):
        return
    try:
        url = store_image(p.image, cover_prefix(p.user_id), str(p.id))
    except UpstreamError:
        p.delete()
        raise
    if url != p.image:
        p.image = url
        p.save(update_fields=["image"])


def playlist_json(p: LocalPlaylist, with_items=True) -> dict:
    items = list(p.items.select_related("song", "song__album")) if with_items else None
    data = {"id": p.id, "title": p.title, "image": p.image, "createdAt": p.created_at, "count": p.items.count(),
            "starter": p.starter_key or None}  # "graveyard-shift", ... = given at email verification
    if with_items:
        mine = liked_ids(p.user_id, [i.song_id for i in items])
        data["tracks"] = [song_json(i.song, liked=i.song_id in mine) for i in items]
    first = p.items.select_related("song").first()
    data["thumbnail"] = first.song.thumbnail if first else ""
    return data


@transaction.atomic
def add_to_playlist(p: LocalPlaylist, tracks: list[dict]) -> int:
    """Append tracks (track JSON or known videoIds); duplicates are skipped. Returns how many were added."""
    added = 0
    pos = (p.items.order_by("-position").values_list("position", flat=True).first() or 0) + 1
    existing = set(p.items.values_list("song_id", flat=True))
    for t in tracks:
        song = upsert_song_json(t) if isinstance(t, dict) else Song.objects.get(video_id=t)
        if song.video_id in existing:
            continue
        LocalPlaylistItem.objects.create(playlist=p, song=song, position=pos)
        existing.add(song.video_id)
        pos += 1
        added += 1
    return added


@transaction.atomic
def import_playlists(user, playlists_in: list[dict], max_playlists: int = 500, max_tracks: int = 10_000) -> dict:
    """Create the user's playlists in one transaction. Tracks without a videoId, duplicates inside a playlist
    and anything past the caps are counted in `skipped`."""
    created, skipped, budget = [], 0, max_tracks
    # validate every cover first so a bad one fails the whole import before anything is written
    dicts = [p for p in playlists_in if isinstance(p, dict)]
    images = [clean_image(p.get("image")) for p in dicts[:max_playlists]]
    for i, pl in enumerate(dicts):
        tracks = pl.get("tracks") if isinstance(pl.get("tracks"), list) else []
        if i >= max_playlists:
            skipped += len(tracks)
            continue
        valid = [t for t in tracks if isinstance(t, dict) and isinstance(t.get("videoId"), str) and 0 < len(t["videoId"]) <= 16]
        skipped += len(tracks) - len(valid)
        if len(valid) > budget:
            skipped += len(valid) - budget
            valid = valid[:budget]
        budget -= len(valid)
        p = LocalPlaylist.objects.create(user=user, title=(str(pl.get("title") or "").strip() or "Imported playlist")[:255],
                                         image=images[i])
        _upload_new_cover(p)
        added = add_to_playlist(p, valid)
        skipped += len(valid) - added
        created.append({"id": p.id, "title": p.title, "count": added})
    return {"created": created, "skipped": skipped}


@transaction.atomic
def reorder_playlist(p: LocalPlaylist, video_ids) -> None:
    """New order for a playlist: `video_ids` must be exactly the playlist's current videoIds, in any order."""
    items = {i.song_id: i for i in LocalPlaylistItem.objects.select_for_update().filter(playlist=p)}
    if (not isinstance(video_ids, list) or not all(isinstance(v, str) for v in video_ids)
            or len(video_ids) != len(items) or set(video_ids) != set(items)):
        raise UpstreamError("BAD_REQUEST", "videoIds must list every song of the playlist exactly once", status=400, source="marrow")
    for pos, vid in enumerate(video_ids, start=1):
        item = items[vid]
        if item.position != pos:
            item.position = pos
            item.save(update_fields=["position"])
