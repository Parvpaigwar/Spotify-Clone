"""Preferences, playlist order/rename, saved items, friends (social/*), podcast search parsing."""

import json
from datetime import timedelta
from unittest import mock

from django.core.cache import cache
from django.test import SimpleTestCase, TestCase, override_settings
from django.utils import timezone

from domain.models import MusicVideoType
from providers.youtube import parsers
from services import catalog_service
from ytmusic.models import Follow, PlaybackEvent, SavedItem, UserPreferences

from .test_accounts import PASSWORD, TRACK, TRACK2, get, post
from .test_pipeline import fixture

API = "/api/v1"


def send(client, method, path, data=None, token=None):
    extra = {"HTTP_AUTHORIZATION": f"Token {token}"} if token else {}
    body = data if isinstance(data, (str, bytes)) else json.dumps(data if data is not None else {})
    return getattr(client, method.lower())(path, body, content_type="application/json", **extra)


class Base(TestCase):
    def user(self, name):
        return post(self.client, f"{API}/auth/signup", {"username": name, "password": PASSWORD}).json()["token"]


@override_settings(ALLOW_GUEST=True)
class PreferencesTests(Base):
    def test_get_patch_merge_and_clear(self):
        a = self.user("alice")
        self.assertEqual(get(self.client, f"{API}/me/preferences", a).json(), {"preferences": {}})
        r = send(self.client, "PATCH", f"{API}/me/preferences", {"style": {"accent": "violet"}, "nowPlayingSize": 2}, a)
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.json()["preferences"], {"style": {"accent": "violet"}, "nowPlayingSize": 2})
        # shallow merge: other keys stay, a nested object is replaced wholesale
        r = send(self.client, "PATCH", f"{API}/me/preferences", {"style": {"font": "mono"}, "home": ["a"]}, a)
        self.assertEqual(r.json()["preferences"], {"style": {"font": "mono"}, "nowPlayingSize": 2, "home": ["a"]})
        # null is stored as null
        r = send(self.client, "PATCH", f"{API}/me/preferences", {"home": None}, a)
        self.assertEqual(r.json()["preferences"]["home"], None)
        self.assertIn("home", get(self.client, f"{API}/me/preferences", a).json()["preferences"])

    def test_validation(self):
        a = self.user("alice")
        r = send(self.client, "PATCH", f"{API}/me/preferences", {"style": {}, "evil": 1}, a)
        self.assertEqual((r.status_code, r.json()["error"]["code"]), (400, "BAD_REQUEST"))
        self.assertEqual(send(self.client, "PATCH", f"{API}/me/preferences", [1, 2], a).status_code, 400)
        self.assertEqual(send(self.client, "PATCH", f"{API}/me/preferences", "not json", a).status_code, 400)
        r = send(self.client, "PATCH", f"{API}/me/preferences", {"home": "x" * (64 * 1024)}, a)
        self.assertEqual((r.status_code, r.json()["error"]["code"]), (413, "PAYLOAD_TOO_LARGE"))
        self.assertFalse(UserPreferences.objects.exists() and UserPreferences.objects.get().data)  # nothing stored
        self.assertEqual(send(self.client, "POST", f"{API}/me/preferences", {}, a).status_code, 405)

    def test_isolation_and_guest(self):
        a, b = self.user("alice"), self.user("bob")
        send(self.client, "PATCH", f"{API}/me/preferences", {"whatsNewSeenAt": "2026-11-28"}, a)
        self.assertEqual(get(self.client, f"{API}/me/preferences", b).json()["preferences"], {})
        r = send(self.client, "PATCH", f"{API}/me/preferences", {"playback": {"crossfade": 3}})  # guest
        self.assertEqual(r.status_code, 200)
        self.assertEqual(get(self.client, f"{API}/me/preferences").json()["preferences"], {"playback": {"crossfade": 3}})
        self.assertNotIn("playback", get(self.client, f"{API}/me/preferences", a).json()["preferences"])

    @override_settings(ALLOW_GUEST=False)
    def test_no_guest_401(self):
        self.assertEqual(get(self.client, f"{API}/me/preferences").status_code, 401)


TRACK3 = {"videoId": "zzzzzzzzzzz", "title": "Third", "artists": [{"name": "Y"}], "durationS": 90}


