"""Per-account taste + home seeds (GET/POST /api/v1/me/taste), the server half of the personal home page.

SimpMusic personalises Home in two ways (see CLAUDE.md "Personal home"): YouTube Music's own feed, personal to the
signed-in account / the install's stored visitorData, and its own local database (play counts per song →
"most played", recent plays, liked songs, a taste reading of top artists / songs). Marrow has accounts, so that
local database lives here, per user:

- taste: artist / genre scores. The devices keep a copy and send DELTAS (play +1, finish +2, like +3, early skip
  −1.5), so several devices of one account add up instead of overwriting each other. A missing profile is built
  once from the account's history (PlaybackEvent + LikedSong), so an account that existed before this feature, or
  a brand-new device, starts with its own taste instead of an empty one.
- seeds: computed from the account's own rows on every GET (nothing cached): "Listen again" (most played),
  recent plays, liked songs, top artists (plays), recent searches.

The server never calls YouTube for this: the seeds are only ids / titles the devices already sent.
"""

import re
from collections import Counter
from datetime import timedelta

from django.db import transaction
from django.db.models import Count, Max, Sum
from django.utils import timezone

from domain.interfaces import UpstreamError
from ytmusic.models import LikedSong, PlaybackEvent, SearchHistory, Song, TasteProfile

from .library_service import liked_ids, song_json

POINTS = {"play": 1, "finish": 2, "like": 3, "skip": -1.5}
MAX_ARTISTS = 300
MAX_GENRES = 60
MAX_KEYS_PER_CALL = 60
MAX_DELTA = 10  # one call = a few events; bigger numbers are not from a real device
MAX_NAME = 120
SEED_LIMIT = 24
LISTEN_AGAIN_DAYS = 180
TOP_ARTIST_DAYS = 90

_SPLIT = re.compile(r",|&| x | and |feat\.?|ft\.", re.I)


def first_artist(name: str) -> str:
    """"Pritam, Arijit Singh & Neeti Mohan" → "Pritam" (same rule as the frontend's TasteService.firstArtist)."""
    return _SPLIT.split(name or "")[0].strip()


def _song_artist(song: Song) -> str:
    artists = song.artists or []
    return first_artist(artists[0].get("name", "")) if artists and isinstance(artists[0], dict) else ""


def _own_song(song_id: str) -> bool:
    """Marrow's own songs ("local:<n>") have made-up artist names: they never shape the artist taste."""
    return song_id.startswith("local:")


def _bad(message: str) -> UpstreamError:
    return UpstreamError("BAD_REQUEST", message, status=400, source="marrow")


def _clean(scores: dict, cap: int) -> dict:
    kept = {k: round(v, 1) for k, v in scores.items() if v > 0}
    if len(kept) > cap:
        kept = dict(sorted(kept.items(), key=lambda kv: kv[1], reverse=True)[:cap])
    return kept


def _from_history(user) -> dict:
    """First profile of an account: every play +1, a play listened to (nearly) the end +2, every like +3."""
    artists: Counter = Counter()
    events = PlaybackEvent.objects.filter(user=user).select_related("song")
    for e in events.iterator():
        if _own_song(e.song_id):
            continue
        name = _song_artist(e.song)
        if not name:
            continue
        artists[name] += POINTS["play"]
        if e.song.duration_s and e.listened_s >= 0.8 * e.song.duration_s:
            artists[name] += POINTS["finish"]
    for like in LikedSong.objects.filter(user=user).select_related("song"):
        if _own_song(like.song_id):
            continue
        name = _song_artist(like.song)
        if name:
            artists[name] += POINTS["like"]
    return {"artists": _clean(dict(artists), MAX_ARTISTS), "genres": {}}


def _profile(user, lock: bool = False) -> TasteProfile:
    qs = TasteProfile.objects.select_for_update() if lock else TasteProfile.objects
    row = qs.filter(user=user).first()
    if row:
        return row
    start = _from_history(user)
    row, _ = TasteProfile.objects.get_or_create(user=user, defaults=start)
    return row


def taste_json(row: TasteProfile) -> dict:
    return {"artists": row.artists or {}, "genres": row.genres or {}, "updatedAt": row.updated_at.isoformat() if row.updated_at else None}


