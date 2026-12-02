"""The listener's own app icon picture (POST me/app-icon, preferences_service.set_custom_icon): validation, upload to
Cloudinary as marrow/app-icons/<user id> (HTTP mocked with FakeCloudinary), delete on remove, the data-URL fallback
without Cloudinary keys, the server-only preferences key, and guest -> 403."""

import base64
from unittest import mock

from django.test import TestCase, override_settings

from services import auth_service

from .test_media_store import CLOUD, JPEG, PASSWORD, PNG, SKULL, FakeCloudinary, post, url_for


def get(client, path, token):
    return client.get(path, HTTP_AUTHORIZATION=f"Token {token}")


@override_settings(ALLOW_GUEST=False, YOUTUBE_PIPELINE=True)
class AppIconTests(TestCase):
    def signup(self, username="iconbones"):
        r = post(self.client, "/api/v1/auth/signup", {"username": username, "password": PASSWORD})
        return r.json()["token"], r.json()["user"]["id"]

    def set(self, value, token):
        with self.captureOnCommitCallbacks(execute=True):
            return post(self.client, "/api/v1/me/app-icon", {"image": value}, token)

    @CLOUD
    def test_upload_replace_remove_on_cloudinary(self):
        t, uid = self.signup()
        fake = FakeCloudinary()
        with mock.patch("common.media_store.httpx.post", fake):
            r = self.set(PNG, t)
            self.assertEqual(r.status_code, 200, r.content)
            self.assertEqual(r.json()["appIconCustom"], url_for(f"marrow/app-icons/{uid}", 1001))
            up = fake.calls[0][1]
            self.assertEqual((up["public_id"], up["overwrite"]), (f"marrow/app-icons/{uid}", "true"))
            self.assertTrue(up["file"].startswith("data:image/png;base64,"))
            # the listener picks it on the website, then a new picture overwrites the same public id
            post(self.client, "/api/v1/me/preferences", {"appIcon": "custom"}, t, method="patch")
            r = self.set(JPEG, t)
            self.assertEqual(r.json()["appIconCustom"], url_for(f"marrow/app-icons/{uid}", 1002))
            self.assertEqual((fake.kinds(), fake.destroyed()), (["upload", "upload"], []))
            prefs = get(self.client, "/api/v1/me/preferences", t).json()["preferences"]
            self.assertEqual((prefs["appIcon"], prefs["appIconCustom"]), ("custom", url_for(f"marrow/app-icons/{uid}", 1002)))
            # remove -> deleted on Cloudinary, the key is gone and the chosen icon falls back to the default
            r = self.set(None, t)
            self.assertEqual(r.status_code, 200)
            self.assertIsNone(r.json()["appIconCustom"])
            self.assertEqual(r.json()["preferences"]["appIcon"], "default")
            self.assertEqual(fake.destroyed(), [f"marrow/app-icons/{uid}"])
            self.assertNotIn("appIconCustom", get(self.client, "/api/v1/me/preferences", t).json()["preferences"])

    @CLOUD
    def test_remove_keeps_a_built_in_choice_and_upload_failure_is_502(self):
        t, _ = self.signup()
        with mock.patch("common.media_store.httpx.post", FakeCloudinary()):
            self.set(PNG, t)
            post(self.client, "/api/v1/me/preferences", {"appIcon": "pink"}, t, method="patch")
            r = self.set(None, t)
            self.assertEqual(r.json()["preferences"]["appIcon"], "pink")
        with mock.patch("common.media_store.httpx.post", FakeCloudinary("error")):
            r = self.set(PNG, t)
            self.assertEqual((r.status_code, r.json()["error"]["code"]), (502, "IMAGE_STORE_FAILED"))
            self.assertNotIn("appIconCustom", get(self.client, "/api/v1/me/preferences", t).json()["preferences"])

    def test_without_cloudinary_keeps_the_data_url_and_other_saves_still_fit(self):
        t, _ = self.signup()
        with mock.patch("common.media_store.httpx.post") as p:
            # a big (but allowed) picture: more than the 64 KB preferences limit
            big = "data:image/jpeg;base64," + base64.b64encode(b"\xff\xd8\xff" + b"\2" * 200_000).decode()
            r = self.set(big, t)
            self.assertEqual((r.status_code, r.json()["appIconCustom"]), (200, big))
            p.assert_not_called()
        # the server-only key doesn't count towards the limit, so ordinary saves keep working
        r = post(self.client, "/api/v1/me/preferences", {"appIcon": "custom"}, t, method="patch")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["preferences"]["appIconCustom"], big)

    def test_validation(self):
        t, _ = self.signup()
        for bad, code in [(SKULL, "BAD_REQUEST"), ("https://example.com/a.png", "BAD_REQUEST"), (42, "BAD_REQUEST"),
                          ("data:image/gif;base64,R0lGODlh", "BAD_REQUEST"),
                          ("data:image/png;base64," + base64.b64encode(b"not a png").decode(), "BAD_REQUEST"),
                          ("data:image/png;base64," + base64.b64encode(b"\x89PNG" + b"\0" * 420_000).decode(), "PAYLOAD_TOO_LARGE")]:
            r = self.set(bad, t)
            self.assertEqual(r.json()["error"]["code"], code, str(bad)[:40])
        r = post(self.client, "/api/v1/me/app-icon", {}, t)
        self.assertEqual(r.status_code, 400)
        r = get(self.client, "/api/v1/me/app-icon", t)
        self.assertEqual(r.status_code, 405)
        # nobody can write the server-only key through PATCH (it would allow any URL as a tab icon)
        r = post(self.client, "/api/v1/me/preferences", {"appIconCustom": "https://example.com/x.png"}, t, method="patch")
        self.assertEqual((r.status_code, r.json()["error"]["code"]), (400, "BAD_REQUEST"))

    def test_login_required(self):
        r = post(self.client, "/api/v1/me/app-icon", {"image": PNG})
        self.assertEqual(r.status_code, 401)
        with override_settings(ALLOW_GUEST=True):
            r = post(self.client, "/api/v1/me/app-icon", {"image": PNG})
            self.assertEqual((r.status_code, r.json()["error"]["code"]), (403, "LOGIN_REQUIRED"))
            guest = auth_service.guest_user()
            self.assertEqual(guest.username, auth_service.GUEST_USERNAME)