@override_settings(ALLOW_GUEST=True)
class PlaylistOrderTests(Base):
    def make(self, token):
        p = post(self.client, f"{API}/library/playlists", {"title": "Mix"}, token).json()
        post(self.client, f"{API}/library/playlists/{p['id']}/items", {"tracks": [TRACK, TRACK2, TRACK3]}, token)
        return p["id"]

    def ids(self, data):
        return [t["videoId"] for t in data["tracks"]]

    def test_reorder(self):
        a = self.user("alice")
        pk = self.make(a)
        new = [TRACK3["videoId"], TRACK["videoId"], TRACK2["videoId"]]
        r = send(self.client, "PUT", f"{API}/library/playlists/{pk}/order", {"videoIds": new}, a)
        self.assertEqual(r.status_code, 200)
        self.assertEqual(self.ids(r.json()), new)
        detail = get(self.client, f"{API}/library/playlists/{pk}", a).json()
        self.assertEqual(self.ids(detail), new)
        self.assertEqual(set(r.json()) , set(detail))  # same JSON shape as GET
        # list endpoint: thumbnail/count follow the new first item
        self.assertEqual(get(self.client, f"{API}/library/playlists", a).json()["playlists"][0]["count"], 3)
        # appending after a reorder goes to the end
        post(self.client, f"{API}/library/playlists/{pk}/items", {"track": {"videoId": "appendedvid", "title": "Last"}}, a)
        self.assertEqual(self.ids(get(self.client, f"{API}/library/playlists/{pk}", a).json())[-1], "appendedvid")

    def test_reorder_must_be_permutation(self):
        a = self.user("alice")
        pk = self.make(a)
        v1, v2, v3 = TRACK["videoId"], TRACK2["videoId"], TRACK3["videoId"]
        for bad in ([v1, v2], [v1, v2, v3, v3], [v1, v2, "unknownvid1"], [v1, v1, v2], None, "abc", [v1, v2, 3]):
            r = send(self.client, "PUT", f"{API}/library/playlists/{pk}/order", {"videoIds": bad}, a)
            self.assertEqual((r.status_code, r.json()["error"]["code"]), (400, "BAD_REQUEST"), bad)
        self.assertEqual(self.ids(get(self.client, f"{API}/library/playlists/{pk}", a).json()), [v1, v2, v3])
        self.assertEqual(send(self.client, "POST", f"{API}/library/playlists/{pk}/order", {"videoIds": []}, a).status_code, 405)

    def test_rename(self):
        a = self.user("alice")
        pk = self.make(a)
        r = send(self.client, "PATCH", f"{API}/library/playlists/{pk}", {"title": "  Night bones  "}, a)
        self.assertEqual((r.status_code, r.json()["title"]), (200, "Night bones"))
        self.assertEqual(len(r.json()["tracks"]), 3)
        r = send(self.client, "PATCH", f"{API}/library/playlists/{pk}", {"title": "  "}, a)
        self.assertEqual((r.status_code, r.json()["error"]["code"]), (400, "BAD_REQUEST"))

    def test_other_users_playlist_404(self):
        a, b = self.user("alice"), self.user("bob")
        pk = self.make(a)
        new = [TRACK3["videoId"], TRACK["videoId"], TRACK2["videoId"]]
        r = send(self.client, "PUT", f"{API}/library/playlists/{pk}/order", {"videoIds": new}, b)
        self.assertEqual((r.status_code, r.json()["error"]["code"]), (404, "NOT_FOUND"))
        self.assertEqual(send(self.client, "PATCH", f"{API}/library/playlists/{pk}", {"title": "Mine"}, b).status_code, 404)
        self.assertEqual(get(self.client, f"{API}/library/playlists/{pk}", a).json()["title"], "Mix")


EPISODE = {"kind": "episode", "id": "KVDs3-zuTyo", "title": "Essentials", "subtitle": "Huberman Lab",
           "thumbnails": ["https://i.ytimg.com/vi/KVDs3-zuTyo/hqdefault.jpg"],
           "data": {"videoId": "KVDs3-zuTyo", "title": "Essentials", "videoType": "MUSIC_VIDEO_TYPE_PODCAST_EPISODE"}}


