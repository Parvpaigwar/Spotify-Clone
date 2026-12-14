"""What Marrow sends a push for (services/push_service.notify does the deciding and sending; texts in
services/push_texts.py, several variants per kind).

Event pushes (called from the services where the event happens, run on push_service's background thread),
category "friends": someone follows you · joined your Jam · joined your Bone Blend · saved a playlist you shared.
Scheduled pushes (`run_scheduled`, called hourly by the GitHub Actions cron → POST internal/push/run, or by
`manage.py send_scheduled_push`), all in the phone's own time zone:
- Song of the day (category "song_of_day", from 11:00): a song the listener loves (liked / played a lot) but hasn't
  played for 2 weeks, never the same one twice in 30 days; else a song many Marrow listeners played this week.
  Tapping it plays it.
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

from ytmusic.models import LikedSong, NotificationLog, PlaybackEvent, PushDevice, Song

from . import push_service
from .auth_service import GUEST_USERNAME
from .push_texts import pick

log = logging.getLogger("push")

RECAP_HOUR = 9
RECAP_MIN_SECONDS = 600
SOTD_HOURS = range(11, 15)  # "around 11:00": from 11 on; a run missed at 11 still sends by 14:59
SOTD_REST = timedelta(days=14)  # "haven't played in a while"
SOTD_REPEAT = timedelta(days=30)  # never the same song of the day twice in this window
SOTD_POOL = 20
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


def _send(user, kind, data, key="", now=None, image="", **values):
    title, body = pick(kind, **values)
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
    h, m = divmod(max(0, int(seconds)) // 60, 60)
    return f"{h} h {m} m" if h else f"{m} m"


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
                 duration=duration_text(total), top=f", top artist {top}" if top else "")


def _playable(video_id: str) -> bool:
    return bool(video_id) and ":" not in video_id  # catalog songs (Marrow's own / older iTunes ids are left out)


def _recent_song_of_day_ids(user, now) -> set:
    rows = NotificationLog.objects.filter(user=user, kind="song_of_day", sent_at__gte=now - SOTD_REPEAT,
                                          status__in=push_service.COUNTED).values_list("payload", flat=True)
    return {((p or {}).get("data") or {}).get("id") for p in rows}


def pick_song_of_day(user, now: datetime | None = None, rng=random) -> Song | None:
    """Something the listener loves but hasn't played for 2 weeks (liked +3, each play in the last year +1); else a
    song many Marrow listeners played this week. Never a song of the day of the last 30 days."""
    now = now or timezone.now()
    skip = _recent_song_of_day_ids(user, now)
    recently = set(PlaybackEvent.objects.filter(user=user, started_at__gte=now - SOTD_REST).values_list("song_id", flat=True))
    score: dict[str, float] = defaultdict(float)
    for vid in LikedSong.objects.filter(user=user).values_list("song_id", flat=True):
        score[vid] += 3
    plays = (PlaybackEvent.objects.filter(user=user, started_at__gte=now - timedelta(days=365))
             .values("song_id").annotate(n=Count("id")))
    for row in plays:
        score[row["song_id"]] += row["n"]
    pool = sorted(((s, v) for v, s in score.items() if _playable(v) and v not in recently and v not in skip), reverse=True)
    if pool:
        top = pool[:SOTD_POOL]
        vid = rng.choices([v for _, v in top], weights=[s for s, _ in top])[0]
        return Song.objects.filter(pk=vid).first()
    popular = (PlaybackEvent.objects.filter(started_at__gte=now - timedelta(days=7)).exclude(song_id__in=skip | recently)
               .values("song_id").annotate(people=Count("user", distinct=True), n=Count("id")).order_by("-people", "-n")[:50])
    for row in popular:
        if _playable(row["song_id"]):
            return Song.objects.filter(pk=row["song_id"]).first()
    return None


def song_of_the_day(user, now: datetime | None = None, rng=random) -> str:
    now = now or timezone.now()
    prefs = push_service.prefs_for(user)
    if not prefs.enabled or not prefs.categories.get("song_of_day", True):
        return "off"  # (before picking: no work for listeners who don't want it)
    local = push_service.local_now(prefs, now)
    if local.hour not in SOTD_HOURS:
        return "not_now"
    key = f"sotd:{local.date().isoformat()}"
    if NotificationLog.objects.filter(user=user, key=key, status__in=push_service.COUNTED).exists():
        return "duplicate"
    song = pick_song_of_day(user, now, rng)
    if song is None:
        return "no_song"
    artist = _first_artist(song)
    data = {"type": "song", "id": song.video_id, "title": song.title[:120], "artist": artist[:80],
            "thumb": song.thumbnail if (song.thumbnail or "").startswith("https://") else ""}
    return _send(user, "song_of_day", data, key=key, now=now, image=data["thumb"],
                 song=song.title, by=f" by {artist}" if artist else "")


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
    now = now or timezone.now()
    out: dict = {"configured": push_service.configured()}
    if job in ("all", "queued"):
        out["queued"] = push_service.flush_queued(now)
    users = list(_push_users()) if job in ("all", "recap", "song", "comeback") else []
    if job in ("all", "recap"):
        out["recap"] = dict(Counter(weekly_recap(u, now) for u in users))
    if job in ("all", "song"):
        out["song"] = dict(Counter(song_of_the_day(u, now) for u in users))
    if job in ("all", "comeback"):
        out["comeback"] = dict(Counter(come_back(u, now) for u in users))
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
