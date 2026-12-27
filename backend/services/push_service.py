"""Push notifications to the Android app: Firebase Cloud Messaging HTTP v1 (Claude.md "Push notifications",
docs/PUSH_SETUP.md).

- Credentials: env FIREBASE_SERVICE_ACCOUNT = the service-account key JSON (raw or base64). Unset → every send is
  a no-op with one clear log line, so the hosted server keeps working before the Firebase setup.
- OAuth2: a JWT signed with the key (PyJWT + cryptography, RS256) is exchanged at Google's token endpoint for an
  access token (scope firebase.messaging), cached until a minute before it expires.
- `notify(user, kind, ...)` is the ONE door every trigger goes through: the listener's devices, their settings
  (master switch, category, quiet hours in the phone's time zone), dedupe keys, daily caps (5 a local day + 2.5 h
  apart; friend events 10 / 24 h on their own), then FCM. A dead token
  (UNREGISTERED / invalid registration token / sender mismatch) disables that device.
- Sending happens on one background thread (`dispatch`), so a follow / Jam join never waits on Google; under
  `manage.py test` it runs inline.
- The server never talks to YouTube for this (Claude.md rule): every push is built from Marrow's own data.
"""

from __future__ import annotations

import base64
import json
import logging
import queue
import sys
import threading
import time
from datetime import datetime, timedelta, timezone as dt_timezone

import httpx
import jwt
from django.conf import settings
from django.db import close_old_connections
from django.utils import timezone

from ytmusic.models import NotificationLog, NotificationPrefs, PushDevice

log = logging.getLogger("push")

FCM_SCOPE = "https://www.googleapis.com/auth/firebase.messaging"
FCM_URL = "https://fcm.googleapis.com/v1/projects/{project}/messages:send"
GOOGLE_TOKEN_URI = "https://oauth2.googleapis.com/token"
TIMEOUT = 10

CATEGORIES = ("song_of_day", "friends", "recap", "reminders", "news")
# kind → settings category (None = not a category: the admin's test and a message to one listener; only the
# master switch applies to those)
KIND_CATEGORY = {
    "follow": "friends", "jam_join": "friends", "blend_join": "friends", "playlist_saved": "friends",
    "song_of_day": "song_of_day", "recap": "recap", "come_back": "reminders",
    # the other daily song pushes (subah / dopahar / shaam / raat, push_triggers.SLOTS) use the same switch
    "song_morning": "song_of_day", "song_afternoon": "song_of_day", "song_evening": "song_of_day",
    "song_night": "song_of_day",
    "news": "news", "app_release": "news", "test": None, "admin_message": None,
}
FRIEND_KINDS = {k for k, c in KIND_CATEGORY.items() if c == "friends"}
UNCAPPED = {"test", "news", "app_release", "admin_message"}  # deliberate admin sends + app news
# Android notification channels (created by the app, core/push.service.ts CHANNELS; ids must match)
CHANNEL = {"song_of_day": "marrow_song_of_day", "friends": "marrow_friends", "recap": "marrow_recaps",
           "reminders": "marrow_recaps", "news": "marrow_news", None: "marrow_news"}
ICON = "ic_stat_marrow"  # res/drawable/ic_stat_marrow.xml (monochrome skull)
COLOR = "#9B6BFF"

DAILY_CAP = 5  # non-friend pushes per listener per local calendar day (user decision 2026-12-27: up to 5 a day)
SPACING = timedelta(hours=2, minutes=30)  # at least this long between two non-friend pushes
SPACING_EXEMPT = {"song_of_day"}  # always goes out in its window (the others wait 2.5 h after it instead)
FRIENDS_DAILY_CAP = 10  # friend events have their own, larger cap
QUEUE_MAX_AGE = timedelta(hours=14)  # a held (quiet hours) push older than this is dropped
COUNTED = ("sent", "queued")  # statuses that count for caps and dedupe


# ---------- credentials + OAuth2 access token ----------

_creds_cache: dict = {"raw": None, "value": None}
_token_cache: dict = {"token": None, "exp": 0.0, "email": None}
_token_lock = threading.Lock()


