"""Jam WebSocket (services/jam_socket.py through marrow/asgi_app.py): driven with an in-memory ASGI connection."""

import asyncio
import json

from asgiref.sync import sync_to_async
from django.test import TransactionTestCase, override_settings

from marrow.asgi_app import application
from services import jam_service, jam_socket
from ytmusic.models import Jam

from .test_accounts import PASSWORD
from .test_jam import SONG, SONG2


class FakeSocket:
    def __init__(self, token, origin=None):
        self.inq, self.out = asyncio.Queue(), asyncio.Queue()
        headers = [(b"origin", origin.encode())] if origin else []
        scope = {"type": "websocket", "path": f"/ws/jam/{token}", "headers": headers, "scheme": "ws"}
        self.task = asyncio.ensure_future(application(scope, self.inq.get, self.out.put))
        self.inq.put_nowait({"type": "websocket.connect"})
        self.closed = None

    async def send(self, data):
        await self.inq.put({"type": "websocket.receive", "text": json.dumps(data)})

    async def recv(self, timeout=5):
        """Next JSON frame; {"close": code} when the server closed; skips the accept."""
        while True:
            msg = await asyncio.wait_for(self.out.get(), timeout)
            if msg["type"] == "websocket.accept":
                continue
            if msg["type"] == "websocket.close":
                self.closed = msg.get("code")
                return {"close": msg.get("code")}
            return json.loads(msg["text"])

    async def recv_type(self, kind, timeout=5):
        while True:
            m = await self.recv(timeout)
            if m.get("type") == kind or "close" in m:
                return m

    async def hello(self, auth, version=0):
        await self.send({"type": "hello", "auth": auth, "version": version})
        return await self.recv()

    async def disconnect(self):
        await self.inq.put({"type": "websocket.disconnect", "code": 1000})
        await asyncio.wait_for(self.task, 5)


