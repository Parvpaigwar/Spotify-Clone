"""Marrow logins, guest mode, per-user isolation, YOUTUBE_PIPELINE switch, Spotify import, lyrics youtube=0."""

import json
from unittest import mock

from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase, override_settings

from common.redact import redact
from services import lyrics_service
from services.auth_service import hash_token
from ytmusic.models import AuthToken, LikedSong, LocalPlaylist, PlaybackEvent, SearchHistory

from .test_pipeline import FakeProvider

PASSWORD = "bones-and-vinyl-42"
TRACK = {"videoId": "Kf5pXDhx5Vc", "title": "End of Beginning", "artists": [{"name": "Djo", "browseId": None}], "durationS": 160}
TRACK2 = {"videoId": "abcdefghijk", "title": "Other", "artists": [{"name": "X"}], "durationS": 100}

PLAYLIST1 = {
    "playlists": [
        {
            "name": "Night Drive",
            "lastModifiedDate": "2024-01-02",
            "collaborators": [],
            "items": [
                {"track": {"trackName": "Blinding Lights", "artistName": "The Weeknd", "albumName": "After Hours",
                           "trackUri": "spotify:track:0VjIjW4GlUZAMYd2vXMi3b"}, "episode": None, "localTrack": None,
                 "addedDate": "2024-01-01"},
                {"track": None, "episode": {"episodeName": "Some podcast", "showName": "Show"}, "localTrack": None},
                {"track": None, "episode": None, "localTrack": {"uri": "spotify:local:Djo:Decide:End+of+Beginning:160"}},
                {"track": None, "episode": None, "localTrack": {"uri": ""}},
            ],
            "numberOfFollowers": 0,
        },
        {"name": "Empty", "items": []},
    ]
}
YOUR_LIBRARY = {
    "tracks": [{"artist": "Djo", "album": "Decide", "track": "End of Beginning", "uri": "spotify:track:abc"},
               {"artist": "Nobody", "album": "", "track": "", "uri": "spotify:track:empty"}],
    "albums": [{"artist": "Djo", "album": "Decide", "uri": "spotify:album:x"}],
    "shows": [], "episodes": [], "bannedTracks": [],
}


def post(client, path, data=None, token=None, **extra):
    if token:
        extra["HTTP_AUTHORIZATION"] = f"Token {token}"
    return client.post(path, json.dumps(data or {}), content_type="application/json", **extra)


def get(client, path, token=None):
    return client.get(path, **({"HTTP_AUTHORIZATION": f"Token {token}"} if token else {}))


