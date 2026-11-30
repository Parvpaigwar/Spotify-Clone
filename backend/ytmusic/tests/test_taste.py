"""Per-account taste + home seeds (me/taste, services/taste_service.py)."""

from datetime import timedelta

from django.test import TestCase, override_settings
from django.utils import timezone

from services.taste_service import first_artist
from ytmusic.models import TasteProfile

from .test_accounts import PASSWORD, get, post

API = "/api/v1"


def track(vid, title, artist, dur=200):
    return {"videoId": vid, "title": title, "artists": [{"name": artist, "browseId": None}], "durationS": dur, "thumbnails": ["https://img/x.jpg"]}


ARIJIT = track("arijit00001", "Tum Hi Ho", "Arijit Singh")
ARIJIT2 = track("arijit00002", "Channa Mereya", "Arijit Singh, Pritam")
DRAKE = track("drake000001", "One Dance", "Drake")
LOCAL = track("local:3", "Bone Song", "Skeleton Crew")


@override_settings(ALLOW_GUEST=False)
class TasteTests(TestCase):
    def user(self, name):
        return post(self.client, f"{API}/auth/signup", {"username": name, "password": PASSWORD}).json()["token"]

    def play(self, token, t, listened=180, ago_min=0):
        at = (timezone.now() - timedelta(minutes=ago_min)).isoformat()
        r = post(self.client, f"{API}/events/playback", {"track": t, "startedAt": at, "listenedS": listened}, token)
        self.assertEqual(r.status_code, 201)

    def test_login_required(self):
        self.assertEqual(get(self.client, f"{API}/me/taste").status_code, 401)
        self.assertEqual(post(self.client, f"{API}/me/taste", {"artists": {"X": 1}}).status_code, 401)

    def test_new_account_is_empty(self):
        a = self.user("alice")
        body = get(self.client, f"{API}/me/taste", a).json()
        self.assertEqual(body["taste"]["artists"], {})
        self.assertEqual(body["seeds"], {"listenAgain": [], "recent": [], "liked": [], "topArtists": [], "searches": []})

    def test_deltas_add_up_and_stay_per_account(self):
        a, b = self.user("alice"), self.user("bob")
        post(self.client, f"{API}/me/taste", {"artists": {"Arijit Singh": 3}, "genres": {"Bollywood": 1}}, a)
        # a second device of the same account adds to it instead of overwriting
        r = post(self.client, f"{API}/me/taste", {"artists": {"Arijit Singh": 2, "Drake": -1.5}}, a)
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.json()["taste"]["artists"], {"Arijit Singh": 5.0})  # Drake ≤ 0 → dropped
        self.assertEqual(r.json()["taste"]["genres"], {"Bollywood": 1.0})
        post(self.client, f"{API}/me/taste", {"artists": {"Drake": 4}}, b)
        self.assertEqual(get(self.client, f"{API}/me/taste", b).json()["taste"]["artists"], {"Drake": 4.0})
        self.assertEqual(get(self.client, f"{API}/me/taste", a).json()["taste"]["artists"], {"Arijit Singh": 5.0})

    def test_validation(self):
        a = self.user("alice")
        for bad in ({"artists": [1]}, {"artists": {"X": "lots"}}, {"artists": {"X": 99}}, {"genres": {"X": True}},
                    {"artists": {f"a{i}": 1 for i in range(61)}}):
            r = post(self.client, f"{API}/me/taste", bad, a)
            self.assertEqual((r.status_code, r.json()["error"]["code"]), (400, "BAD_REQUEST"), bad)
        r = self.client.post(f"{API}/me/taste", "[1]", content_type="application/json", HTTP_AUTHORIZATION=f"Token {a}")
        self.assertEqual(r.status_code, 400)
        self.assertEqual(self.client.delete(f"{API}/me/taste", HTTP_AUTHORIZATION=f"Token {a}").status_code, 405)

    def test_first_profile_comes_from_history(self):
        a = self.user("alice")
        self.play(a, ARIJIT, listened=190)  # finished: +1 +2
        self.play(a, ARIJIT2, listened=20)  # first artist "Arijit Singh" (split on the comma): +1
        self.play(a, DRAKE, listened=20)  # +1
        self.play(a, LOCAL, listened=190)  # Marrow's own song: made-up artist, ignored
        post(self.client, f"{API}/library/liked/drake000001", {"track": DRAKE}, a)  # +3
        artists = get(self.client, f"{API}/me/taste", a).json()["taste"]["artists"]
        self.assertEqual(artists, {"Arijit Singh": 4.0, "Drake": 4.0})
        self.assertTrue(TasteProfile.objects.filter(user__username="alice").exists())

    def test_seeds_are_per_account(self):
        a, b = self.user("alice"), self.user("bob")
        for i in range(3):
            self.play(a, ARIJIT, ago_min=30 - i)
        self.play(a, ARIJIT2, ago_min=10)
        self.play(a, ARIJIT2, ago_min=5)
        self.play(a, DRAKE, ago_min=1)
        post(self.client, f"{API}/search/history", {"query": "lofi beats"}, a)
        post(self.client, f"{API}/search/history", {"query": "Lofi Beats "}, a)
        self.play(b, DRAKE)
        self.play(b, DRAKE)

        s = get(self.client, f"{API}/me/taste", a).json()["seeds"]
        self.assertEqual([t["videoId"] for t in s["listenAgain"]], ["arijit00001", "arijit00002"])  # Drake: 1 play only
        self.assertEqual(s["listenAgain"][0]["plays"], 3)
        self.assertEqual([t["videoId"] for t in s["recent"]], ["drake000001", "arijit00002", "arijit00001"])
        self.assertEqual(s["topArtists"][0], {"name": "Arijit Singh", "plays": 5})
        self.assertEqual(s["searches"], ["Lofi Beats"])  # newest spelling, duplicates folded

        s = get(self.client, f"{API}/me/taste", b).json()["seeds"]
        self.assertEqual([t["videoId"] for t in s["listenAgain"]], ["drake000001"])
        self.assertEqual(s["searches"], [])
        self.assertEqual([x["name"] for x in s["topArtists"]], ["Drake"])

    def test_liked_seed_and_old_plays(self):
        a = self.user("alice")
        post(self.client, f"{API}/library/liked/arijit00001", {"track": ARIJIT}, a)
        self.play(a, DRAKE, ago_min=200 * 24 * 60)  # older than half a year: not "listen again"
        self.play(a, DRAKE, ago_min=199 * 24 * 60)
        s = get(self.client, f"{API}/me/taste", a).json()["seeds"]
        self.assertEqual([t["videoId"] for t in s["liked"]], ["arijit00001"])
        self.assertTrue(s["liked"][0]["liked"])
        self.assertEqual(s["listenAgain"], [])
        self.assertEqual(s["topArtists"], [])  # older than 90 days

    def test_first_artist(self):
        self.assertEqual(first_artist("Pritam, Arijit Singh & Neeti Mohan"), "Pritam")
        self.assertEqual(first_artist("Diljit Dosanjh feat. Sia"), "Diljit Dosanjh")
        self.assertEqual(first_artist(""), "")