@override_settings(ALLOW_GUEST=True)
class SavedItemTests(Base):
    def test_save_list_idempotent_delete(self):
        a = self.user("alice")
        r = post(self.client, f"{API}/library/saved", {"kind": "artist", "id": "UC123", "title": "Djo"}, a)
        self.assertEqual(r.status_code, 201)
        self.assertEqual({k: r.json()[k] for k in ("kind", "id", "title", "subtitle", "thumbnails", "data")},
                         {"kind": "artist", "id": "UC123", "title": "Djo", "subtitle": "", "thumbnails": [], "data": None})
        self.assertIn("savedAt", r.json())
        r = post(self.client, f"{API}/library/saved", EPISODE, a)
        self.assertEqual((r.status_code, r.json()["data"]["videoId"]), (201, "KVDs3-zuTyo"))
        # re-saving updates and answers 200, no duplicate
        r = post(self.client, f"{API}/library/saved", {**EPISODE, "title": "Essentials (new)"}, a)
        self.assertEqual((r.status_code, r.json()["title"]), (200, "Essentials (new)"))
        self.assertEqual(SavedItem.objects.count(), 2)
        # same id, different kind = different item
        self.assertEqual(post(self.client, f"{API}/library/saved", {"kind": "playlist", "id": "UC123", "title": "x"}, a).status_code, 201)

        items = get(self.client, f"{API}/library/saved", a).json()["items"]
        self.assertEqual([(i["kind"], i["id"]) for i in items], [("playlist", "UC123"), ("episode", "KVDs3-zuTyo"), ("artist", "UC123")])
        self.assertEqual([i["id"] for i in get(self.client, f"{API}/library/saved?kind=episode", a).json()["items"]], ["KVDs3-zuTyo"])

        self.assertEqual(self.client.delete(f"{API}/library/saved/episode/KVDs3-zuTyo", HTTP_AUTHORIZATION=f"Token {a}").status_code, 204)
        self.assertEqual(self.client.delete(f"{API}/library/saved/episode/KVDs3-zuTyo", HTTP_AUTHORIZATION=f"Token {a}").status_code, 204)
        self.assertEqual(get(self.client, f"{API}/library/saved?kind=episode", a).json()["items"], [])

    def test_validation(self):
        a = self.user("alice")
        for bad in ({"kind": "song", "id": "x"}, {"kind": "album"}, {"kind": "album", "id": ""}, {"kind": "album", "id": "x" * 65},
                    {"kind": "album", "id": 5}, {"kind": "album", "id": "MPRE1", "thumbnails": "nope"}):
            r = post(self.client, f"{API}/library/saved", bad, a)
            self.assertEqual((r.status_code, r.json()["error"]["code"]), (400, "BAD_REQUEST"), bad)
        r = post(self.client, f"{API}/library/saved", {"kind": "album", "id": "MPRE1", "data": {"x": "y" * 70000}}, a)
        self.assertEqual(r.status_code, 413)
        self.assertEqual(get(self.client, f"{API}/library/saved?kind=nope", a).status_code, 400)
        self.assertEqual(self.client.delete(f"{API}/library/saved/nope/x", HTTP_AUTHORIZATION=f"Token {a}").status_code, 400)
        self.assertEqual(send(self.client, "POST", f"{API}/library/saved", "[]", a).status_code, 400)
        self.assertFalse(SavedItem.objects.exists())

    def test_isolation(self):
        a, b = self.user("alice"), self.user("bob")
        post(self.client, f"{API}/library/saved", {"kind": "album", "id": "MPREb_1", "title": "Decide"}, a)
        self.assertEqual(get(self.client, f"{API}/library/saved", b).json()["items"], [])
        self.assertEqual(get(self.client, f"{API}/library/saved").json()["items"], [])  # guest
        self.client.delete(f"{API}/library/saved/album/MPREb_1", HTTP_AUTHORIZATION=f"Token {b}")  # not bob's: no-op
        self.assertEqual(len(get(self.client, f"{API}/library/saved", a).json()["items"]), 1)
        # bob can save the same id independently
        self.assertEqual(post(self.client, f"{API}/library/saved", {"kind": "album", "id": "MPREb_1"}, b).status_code, 201)


