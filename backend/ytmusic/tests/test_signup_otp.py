"""Signup with username + email only, the mandatory code, "Set your password", and the admin's Verified toggle
(2026-12-03)."""

import re

from django.contrib.auth import get_user_model
from django.core import mail
from django.core.cache import cache
from django.test import TestCase, override_settings

from accounts.models import GoogleAccount
from services.auth_service import user_json

from .test_accounts import PASSWORD, get, post

API = "/api/v1"
CODE_RE = re.compile(r"code: (\d{3}) (\d{3})")


@override_settings(ALLOW_GUEST=False, FRONTEND_URL="http://front.test")
class SignupWithoutPasswordTests(TestCase):
    def setUp(self):
        cache.clear()

    def signup(self, username="bones", email="bones@example.com", **kw):
        return post(self.client, f"{API}/auth/signup", {"username": username, "email": email, **kw})

    def last_code(self) -> str:
        m = next(m for m in reversed(mail.outbox) if m.subject.startswith("Your Marrow Music code"))
        a, b = CODE_RE.search(m.subject).groups()
        return a + b

    def test_signup_without_password_sends_a_code(self):
        r = self.signup()
        self.assertEqual(r.status_code, 201)
        body = r.json()
        self.assertFalse(body["resumed"])
        self.assertTrue(body["codeSent"])
        self.assertEqual(body["user"]["email"], "bones@example.com")
        self.assertFalse(body["user"]["hasPassword"])
        self.assertTrue(body["user"]["needsVerification"])
        self.assertFalse(get_user_model().objects.get(username="bones").has_usable_password())
        m = mail.outbox[-1]
        self.assertTrue(m.subject.startswith("Your Marrow Music code: "))
        self.assertIn("Marrow Music", m.from_email)
        # no password -> can't log in with an empty one
        r = post(self.client, f"{API}/auth/login", {"username": "bones", "password": ""})
        self.assertEqual(r.status_code, 401)

    def test_email_required_without_password(self):
        r = post(self.client, f"{API}/auth/signup", {"username": "bones"})
        self.assertEqual((r.status_code, r.json()["error"]["code"]), (400, "EMAIL_REQUIRED"))
        r = post(self.client, f"{API}/auth/signup", {"username": "bones", "email": "nope"})
        self.assertEqual((r.status_code, r.json()["error"]["code"]), (400, "INVALID_EMAIL"))

    def test_old_apps_with_a_password_still_work(self):
        r = post(self.client, f"{API}/auth/signup", {"username": "old", "password": PASSWORD, "email": "old@example.com"})
        self.assertEqual(r.status_code, 201)
        self.assertTrue(r.json()["user"]["hasPassword"])
        r = post(self.client, f"{API}/auth/signup", {"username": "old2", "password": PASSWORD})  # no email: allowed
        self.assertEqual(r.status_code, 201)
        r = post(self.client, f"{API}/auth/login", {"username": "old", "password": PASSWORD})
        self.assertEqual(r.status_code, 200)

    def test_code_then_set_password_then_login(self):
        token = self.signup().json()["token"]
        # password can't be set before the code
        r = post(self.client, f"{API}/auth/password", {"password": "new-bones-1"}, token)
        self.assertEqual((r.status_code, r.json()["error"]["code"]), (403, "NOT_VERIFIED"))
        r = post(self.client, f"{API}/auth/verify-code", {"code": self.last_code()}, token)
        self.assertEqual(r.status_code, 200)
        self.assertFalse(r.json()["user"]["needsVerification"])
        self.assertFalse(r.json()["user"]["hasPassword"])
        r = post(self.client, f"{API}/auth/password", {"password": "123"}, token)
        self.assertEqual(r.json()["error"]["code"], "WEAK_PASSWORD")
        r = post(self.client, f"{API}/auth/password", {"password": "new-bones-1"}, token)
        self.assertEqual(r.status_code, 200)
        self.assertTrue(r.json()["user"]["hasPassword"])
        self.assertEqual(get(self.client, f"{API}/auth/me", token).status_code, 200)  # this login stays
        r = post(self.client, f"{API}/auth/login", {"username": "bones@example.com", "password": "new-bones-1"})
        self.assertEqual(r.status_code, 200)

    def test_same_username_and_email_resumes(self):
        first = self.signup().json()
        cache.clear()  # past the 1-per-minute limit
        n = len(mail.outbox)
        r = self.signup(username="BONES", email="Bones@Example.com")
        self.assertEqual(r.status_code, 200)
        self.assertTrue(r.json()["resumed"])
        self.assertTrue(r.json()["codeSent"])
        self.assertEqual(len(mail.outbox), n + 1)
        self.assertEqual(r.json()["user"]["id"], first["user"]["id"])
        self.assertNotEqual(r.json()["token"], first["token"])
        # within the minute: still resumes, no new email (the code sent a moment ago still works)
        r = self.signup()
        self.assertEqual((r.status_code, r.json()["codeSent"]), (200, False))
        self.assertEqual(get_user_model().objects.filter(username__iexact="bones").count(), 1)

    def test_other_clashes_stay_errors(self):
        token = self.signup().json()["token"]
        r = self.signup(email="other@example.com")  # same name, other email
        self.assertEqual((r.status_code, r.json()["error"]["code"]), (409, "USERNAME_TAKEN"))
        r = self.signup(username="other")  # same email, other name
        self.assertEqual((r.status_code, r.json()["error"]["code"]), (409, "EMAIL_TAKEN"))
        r = self.signup(password=PASSWORD)  # a signup with a password never takes an account over
        self.assertEqual(r.json()["error"]["code"], "USERNAME_TAKEN")
        # verified -> no resume any more
        post(self.client, f"{API}/auth/verify-code", {"code": self.last_code()}, token)
        r = self.signup()
        self.assertEqual(r.json()["error"]["code"], "USERNAME_TAKEN")
        # unverified but with a password of its own -> no resume
        post(self.client, f"{API}/auth/signup", {"username": "pw", "password": PASSWORD, "email": "pw@example.com"})
        r = self.signup(username="pw", email="pw@example.com")
        self.assertEqual(r.json()["error"]["code"], "USERNAME_TAKEN")

    def test_needs_verification_flag(self):
        User = get_user_model()
        r = post(self.client, f"{API}/auth/signup", {"username": "noemail", "password": PASSWORD})
        self.assertTrue(r.json()["user"]["needsVerification"])
        u = User.objects.create_user(username="goo", email="goo@example.com", password=None)
        GoogleAccount.objects.create(user=u, sub="sub-1", email="goo@example.com")
        self.assertFalse(user_json(u)["needsVerification"])  # Google = verified


