"""What Marrow sends a push for (services/push_service.notify does the deciding and sending; texts in
services/push_texts.py, several variants per kind).

Event pushes (called from the services where the event happens, run on push_service's background thread),
category "friends": someone follows you · joined your Jam · joined your Bone Blend · saved a playlist you shared.
Scheduled pushes (`run_scheduled`, called hourly by the GitHub Actions cron → POST internal/push/run, or by
`manage.py send_scheduled_push`), all in the phone's own time zone, at most 5 a local day and 2.5 h apart
(push_service.DAILY_CAP / SPACING; friend events have their own cap). User decision 2026-12-27: up to 5 a day, all
texts in simple Hinglish (push_texts.py). Every daily song push plays its song on tap (data type "song"), never a song
any song push brought in the last 30 days (so never twice on one day), all under the "Song of the day" switch:
- Subah (song_morning, 08:30–10:29): a calm song from their own (lofi / acoustic / unplugged… in the name), else
  their taste.
- Song of the day (song_of_day, 11:00–14:59): a song the listener loves (liked / played a lot) but hasn't played for 2
  weeks; else a song many Marrow listeners played this week. For EVERY listener (exempt from the 2.5 h spacing).
- Dopahar (song_afternoon, 14:00–17:29): a song from a playlist they made.
- Shaam (song_evening, 18:00–20:59): a song by their favourite artist.
- Raat (song_night, 21:00–21:59): "sone se pehle": a calm song, else an old liked song not played for a month.
  The 4 extra slots need a play in the last 14 days; each falls back to their taste, then this week's popular song.
- Weekly recap (category "recap"), Monday from 09:00: hours listened + top artist of last week.
- Come back (category "reminders"): ≥ 48 h without a play, at most every 3 days, 18:00–21:59; after 3 nudges with no
  play in between it stops until the listener plays again.
- Pushes held back by quiet hours, once they are over.
Admin: test push to yourself, a message to everyone (category "news") or to one listener, "a new Marrow is out".
The server never talks to YouTube for any of this (Claude.md rule): only Marrow's own data.
Decided against (2026-12-14, user): new-release pushes (also the crowd-reported variant).
Future (no data yet): a friend sends you a playlist directly, collaborative playlist edits, concerts.
"""

from __future__ import annotations

import logging
import random
import re
import uuid
from collections import Counter, defaultdict
from datetime import datetime, timedelta

from django.contrib.auth import get_user_model
from django.db.models import Count, Max
from django.utils import timezone

from ytmusic.models import LikedSong, LocalPlaylistItem, NotificationLog, PlaybackEvent, PushDevice, Song

from . import push_service
from .auth_service import GUEST_USERNAME
from .push_texts import pick, pick_for

log = logging.getLogger("push")

RECAP_HOUR = 9
RECAP_MIN_SECONDS = 600
SOTD_HOURS = range(11, 15)  # "around 11:00": from 11 on; a run missed at 11 still sends by 14:59
SOTD_REST = timedelta(days=14)  # "haven't played in a while"
SOTD_POOL = 20
SONG_REPEAT = timedelta(days=30)  # never the same song in any song push twice in this window
# The other daily song pushes (user decision 2026-12-27: up to 5 a day, Hinglish), all under the "Song of the day"
# switch: kind → (from, until) in local minutes, pickers tried in order (then this week's popular song on Marrow).
# Windows leave room for the 2.5 h spacing (push_service.SPACING) around the song of the day (11:00–14:59).
SLOTS = {
    "song_morning": (8 * 60 + 30, 10 * 60 + 30, ("calm", "taste")),  # subah: a calm pick from their own songs
    "song_afternoon": (14 * 60, 17 * 60 + 30, ("playlist", "taste")),  # dopahar: from a playlist they made
    "song_evening": (18 * 60, 21 * 60, ("artist", "taste")),  # shaam: their favourite artist
    "song_night": (21 * 60, 22 * 60, ("calm", "old_favourite", "taste")),  # raat: sone se pehle
}
SONG_KINDS = ("song_of_day",) + tuple(SLOTS)
SLOT_REST = timedelta(days=3)  # a slot never pushes a song played in the last 3 days
SLOT_ACTIVE = timedelta(days=14)  # the extra slots only for listeners who played something in the last 14 days
OLD_FAVOURITE_REST = timedelta(days=30)
CALM = re.compile(r"lo-?fi|acoustic|unplugged|slowed|reverb|chill|calm|piano|sleep|sukoon|morning|subah|"
                  r"instrumental|relax|lullaby|ghazal|bhajan|sufi", re.I)