@override_settings(ALLOW_GUEST=True)
class SocialTests(Base):
    def test_find_users(self):
        a = self.user("alice")
        for n in ("bob", "Bobby", "rebob", "carol"):
            self.user(n)
        get(self.client, f"{API}/library/liked")  # creates the guest user
        r = get(self.client, f"{API}/social/users?q=BOB", a).json()["users"]
        self.assertEqual([u["username"] for u in r], ["bob", "Bobby", "rebob"])  # prefix matches first
        self.assertTrue(all(u["following"] is False for u in r))
        post(self.client, f"{API}/social/following", {"username": "bob"}, a)
        r = get(self.client, f"{API}/social/users?q=bob", a).json()["users"]
        self.assertEqual({u["username"]: u["following"] for u in r}, {"bob": True, "Bobby": False, "rebob": False})
        self.assertEqual(get(self.client, f"{API}/social/users?q=alice", a).json()["users"], [])  # never yourself
        self.assertEqual(get(self.client, f"{API}/social/users?q=guest", a).json()["users"], [])  # never the guest
        self.assertEqual(get(self.client, f"{API}/social/users?q=", a).json()["users"], [])
        self.assertEqual(get(self.client, f"{API}/social/users?q=%20%20", a).json()["users"], [])

    def test_search_limit(self):
        a = self.user("alice")
        for i in range(22):
            self.user(f"user{i:02d}")
        self.assertEqual(len(get(self.client, f"{API}/social/users?q=user", a).json()["users"]), 20)

    def test_follow_unfollow(self):
        a, b = self.user("alice"), self.user("bob")
        r = post(self.client, f"{API}/social/following", {"username": "BOB"}, a)
        self.assertEqual((r.status_code, r.json()["username"]), (201, "bob"))
        self.assertEqual(post(self.client, f"{API}/social/following", {"username": "bob"}, a).status_code, 201)  # idempotent
        self.assertEqual(Follow.objects.count(), 1)
        users = get(self.client, f"{API}/social/following", a).json()["users"]
        self.assertEqual([u["username"] for u in users], ["bob"])
        self.assertIn("since", users[0])
        self.assertEqual(get(self.client, f"{API}/social/following", b).json()["users"], [])  # one-way
        self.assertEqual(self.client.delete(f"{API}/social/following/bob", HTTP_AUTHORIZATION=f"Token {a}").status_code, 204)
        self.assertEqual(get(self.client, f"{API}/social/following", a).json()["users"], [])

    def test_follow_errors(self):
        a = self.user("alice")
        get(self.client, f"{API}/library/liked")  # creates the guest user
        r = post(self.client, f"{API}/social/following", {"username": "nobody"}, a)
        self.assertEqual((r.status_code, r.json()["error"]["code"]), (404, "USER_NOT_FOUND"))
        r = post(self.client, f"{API}/social/following", {"username": "guest"}, a)  # nobody can follow the guest
        self.assertEqual((r.status_code, r.json()["error"]["code"]), (404, "USER_NOT_FOUND"))
        r = post(self.client, f"{API}/social/following", {}, a)
        self.assertEqual((r.status_code, r.json()["error"]["code"]), (404, "USER_NOT_FOUND"))
        r = post(self.client, f"{API}/social/following", {"username": "Alice"}, a)
        self.assertEqual((r.status_code, r.json()["error"]["code"]), (400, "BAD_REQUEST"))
        self.assertFalse(Follow.objects.exists())

    def test_guest_cannot_follow(self):
        self.user("bob")
        r = post(self.client, f"{API}/social/following", {"username": "bob"})
        self.assertEqual((r.status_code, r.json()["error"]["code"]), (403, "LOGIN_REQUIRED"))
        r = self.client.delete(f"{API}/social/following/bob")
        self.assertEqual((r.status_code, r.json()["error"]["code"]), (403, "LOGIN_REQUIRED"))
        self.assertEqual(get(self.client, f"{API}/social/following").json()["users"], [])
        self.assertEqual(get(self.client, f"{API}/social/activity").json()["activity"], [])
        self.assertFalse(Follow.objects.exists())

    @override_settings(ALLOW_GUEST=False)
    def test_no_guest_401(self):
        for path in ("social/users?q=a", "social/following", "social/activity", "library/saved"):
            self.assertEqual(get(self.client, f"{API}/{path}").status_code, 401, path)

    def play(self, token, track, ago):
        started = (timezone.now() - ago).isoformat()
        post(self.client, f"{API}/events/playback", {"track": track, "listenedS": 60, "startedAt": started}, token)

    def test_activity(self):
        a, b, c, d = self.user("alice"), self.user("bob"), self.user("carol"), self.user("dave")
        post(self.client, f"{API}/social/following", {"username": "bob"}, a)
        post(self.client, f"{API}/social/following", {"username": "carol"}, a)
        self.play(b, TRACK, timedelta(hours=1))
        self.play(b, TRACK2, timedelta(minutes=5))
        self.play(c, TRACK3, timedelta(days=2))
        self.play(c, TRACK, timedelta(days=9))  # too old
        self.play(d, TRACK, timedelta(minutes=1))  # not followed
        self.play(a, TRACK, timedelta(minutes=1))  # yourself
        post(self.client, f"{API}/library/liked/{TRACK2['videoId']}", {"track": TRACK2}, a)

        act = get(self.client, f"{API}/social/activity", a).json()["activity"]
        self.assertEqual([(x["username"], x["track"]["videoId"]) for x in act],
                         [("bob", TRACK2["videoId"]), ("bob", TRACK["videoId"]), ("carol", TRACK3["videoId"])])
        t = act[0]["track"]
        self.assertEqual(set(t), {"videoId", "title", "artists", "album", "durationS", "thumbnails", "videoType", "isLive", "liked"})
        self.assertTrue(t["liked"])  # liked from alice's point of view
        self.assertFalse(act[1]["track"]["liked"])
        self.assertIn("playedAt", act[0])
        self.assertEqual(get(self.client, f"{API}/social/activity", d).json()["activity"], [])

    def test_activity_keeps_each_friends_latest_play(self):
        a, b, c = self.user("alice"), self.user("bob"), self.user("carol")
        post(self.client, f"{API}/social/following", {"username": "bob"}, a)
        post(self.client, f"{API}/social/following", {"username": "carol"}, a)
        self.play(c, TRACK3, timedelta(days=3))
        for i in range(25):
            self.play(b, {"videoId": f"bobvid{i:05d}", "title": f"B{i}"}, timedelta(minutes=i + 1))
        act = get(self.client, f"{API}/social/activity", a).json()["activity"]
        self.assertEqual(len(act), 21)  # 20 most recent (all bob's) + carol's latest
        self.assertEqual(act[0]["track"]["videoId"], "bobvid00000")
        self.assertEqual((act[-1]["username"], act[-1]["track"]["videoId"]), ("carol", TRACK3["videoId"]))


