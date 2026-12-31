"""Jam: listen together in real time (jams/*)."""

import threading
import time

from django.test import TestCase, TransactionTestCase, override_settings

from services import jam_service
from ytmusic.models import Jam, JamMember

from .test_accounts import PASSWORD, get, post

API = "/api/v1"
SONG = {"id": "yt:Kf5pXDhx5Vc", "name": "End of Beginning", "singer": "Djo", "image": "", "song": "", "videoId": "Kf5pXDhx5Vc", "duration": 160}
SONG2 = {"id": "itunes:123", "name": "Other", "singer": "X", "image": "", "song": "https://p.example/x.m4a", "duration": 100}


class Base(TestCase):
    def user(self, name):
        r = post(self.client, f"{API}/auth/signup", {"username": name, "password": PASSWORD})
        self.assertEqual(r.status_code, 201, r.content)
        return r.json()["token"]

    def start(self, token, **body):
        r = post(self.client, f"{API}/jams", {"song": SONG, "positionMs": 5000, "playing": True, **body}, token)
        self.assertEqual(r.status_code, 201, r.content)
        return r.json()

    def patch(self, path, data, token):
        import json
        return self.client.patch(path, json.dumps(data), content_type="application/json", HTTP_AUTHORIZATION=f"Token {token}")