COME_BACK_AFTER = timedelta(hours=48)
COME_BACK_EVERY = timedelta(days=3)
COME_BACK_MAX = 3  # unanswered nudges, then quiet until the next play
COME_BACK_HOURS = range(18, 22)
LINK_TYPES = {"home", "artist", "album", "playlist", "shared-playlist", "local-playlist", "blend", "jam", "friends",
              "whats-new", "song", "admin", "stats", "update"}
_ID = re.compile(r"^[A-Za-z0-9_\-:.]{1,96}$")


def _name(user) -> str:
    return (getattr(user, "display_name", "") or user.username)[:60]


def _safe(job):
    push_service.dispatch(job)


def _text_step(user, kind: str, local: datetime) -> int:
    """Where this listener is in a kind's variant cycle (push_texts.pick_for): the local day for the daily songs, the
    week for the recap, else how many pushes of the kind they had."""
    if kind in SONG_KINDS:
        return local.date().toordinal()
    if kind == "recap":
        return local.date().toordinal() // 7
    return NotificationLog.objects.filter(user=user, kind=kind).count()


def _send(user, kind, data, key="", now=None, image="", text=None, **values):
    now = now or timezone.now()
    prefs = push_service.prefs_for(user)
    local = push_service.local_now(prefs, now)
    today = set(NotificationLog.objects.filter(user=user, sent_at__gte=push_service.local_day_start(prefs, now))
                .values_list("title", flat=True))
    title, body = pick_for(text or kind, user.pk, _text_step(user, kind, local), avoid=today, **values)
    return push_service.notify(user, kind, title, body, data, key=key, image=image, now=now)


# ---------- friends ----------

def on_follow(follower, followee) -> None:
    _safe(lambda: _send(followee, "follow", {"type": "friends"}, key=f"follow:{follower.pk}", name=_name(follower)))


def on_jam_join(jam, joiner) -> None:
    host = jam.host
    if host.pk == joiner.pk:
        return
    _safe(lambda: _send(host, "jam_join", {"type": "jam", "id": jam.token}, key=f"jamjoin:{jam.pk}:{joiner.pk}",
                        name=_name(joiner)))


def on_blend_join(blend, joiner) -> None:
    others = [m.user for m in blend.members.select_related("user") if m.user_id != joiner.pk]

    def job():
        for u in others:
            _send(u, "blend_join", {"type": "blend", "id": str(blend.pk)}, key=f"blendjoin:{blend.pk}:{joiner.pk}",
                  name=_name(joiner), title=blend.title)
    _safe(job)


def on_playlist_saved(link, saver) -> None:
    owner = link.user
    if owner.pk == saver.pk:
        return
    title = (link.playlist.title if link.playlist_id else link.title) or "your playlist"
    _safe(lambda: _send(owner, "playlist_saved", {"type": "shared-playlist", "id": link.token},
                        key=f"saved:{link.pk}:{saver.pk}", name=_name(saver), title=title))


# ---------- scheduled ----------

def _push_users():
    ids = PushDevice.objects.filter(disabled_at__isnull=True).values("user_id")
    return get_user_model().objects.filter(pk__in=ids, is_active=True).exclude(username__iexact=GUEST_USERNAME)


