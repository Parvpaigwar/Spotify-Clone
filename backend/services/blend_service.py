"""Bone Blend: one shared playlist built from the tastes of up to 10 Marrow users (Spotify Blend's idea).

Listening data used per member (all already stored by the app, nothing new is collected):
  liked songs (ytmusic.LikedSong)                      → 3 points per song
  plays in the last 90 days (ytmusic.PlaybackEvent)    → 1 point per play, at most 10 per song
  songs in the member's own playlists (LocalPlaylistItem) → 1 point per song
A member's **top songs** = their songs by points (top 50), their **top artists** = points summed per first artist
(case-insensitive, top 20).

Taste match (documented in backend/README.md):
  overlap(X, Y) = |X ∩ Y| / min(|X|, |Y|)   (0 when either set is empty; the overlap coefficient, so a listener
                                            with a small library isn't punished for it)
  pair(a, b)    = round(100 × (0.6 × overlap(top artists) + 0.4 × overlap(top songs)))
  member score  = the average of that member's pair scores with every other member
  group score   = the average over all pairs (for 2 members it is simply the pair score)

The playlist (~50 songs, rebuilt once a day or when someone joins / leaves):
  1. songs that 2+ members have, most members first, then by summed points: these are the songs that connect;
  2. then the members take turns (round robin, the order rotates with the day), each giving their next best song,
     songs by an artist another member also listens to first. Each member's candidates are their top 30, shuffled
     with a seed of the blend + the day, so tomorrow's blend is a different dig.
Each track carries `from`: the user ids whose taste it came from (for 1. every member who has it).
"""

import random
import secrets
from collections import defaultdict
from datetime import timedelta
from itertools import combinations

from django.db import IntegrityError, transaction
from django.db.models import Count
from django.utils import timezone

from domain.interfaces import UpstreamError
from ytmusic.models import Blend, BlendMember, LikedSong, LocalPlaylistItem, PlaybackEvent, Song

from . import library_service
from .auth_service import GUEST_USERNAME
from .share_service import owner_json

SIZE = 50
TOP_SONGS = 50
TOP_ARTISTS = 20
CANDIDATES = 30
PLAY_DAYS = 90
LIKE_POINTS, PLAY_POINTS, PLAY_CAP, PLAYLIST_POINTS = 3, 1, 10, 1


def _bad(message: str, status: int = 400, code: str = "BAD_REQUEST") -> UpstreamError:
    return UpstreamError(code, message, status=status, source="marrow")


def _require_account(user) -> None:
    if user.username.lower() == GUEST_USERNAME:
        raise _bad("Log in to blend tastes with friends", 403, "LOGIN_REQUIRED")


# ---------- taste ----------
def song_points(user) -> dict[str, float]:
    points: dict[str, float] = defaultdict(float)
    for vid in LikedSong.objects.filter(user=user).values_list("song_id", flat=True):
        points[vid] += LIKE_POINTS
    since = timezone.now() - timedelta(days=PLAY_DAYS)
    for row in PlaybackEvent.objects.filter(user=user, started_at__gte=since).values("song_id").annotate(n=Count("id")):
        points[row["song_id"]] += PLAY_POINTS * min(row["n"], PLAY_CAP)
    for vid in set(LocalPlaylistItem.objects.filter(playlist__user=user).values_list("song_id", flat=True)):
        points[vid] += PLAYLIST_POINTS
    return dict(points)


def _first_artist(song: Song) -> str:
    for a in song.artists or []:
        name = (a.get("name") or "").strip().lower() if isinstance(a, dict) else ""
        if name:
            return name
    return ""


class Taste:
    def __init__(self, user, points: dict[str, float], songs: dict[str, Song]):
        self.user = user
        self.points = points
        ranked = sorted(self.points.items(), key=lambda kv: (-kv[1], kv[0]))
        self.ranked = [vid for vid, _ in ranked]
        self.top_songs = set(self.ranked[:TOP_SONGS])
        artists: dict[str, float] = defaultdict(float)
        for vid, pts in self.points.items():
            s = songs.get(vid)
            if s is not None and _first_artist(s):
                artists[_first_artist(s)] += pts
        self.artist_points = dict(artists)
        self.top_artists = {a for a, _ in sorted(artists.items(), key=lambda kv: (-kv[1], kv[0]))[:TOP_ARTISTS]}


