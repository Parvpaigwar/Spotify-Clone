"""Jam over a WebSocket (`/ws/jam/<token>`, 2026-12-31): play / pause / seek / song changes reach every member in
one network hop instead of a new HTTP request + a long-poll answer.

Served by marrow/asgi_app.py (uvicorn) in the SAME process as the Django API, so there is one SQLite writer and no
Redis: rooms live in memory (`Hub.rooms`: token → open sockets). A member's device opens the socket only while it is
in a Jam (after join / start over HTTP) and closes it on leave / end / logout.

Protocol (JSON text frames):
    client → {type:"hello", auth:<Marrow token>, version}       first frame (never the token in the URL: access logs)
    server → {type:"state", ...the same JSON as GET jams/<token>}   after hello and after every change, to everyone
    client → {type:"ping", t}  →  server {type:"pong", t, serverTime}   clock sync + heartbeat (every 20 s)
    client → {type:"sync"}  →  server {type:"state", ...}   (after a refused change, back in the foreground)
    client → {type:"state", id, positionMs?, playing?, at?, startAt?, song?, queue?}   (also "play" / "pause" /
             "seek" / "song" {record} as short forms; "queue_add" {song})
    server → {type:"ack", id, state:{...}} to the sender, or {type:"error", id?, code, message}
Changes are saved with services/jam_service.py (permission checks, version + 1). After the commit jam_service
calls `Hub.notify(token)` from whatever thread saved it (a socket action, or an HTTP request from an old app bundle
or a member on the long-poll fallback), and the room's state is read once and pushed to every socket in it.
"""

import asyncio
import json
import logging
import re
import time
from concurrent.futures import ThreadPoolExecutor

from django.conf import settings
from django.db import close_old_connections

from domain.interfaces import UpstreamError

from . import jam_service

log = logging.getLogger("marrow.jam_socket")

PATH = re.compile(r"^/ws/jam/([A-Za-z0-9_-]{8,32})/?$")
HELLO_TIMEOUT_S = 10
IDLE_TIMEOUT_S = 75  # nothing from the client for this long (it pings every 20 s) → closed
SEND_TIMEOUT_S = 10
MAX_FRAME = 16 * 1024
MAX_SOCKETS = 400
RATE_PER_S = 40  # frames per second per socket before it is closed

# DB work for the sockets runs here, never on the event loop (Django's ORM is sync).
_executor = ThreadPoolExecutor(max_workers=8, thread_name_prefix="jam-socket")


def _db(fn, *args):
    close_old_connections()
    try:
        return fn(*args)
    finally:
        close_old_connections()


async def run_db(fn, *args):
    return await asyncio.get_running_loop().run_in_executor(_executor, _db, fn, *args)


# ---------- DB helpers (run in the executor) ----------
def _authenticate(raw, token: str):
    """→ (user, jam_json) or raises UpstreamError."""
    from . import auth_service

    user = auth_service.user_for_token(raw) if isinstance(raw, str) and raw else None
    if user is None:
        raise UpstreamError("INVALID_TOKEN", "Your session has expired, log in again", status=401, source="marrow")
    jam_service._require_account(user)
    jam = jam_service.by_token(token)
    m = jam_service.membership(jam, user)
    if m is None:
        raise UpstreamError("NOT_A_MEMBER", "Join the Jam first", status=403, source="marrow")
    jam_service._touch(m)
    return user, jam_service.jam_json(jam, user)


def _room_state(token: str):
    """The Jam's state as its host sees it (None = the Jam is gone); per-viewer fields are patched per socket."""
    from ytmusic.models import Jam

    jam = Jam.objects.filter(token=token).select_related("host").first()
    if jam is None:
        return None
    return jam_service.jam_json(jam, jam.host)


def _touch(token: str, user) -> None:
    jam = jam_service.Jam.objects.filter(token=token).first()
    m = jam and jam_service.membership(jam, user)
    if m:
        jam_service._touch(m)


ACTIONS = {"state", "play", "pause", "seek", "song", "queue_add"}


def _act(token: str, user, msg: dict) -> dict:
    """Apply one client action → the sender's new state JSON."""
    kind = msg.get("type")
    jam = jam_service.get_for_member(token, user)
    if kind == "queue_add":
        jam = jam_service.add_to_queue(jam, user, msg.get("song"))
        return jam_service.jam_json(jam, user)
    body = {k: msg[k] for k in ("song", "queue", "positionMs", "playing", "at", "startAt") if k in msg}
    if kind == "play":
        body["playing"] = True
    elif kind == "pause":
        body["playing"] = False
    elif kind == "seek":
        body.pop("playing", None)
    elif kind == "song":
        body["song"] = msg.get("record", msg.get("song"))
        body.setdefault("positionMs", 0)
        body.setdefault("playing", True)
    jam = jam_service.set_state(jam, user, body)
    return jam_service.jam_json(jam, user)


