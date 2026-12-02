"""Edit profile (auth/profile, auth/password) and `manage.py remove_starter_playlists` (2026-12-02)."""

import io
import json
from datetime import timedelta

from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.test import TestCase, override_settings
from django.utils import timezone

from accounts.models import GoogleAccount
from services import library_service
from ytmusic.models import LocalPlaylist

from .test_accounts import PASSWORD, get, post

API = "/api/v1"


def patch(client, path, data, token=None):
    extra = {"HTTP_AUTHORIZATION": f"Token {token}"} if token else {}
    return client.patch(path, json.dumps(data), content_type="application/json", **extra)


@override_settings(ALLOW_GUEST=False)
class ProfileEditTests(TestCase):
    def signup(self, name="bones"):
        r = post(self.client, f"{API}/auth/signup", {"username": name, "password": PASSWORD})
        return r.json()["token"], r.json()["user"]["id"]

    def test_display_name(self):
        token, _ = self.signup()
        r = patch(self.client, f"{API}/auth/profile", {"displayName": "  Skull   Rider  "}, token)
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.json()["user"]["displayName"], "Skull Rider")
        self.assertEqual(get(self.client, f"{API}/auth/me", token).json()["user"]["displayName"], "Skull Rider")
        # POST works too; "" / null clears it
        r = post(self.client, f"{API}/auth/profile", {"displayName": None}, token)
        self.assertEqual(r.json()["user"]["displayName"], "")
        # validation
        r = patch(self.client, f"{API}/auth/profile", {"displayName": "x" * 41}, token)
        self.assertEqual((r.status_code, r.json()["error"]["code"]), (400, "INVALID_NAME"))
        r = patch(self.client, f"{API}/auth/profile", {"displayName": "bad‮name"}, token)
        self.assertEqual(r.json()["error"]["code"], "INVALID_NAME")
        r = patch(self.client, f"{API}/auth/profile", {"displayName": 5}, token)
        self.assertEqual(r.json()["error"]["code"], "BAD_REQUEST")
        r = patch(self.client, f"{API}/auth/profile", {}, token)
        self.assertEqual(r.json()["error"]["code"], "BAD_REQUEST")
        self.assertEqual(patch(self.client, f"{API}/auth/profile", {"displayName": "x"}).status_code, 401)
        self.assertEqual(get(self.client, f"{API}/auth/profile", token).status_code, 405)

    @override_settings(ALLOW_GUEST=True)
    def test_guest_cannot(self):
        from services.auth_service import guest_user, issue_token
        token = issue_token(guest_user())
        r = patch(self.client, f"{API}/auth/profile", {"displayName": "Ghost"}, token)
        self.assertEqual((r.status_code, r.json()["error"]["code"]), (403, "LOGIN_REQUIRED"))
        r = post(self.client, f"{API}/auth/password", {"current": "", "password": "abcdef"}, token)
        self.assertEqual(r.status_code, 403)

    def test_change_password(self):
        token, _ = self.signup()
        other = post(self.client, f"{API}/auth/login", {"username": "bones", "password": PASSWORD}).json()["token"]
        r = post(self.client, f"{API}/auth/password", {"current": "wrong!", "password": "abcdef"}, token)
        self.assertEqual((r.status_code, r.json()["error"]["code"]), (400, "WRONG_PASSWORD"))
        r = post(self.client, f"{API}/auth/password", {"current": PASSWORD, "password": "abcde"}, token)
        self.assertEqual((r.status_code, r.json()["error"]["code"]), (400, "WEAK_PASSWORD"))
        r = post(self.client, f"{API}/auth/password", {"current": PASSWORD, "password": "123456"}, token)  # 6 = enough
        self.assertEqual(r.status_code, 200)
        self.assertTrue(r.json()["user"]["hasPassword"])
        # this device stays logged in, the other one is signed out
        self.assertEqual(get(self.client, f"{API}/auth/me", token).status_code, 200)
        self.assertEqual(get(self.client, f"{API}/auth/me", other).status_code, 401)
        self.assertEqual(post(self.client, f"{API}/auth/login", {"username": "bones", "password": PASSWORD}).status_code, 401)
        self.assertEqual(post(self.client, f"{API}/auth/login", {"username": "bones", "password": "123456"}).status_code, 200)

    def test_google_only_account_sets_a_password(self):
        User = get_user_model()
        user = User.objects.create_user(email="g@gmail.com", password=None, username="gee")
        user.set_unusable_password()
        user.save()
        GoogleAccount.objects.create(user=user, sub="9", email="g@gmail.com")
        from services.auth_service import issue_token
        token = issue_token(user)
        me = get(self.client, f"{API}/auth/me", token).json()["user"]
        self.assertEqual((me["hasPassword"], me["google"]), (False, {"email": "g@gmail.com"}))
        r = post(self.client, f"{API}/auth/password", {"password": "skulls"}, token)
        self.assertEqual(r.status_code, 200)
        self.assertTrue(r.json()["user"]["hasPassword"])
        self.assertEqual(post(self.client, f"{API}/auth/login", {"username": "gee", "password": "skulls"}).status_code, 200)
        # from now on the current password is needed
        r = post(self.client, f"{API}/auth/password", {"password": "skulls2"}, token)
        self.assertEqual(r.json()["error"]["code"], "WRONG_PASSWORD")