@override_settings(ALLOW_GUEST=False)
class JamTests(Base):
    def test_time_is_public(self):
        before = int(time.time() * 1000)
        r = get(self.client, f"{API}/jams/time")
        self.assertEqual(r.status_code, 200)
        self.assertGreaterEqual(r.json()["serverTime"], before)

    def test_login_required(self):
        self.assertEqual(post(self.client, f"{API}/jams", {}).status_code, 401)
        with override_settings(ALLOW_GUEST=True):
            r = post(self.client, f"{API}/jams", {})
            self.assertEqual(r.status_code, 403)
            self.assertEqual(r.json()["error"]["code"], "LOGIN_REQUIRED")

    def test_start_state_and_timeline(self):
        a = self.user("alice")
        j = self.start(a)
        self.assertTrue(j["isHost"])
        self.assertTrue(j["canControl"])
        self.assertEqual(j["invitePath"], f"/jam/{j['token']}")
        self.assertGreaterEqual(len(j["token"]), 20)
        s = j["state"]
        self.assertEqual(s["song"]["id"], SONG["id"])
        self.assertTrue(s["playing"])
        self.assertEqual(s["positionMs"], 5000)
        self.assertLessEqual(abs(s["positionAt"] - j["serverTime"]), 1000)
        self.assertEqual(len(j["members"]), 1)
        self.assertTrue(j["members"][0]["isHost"] and j["members"][0]["active"])
        # GET jams → the Jam I'm in
        self.assertEqual(get(self.client, f"{API}/jams", a).json()["jam"]["token"], j["token"])

    def test_invite_join_and_follow(self):
        a, b = self.user("alice"), self.user("bob")
        j = self.start(a)
        tok = j["token"]
        # not a member (or logged out): the invite preview, no state
        inv = get(self.client, f"{API}/jams/{tok}").json()
        self.assertFalse(inv["joined"])
        self.assertEqual(inv["host"]["username"], "alice")
        self.assertNotIn("state", inv)
        self.assertFalse(get(self.client, f"{API}/jams/{tok}", b).json()["joined"])
        r = post(self.client, f"{API}/jams/{tok}/join", {}, b)
        self.assertEqual(r.status_code, 200, r.content)
        self.assertFalse(r.json()["isHost"])
        self.assertFalse(r.json()["canControl"])
        self.assertEqual([m["username"] for m in r.json()["members"]], ["alice", "bob"])
        v = r.json()["version"]
        # the host pauses at 42 s → bob's next read has it, version bumped
        s = post(self.client, f"{API}/jams/{tok}/state", {"positionMs": 42000, "playing": False}, a).json()
        self.assertGreater(s["version"], v)
        got = get(self.client, f"{API}/jams/{tok}?since={v}&wait=0", b).json()
        self.assertEqual(got["version"], s["version"])
        self.assertFalse(got["state"]["playing"])
        self.assertEqual(got["state"]["positionMs"], 42000)
        # song change
        s2 = post(self.client, f"{API}/jams/{tok}/state", {"song": SONG2, "positionMs": 0, "playing": True}, a).json()
        self.assertEqual(s2["state"]["song"]["id"], "itunes:123")
        self.assertEqual(s2["state"]["updatedBy"], s2["host"])

    def test_only_controllers_change_playback(self):
        a, b, c = self.user("alice"), self.user("bob"), self.user("cara")
        tok = self.start(a)["token"]
        post(self.client, f"{API}/jams/{tok}/join", {}, b)
        # every member may Play / Pause / seek (2026-12-31) ...
        r = post(self.client, f"{API}/jams/{tok}/state", {"playing": False, "positionMs": 7000}, b)
        self.assertEqual(r.status_code, 200, r.content)
        self.assertFalse(r.json()["state"]["playing"])
        self.assertFalse(r.json()["canControl"])
        self.assertTrue(r.json()["canPlayPause"])
        # ... but only controllers change the song / the queue
        r = post(self.client, f"{API}/jams/{tok}/state", {"song": SONG2, "positionMs": 0, "playing": True}, b)
        self.assertEqual(r.status_code, 403)
        self.assertEqual(r.json()["error"]["code"], "NOT_ALLOWED")
        self.assertEqual(post(self.client, f"{API}/jams/{tok}/state", {"queue": []}, b).status_code, 403)
        self.assertEqual(post(self.client, f"{API}/jams/{tok}/state", {"playing": False}, c).status_code, 403)  # not a member
        self.assertEqual(self.patch(f"{API}/jams/{tok}", {"everyoneControls": True}, b).status_code, 403)
        r = self.patch(f"{API}/jams/{tok}", {"everyoneControls": True}, a)
        self.assertTrue(r.json()["everyoneControls"])
        r = post(self.client, f"{API}/jams/{tok}/state", {"song": SONG2, "positionMs": 1000, "playing": True}, b)
        self.assertEqual(r.status_code, 200)
        self.assertTrue(r.json()["canControl"])

    def test_play_anchored_in_the_future(self):
        """A Play with startAt (now + ~300 ms): the timeline is anchored there, startAt is reported while it is ahead;
        anchors too far from now fall back to now; a pause is stamped now."""
        a = self.user("alice")
        tok = self.start(a, playing=False)["token"]
        now = jam_service.now_ms()
        s = post(self.client, f"{API}/jams/{tok}/state", {"playing": True, "positionMs": 9000, "startAt": now + 300}, a).json()["state"]
        self.assertTrue(s["playing"])
        self.assertEqual(s["positionMs"], 9000)
        self.assertEqual(s["positionAt"], now + 300)
        self.assertEqual(s["startAt"], now + 300)
        # `at` in the past (when the client read its player): kept
        s = post(self.client, f"{API}/jams/{tok}/state", {"positionMs": 20000, "at": now - 150}, a).json()["state"]
        self.assertEqual(s["positionAt"], now - 150)
        self.assertIsNone(s["startAt"])
        # too far away: now
        s = post(self.client, f"{API}/jams/{tok}/state", {"positionMs": 1000, "startAt": now + 60000}, a).json()["state"]
        self.assertLess(abs(s["positionAt"] - jam_service.now_ms()), 1000)
        r = post(self.client, f"{API}/jams/{tok}/state", {"positionMs": 1000, "at": "soon"}, a)
        self.assertEqual(r.status_code, 400)
        # paused: the anchor is now (a paused timeline never says "starting soon")
        s = post(self.client, f"{API}/jams/{tok}/state", {"playing": False, "positionMs": 5000, "startAt": jam_service.now_ms() + 500}, a).json()["state"]
        self.assertFalse(s["playing"])
        self.assertIsNone(s["startAt"])
        self.assertLessEqual(s["positionAt"], jam_service.now_ms())

    def test_listeners_hear_committed_changes(self):
        heard = []
        jam_service.add_listener(heard.append)
        try:
            a = self.user("alice")
            with self.captureOnCommitCallbacks(execute=True):
                tok = self.start(a)["token"]
            with self.captureOnCommitCallbacks(execute=True):
                post(self.client, f"{API}/jams/{tok}/state", {"playing": False}, a)
            with self.captureOnCommitCallbacks(execute=True):
                post(self.client, f"{API}/jams/{tok}/end", {}, a)
        finally:
            jam_service.remove_listener(heard.append)
        self.assertEqual(heard, [tok, tok])

    def test_position_keeps_running_without_one(self):
        a = self.user("alice")
        tok = self.start(a)["token"]
        Jam.objects.filter(token=tok).update(position_at=jam_service.now_ms() - 3000)
        s = post(self.client, f"{API}/jams/{tok}/state", {"playing": False}, a).json()["state"]
        self.assertGreaterEqual(s["positionMs"], 7900)  # 5 s + ~3 s that played
        self.assertFalse(s["playing"])

    def test_queue_any_member_adds(self):
        a, b = self.user("alice"), self.user("bob")
        tok = self.start(a)["token"]
        post(self.client, f"{API}/jams/{tok}/join", {}, b)
        r = post(self.client, f"{API}/jams/{tok}/queue", {"song": SONG2}, b)
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["queue"][0]["id"], "itunes:123")
        self.assertTrue(r.json()["queue"][0]["addedBy"])
        # the host takes it: state with the new song and the rest of the queue
        s = post(self.client, f"{API}/jams/{tok}/state", {"song": SONG2, "positionMs": 0, "playing": True, "queue": []}, a).json()
        self.assertEqual(s["queue"], [])

    def test_validation(self):
        a = self.user("alice")
        self.assertEqual(post(self.client, f"{API}/jams", {"song": {"name": "no id"}}, a).status_code, 400)
        self.assertEqual(post(self.client, f"{API}/jams", {"song": {**SONG, "big": "x" * 5000}}, a).status_code, 400)
        tok = self.start(a)["token"]
        self.assertEqual(post(self.client, f"{API}/jams/{tok}/state", {"positionMs": "soon"}, a).status_code, 400)
        self.assertEqual(post(self.client, f"{API}/jams/{tok}/queue", {"song": None}, a).status_code, 400)
        self.assertEqual(get(self.client, f"{API}/jams/nope-nope-nope", a).status_code, 404)

    def test_full(self):
        host = self.user("host")
        tok = self.start(host)["token"]
        for i in range(Jam.MAX_MEMBERS - 1):
            self.assertEqual(post(self.client, f"{API}/jams/{tok}/join", {}, self.user(f"m{i}")).status_code, 200)
        r = post(self.client, f"{API}/jams/{tok}/join", {}, self.user("late"))
        self.assertEqual(r.status_code, 409)
        self.assertEqual(r.json()["error"]["code"], "JAM_FULL")

    def test_one_jam_per_user(self):
        a, b = self.user("alice"), self.user("bob")
        t1 = self.start(a)["token"]
        t2 = self.start(b)["token"]
        post(self.client, f"{API}/jams/{t1}/join", {}, b)  # bob leaves his own (now empty → closed)
        self.assertFalse(Jam.objects.filter(token=t2).exists())
        self.assertEqual(JamMember.objects.filter(user__username="bob").count(), 1)

    def test_host_leaves_hands_over_then_last_closes(self):
        a, b = self.user("alice"), self.user("bob")
        tok = self.start(a)["token"]
        post(self.client, f"{API}/jams/{tok}/join", {}, b)
        r = post(self.client, f"{API}/jams/{tok}/leave", {}, a).json()
        self.assertFalse(r["closed"])
        j = get(self.client, f"{API}/jams/{tok}", b).json()
        self.assertTrue(j["isHost"])
        self.assertEqual(len(j["members"]), 1)
        self.assertTrue(post(self.client, f"{API}/jams/{tok}/leave", {}, b).json()["closed"])
        self.assertEqual(get(self.client, f"{API}/jams/{tok}", b).json()["error"]["code"], "JAM_ENDED")

    def test_end_host_only(self):
        a, b = self.user("alice"), self.user("bob")
        tok = self.start(a)["token"]
        post(self.client, f"{API}/jams/{tok}/join", {}, b)
        self.assertEqual(post(self.client, f"{API}/jams/{tok}/end", {}, b).status_code, 403)
        self.assertEqual(post(self.client, f"{API}/jams/{tok}/end", {}, a).status_code, 200)
        r = get(self.client, f"{API}/jams/{tok}", b)
        self.assertEqual(r.status_code, 404)
        self.assertIsNone(get(self.client, f"{API}/jams", b).json()["jam"])

    def test_long_poll_returns_at_once_when_behind_and_waits_when_current(self):
        a = self.user("alice")
        j = self.start(a)
        tok, v = j["token"], j["version"]
        t0 = time.monotonic()
        self.assertEqual(get(self.client, f"{API}/jams/{tok}?since={v - 1}&wait=5", a).json()["version"], v)
        self.assertLess(time.monotonic() - t0, 1)
        t0 = time.monotonic()
        get(self.client, f"{API}/jams/{tok}?since={v}&wait=1.2", a)
        self.assertGreaterEqual(time.monotonic() - t0, 1.1)


@override_settings(ALLOW_GUEST=False)
class LongPollWakeTests(TransactionTestCase):
    """A change made by another thread wakes a held request right away (in-process Condition)."""

    def test_wake(self):
        from accounts.models import User
        a = User.objects.create_user(username="alice", email="alice@example.com", password=PASSWORD)
        jam = jam_service.create(a, {"song": SONG, "playing": True})
        v = jam.version
        threading.Timer(0.3, lambda: jam_service.set_state(Jam.objects.get(pk=jam.pk), a, {"playing": False})).start()
        t0 = time.monotonic()
        out = jam_service.read(jam.token, a, since=v, wait_s=10)
        took = time.monotonic() - t0
        self.assertGreater(out["version"], v)
        self.assertFalse(out["state"]["playing"])
        self.assertLess(took, 1.5)
