"""Continue with Google: POST /api/v1/auth/google {idToken} (services/google_auth.py).

Most tests mock the verifier (claims in, no network). TokenVerificationTests signs real RS256 tokens with a throwaway
key and only replaces the JWKS download, so the aud / iss / exp / signature checks themselves are tested."""

import time
from types import SimpleNamespace
from unittest import mock

import jwt
from cryptography.hazmat.primitives.asymmetric import rsa
from django.contrib.auth import get_user_model
from django.core import mail
from django.test import TestCase, override_settings

from accounts.models import GoogleAccount
from domain.interfaces import UpstreamError
from services import google_auth
from ytmusic.models import AuthToken, LocalPlaylist

from .test_accounts import PASSWORD, get, post

API = "/api/v1"
WEB_ID = "1234-web.apps.googleusercontent.com"
ANDROID_ID = "1234-android.apps.googleusercontent.com"


def claims(sub="111", email="bone.lover@gmail.com", **extra):
    c = {"iss": "https://accounts.google.com", "aud": WEB_ID, "sub": sub, "email": email, "email_verified": True,
         "name": "Bone Lover", "given_name": "Bone", "picture": "https://lh3.googleusercontent.com/a/pic=s96-c"}
    c.update(extra)
    return c


@override_settings(GOOGLE_CLIENT_IDS=[WEB_ID, ANDROID_ID], ALLOW_GUEST=False)
class GoogleSignInTests(TestCase):
    def google(self, c=None, token="tok"):
        with mock.patch.object(google_auth, "verify_id_token", return_value=dict(c or claims())):
            return post(self.client, f"{API}/auth/google", {"idToken": token})

    def test_new_user_created_verified_without_playlists(self):
        r = self.google()
        self.assertEqual(r.status_code, 201)
        body = r.json()
        self.assertTrue(body["created"])
        self.assertTrue(body["token"])
        u = body["user"]
        self.assertEqual((u["username"], u["email"], u["emailVerified"]), ("Bone", "bone.lover@gmail.com", True))
        self.assertEqual(u["avatar"], "https://lh3.googleusercontent.com/a/pic=s96-c")
        self.assertEqual(body["starterPlaylists"], [])
        self.assertEqual((u["displayName"], u["hasPassword"], u["google"]), ("Bone Lover", False, {"email": "bone.lover@gmail.com"}))
        user = get_user_model().objects.get(pk=u["id"])
        self.assertFalse(LocalPlaylist.objects.filter(user=user).exists())
        self.assertFalse(user.has_usable_password())
        self.assertEqual(GoogleAccount.objects.get(user=user).sub, "111")
        # the token works like a login token
        me = get(self.client, f"{API}/auth/me", body["token"])
        self.assertEqual(me.json()["user"]["id"], u["id"])
        # no verification code email, only the welcome
        self.assertFalse([m for m in mail.outbox if m.subject.startswith("Your Marrow Music code")])

    def test_second_sign_in_same_account(self):
        first = self.google().json()
        r = self.google(claims(email="bone.lover@gmail.com"))
        self.assertEqual(r.status_code, 200)
        self.assertFalse(r.json()["created"])
        self.assertEqual(r.json()["user"]["id"], first["user"]["id"])
        self.assertEqual(r.json()["starterPlaylists"], [])
        self.assertEqual(LocalPlaylist.objects.filter(user_id=first["user"]["id"]).count(), 0)

    def test_found_by_sub_even_if_google_email_changed(self):
        first = self.google().json()
        r = self.google(claims(email="new.address@gmail.com"))
        self.assertEqual(r.json()["user"]["id"], first["user"]["id"])
        self.assertEqual(r.json()["user"]["email"], "bone.lover@gmail.com")  # Marrow's email is never changed
        self.assertEqual(GoogleAccount.objects.get(sub="111").email, "new.address@gmail.com")

    def test_links_unverified_existing_account_and_locks_its_password(self):
        r = post(self.client, f"{API}/auth/signup", {"username": "crypt", "password": PASSWORD, "email": "Bone.Lover@gmail.com"})
        old_token = r.json()["token"]
        uid = r.json()["user"]["id"]
        g = self.google().json()
        self.assertEqual(g["user"]["id"], uid)
        self.assertFalse(g["created"])
        self.assertTrue(g["user"]["emailVerified"])
        self.assertEqual(g["starterPlaylists"], [])
        self.assertFalse(LocalPlaylist.objects.filter(user_id=uid).exists())
        # whoever typed this email never proved it: the old password and tokens stop working
        self.assertEqual(get(self.client, f"{API}/auth/me", old_token).status_code, 401)
        bad = post(self.client, f"{API}/auth/login", {"username": "crypt", "password": PASSWORD})
        self.assertEqual(bad.status_code, 401)
        self.assertEqual(g["user"]["avatar"], "https://lh3.googleusercontent.com/a/pic=s96-c")

    def test_links_verified_existing_account_keeps_password(self):
        r = post(self.client, f"{API}/auth/signup", {"username": "crypt", "password": PASSWORD, "email": "bone.lover@gmail.com"})
        token, uid = r.json()["token"], r.json()["user"]["id"]
        user = get_user_model().objects.get(pk=uid)
        from services import email_verification
        email_verification.mark_verified(user)
        g = self.google().json()
        self.assertEqual(g["user"]["id"], uid)
        self.assertEqual(g["starterPlaylists"], [])
        self.assertEqual(get(self.client, f"{API}/auth/me", token).status_code, 200)
        ok = post(self.client, f"{API}/auth/login", {"username": "crypt", "password": PASSWORD})
        self.assertEqual(ok.status_code, 200)

    def test_account_linked_to_other_google_account(self):
        self.google()
        r = self.google(claims(sub="222"))  # same email, different Google account
        self.assertEqual((r.status_code, r.json()["error"]["code"]), (409, "GOOGLE_ACCOUNT_CONFLICT"))

    def test_unique_usernames(self):
        post(self.client, f"{API}/auth/signup", {"username": "Bone", "password": PASSWORD})
        r = self.google(claims(sub="5", email="a@gmail.com"))
        self.assertEqual(r.json()["user"]["username"], "Bone2")
        r = self.google(claims(sub="6", email="b@gmail.com", given_name="admin", name="admin"))
        self.assertEqual(r.json()["user"]["username"], "b")
        r = self.google(claims(sub="7", email="x.y+z@gmail.com", given_name="", name="Ünïcode Nàme"))
        self.assertEqual(r.json()["user"]["username"], "Unicode.Name")

    def test_unverified_google_email_refused(self):
        r = self.google(claims(email_verified=False))
        self.assertEqual((r.status_code, r.json()["error"]["code"]), (400, "GOOGLE_EMAIL_UNVERIFIED"))
        self.assertFalse(get_user_model().objects.filter(email="bone.lover@gmail.com").exists())

    def test_inactive_account(self):
        u = get_user_model().objects.create_user(email="bone.lover@gmail.com", password=PASSWORD, username="old",
                                                 is_active=False)
        r = self.google()
        self.assertEqual((r.status_code, r.json()["error"]["code"]), (403, "ACCOUNT_DISABLED"))
        self.assertFalse(AuthToken.objects.filter(user=u).exists())

    def test_bad_requests(self):
        r = post(self.client, f"{API}/auth/google", {})
        self.assertEqual((r.status_code, r.json()["error"]["code"]), (400, "BAD_REQUEST"))
        self.assertEqual(get(self.client, f"{API}/auth/google").status_code, 405)
        with mock.patch.object(google_auth, "verify_id_token",
                               side_effect=UpstreamError("GOOGLE_TOKEN_INVALID", "x", source="marrow", status=401)):
            r = post(self.client, f"{API}/auth/google", {"idToken": "nope"})
        self.assertEqual((r.status_code, r.json()["error"]["code"]), (401, "GOOGLE_TOKEN_INVALID"))

    @override_settings(GOOGLE_CLIENT_IDS=[])
    def test_disabled_without_client_ids(self):
        r = self.google()
        self.assertEqual((r.status_code, r.json()["error"]["code"]), (503, "GOOGLE_DISABLED"))
        self.assertFalse(get(self.client, f"{API}/config").json()["googleSignIn"])

    def test_config_flag(self):
        self.assertTrue(get(self.client, f"{API}/config").json()["googleSignIn"])