@override_settings(ALLOW_GUEST=False, YOUTUBE_PIPELINE=True)
class AuthTests(TestCase):
    def signup(self, username="parv", **kw):
        return post(self.client, "/api/v1/auth/signup", {"username": username, "password": PASSWORD, **kw})

    def test_signup_login_me_logout(self):
        r = self.signup(email="Parv@Example.com")
        self.assertEqual(r.status_code, 201)
        body = r.json()
        self.assertEqual(body["user"]["username"], "parv")
        self.assertEqual(body["user"]["email"], "parv@example.com")
        token = body["token"]
        # only the hash is stored
        self.assertTrue(AuthToken.objects.filter(key_hash=hash_token(token)).exists())
        self.assertFalse(AuthToken.objects.filter(key_hash=token).exists())

        self.assertEqual(get(self.client, "/api/v1/auth/me", token).json()["user"]["username"], "parv")
        r = post(self.client, "/api/v1/auth/login", {"username": "PARV", "password": PASSWORD})
        self.assertEqual(r.status_code, 200)
        token2 = r.json()["token"]
        self.assertNotEqual(token, token2)

        self.assertEqual(post(self.client, "/api/v1/auth/logout", token=token).status_code, 204)
        r = get(self.client, "/api/v1/auth/me", token)
        self.assertEqual((r.status_code, r.json()["error"]["code"]), (401, "INVALID_TOKEN"))
        self.assertEqual(get(self.client, "/api/v1/auth/me", token2).status_code, 200)  # other session still valid

    def test_email_is_optional_and_hidden(self):
        r = self.signup("noemail")
        self.assertEqual((r.status_code, r.json()["user"]["email"]), (201, ""))

    def test_signup_validation(self):
        self.assertEqual(self.signup("Parv").status_code, 201)
        r = self.signup("parv")
        self.assertEqual((r.status_code, r.json()["error"]["code"]), (409, "USERNAME_TAKEN"))
        r = self.signup("guest")
        self.assertEqual(r.status_code, 409)
        r = post(self.client, "/api/v1/auth/signup", {"username": "weak", "password": "123"})
        self.assertEqual((r.status_code, r.json()["error"]["code"]), (400, "WEAK_PASSWORD"))
        self.assertEqual(r.json()["error"]["message"], "Password must be at least 6 characters")
        r = post(self.client, "/api/v1/auth/signup", {"username": "bad name!", "password": PASSWORD})
        self.assertEqual(r.json()["error"]["code"], "INVALID_USERNAME")
        r = self.signup("other", email="parv@example.com")
        self.assertEqual(r.status_code, 201)
        r = self.signup("other2", email="PARV@example.com")
        self.assertEqual(r.json()["error"]["code"], "EMAIL_TAKEN")

    def test_password_rule_is_only_six_characters(self):
        # Anything with at least 6 characters is fine: digits only, letters only, the username itself, common words.
        for i, pw in enumerate(["123456", "abcdef", "parv12", "password", "      ", "skull!"]):
            name = "parv12" if pw == "parv12" else f"pw{i}"
            r = post(self.client, "/api/v1/auth/signup", {"username": name, "password": pw})
            self.assertEqual(r.status_code, 201, (pw, r.content))
            r = post(self.client, "/api/v1/auth/login", {"username": name, "password": pw})
            self.assertEqual(r.status_code, 200, pw)
        for pw in ["1", "abcde", "12345"]:
            r = post(self.client, "/api/v1/auth/signup", {"username": "short", "password": pw})
            self.assertEqual((r.status_code, r.json()["error"]["code"]), (400, "WEAK_PASSWORD"), pw)
            self.assertEqual(r.json()["error"]["message"], "Password must be at least 6 characters")

    def test_wrong_password(self):
        self.signup()
        r = post(self.client, "/api/v1/auth/login", {"username": "parv", "password": "nope"})
        self.assertEqual((r.status_code, r.json()["error"]["code"]), (401, "INVALID_CREDENTIALS"))
        r = post(self.client, "/api/v1/auth/login", {"username": "ghost", "password": PASSWORD})
        self.assertEqual(r.json()["error"]["code"], "INVALID_CREDENTIALS")

    def test_no_guest_means_401(self):
        r = self.client.get("/api/v1/library/playlists")
        self.assertEqual((r.status_code, r.json()["error"]["code"]), (401, "AUTH_REQUIRED"))
        self.assertEqual(self.client.get("/api/v1/auth/me").status_code, 401)
        r = get(self.client, "/api/v1/library/liked", "not-a-token")
        self.assertEqual(r.json()["error"]["code"], "INVALID_TOKEN")
        cfg = self.client.get("/api/v1/config").json()
        self.assertEqual((cfg["allowGuest"], cfg["youtubePipeline"]), (False, True))

    def test_token_is_redacted_in_logs(self):
        self.assertNotIn("secret123", redact("Authorization: Token secret123"))
        self.assertNotIn("hunter2", redact('{"username": "a", "password": "hunter2"}'))


