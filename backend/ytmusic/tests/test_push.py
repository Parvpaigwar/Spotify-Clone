"""Push notifications: devices, settings, caps, quiet hours, dedupe, triggers, FCM HTTP v1 sender (mocked HTTP and
a fake service account made in the test), dead tokens, no-op without credentials, admin + cron endpoints."""

import base64
import json
import re
from collections import Counter
from datetime import datetime, timedelta, timezone as dt_tz
from unittest import mock

import jwt
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from django.contrib.auth import get_user_model
from django.test import TestCase, override_settings
from django.utils import timezone

from services import push_service, push_triggers
from services.push_texts import TEXTS
from ytmusic.models import LikedSong, NotificationLog, NotificationPrefs, PlaybackEvent, PushDevice, Song

from .test_accounts import PASSWORD, get, post

API = "/api/v1"
TOKEN_A = "fcm-token-aaaaaaaaaaaaaaaaaaaaaaaaaaaa"
TOKEN_B = "fcm-token-bbbbbbbbbbbbbbbbbbbbbbbbbbbb"

_KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)
PEM = _KEY.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()).decode()
SERVICE_ACCOUNT = {"type": "service_account", "project_id": "marrow-test", "private_key_id": "k1", "private_key": PEM,
                   "client_email": "push@marrow-test.iam.gserviceaccount.com", "token_uri": "https://oauth2.googleapis.com/token"}
SA_RAW = json.dumps(SERVICE_ACCOUNT)
SA_B64 = base64.b64encode(SA_RAW.encode()).decode()


class FakeResponse:
    def __init__(self, status, body):
        self.status_code, self._body = status, body

    def json(self):
        return self._body


class FakeGoogle:
    """Stands in for httpx.post: Google's token endpoint + FCM. `fcm` = a function (message) → (status, body)."""

    def __init__(self, fcm=None):
        self.token_calls, self.messages, self.fcm = [], [], fcm or (lambda m: (200, {"name": "projects/x/messages/1"}))

    def __call__(self, url, **kw):
        if url == SERVICE_ACCOUNT["token_uri"]:
            claims = jwt.decode(kw["data"]["assertion"], _KEY.public_key(), algorithms=["RS256"], audience=url)
            self.token_calls.append(claims)
            return FakeResponse(200, {"access_token": f"ya29.fake{len(self.token_calls)}", "expires_in": 3600})
        assert url == "https://fcm.googleapis.com/v1/projects/marrow-test/messages:send", url
        assert kw["headers"]["Authorization"].startswith("Bearer ya29.fake")
        self.messages.append(kw["json"]["message"])
        return FakeResponse(*self.fcm(kw["json"]["message"]))


def dead(error_code, status="NOT_FOUND", message="Requested entity was not found."):
    return lambda m: (404 if status == "NOT_FOUND" else 400, {"error": {
        "code": 404, "message": message, "status": status,
        "details": [{"@type": "type.googleapis.com/google.firebase.fcm.v1.FcmError", "errorCode": error_code}]}})


class Base(TestCase):
    def setUp(self):
        push_service.reset_caches()

    def tearDown(self):
        push_service.reset_caches()

    def signup(self, name):
        r = post(self.client, f"{API}/auth/signup", {"username": name, "password": PASSWORD})
        self.assertEqual(r.status_code, 201, r.content)
        return r.json()["token"], get_user_model().objects.get(username=name)

    def device(self, token, fcm=TOKEN_A):
        r = post(self.client, f"{API}/me/devices", {"token": fcm, "platform": "android", "appVersion": "1.3.0"}, token)
        self.assertEqual(r.status_code, 201, r.content)
        return r.json()

    def patch(self, path, data, token):
        return self.client.patch(path, json.dumps(data), content_type="application/json", HTTP_AUTHORIZATION=f"Token {token}")

    def no_quiet(self, user):
        NotificationPrefs.objects.update_or_create(user=user, defaults={"quiet_enabled": False})


@override_settings(ALLOW_GUEST=False)
class DeviceAndPrefsTests(Base):
    def test_register_unregister_and_logout_removes_device(self):
        tok, user = self.signup("ana")
        body = self.device(tok)
        self.assertFalse(body["configured"])
        self.assertEqual(PushDevice.objects.get(token=TOKEN_A).app_version, "1.3.0")
        # the same token registered again (token refresh / other account) moves, never duplicates
        tok2, ben = self.signup("ben")
        self.device(tok2)
        self.assertEqual(PushDevice.objects.filter(token=TOKEN_A).count(), 1)
        self.assertEqual(PushDevice.objects.get(token=TOKEN_A).user, ben)
        # DELETE
        r = self.client.delete(f"{API}/me/devices", json.dumps({"token": TOKEN_A}), content_type="application/json",
                               HTTP_AUTHORIZATION=f"Token {tok2}")
        self.assertEqual(r.status_code, 204)
        self.assertFalse(PushDevice.objects.exists())
        # logging out deletes the login, and with it the phone's registration
        self.device(tok, TOKEN_B)
        post(self.client, f"{API}/auth/logout", {}, tok)
        self.assertFalse(PushDevice.objects.filter(token=TOKEN_B).exists())

    def test_bad_token_and_login_required(self):
        tok, _ = self.signup("ana")
        self.assertEqual(post(self.client, f"{API}/me/devices", {"token": "short"}, tok).status_code, 400)
        self.assertEqual(post(self.client, f"{API}/me/devices", {"token": TOKEN_A}).status_code, 401)

    def test_prefs_get_patch_validate(self):
        tok, user = self.signup("ana")
        r = get(self.client, f"{API}/me/notifications", tok)
        n = r.json()["notifications"]
        self.assertTrue(n["enabled"])
        self.assertEqual(set(n["categories"]), set(push_service.CATEGORIES))
        self.assertEqual(n["quietHours"], {"enabled": True, "start": "22:00", "end": "08:00"})
        r = self.patch(f"{API}/me/notifications", {"categories": {"recap": False, "bogus": False, "news": "no"},
                                                   "quietHours": {"start": "23:30", "end": "99:00"}, "tz": "Asia/Kolkata",
                                                   "tzOffset": 330}, tok)
        n = r.json()["notifications"]
        self.assertFalse(n["categories"]["recap"])
        self.assertTrue(n["categories"]["news"])
        self.assertNotIn("bogus", n["categories"])
        self.assertEqual(n["quietHours"]["start"], "23:30")
        self.assertEqual(n["quietHours"]["end"], "08:00")  # invalid → unchanged
        self.assertEqual(n["tz"], "Asia/Kolkata")
        self.assertEqual(self.patch(f"{API}/me/notifications", [], tok).status_code, 400)