class PodcastParserTests(SimpleTestCase):
    def test_podcast_search(self):
        res = parsers.parse_search(fixture("search_podcasts"))
        self.assertFalse(res["tracks"])
        self.assertGreaterEqual(len(res["collections"]), 10)
        c = res["collections"][0]
        self.assertEqual((c.kind, c.title), ("playlist", "Huberman Lab"))
        self.assertTrue(c.browse_id.startswith("MPSP"))
        self.assertTrue(c.thumbnails)
        self.assertTrue(res["continuation"])

    def test_episode_search(self):
        res = parsers.parse_search(fixture("search_episodes"))
        self.assertGreaterEqual(len(res["tracks"]), 10)
        for t in res["tracks"]:
            self.assertTrue(t.video_id)
            self.assertEqual(t.video_type, MusicVideoType.PODCAST)
            self.assertFalse(any(parsers.EPISODE_DATE.fullmatch(a.name) for a in t.artists), t.artists)
        t = res["tracks"][0]
        self.assertTrue(t.album.browse_id.startswith("MPSP"))  # the show
        self.assertEqual([a.name for a in t.artists], [t.album.name])

    def test_podcast_show_page(self):
        page = parsers.parse_collection_page(fixture("podcast"))
        self.assertEqual(page["header"]["title"], "Huberman Lab")
        self.assertEqual(len(page["tracks"]), 20)
        t = page["tracks"][0]
        self.assertEqual((t.video_type, t.duration_s), (MusicVideoType.PODCAST, 36 * 60))
        self.assertEqual([a.name for a in t.artists], ["Andrew Huberman"])  # from the header
        self.assertTrue(page["continuation"])
        more = parsers.parse_collection_page(fixture("podcast_cont"))
        self.assertEqual(len(more["tracks"]), 5)
        self.assertTrue(all(x.video_id and x.duration_s for x in more["tracks"]))

    def test_words_duration(self):
        self.assertEqual(parsers.words_duration("36 min"), 2160)
        self.assertEqual(parsers.words_duration(" • 2 hr 6 min"), 7560)
        self.assertEqual(parsers.words_duration("45 sec"), 45)
        self.assertIsNone(parsers.words_duration("Played"))

    def test_existing_fixtures_only_podcast_rows_change(self):
        # songs in the old search fixture keep their artists; episode rows lose the date and name their show
        res = parsers.parse_search(fixture("search"))
        for t in res["tracks"]:
            if t.video_type == MusicVideoType.PODCAST:
                self.assertFalse(any(parsers.EPISODE_DATE.fullmatch(a.name) for a in t.artists))
            else:
                self.assertTrue(t.artists)


