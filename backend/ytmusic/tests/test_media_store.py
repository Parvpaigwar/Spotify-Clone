"""Pictures on Cloudinary (common/media_store.py): signing, upload / destroy, avatars + playlist covers through the
API, the data-URL fallback when not configured, and `manage.py move_images_to_cloudinary`. Every HTTP call to
Cloudinary is mocked (FakeCloudinary): nothing is uploaded for real."""

import base64
import hashlib
import io
import json
from unittest import mock

import httpx
from django.contrib.auth import get_user_model
from django.core.management import CommandError, call_command
from django.test import TestCase, override_settings

from common import media_store
from domain.interfaces import UpstreamError
from ytmusic.models import LocalPlaylist

PASSWORD = "bones-and-vinyl-42"
RAW = b"\x89PNG\r\n\x1a\n" + b"\0" * 64
PNG = "data:image/png;base64," + base64.b64encode(RAW).decode()
RAW2 = b"\xff\xd8\xff" + b"\1" * 64
JPEG = "data:image/jpeg;base64," + base64.b64encode(RAW2).decode()
SKULL = "/theme/pins/vinyl-skull.webp"
CLOUD = override_settings(CLOUDINARY_CLOUD_NAME="testcloud", CLOUDINARY_API_KEY="key123", CLOUDINARY_API_SECRET="sekret")


class FakeResponse:
    def __init__(self, status, body):
        self.status_code, self._body = status, body

    def json(self):
        return self._body


class FakeCloudinary:
    """Stands in for httpx.post: records uploads / destroys, checks every signature like Cloudinary would."""

    def __init__(self, fail=None):
        self.calls, self.fail, self.version = [], fail, 1000

    def __call__(self, url, data=None, timeout=None):
        data = dict(data)
        kind = url.rsplit("/", 1)[-1]
        self.calls.append((kind, data))
        if self.fail == "timeout":
            raise httpx.ConnectTimeout("slow")
        if self.fail == "error":
            return FakeResponse(401, {"error": {"message": "Invalid Signature"}})
        signed = {k: v for k, v in data.items() if k not in ("file", "api_key", "signature")}
        expect = hashlib.sha1(("&".join(f"{k}={signed[k]}" for k in sorted(signed)) + "sekret").encode()).hexdigest()
        assert data["signature"] == expect and data["api_key"] == "key123", "bad signature"
        if kind == "destroy":
            return FakeResponse(200, {"result": "ok"})
        self.version += 1
        pid = data.get("public_id") or f"{data['folder']}/rnd{self.version}"
        return FakeResponse(200, {"public_id": pid,
                                  "secure_url": f"https://res.cloudinary.com/testcloud/image/upload/v{self.version}/{pid}.png"})

    def kinds(self):
        return [k for k, _ in self.calls]

    def destroyed(self):
        return [d["public_id"] for k, d in self.calls if k == "destroy"]


def url_for(pid, version=1001):
    return f"https://res.cloudinary.com/testcloud/image/upload/{media_store.DELIVERY}/v{version}/{pid}.png"


def post(client, path, data=None, token=None, method="post"):
    extra = {"HTTP_AUTHORIZATION": f"Token {token}"} if token else {}
    return getattr(client, method)(path, json.dumps(data or {}), content_type="application/json", **extra)