@override_settings(ALLOW_GUEST=False)
class PolicyTests(Base):
    def setUp(self):
        super().setUp()
        self.tok, self.user = self.signup("ana")
        self.device(self.tok)

    def test_noop_without_credentials(self):
        self.no_quiet(self.user)
        with mock.patch("services.push_service.httpx.post") as http, self.assertLogs("push", "INFO") as logs:
            self.assertEqual(push_service.notify(self.user, "follow", "t", "b", key="k1"), "unconfigured")
        http.assert_not_called()
        self.assertIn("FIREBASE_SERVICE_ACCOUNT not set", "\n".join(logs.output))
        # an unconfigured attempt doesn't burn the dedupe key
        self.assertEqual(NotificationLog.objects.get(key="k1").status, "unconfigured")
        with override_settings(FIREBASE_SERVICE_ACCOUNT=SA_RAW), mock.patch("services.push_service.httpx.post", FakeGoogle()):
            self.assertEqual(push_service.notify(self.user, "follow", "t", "b", key="k1"), "sent")

    def test_no_devices_and_category_off(self):
        _, other = self.signup("ben")
        self.assertEqual(push_service.notify(other, "follow", "t", "b"), "no_devices")
        self.no_quiet(self.user)
        NotificationPrefs.objects.filter(user=self.user).update(categories={"friends": False})
        self.assertEqual(push_service.notify(self.user, "follow", "t", "b"), "off")
        NotificationPrefs.objects.filter(user=self.user).update(categories={}, enabled=False)
        self.assertEqual(push_service.notify(self.user, "recap", "t", "b"), "off")

    @override_settings(FIREBASE_SERVICE_ACCOUNT=SA_RAW)
    def test_caps_and_dedupe(self):
        self.no_quiet(self.user)
        NotificationPrefs.objects.filter(user=self.user).update(tz="UTC", tz_offset=0)
        t0 = datetime(2026, 12, 14, 8, 0, tzinfo=dt_tz.utc)
        at = lambda h, m=0: t0.replace(hour=h, minute=m)
        fake = FakeGoogle()
        with mock.patch("services.push_service.httpx.post", fake):
            n = lambda kind, key, now: push_service.notify(self.user, kind, "t", "b", key=key, now=now)
            self.assertEqual(n("song_morning", "m:1", at(8, 30)), "sent")
            self.assertEqual(n("song_morning", "m:1", at(8, 31)), "duplicate")
            self.assertEqual(n("recap", "r", at(10)), "too_soon")  # < 2.5 h after the last non-friend push
            # the song of the day is exempt from the spacing; one per kind a day
            self.assertEqual(n("song_of_day", "sotd:1", at(10, 5)), "sent")
            self.assertEqual(n("song_of_day", "sotd:2", at(13)), "capped")
            self.assertEqual(n("song_afternoon", "a", at(12, 30)), "too_soon")  # sotd counts for the spacing
            self.assertEqual(n("song_afternoon", "a", at(12, 36)), "sent")
            self.assertEqual(n("recap", "r", at(15, 10)), "sent")
            self.assertEqual(n("song_evening", "e", at(17, 45)), "sent")
            self.assertEqual(n("song_night", "x", at(21, 0)), "capped")  # 5 a day
            self.assertEqual(NotificationLog.objects.filter(status="sent").count(), push_service.DAILY_CAP)
            # the cap counts per LOCAL day: the next morning (even < 24 h after yesterday's first push) is fine
            self.assertEqual(n("song_morning", "m:2", at(8, 25) + timedelta(days=1)), "sent")
            # friend events have their own cap and ignore the spacing
            for i in range(push_service.FRIENDS_DAILY_CAP):
                self.assertEqual(n("follow", f"f{i}", at(8, 26) + timedelta(days=1)), "sent")
            self.assertEqual(n("jam_join", "j", at(8, 27) + timedelta(days=1)), "capped")
            # the admin's test is never capped
            self.assertEqual(push_service.notify(self.user, "test", "t", "b", now=at(8, 28) + timedelta(days=1)), "sent")
        self.assertEqual(len(fake.token_calls), 1)  # the access token is cached

    def test_daily_song_kinds_use_the_song_of_the_day_switch(self):
        from services.push_triggers import SLOTS
        for kind in ("song_of_day", *SLOTS):
            self.assertEqual(push_service.KIND_CATEGORY[kind], "song_of_day", kind)
            self.assertNotIn(kind, push_service.FRIEND_KINDS | push_service.UNCAPPED)
        self.no_quiet(self.user)
        NotificationPrefs.objects.filter(user=self.user).update(categories={"song_of_day": False})
        for kind in SLOTS:
            self.assertEqual(push_service.notify(self.user, kind, "t", "b"), "off")

    @override_settings(FIREBASE_SERVICE_ACCOUNT=SA_RAW)
    def test_quiet_hours_queue_then_flush(self):
        NotificationPrefs.objects.update_or_create(user=self.user, defaults={
            "quiet_enabled": True, "quiet_start": "22:00", "quiet_end": "08:00", "tz": "", "tz_offset": 330})
        night = datetime(2026, 12, 14, 18, 0, tzinfo=dt_tz.utc)  # 23:30 in UTC+5:30
        morning = datetime(2026, 12, 15, 3, 0, tzinfo=dt_tz.utc)  # 08:30 there
        fake = FakeGoogle()
        with mock.patch("services.push_service.httpx.post", fake), mock.patch("django.utils.timezone.now", return_value=night):
            self.assertEqual(push_service.notify(self.user, "follow", "Ben followed you", "b", {"type": "friends"}, key="f:1", now=night), "queued")
            self.assertEqual(push_service.flush_queued(night)["waiting"], 1)
            self.assertEqual(push_service.notify(self.user, "test", "t", "b", now=night), "sent")  # test ignores quiet hours
        self.assertEqual(len(fake.messages), 1)
        with mock.patch("services.push_service.httpx.post", fake):
            self.assertEqual(push_service.flush_queued(morning)["sent"], 1)
        self.assertEqual(fake.messages[-1]["notification"]["title"], "Ben followed you")
        self.assertEqual(fake.messages[-1]["data"], {"type": "friends"})
        self.assertEqual(NotificationLog.objects.get(key="f:1").status, "sent")

    def test_quiet_hours_maths(self):
        p = NotificationPrefs(quiet_enabled=True, quiet_start="22:00", quiet_end="08:00", tz="Asia/Kolkata", tz_offset=0)
        at = lambda h, m: datetime(2026, 12, 14, h, m, tzinfo=dt_tz.utc)
        self.assertTrue(push_service.in_quiet_hours(p, at(17, 0)))  # 22:30 IST
        self.assertFalse(push_service.in_quiet_hours(p, at(3, 0)))  # 08:30 IST
        self.assertTrue(push_service.in_quiet_hours(p, at(1, 0)))  # 06:30 IST
        p.quiet_start, p.quiet_end = "13:00", "15:00"
        self.assertTrue(push_service.in_quiet_hours(p, at(8, 0)))  # 13:30 IST
        p.quiet_enabled = False
        self.assertFalse(push_service.in_quiet_hours(p, at(8, 0)))