@override_settings(YOUTUBE_PIPELINE=True, ALLOW_GUEST=True)
class PodcastFilterTests(TestCase):
    def setUp(self):
        cache.clear()

    def test_filters_and_show_ids(self):
        self.assertIn("podcasts", catalog_service.FILTERS)
        self.assertIn("episodes", catalog_service.FILTERS)
        self.assertNotIn("%", catalog_service.FILTERS["podcasts"] + catalog_service.FILTERS["episodes"])
        client = mock.Mock()
        client.search.return_value = fixture("search_episodes")
        client.browse.return_value = fixture("podcast")
        with mock.patch.object(catalog_service, "innertube", return_value=client):
            r = self.client.get(f"{API}/search?q=huberman&filter=episodes").json()
            self.assertEqual(client.search.call_args[0][1], catalog_service.FILTERS["episodes"])
            self.assertEqual(r["tracks"][0]["videoType"], "MUSIC_VIDEO_TYPE_PODCAST_EPISODE")
            # a show opens through playlists/<MPSP…> (browsed as is, no VL prefix) and albums/<MPSP…>
            r = self.client.get(f"{API}/playlists/MPSPPLPNW_gerXa4Pc8S2qoUQc5e8Ir97RLuVW").json()
            self.assertEqual(client.browse.call_args[0][0], "MPSPPLPNW_gerXa4Pc8S2qoUQc5e8Ir97RLuVW")
            self.assertEqual(len(r["tracks"]), 20)
            self.assertEqual(self.client.get(f"{API}/albums/MPSPPLPNW_gerXa4Pc8S2qoUQc5e8Ir97RLuVW").status_code, 200)


@override_settings(ALLOW_GUEST=True)
class ResumePreferenceTests(TestCase):
    """The last song + position ("resume") is a preference, so a refresh / another device continues there."""

    def test_resume_key_round_trip(self):
        body = {"resume": {"id": "yt:abcdefghijk", "time": 83.5, "at": 1, "song": {"name": "X"}}}
        r = self.client.patch(f"{API}/me/preferences", json.dumps(body), content_type="application/json")
        self.assertEqual(r.status_code, 200)
        self.assertEqual(self.client.get(f"{API}/me/preferences").json()["preferences"]["resume"]["time"], 83.5)


@override_settings(ALLOW_GUEST=True)
class RemovedPreferenceKeyTests(TestCase):
    """Bone Beats was removed (2026-12-02): its "boneBeats" key is ignored when sent (older apps still
    send it: their save must not fail) and dropped from stored rows."""

    def test_bone_beats_key_ignored(self):
        body = {"boneBeats": {"yt:abcdefghijk": {"best": 41200, "acc": 93.4, "at": 1}}, "whatsNewSeenAt": 7}
        r = self.client.patch(f"{API}/me/preferences", json.dumps(body), content_type="application/json")
        self.assertEqual(r.status_code, 200)
        prefs = self.client.get(f"{API}/me/preferences").json()["preferences"]
        self.assertNotIn("boneBeats", prefs)
        self.assertEqual(prefs["whatsNewSeenAt"], 7)

    def test_old_stored_key_is_dropped(self):
        from services import auth_service

        guest = auth_service.guest_user()
        UserPreferences.objects.update_or_create(user=guest, defaults={"data": {"boneBeats": {"x": 1}, "home": {"a": 1}}})
        prefs = self.client.get(f"{API}/me/preferences").json()["preferences"]
        self.assertNotIn("boneBeats", prefs)
        self.assertEqual(prefs["home"], {"a": 1})
        self.client.patch(f"{API}/me/preferences", json.dumps({"whatsNewSeenAt": 5}), content_type="application/json")
        self.assertEqual(UserPreferences.objects.get(user=guest).data, {"home": {"a": 1}, "whatsNewSeenAt": 5})