class RemoveStarterPlaylistsTests(TestCase):
    def make_user(self, name, given=True):
        u = get_user_model().objects.create_user(email=f"{name}@example.com", password=PASSWORD, username=name)
        if given:
            u.starter_playlists_at = timezone.now()
            u.save(update_fields=["starter_playlists_at"])
        return u

    def starter(self, user, key, title, image, ids):
        p = LocalPlaylist.objects.create(user=user, title=title, image=image, starter_key=key)
        library_service.add_to_playlist(p, [{"videoId": i, "title": i, "artists": [{"name": "Marrow"}]} for i in ids])
        return p

    def run_cmd(self, *args):
        out = io.StringIO()
        call_command("remove_starter_playlists", *args, stdout=out)
        return out.getvalue()

    def test_removes_all_starters_reports_changes_idempotent(self):
        a, b, c = self.make_user("a"), self.make_user("b"), self.make_user("c", given=False)
        self.starter(a, "graveyard-shift", "Graveyard Shift", "/theme/pinkskull.png",
                     ["local:25", "local:30", "local:28", "local:27", "local:12", "local:1"])
        self.starter(a, "bone-lounge", "Night bones", "/theme/walkman.png",  # renamed + a song added
                     ["local:6", "local:13", "local:21", "local:20", "local:10", "local:15", "abcdefghijk"])
        # an old row without starter_key (made before the column), same transaction as starter_playlists_at
        legacy = LocalPlaylist.objects.create(user=b, title="Skeleton Party", image="/theme/boombox.png")
        library_service.add_to_playlist(legacy, [{"videoId": "local:8", "title": "x", "artists": [{"name": "M"}]}])
        own = LocalPlaylist.objects.create(user=a, title="Mine")
        same_title_own = LocalPlaylist.objects.create(user=c, title="Bone Lounge")  # never got starters: kept
        late = LocalPlaylist.objects.create(user=b, title="Graveyard Shift")  # made by hand much later: kept
        LocalPlaylist.objects.filter(pk=late.pk).update(created_at=timezone.now() + timedelta(days=3))

        dry = self.run_cmd("--dry-run")
        self.assertIn("Dry run: 3 starter playlists of 2 users would be deleted (2 changed by their listener)", dry)
        self.assertIn("renamed to 'Night bones'", dry)
        self.assertIn("1 song added", dry)
        self.assertIn("5 songs removed", dry)  # the legacy row has 1 of its 6 songs
        self.assertEqual(LocalPlaylist.objects.count(), 6)

        real = self.run_cmd()
        self.assertIn("3 starter playlists of 2 users deleted (2 changed by their listener)", real)
        self.assertEqual(sorted(LocalPlaylist.objects.values_list("pk", flat=True)), sorted([own.pk, same_title_own.pk, late.pk]))
        self.assertIn("0 starter playlists of 0 users deleted", self.run_cmd())  # idempotent