class MediaStoreUnitTests(TestCase):
    def test_signature_matches_cloudinary_docs_example(self):
        # https://cloudinary.com/documentation/authentication_signatures (example values from the docs)
        params = {"eager": "w_400,h_300,c_pad|w_260,h_200,c_crop", "public_id": "sample_image", "timestamp": 1315060510}
        self.assertEqual(media_store.sign(params, "abcd"), "bfd09f95f331f558cbd1320e67aa8d488770583e")

    def test_not_configured(self):
        self.assertFalse(media_store.is_configured())  # manage.py test blanks the settings
        with mock.patch("common.media_store.httpx.post") as p:
            self.assertIsNone(media_store.upload_image(RAW, "marrow/test"))
            self.assertFalse(media_store.delete_image("marrow/test/x"))
        p.assert_not_called()

    @CLOUD
    def test_upload_and_delete(self):
        fake = FakeCloudinary()
        with mock.patch("common.media_store.httpx.post", fake):
            url = media_store.upload_image(RAW, "marrow/avatars", "7")
            self.assertEqual(url, url_for("marrow/avatars/7"))
            kind, form = fake.calls[0]
            self.assertEqual((kind, form["public_id"], form["overwrite"], form["invalidate"]), ("upload", "marrow/avatars/7", "true", "true"))
            self.assertEqual(form["file"], "data:image/png;base64," + base64.b64encode(RAW).decode())
            self.assertTrue(media_store.delete_image(url))
            self.assertEqual(fake.destroyed(), ["marrow/avatars/7"])
            # random id inside a folder
            self.assertIn("/marrow/test/rnd", media_store.upload_image(RAW2, "marrow/test"))

    @CLOUD
    def test_errors_are_clean_502(self):
        for fail in ("timeout", "error"):
            with mock.patch("common.media_store.httpx.post", FakeCloudinary(fail)):
                with self.assertRaises(UpstreamError) as e:
                    media_store.upload_image(RAW, "marrow/avatars", "7")
                self.assertEqual((e.exception.status, e.exception.code), (502, "IMAGE_STORE_FAILED"))
                self.assertFalse(media_store.delete_image("marrow/avatars/7"))  # delete never raises

    @CLOUD
    def test_public_id_and_own_urls(self):
        self.assertEqual(media_store.public_id_of(url_for("marrow/covers/3/9")), "marrow/covers/3/9")
        self.assertEqual(media_store.public_id_of("https://res.cloudinary.com/testcloud/image/upload/v1/marrow/a.jpg"), "marrow/a")
        self.assertEqual(media_store.public_id_of("https://res.cloudinary.com/testcloud/image/upload/marrow/a"), "marrow/a")
        self.assertIsNone(media_store.public_id_of("https://res.cloudinary.com/othercloud/image/upload/v1/marrow/a.jpg"))
        self.assertIsNone(media_store.public_id_of("https://example.com/image/upload/v1/marrow/a.jpg"))
        self.assertIsNone(media_store.public_id_of(SKULL))
        self.assertIsNone(media_store.public_id_of(PNG))
        self.assertTrue(media_store.is_own_url(url_for("marrow/avatars/1")))
        self.assertFalse(media_store.is_own_url("https://res.cloudinary.com/testcloud/image/upload/v1/images/believer.jpg"))
        self.assertFalse(media_store.is_own_url('https://res.cloudinary.com/testcloud/image/upload/v1/marrow/a".png'))
        self.assertFalse(media_store.is_own_url("https://res.cloudinary.com/testcloud/video/upload/v1/marrow/a.mp3"))