class SpotifyLinkTests(TestCase):
    """Spotify links (public playlist / album / track) read from the embed page; no network in tests."""

    def setUp(self):
        from pathlib import Path
        self.html = (Path(__file__).parent / "fixtures" / "spotify_embed_playlist.html").read_text()

    def test_parse_link_forms(self):
        from providers import spotify_embed as se
        sid = "37i9dQZF1DXcBWIGoYBM5M"
        for url in (f"https://open.spotify.com/playlist/{sid}?si=abc", f"https://open.spotify.com/intl-de/playlist/{sid}",
                    f"spotify:playlist:{sid}", f"https://open.spotify.com/embed/playlist/{sid}"):
            self.assertEqual(se.parse_link(url), ("playlist", sid), url)
        self.assertEqual(se.parse_link(f"https://open.spotify.com/album/{sid}")[0], "album")
        with self.assertRaises(se.LinkError):
            se.parse_link("https://music.youtube.com/playlist?list=PL123")

    def test_parse_embed(self):
        from providers import spotify_embed as se
        out = se.parse_embed(self.html)
        self.assertEqual(out["title"], "Today’s Top Hits")
        self.assertEqual(len(out["items"]), 4)
        first = out["items"][0]
        self.assertTrue(first["title"] and first["artist"] and first["durationS"] > 60)
        self.assertNotIn("\xa0", "".join(i["artist"] for i in out["items"]))
        with self.assertRaises(se.LinkError) as cm:
            se.parse_embed('<script id="__NEXT_DATA__" type="application/json">{"props":{"pageProps":{"status":404}}}</script>')
        self.assertEqual(cm.exception.code, "NOT_FOUND")

    @override_settings(ALLOW_GUEST=True)
    def test_endpoint(self):
        from unittest import mock as m
        resp = m.Mock(status_code=200, text=self.html)
        with m.patch("providers.spotify_embed.httpx.get", return_value=resp) as get_:
            r = self.client.post(f"{API}/import/spotify/link", json.dumps({"url": "https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M"}), content_type="application/json")
        self.assertEqual(r.status_code, 200)
        self.assertIn("/embed/playlist/37i9dQZF1DXcBWIGoYBM5M", get_.call_args[0][0])
        self.assertEqual(len(r.json()["playlists"][0]["items"]), 4)
        r = self.client.post(f"{API}/import/spotify/link", json.dumps({"url": "https://example.com/x"}), content_type="application/json")
        self.assertEqual((r.status_code, r.json()["error"]["code"]), (400, "BAD_LINK"))
        with m.patch("providers.spotify_embed.httpx.get", return_value=m.Mock(status_code=404, text="")):
            r = self.client.post(f"{API}/import/spotify/link", json.dumps({"url": "spotify:playlist:0ocfffEa3k0vFjNGLwbkWI"}), content_type="application/json")
        self.assertEqual((r.status_code, r.json()["error"]["code"]), (404, "NOT_FOUND"))