# ---------- connections + rooms ----------
class Conn:
    def __init__(self, send, token: str):
        self._send = send
        self.token = token
        self.user = None
        self.closed = False
        self.last_touch = 0.0
        self._lock = asyncio.Lock()

    async def send_json(self, data: dict) -> None:
        if self.closed:
            return
        try:
            async with self._lock:
                await asyncio.wait_for(self._send({"type": "websocket.send", "text": json.dumps(data)}), SEND_TIMEOUT_S)
        except Exception:
            self.closed = True

    async def close(self, code: int = 1000) -> None:
        if self.closed:
            return
        self.closed = True
        try:
            await asyncio.wait_for(self._send({"type": "websocket.close", "code": code}), SEND_TIMEOUT_S)
        except Exception:
            pass


def viewer_state(base: dict, user) -> dict:
    is_host = base["host"] == user.id
    return {**base, "type": "state", "isHost": is_host, "canControl": is_host or base["everyoneControls"],
            "serverTime": jam_service.now_ms()}


class Hub:
    def __init__(self):
        self.rooms: dict[str, set[Conn]] = {}
        self.sent: dict[str, int] = {}  # last version pushed per room (HTTP + socket hooks can both fire)
        self.loop: asyncio.AbstractEventLoop | None = None
        self._running: set[str] = set()
        self._dirty: set[str] = set()

    def count(self) -> int:
        return sum(len(r) for r in self.rooms.values())

    def bind(self, loop) -> None:
        self.loop = loop
        jam_service.add_listener(self.notify)

    def notify(self, token: str) -> None:
        """Called after a Jam change was committed, from any thread."""
        loop = self.loop
        if loop is None or loop.is_closed():
            return
        try:
            loop.call_soon_threadsafe(self._schedule, token)
        except RuntimeError:
            pass

    def _schedule(self, token: str) -> None:
        if token not in self.rooms:
            return
        if token in self._running:
            self._dirty.add(token)  # one more round after the running one
            return
        self._running.add(token)
        asyncio.ensure_future(self._broadcast(token))

    async def _broadcast(self, token: str) -> None:
        try:
            while True:
                self._dirty.discard(token)
                conns = [c for c in self.rooms.get(token, ()) if c.user is not None]
                if not conns:
                    return
                base = await run_db(_room_state, token)
                if base is None:  # ended / last member left
                    await asyncio.gather(*(self._end(c) for c in conns))
                    return
                if base["version"] != self.sent.get(token):
                    self.sent[token] = base["version"]
                    members = {m["id"] for m in base["members"]}
                    await asyncio.gather(*(self._push(c, base, members) for c in conns))
                if token not in self._dirty:
                    return
        except Exception:
            log.exception("jam broadcast failed (%s…)", token[:6])
        finally:
            self._running.discard(token)

    async def _push(self, c: Conn, base: dict, members: set) -> None:
        if c.user.id not in members:
            await c.send_json({"type": "error", "code": "JAM_LEFT", "message": "You're not in this Jam any more"})
            await c.close(4403)
            return
        await c.send_json(viewer_state(base, c.user))

    async def _end(self, c: Conn) -> None:
        await c.send_json({"type": "error", "code": "JAM_ENDED", "message": "This Jam has ended"})
        await c.close(4404)

    def add(self, c: Conn) -> None:
        self.rooms.setdefault(c.token, set()).add(c)

    def remove(self, c: Conn) -> None:
        room = self.rooms.get(c.token)
        if room is not None:
            room.discard(c)
            if not room:
                self.rooms.pop(c.token, None)
                self.sent.pop(c.token, None)


hub = Hub()


def origin_allowed(headers: list) -> bool:
    """Marrow's own pages only (the website, the app's WebView origins, localhost dev servers in DEBUG). No Origin =
    not a browser (tests, tools): allowed, the Marrow token is still required."""
    origin = next((v.decode("latin-1") for k, v in headers if k == b"origin"), None)
    if origin is None:
        return True
    if origin in settings.CORS_ALLOWED_ORIGINS:
        return True
    return any(re.match(rx, origin) for rx in getattr(settings, "CORS_ALLOWED_ORIGIN_REGEXES", []))