@override_settings(ALLOW_GUEST=False)
class JamSocketTests(TransactionTestCase):
    def setUp(self):
        from accounts.models import User
        from services import auth_service
        self.alice = User.objects.create_user(username="alice", email="alice@example.com", password=PASSWORD)
        self.bob = User.objects.create_user(username="bob", email="bob@example.com", password=PASSWORD)
        self.cara = User.objects.create_user(username="cara", email="cara@example.com", password=PASSWORD)
        self.ta, self.tb, self.tc = (auth_service.issue_token(u) for u in (self.alice, self.bob, self.cara))
        self.jam = jam_service.create(self.alice, {"song": SONG, "positionMs": 5000, "playing": True})
        jam_service.join(self.jam.token, self.bob)

    async def test_hello_ping_and_play_pause_reach_everyone(self):
        tok = self.jam.token
        a, b = FakeSocket(tok), FakeSocket(tok)
        sa, sb = await a.hello(self.ta), await b.hello(self.tb)
        self.assertEqual(sa["type"], "state")
        self.assertTrue(sa["hello"] and sa["isHost"] and sa["canControl"])
        self.assertFalse(sb["isHost"] or sb["canControl"])
        self.assertEqual(sb["state"]["song"]["id"], SONG["id"])
        await b.send({"type": "ping", "t": 123})
        pong = await b.recv()
        self.assertEqual((pong["type"], pong["t"]), ("pong", 123))
        self.assertGreater(pong["serverTime"], 0)
        # bob (no control) pauses: allowed for everyone; ack to bob, state to alice
        await b.send({"type": "pause", "id": 1, "positionMs": 61000})
        ack = await b.recv_type("ack")
        self.assertEqual(ack["id"], 1)
        self.assertFalse(ack["state"]["state"]["playing"])
        pushed = await a.recv_type("state")
        self.assertFalse(pushed["state"]["playing"])
        self.assertEqual(pushed["state"]["positionMs"], 61000)
        self.assertTrue(pushed["isHost"])
        # alice plays with a start a moment ahead: everyone gets startAt
        start = jam_service.now_ms() + 300
        await a.send({"type": "play", "id": 2, "positionMs": 61000, "startAt": start})
        self.assertEqual((await a.recv_type("ack"))["state"]["state"]["startAt"], start)
        got = await b.recv_type("state")
        while got["state"]["playing"] is False:  # the pause broadcast may come first
            got = await b.recv_type("state")
        self.assertEqual(got["state"]["positionAt"], start)
        self.assertEqual(got["state"]["startAt"], start)
        # bob may not change the song
        await b.send({"type": "song", "id": 3, "record": SONG2})
        err = await b.recv_type("error")
        self.assertEqual((err["code"], err["id"]), ("NOT_ALLOWED", 3))
        await a.disconnect()
        await b.disconnect()
        self.assertEqual(jam_socket.hub.rooms.get(tok), None)

    async def test_http_changes_reach_socket_members(self):
        """An old app bundle (or the long-poll fallback) changes the Jam over HTTP: socket members hear it."""
        tok = self.jam.token
        b = FakeSocket(tok)
        await b.hello(self.tb)
        jam = await sync_to_async(Jam.objects.get)(token=tok)
        await sync_to_async(jam_service.set_state, thread_sensitive=False)(jam, self.alice, {"song": SONG2, "positionMs": 0, "playing": True})
        got = await b.recv_type("state")
        self.assertEqual(got["state"]["song"]["id"], SONG2["id"])
        await sync_to_async(jam_service.add_to_queue, thread_sensitive=False)(jam, self.alice, SONG)
        got = await b.recv_type("state")
        self.assertEqual(got["queue"][0]["id"], SONG["id"])
        # host ends it: JAM_ENDED + close
        jam = await sync_to_async(Jam.objects.get)(token=tok)
        await sync_to_async(jam_service.end, thread_sensitive=False)(jam, self.alice)
        err = await b.recv_type("error")
        self.assertEqual(err["code"], "JAM_ENDED")
        self.assertEqual((await b.recv())["close"], 4404)

    async def test_leaving_member_is_told_and_closed(self):
        tok = self.jam.token
        a, b = FakeSocket(tok), FakeSocket(tok)
        await a.hello(self.ta)
        await b.hello(self.tb)
        jam = await sync_to_async(Jam.objects.get)(token=tok)
        await sync_to_async(jam_service.leave, thread_sensitive=False)(jam, self.bob)
        err = await b.recv_type("error")
        self.assertEqual(err["code"], "JAM_LEFT")
        got = await a.recv_type("state")
        self.assertEqual([m["username"] for m in got["members"]], ["alice"])
        await a.disconnect()

    async def test_refused_connections(self):
        tok = self.jam.token
        # wrong token / not a member / unknown Jam / no hello / foreign origin
        s = FakeSocket(tok)
        self.assertEqual((await s.hello("nope"))["code"], "INVALID_TOKEN")
        self.assertEqual((await s.recv())["close"], 4401)
        s = FakeSocket(tok)
        self.assertEqual((await s.hello(self.tc))["code"], "NOT_A_MEMBER")
        self.assertEqual((await s.recv())["close"], 4403)
        s = FakeSocket("nope-nope-nope")
        self.assertEqual((await s.hello(self.ta))["code"], "JAM_ENDED")
        s = FakeSocket(tok)
        await s.send({"type": "ping"})
        self.assertEqual((await s.recv())["code"], "HELLO_FIRST")
        s = FakeSocket(tok, origin="https://evil.example")
        self.assertEqual(await s.recv(), {"close": 4403})
        s = FakeSocket(tok, origin="https://marrow.fly.dev")
        self.assertEqual((await s.hello(self.ta))["type"], "state")
        await s.disconnect()
        s = FakeSocket(tok, origin="https://localhost")  # the Android app's WebView
        self.assertEqual((await s.hello(self.ta))["type"], "state")
        await s.disconnect()

    async def test_bad_frames(self):
        tok = self.jam.token
        s = FakeSocket(tok)
        await s.hello(self.ta)
        await s.inq.put({"type": "websocket.receive", "text": "not json"})
        self.assertEqual((await s.recv())["code"], "BAD_REQUEST")
        await s.send({"type": "seek", "id": 9, "positionMs": "x"})
        self.assertEqual((await s.recv_type("error"))["code"], "BAD_REQUEST")
        await s.send({"type": "sync"})
        self.assertEqual((await s.recv_type("state"))["token"], tok)
        await s.disconnect()
