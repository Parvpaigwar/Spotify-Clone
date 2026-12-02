"""Admin panel APIs (admin/overview, users, users/<id>, activity, songs, metric) and the real-minutes rule
(services/listening.py)."""

import json
from datetime import timedelta

from django.contrib.auth import get_user_model
from django.test import TestCase, override_settings
from django.utils import timezone

from services import listening
from ytmusic.models import PlaybackEvent, Song

from .test_accounts import PASSWORD, TRACK, TRACK2, get, post

API = "/api/v1"
T0 = timezone.now() - timedelta(hours=2)


def ev(uid, start, secs, song="s1", dur=200, eid=None):
    return {"id": eid or id(start) + secs, "user_id": uid, "song_id": song, "started_at": start, "listened_s": secs,
            "song__duration_s": dur}


class ListeningRuleTests(TestCase):
    def test_cap_and_overlap(self):
        rows = [
            ev(1, T0, 311, dur=311, eid=1),
            ev(1, T0 + timedelta(seconds=29), 311, dur=311, eid=2),  # second tab: overlaps the first
            ev(1, T0 + timedelta(seconds=600), 999, dur=100, eid=3),  # repeat / stuck counter: capped at the length
            ev(2, T0, 311, dur=311, eid=4),  # another listener: own timeline
            ev(1, T0 + timedelta(seconds=2000), 50, dur=None, eid=5),  # unknown length: kept
        ]
        eff = listening.effective(rows)
        self.assertEqual(eff[1], 311)
        self.assertEqual(eff[2], 29)  # only the part after the first listen ended
        self.assertEqual(eff[3], 100)
        self.assertEqual(eff[4], 311)
        self.assertEqual(eff[5], 50)

    def test_back_to_back_and_pauses(self):
        # a song with a pause: started at T0, 100 s heard, next song after the pause: nothing is lost
        rows = [ev(1, T0, 100, eid=1), ev(1, T0 + timedelta(seconds=400), 120, eid=2)]
        self.assertEqual(sum(listening.effective(rows).values()), 220)

    def test_sessions(self):
        rows = [dict(ev(1, T0, 100, eid=1), seconds=100), dict(ev(1, T0 + timedelta(minutes=10), 60, eid=2), seconds=60),
                dict(ev(1, T0 + timedelta(hours=2), 30, eid=3), seconds=30)]
        s = listening.sessions(rows)
        self.assertEqual([(x["plays"], x["seconds"]) for x in s], [(2, 160), (1, 30)])