@override_settings(ALLOW_GUEST=False, YOUTUBE_PIPELINE=True)
class AvatarCloudTests(TestCase):
    def signup(self, username="bones"):
        r = post(self.client, "/api/v1/auth/signup", {"username": username, "password": PASSWORD})
        return r.json()["token"], r.json()["user"]["id"]

    def set(self, value, token):
        with self.captureOnCommitCallbacks(execute=True):
            return post(self.client, "/api/v1/auth/avatar", {"avatar": value}, token)

    @CLOUD
    def test_upload_replace_remove(self):
        t, uid = self.signup()
        fake = FakeCloudinary()
        with mock.patch("common.media_store.httpx.post", fake):
            r = self.set(PNG, t)
            self.assertEqual((r.status_code, r.json()["user"]["avatar"]), (200, url_for(f"marrow/avatars/{uid}", 1001)))
            self.assertEqual(get_user_model().objects.get(pk=uid).avatar, url_for(f"marrow/avatars/{uid}", 1001))
            # a new picture overwrites the same public id: nothing is deleted
            r = self.set(JPEG, t)
            self.assertEqual(r.json()["user"]["avatar"], url_for(f"marrow/avatars/{uid}", 1002))
            self.assertEqual(fake.kinds(), ["upload", "upload"])
            # sending the stored URL back (picker saved without a change) keeps it, no upload
            r = self.set(url_for(f"marrow/avatars/{uid}", 1002), t)
            self.assertEqual((r.status_code, fake.kinds()), (200, ["upload", "upload"]))
            # a skull replaces it -> the upload is deleted
            r = self.set(SKULL, t)
            self.assertEqual((r.json()["user"]["avatar"], fake.destroyed()), (SKULL, [f"marrow/avatars/{uid}"]))
            # upload again, then clear -> deleted again
            self.set(PNG, t)
            r = self.set(None, t)
            self.assertIsNone(r.json()["user"]["avatar"])
            self.assertEqual(fake.destroyed(), [f"marrow/avatars/{uid}"] * 2)

    @CLOUD
    def test_rejects_foreign_urls_and_upload_failure(self):
        t, uid = self.signup()
        with mock.patch("common.media_store.httpx.post", FakeCloudinary()):
            self.set(SKULL, t)
            for bad in ["https://example.com/a.png", "https://res.cloudinary.com/othercloud/image/upload/v1/marrow/a.png",
                        "https://res.cloudinary.com/testcloud/image/upload/v1/images/believer.jpg"]:
                r = self.set(bad, t)
                self.assertEqual((r.status_code, r.json()["error"]["code"]), (400, "BAD_REQUEST"), bad)
        with mock.patch("common.media_store.httpx.post", FakeCloudinary("error")):
            r = self.set(PNG, t)
            self.assertEqual((r.status_code, r.json()["error"]["code"]), (502, "IMAGE_STORE_FAILED"))
        self.assertEqual(get_user_model().objects.get(pk=uid).avatar, SKULL)

    @CLOUD
    def test_another_users_picture_is_copied_not_shared(self):
        _, a_id = self.signup("alpha")
        tb, b_id = self.signup("beta")
        fake = FakeCloudinary()
        with mock.patch("common.media_store.httpx.post", fake):
            r = self.set(url_for(f"marrow/avatars/{a_id}"), tb)
            self.assertEqual(r.json()["user"]["avatar"], url_for(f"marrow/avatars/{b_id}", 1001))
            self.assertEqual(fake.calls[0][1]["file"], url_for(f"marrow/avatars/{a_id}"))  # server-side copy
            self.set(SKULL, tb)
            self.assertEqual(fake.destroyed(), [f"marrow/avatars/{b_id}"])  # never alpha's

    def test_not_configured_keeps_data_url(self):
        t, uid = self.signup()
        with mock.patch("common.media_store.httpx.post") as p:
            r = self.set(PNG, t)
        self.assertEqual(r.json()["user"]["avatar"], PNG)
        p.assert_not_called()


@override_settings(ALLOW_GUEST=False, YOUTUBE_PIPELINE=True)
class CoverCloudTests(TestCase):
    def setUp(self):
        r = post(self.client, "/api/v1/auth/signup", {"username": "covers", "password": PASSWORD})
        self.t, self.uid = r.json()["token"], r.json()["user"]["id"]

    def call(self, path, data=None, method="post"):
        with self.captureOnCommitCallbacks(execute=True):
            return post(self.client, path, data, self.t, method)

    @CLOUD
    def test_create_patch_delete(self):
        fake = FakeCloudinary()
        with mock.patch("common.media_store.httpx.post", fake):
            r = self.call("/api/v1/library/playlists", {"title": "Night", "image": PNG})
            pid = r.json()["id"]
            cover = url_for(f"marrow/covers/{self.uid}/{pid}", 1001)
            self.assertEqual((r.status_code, r.json()["image"]), (201, cover))
            self.assertEqual(LocalPlaylist.objects.get(pk=pid).image, cover)
            # new picture: same public id, overwritten, nothing deleted
            r = self.call(f"/api/v1/library/playlists/{pid}", {"image": JPEG, "title": "Night 2"}, "patch")
            self.assertEqual((r.json()["image"], r.json()["title"], fake.destroyed()), (url_for(f"marrow/covers/{self.uid}/{pid}", 1002), "Night 2", []))
            # skull -> deleted
            r = self.call(f"/api/v1/library/playlists/{pid}", {"image": SKULL}, "patch")
            self.assertEqual((r.json()["image"], fake.destroyed()), (SKULL, [f"marrow/covers/{self.uid}/{pid}"]))
            # a playlist with an upload that is deleted -> its picture goes too
            pid2 = self.call("/api/v1/library/playlists", {"title": "B", "image": PNG}).json()["id"]
            r = self.call(f"/api/v1/library/playlists/{pid2}", None, "delete")
            self.assertEqual(r.status_code, 204)
            self.assertEqual(fake.destroyed()[-1], f"marrow/covers/{self.uid}/{pid2}")

    @CLOUD
    def test_upload_failure_creates_nothing(self):
        with mock.patch("common.media_store.httpx.post", FakeCloudinary("timeout")):
            r = self.call("/api/v1/library/playlists", {"title": "Night", "image": PNG})
        self.assertEqual((r.status_code, r.json()["error"]["code"]), (502, "IMAGE_STORE_FAILED"))
        self.assertFalse(LocalPlaylist.objects.filter(user_id=self.uid).exists())

    def test_not_configured_keeps_data_url(self):
        r = self.call("/api/v1/library/playlists", {"title": "Night", "image": PNG})
        self.assertEqual(r.json()["image"], PNG)