def _deltas(value, what: str) -> dict:
    if value is None:
        return {}
    if not isinstance(value, dict):
        raise _bad(f"{what} must be an object of name → number")
    if len(value) > MAX_KEYS_PER_CALL:
        raise _bad(f"At most {MAX_KEYS_PER_CALL} {what} per call")
    out = {}
    for name, delta in value.items():
        name = str(name).strip()[:MAX_NAME]
        if not name:
            continue
        if isinstance(delta, bool) or not isinstance(delta, (int, float)) or abs(delta) > MAX_DELTA:
            raise _bad(f"{what}: each change must be a number between -{MAX_DELTA} and {MAX_DELTA}")
        out[name] = out.get(name, 0) + float(delta)
    return out


@transaction.atomic
def add(user, body) -> dict:
    """POST me/taste {artists: {name: delta}, genres: {name: delta}} → the merged profile."""
    if not isinstance(body, dict):
        raise _bad("Send a JSON object {artists, genres}")
    artists = _deltas(body.get("artists"), "artists")
    genres = _deltas(body.get("genres"), "genres")
    row = _profile(user, lock=True)
    merged_a = dict(row.artists or {})
    merged_g = dict(row.genres or {})
    for target, changes in ((merged_a, artists), (merged_g, genres)):
        for name, delta in changes.items():
            target[name] = target.get(name, 0) + delta
    row.artists = _clean(merged_a, MAX_ARTISTS)
    row.genres = _clean(merged_g, MAX_GENRES)
    row.save()
    return taste_json(row)


def seeds(user) -> dict:
    """What the home page is built from, all from this account's own rows."""
    now = timezone.now()
    events = PlaybackEvent.objects.filter(user=user)

    # Listen again: most played in the last half year (2+ plays), ties → most listened, then most recent
    top = list(
        events.filter(started_at__gte=now - timedelta(days=LISTEN_AGAIN_DAYS))
        .values("song")
        .annotate(plays=Count("id"), seconds=Sum("listened_s"), last=Max("started_at"))
        .filter(plays__gte=2)
        .order_by("-plays", "-seconds", "-last")[:SEED_LIMIT]
    )
    # Recent: the latest distinct songs
    recent_rows = list(events.values("song").annotate(last=Max("started_at")).order_by("-last")[:SEED_LIMIT])
    liked_rows = list(LikedSong.objects.filter(user=user).order_by("-liked_at", "-id").values_list("song_id", flat=True)[:SEED_LIMIT])

    ids = {t["song"] for t in top} | {r["song"] for r in recent_rows} | set(liked_rows)
    songs = {s.video_id: s for s in Song.objects.filter(video_id__in=ids).select_related("album")}
    mine = liked_ids(user, songs)

    def track(song_id: str, **extra) -> dict | None:
        s = songs.get(song_id)
        return {**song_json(s, liked=song_id in mine), **extra} if s else None

    listen_again = [x for x in (track(t["song"], plays=t["plays"]) for t in top) if x]
    recent = [x for x in (track(r["song"]) for r in recent_rows) if x]
    liked = [x for x in (track(i) for i in liked_rows) if x]

    # Top artists by plays (last 90 days); Marrow's own songs don't count
    counts: Counter = Counter()
    for e in events.filter(started_at__gte=now - timedelta(days=TOP_ARTIST_DAYS)).select_related("song"):
        if _own_song(e.song_id):
            continue
        name = _song_artist(e.song)
        if name:
            counts[name] += 1
    searches, seen = [], set()
    for q in SearchHistory.objects.filter(user=user).order_by("-searched_at").values_list("query", flat=True)[:50]:
        key = q.strip().lower()
        if key and key not in seen:
            seen.add(key)
            searches.append(q.strip())
        if len(searches) >= 10:
            break
    return {
        "listenAgain": listen_again,
        "recent": recent,
        "liked": liked,
        "topArtists": [{"name": n, "plays": c} for n, c in counts.most_common(10)],
        "searches": searches,
    }


def get(user) -> dict:
    return {"taste": taste_json(_profile(user)), "seeds": seeds(user)}