def credentials() -> dict | None:
    """The parsed service account (project_id, client_email, private_key, token_uri) or None when not set up."""
    raw = (getattr(settings, "FIREBASE_SERVICE_ACCOUNT", "") or "").strip()
    if not raw:
        return None
    if _creds_cache["raw"] == raw:
        return _creds_cache["value"]
    value = None
    for text in (raw, _b64(raw)):
        if not text:
            continue
        try:
            data = json.loads(text)
        except ValueError:
            continue
        if isinstance(data, dict) and data.get("client_email") and data.get("private_key") and data.get("project_id"):
            value = data
            break
    if value is None:
        log.warning("push: FIREBASE_SERVICE_ACCOUNT is set but is not a service-account JSON (raw or base64)")
    _creds_cache.update(raw=raw, value=value)
    return value


def _b64(raw: str) -> str | None:
    try:
        return base64.b64decode(raw + "=" * (-len(raw) % 4)).decode("utf-8")
    except Exception:
        return None


def configured() -> bool:
    return credentials() is not None


def access_token(force: bool = False) -> str:
    creds = credentials()
    if creds is None:
        raise RuntimeError("push not configured")
    with _token_lock:
        now = time.time()
        if (not force and _token_cache["token"] and _token_cache["email"] == creds["client_email"]
                and _token_cache["exp"] - 60 > now):
            return _token_cache["token"]
        token_uri = creds.get("token_uri") or GOOGLE_TOKEN_URI
        assertion = jwt.encode({"iss": creds["client_email"], "scope": FCM_SCOPE, "aud": token_uri,
                                "iat": int(now), "exp": int(now) + 3600},
                               creds["private_key"], algorithm="RS256",
                               headers={"kid": creds.get("private_key_id")} if creds.get("private_key_id") else None)
        r = httpx.post(token_uri, data={"grant_type": "urn:ietf:params:oauth:grant-type:jwt-bearer", "assertion": assertion},
                       timeout=TIMEOUT)
        if r.status_code != 200:
            raise RuntimeError(f"Google token endpoint answered {r.status_code}")
        body = r.json()
        _token_cache.update(token=body["access_token"], exp=now + int(body.get("expires_in", 3600)),
                            email=creds["client_email"])
        return _token_cache["token"]


def reset_caches() -> None:
    """Tests: forget the parsed key and the access token."""
    _creds_cache.update(raw=None, value=None)
    _token_cache.update(token=None, exp=0.0, email=None)


# ---------- one FCM message ----------

DEAD_CODES = {"UNREGISTERED", "SENDER_ID_MISMATCH"}


def build_message(token: str, title: str, body: str, data: dict, category: str | None, key: str = "",
                  image: str = "") -> dict:
    note = {"channel_id": CHANNEL.get(category, "marrow_news"), "icon": ICON, "color": COLOR}
    if key:
        note["tag"] = key[:64]  # the same key replaces an older notification on the phone instead of stacking
    if image:
        note["image"] = image
    return {"message": {
        "token": token,
        "notification": {"title": title, "body": body},
        "data": {k: str(v) for k, v in data.items() if v is not None},
        "android": {"priority": "high" if category in ("friends", None) else "normal",
                    "ttl": "86400s", "notification": note},
    }}


def send_one(message: dict) -> tuple[bool, str]:
    """POST one message → (ok, error code). Error codes: UNREGISTERED / INVALID_TOKEN / SENDER_ID_MISMATCH = the
    device is dead; anything else = this send failed."""
    creds = credentials()
    url = FCM_URL.format(project=creds["project_id"])
    for attempt in (0, 1):
        try:
            r = httpx.post(url, json=message, headers={"Authorization": f"Bearer {access_token(force=attempt == 1)}"},
                           timeout=TIMEOUT)
        except (httpx.HTTPError, RuntimeError) as e:
            log.warning("push: send failed: %s", type(e).__name__)
            return False, "NETWORK"
        if r.status_code == 200:
            return True, ""
        if r.status_code == 401 and attempt == 0:
            continue  # stale access token: fetch a fresh one once
        return False, _error_code(r)
    return False, "AUTH"