@override_settings(ALLOW_GUEST=True, YOUTUBE_PIPELINE=True)
class GuestAndIsolationTests(TestCase):
    def user(self, name):
        return post(self.client, "/api/v1/auth/signup", {"username": name, "password": PASSWORD}).json()["token"]

    def test_guest_mode(self):
        r = post(self.client, "/api/v1/library/playlists", {"title": "Guest list"})
        self.assertEqual(r.status_code, 201)
        self.assertEqual(LocalPlaylist.objects.get().user.username, "guest")
        self.assertEqual(self.client.get("/api/v1/auth/me").status_code, 401)  # guest is not "logged in"
        r = post(self.client, "/api/v1/auth/login", {"username": "guest", "password": ""})
        self.assertEqual(r.status_code, 401)
        # a logged-in user does not see the guest's playlists
        a = self.user("alice")
        self.assertEqual(get(self.client, "/api/v1/library/playlists", a).json()["playlists"], [])

    def test_users_only_see_their_own_rows(self):
        a, b = self.user("alice"), self.user("bob")
        pa = post(self.client, "/api/v1/library/playlists", {"title": "Alice's"}, a).json()
        post(self.client, f"/api/v1/library/playlists/{pa['id']}/items", {"tracks": [TRACK]}, a)
        self.assertEqual(post(self.client, "/api/v1/library/liked/Kf5pXDhx5Vc", {"track": TRACK}, a).status_code, 204)
        post(self.client, "/api/v1/events/playback", {"track": TRACK, "listenedS": 120}, a)
        post(self.client, "/api/v1/search/history", {"query": "djo"}, a)

        self.assertEqual(get(self.client, "/api/v1/library/playlists", b).json()["playlists"], [])
        self.assertEqual(get(self.client, "/api/v1/library/liked", b).json()["tracks"], [])
        self.assertEqual(get(self.client, f"/api/v1/library/playlists/{pa['id']}", b).status_code, 404)
        self.assertEqual(post(self.client, f"/api/v1/library/playlists/{pa['id']}/items", {"tracks": [TRACK2]}, b).status_code, 404)
        self.assertEqual(self.client.delete(f"/api/v1/library/playlists/{pa['id']}", HTTP_AUTHORIZATION=f"Token {b}").status_code, 404)
        self.assertEqual(get(self.client, "/api/v1/analytics/summary", b).json()["plays"], 0)
        self.assertEqual(get(self.client, "/api/v1/search/history", b).json()["history"], [])

        self.assertEqual(len(get(self.client, "/api/v1/library/playlists", a).json()["playlists"]), 1)
        liked = get(self.client, "/api/v1/library/liked", a).json()["tracks"]
        self.assertEqual((len(liked), liked[0]["liked"]), (1, True))
        detail = get(self.client, f"/api/v1/library/playlists/{pa['id']}", a).json()
        self.assertTrue(detail["tracks"][0]["liked"])
        self.assertEqual(get(self.client, "/api/v1/analytics/summary", a).json()["plays"], 1)
        self.assertEqual(get(self.client, "/api/v1/search/history", a).json()["history"], ["djo"])

        # both like the same song: two rows, unliking is per user
        post(self.client, "/api/v1/library/liked/Kf5pXDhx5Vc", {"track": TRACK}, b)
        self.client.delete("/api/v1/library/liked/Kf5pXDhx5Vc", HTTP_AUTHORIZATION=f"Token {b}")
        self.assertEqual(LikedSong.objects.count(), 1)
        self.assertEqual(PlaybackEvent.objects.get().user.username, "alice")
        self.assertEqual(SearchHistory.objects.get().user.username, "alice")


