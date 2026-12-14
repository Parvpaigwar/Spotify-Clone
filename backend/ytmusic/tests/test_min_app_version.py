from django.test import TestCase, override_settings


class MinAppVersionConfigTests(TestCase):
    """GET config carries the hard-update floor from env MIN_APP_VERSION (empty = none)."""

    @override_settings(MIN_APP_VERSION="")
    def test_no_floor(self):
        data = self.client.get("/api/v1/config").json()
        self.assertIsNone(data["minAppVersion"])

    @override_settings(MIN_APP_VERSION="1.3.0")
    def test_floor(self):
        data = self.client.get("/api/v1/config").json()
        self.assertEqual(data["minAppVersion"], "1.3.0")