def _tastes(users) -> tuple[list[Taste], dict[str, Song]]:
    raw = [song_points(u) for u in users]
    vids = set().union(*raw) if raw else set()
    songs = {s.video_id: s for s in Song.objects.filter(video_id__in=vids)}
    return [Taste(u, pts, songs) for u, pts in zip(users, raw)], songs


def overlap(x: set, y: set) -> float:
    return len(x & y) / min(len(x), len(y)) if x and y else 0.0


def pair_score(a: Taste, b: Taste) -> int:
    return round(100 * (0.6 * overlap(a.top_artists, b.top_artists) + 0.4 * overlap(a.top_songs, b.top_songs)))


def match(tastes: list[Taste]) -> dict:
    """{"group": int|None, "members": {user id: int|None}, "pair": int|None (2 members only)}."""
    if len(tastes) < 2:
        return {"group": None, "pair": None, "members": {t.user.id: None for t in tastes}}
    pairs = {(a.user.id, b.user.id): pair_score(a, b) for a, b in combinations(tastes, 2)}
    members = {}
    for t in tastes:
        mine = [s for (x, y), s in pairs.items() if t.user.id in (x, y)]
        members[t.user.id] = round(sum(mine) / len(mine))
    group = round(sum(pairs.values()) / len(pairs))
    return {"group": group, "pair": group if len(tastes) == 2 else None, "members": members}


# ---------- the playlist ----------
def build(tastes: list[Taste], songs: dict[str, Song], seed: str, size: int = SIZE) -> list[dict]:
    have = defaultdict(list)  # videoId → user ids that have it
    total = defaultdict(float)
    for t in tastes:
        for vid, pts in t.points.items():
            if vid in songs:
                have[vid].append(t.user.id)
                total[vid] += pts
    out, used = [], set()
    shared = sorted((v for v, who in have.items() if len(who) >= 2), key=lambda v: (-len(have[v]), -total[v], v))
    for vid in shared[:size]:
        out.append({"v": vid, "by": have[vid]})
        used.add(vid)
    rng = random.Random(seed)
    queues = []
    for t in tastes:
        others = set()
        for o in tastes:
            if o is not t:
                others |= set(o.artist_points)
        cands = [v for v in t.ranked[:CANDIDATES] if v in songs and v not in used]
        rng.shuffle(cands)
        cands.sort(key=lambda v: 0 if _first_artist(songs[v]) in others else 1)  # stable: shuffled within groups
        cands += [v for v in t.ranked[CANDIDATES:] if v in songs and v not in used]  # small blends: dig deeper
        queues.append((t.user.id, cands))
    if queues:
        start = rng.randrange(len(queues))
        queues = queues[start:] + queues[:start]
    while len(out) < size and any(q for _, q in queues):
        for uid, q in queues:
            while q and q[0] in used:
                q.pop(0)
            if q and len(out) < size:
                vid = q.pop(0)
                used.add(vid)
                out.append({"v": vid, "by": [uid]})
    return out


def _members(blend: Blend) -> list:
    return [m.user for m in blend.members.select_related("user")]


def refresh(blend: Blend, force: bool = False) -> tuple[list[Taste], dict[str, Song]]:
    users = _members(blend)
    tastes, songs = _tastes(users)
    today = timezone.localdate()
    if force or blend.built_on != today:
        blend.tracks = build(tastes, songs, f"{blend.id}:{today.isoformat()}")
        blend.built_on = today
        blend.save(update_fields=["tracks", "built_on"])
    return tastes, songs


# ---------- JSON ----------
def member_json(user, score=None) -> dict:
    return {"id": user.id, **owner_json(user), "match": score}


def blend_json(blend: Blend, viewer, force: bool = False) -> dict:
    tastes, _ = refresh(blend, force)
    m = match(tastes)
    vids = [t["v"] for t in blend.tracks]
    songs = {s.video_id: s for s in Song.objects.filter(video_id__in=vids).select_related("album")}
    mine = library_service.liked_ids(viewer, vids)
    member_ids = {t.user.id for t in tastes}
    tracks = []
    for t in blend.tracks:
        s = songs.get(t["v"])
        if s is None:
            continue
        tracks.append({**library_service.song_json(s, liked=s.video_id in mine), "from": [u for u in t["by"] if u in member_ids]})
    connecting = [t for t in tracks if len(t["from"]) >= 2][:10]
    return {
        "id": blend.id,
        "title": blend.title,
        "inviteToken": blend.invite_token,
        "invitePath": f"/blend/{blend.invite_token}",
        "createdBy": blend.created_by_id,
        "builtOn": blend.built_on,
        "maxMembers": Blend.MAX_MEMBERS,
        "members": [member_json(t.user, m["members"].get(t.user.id)) for t in tastes],
        "match": {"group": m["group"], "pair": m["pair"]},
        "count": len(tracks),
        "tracks": tracks,
        "connecting": connecting,  # the songs 2+ members share, for the story card
    }