@override_settings(ALLOW_GUEST=False)
class SenderTests(Base):
    def setUp(self):
        super().setUp()
        self.tok, self.user = self.signup("ana")
        self.device(self.tok)
        self.no_quiet(self.user)

    def test_message_shape_and_jwt(self):
        for raw in (SA_RAW, SA_B64):
            push_service.reset_caches()
            NotificationLog.objects.all().delete()
            fake = FakeGoogle()
            with override_settings(FIREBASE_SERVICE_ACCOUNT=raw), mock.patch("services.push_service.httpx.post", fake):
                self.assertTrue(push_service.configured())
                status = push_service.notify(self.user, "song_of_day", "Song of the day", "Decide by Djo",
                                             {"type": "song", "id": "vid_x", "n": 5}, key="sotd:x",
                                             image="https://lh3.example/x.jpg")
            self.assertEqual(status, "sent")
            claims = fake.token_calls[0]
            self.assertEqual(claims["iss"], SERVICE_ACCOUNT["client_email"])
            self.assertEqual(claims["scope"], push_service.FCM_SCOPE)
            m = fake.messages[0]
            self.assertEqual(m["token"], TOKEN_A)
            self.assertEqual(m["data"], {"type": "song", "id": "vid_x", "n": "5"})  # FCM data = strings only
            self.assertEqual(m["android"]["notification"]["channel_id"], "marrow_song_of_day")
            self.assertEqual(m["android"]["notification"]["icon"], "ic_stat_marrow")
            self.assertEqual(m["android"]["notification"]["image"], "https://lh3.example/x.jpg")
            self.assertEqual(m["android"]["notification"]["tag"], "sotd:x")

    @override_settings(FIREBASE_SERVICE_ACCOUNT=SA_RAW)
    def test_dead_tokens_disable_device(self):
        cases = [dead("UNREGISTERED"),
                 dead("INVALID_ARGUMENT", "INVALID_ARGUMENT", "The registration token is not a valid FCM registration token"),
                 dead("SENDER_ID_MISMATCH", "PERMISSION_DENIED", "SenderId mismatch")]
        for i, fcm in enumerate(cases):
            PushDevice.objects.update(disabled_at=None)
            with mock.patch("services.push_service.httpx.post", FakeGoogle(fcm)):
                self.assertEqual(push_service.notify(self.user, "follow", "t", "b", key=f"d{i}"), "failed")
            self.assertIsNotNone(PushDevice.objects.get(token=TOKEN_A).disabled_at, i)
        # a disabled device gets nothing; registering again brings it back
        self.assertEqual(push_service.notify(self.user, "follow", "t", "b"), "no_devices")
        self.device(self.tok)
        self.assertIsNone(PushDevice.objects.get(token=TOKEN_A).disabled_at)

    @override_settings(FIREBASE_SERVICE_ACCOUNT=SA_RAW)
    def test_other_errors_keep_device_and_401_refreshes_token(self):
        with mock.patch("services.push_service.httpx.post", FakeGoogle(lambda m: (500, {"error": {"status": "INTERNAL"}}))):
            self.assertEqual(push_service.notify(self.user, "follow", "t", "b", key="x"), "failed")
        self.assertIsNone(PushDevice.objects.get(token=TOKEN_A).disabled_at)
        bad_payload = dead("INVALID_ARGUMENT", "INVALID_ARGUMENT", "Invalid value at 'message.data'")
        with mock.patch("services.push_service.httpx.post", FakeGoogle(bad_payload)):
            push_service.notify(self.user, "follow", "t", "b", key="y")
        self.assertIsNone(PushDevice.objects.get(token=TOKEN_A).disabled_at)
        push_service.reset_caches()
        calls = iter([(401, {"error": {"status": "UNAUTHENTICATED"}}), (200, {})])
        fake = FakeGoogle(lambda m: next(calls))
        with mock.patch("services.push_service.httpx.post", fake):
            self.assertEqual(push_service.notify(self.user, "follow", "t", "b", key="z"), "sent")
        self.assertEqual(len(fake.token_calls), 2)

    def test_bad_service_account_is_not_configured(self):
        with override_settings(FIREBASE_SERVICE_ACCOUNT="{not json"), self.assertLogs("push", "WARNING"):
            self.assertFalse(push_service.configured())