@override_settings(GOOGLE_CLIENT_IDS=[WEB_ID, ANDROID_ID])
class TokenVerificationTests(TestCase):
    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        cls.other = rsa.generate_private_key(public_exponent=65537, key_size=2048)

    def sign(self, key=None, **over):
        now = int(time.time())
        c = claims(iat=now, exp=now + 3600)
        c.update(over)
        c = {k: v for k, v in c.items() if v is not None}
        return jwt.encode(c, key or self.key, algorithm="RS256", headers={"kid": "k1"})

    def verify(self, token):
        fake = mock.Mock()
        fake.get_signing_key_from_jwt.return_value = SimpleNamespace(key=self.key.public_key())
        with mock.patch.object(google_auth, "_jwks_client", return_value=fake):
            return google_auth.verify_id_token(token)

    def code(self, token):
        with self.assertRaises(UpstreamError) as cm:
            self.verify(token)
        return cm.exception.code

    def test_valid_web_and_android_audiences(self):
        self.assertEqual(self.verify(self.sign())["sub"], "111")
        self.assertEqual(self.verify(self.sign(aud=ANDROID_ID))["sub"], "111")
        self.assertEqual(self.verify(self.sign(iss="accounts.google.com"))["sub"], "111")

    def test_rejections(self):
        now = int(time.time())
        self.assertEqual(self.code(self.sign(aud="someone-else.apps.googleusercontent.com")), "GOOGLE_TOKEN_INVALID")
        self.assertEqual(self.code(self.sign(iss="https://evil.example.com")), "GOOGLE_TOKEN_INVALID")
        self.assertEqual(self.code(self.sign(exp=now - 3600, iat=now - 7200)), "GOOGLE_TOKEN_EXPIRED")
        self.assertEqual(self.code(self.sign(key=self.other)), "GOOGLE_TOKEN_INVALID")  # wrong signature
        self.assertEqual(self.code(self.sign(sub=None)), "GOOGLE_TOKEN_INVALID")
        hs = jwt.encode(claims(iat=now, exp=now + 60), "secret", algorithm="HS256")
        self.assertEqual(self.code(hs), "GOOGLE_TOKEN_INVALID")  # only RS256

    def test_end_to_end_with_signed_token(self):
        fake = mock.Mock()
        fake.get_signing_key_from_jwt.return_value = SimpleNamespace(key=self.key.public_key())
        with mock.patch.object(google_auth, "_jwks_client", return_value=fake):
            r = post(self.client, f"{API}/auth/google", {"idToken": self.sign()})
        self.assertEqual(r.status_code, 201)
        self.assertTrue(r.json()["user"]["emailVerified"])
