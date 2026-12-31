"""Jam: listen together in real time (Spotify Jam / Group Session, Discord listen-along, Syncplay's idea).

Model (ytmusic.Jam / JamMember): one shared TIMELINE per Jam, not a stream. The server never touches audio: it
stores {song, positionMs at positionAt (server epoch ms), playing, queue} and every member's device plays the song
itself through its own pipeline (app mode = the on-device link, web mode = the video player) and steers its own
player onto the timeline:
    expected position now = positionMs + (serverNow - positionAt)   while playing
                          = positionMs                              while paused
Clients learn the server clock NTP-style (`serverTime` in every answer; `GET jams/time` pings, the one with the
smallest round trip wins) and correct drift themselves (small → playbackRate nudge, big → seek).

Transport (2026-12-31) = a WebSocket per member while they are in a Jam (`/ws/jam/<token>`, services/jam_socket.py,
served by the same single process: marrow/asgi_app.py = uvicorn → sockets in asyncio, everything else → this
Django WSGI app in a thread pool). A change is saved here (version + 1) and, after the commit, every listener in
`_listeners` is called with the Jam's token: the socket rooms read the Jam once and push its state to every member
at once. HTTP-made changes (old app bundles, the fallback) go through the same hook, so mixed Jams stay in step.
Fallback (and old bundles) = HTTP long-polling (`GET jams/<token>?since=<version>&wait=25`): the request is held
until the Jam's version changes or the wait runs out. Changes wake the waiting threads through an in-process
Condition; waiters also re-read the version from the database every second. At most LONGPOLL_MAX requests wait at
once (the rest answer at once and the client retries after a pause), so the long polls never take every thread.

Timeline anchor: `positionMs` is where the song is at server time `positionAt`. A Play may anchor the timeline a
moment in the FUTURE (`at` = now + ~300 ms, sent by the client as `startAt`): members that are paused get the state
before that moment, seek to `positionMs` and start together at `positionAt`; the member who pressed Play keeps
playing (its own position at that moment is exactly `positionMs`). The formula still holds for everyone:
position now = positionMs + (serverNow - positionAt), also while that difference is negative.

Rules: login required (guest 403), ≤ 10 members, one Jam per user (starting / joining another leaves the old one).
Every member may Play / Pause / seek for everyone (developer's decision 2026-12-31). Changing the song (and the
Jam queue order) is the host's, or everyone's with `everyoneControls`. Any member can add songs to the queue.
The host leaving hands the Jam to the longest-standing member; End (host) closes it for everyone; the last member
leaving deletes it.
"""

import json
import secrets
import threading
import time
from datetime import timedelta

from django.db import transaction
from django.db.models import F
from django.utils import timezone

from domain.interfaces import UpstreamError
from ytmusic.models import Jam, JamMember

from .auth_service import GUEST_USERNAME
from .share_service import owner_json

SONG_MAX_BYTES = 4096
QUEUE_MAX = 50
WAIT_MAX_S = 25
LONGPOLL_MAX = 20
ACTIVE_S = 45  # a member whose device asked within this many seconds is "here"
SEEN_EVERY_S = 10  # last_seen is written at most this often per member

ANCHOR_MAX_MS = 2000  # a client's `at` / `startAt` may be at most this far from the server's now (else: now)

_changed = threading.Condition()
_waiters = threading.BoundedSemaphore(LONGPOLL_MAX)
_listeners: list = []  # fn(token) called after a Jam change was committed (services/jam_socket.py)


def add_listener(fn) -> None:
    if fn not in _listeners:
        _listeners.append(fn)


def remove_listener(fn) -> None:
    if fn in _listeners:
        _listeners.remove(fn)


def now_ms() -> int:
    return int(time.time() * 1000)


def _bad(message: str, status: int = 400, code: str = "BAD_REQUEST") -> UpstreamError:
    return UpstreamError(code, message, status=status, source="marrow")


def _require_account(user) -> None:
    if user.username.lower() == GUEST_USERNAME:
        raise _bad("Log in to start or join a Jam", 403, "LOGIN_REQUIRED")