@override_settings(ALLOW_GUEST=False, FIREBASE_SERVICE_ACCOUNT=SA_RAW)
class TriggerTests(Base):
    def setUp(self):
        super().setUp()
        self.fake = FakeGoogle()
        p = mock.patch("services.push_service.httpx.post", self.fake)
        p.start()
        self.addCleanup(p.stop)
        self.tok_a, self.ana = self.signup("ana")
        self.tok_b, self.ben = self.signup("ben")
        self.device(self.tok_a, TOKEN_A)
        self.no_quiet(self.ana)

    def titles(self):
        return [m["notification"]["title"] for m in self.fake.messages]

    def test_follow_once(self):
        for _ in range(2):
            post(self.client, f"{API}/social/following", {"username": "ana"}, self.tok_b)
            self.client.delete(f"{API}/social/following/ana", HTTP_AUTHORIZATION=f"Token {self.tok_b}")
        self.assertEqual(len(self.titles()), 1)
        m = self.fake.messages[0]["notification"]
        self.assertIn((m["title"], m["body"]), [(t.format(name="ben"), b.format(name="ben")) for t, b in TEXTS["follow"]])
        self.assertEqual(self.fake.messages[0]["data"], {"type": "friends"})
        self.assertEqual(self.fake.messages[0]["android"]["notification"]["channel_id"], "marrow_friends")

    def test_jam_and_blend_join(self):
        r = post(self.client, f"{API}/jams", {"playing": False}, self.tok_a)
        token = r.json()["token"]
        self.assertEqual(post(self.client, f"{API}/jams/{token}/join", {}, self.tok_b).status_code, 200)
        self.assertEqual(self.fake.messages[-1]["data"], {"type": "jam", "id": token})
        r = post(self.client, f"{API}/blends", {}, self.tok_a)
        self.assertIn(r.status_code, (200, 201), r.content)
        blend = r.json()
        invite = blend.get("inviteToken") or blend.get("invite", {}).get("token")
        self.assertTrue(invite, blend)
        post(self.client, f"{API}/blends/invite/{invite}/join", {}, self.tok_b)
        self.assertEqual(self.fake.messages[-1]["data"], {"type": "blend", "id": str(blend["id"])})
        last = self.fake.messages[-1]["notification"]
        self.assertTrue("ben" in last["title"] + last["body"])

    def add_plays(self, user, start, seconds_each, n, artist="Djo", vid="vid1", title="End"):
        song, _ = Song.objects.get_or_create(video_id=vid, defaults={"title": title, "artists": [{"name": artist}],
                                                                     "thumbnail": "https://lh3.example/c.jpg"})
        for i in range(n):
            PlaybackEvent.objects.create(user=user, song=song, started_at=start + timedelta(hours=i), listened_s=seconds_each)

    def test_weekly_recap(self):
        NotificationPrefs.objects.filter(user=self.ana).update(tz="UTC", tz_offset=0)
        monday_9 = datetime(2026, 12, 14, 9, 30, tzinfo=dt_tz.utc)  # a Monday
        self.add_plays(self.ana, monday_9 - timedelta(days=3), 1800, 13)  # 6 h 30 m last week
        self.assertEqual(push_triggers.weekly_recap(self.ana, monday_9 - timedelta(hours=2)), "not_now")
        self.assertEqual(push_triggers.weekly_recap(self.ana, monday_9), "sent")
        self.assertEqual(push_triggers.weekly_recap(self.ana, monday_9 + timedelta(hours=1)), "duplicate")
        m = self.fake.messages[-1]
        self.assertIn(m["notification"]["title"], [t.format(duration="6 ghante 30 minute") for t, _ in TEXTS["recap"]])
        text = m["notification"]["title"] + " " + m["notification"]["body"]
        self.assertIn("6 ghante 30 minute", text)
        self.assertIn("Top artist: Djo.", text)
        self.assertEqual(m["data"], {"type": "stats"})
        self.assertEqual(m["android"]["notification"]["channel_id"], "marrow_recaps")
        # too little listening → nothing
        _, cat = self.signup("cat")
        self.assertEqual(push_triggers.weekly_recap(cat, monday_9), "too_little")

    def test_song_of_the_day(self):
        NotificationPrefs.objects.filter(user=self.ana).update(tz="UTC", tz_offset=0)
        day = datetime(2026, 12, 14, 11, 5, tzinfo=dt_tz.utc)
        # loved but not played for a month: "Decide" (liked + 5 plays); "Fresh" was played yesterday (left out)
        self.add_plays(self.ana, day - timedelta(days=40), 200, 5, vid="vidDecide", title="Decide")
        LikedSong.objects.create(user=self.ana, song=Song.objects.get(pk="vidDecide"))
        self.add_plays(self.ana, day - timedelta(days=1), 200, 9, vid="vidFresh", title="Fresh")
        self.assertEqual(push_triggers.song_of_the_day(self.ana, day.replace(hour=9)), "not_now")
        self.assertEqual(push_triggers.song_of_the_day(self.ana, day), "sent")
        self.assertEqual(push_triggers.song_of_the_day(self.ana, day + timedelta(hours=1)), "duplicate")
        m = self.fake.messages[-1]
        self.assertEqual(m["data"]["type"], "song")
        self.assertEqual(m["data"]["id"], "vidDecide")
        self.assertEqual(m["data"]["title"], "Decide")
        self.assertEqual(m["android"]["notification"]["channel_id"], "marrow_song_of_day")
        self.assertIn("Decide", m["notification"]["body"])
        # the next days: never Decide again within 30 days → nothing of her own left → this week's popular song
        self.add_plays(self.ben, day - timedelta(days=2), 100, 3, vid="vidHit", title="Hit")
        self.add_plays(self.ana, day - timedelta(days=2), 100, 1, vid="vidHit2", title="Hit2")  # recent for her: skipped
        self.assertEqual(push_triggers.pick_song_of_day(self.ana, day + timedelta(days=1)).video_id, "vidHit")
        self.assertEqual(push_triggers.song_of_the_day(self.ana, day + timedelta(days=1)), "sent")
        self.assertEqual(self.fake.messages[-1]["data"]["id"], "vidHit")
        # category off → nothing
        NotificationPrefs.objects.filter(user=self.ana).update(categories={"song_of_day": False})
        self.assertEqual(push_triggers.song_of_the_day(self.ana, day + timedelta(days=2)), "off")

    def test_come_back(self):
        NotificationPrefs.objects.filter(user=self.ana).update(tz="UTC", tz_offset=0)
        now = datetime(2026, 12, 14, 19, 0, tzinfo=dt_tz.utc)
        self.add_plays(self.ana, now - timedelta(hours=30), 60, 1)
        self.assertEqual(push_triggers.come_back(self.ana, now), "active")  # < 48 h
        PlaybackEvent.objects.update(started_at=now - timedelta(hours=50))
        self.assertEqual(push_triggers.come_back(self.ana, now + timedelta(hours=15)), "not_now")  # 10:00
        self.assertEqual(push_triggers.come_back(self.ana, now), "sent")
        body = self.fake.messages[-1]["notification"]["body"]
        self.assertEqual(self.fake.messages[-1]["data"], {"type": "home"})
        self.assertIn(body, [b.format(days=2) for _, b in TEXTS["come_back"]])
        self.assertEqual(push_triggers.come_back(self.ana, now + timedelta(days=2)), "recently")  # every 3 days at most
        self.assertEqual(push_triggers.come_back(self.ana, now + timedelta(days=3)), "sent")
        self.assertEqual(push_triggers.come_back(self.ana, now + timedelta(days=6)), "sent")
        self.assertEqual(push_triggers.come_back(self.ana, now + timedelta(days=9)), "gave_up")  # 3 unanswered nudges
        # she plays again → the count starts over
        self.add_plays(self.ana, now + timedelta(days=9, hours=1), 60, 1, vid="vid2")
        self.assertEqual(push_triggers.come_back(self.ana, now + timedelta(days=11, hours=2)), "sent")

    def test_run_scheduled_endpoint(self):
        self.assertEqual(post(self.client, f"{API}/internal/push/run", {}).status_code, 404)  # no secret set
        with override_settings(PUSH_CRON_TOKEN="cron-secret"):
            self.assertEqual(post(self.client, f"{API}/internal/push/run", {}).status_code, 403)
            self.assertEqual(post(self.client, f"{API}/internal/push/run", {}, HTTP_X_PUSH_TOKEN="wrong").status_code, 403)
            r = post(self.client, f"{API}/internal/push/run", {"job": "all"}, HTTP_X_PUSH_TOKEN="cron-secret")
            self.assertEqual(r.status_code, 200, r.content)
            self.assertTrue({"recap", "song", "comeback", "queued"} <= set(r.json()), r.json())
            r = post(self.client, f"{API}/internal/push/run", {"job": "app_release", "version": "v1.3.0"}, HTTP_X_PUSH_TOKEN="cron-secret")
            self.assertEqual(r.json()["count"], 1)
            self.assertIn("1.3.0", " ".join(self.fake.messages[-1]["notification"].values()))
            post(self.client, f"{API}/internal/push/run", {"job": "app_release", "version": "v1.3.0"}, HTTP_X_PUSH_TOKEN="cron-secret")
            self.assertEqual(len(self.fake.messages), 1)  # once per version


