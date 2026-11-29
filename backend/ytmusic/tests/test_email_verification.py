"""Email verification (auth/email, auth/verify, auth/verify/resend) and the 3 starter playlists it gives once."""

import re
import time
from unittest import mock

from django.contrib.auth import get_user_model
from django.core import mail, signing
from django.core.cache import cache
from django.test import TestCase, override_settings

from common.skulls import SKULL_SET
from services import email_verification
from ytmusic.models import LocalPlaylist

from .test_accounts import PASSWORD, get, post

TOKEN_RE = re.compile(r"\?verify=([^\s\"<&]+)")


@override_settings(ALLOW_GUEST=False, FRONTEND_URL="http://front.test")
class EmailVerificationTests(TestCase):
    def setUp(self):
        cache.clear()

    def signup(self, username="bones", email="bones@example.com"):
        r = post(self.client, "/api/v1/auth/signup", {"username": username, "password": PASSWORD, "email": email})
        self.assertEqual(r.status_code, 201)
        return r.json()["token"], get_user_model().objects.get(username=username)

    def token_from_last_mail(self) -> str:
        # the newest VERIFICATION email (a welcome email may have arrived after it)
        m = next(m for m in reversed(mail.outbox) if TOKEN_RE.search(m.body))
        return TOKEN_RE.search(m.body).group(1)

    def me(self, token):
        return get(self.client, "/api/v1/auth/me", token).json()["user"]

    def verify(self, tok):
        return post(self.client, "/api/v1/auth/verify", {"token": tok})

    def test_signup_sends_email_and_verify_gives_starters_once(self):
        token, user = self.signup()
        self.assertEqual(len(mail.outbox), 1)
        m = mail.outbox[0]
        self.assertEqual(m.to, ["bones@example.com"])
        self.assertIn("Dig up your bones", m.body)
        self.assertIn("http://front.test/?verify=", m.body)
        self.assertEqual(m.alternatives[0][1], "text/html")
        self.assertEqual(self.me(token), {"id": user.id, "username": "bones", "email": "bones@example.com", "emailVerified": False, "isAdmin": False, "avatar": None})
        self.assertFalse(LocalPlaylist.objects.filter(user=user).exists())

        r = self.verify(self.token_from_last_mail())
        self.assertEqual(r.status_code, 200)
        self.assertTrue(r.json()["user"]["emailVerified"])
        self.assertEqual([p["title"] for p in r.json()["starterPlaylists"]], ["Graveyard Shift", "Bone Lounge", "Skeleton Party"])
        self.assertTrue(self.me(token)["emailVerified"])

        # the themed emails: verification HTML has the Marrow art, and a welcome email follows the first verification
        html = mail.outbox[0].alternatives[0][0]
        self.assertIn("/email/logo.png", html)
        self.assertIn("/email/hero-skeleton.png", html)
        for title in ("Graveyard Shift", "Bone Lounge", "Skeleton Party"):
            self.assertIn(title, html)
        welcome = [m for m in mail.outbox if m.subject.startswith("Welcome to the crypt")]
        self.assertEqual(len(welcome), 1)
        self.assertIn("http://front.test", welcome[0].body)

        lists = get(self.client, "/api/v1/library/playlists", token).json()
        lists = lists.get("playlists", lists) if isinstance(lists, dict) else lists
        self.assertEqual(len(lists), 3)
        for p in lists:
            self.assertIn(p["image"], SKULL_SET)
            self.assertIn(p["starter"], {"graveyard-shift", "bone-lounge", "skeleton-party"})
            self.assertGreaterEqual(p["count"], 5)
        detail = get(self.client, f"/api/v1/library/playlists/{lists[0]['id']}", token).json()
        detail = detail.get("playlist", detail)
        t = detail["tracks"][0]
        self.assertTrue(t["videoId"].startswith("local:"))
        self.assertTrue(t["thumbnails"][0].startswith("/images/"))
        self.assertEqual(t["artists"][0]["browseId"], None)

        # the same link again, a fresh link, deleting them and verifying again: never a second set
        self.assertEqual(self.verify(self.token_from_last_mail()).json()["starterPlaylists"], [])
        LocalPlaylist.objects.filter(user=user).delete()
        self.assertEqual(self.verify(email_verification.make_token(user)).json()["starterPlaylists"], [])
        self.assertFalse(LocalPlaylist.objects.filter(user=user).exists())

    def test_starters_are_normal_playlists(self):
        token, user = self.signup()
        self.verify(self.token_from_last_mail())
        p = LocalPlaylist.objects.filter(user=user, starter_key="bone-lounge").get()
        r = post(self.client, f"/api/v1/library/playlists/{p.id}/items",
                 {"tracks": [{"videoId": "Kf5pXDhx5Vc", "title": "End of Beginning", "artists": [{"name": "Djo"}]}]}, token)
        self.assertIn(r.status_code, (200, 201))
        self.assertEqual(p.items.count(), 7)

    def test_isolation(self):
        t1, u1 = self.signup("one", "one@example.com")
        t2, u2 = self.signup("two", "two@example.com")
        self.verify(email_verification.make_token(u1))
        self.assertEqual(LocalPlaylist.objects.filter(user=u1).count(), 3)
        self.assertEqual(LocalPlaylist.objects.filter(user=u2).count(), 0)
        self.assertFalse(self.me(t2)["emailVerified"])

    def test_bad_tokens(self):
        _, user = self.signup()
        good = email_verification.make_token(user)
        r = self.verify(good[:-2] + ("AA" if not good.endswith("AA") else "BB"))
        self.assertEqual((r.status_code, r.json()["error"]["code"]), (400, "INVALID_TOKEN"))
        r = self.verify("")
        self.assertEqual(r.json()["error"]["code"], "INVALID_TOKEN")
        # signed for another purpose (other salt) with the same payload
        other = signing.TimestampSigner(salt="marrow.something-else").sign_object({"u": user.pk, "e": user.email})
        self.assertEqual(self.verify(other).json()["error"]["code"], "INVALID_TOKEN")
        plain = signing.dumps({"u": user.pk, "e": user.email})
        self.assertEqual(self.verify(plain).json()["error"]["code"], "INVALID_TOKEN")
        # expired: signed 4 days ago
        with mock.patch("django.core.signing.time.time", return_value=time.time() - 4 * 86400):
            old = email_verification.make_token(user)
        r = self.verify(old)
        self.assertEqual((r.status_code, r.json()["error"]["code"]), (400, "TOKEN_EXPIRED"))
        user.refresh_from_db()
        self.assertIsNone(user.email_verified_at)
        self.assertFalse(LocalPlaylist.objects.filter(user=user).exists())

    def test_resend_rate_limit(self):
        token, _ = self.signup()  # the signup email used this minute's slot
        r = post(self.client, "/api/v1/auth/verify/resend", token=token)
        self.assertEqual((r.status_code, r.json()["error"]["code"]), (429, "RATE_LIMITED"))
        cache.clear()  # a minute later
        r = post(self.client, "/api/v1/auth/verify/resend", token=token)
        self.assertEqual(r.status_code, 200)
        self.assertEqual(len(mail.outbox), 2)
        self.assertEqual(post(self.client, "/api/v1/auth/verify/resend", token=token).status_code, 429)
        self.assertEqual(post(self.client, "/api/v1/auth/verify/resend").status_code, 401)
        # already verified
        self.verify(self.token_from_last_mail())
        cache.clear()
        r = post(self.client, "/api/v1/auth/verify/resend", token=token)
        self.assertEqual((r.status_code, r.json()["error"]["code"]), (409, "ALREADY_VERIFIED"))

    def test_no_email_signup_then_add_email(self):
        r = post(self.client, "/api/v1/auth/signup", {"username": "quiet", "password": PASSWORD})
        token = r.json()["token"]
        self.assertEqual(len(mail.outbox), 0)
        self.assertEqual(self.me(token), {**self.me(token), "email": "", "emailVerified": False, "isAdmin": False})
        r = post(self.client, "/api/v1/auth/verify/resend", token=token)
        self.assertEqual(r.json()["error"]["code"], "NO_EMAIL")
        r = post(self.client, "/api/v1/auth/email", {"email": "nope"}, token)
        self.assertEqual(r.json()["error"]["code"], "INVALID_EMAIL")
        r = post(self.client, "/api/v1/auth/email", {"email": "Quiet@Example.com"}, token)
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.json()["user"]["email"], "quiet@example.com")
        self.assertEqual(len(mail.outbox), 1)

    def test_email_change_resets_verification(self):
        token, user = self.signup()
        old_link = self.token_from_last_mail()
        self.verify(old_link)
        self.assertTrue(self.me(token)["emailVerified"])
        self.signup("taken", "taken@example.com")
        cache.clear()
        r = post(self.client, "/api/v1/auth/email", {"email": "TAKEN@example.com"}, token)
        self.assertEqual((r.status_code, r.json()["error"]["code"]), (409, "EMAIL_TAKEN"))
        r = post(self.client, "/api/v1/auth/email", {"email": "new@example.com"}, token)
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.json()["user"], {**r.json()["user"], "email": "new@example.com", "emailVerified": False, "isAdmin": False})
        self.assertEqual(mail.outbox[-1].to, ["new@example.com"])
        # the link for the old address no longer verifies anything
        r = self.verify(old_link)
        self.assertEqual(r.json()["error"]["code"], "INVALID_TOKEN")
        # rate limit also covers email changes
        r = post(self.client, "/api/v1/auth/email", {"email": "newer@example.com"}, token)
        self.assertEqual(r.status_code, 429)
        r = self.verify(self.token_from_last_mail())
        self.assertTrue(r.json()["user"]["emailVerified"])
        self.assertEqual(r.json()["starterPlaylists"], [])  # verified again: no second set
        self.assertEqual(LocalPlaylist.objects.filter(user=user).count(), 3)
        self.assertEqual(post(self.client, "/api/v1/auth/email", {"email": "x@example.com"}).status_code, 401)

    @override_settings(EMAIL_BACKEND="does.not.Exist")
    def test_broken_mail_backend_never_breaks_signup(self):
        token, _ = self.signup()
        self.assertFalse(self.me(token)["emailVerified"])
        r = post(self.client, "/api/v1/auth/verify/resend", token=token)
        self.assertEqual((r.status_code, r.json()["error"]["code"]), (502, "EMAIL_FAILED"))


@override_settings(ALLOW_GUEST=False, FRONTEND_URL="https://marrow.fly.dev/listen", EMAIL_ASSET_BASE="https://marrow.fly.dev")
class HostedLinkTests(TestCase):
    """Production layout: "/" is the landing page, the app lives at /listen, email images stay at /email/…"""

    def setUp(self):
        cache.clear()

    def test_verify_link_opens_the_app_and_images_come_from_the_site_root(self):
        r = post(self.client, "/api/v1/auth/signup", {"username": "lander", "password": PASSWORD, "email": "lander@example.com"})
        self.assertEqual(r.status_code, 201)
        m = mail.outbox[-1]
        self.assertIn("https://marrow.fly.dev/listen/?verify=", m.body)
        html = m.alternatives[0][0]
        self.assertIn("https://marrow.fly.dev/listen/?verify=", html)
        self.assertIn("https://marrow.fly.dev/email/logo.png", html)
        self.assertNotIn("/listen/email/", html)
