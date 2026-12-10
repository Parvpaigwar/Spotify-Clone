"""Equalizer settings in the preferences (key "eq", frontend playback/equalizer/eq-model.ts sanitizes the shape).
2026-12-10: the object grew a left / right balance ({"balance": {"left": 0..150, "right": 0..150}}); the server
stores it as is (no shape check, only the 64 KB limit), so older and newer app versions can both save."""

import json

from django.test import TestCase, override_settings

from .test_accounts import PASSWORD, post

API = "/api/v1"

EQ = {
    "v": 1, "on": True, "eqOn": True, "bands": 10, "gains": [5, 4, 3, 1, -1, -1, 1, 3, 4, 4.5], "preset": "rock",
    "bassOn": False, "bass": 40, "virtOn": False, "virt": 40, "boostOn": False, "boost": 30,
    "limiter": {"on": True, "threshold": -3, "ratio": 12, "attack": 3, "release": 250, "postGain": 0},
    "custom": [{"id": "u:abc", "name": "Night bus", "bands": 10, "gains": [0] * 10, "bass": 40, "virt": 40}],
    "auto": {"on": False, "external": "", "builtin": ""},
    "balance": {"left": 65, "right": 120},
}


@override_settings(ALLOW_GUEST=True)
class EqPreferenceTests(TestCase):
    def patch(self, body, token):
        return self.client.patch(f"{API}/me/preferences", json.dumps(body), content_type="application/json", HTTP_AUTHORIZATION=f"Token {token}")

    def test_eq_with_balance_round_trip_per_user(self):
        a = post(self.client, f"{API}/auth/signup", {"username": "lefty", "password": PASSWORD}).json()["token"]
        b = post(self.client, f"{API}/auth/signup", {"username": "righty", "password": PASSWORD}).json()["token"]
        r = self.patch({"eq": EQ}, a)
        self.assertEqual(r.status_code, 200)
        got = self.client.get(f"{API}/me/preferences", HTTP_AUTHORIZATION=f"Token {a}").json()["preferences"]["eq"]
        self.assertEqual(got["balance"], {"left": 65, "right": 120})
        self.assertEqual(got["custom"][0]["name"], "Night bus")
        other = self.client.get(f"{API}/me/preferences", HTTP_AUTHORIZATION=f"Token {b}").json()["preferences"]
        self.assertNotIn("eq", other)

    def test_older_shape_without_balance_still_saves(self):
        a = post(self.client, f"{API}/auth/signup", {"username": "oldapp", "password": PASSWORD}).json()["token"]
        old = {k: v for k, v in EQ.items() if k != "balance"}
        self.assertEqual(self.patch({"eq": old}, a).status_code, 200)
        self.assertEqual(self.patch({"eq": None}, a).json()["preferences"]["eq"], None)