@override_settings(ALLOW_GUEST=False, FIREBASE_SERVICE_ACCOUNT=SA_RAW)
class AdminPushTests(Base):
    def setUp(self):
        super().setUp()
        self.fake = FakeGoogle()
        p = mock.patch("services.push_service.httpx.post", self.fake)
        p.start()
        self.addCleanup(p.stop)
        self.tok, self.admin = self.signup("boss")
        get_user_model().objects.filter(pk=self.admin.pk).update(is_staff=True)
        self.tok_b, self.ben = self.signup("ben")
        self.device(self.tok, TOKEN_A)
        self.device(self.tok_b, TOKEN_B)
        self.no_quiet(self.ben)

    def test_staff_only(self):
        for path in ("admin/push", "admin/push/test", "admin/push/broadcast", "admin/push/search?q=be"):
            r = (get if path == "admin/push" or "search" in path else post)(self.client, f"{API}/{path}", token=self.tok_b)
            self.assertEqual(r.status_code, 403, path)

    def test_test_and_stats(self):
        r = post(self.client, f"{API}/admin/push/test", {}, self.tok)
        self.assertEqual(r.json()["status"], "sent")  # quiet hours don't apply to the test
        self.assertEqual(self.fake.messages[0]["token"], TOKEN_A)
        s = get(self.client, f"{API}/admin/push", self.tok).json()
        self.assertTrue(s["configured"])
        self.assertEqual(s["devices"], 2)
        self.assertEqual(s["sentToday"], 1)
        self.assertEqual(s["recent"][0]["kind"], "test")

    def test_broadcast_dry_run_then_send(self):
        NotificationPrefs.objects.update_or_create(user=self.admin, defaults={"categories": {"news": False}})
        body = {"title": "Fresh bones", "body": "Jams got better", "link": {"type": "jam"}}
        r = post(self.client, f"{API}/admin/push/broadcast", body, self.tok)
        self.assertEqual(r.json(), {"dryRun": True, "count": 1, "devices": 1, "configured": True})
        self.assertEqual(self.fake.messages, [])
        r = post(self.client, f"{API}/admin/push/broadcast", {**body, "dryRun": False}, self.tok)
        self.assertEqual(r.json()["count"], 1)
        self.assertEqual([m["token"] for m in self.fake.messages], [TOKEN_B])
        self.assertEqual(self.fake.messages[0]["data"], {"type": "jam"})
        bad = post(self.client, f"{API}/admin/push/broadcast", {"title": "", "body": "x"}, self.tok)
        self.assertEqual(bad.status_code, 400)
        evil = post(self.client, f"{API}/admin/push/broadcast", {**body, "dryRun": False, "link": {"type": "javascript:x"}}, self.tok)
        self.assertEqual(evil.status_code, 200)
        self.assertEqual(self.fake.messages[-1]["data"], {"type": "home"})

    def test_message_to_one_listener_and_history(self):
        # one listener: even with App news off and inside quiet hours (only the master switch counts)
        NotificationPrefs.objects.filter(user=self.ben).update(categories={"news": False}, quiet_enabled=True,
                                                               quiet_start="00:00", quiet_end="23:59")
        song = {"type": "song", "id": "Kf5pXDhx5Vc", "title": "End of Beginning", "artist": "Djo", "thumb": "javascript:x"}
        body = {"title": "A song for you", "body": "Dug up by the crypt keeper", "link": song, "userId": self.ben.pk}
        r = post(self.client, f"{API}/admin/push/broadcast", body, self.tok)
        self.assertEqual(r.json(), {"dryRun": True, "count": 1, "devices": 1, "configured": True})
        r = post(self.client, f"{API}/admin/push/broadcast", {**body, "dryRun": False}, self.tok)
        self.assertEqual(r.json()["count"], 1)
        self.assertEqual([m["token"] for m in self.fake.messages], [TOKEN_B])
        self.assertEqual(self.fake.messages[0]["data"],
                         {"type": "song", "id": "Kf5pXDhx5Vc", "title": "End of Beginning", "artist": "Djo"})
        # a listener without phones / with notifications off reaches nobody
        _, cat = self.signup("cat")
        self.assertEqual(post(self.client, f"{API}/admin/push/broadcast", {**body, "userId": cat.pk}, self.tok).json()["count"], 0)
        NotificationPrefs.objects.filter(user=self.ben).update(enabled=False)
        self.assertEqual(post(self.client, f"{API}/admin/push/broadcast", body, self.tok).json()["count"], 0)
        self.assertEqual(post(self.client, f"{API}/admin/push/broadcast", {**body, "userId": "ben"}, self.tok).status_code, 400)
        # history: one row per send with its counts
        NotificationPrefs.objects.filter(user=self.ben).update(enabled=True, categories={}, quiet_enabled=False)
        # everyone outside quiet hours, whatever time the test runs (the default quiet hours made this flaky at night)
        self.no_quiet(self.admin)
        post(self.client, f"{API}/admin/push/broadcast", {"title": "Hello all", "body": "", "dryRun": False}, self.tok)
        sends = get(self.client, f"{API}/admin/push", self.tok).json()["sends"]
        self.assertEqual([(x["title"], x["audience"], x["sent"]) for x in sends],
                         [("Hello all", "Everyone", 2), ("A song for you", "ben", 1)])

    def test_search_targets(self):
        Song.objects.create(video_id="Kf5pXDhx5Vc", title="Bones of Benny", artists=[{"name": "Djo"}])
        r = get(self.client, f"{API}/admin/push/search?q=ben", self.tok).json()
        self.assertEqual([(u["username"], u["devices"]) for u in r["users"]], [("ben", 1)])
        self.assertEqual(r["songs"][0]["videoId"], "Kf5pXDhx5Vc")
        self.assertEqual(r["songs"][0]["artist"], "Djo")
        self.assertEqual(get(self.client, f"{API}/admin/push/search?q=b", self.tok).json(), {"users": [], "songs": []})


