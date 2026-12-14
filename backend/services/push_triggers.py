"""What Marrow sends a push for (services/push_service.notify does the deciding and sending).

Event pushes (called from the services where the event happens, run on push_service's background thread):
- someone follows you · someone joined your Jam · someone joined your Bone Blend · someone saved a playlist you
  shared (category "friends");
- a new release of an artist you follow / listen to (category "releases"): phones report the releases they see on
  artist pages (POST me/releases-seen); the first report of an artist is a silent baseline, a release that shows
  up later is new → its listeners get one push (dedupe per release). The server never asks YouTube itself.
Scheduled pushes (`run_scheduled`, called hourly by the GitHub Actions cron → POST internal/push/run, or by
`manage.py send_scheduled_push`):
- weekly recap, Monday from 09:00 in the phone's time zone ("Your week in bones: 6 h 12 m · top artist X");
- "we miss you" after 14 days without a play, at most once per 30 days (category "recommendations");
- pushes held back by quiet hours, once they are over.
Admin: test push to yourself, broadcast (category "news"), and "a new Marrow is out" for an APK release.
Future (not built, needs data Marrow doesn't have): a friend sends you a playlist directly, collaborative playlist
edits, concerts near you, release radar from catalog charts.
"""

from __future__ import annotations

import logging
import re
import uuid
from collections import Counter
from datetime import datetime, timedelta

from django.contrib.auth import get_user_model
from django.db.models import F, Max
from django.utils import timezone

from ytmusic.models import KnownRelease, NotificationLog, PlaybackEvent, PushDevice, SavedItem, TasteProfile

from . import push_service
from .auth_service import GUEST_USERNAME

log = logging.getLogger("push")

RELEASE_BASELINE = timedelta(hours=12)  # an artist must have been known this long before a release counts as new
RELEASE_MIN_TASTE = 5.0  # taste score that makes you "a listener" of an artist
RELEASES_PER_REPORT = 40
RECAP_HOUR = 9
RECAP_MIN_SECONDS = 600
MISS_AFTER = timedelta(days=14)
MISS_EVERY = timedelta(days=30)
MISS_HOURS = range(17, 21)
LINK_TYPES = {"home", "artist", "album", "playlist", "shared-playlist", "local-playlist", "blend", "jam", "friends",
              "whats-new", "song", "admin", "stats", "update"}
_ID = re.compile(r"^[A-Za-z0-9_\-:.]{1,96}$")


def _name(user) -> str:
    return (getattr(user, "display_name", "") or user.username)[:60]


def _safe(job):
    push_service.dispatch(job)


# ---------- friends ----------

def on_follow(follower, followee) -> None:
    _safe(lambda: push_service.notify(
        followee, "follow", f"{_name(follower)} followed you", "See what they're digging up in Friends.",
        {"type": "friends"}, key=f"follow:{follower.pk}"))


def on_jam_join(jam, joiner) -> None:
    host = jam.host
    if host.pk == joiner.pk:
        return
    _safe(lambda: push_service.notify(
        host, "jam_join", f"{_name(joiner)} joined your Jam", "You're listening together now.",
        {"type": "jam", "id": jam.token}, key=f"jamjoin:{jam.pk}:{joiner.pk}"))


def on_blend_join(blend, joiner) -> None:
    others = [m.user for m in blend.members.select_related("user") if m.user_id != joiner.pk]

    def job():
        for u in others:
            push_service.notify(u, "blend_join", f"{_name(joiner)} joined your Bone Blend",
                                f"\"{blend.title}\" just got new songs from their taste.",
                                {"type": "blend", "id": str(blend.pk)}, key=f"blendjoin:{blend.pk}:{joiner.pk}")
    _safe(job)


def on_playlist_saved(link, saver) -> None:
    owner = link.user
    if owner.pk == saver.pk:
        return
    title = (link.playlist.title if link.playlist_id else link.title) or "your playlist"
    _safe(lambda: push_service.notify(
        owner, "playlist_saved", f"{_name(saver)} saved your playlist", f"\"{title}\" is in their library now.",
        {"type": "shared-playlist", "id": link.token}, key=f"saved:{link.pk}:{saver.pk}"))


# ---------- new releases (reported by phones) ----------

def _clean_release(item) -> dict | None:
    if not isinstance(item, dict):
        return None
    key, artist, title = str(item.get("id") or ""), str(item.get("artist") or "").strip(), str(item.get("title") or "").strip()
    if key.startswith("yt:"):
        key = key[3:]
    if not _ID.match(key) or not artist or not title:
        return None
    year = item.get("year")
    year = year if isinstance(year, int) and 1900 < year < 3000 else None
    thumb = str(item.get("thumbnail") or "")
    return {"key": key, "artist": artist[:255], "artist_id": str(item.get("artistId") or "")[:64],
            "title": title[:500], "kind": str(item.get("kind") or "Album")[:16], "year": year,
            "thumbnail": thumb[:1000] if thumb.startswith("https://") else ""}