@override_settings(ALLOW_GUEST=True, YOUTUBE_PIPELINE=False)
class PipelineDisabledTests(TestCase):
    def test_youtube_endpoints_answer_503(self):
        for path in ("/api/v1/search?q=djo", "/api/v1/search/suggestions?q=dj", "/api/v1/home",
                     "/api/v1/browse/FEmusic_charts", "/api/v1/albums/MPREb_x", "/api/v1/artists/UCx",
                     "/api/v1/playlists/PLx", "/api/v1/songs/Kf5pXDhx5Vc", "/api/v1/queue/Kf5pXDhx5Vc",
                     "/api/v1/match?title=x", "/api/v1/stream/Kf5pXDhx5Vc", "/api/v1/stream/Kf5pXDhx5Vc/info",
                     "/api/v1/accounts/youtube"):
            r = self.client.get(path)
            self.assertEqual(r.status_code, 503, path)
            self.assertEqual(r.json()["error"], {"code": "PIPELINE_DISABLED", "message": r.json()["error"]["message"], "source": "server"})

    def test_non_youtube_endpoints_still_work(self):
        cfg = self.client.get("/api/v1/config").json()
        self.assertEqual((cfg["youtubePipeline"], cfg["features"]["YOUTUBE"]), (False, False))
        self.assertEqual(self.client.get("/api/v1/library/playlists").status_code, 200)
        self.assertEqual(post(self.client, "/api/v1/search/history", {"query": "x"}).status_code, 201)

    def test_lyrics_chain_skips_youtube(self):
        fakes = {n: FakeProvider(n, o) for n, o in (("YOUTUBE", "hit"), ("SIMPMUSIC", "miss"), ("LRCLIB", "hit"))}
        with mock.patch.dict(lyrics_service.PROVIDERS, fakes, clear=True):
            r = self.client.get("/api/v1/lyrics/Kf5pXDhx5Vc?provider=YOUTUBE&title=Song&artist=A&duration=100")
        trace = r.json()["trace"]
        self.assertEqual(trace[0], {"provider": "YOUTUBE", "result": "skipped"})
        self.assertEqual(r.json()["lyrics"]["provider"], "LRCLIB")
        self.assertEqual(fakes["YOUTUBE"].calls, 0)


@override_settings(ALLOW_GUEST=True, YOUTUBE_PIPELINE=True)
class LyricsYoutubeParamTests(TestCase):
    def test_youtube_0_skips_youtube_provider(self):
        fakes = {n: FakeProvider(n, o) for n, o in (("YOUTUBE", "hit"), ("SIMPMUSIC", "miss"), ("LRCLIB", "hit"))}
        with mock.patch.dict(lyrics_service.PROVIDERS, fakes, clear=True):
            r = self.client.get("/api/v1/lyrics/Kf5pXDhx5Vc?provider=YOUTUBE&youtube=0&title=Song&artist=A")
            self.assertEqual(r.json()["trace"][0]["result"], "skipped")
            self.assertEqual(fakes["YOUTUBE"].calls, 0)
            r = self.client.get("/api/v1/lyrics/abcdefghijk?provider=YOUTUBE&title=Song&artist=A")
            self.assertEqual(r.json()["trace"][0], {**r.json()["trace"][0], "provider": "YOUTUBE", "result": "hit"})
            self.assertEqual(fakes["YOUTUBE"].calls, 1)