@override_settings(ALLOW_GUEST=False, FIREBASE_SERVICE_ACCOUNT=SA_RAW)
class DailySlotTests(Base):
    """Up to 5 pushes a day (user decision 2026-12-27): subah / song of the day / dopahar / shaam / raat, each a song
    from the listener's own taste, in their time zone, 2.5 h apart, never the same song twice."""

    DAY = datetime(2026, 12, 15, 0, 0, tzinfo=dt_tz.utc)  # a Tuesday
    IST = DAY - timedelta(hours=6)  # run_day(IST) = 23:37 IST … 22:37 IST (the cron's :07 UTC = :37 IST)

    def setUp(self):
        super().setUp()
        self.fake = FakeGoogle()
        p = mock.patch("services.push_service.httpx.post", self.fake)
        p.start()
        self.addCleanup(p.stop)
        self.tok, self.ana = self.signup("ana")
        self.device(self.tok, TOKEN_A)
        NotificationPrefs.objects.update_or_create(user=self.ana, defaults={"tz": "Asia/Kolkata", "tz_offset": 330})
        self.taste(self.ana)

    def song(self, vid, title, artist):
        return Song.objects.get_or_create(video_id=vid, defaults={"title": title, "artists": [{"name": artist}],
                                                                  "thumbnail": f"https://lh3.example/{vid}.jpg"})[0]

    def play(self, user, song, when, n=1):
        for i in range(n):
            PlaybackEvent.objects.create(user=user, song=song, started_at=when + timedelta(minutes=i), listened_s=200)

    def taste(self, user):
        from ytmusic.models import LocalPlaylist, LocalPlaylistItem
        # favourite artist: 12 songs played 20 days ago (song of the day pool, also the artist slot)
        for i in range(12):
            self.play(user, self.song(f"arijit{i:02d}", f"Arijit song {i}", "Arijit Singh"), self.DAY - timedelta(days=20), 3)
        for i in range(4):  # calm ones, liked
            s = self.song(f"lofi{i:02d}", f"Lofi flip {i}", "Calm Bones")
            LikedSong.objects.create(user=user, song=s)
        pl = LocalPlaylist.objects.create(user=user, title="Road Trip")
        for i in range(6):
            LocalPlaylistItem.objects.create(playlist=pl, song=self.song(f"road{i:02d}", f"Road song {i}", "Divine"), position=i)
        self.play(user, self.song("fresh00", "Fresh", "Djo"), self.DAY - timedelta(days=1))  # active yesterday

    def run_day(self, day, job="all"):
        """The hourly cron (GitHub runs it at :07 UTC) over one UTC day; → [(utc time, message)]."""
        out = []
        for h in range(24):  # noqa: the cron's minute is :07 UTC
            before = len(self.fake.messages)
            push_triggers.run_scheduled(job, day + timedelta(hours=h, minutes=7))
            out += [(day + timedelta(hours=h, minutes=7), m) for m in self.fake.messages[before:]]
        return out

    def kinds_sent(self, user=None, songs_only=False):
        rows = NotificationLog.objects.filter(user=user or self.ana, status="sent").order_by("sent_at")
        if songs_only:
            rows = rows.filter(kind__in=push_triggers.SONG_KINDS)
        return list(rows.values_list("kind", "sent_at"))

    def assert_spaced(self, rows):
        """≥ 2.5 h between non-friend pushes (the song of the day may come sooner: it is exempt)."""
        for (_, a), (kind, b) in zip(rows, rows[1:]):
            if kind != "song_of_day":
                self.assertGreaterEqual(b - a, push_service.SPACING, rows)

    def test_five_a_day_in_india(self):
        sent = self.run_day(self.IST)  # one local (IST) day
        rows = self.kinds_sent()
        ist = lambda t: (t + timedelta(hours=5, minutes=30)).strftime("%H:%M")
        self.assertEqual([(k, ist(t)) for k, t in rows], [
            ("song_morning", "08:37"), ("song_of_day", "11:37"), ("song_afternoon", "14:37"),
            ("song_evening", "18:37"), ("song_night", "21:37")])
        # every push plays a song on tap, all different, from her own taste, on the song-of-the-day channel
        ids = [m["data"]["id"] for _, m in sent]
        self.assertEqual(len(set(ids)), 5)
        for _, m in sent:
            self.assertEqual(m["data"]["type"], "song")
            self.assertTrue(m["data"]["title"] and m["data"]["artist"], m["data"])
            self.assertEqual(m["android"]["notification"]["channel_id"], "marrow_song_of_day")
        by_kind = {k: m for (k, _), (_, m) in zip(rows, sent)}
        self.assertTrue(by_kind["song_morning"]["data"]["id"].startswith("lofi"))  # calm pick
        self.assertTrue(by_kind["song_afternoon"]["data"]["id"].startswith("road"))  # her playlist
        self.assertIn("Road Trip", " ".join(by_kind["song_afternoon"]["notification"].values()))
        self.assertTrue(by_kind["song_evening"]["data"]["id"].startswith("arijit"))  # favourite artist
        self.assertIn("Arijit Singh", " ".join(by_kind["song_evening"]["notification"].values()))
        self.assertTrue(by_kind["song_of_day"]["data"]["id"].startswith(("arijit", "lofi")))  # loved, rested 2 weeks
        self.assert_spaced(rows)

    def test_no_repeat_songs_across_days(self):
        start = self.IST
        for d in range(3):
            self.run_day(start + timedelta(days=d))
        ids = [m["data"]["id"] for m in self.fake.messages if m["data"]["type"] == "song"]
        self.assertGreaterEqual(len(ids), 12)
        self.assertEqual(len(ids), len(set(ids)), ids)  # never the same song twice (30-day window)
        per_day = Counter(NotificationLog.objects.filter(status="sent").values_list("sent_at__date", flat=True))
        self.assertTrue(all(n <= push_service.DAILY_CAP for n in per_day.values()))

    def test_time_zones(self):
        self.signup("ben")
        ben = get_user_model().objects.get(username="ben")
        tok_b = post(self.client, f"{API}/auth/login", {"username": "ben", "password": PASSWORD}).json()["token"]
        self.device(tok_b, TOKEN_B)
        NotificationPrefs.objects.update_or_create(user=ben, defaults={"tz": "UTC", "tz_offset": 0})
        self.taste(ben)
        self.run_day(self.DAY)
        self.run_day(self.DAY + timedelta(days=1))
        for user, offset in ((self.ana, timedelta(hours=5, minutes=30)), (ben, timedelta(0))):
            for kind, t in self.kinds_sent(user, songs_only=True):
                local = t + offset
                minute = local.hour * 60 + local.minute
                start, end = ((11 * 60, 15 * 60) if kind == "song_of_day" else push_triggers.SLOTS[kind][:2])
                self.assertTrue(start <= minute < end, (user.username, kind, local))
        first_ben = self.kinds_sent(ben)[0]
        self.assertEqual((first_ben[0], first_ben[1].hour, first_ben[1].minute), ("song_morning", 9, 7))  # 08:07 is before 08:30

    def test_monday_recap_counts_inside_the_five(self):
        monday = datetime(2026, 12, 14, 0, 0, tzinfo=dt_tz.utc) - timedelta(hours=5, minutes=30)
        self.play(self.ana, Song.objects.get(pk="fresh00"), monday - timedelta(days=3), 10)  # last week: 33 min
        self.run_day(monday)
        kinds = [k for k, _ in self.kinds_sent()]
        self.assertIn("recap", kinds)
        self.assertIn("song_of_day", kinds)
        self.assertLessEqual(len(kinds), push_service.DAILY_CAP)
        self.assert_spaced(self.kinds_sent())

    def test_quiet_hours_skip_not_queue(self):
        NotificationPrefs.objects.filter(user=self.ana).update(quiet_enabled=True, quiet_start="21:00", quiet_end="09:00")
        self.run_day(self.IST)
        kinds = [k for k, _ in self.kinds_sent()]
        self.assertNotIn("song_night", kinds)  # 21:00–22:00 is inside her quiet hours
        self.assertIn("song_morning", kinds)  # 09:37 still in the morning window
        self.assertFalse(NotificationLog.objects.filter(status="queued").exists())  # song pushes are never held
        now = self.IST + timedelta(hours=21, minutes=40)
        self.assertEqual(push_triggers.daily_slot(self.ana, "song_night", now), "quiet")

    def test_song_of_day_always_for_listeners_with_history(self):
        # cat: played once, long ago (not active) → only the song of the day; dan: only likes, no plays
        tok_c, cat = self.signup("cat")
        self.device(tok_c, TOKEN_B)
        self.play(cat, self.song("old00", "Old one", "Someone"), self.DAY - timedelta(days=60))
        tok_d, dan = self.signup("dan")
        self.device(tok_d, "fcm-token-dddddddddddddddddddddddddddd")
        LikedSong.objects.create(user=dan, song=self.song("liked0", "Liked one", "Someone"))
        for u in (cat, dan):
            NotificationPrefs.objects.update_or_create(user=u, defaults={"tz": "Asia/Kolkata", "tz_offset": 330})
        self.run_day(self.IST)
        self.assertEqual([k for k, _ in self.kinds_sent(cat, songs_only=True)], ["song_of_day"])
        self.assertEqual([k for k, _ in self.kinds_sent(dan, songs_only=True)], ["song_of_day"])
        self.assertEqual(NotificationLog.objects.get(user=dan, kind="song_of_day").payload["data"]["id"], "liked0")
        noon = self.IST + timedelta(hours=9, minutes=7)  # 09:07 IST
        self.assertEqual(push_triggers.daily_slot(cat, "song_morning", noon), "inactive")
        # switch off → none of the daily songs
        NotificationPrefs.objects.filter(user=self.ana).update(categories={"song_of_day": False})
        NotificationLog.objects.filter(user=self.ana).delete()
        self.run_day(self.DAY + timedelta(days=1) - timedelta(hours=5, minutes=30))
        self.assertEqual(self.kinds_sent(songs_only=True), [])

    def test_popular_fallback(self):
        # eve: active, but every song of hers was played in the last 3 days → this week's popular song on Marrow
        tok_e, eve = self.signup("eve")
        self.device(tok_e, TOKEN_B)
        NotificationPrefs.objects.update_or_create(user=eve, defaults={"tz": "UTC", "tz_offset": 0, "quiet_enabled": False})
        self.play(eve, Song.objects.get(pk="fresh00"), self.DAY - timedelta(hours=10))
        hit = self.song("hit000", "Hit", "Band")
        _, fan = self.signup("fan")
        self.play(fan, hit, self.DAY - timedelta(days=2), 4)
        song, text, _ = push_triggers.pick_slot_song(eve, "song_evening", self.DAY + timedelta(hours=18))
        self.assertEqual((song.video_id, text), ("hit000", "song_popular"))
        self.assertEqual(push_triggers.daily_slot(eve, "song_evening", self.DAY + timedelta(hours=18, minutes=7)), "sent")
        self.assertIn("Hit", self.fake.messages[-1]["notification"]["body"])