def releases_seen(reporter, items, now: datetime | None = None) -> dict:
    """POST me/releases-seen: store what this phone saw; push the new ones to the artist's other listeners."""
    now = now or timezone.now()
    year_now = now.year
    out = {"known": 0, "new": 0, "announced": 0}
    for raw in (items or [])[:RELEASES_PER_REPORT]:
        r = _clean_release(raw)
        if r is None or (r["year"] and r["year"] < year_now - 1):
            continue
        if KnownRelease.objects.filter(key=r["key"]).update(reports=F("reports") + 1):
            out["known"] += 1
            continue
        artist_key = r["artist"].lower()
        baseline = KnownRelease.objects.filter(artist_key=artist_key, first_seen__lte=now - RELEASE_BASELINE).exists()
        rel = KnownRelease.objects.create(artist_key=artist_key, **r)
        out["new"] += 1
        if baseline and (r["year"] is None or r["year"] >= year_now):
            KnownRelease.objects.filter(pk=rel.pk).update(announced=True)
            out["announced"] += 1
            reporter_id = reporter.pk
            _safe(lambda rel=rel: announce_release(rel, exclude=reporter_id))
    return out


def listens_to(user, artist: str, artist_id: str = "") -> bool:
    saved = SavedItem.objects.filter(user=user, kind="artist")
    if (artist_id and saved.filter(item_id=artist_id).exists()) or saved.filter(title__iexact=artist).exists():
        return True
    taste = TasteProfile.objects.filter(user=user).values_list("artists", flat=True).first() or {}
    lower = artist.lower()
    return any(isinstance(v, (int, float)) and v >= RELEASE_MIN_TASTE and k.lower() == lower for k, v in taste.items())


def announce_release(rel: KnownRelease, exclude=None) -> int:
    sent = 0
    for user in _push_users().exclude(pk=exclude):
        if not listens_to(user, rel.artist, rel.artist_id):
            continue
        status = push_service.notify(
            user, "release", f"New from {rel.artist}", f"{rel.title} · {rel.kind or 'Album'}. Tap to listen.",
            {"type": "album", "id": rel.key, "title": rel.title}, key=f"release:{rel.key}", image=rel.thumbnail)
        sent += status == "sent"
    return sent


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
    body = f"{duration_text(total)} of music" + (f" · top artist {top}" if top else "") + ". Tap for your stats."
    return push_service.notify(user, "recap", "Your week in bones", body, {"type": "stats"}, key=key, now=now)


def miss_you(user, now: datetime | None = None) -> str:
    now = now or timezone.now()
    last = PlaybackEvent.objects.filter(user=user).aggregate(m=Max("started_at"))["m"]
    if last is None or now - last < MISS_AFTER:
        return "active"
    if NotificationLog.objects.filter(user=user, kind="miss_you", status__in=push_service.COUNTED,
                                      sent_at__gte=now - MISS_EVERY).exists():
        return "recently"
    prefs = push_service.prefs_for(user)
    if push_service.local_now(prefs, now).hour not in MISS_HOURS:
        return "not_now"
    taste = TasteProfile.objects.filter(user=user).values_list("artists", flat=True).first() or {}
    top = max(taste, key=lambda k: taste[k] if isinstance(taste[k], (int, float)) else 0) if taste else ""
    body = (f"{top} and the rest of your favourites are waiting." if top else "Your favourites are waiting.")
    return push_service.notify(user, "miss_you", "Your bones miss the music", body, {"type": "home"},
                               key=f"miss:{now.date().isoformat()}", now=now)


def run_scheduled(job: str = "all", now: datetime | None = None) -> dict:
    now = now or timezone.now()
    out: dict = {"configured": push_service.configured()}
    if job in ("all", "queued"):
        out["queued"] = push_service.flush_queued(now)
    users = list(_push_users()) if job in ("all", "recap", "miss") else []
    if job in ("all", "recap"):
        out["recap"] = dict(Counter(weekly_recap(u, now) for u in users))
    if job in ("all", "miss"):
        out["miss"] = dict(Counter(miss_you(u, now) for u in users))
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
    return out


def news_recipients():
    users = []
    for u in _push_users():
        p = push_service.prefs_for(u)
        if p.enabled and p.categories.get("news", True):
            users.append(u)
    return users


def broadcast(title: str, body: str, link=None, dry_run: bool = True, kind: str = "news", key: str = "") -> dict:
    users = news_recipients()
    if dry_run:
        return {"dryRun": True, "count": len(users), "configured": push_service.configured()}
    data = clean_link(link)
    key = key or f"news:{uuid.uuid4().hex[:12]}"
    ids = [u.pk for u in users]

    def job():
        for u in get_user_model().objects.filter(pk__in=ids):
            push_service.notify(u, kind, title, body, data, key=key)
    _safe(job)
    return {"dryRun": False, "count": len(users), "configured": push_service.configured(), "key": key}


def app_release(version: str) -> dict:
    version = re.sub(r"[^0-9A-Za-z.\-]", "", version or "")[:20]
    if not version:
        return {"count": 0}
    return broadcast("A new Marrow is out", f"Version {version.lstrip('v')} is ready. Open Marrow to update.",
                     {"type": "update"}, dry_run=False, kind="app_release", key=f"app_release:{version}")


def admin_test(user) -> dict:
    status = push_service.notify(user, "test", "Test from Marrow", "Push notifications reach this phone. Tap to open Admin.",
                                 {"type": "admin"})
    return {"status": status, "devices": push_service.active_devices(user).count(), "configured": push_service.configured()}