def _notify(token: str | None = None) -> None:
    with _changed:
        _changed.notify_all()
    if token:
        for fn in list(_listeners):
            try:
                fn(token)
            except Exception:  # a listener must never break a save
                pass


def _after_commit_notify(token: str | None = None) -> None:
    transaction.on_commit(lambda: _notify(token))


# ---------- validation ----------
def clean_song(song) -> dict | None:
    """A playable song record (the same small shape search/recent stores: id, name, singer, image, song, videoId,
    duration, artists, album…). None = no song."""
    if song is None:
        return None
    if not isinstance(song, dict) or not str(song.get("id") or "").strip() or not str(song.get("name") or "").strip():
        raise _bad("song must be an object with id and name")
    if len(json.dumps(song)) > SONG_MAX_BYTES:
        raise _bad("song record is too big")
    return song


def clean_queue(queue) -> list:
    if not isinstance(queue, list):
        raise _bad("queue must be a list of songs")
    if len(queue) > QUEUE_MAX:
        raise _bad(f"at most {QUEUE_MAX} songs in the Jam queue")
    return [clean_song(s) for s in queue if s is not None]


def _position(value) -> int:
    try:
        return max(0, int(float(value)))
    except (TypeError, ValueError):
        raise _bad("positionMs must be a number")


# ---------- reads ----------
def can_control(jam: Jam, user) -> bool:
    """May change the song / take the queue (the host, or everyone when the host allows it)."""
    return jam.host_id == user.id or jam.everyone_controls


PLAYBACK_KEYS = {"positionMs", "playing", "at", "startAt"}  # Play / Pause / seek: every member may


def member_json(m: JamMember, jam: Jam, now=None) -> dict:
    now = now or timezone.now()
    return {**owner_json(m.user), "id": m.user_id, "isHost": m.user_id == jam.host_id,
            "active": (now - m.last_seen).total_seconds() <= ACTIVE_S}


def jam_json(jam: Jam, viewer) -> dict:
    members = list(jam.members.select_related("user"))
    now = timezone.now()
    return {
        "joined": True,
        "token": jam.token,
        "invitePath": f"/jam/{jam.token}",
        "version": jam.version,
        "host": jam.host_id,
        "isHost": jam.host_id == viewer.id,
        "everyoneControls": jam.everyone_controls,
        "canControl": can_control(jam, viewer),
        "canPlayPause": True,  # every member (2026-12-31); old bundles ignore it
        "maxMembers": Jam.MAX_MEMBERS,
        "members": [member_json(m, jam, now) for m in members],
        "state": state_json(jam),
        "queue": jam.queue or [],
        "serverTime": now_ms(),
    }


def state_json(jam: Jam) -> dict:
    now = now_ms()
    return {"song": jam.song, "positionMs": jam.position_ms, "positionAt": jam.position_at,
            "playing": jam.playing, "updatedBy": jam.updated_by_id,
            "startAt": jam.position_at if jam.playing and jam.position_at > now else None}


def invite_json(jam: Jam) -> dict:
    members = list(jam.members.select_related("user"))
    host = next((m.user for m in members if m.user_id == jam.host_id), jam.host)
    return {"joined": False, "token": jam.token, "host": owner_json(host),
            "members": [owner_json(m.user) for m in members], "memberCount": len(members),
            "maxMembers": Jam.MAX_MEMBERS, "full": len(members) >= Jam.MAX_MEMBERS,
            "song": jam.song, "playing": jam.playing, "serverTime": now_ms()}


def by_token(token: str) -> Jam:
    jam = Jam.objects.filter(token=token).first() if isinstance(token, str) and 0 < len(token) <= 32 else None
    if jam is None:
        raise _bad("This Jam has ended (or the link is wrong)", 404, "JAM_ENDED")
    return jam


def membership(jam: Jam, user) -> JamMember | None:
    if user is None:
        return None
    return JamMember.objects.filter(jam=jam, user=user).first()


def current(user) -> Jam | None:
    m = JamMember.objects.filter(user=user).select_related("jam").first()
    return m.jam if m else None