class HinglishTextTests(TestCase):
    MARKERS = re.compile(r"\b(aap|aapke|aapki|aapka|ne|ka|ki|ke|hai|hain|suno|karo|gaana|gaane|aaj|din|ho|se|mein|"
                         r"kholo|dekho|ab|sab|subah|shaam|raat|dopahar|yaad|kiya|aa|dhun|si|haddiyan|khopdi|lori|ratri|lo|chahiye|bas|ek|baar|purana)\b", re.I)

    def test_every_kind_has_hinglish_variants(self):
        from services.push_texts import pick
        kinds = [k for k in push_service.KIND_CATEGORY if k not in ("news", "admin_message")]
        values = dict(name="Riya", title="Chill Mix", song="Kesariya", by=" – Arijit Singh", artist="Arijit Singh",
                      playlist="Road Trip", days=3, duration="6 ghante", top=" Top artist: Arijit Singh.", version="1.4.0")
        for kind in kinds + ["song_playlist", "song_artist", "song_old_favourite", "song_popular"]:
            variants = TEXTS[kind]
            daily = kind.startswith("song_")
            self.assertGreaterEqual(len(variants), 1 if kind == "test" else 14 if daily else 8, kind)
            for title, body in variants:
                t, b = title.format(**values), body.format(**values)
                self.assertTrue(self.MARKERS.search(f"{t} {b}"), (kind, t, b))
                self.assertLessEqual(len(t), 60, t)
                self.assertLessEqual(len(b), 120, b)
                self.assertNotRegex(f"{t} {b}".lower(), r"youtube|spotify|gaana\.com|jiosaavn|wynk")
            self.assertTrue(all(len(pick(kind, **values)) == 2 for _ in range(3)))
        self.assertEqual(push_triggers.duration_text(6 * 3600 + 1800), "6 ghante 30 minute")
        self.assertEqual(push_triggers.duration_text(3600), "1 ghanta")
        self.assertEqual(push_triggers.duration_text(45 * 60), "45 minute")