@override_settings(ALLOW_GUEST=False, FRONTEND_URL="http://front.test")
class AdminVerifyTests(TestCase):
    def setUp(self):
        cache.clear()
        User = get_user_model()
        self.boss = User.objects.create_user(username="boss", email="boss@example.com", password=PASSWORD, is_staff=True)
        self.boss_token = post(self.client, f"{API}/auth/login", {"username": "boss", "password": PASSWORD}).json()["token"]

    def verify(self, uid, verified, token=None):
        return post(self.client, f"{API}/admin/users/{uid}/verify", {"verified": verified}, token or self.boss_token)

    def test_verify_passwordless_sets_123456(self):
        r = post(self.client, f"{API}/auth/signup", {"username": "half", "email": "half@example.com"})
        token, uid = r.json()["token"], r.json()["user"]["id"]
        mail.outbox.clear()
        r = self.verify(uid, True)
        self.assertEqual(r.status_code, 200)
        d = r.json()
        self.assertTrue(d["verified"])
        self.assertTrue(d["passwordSet"])
        self.assertEqual(d["message"], "Verified. Password set to 123456.")
        self.assertTrue(d["hasPassword"])
        self.assertEqual(d["verifiedTotal"], get_user_model().objects.filter(email_verified_at__isnull=False).count())
        me = get(self.client, f"{API}/auth/me", token).json()["user"]  # the gated listener's next poll
        self.assertFalse(me["needsVerification"])
        self.assertTrue(me["emailVerified"])
        self.assertTrue(me["hasPassword"])
        self.assertEqual(post(self.client, f"{API}/auth/login", {"username": "half", "password": "123456"}).status_code, 200)
        self.assertTrue(any("Welcome" in m.subject for m in mail.outbox))
        # again: nothing changes, the password is not reset
        u = get_user_model().objects.get(pk=uid)
        u.set_password("my-own-pass")
        u.save()
        r = self.verify(uid, True)
        self.assertFalse(r.json()["passwordSet"])
        self.assertEqual(r.json()["message"], "Verified.")
        self.assertTrue(get_user_model().objects.get(pk=uid).check_password("my-own-pass"))

    def test_existing_password_is_never_overwritten(self):
        r = post(self.client, f"{API}/auth/signup", {"username": "own", "password": PASSWORD, "email": "own@example.com"})
        uid = r.json()["user"]["id"]
        r = self.verify(uid, True)
        self.assertEqual((r.json()["passwordSet"], r.json()["message"]), (False, "Verified."))
        u = get_user_model().objects.get(pk=uid)
        self.assertTrue(u.check_password(PASSWORD))
        self.assertFalse(u.check_password("123456"))

    def test_unverify_only_clears_the_flag(self):
        r = post(self.client, f"{API}/auth/signup", {"username": "un", "email": "un@example.com"})
        uid = r.json()["user"]["id"]
        self.verify(uid, True)
        before = self.verify(uid, True).json()["verifiedTotal"]
        r = self.verify(uid, False)
        self.assertEqual(r.status_code, 200)
        self.assertFalse(r.json()["verified"])
        self.assertTrue(r.json()["needsVerification"])
        self.assertEqual(r.json()["verifiedTotal"], before - 1)
        u = get_user_model().objects.get(pk=uid)
        self.assertIsNone(u.email_verified_at)
        self.assertTrue(u.check_password("123456"))  # the password stays
        # the list + the listener page show it
        rows = get(self.client, f"{API}/admin/users?q=un", self.boss_token).json()["results"]
        self.assertEqual([(x["username"], x["verified"], x["hasPassword"]) for x in rows if x["username"] == "un"], [("un", False, True)])
        p = get(self.client, f"{API}/admin/users/{uid}", self.boss_token).json()["profile"]
        self.assertEqual((p["verified"], p["hasPassword"]), (False, True))

    def test_google_account_gets_no_password(self):
        u = get_user_model().objects.create_user(username="goo", email="goo@example.com", password=None)
        GoogleAccount.objects.create(user=u, sub="sub-2", email="goo@example.com")
        r = self.verify(u.id, True)
        self.assertEqual((r.json()["verified"], r.json()["passwordSet"]), (True, False))
        self.assertFalse(get_user_model().objects.get(pk=u.id).has_usable_password())

    def test_no_email_account(self):
        r = post(self.client, f"{API}/auth/signup", {"username": "nomail", "password": PASSWORD})
        token, uid = r.json()["token"], r.json()["user"]["id"]
        mail.outbox.clear()
        self.assertTrue(self.verify(uid, True).json()["verified"])
        me = get(self.client, f"{API}/auth/me", token).json()["user"]
        self.assertFalse(me["needsVerification"])  # the gate lets them in
        self.assertFalse(mail.outbox)  # no welcome email to a placeholder address

    def test_only_staff(self):
        r = post(self.client, f"{API}/auth/signup", {"username": "pleb", "password": PASSWORD, "email": "p@example.com"})
        token, uid = r.json()["token"], r.json()["user"]["id"]
        r = self.verify(uid, True, token)
        self.assertEqual((r.status_code, r.json()["error"]["code"]), (403, "FORBIDDEN"))
        r = self.client.post(f"{API}/admin/users/{uid}/verify", '{"verified": true}', content_type="application/json")
        self.assertEqual(r.status_code, 401)
        self.assertIsNone(get_user_model().objects.get(pk=uid).email_verified_at)

    @override_settings(ALLOW_GUEST=True)
    def test_guest_is_refused(self):
        r = self.client.post(f"{API}/admin/users/{self.boss.id}/verify", '{"verified": true}', content_type="application/json")
        self.assertEqual(r.status_code, 403)

    def test_bad_requests(self):
        self.assertEqual(self.verify(999999, True).status_code, 404)
        r = post(self.client, f"{API}/admin/users/{self.boss.id}/verify", {"verified": "yes"}, self.boss_token)
        self.assertEqual(r.status_code, 400)
        r = self.client.get(f"{API}/admin/users/{self.boss.id}/verify", HTTP_AUTHORIZATION=f"Token {self.boss_token}")
        self.assertEqual(r.status_code, 405)