@override_settings(ALLOW_GUEST=False, YOUTUBE_PIPELINE=False)
class ImportTests(TestCase):
    def setUp(self):
        self.token = post(self.client, "/api/v1/auth/signup", {"username": "parv", "password": PASSWORD}).json()["token"]
        self.auth = {"HTTP_AUTHORIZATION": f"Token {self.token}"}

    def test_parse_multipart_both_shapes(self):
        files = [SimpleUploadedFile("Playlist1.json", json.dumps(PLAYLIST1).encode(), "application/json"),
                 SimpleUploadedFile("YourLibrary.json", json.dumps(YOUR_LIBRARY).encode(), "application/json")]
        r = self.client.post("/api/v1/import/spotify/parse", {"files": files}, **self.auth)
        self.assertEqual(r.status_code, 200, r.content)
        pls = r.json()["playlists"]
        self.assertEqual([p["title"] for p in pls], ["Night Drive", "Empty", "Liked on Spotify"])
        night = pls[0]["items"]
        self.assertEqual(night[0], {"title": "Blinding Lights", "artist": "The Weeknd", "album": "After Hours",
                                    "spotifyUri": "spotify:track:0VjIjW4GlUZAMYd2vXMi3b"})
        self.assertEqual(len(night), 2)  # episode and unnamed local track skipped
        self.assertEqual((night[1]["title"], night[1]["artist"]), ("End of Beginning", "Djo"))
        self.assertEqual(pls[2]["items"], [{"title": "End of Beginning", "artist": "Djo", "album": "Decide", "spotifyUri": "spotify:track:abc"}])
        self.assertEqual(r.json()["skipped"], 3)

    def test_parse_json_body_and_errors(self):
        r = post(self.client, "/api/v1/import/spotify/parse", {"files": [{"name": "YourLibrary.json", "text": json.dumps(YOUR_LIBRARY)}]}, self.token)
        self.assertEqual(r.json()["playlists"][0]["title"], "Liked on Spotify")
        r = post(self.client, "/api/v1/import/spotify/parse", PLAYLIST1, self.token)  # the export JSON itself
        self.assertEqual(len(r.json()["playlists"]), 2)
        r = post(self.client, "/api/v1/import/spotify/parse", {"files": [{"name": "x.json", "text": "{nope"}]}, self.token)
        self.assertEqual(r.status_code, 400)
        r = post(self.client, "/api/v1/import/spotify/parse", {"files": [{"name": "x.json", "text": "{\"foo\": 1}"}]}, self.token)
        self.assertEqual((r.status_code, r.json()["error"]["code"]), (422, "NOT_SPOTIFY_EXPORT"))
        self.assertEqual(post(self.client, "/api/v1/import/spotify/parse", PLAYLIST1).status_code, 401)
        with mock.patch("api.views.imports.MAX_UPLOAD", 100):
            r = post(self.client, "/api/v1/import/spotify/parse", PLAYLIST1, self.token)
        self.assertEqual((r.status_code, r.json()["error"]["code"]), (413, "PAYLOAD_TOO_LARGE"))

    def test_caps(self):
        from services import spotify_import

        doc = {"playlists": [{"name": f"P{i}", "items": [{"track": {"trackName": "t", "artistName": "a"}}] * 30} for i in range(600)]}
        res = spotify_import.parse_files([("Playlist1.json", json.dumps(doc))])
        self.assertEqual(len(res["playlists"]), 334)  # 10,000 items / 30 -> the 334th is cut short, 500 never reached
        self.assertEqual(sum(len(p["items"]) for p in res["playlists"]), 10_000)
        self.assertTrue(res["truncated"])

    def test_library_import(self):
        body = {"playlists": [
            {"title": "Night Drive", "tracks": [TRACK, TRACK2, TRACK, {"title": "no id"}]},
            {"title": "", "tracks": []},
        ]}
        r = post(self.client, "/api/v1/library/import", body, self.token)
        self.assertEqual(r.status_code, 201, r.content)
        created = r.json()["created"]
        self.assertEqual([(c["title"], c["count"]) for c in created], [("Night Drive", 2), ("Imported playlist", 0)])
        self.assertEqual(r.json()["skipped"], 2)  # duplicate + track without videoId
        self.assertEqual(LocalPlaylist.objects.filter(user__username="parv").count(), 2)
        detail = get(self.client, f"/api/v1/library/playlists/{created[0]['id']}", self.token).json()
        self.assertEqual([t["videoId"] for t in detail["tracks"]], ["Kf5pXDhx5Vc", "abcdefghijk"])
        self.assertEqual(post(self.client, "/api/v1/library/import", {"playlists": []}, self.token).status_code, 400)


@override_settings(ALLOW_GUEST=False, YOUTUBE_PIPELINE=False)
class PublicReadsTests(TestCase):
    """Hosted server (no guests): website visitors without a login still get lyrics / SponsorBlock / dislikes."""

    def test_lyrics_get_without_login(self):
        with mock.patch.object(lyrics_service, "get_lyrics", return_value=(None, [])):
            r = self.client.get("/api/v1/lyrics/abcdefghijk?title=X&artist=Y")
        self.assertEqual(r.status_code, 200)

    def test_lyrics_delete_needs_login(self):
        self.assertEqual(self.client.delete("/api/v1/lyrics/abcdefghijk").status_code, 401)

    def test_bad_token_still_rejected(self):
        r = self.client.get("/api/v1/lyrics/abcdefghijk", HTTP_AUTHORIZATION="Token nope")
        self.assertEqual(r.status_code, 401)

    def test_private_data_still_needs_login(self):
        self.assertEqual(self.client.get("/api/v1/library/liked").status_code, 401)


