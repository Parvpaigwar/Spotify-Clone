"""Search page history (2026-11-30): recent queries (list deduped / delete one / clear all) and recent opened items
(upsert, cap, delete one), per user, without the YouTube pipeline."""

from django.contrib.auth import get_user_model
from django.test import TestCase, override_settings

from ytmusic.models import SearchHistory, SearchRecentItem

from .test_accounts import PASSWORD, get, post

SONG = {"kind": "song", "id": "yt:Kf5pXDhx5Vc", "title": "End of Beginning", "subtitle": "Djo",
        "thumbnail": "https://lh3.googleusercontent.com/x=w120", "data": {"id": "yt:Kf5pXDhx5Vc", "videoId": "Kf5pXDhx5Vc"}}
ARTIST = {"kind": "artist", "id": "UCabc", "title": "Djo", "subtitle": "Artist", "thumbnail": "https://x.test/a.jpg"}


def delete(client, path, token):
    return client.delete(path, HTTP_AUTHORIZATION=f"Token {token}")


@override_settings(ALLOW_GUEST=False, YOUTUBE_PIPELINE=False)
class SearchHistoryTests(TestCase):
    def user(self, name):
        return post(self.client, "/api/v1/auth/signup", {"username": name, "password": PASSWORD}).json()["token"]

    def setUp(self):
        self.a = self.user("alice")
        self.b = self.user("bob")

    def history(self, token):
        return get(self.client, "/api/v1/search/history", token).json()

    def test_needs_login(self):
        self.assertEqual(self.client.get("/api/v1/search/history").status_code, 401)
        self.assertEqual(post(self.client, "/api/v1/search/recent", SONG).status_code, 401)

    def test_queries_deduped_newest_first_and_capped(self):
        for q in ["djo", "arijit", "DJO", "lofi"]:
            self.assertEqual(post(self.client, "/api/v1/search/history", {"query": q}, self.a).status_code, 201)
        self.assertEqual(self.history(self.a)["history"], ["lofi", "DJO", "arijit"])
        for i in range(30):
            post(self.client, "/api/v1/search/history", {"query": f"q{i}"}, self.a)
        h = self.history(self.a)["history"]
        self.assertEqual((len(h), h[0]), (20, "q29"))
        self.assertEqual(post(self.client, "/api/v1/search/history", {"query": "  "}, self.a).status_code, 400)

    def test_raw_rows_are_pruned(self):
        alice = get_user_model().objects.get(username="alice")
        SearchHistory.objects.bulk_create([SearchHistory(user=alice, query=f"x{i}") for i in range(205)])
        post(self.client, "/api/v1/search/history", {"query": "last"}, self.a)
        self.assertEqual(SearchHistory.objects.filter(user__username="alice").count(), 200)

    def test_delete_one_query_any_case(self):
        for q in ["djo", "arijit", "Djo"]:
            post(self.client, "/api/v1/search/history", {"query": q}, self.a)
        post(self.client, "/api/v1/search/history", {"query": "djo"}, self.b)
        self.assertEqual(delete(self.client, "/api/v1/search/history?q=DJO", self.a).status_code, 204)
        self.assertEqual(self.history(self.a)["history"], ["arijit"])
        self.assertEqual(self.history(self.b)["history"], ["djo"])  # bob's untouched
        self.assertEqual(delete(self.client, "/api/v1/search/history?q=", self.a).status_code, 400)

    def test_recent_items_upsert_order_and_cap(self):
        r = post(self.client, "/api/v1/search/recent", SONG, self.a)
        self.assertEqual(r.status_code, 201)
        self.assertEqual(r.json()["items"][0]["data"]["videoId"], "Kf5pXDhx5Vc")
        post(self.client, "/api/v1/search/recent", ARTIST, self.a)
        post(self.client, "/api/v1/search/recent", {**SONG, "title": "End of Beginning (live)"}, self.a)  # again → front
        items = self.history(self.a)["items"]
        self.assertEqual([(i["kind"], i["id"]) for i in items], [("song", "yt:Kf5pXDhx5Vc"), ("artist", "UCabc")])
        self.assertEqual(items[0]["title"], "End of Beginning (live)")
        for i in range(25):
            post(self.client, "/api/v1/search/recent", {**ARTIST, "id": f"UC{i}"}, self.a)
        items = self.history(self.a)["items"]
        self.assertEqual((len(items), items[0]["id"]), (20, "UC24"))
        self.assertEqual(SearchRecentItem.objects.filter(user__username="alice").count(), 20)

    def test_recent_item_validation(self):
        bad = [{**SONG, "kind": "video"}, {**SONG, "id": ""}, {**SONG, "title": ""}, {**SONG, "data": "x"},
               {**SONG, "data": {"blob": "x" * 5000}}]
        for body in bad:
            self.assertEqual(post(self.client, "/api/v1/search/recent", body, self.a).status_code, 400, body)
        r = post(self.client, "/api/v1/search/recent", {**SONG, "thumbnail": "data:image/png;base64,AAAA"}, self.a)
        self.assertEqual(r.json()["items"][0]["thumbnail"], "")  # data: URLs are dropped

    def test_delete_one_item_and_clear_all_are_per_user(self):
        post(self.client, "/api/v1/search/recent", SONG, self.a)
        post(self.client, "/api/v1/search/recent", {**ARTIST, "id": "UC/with/slash"}, self.a)
        post(self.client, "/api/v1/search/recent", SONG, self.b)
        post(self.client, "/api/v1/search/history", {"query": "djo"}, self.a)
        post(self.client, "/api/v1/search/history", {"query": "bob's"}, self.b)
        self.assertEqual(delete(self.client, "/api/v1/search/recent/artist/UC/with/slash", self.a).status_code, 204)
        self.assertEqual([i["kind"] for i in self.history(self.a)["items"]], ["song"])
        self.assertEqual(delete(self.client, "/api/v1/search/recent/song/yt:Kf5pXDhx5Vc", self.b).status_code, 204)
        self.assertEqual(len(self.history(self.a)["items"]), 1)  # bob deleting his doesn't touch alice's
        self.assertEqual(delete(self.client, "/api/v1/search/history", self.a).status_code, 204)
        self.assertEqual(self.history(self.a), {"history": [], "items": []})
        self.assertEqual(self.history(self.b)["history"], ["bob's"])