class TextRotationTests(TestCase):
    """Day-by-day uniqueness (push_texts.pick_for): no variant of a kind twice within its cycle per listener."""
    V = dict(name="Riya", title="Mix", song="Kesariya", by=" – Arijit Singh", artist="Arijit Singh", playlist="Road Trip",
             days=3, duration="6 ghante", top="", version="1.4.0")

    def test_no_repeat_within_any_window(self):
        from services.push_texts import variant_index
        start = datetime(2026, 12, 27).date().toordinal()
        for kind, variants in TEXTS.items():
            n = len(variants)
            for uid in (1, 2, 77):
                seq = [variant_index(kind, uid, start + d) for d in range(3 * n)]
                for i in range(len(seq) - n + 1):  # every n days in a row: n different variants
                    self.assertEqual(len(set(seq[i:i + n])), n, (kind, uid, i))

    def test_14_days_unique_and_users_differ(self):
        from services.push_texts import pick_for
        start = datetime(2026, 12, 27).date().toordinal()
        for kind in ("song_of_day", "song_morning", "song_afternoon", "song_evening", "song_night"):
            titles = [pick_for(kind, 5, start + 3 + d, **self.V)[0] for d in range(14)]
            self.assertEqual(len(set(titles)), 14, kind)
        same_day = {pick_for("song_of_day", uid, start, **self.V)[0] for uid in range(1, 30)}
        self.assertGreater(len(same_day), 5)  # different listeners get different texts the same day

    def test_titles_unique_across_kinds_and_avoid(self):
        from services.push_texts import pick_for
        templates = [t for vs in TEXTS.values() for t, _ in vs]
        self.assertEqual(len(templates), len(set(templates)))
        first = pick_for("song_popular", 9, 1000, **self.V)
        second = pick_for("song_popular", 9, 1000, avoid={first[0]}, **self.V)
        self.assertNotEqual(first[0], second[0])