def _error_code(r) -> str:
    try:
        err = r.json().get("error", {})
    except ValueError:
        return f"HTTP_{r.status_code}"
    codes = [d.get("errorCode") for d in err.get("details", []) if isinstance(d, dict) and d.get("errorCode")]
    status = err.get("status") or ""
    message = (err.get("message") or "").lower()
    for code in codes:
        if code in DEAD_CODES:
            return code
    if (status == "INVALID_ARGUMENT" or "INVALID_ARGUMENT" in codes) and "token" in message:
        return "INVALID_TOKEN"
    if status == "NOT_FOUND" and "token" in message:
        return "UNREGISTERED"
    return codes[0] if codes else (status or f"HTTP_{r.status_code}")


# ---------- settings ----------

def prefs_for(user) -> NotificationPrefs:
    prefs, _ = NotificationPrefs.objects.get_or_create(user=user)
    return prefs


def prefs_json(prefs: NotificationPrefs) -> dict:
    return {
        "enabled": prefs.enabled,
        "categories": {c: bool(prefs.categories.get(c, True)) for c in CATEGORIES},
        "quietHours": {"enabled": prefs.quiet_enabled, "start": prefs.quiet_start, "end": prefs.quiet_end},
        "tz": prefs.tz, "tzOffset": prefs.tz_offset,
    }


def _hhmm(value, fallback: str) -> str:
    if isinstance(value, str) and len(value) == 5 and value[2] == ":":
        h, m = value[:2], value[3:]
        if h.isdigit() and m.isdigit() and int(h) < 24 and int(m) < 60:
            return value
    return fallback


def update_prefs(user, body: dict) -> dict:
    prefs = prefs_for(user)
    if isinstance(body.get("enabled"), bool):
        prefs.enabled = body["enabled"]
    cats = body.get("categories")
    if isinstance(cats, dict):
        prefs.categories = {**prefs.categories, **{c: bool(v) for c, v in cats.items() if c in CATEGORIES and isinstance(v, bool)}}
    quiet = body.get("quietHours")
    if isinstance(quiet, dict):
        if isinstance(quiet.get("enabled"), bool):
            prefs.quiet_enabled = quiet["enabled"]
        prefs.quiet_start = _hhmm(quiet.get("start"), prefs.quiet_start)
        prefs.quiet_end = _hhmm(quiet.get("end"), prefs.quiet_end)
    if isinstance(body.get("tz"), str) and len(body["tz"]) <= 64:
        prefs.tz = body["tz"]
    if isinstance(body.get("tzOffset"), int) and -840 <= body["tzOffset"] <= 840:
        prefs.tz_offset = body["tzOffset"]
    prefs.save()
    return prefs_json(prefs)


def local_now(prefs: NotificationPrefs, now: datetime | None = None) -> datetime:
    """Now in the listener's phone time zone (IANA name if the server knows it, else the reported offset)."""
    now = now or timezone.now()
    if prefs.tz:
        try:
            from zoneinfo import ZoneInfo
            return now.astimezone(ZoneInfo(prefs.tz))
        except Exception:
            pass
    return now.astimezone(dt_timezone(timedelta(minutes=prefs.tz_offset)))


def in_quiet_hours(prefs: NotificationPrefs, now: datetime | None = None) -> bool:
    if not prefs.quiet_enabled or prefs.quiet_start == prefs.quiet_end:
        return False
    t = local_now(prefs, now)
    minute = t.hour * 60 + t.minute
    start = int(prefs.quiet_start[:2]) * 60 + int(prefs.quiet_start[3:])
    end = int(prefs.quiet_end[:2]) * 60 + int(prefs.quiet_end[3:])
    return start <= minute < end if start < end else (minute >= start or minute < end)


# ---------- devices ----------

def register_device(user, auth_token, token: str, platform: str, app_version: str) -> PushDevice:
    token = (token or "").strip()
    device, _ = PushDevice.objects.update_or_create(token=token, defaults={
        "user": user, "auth_token": auth_token, "platform": (platform or "android")[:16],
        "app_version": (app_version or "")[:32], "disabled_at": None})
    return device


def unregister_device(user, token: str | None) -> int:
    rows = PushDevice.objects.filter(user=user)
    if token:
        rows = rows.filter(token=token)
    return rows.delete()[0]