class PlaylistImageTests(Base):
    """Playlist covers: random skull by default, allowed skull paths, uploaded data URLs (<= 400 KB)."""

    PNG = "data:image/png;base64," + __import__("base64").b64encode(b"\x89PNG\r\n\x1a\n" + b"\0" * 64).decode()

    def create(self, token, **body):
        return send(self.client, "POST", f"{API}/library/playlists", {"title": "Bones", **body}, token)

    def test_random_default(self):
        from common.skulls import SKULL_SET
        a = self.user("alice")
        r = self.create(a)
        self.assertEqual(r.status_code, 201)
        self.assertIn(r.json()["image"], SKULL_SET)
        listed = get(self.client, f"{API}/library/playlists", a).json()["playlists"][0]
        self.assertEqual(listed["image"], r.json()["image"])  # stable, same in list + detail
        detail = get(self.client, f"{API}/library/playlists/{r.json()['id']}", a).json()
        self.assertEqual(detail["image"], r.json()["image"])

    def test_allowed_path_and_unknown_path(self):
        a = self.user("alice")
        r = self.create(a, image="/theme/pins/vinyl-skull.webp")
        self.assertEqual((r.status_code, r.json()["image"]), (201, "/theme/pins/vinyl-skull.webp"))
        for bad in ("/theme/../secret.png", "/theme/pins/nope.webp", "https://evil.example/x.png", 5):
            r = self.create(a, image=bad)
            self.assertEqual((r.status_code, r.json()["error"]["code"]), (400, "BAD_REQUEST"), bad)

    def test_data_url(self):
        a = self.user("alice")
        r = self.create(a, image=self.PNG)
        self.assertEqual((r.status_code, r.json()["image"]), (201, self.PNG))
        r = self.create(a, image="data:image/jpeg;base64,!!!notbase64")
        self.assertEqual(r.status_code, 400)
        r = self.create(a, image="data:image/jpeg;base64," + __import__("base64").b64encode(b"not a jpeg").decode())
        self.assertEqual(r.status_code, 400)
        r = self.create(a, image="data:image/svg+xml;base64,PHN2Zz4=")
        self.assertEqual(r.status_code, 400)

    def test_too_big(self):
        import base64
        a = self.user("alice")
        big = "data:image/jpeg;base64," + base64.b64encode(b"\xff\xd8\xff" + b"\0" * (400 * 1024)).decode()
        r = self.create(a, image=big)
        self.assertEqual((r.status_code, r.json()["error"]["code"]), (413, "PAYLOAD_TOO_LARGE"))
        ok = "data:image/jpeg;base64," + base64.b64encode(b"\xff\xd8\xff" + b"\0" * (400 * 1024 - 3)).decode()
        self.assertEqual(self.create(a, image=ok).status_code, 201)

    def test_patch(self):
        from common.skulls import SKULL_SET
        a = self.user("alice")
        pid = self.create(a, image="/theme/boombox.png").json()["id"]
        url = f"{API}/library/playlists/{pid}"
        r = send(self.client, "PATCH", url, {"image": self.PNG}, a)
        self.assertEqual((r.status_code, r.json()["image"], r.json()["title"]), (200, self.PNG, "Bones"))
        r = send(self.client, "PATCH", url, {"image": None}, a)
        self.assertIn(r.json()["image"], SKULL_SET)
        r = send(self.client, "PATCH", url, {"title": "Ribs", "image": "/theme/walkman.png"}, a)
        self.assertEqual((r.json()["title"], r.json()["image"]), ("Ribs", "/theme/walkman.png"))
        r = send(self.client, "PATCH", url, {"title": "Spine"}, a)  # title only keeps the cover
        self.assertEqual((r.json()["title"], r.json()["image"]), ("Spine", "/theme/walkman.png"))
        self.assertEqual(send(self.client, "PATCH", url, {"image": "/theme/nope.png"}, a).status_code, 400)
        self.assertEqual(send(self.client, "PATCH", url, {}, a).status_code, 400)
        self.assertEqual(get(self.client, url, a).json()["image"], "/theme/walkman.png")

    def test_import_gets_covers(self):
        from common.skulls import SKULL_SET
        a = self.user("alice")
        r = send(self.client, "POST", f"{API}/library/import", {"playlists": [
            {"title": "One", "tracks": [TRACK]}, {"title": "Two", "tracks": [], "image": "/theme/skeleton.png"}]}, a)
        self.assertEqual(r.status_code, 201)
        images = {p["title"]: p["image"] for p in get(self.client, f"{API}/library/playlists", a).json()["playlists"]}
        self.assertIn(images["One"], SKULL_SET)
        self.assertEqual(images["Two"], "/theme/skeleton.png")

    def test_other_user_404(self):
        a, b = self.user("alice"), self.user("bob")
        pid = self.create(a, image="/theme/boombox.png").json()["id"]
        r = send(self.client, "PATCH", f"{API}/library/playlists/{pid}", {"image": "/theme/walkman.png"}, b)
        self.assertEqual(r.status_code, 404)
        self.assertEqual(get(self.client, f"{API}/library/playlists/{pid}", a).json()["image"], "/theme/boombox.png")