class MoveImagesCommandTests(TestCase):
    def setUp(self):
        User = get_user_model()
        self.u1 = User.objects.create_user("one@x.test", PASSWORD, username="one", avatar=PNG)
        self.u2 = User.objects.create_user("two@x.test", PASSWORD, username="two", avatar=SKULL)
        self.p1 = LocalPlaylist.objects.create(user=self.u1, title="a", image=JPEG)
        self.p2 = LocalPlaylist.objects.create(user=self.u2, title="b", image=SKULL)
        self.p3 = LocalPlaylist.objects.create(user=self.u2, title="c", image=PNG)

    def run_cmd(self, *args):
        out = io.StringIO()
        call_command("move_images_to_cloudinary", *args, stdout=out, stderr=io.StringIO())
        return out.getvalue()

    def test_needs_configuration(self):
        with self.assertRaises(CommandError):
            self.run_cmd()
        self.assertIn("avatars: 1 data URLs", self.run_cmd("--dry-run"))  # dry run works without keys

    @CLOUD
    def test_dry_run_move_and_idempotent(self):
        fake = FakeCloudinary()
        with mock.patch("common.media_store.httpx.post", fake):
            out = self.run_cmd("--dry-run")
            self.assertIn("avatars: 1 data URLs, 0 moved", out)
            self.assertIn("covers: 2 data URLs, 0 moved", out)
            self.assertEqual(fake.calls, [])
            out = self.run_cmd("--batch", "1")
            self.assertIn("avatars: 1 data URLs, 1 moved, 0 failed", out)
            self.assertIn("covers: 2 data URLs, 2 moved, 0 failed", out)
            ids = sorted(d["public_id"] for _, d in fake.calls)
            self.assertEqual(ids, sorted([f"marrow/avatars/{self.u1.pk}", f"marrow/covers/{self.u1.pk}/{self.p1.pk}",
                                          f"marrow/covers/{self.u2.pk}/{self.p3.pk}"]))
            self.u1.refresh_from_db()
            self.p1.refresh_from_db()
            self.p2.refresh_from_db()
            self.assertTrue(self.u1.avatar.startswith("https://res.cloudinary.com/testcloud/image/upload/"))
            self.assertIn(f"marrow/covers/{self.u1.pk}/{self.p1.pk}", self.p1.image)
            self.assertEqual(self.p2.image, SKULL)
            # second run: nothing left
            n = len(fake.calls)
            out = self.run_cmd()
            self.assertIn("avatars: 0 data URLs", out)
            self.assertEqual(len(fake.calls), n)

    @CLOUD
    def test_failures_are_counted_and_retryable(self):
        with mock.patch("common.media_store.httpx.post", FakeCloudinary("error")):
            out = self.run_cmd()
        self.assertIn("covers: 2 data URLs, 0 moved, 2 failed", out)
        self.p1.refresh_from_db()
        self.assertEqual(self.p1.image, JPEG)  # untouched, next run retries