def active_devices(user):
    return PushDevice.objects.filter(user=user, disabled_at__isnull=True)


# ---------- the one door ----------

def local_day_start(prefs: NotificationPrefs, now: datetime) -> datetime:
    """Midnight of the listener's current local day (the daily cap counts per local calendar day: a rolling 24 h
    window would block today's 08:37 push because yesterday's ran at 08:45)."""
    local = local_now(prefs, now)
    return local.replace(hour=0, minute=0, second=0, microsecond=0)


def _blocked(user, kind: str, key: str, now: datetime, day_start: datetime | None = None) -> str | None:
    logs = NotificationLog.objects.filter(user=user, status__in=COUNTED)
    if key and logs.filter(key=key).exists():
        return "duplicate"
    if kind in UNCAPPED:
        return None  # the admin's test / messages and app news: not capped (rare and deliberate)
    if kind in FRIEND_KINDS:
        day = logs.filter(sent_at__gt=now - timedelta(hours=24), sent_at__lte=now)
        return "capped" if day.filter(kind__in=FRIEND_KINDS).count() >= FRIENDS_DAILY_CAP else None
    # one per kind per day: a 20 h window, so a daily push that ran a little later yesterday still goes out today
    if logs.filter(kind=kind, sent_at__gt=now - timedelta(hours=20)).exists():
        return "capped"
    others = logs.exclude(kind__in=FRIEND_KINDS | UNCAPPED)
    since = day_start if day_start is not None else now - timedelta(hours=24)
    if others.filter(sent_at__gte=since, sent_at__lte=now).count() >= DAILY_CAP:
        return "capped"
    if kind not in SPACING_EXEMPT and others.filter(sent_at__gt=now - SPACING, sent_at__lte=now).exists():
        return "too_soon"
    return None


def notify(user, kind: str, title: str, body: str, data: dict | None = None, key: str = "", image: str = "",
           now: datetime | None = None) -> str:
    """Decide and send one push. Returns what happened: sent | queued | failed | unconfigured | no_devices |
    off | duplicate | capped | too_soon."""
    now = now or timezone.now()
    category = KIND_CATEGORY.get(kind, "news")
    devices = list(active_devices(user))
    if not devices:
        return "no_devices"
    prefs = prefs_for(user)
    if (kind != "test" and not prefs.enabled) or (category is not None and not prefs.categories.get(category, True)):
        return "off"
    reason = _blocked(user, kind, key, now, local_day_start(prefs, now))
    if reason:
        return reason
    data = {"type": "home", **(data or {})}
    fields = dict(user=user, kind=kind, key=key[:160], title=title[:200], body=body[:400],
                  payload={"data": data, "image": image}, sent_at=now)
    if category is not None and in_quiet_hours(prefs, now):
        NotificationLog.objects.create(status="queued", **fields)
        return "queued"
    if not configured():
        log.info("push: FIREBASE_SERVICE_ACCOUNT not set, not sending %s to user %s (see docs/PUSH_SETUP.md)", kind, user.pk)
        NotificationLog.objects.create(status="unconfigured", **fields)
        return "unconfigured"
    status, count = _deliver(devices, title, body, data, category, key, image)
    NotificationLog.objects.create(status=status, devices=count, **fields)
    return status


def _deliver(devices, title, body, data, category, key, image) -> tuple[str, int]:
    ok = 0
    for d in devices:
        sent, code = send_one(build_message(d.token, title, body, data, category, key, image))
        if sent:
            ok += 1
        elif code in ("UNREGISTERED", "INVALID_TOKEN", "SENDER_ID_MISMATCH"):
            PushDevice.objects.filter(pk=d.pk).update(disabled_at=timezone.now())
            log.info("push: device %s disabled (%s)", d.pk, code)
        else:
            log.warning("push: %s to device %s failed: %s", data.get("type"), d.pk, code)
    return ("sent" if ok else "failed"), ok


