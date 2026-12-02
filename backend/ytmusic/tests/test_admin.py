"""Admin overview: GET /api/v1/admin/stats (staff only, full listener details, counts, charts, feed)."""

import json
from datetime import timedelta

from django.contrib.auth import get_user_model
from django.test import TestCase, override_settings
from django.utils import timezone

from services.admin_service import show_email
from ytmusic.models import PlaybackEvent

from .test_accounts import PASSWORD, TRACK, TRACK2, get, post

API = "/api/v1"


@override_settings(ALLOW_GUEST=True, YOUTUBE_PIPELINE=True)
class AdminStatsTests(TestCase):
    def signup(self, name, email=None):
        body = {"username": name, "password": PASSWORD}
        if email:
            body["email"] = email
        return post(self.client, f"{API}/auth/signup", body).json()["token"]

    def make_admin(self, name):
        get_user_model().objects.filter(username=name).update(is_staff=True)

    def test_gate(self):
        self.assertEqual(get(self.client, f"{API}/admin/stats").status_code, 403)  # guest (ALLOW_GUEST on)
        a = self.signup("alice")
        r = get(self.client, f"{API}/admin/stats", a)
        self.assertEqual((r.status_code, r.json()["error"]["code"]), (403, "FORBIDDEN"))
        self.assertEqual(get(self.client, f"{API}/admin/stats", "bogus").status_code, 401)
        self.make_admin("alice")
        self.assertEqual(get(self.client, f"{API}/admin/stats", a).status_code, 200)
        self.assertEqual(post(self.client, f"{API}/admin/stats", {}, a).status_code, 405)

    @override_settings(ALLOW_GUEST=False)
    def test_gate_without_guest(self):
        self.assertEqual(get(self.client, f"{API}/admin/stats").status_code, 401)

    def test_stats_content(self):
        boss = self.signup("boss", "parv@gmail.com")
        self.make_admin("boss")
        bob = self.signup("bob", "bob.smith@example.com")
        self.signup("carol")
        post(self.client, f"{API}/events/playback", {"track": TRACK, "listenedS": 120}, bob)
        post(self.client, f"{API}/events/playback", {"track": TRACK, "listenedS": 60}, boss)
        # bob's second song started 10 minutes earlier (two listens at the same moment would overlap: counted once)
        earlier = (timezone.now() - timedelta(minutes=10)).isoformat()
        post(self.client, f"{API}/events/playback", {"track": TRACK2, "listenedS": 30, "startedAt": earlier}, bob)
        post(self.client, f"{API}/events/playback", {"track": TRACK2, "listenedS": 30})  # guest
        post(self.client, f"{API}/library/liked/{TRACK['videoId']}", {"track": TRACK}, bob)
        post(self.client, f"{API}/library/playlists", {"title": "Night bones"}, bob)
        for q in ("Djo", "djo ", "arijit"):
            post(self.client, f"{API}/search/history", {"query": q}, bob)
        # an old play: counted in the total, not in this week's tops or the 30-day chart
        old = PlaybackEvent.objects.filter(user__username="bob").first()
        PlaybackEvent.objects.create(user=old.user, song=old.song, started_at=timezone.now() - timedelta(days=60),
                                     listened_s=10)

        d = get(self.client, f"{API}/admin/stats?tz=-330", boss).json()
        self.assertEqual(d["users"]["total"], 3)  # guest not counted
        self.assertEqual(d["users"]["admins"], 1)
        self.assertEqual(d["users"]["new7d"], 3)
        self.assertEqual(d["users"]["activeToday"], 3)  # everyone used a token today
        self.assertEqual(d["plays"]["total"], 5)
        self.assertEqual(d["plays"]["last7d"], 4)
        self.assertEqual(d["plays"]["guest"], 1)
        self.assertEqual(d["plays"]["minutes7d"], 4)
        self.assertEqual(d["library"], {"playlists": 1, "starterPlaylists": 0, "likes": 1, "likes7d": 1})
        self.assertEqual(d["searches"]["last7d"], 3)
        self.assertEqual(d["searches"]["top"][0], {"query": "djo", "count": 2})
        self.assertEqual(d["topSongs"][0]["videoId"], TRACK["videoId"])
        self.assertEqual((d["topSongs"][0]["plays"], d["topSongs"][0]["listeners"]), (2, 2))
        self.assertEqual(d["topSongs"][0]["artists"], "Djo")
        self.assertIn({"name": "Djo", "plays": 2}, d["topArtists"][:2])  # tie with X (bob + guest)
        self.assertEqual(len(d["charts"]["signups"]), 30)
        self.assertEqual(d["charts"]["signups"][-1]["count"], 3)
        self.assertEqual(sum(x["count"] for x in d["charts"]["plays"]), 4)
        latest = {u["username"]: u for u in d["latestUsers"]}
        self.assertEqual(set(latest), {"boss", "bob", "carol"})
        self.assertTrue(latest["bob"]["email"].endswith("@example.com"))
        self.assertEqual(latest["carol"]["email"], "")
        self.assertEqual(latest["bob"]["plays"], 3)
        self.assertTrue(latest["boss"]["isAdmin"])
        kinds = {a["kind"] for a in d["activity"]}
        self.assertTrue({"play", "like", "playlist", "signup", "search"} <= kinds)
        ats = [a["at"] for a in d["activity"]]
        self.assertEqual(ats, sorted(ats, reverse=True))
        # nothing secret in the answer
        raw = json.dumps(d)
        for secret in (PASSWORD, boss, bob, "password", "key_hash"):
            self.assertNotIn(secret, raw)

    def test_show_email(self):
        self.assertEqual(show_email("parv@gmail.com"), "parv@gmail.com")
        self.assertEqual(show_email("abc@no-email.marrow.invalid"), "")
        self.assertEqual(show_email(""), "")
