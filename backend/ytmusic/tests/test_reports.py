"""Bug reports / suggestions: POST/GET reports, reports/<id>; admin/reports (list, detail, status, reply); screenshots
inline without Cloudinary keys, signed Cloudinary upload with them (HTTP mocked)."""

import base64
import hashlib
from unittest import mock

from django.contrib.auth import get_user_model
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase, override_settings

from common import media_store
from ytmusic.models import Report

from .test_accounts import PASSWORD, get, post

API = "/api/v1"
PNG = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==")


def auth(token):
    return {"HTTP_AUTHORIZATION": f"Token {token}"}


@override_settings(ALLOW_GUEST=True, CLOUDINARY_CLOUD_NAME="", CLOUDINARY_API_KEY="", CLOUDINARY_API_SECRET="")
class ReportTests(TestCase):
    def signup(self, name):
        return post(self.client, f"{API}/auth/signup", {"username": name, "password": PASSWORD}).json()["token"]

    def setUp(self):
        self.alice = self.signup("alice")
        self.bob = self.signup("bob")
        self.boss = self.signup("boss")
        get_user_model().objects.filter(username="boss").update(is_staff=True)

    def send(self, token, images=(), **fields):
        data = {"kind": "bug", "title": "Play does nothing", "body": "Tapped play twice", "context": '{"mode":"web","appVersion":"1.0.2","secret":"x"}', **fields}
        files = [SimpleUploadedFile(f"s{i}.png", raw, content_type="image/png") for i, raw in enumerate(images)]
        if files:
            data["images"] = files
        return self.client.post(f"{API}/reports", data, **auth(token))

    def test_create_list_and_reply(self):
        r = self.send(self.alice, images=[PNG, PNG])
        self.assertEqual(r.status_code, 201, r.content)
        rep = r.json()
        self.assertEqual((rep["status"], rep["kind"], rep["imageCount"]), ("open", "bug", 2))
        self.assertEqual(rep["context"], {"mode": "web", "appVersion": "1.0.2"})  # unknown keys dropped
        self.assertTrue(rep["images"][0]["url"].startswith("data:image/png;base64,"))
        self.assertEqual(rep["images"][0]["storage"], "inline")
        # only my reports
        self.assertEqual(len(get(self.client, f"{API}/reports", self.alice).json()["reports"]), 1)
        self.assertEqual(get(self.client, f"{API}/reports", self.bob).json()["reports"], [])
        self.assertEqual(get(self.client, f"{API}/reports/{rep['id']}", self.bob).status_code, 404)
        # admin: badge, list, open (seen), status + reply
        self.assertEqual(get(self.client, f"{API}/admin/badge", self.boss).json(), {"newReports": 1})
        lst = get(self.client, f"{API}/admin/reports?status=open", self.boss).json()
        self.assertEqual((lst["total"], lst["results"][0]["user"]["username"], lst["results"][0]["adminNew"]), (1, "alice", True))
        det = get(self.client, f"{API}/admin/reports/{rep['id']}", self.boss).json()
        self.assertEqual(len(det["images"]), 2)
        self.assertEqual(get(self.client, f"{API}/admin/badge", self.boss).json(), {"newReports": 0})
        r = self.client.patch(f"{API}/admin/reports/{rep['id']}", '{"status": "fixed", "reply": "Fixed in 1.0.3"}',
                              content_type="application/json", **auth(self.boss))
        self.assertEqual((r.status_code, r.json()["status"], r.json()["repliedBy"]), (200, "fixed", "boss"))
        bad = self.client.patch(f"{API}/admin/reports/{rep['id']}", '{"status": "done"}', content_type="application/json", **auth(self.boss))
        self.assertEqual(bad.status_code, 400)
        # the listener sees the reply once as new
        mine = get(self.client, f"{API}/reports", self.alice).json()
        self.assertEqual((mine["unreadReplies"], mine["reports"][0]["statusLabel"]), (1, "Fixed"))
        one = get(self.client, f"{API}/reports/{rep['id']}", self.alice).json()
        self.assertEqual(one["reply"], "Fixed in 1.0.3")
        self.assertEqual(get(self.client, f"{API}/reports", self.alice).json()["unreadReplies"], 0)
        # admins only
        self.assertEqual(get(self.client, f"{API}/admin/reports", self.alice).status_code, 403)
        self.assertEqual(self.client.patch(f"{API}/admin/reports/{rep['id']}", '{"status":"open"}', content_type="application/json",
                                           **auth(self.alice)).status_code, 403)
        # user detail lists their reports
        alice = get_user_model().objects.get(username="alice")
        self.assertEqual(len(get(self.client, f"{API}/admin/users/{alice.id}", self.boss).json()["reports"]), 1)

    def test_json_without_images(self):
        r = post(self.client, f"{API}/reports", {"kind": "suggestion", "title": "Dark purple theme", "context": {"page": "home"}}, self.bob)
        self.assertEqual((r.status_code, r.json()["kind"], r.json()["context"]), (201, "suggestion", {"page": "home"}))

    def test_validation(self):
        self.assertEqual(self.send(self.alice, title="  ").status_code, 400)
        self.assertEqual(self.send(self.alice, kind="rant").status_code, 400)
        self.assertEqual(self.send(self.alice, images=[PNG] * 4).status_code, 400)
        self.assertEqual(self.send(self.alice, images=[b"not an image at all"]).status_code, 400)
        big = b"\x89PNG\r\n\x1a\n" + b"0" * (5 * 1024 * 1024 + 1)
        self.assertEqual(self.send(self.alice, images=[big]).status_code, 413)
        self.assertEqual(Report.objects.count(), 0)

    def test_login_required(self):
        self.assertEqual(self.client.post(f"{API}/reports", {"title": "x"}).status_code, 403)  # guest
        self.assertEqual(get(self.client, f"{API}/reports").status_code, 403)

    def test_rate_limit(self):
        for _ in range(10):
            self.assertEqual(self.send(self.bob).status_code, 201)
        self.assertEqual(self.send(self.bob).status_code, 429)

    @override_settings(CLOUDINARY_CLOUD_NAME="demo", CLOUDINARY_API_KEY="k123", CLOUDINARY_API_SECRET="s3cret")
    def test_cloudinary_signed_upload(self):
        calls = []

        def fake_post(url, data=None, files=None, timeout=None):
            calls.append((url, data, files))
            resp = mock.Mock()
            resp.status_code = 200
            resp.json = lambda: {"secure_url": "https://res.cloudinary.com/demo/image/upload/v1/marrow/reports/x.png"}
            return resp

        with mock.patch.object(media_store.httpx, "post", side_effect=fake_post):
            r = self.send(self.alice, images=[PNG])
        self.assertEqual(r.status_code, 201)
        img = r.json()["images"][0]
        self.assertEqual(img["storage"], "cloudinary")
        self.assertEqual(img["url"], "https://res.cloudinary.com/demo/image/upload/f_auto,q_auto/v1/marrow/reports/x.png")  # full size, not a crop
        url, data, files = calls[0]
        self.assertEqual(url, "https://api.cloudinary.com/v1_1/demo/image/upload")
        alice = get_user_model().objects.get(username="alice")
        self.assertEqual(data["folder"], f"marrow/reports/{alice.id}")
        expected = hashlib.sha1(f"folder={data['folder']}&timestamp={data['timestamp']}s3cret".encode()).hexdigest()
        self.assertEqual((data["signature"], data["api_key"]), (expected, "k123"))
        self.assertNotIn("s3cret", str(data))

    @override_settings(CLOUDINARY_CLOUD_NAME="demo", CLOUDINARY_API_KEY="k", CLOUDINARY_API_SECRET="s")
    def test_cloudinary_failure_falls_back_inline(self):
        with mock.patch.object(media_store.httpx, "post", side_effect=media_store.httpx.ConnectError("down")):
            r = self.send(self.alice, images=[PNG])
        self.assertEqual((r.status_code, r.json()["images"][0]["storage"]), (201, "inline"))