@override_settings(ALLOW_GUEST=True, YOUTUBE_PIPELINE=True)
class AdminPanelTests(TestCase):
    def signup(self, name, email=None):
        body = {"username": name, "password": PASSWORD}
        if email:
            body["email"] = email
        return post(self.client, f"{API}/auth/signup", body).json()["token"]

    def setUp(self):
        self.boss = self.signup("boss", "boss@example.com")
        get_user_model().objects.filter(username="boss").update(is_staff=True)
        self.bob = self.signup("bob", "bob@example.com")
        self.carol = self.signup("carol")
        now = timezone.now()
        play = lambda tok, track, secs, ago_min, **kw: post(self.client, f"{API}/events/playback", {  # noqa: E731
            "track": track, "listenedS": secs, "startedAt": (now - timedelta(minutes=ago_min)).isoformat(), **kw}, tok)
        play(self.bob, TRACK, 160, 30, clientId="a1", mode="app", platform="android")
        play(self.bob, TRACK, 160, 29, clientId="a2", mode="web", platform="web")  # 2nd tab at once: overlaps
        play(self.bob, TRACK2, 500, 10, clientId="a3")  # capped at 100 s
        play(self.carol, TRACK, 60, 5)
        post(self.client, f"{API}/search/history", {"query": "djo"}, self.bob)
        post(self.client, f"{API}/library/liked/{TRACK['videoId']}", {"track": TRACK}, self.carol)

    def test_gates(self):
        paths = ["admin/overview", "admin/users", "admin/users/1", "admin/users/1/history", "admin/activity",
                 "admin/songs", f"admin/songs/{TRACK['videoId']}", "admin/metric/minutes", "admin/reports",
                 "admin/reports/1", "admin/badge"]
        for p in paths:
            self.assertEqual(get(self.client, f"{API}/{p}", self.bob).status_code, 403, p)
            self.assertEqual(get(self.client, f"{API}/{p}").status_code, 403, p)  # guest

    def test_client_id_upserts(self):
        post(self.client, f"{API}/events/playback", {"track": TRACK, "listenedS": 40, "clientId": "x"}, self.carol)
        post(self.client, f"{API}/events/playback", {"track": TRACK, "listenedS": 90, "clientId": "x"}, self.carol)
        post(self.client, f"{API}/events/playback", {"track": TRACK, "listenedS": 20, "clientId": "x"}, self.carol)  # never lowers
        rows = PlaybackEvent.objects.filter(client_id="x")
        self.assertEqual([r.listened_s for r in rows], [90])
        # the played file's length caps the seconds (a 30 s preview)
        post(self.client, f"{API}/events/playback", {"track": TRACK, "listenedS": 45, "mediaDurationS": 30, "clientId": "y"}, self.carol)
        self.assertEqual(PlaybackEvent.objects.get(client_id="y").listened_s, 32)

    def test_overview(self):
        d = get(self.client, f"{API}/admin/overview?tz=-330&period=7d", self.boss).json()
        self.assertEqual(d["users"]["total"], 3)
        self.assertGreaterEqual(d["users"]["activeNow"], 1)
        week = d["listening"]["7d"]
        self.assertEqual(week["plays"], 3)  # bob's 2nd tab of the same song at once = the same play
        self.assertEqual(week["skips"], 1)
        # logged: 160 + 160 + 500 + 60 = 880 s = 14 min; real: 160 + 60 (overlap) + 100 (cap) + 60 = 380 s = 6 min
        self.assertEqual(week["loggedMinutes"], 14)
        self.assertEqual(week["minutes"], 6)
        self.assertEqual(week["listeners"], 2)
        self.assertEqual(d["top"]["songs"][0]["videoId"], TRACK["videoId"])
        self.assertEqual(d["top"]["searches"][0], {"query": "djo", "count": 1})
        self.assertEqual(d["modes"]["app"]["plays"], 1)
        self.assertEqual(len(d["charts"]["minutes"]), 30)
        self.assertEqual(len(d["heatmap"]), 7)
        self.assertEqual(len(d["heatmap"][0]), 24)
        self.assertIn("minutes", d["how"])
        self.assertIn("new", d["reports"])

    def test_users_list(self):
        d = get(self.client, f"{API}/admin/users?sort=minutes", self.boss).json()
        self.assertEqual(d["total"], 3)
        self.assertEqual(d["results"][0]["username"], "bob")
        self.assertEqual(d["results"][0]["minutes"], 5)  # 160 + 60 + 100 = 320 s
        d = get(self.client, f"{API}/admin/users?q=car", self.boss).json()
        self.assertEqual([u["username"] for u in d["results"]], ["carol"])
        d = get(self.client, f"{API}/admin/users?filter=admin", self.boss).json()
        self.assertEqual([u["username"] for u in d["results"]], ["boss"])
        d = get(self.client, f"{API}/admin/users?filter=noplays", self.boss).json()
        self.assertEqual([u["username"] for u in d["results"]], ["boss"])
        d = get(self.client, f"{API}/admin/users?size=2&page=2&sort=name&dir=asc", self.boss).json()
        self.assertEqual((d["pages"], [u["username"] for u in d["results"]]), (2, ["carol"]))

    def test_user_detail(self):
        bob = get_user_model().objects.get(username="bob")
        d = get(self.client, f"{API}/admin/users/{bob.id}?tz=0", self.boss).json()
        self.assertEqual(d["profile"]["email"], "bob@example.com")
        self.assertEqual(d["totals"]["plays"], 2)  # the 2nd tab of the same song is not a 2nd play
        self.assertEqual(d["totals"]["events"], 3)
        self.assertEqual(d["totals"]["minutes"], 5)  # 320 s
        self.assertEqual(d["totals"]["loggedMinutes"], 13)
        self.assertEqual(d["lastPlayed"]["song"]["videoId"], TRACK2["videoId"])
        self.assertEqual(d["lastPlayed"]["seconds"], 100)
        self.assertEqual(d["history"]["total"], 3)
        self.assertEqual(d["searches"][0]["query"], "djo")
        self.assertTrue(d["devices"])
        raw = json.dumps(d)
        for secret in (PASSWORD, self.bob, "key_hash"):
            self.assertNotIn(secret, raw)
        h = get(self.client, f"{API}/admin/users/{bob.id}/history?size=2&page=2", self.boss).json()
        self.assertEqual((h["total"], len(h["results"])), (3, 1))
        self.assertEqual(get(self.client, f"{API}/admin/users/99999", self.boss).status_code, 404)
        self.assertEqual(get(self.client, f"{API}/admin/users/{bob.id}/nope", self.boss).status_code, 404)

    def test_activity(self):
        d = get(self.client, f"{API}/admin/activity", self.boss).json()
        kinds = {a["kind"] for a in d["results"]}
        self.assertTrue({"play", "like", "signup", "search"} <= kinds)
        d = get(self.client, f"{API}/admin/activity?kind=play&size=2", self.boss).json()
        self.assertEqual(len(d["results"]), 2)
        self.assertTrue(d["hasMore"])
        carol = get_user_model().objects.get(username="carol")
        d = get(self.client, f"{API}/admin/activity?user={carol.id}", self.boss).json()
        self.assertEqual({a["username"] for a in d["results"]}, {"carol"})

    def test_songs_and_metric(self):
        d = get(self.client, f"{API}/admin/songs?period=7d", self.boss).json()
        self.assertEqual(d["results"][0]["videoId"], TRACK["videoId"])
        self.assertEqual((d["results"][0]["plays"], d["results"][0]["listeners"]), (2, 2))
        s = get(self.client, f"{API}/admin/songs/{TRACK['videoId']}", self.boss).json()
        self.assertEqual(s["totals"]["plays"], 2)
        self.assertEqual(s["totals"]["events"], 3)
        self.assertEqual([x["counted"] for x in s["log"]].count("overlap"), 1)
        self.assertEqual(s["totals"]["likes"], 1)
        self.assertEqual({x["user"]["username"] for x in s["listeners"]}, {"bob", "carol"})
        self.assertEqual(get(self.client, f"{API}/admin/songs/nope", self.boss).status_code, 404)
        m = get(self.client, f"{API}/admin/metric/minutes?period=7d", self.boss).json()
        users = next(t for t in m["tables"] if t["id"] == "users")
        self.assertEqual([(r["user"]["username"], r["minutes"]) for r in users["rows"]], [("bob", 5), ("carol", 1)])
        self.assertEqual(m["sum"], 6)
        self.assertTrue(m["note"])
        from services.admin_metrics import METRICS
        for key in METRICS:
            for period in ("today", "7d", "30d", "all"):
                r = get(self.client, f"{API}/admin/metric/{key}?period={period}&tz=-330", self.boss)
                self.assertEqual(r.status_code, 200, (key, period))
                self.assertTrue(r.json()["tables"], key)
        self.assertEqual(get(self.client, f"{API}/admin/metric/bogus", self.boss).status_code, 404)

    def test_stats_page_uses_real_minutes(self):
        d = get(self.client, f"{API}/analytics/summary?days=7", self.bob).json()
        self.assertEqual(d["minutes"], 5)
        Song.objects.all()  # (keeps the import used)