@override_settings(ALLOW_GUEST=False)
class AdminSignInMethodTests(TestCase):
    """The admin listeners list / user page say how each listener signs in (Google or email)."""

    def setUp(self):
        cache.clear()
        User = get_user_model()
        User.objects.create_user(username="boss", email="boss@example.com", password=PASSWORD, is_staff=True)
        self.token = post(self.client, f"{API}/auth/login", {"username": "boss", "password": PASSWORD}).json()["token"]
        self.g = User.objects.create_user(username="gee", email="gee@example.com")
        self.g.set_unusable_password()
        self.g.save()
        GoogleAccount.objects.create(user=self.g, sub="google-sub-1", email="gee@gmail.com")
        self.e = User.objects.create_user(username="mail", email="mail@example.com", password=PASSWORD)

    def test_list_flags_and_filter(self):
        rows = {u["username"]: u for u in get(self.client, f"{API}/admin/users", self.token).json()["results"]}
        self.assertTrue(rows["gee"]["google"])
        self.assertEqual(rows["gee"]["googleEmail"], "gee@gmail.com")
        self.assertFalse(rows["mail"]["google"])
        names = [u["username"] for u in get(self.client, f"{API}/admin/users?filter=google", self.token).json()["results"]]
        self.assertEqual(names, ["gee"])

    def test_user_page_profile(self):
        p = get(self.client, f"{API}/admin/users/{self.g.id}", self.token).json()["profile"]
        self.assertTrue(p["google"])
        self.assertEqual(p["googleEmail"], "gee@gmail.com")
        self.assertFalse(get(self.client, f"{API}/admin/users/{self.e.id}", self.token).json()["profile"]["google"])