def _touch(m: JamMember) -> None:
    now = timezone.now()
    if (now - m.last_seen).total_seconds() >= SEEN_EVERY_S:
        JamMember.objects.filter(pk=m.pk).update(last_seen=now)


def _version(token: str) -> int | None:
    return Jam.objects.filter(token=token).values_list("version", flat=True).first()


def wait_for_change(token: str, since: int, wait_s: float) -> None:
    """Hold the request until the Jam's version differs from `since`, the Jam is gone, or `wait_s` passed."""
    wait_s = max(0.0, min(float(wait_s), WAIT_MAX_S))
    if wait_s <= 0 or not _waiters.acquire(blocking=False):
        return
    try:
        deadline = time.monotonic() + wait_s
        while True:
            v = _version(token)
            if v is None or v != since:
                return
            left = deadline - time.monotonic()
            if left <= 0:
                return
            with _changed:
                _changed.wait(timeout=min(1.0, left))
    finally:
        _waiters.release()


def read(token: str, user, since=None, wait_s: float = 0) -> dict:
    jam = by_token(token)
    m = membership(jam, user)
    if m is None:
        return invite_json(jam)
    if since is not None:
        try:
            since_v = int(since)
        except (TypeError, ValueError):
            since_v = None
        if since_v is not None and since_v == jam.version:
            wait_for_change(token, since_v, wait_s)
            jam = by_token(token)
            m = membership(jam, user)
            if m is None:
                raise _bad("You're not in this Jam any more", 404, "JAM_LEFT")
    _touch(m)
    return jam_json(jam, user)


# ---------- actions ----------
def _leave_quietly(user) -> None:
    """Leave whatever Jam the user is in (before starting / joining another)."""
    old = current(user)
    if old is not None:
        leave(old, user)


def create(user, body: dict) -> Jam:
    _require_account(user)
    song = clean_song(body.get("song"))
    queue = clean_queue(body.get("queue") or [])
    _leave_quietly(user)
    prune_stale()
    with transaction.atomic():
        jam = Jam.objects.create(token=secrets.token_urlsafe(16), host=user, song=song,
                                 position_ms=_position(body.get("positionMs") or 0), position_at=now_ms(),
                                 playing=bool(body.get("playing")) and song is not None, queue=queue,
                                 everyone_controls=bool(body.get("everyoneControls")), updated_by=user)
        JamMember.objects.create(jam=jam, user=user)
    return jam


def join(token: str, user) -> Jam:
    _require_account(user)
    jam = by_token(token)
    if membership(jam, user) is not None:
        return jam
    _leave_quietly(user)
    with transaction.atomic():
        jam = Jam.objects.select_for_update().filter(pk=jam.pk).first()
        if jam is None:
            raise _bad("This Jam has ended", 404, "JAM_ENDED")
        if JamMember.objects.filter(jam=jam).count() >= Jam.MAX_MEMBERS:
            raise _bad(f"This Jam is full ({Jam.MAX_MEMBERS} people)", 409, "JAM_FULL")
        JamMember.objects.create(jam=jam, user=user)
        Jam.objects.filter(pk=jam.pk).update(version=F("version") + 1)
        _after_commit_notify(jam.token)
    jam.refresh_from_db()
    from . import push_triggers  # push to the host: "<name> joined your Jam" (services/push_triggers.py)
    push_triggers.on_jam_join(jam, user)
    return jam


def leave(jam: Jam, user) -> bool:
    """Returns True when the Jam closed (the last member left). The host leaving hands the Jam over."""
    with transaction.atomic():
        JamMember.objects.filter(jam=jam, user=user).delete()
        rest = list(JamMember.objects.filter(jam=jam).order_by("joined_at", "id"))
        if not rest:
            Jam.objects.filter(pk=jam.pk).delete()
            _after_commit_notify(jam.token)
            return True
        fields = {"version": F("version") + 1}
        if jam.host_id == user.id:
            fields["host_id"] = rest[0].user_id
        Jam.objects.filter(pk=jam.pk).update(**fields)
        _after_commit_notify(jam.token)
    return False