async def serve(scope, receive, send) -> None:
    """One member's socket, from the handshake to the close."""
    loop = asyncio.get_running_loop()
    if hub.loop is not loop:  # first socket (or a new loop in tests)
        hub.bind(loop)
    first = await receive()
    if first.get("type") != "websocket.connect":
        return
    m = PATH.match(scope.get("path", ""))
    if not m or not origin_allowed(scope.get("headers", [])) or hub.count() >= MAX_SOCKETS:
        await send({"type": "websocket.close", "code": 4403})  # before accept = HTTP 403
        return
    await send({"type": "websocket.accept"})
    c = Conn(send, m.group(1))
    try:
        await _session(c, receive)
    finally:
        hub.remove(c)
        c.closed = True


async def _error(c: Conn, e: Exception, msg_id=None) -> None:
    if isinstance(e, UpstreamError):
        await c.send_json({"type": "error", "id": msg_id, "code": e.code, "message": str(e.message)})
    else:
        log.exception("jam socket action failed")
        await c.send_json({"type": "error", "id": msg_id, "code": "INTERNAL", "message": "Something went wrong"})


async def _next_frame(receive, timeout: float):
    """→ dict message, None (closed) or raises asyncio.TimeoutError."""
    while True:
        msg = await asyncio.wait_for(receive(), timeout)
        if msg["type"] == "websocket.disconnect":
            return None
        if msg["type"] != "websocket.receive":
            continue
        text = msg.get("text")
        if text is None and msg.get("bytes") is not None:
            text = msg["bytes"].decode("utf-8", "replace")
        if not text or len(text) > MAX_FRAME:
            return {"type": "__bad"}
        try:
            data = json.loads(text)
        except ValueError:
            return {"type": "__bad"}
        return data if isinstance(data, dict) else {"type": "__bad"}


async def _session(c: Conn, receive) -> None:
    # 1. hello
    try:
        hello = await _next_frame(receive, HELLO_TIMEOUT_S)
    except asyncio.TimeoutError:
        return await c.close(4408)
    if hello is None:
        return
    if hello.get("type") != "hello":
        await c.send_json({"type": "error", "code": "HELLO_FIRST", "message": "Send hello first"})
        return await c.close(4400)
    try:
        user, state = await run_db(_authenticate, hello.get("auth"), c.token)
    except Exception as e:
        await _error(c, e)
        code = getattr(e, "code", "")
        return await c.close({"INVALID_TOKEN": 4401, "JAM_ENDED": 4404}.get(code, 4403))
    c.user = user
    c.last_touch = time.monotonic()
    hub.add(c)
    await c.send_json({**state, "type": "state", "hello": True})

    # 2. frames until the socket closes
    window_start, frames = time.monotonic(), 0
    while not c.closed:
        try:
            msg = await _next_frame(receive, IDLE_TIMEOUT_S)
        except asyncio.TimeoutError:
            return await c.close(4408)
        if msg is None:
            return
        now = time.monotonic()
        if now - window_start >= 1:
            window_start, frames = now, 0
        frames += 1
        if frames > RATE_PER_S:
            return await c.close(4429)
        kind = msg.get("type")
        if kind == "ping":
            await c.send_json({"type": "pong", "t": msg.get("t"), "serverTime": jam_service.now_ms()})
            if now - c.last_touch >= jam_service.SEEN_EVERY_S:  # "active" in the member list, like the polls did
                c.last_touch = now
                try:
                    await run_db(_touch, c.token, user)
                except Exception:
                    pass
        elif kind in ACTIONS:
            msg_id = msg.get("id")
            try:
                state = await run_db(_act, c.token, user, msg)
                await c.send_json({"type": "ack", "id": msg_id, "state": {**state, "type": "state"}})
            except Exception as e:
                await _error(c, e, msg_id)
                if getattr(e, "code", "") in ("JAM_ENDED", "NOT_A_MEMBER"):
                    return await c.close(4404)
        elif kind in ("sync", "hello"):  # "send me the current state" (after a refused change, a resume)
            try:
                base = await run_db(_room_state, c.token)
            except Exception as e:
                await _error(c, e)
                continue
            if base is None:
                return await hub._end(c)
            await c.send_json(viewer_state(base, user))
        else:
            await c.send_json({"type": "error", "code": "BAD_REQUEST", "message": "Unknown message"})