def summary_json(blend: Blend) -> dict:
    users = _members(blend)
    return {"id": blend.id, "title": blend.title, "count": len(blend.tracks or []),
            "members": [member_json(u) for u in users]}


# ---------- actions ----------
def default_title(users) -> str:
    names = [u.display_name or u.username for u in users]
    if len(names) <= 1:
        return f"{names[0]}'s Bone Blend" if names else "Bone Blend"
    if len(names) == 2:
        return f"{names[0]} + {names[1]}"
    return f"{names[0]} + {len(names) - 1} more"


def mine(user) -> list[dict]:
    blends = Blend.objects.filter(members__user=user).order_by("-created_at").prefetch_related("members__user")
    return [summary_json(b) for b in blends]


@transaction.atomic
def create(user, title: str = "") -> Blend:
    _require_account(user)
    title = (title or "").strip()[:120] or default_title([user])
    blend = Blend.objects.create(title=title, invite_token=secrets.token_urlsafe(16), created_by=user)
    BlendMember.objects.create(blend=blend, user=user)
    return blend


def get_for_member(pk: int, user) -> Blend:
    blend = Blend.objects.filter(pk=pk, members__user=user).first()
    if blend is None:
        raise _bad("Not found", 404, "NOT_FOUND")
    return blend


def rename(blend: Blend, title) -> None:
    if not isinstance(title, str) or not title.strip():
        raise _bad("title is required")
    blend.title = title.strip()[:120]
    blend.save(update_fields=["title"])


@transaction.atomic
def leave(blend: Blend, user) -> bool:
    """Returns True when the blend was deleted (the last member left)."""
    BlendMember.objects.filter(blend=blend, user=user).delete()
    if not BlendMember.objects.filter(blend=blend).exists():
        blend.delete()
        return True
    Blend.objects.filter(pk=blend.pk).update(built_on=None)
    return False


def by_invite(token: str) -> Blend:
    blend = Blend.objects.filter(invite_token=token).first() if isinstance(token, str) and 0 < len(token) <= 32 else None
    if blend is None:
        raise _bad("This invite doesn't lead anywhere (the Blend was deleted or the link is wrong)", 404, "NOT_FOUND")
    return blend


def invite_json(blend: Blend, viewer=None) -> dict:
    users = _members(blend)
    joined = viewer is not None and any(u.id == viewer.id for u in users)
    return {"title": blend.title, "members": [owner_json(u) for u in users], "memberCount": len(users),
            "maxMembers": Blend.MAX_MEMBERS, "full": len(users) >= Blend.MAX_MEMBERS, "joined": joined,
            "id": blend.id if joined else None}


def join(token: str, user) -> Blend:
    _require_account(user)
    with transaction.atomic():
        blend = Blend.objects.select_for_update().filter(pk=by_invite(token).pk).first()
        if blend is None:
            raise _bad("Not found", 404, "NOT_FOUND")
        if BlendMember.objects.filter(blend=blend, user=user).exists():
            return blend
        if BlendMember.objects.filter(blend=blend).count() >= Blend.MAX_MEMBERS:
            raise _bad(f"This Blend is full ({Blend.MAX_MEMBERS} members)", 409, "BLEND_FULL")
        try:
            with transaction.atomic():
                BlendMember.objects.create(blend=blend, user=user)
        except IntegrityError:
            return blend
        # the automatic name follows the members ("Ana + Ben") until someone renames it
        before = [m.user for m in blend.members.select_related("user") if m.user_id != user.id]
        if blend.title == default_title(before):
            blend.title = default_title([*before, user])
        blend.built_on = None
        blend.save(update_fields=["title", "built_on"])
    from . import push_triggers  # push to the other members: "<name> joined your Bone Blend"
    push_triggers.on_blend_join(blend, user)
    return blend
