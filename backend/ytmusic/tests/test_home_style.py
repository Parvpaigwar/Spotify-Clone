"""Home style preference ("homeStyle": "classic" | "bubbles", frontend browse/bubbles/home-style.service.ts)."""

import json

from django.test import TestCase, override_settings

from .test_accounts import PASSWORD, post

API = "/api/v1"


@override_settings(ALLOW_GUEST=True)
class HomeStylePreferenceTests(TestCase):
    def patch(self, body, token=None):
        extra = {"HTTP_AUTHORIZATION": f"Token {token}"} if token else {}
        return self.client.patch(f"{API}/me/preferences", json.dumps(body), content_type="application/json", **extra)

    def test_home_style_round_trip_per_user(self):
        a = post(self.client, f"{API}/auth/signup", {"username": "bubbly", "password": PASSWORD}).json()["token"]
        b = post(self.client, f"{API}/auth/signup", {"username": "classic", "password": PASSWORD}).json()["token"]
        r = self.patch({"homeStyle": "bubbles"}, a)
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.json()["preferences"]["homeStyle"], "bubbles")
        got = self.client.get(f"{API}/me/preferences", HTTP_AUTHORIZATION=f"Token {a}").json()["preferences"]
        self.assertEqual(got["homeStyle"], "bubbles")
        # another listener is untouched
        other = self.client.get(f"{API}/me/preferences", HTTP_AUTHORIZATION=f"Token {b}").json()["preferences"]
        self.assertNotIn("homeStyle", other)
        # back to classic
        self.assertEqual(self.patch({"homeStyle": "classic"}, a).json()["preferences"]["homeStyle"], "classic")

    def test_guest_can_save_it(self):
        self.assertEqual(self.patch({"homeStyle": "bubbles"}).status_code, 200)
        self.assertEqual(self.client.get(f"{API}/me/preferences").json()["preferences"]["homeStyle"], "bubbles")