def duration_text(seconds: int) -> str:
    """Hinglish: "6 ghante 30 minute", "1 ghanta", "45 minute"."""
    h, m = divmod(max(0, int(seconds)) // 60, 60)
    if not h:
        return f"{m} minute"
    hours = f"{h} {'ghanta' if h == 1 else 'ghante'}"
    return f"{hours} {m} minute" if m else hours


def _first_artist(song) -> str:
    a = song.artists or []
    return (a[0].get("name") or "") if a and isinstance(a[0], dict) else ""


def weekly_recap(user, now: datetime | None = None) -> str:
    now = now or timezone.now()
    prefs = push_service.prefs_for(user)
    local = push_service.local_now(prefs, now)
    if local.weekday() != 0 or local.hour < RECAP_HOUR:
        return "not_now"
    year, week, _ = local.isocalendar()
    key = f"recap:{year}-W{week:02d}"
    if NotificationLog.objects.filter(user=user, key=key, status__in=push_service.COUNTED).exists():
        return "duplicate"
    monday = local.replace(hour=0, minute=0, second=0, microsecond=0)
    events = PlaybackEvent.objects.filter(user=user, started_at__gte=monday - timedelta(days=7), started_at__lt=monday)
    total = 0
    artists: Counter = Counter()
    for e in events.select_related("song"):
        total += max(0, e.listened_s)
        name = _first_artist(e.song)
        if name:
            artists[name] += max(0, e.listened_s)
    if total < RECAP_MIN_SECONDS:
        return "too_little"
    top = artists.most_common(1)[0][0] if artists else ""
    return _send(user, "recap", {"type": "stats"}, key=key, now=now,
                 duration=duration_text(total), top=f" Top artist: {top}." if top else "")


def _playable(video_id: str) -> bool:
    return bool(video_id) and ":" not in video_id  # catalog songs (Marrow's own / older iTunes ids are left out)


def _pushed_song_ids(user, now) -> set:
    """Songs any song push (or an admin's song message) brought this listener in the last 30 days: never again, and
    so never the same song twice on one day either."""
    rows = NotificationLog.objects.filter(user=user, kind__in=SONG_KINDS + ("admin_message",),
                                          sent_at__gte=now - SONG_REPEAT,
                                          status__in=push_service.COUNTED).values_list("payload", flat=True)
    out = set()
    for p in rows:
        data = (p or {}).get("data") or {}
        if data.get("type") == "song" and data.get("id"):
            out.add(data["id"])
    return out


def _recently_played(user, now, rest: timedelta) -> set:
    return set(PlaybackEvent.objects.filter(user=user, started_at__gte=now - rest).values_list("song_id", flat=True))


def _taste_scores(user, now) -> dict[str, float]:
    """liked +3, each play in the last year +1 (the listener's own taste)."""
    score: dict[str, float] = defaultdict(float)
    for vid in LikedSong.objects.filter(user=user).values_list("song_id", flat=True):
        score[vid] += 3
    plays = (PlaybackEvent.objects.filter(user=user, started_at__gte=now - timedelta(days=365))
             .values("song_id").annotate(n=Count("id")))
    for row in plays:
        score[row["song_id"]] += row["n"]
    return score


def _weighted(scored: dict[str, float], skip: set, rng, pool: int = SOTD_POOL) -> Song | None:
    ranked = sorted(((s, v) for v, s in scored.items() if _playable(v) and v not in skip), reverse=True)[:pool]
    while ranked:
        vid = rng.choices([v for _, v in ranked], weights=[max(s, 0.1) for s, _ in ranked])[0]
        song = Song.objects.filter(pk=vid).first()
        if song is not None:
            return song
        ranked = [(s, v) for s, v in ranked if v != vid]
    return None


def _popular(now, skip: set) -> Song | None:
    """The song most Marrow listeners played this week (then most plays)."""
    popular = (PlaybackEvent.objects.filter(started_at__gte=now - timedelta(days=7)).exclude(song_id__in=skip)
               .values("song_id").annotate(people=Count("user", distinct=True), n=Count("id")).order_by("-people", "-n")[:50])
    for row in popular:
        if _playable(row["song_id"]):
            song = Song.objects.filter(pk=row["song_id"]).first()
            if song is not None:
                return song
    return None


def pick_song_of_day(user, now: datetime | None = None, rng=random) -> Song | None:
    """Something the listener loves but hasn't played for 2 weeks (liked +3, each play in the last year +1); else a
    song many Marrow listeners played this week. Never a song any song push brought in the last 30 days."""
    now = now or timezone.now()
    skip = _pushed_song_ids(user, now) | _recently_played(user, now, SOTD_REST)
    return _weighted(_taste_scores(user, now), skip, rng) or _popular(now, skip)


# --- the other daily song slots (subah / dopahar / shaam / raat) ---

def _pick_taste(user, now, skip, rng):
    song = _weighted(_taste_scores(user, now), skip, rng)
    return (song, None, {}) if song else None


def _pick_calm(user, now, skip, rng):
    """A calm song from the listener's own songs (liked / played / in their playlists): lofi, acoustic, unplugged,
    slowed, piano… in the title or album. The server has no mood data, so this is a name match; none → None."""
    scores = _taste_scores(user, now)
    for vid in LocalPlaylistItem.objects.filter(playlist__user=user).values_list("song_id", flat=True):
        scores[vid] += 1
    ids = [v for v in scores if _playable(v) and v not in skip]
    calm = {}
    for song in Song.objects.filter(pk__in=ids).select_related("album"):
        text = f"{song.title} {song.album.title if song.album_id else ''}"
        if CALM.search(text):
            calm[song.video_id] = scores[song.video_id]
    song = _weighted(calm, set(), rng)
    return (song, None, {}) if song else None


def _pick_playlist(user, now, skip, rng):
    """A song from a playlist the listener made (starter playlists count too: they're theirs to edit)."""
    scores = _taste_scores(user, now)
    by_playlist: dict[str, dict[str, float]] = defaultdict(dict)
    rows = LocalPlaylistItem.objects.filter(playlist__user=user).values_list("playlist__title", "song_id")
    for title, vid in rows:
        if _playable(vid) and vid not in skip:
            by_playlist[title or "Aapki playlist"][vid] = 1 + scores.get(vid, 0)
    if not by_playlist:
        return None
    names = sorted(by_playlist)
    title = rng.choices(names, weights=[len(by_playlist[n]) for n in names])[0]
    song = _weighted(by_playlist[title], set(), rng)
    return (song, "song_playlist", {"playlist": title[:60]}) if song else None


def _top_artists(user, now, n: int = 3) -> list[str]:
    weight: Counter = Counter()
    for e in PlaybackEvent.objects.filter(user=user, started_at__gte=now - timedelta(days=30)).select_related("song"):
        name = _first_artist(e.song)
        if name:
            weight[name] += max(1, e.listened_s)
    for like in LikedSong.objects.filter(user=user).select_related("song").order_by("-liked_at")[:200]:
        name = _first_artist(like.song)
        if name:
            weight[name] += 300
    return [a for a, _ in weight.most_common(n)]


def _pick_artist(user, now, skip, rng):
    """A song by the listener's favourite artist (plays of the last 30 days + likes) that Marrow knows: theirs or one
    other listeners played, weighted by how many plays it has on Marrow."""
    for artist in _top_artists(user, now):
        songs = [s for s in Song.objects.filter(artists__icontains=artist)[:400]
                 if _first_artist(s).lower() == artist.lower() and _playable(s.video_id) and s.video_id not in skip]
        if not songs:
            continue
        plays = dict(PlaybackEvent.objects.filter(song_id__in=[s.video_id for s in songs],
                                                  started_at__gte=now - timedelta(days=90))
                     .values("song_id").annotate(n=Count("id")).values_list("song_id", "n"))
        song = _weighted({s.video_id: 1 + plays.get(s.video_id, 0) for s in songs}, set(), rng)
        if song:
            return song, "song_artist", {"artist": artist[:60]}
    return None


def _pick_old_favourite(user, now, skip, rng):
    """A liked song the listener hasn't played for a month."""
    played = _recently_played(user, now, OLD_FAVOURITE_REST)
    liked = {v: 1.0 for v in LikedSong.objects.filter(user=user).values_list("song_id", flat=True) if v not in played}
    song = _weighted(liked, skip, rng)
    return (song, "song_old_favourite", {}) if song else None


PICKERS = {"taste": _pick_taste, "calm": _pick_calm, "playlist": _pick_playlist, "artist": _pick_artist,
           "old_favourite": _pick_old_favourite}


def pick_slot_song(user, kind: str, now: datetime | None = None, rng=random):
    """(song, text kind, extra text values) for a daily slot, or None: the slot's own pickers in order, then this
    week's popular song on Marrow. Skips songs played in the last 3 days and any song pushed in the last 30."""
    now = now or timezone.now()
    skip = _pushed_song_ids(user, now) | _recently_played(user, now, SLOT_REST)
    for name in SLOTS[kind][2]:
        found = PICKERS[name](user, now, skip, rng)
        if found:
            return found
    song = _popular(now, skip)
    return (song, "song_popular", {}) if song else None


def _song_data(song) -> dict:
    artist = _first_artist(song)
    return {"type": "song", "id": song.video_id, "title": song.title[:120], "artist": artist[:80],
            "thumb": song.thumbnail if (song.thumbnail or "").startswith("https://") else ""}


def _song_gate(user, kind: str, prefs, now) -> tuple[str | None, datetime]:
    """Shared checks of every daily song push before picking anything: off / outside its window / already sent
    today / quiet hours (a song push is skipped, not held: the next hourly run in its window tries again)."""
    local = push_service.local_now(prefs, now)
    if not prefs.enabled or not prefs.categories.get("song_of_day", True):
        return "off", local
    start, end = (SOTD_HOURS.start * 60, SOTD_HOURS.stop * 60) if kind == "song_of_day" else SLOTS[kind][:2]
    if not start <= local.hour * 60 + local.minute < end:
        return "not_now", local
    if NotificationLog.objects.filter(user=user, key=_song_key(kind, local), status__in=push_service.COUNTED).exists():
        return "duplicate", local
    if push_service.in_quiet_hours(prefs, now):
        return "quiet", local
    return None, local


def _song_key(kind: str, local: datetime) -> str:
    return f"{'sotd' if kind == 'song_of_day' else kind}:{local.date().isoformat()}"


def song_of_the_day(user, now: datetime | None = None, rng=random) -> str:
    """Every day from 11:00 local, for every listener (also without history: then this week's popular song)."""
    now = now or timezone.now()
    prefs = push_service.prefs_for(user)
    reason, local = _song_gate(user, "song_of_day", prefs, now)
    if reason:
        return reason
    song = pick_song_of_day(user, now, rng)
    if song is None:
        return "no_song"
    data = _song_data(song)
    return _send(user, "song_of_day", data, key=_song_key("song_of_day", local), now=now, image=data["thumb"],
                 song=song.title, by=f" – {data['artist']}" if data["artist"] else "")


def daily_slot(user, kind: str, now: datetime | None = None, rng=random) -> str:
    """One of the extra daily song pushes (SLOTS). Only for listeners who played something in the last 14 days (a
    listener who stopped gets the song of the day + the come-back nudges, not 5 pushes a day)."""
    now = now or timezone.now()
    prefs = push_service.prefs_for(user)
    reason, local = _song_gate(user, kind, prefs, now)
    if reason:
        return reason
    if not PlaybackEvent.objects.filter(user=user, started_at__gte=now - SLOT_ACTIVE).exists():
        return "inactive"
    found = pick_slot_song(user, kind, now, rng)
    if found is None:
        return "no_song"
    song, text_kind, values = found
    data = _song_data(song)
    return _send(user, kind, data, key=_song_key(kind, local), now=now, image=data["thumb"], text=text_kind,
                 song=song.title, by=f" – {data['artist']}" if data["artist"] else "", **values)


def come_back(user, now: datetime | None = None) -> str:
    now = now or timezone.now()
    last = PlaybackEvent.objects.filter(user=user).aggregate(m=Max("started_at"))["m"]
    if last is None or now - last < COME_BACK_AFTER:
        return "active"
    nudges = NotificationLog.objects.filter(user=user, kind="come_back", status__in=push_service.COUNTED, sent_at__gt=last)
    if nudges.count() >= COME_BACK_MAX:
        return "gave_up"
    if nudges.filter(sent_at__gt=now - COME_BACK_EVERY).exists():
        return "recently"
    prefs = push_service.prefs_for(user)
    if push_service.local_now(prefs, now).hour not in COME_BACK_HOURS:
        return "not_now"
    days = max(2, (now - last).days)
    return _send(user, "come_back", {"type": "home"}, key=f"comeback:{now.date().isoformat()}", now=now, days=days)


def run_scheduled(job: str = "all", now: datetime | None = None) -> dict:
    """Order matters inside one hourly run: the song of the day first (it is never blocked by the 2.5 h spacing),
    then the recap and the come-back nudge, then the other daily song slots."""
    now = now or timezone.now()
    out: dict = {"configured": push_service.configured()}
    if job in ("all", "queued"):
        out["queued"] = push_service.flush_queued(now)
    users = list(_push_users()) if job in ("all", "recap", "song", "comeback", "slots") else []
    if job in ("all", "song"):
        out["song"] = dict(Counter(song_of_the_day(u, now) for u in users))
    if job in ("all", "recap"):
        out["recap"] = dict(Counter(weekly_recap(u, now) for u in users))
    if job in ("all", "comeback"):
        out["comeback"] = dict(Counter(come_back(u, now) for u in users))
    if job in ("all", "slots"):
        for kind in SLOTS:
            out[kind] = dict(Counter(daily_slot(u, kind, now) for u in users))
    return out


# ---------- admin / app news ----------

def clean_link(link) -> dict:
    if not isinstance(link, dict):
        return {"type": "home"}
    kind = str(link.get("type") or "home")
    if kind not in LINK_TYPES:
        return {"type": "home"}
    out = {"type": kind}
    if link.get("id") not in (None, "") and _ID.match(str(link["id"])):
        out["id"] = str(link["id"])
    if kind == "song":
        if "id" not in out:
            return {"type": "home"}
        for k, n in (("title", 120), ("artist", 80)):
            if isinstance(link.get(k), str) and link[k].strip():
                out[k] = link[k].strip()[:n]
        if isinstance(link.get("thumb"), str) and link["thumb"].startswith("https://"):
            out["thumb"] = link["thumb"][:1000]
    return out


def news_recipients():
    users = []
    for u in _push_users():
        p = push_service.prefs_for(u)
        if p.enabled and p.categories.get("news", True):
            users.append(u)
    return users


def _one_recipient(user_id):
    u = _push_users().filter(pk=user_id).first() if isinstance(user_id, int) else None
    if u is None:
        return []
    return [u] if push_service.prefs_for(u).enabled else []


def broadcast(title: str, body: str, link=None, dry_run: bool = True, kind: str = "news", key: str = "",
              user_id=None) -> dict:
    """To everyone with App news on, or (`user_id`) to one listener (kind admin_message: only their master switch
    applies)."""
    if user_id is not None:
        users, kind = _one_recipient(user_id), "admin_message"
    else:
        users = news_recipients()
    phones = PushDevice.objects.filter(user__in=users, disabled_at__isnull=True).count()
    out = {"dryRun": dry_run, "count": len(users), "devices": phones, "configured": push_service.configured()}
    if dry_run or not users:
        return out
    data = clean_link(link)
    key = key or f"{'msg' if kind == 'admin_message' else 'news'}:{uuid.uuid4().hex[:12]}"
    ids = [u.pk for u in users]

    def job():
        for u in get_user_model().objects.filter(pk__in=ids):
            push_service.notify(u, kind, title, body, data, key=key)
    _safe(job)
    return {**out, "key": key}


def app_release(version: str) -> dict:
    version = re.sub(r"[^0-9A-Za-z.\-]", "", version or "")[:20]
    if not version:
        return {"count": 0}
    title, body = pick("app_release", version=version.lstrip("v"))
    return broadcast(title, body, {"type": "update"}, dry_run=False, kind="app_release", key=f"app_release:{version}")


def admin_test(user) -> dict:
    title, body = pick("test")
    status = push_service.notify(user, "test", title, body, {"type": "admin"})
    return {"status": status, "devices": push_service.active_devices(user).count(), "configured": push_service.configured()}


def search_targets(q: str) -> dict:
    """Admin composer: listeners (username / email / name) with how many phones they have, and songs Marrow knows."""
    q = (q or "").strip()
    if len(q) < 2:
        return {"users": [], "songs": []}
    from django.db.models import Q
    users = (get_user_model().objects.filter(is_active=True).exclude(username__iexact=GUEST_USERNAME)
             .filter(Q(username__icontains=q) | Q(email__icontains=q) | Q(display_name__icontains=q)).order_by("username")[:12])
    phones = dict(PushDevice.objects.filter(user__in=users, disabled_at__isnull=True).values("user_id")
                  .annotate(n=Count("id")).values_list("user_id", "n"))
    songs = Song.objects.filter(title__icontains=q).exclude(video_id__contains=":").order_by("title")[:10]
    return {
        "users": [{"id": u.id, "username": u.username, "displayName": u.display_name or "", "email": u.email,
                   "devices": phones.get(u.id, 0)} for u in users],
        "songs": [{"videoId": s.video_id, "title": s.title, "artist": _first_artist(s),
                   "thumb": s.thumbnail if (s.thumbnail or "").startswith("https://") else ""} for s in songs],
    }