def flush_queued(now: datetime | None = None) -> dict:
    """Send the pushes held back by quiet hours once they are over; too old ones are dropped."""
    now = now or timezone.now()
    out = {"sent": 0, "dropped": 0, "waiting": 0}
    for entry in NotificationLog.objects.filter(status="queued").select_related("user").order_by("sent_at", "id")[:500]:
        if now - entry.sent_at > QUEUE_MAX_AGE:
            NotificationLog.objects.filter(pk=entry.pk).update(status="dropped")
            out["dropped"] += 1
            continue
        prefs = prefs_for(entry.user)
        category = KIND_CATEGORY.get(entry.kind, "news")
        if (entry.kind != "test" and not prefs.enabled) or (category and not prefs.categories.get(category, True)):
            NotificationLog.objects.filter(pk=entry.pk).update(status="dropped")
            out["dropped"] += 1
            continue
        if in_quiet_hours(prefs, now):
            out["waiting"] += 1
            continue
        devices = list(active_devices(entry.user))
        if not devices or not configured():
            NotificationLog.objects.filter(pk=entry.pk).update(status="dropped" if not devices else "unconfigured")
            out["dropped"] += 1
            continue
        payload = entry.payload or {}
        status, count = _deliver(devices, entry.title, entry.body, payload.get("data") or {"type": "home"}, category,
                                 entry.key, payload.get("image") or "")
        NotificationLog.objects.filter(pk=entry.pk).update(status=status, devices=count)
        out["sent"] += status == "sent"
    return out


# ---------- background dispatch ----------

INLINE = "test" in sys.argv
_jobs: "queue.Queue" = queue.Queue(maxsize=2000)
_thread = None
_thread_lock = threading.Lock()


def _run():
    while True:
        job = _jobs.get()
        try:
            job()
        except Exception:
            log.exception("push job failed")
        finally:
            close_old_connections()


def dispatch(job) -> None:
    """Run `job` (a push trigger) off the request thread. Errors are logged, never raised to the caller."""
    if INLINE:
        try:
            job()
        except Exception:
            log.exception("push job failed")
        return
    global _thread
    with _thread_lock:
        if _thread is None or not _thread.is_alive():
            _thread = threading.Thread(target=_run, name="marrow-push", daemon=True)
            _thread.start()
    try:
        _jobs.put_nowait(job)
    except queue.Full:
        log.warning("push queue full, dropping a job")


# ---------- admin ----------

def stats() -> dict:
    from django.db.models import Count, Max, Min, Q

    now = timezone.now()
    day = NotificationLog.objects.filter(sent_at__gte=now - timedelta(hours=24))
    active = PushDevice.objects.filter(disabled_at__isnull=True)
    recent = NotificationLog.objects.select_related("user").order_by("-sent_at", "-id")[:20]
    # what admins sent (broadcasts + messages to one listener), one row per send
    sends = (NotificationLog.objects.filter(kind__in=("news", "admin_message"))
             .values("key").annotate(
                 kind=Max("kind"), title=Max("title"), body=Max("body"), at=Min("sent_at"), people=Count("user", distinct=True),
                 user=Max("user__username"), sent=Count("id", filter=Q(status="sent")),
                 failed=Count("id", filter=Q(status="failed")), queued=Count("id", filter=Q(status="queued")),
                 unconfigured=Count("id", filter=Q(status="unconfigured")))
             .order_by("-at")[:30])
    return {
        "configured": configured(),
        "devices": active.count(),
        "listeners": active.values("user").distinct().count(),
        "disabledDevices": PushDevice.objects.filter(disabled_at__isnull=False).count(),
        "sentToday": day.filter(status="sent").count(),
        "queued": NotificationLog.objects.filter(status="queued").count(),
        "failedToday": day.filter(status="failed").count(),
        "byKind": {k: day.filter(kind=k, status="sent").count() for k in KIND_CATEGORY if day.filter(kind=k).exists()},
        "recent": [{"id": e.id, "user": e.user.username, "kind": e.kind, "title": e.title, "status": e.status,
                    "at": e.sent_at, "devices": e.devices} for e in recent],
        "sends": [{"key": r["key"], "audience": r["user"] if r["kind"] == "admin_message" else "Everyone",
                   "title": r["title"], "body": r["body"], "at": r["at"], "people": r["people"], "sent": r["sent"],
                   "failed": r["failed"], "queued": r["queued"], "notSent": r["unconfigured"]} for r in sends],
    }