@override_settings(ALLOW_GUEST=False)
class AdminFlagTests(TestCase):
    """user JSON says isAdmin for staff users only (the frontend shows the Web | App switch to admins)."""

    def test_is_admin_flag(self):
        from accounts.models import User
        from services.auth_service import user_json
        u = User.objects.create_user(username="adm1", email="adm1@example.com", password="x-long-pass-123")
        self.assertFalse(user_json(u)["isAdmin"])
        u.is_staff = True
        u.save()
        self.assertTrue(user_json(u)["isAdmin"])


@override_settings(ALLOW_GUEST=True)
class AvatarTests(TestCase):
    """Profile pictures (POST auth/avatar): validated exactly like playlist covers (skull path or data URL <= 400 KB)."""

    PNG = "data:image/png;base64," + __import__("base64").b64encode(b"\x89PNG\r\n\x1a\n" + b"\0" * 64).decode()
    SKULL = "/theme/pins/vinyl-skull.webp"

    def signup(self, username):
        r = post(self.client, "/api/v1/auth/signup", {"username": username, "password": PASSWORD})
        self.assertEqual(r.status_code, 201)
        self.assertIsNone(r.json()["user"]["avatar"])
        return r.json()["token"]

    def set(self, value, token=None):
        return post(self.client, "/api/v1/auth/avatar", {"avatar": value}, token)

    def test_skull_data_url_and_clear(self):
        t = self.signup("bones")
        r = self.set(self.SKULL, t)
        self.assertEqual((r.status_code, r.json()["user"]["avatar"]), (200, self.SKULL))
        self.assertEqual(get(self.client, "/api/v1/auth/me", t).json()["user"]["avatar"], self.SKULL)
        r = self.set(self.PNG, t)
        self.assertEqual((r.status_code, r.json()["user"]["avatar"]), (200, self.PNG))
        login = post(self.client, "/api/v1/auth/login", {"username": "bones", "password": PASSWORD}).json()
        self.assertEqual(login["user"]["avatar"], self.PNG)
        r = self.set(None, t)
        self.assertEqual((r.status_code, r.json()["user"]["avatar"]), (200, None))
        self.assertIsNone(get(self.client, "/api/v1/auth/me", t).json()["user"]["avatar"])

    def test_invalid_values(self):
        import base64

        t = self.signup("bones")
        self.set(self.SKULL, t)
        for bad in ["/theme/pins/nope.webp", "/etc/passwd", "https://example.com/a.png",
                    "data:image/svg+xml;base64,PHN2Zz4=", "data:image/jpeg;base64,!!!notbase64",
                    "data:image/jpeg;base64," + base64.b64encode(b"not a jpeg").decode(), 42]:
            r = self.set(bad, t)
            self.assertEqual((r.status_code, r.json()["error"]["code"]), (400, "BAD_REQUEST"), bad)
        big = "data:image/jpeg;base64," + base64.b64encode(b"\xff\xd8\xff" + b"\0" * (400 * 1024)).decode()
        r = self.set(big, t)
        self.assertEqual((r.status_code, r.json()["error"]["code"]), (413, "PAYLOAD_TOO_LARGE"))
        r = post(self.client, "/api/v1/auth/avatar", {}, t)
        self.assertEqual(r.status_code, 400)
        # nothing invalid was stored
        self.assertEqual(get(self.client, "/api/v1/auth/me", t).json()["user"]["avatar"], self.SKULL)

    def test_guest_cannot_and_users_are_isolated(self):
        r = self.set(self.SKULL)  # no token = the shared guest user
        self.assertEqual((r.status_code, r.json()["error"]["code"]), (403, "LOGIN_REQUIRED"))
        a, b = self.signup("alpha"), self.signup("beta")
        self.set(self.SKULL, a)
        self.assertIsNone(get(self.client, "/api/v1/auth/me", b).json()["user"]["avatar"])
        self.set(self.PNG, b)
        self.assertEqual(get(self.client, "/api/v1/auth/me", a).json()["user"]["avatar"], self.SKULL)
        r = self.set(self.SKULL, "not-a-token")
        self.assertEqual(r.status_code, 401)

    @override_settings(ALLOW_GUEST=False)
    def test_no_login_without_guest_mode(self):
        self.assertEqual(self.set(self.SKULL).status_code, 401)