def end(jam: Jam, user) -> None:
    if jam.host_id != user.id:
        raise _bad("Only the host can end the Jam", 403, "NOT_HOST")
    with transaction.atomic():
        Jam.objects.filter(pk=jam.pk).delete()
        _after_commit_notify(jam.token)


def get_for_member(token: str, user) -> Jam:
    jam = by_token(token)
    if membership(jam, user) is None:
        raise _bad("Join the Jam first", 403, "NOT_A_MEMBER")
    return jam


def _anchor(body: dict) -> int:
    """The server time the sent position refers to: `startAt` (a Play that starts everyone together a moment from
    now) or `at` (when the client read its player), if within ANCHOR_MAX_MS of now; else now (old clients send
    neither: the position is stamped on arrival, as before)."""
    now = now_ms()
    for key in ("startAt", "at"):
        v = body.get(key)
        if v is None:
            continue
        try:
            v = int(float(v))
        except (TypeError, ValueError):
            raise _bad(f"{key} must be a number (server epoch ms)")
        return v if abs(v - now) <= ANCHOR_MAX_MS else now
    return now


def set_state(jam: Jam, user, body: dict) -> Jam:
    """{song?, positionMs, playing, queue?, at?, startAt?}: a member changed playback. Play / Pause / seek
    (positionMs, playing) = every member; a new song or queue = only members who may control. The position refers
    to `startAt` / `at` (server ms) when sent, else to the moment it arrived."""
    if not can_control(jam, user) and not set(body) <= PLAYBACK_KEYS:
        raise _bad("Only the host changes the song in this Jam", 403, "NOT_ALLOWED")
    with transaction.atomic():
        jam = Jam.objects.select_for_update().get(pk=jam.pk)
        if "song" in body:
            jam.song = clean_song(body.get("song"))
        if "queue" in body:
            jam.queue = clean_queue(body.get("queue") or [])
        if "positionMs" in body:
            jam.position_ms = _position(body.get("positionMs"))
            jam.position_at = _anchor(body)
        else:  # no position sent: keep the timeline running from where it is now
            now = now_ms()
            if jam.playing:
                jam.position_ms = max(0, jam.position_ms + now - jam.position_at)
            jam.position_at = now
        if "playing" in body:
            jam.playing = bool(body.get("playing")) and jam.song is not None
        if not jam.playing and jam.position_at != now_ms():
            # paused: the position is fixed; stamp it now (a paused timeline anchored in the future would read as
            # "starting soon")
            jam.position_at = now_ms()
        jam.version += 1
        jam.updated_by = user
        jam.save()
        _after_commit_notify(jam.token)
    return jam


def add_to_queue(jam: Jam, user, song) -> Jam:
    song = clean_song(song)
    if song is None:
        raise _bad("song is required")
    with transaction.atomic():
        jam = Jam.objects.select_for_update().get(pk=jam.pk)
        if len(jam.queue or []) >= QUEUE_MAX:
            raise _bad(f"The Jam queue is full ({QUEUE_MAX} songs)", 409, "QUEUE_FULL")
        jam.queue = [*(jam.queue or []), {**song, "addedBy": user.id}]
        jam.version += 1
        jam.save(update_fields=["queue", "version", "updated_at"])
        _after_commit_notify(jam.token)
    return jam


def settings_update(jam: Jam, user, body: dict) -> Jam:
    if jam.host_id != user.id:
        raise _bad("Only the host can change who controls the Jam", 403, "NOT_HOST")
    if "everyoneControls" in body:
        with transaction.atomic():
            Jam.objects.filter(pk=jam.pk).update(everyone_controls=bool(body["everyoneControls"]), version=F("version") + 1)
            _after_commit_notify(jam.token)
        jam.refresh_from_db()
    return jam


def prune_stale(days: int = 1) -> int:
    """Jams nobody asked about for `days` (every device closed): deleted. Called on Jam creation (cheap)."""
    cutoff = timezone.now() - timedelta(days=days)
    stale = Jam.objects.exclude(members__last_seen__gte=cutoff).filter(updated_at__lt=cutoff)
    n = stale.count()
    if n:
        stale.delete()
    return n
