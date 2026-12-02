from rest_framework.test import APITestCase

from social.models import Notification

from .models import Follow, User

PASSWORD = "bones-and-beats-42"


def make_user(username, **extra):
    return User.objects.create_user(email=f"{username}@example.com", username=username, password=PASSWORD, **extra)


def auth(client, user):
    client.force_authenticate(user)


class AuthTests(APITestCase):
    def test_signup_returns_user_and_tokens(self):
        r = self.client.post("/api/auth/signup/", {"email": "Bone@Example.com", "username": "bone", "password": PASSWORD}, format="json")
        self.assertEqual(r.status_code, 201, r.data)
        self.assertEqual(r.data["user"]["email"], "bone@example.com")
        self.assertIn("access", r.data)
        self.assertIn("refresh", r.data)

    def test_signup_validation(self):
        make_user("taken")
        r = self.client.post("/api/auth/signup/", {"email": "TAKEN@example.com", "username": "Taken", "password": "123"}, format="json")
        self.assertEqual(r.status_code, 400)
        self.assertIn("email", r.data)
        self.assertIn("username", r.data)
        self.assertIn("password", r.data)

    def test_login_with_email_or_username(self):
        make_user("skully")
        for login in ("skully@example.com", "SKULLY"):
            r = self.client.post("/api/auth/login/", {"login": login, "password": PASSWORD}, format="json")
            self.assertEqual(r.status_code, 200, r.data)
            self.assertIn("access", r.data)
        r = self.client.post("/api/auth/login/", {"username": "skully", "password": "nope"}, format="json")
        self.assertEqual(r.status_code, 400)

    def test_me_requires_auth_and_can_be_patched_with_jwt(self):
        self.assertEqual(self.client.get("/api/auth/me/").status_code, 401)
        make_user("ghost")
        tokens = self.client.post("/api/auth/login/", {"login": "ghost", "password": PASSWORD}, format="json").data
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {tokens['access']}")
        r = self.client.get("/api/auth/me/")
        self.assertEqual(r.data["username"], "ghost")
        r = self.client.patch("/api/auth/me/", {"display_name": "Ghost", "bio": "boo"}, format="json")
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.data["display_name"], "Ghost")

    def test_refresh_logout_blacklists(self):
        make_user("rib")
        tokens = self.client.post("/api/auth/login/", {"login": "rib", "password": PASSWORD}, format="json").data
        r = self.client.post("/api/auth/token/refresh/", {"refresh": tokens["refresh"]}, format="json")
        self.assertEqual(r.status_code, 200)
        refresh = r.data["refresh"]  # rotated
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {r.data['access']}")
        self.assertEqual(self.client.post("/api/auth/logout/", {"refresh": refresh}, format="json").status_code, 205)
        self.assertEqual(self.client.post("/api/auth/token/refresh/", {"refresh": refresh}, format="json").status_code, 401)

    def test_change_password(self):
        user = make_user("femur")
        auth(self.client, user)
        r = self.client.post("/api/auth/change-password/", {"old_password": "wrong", "new_password": "new-bones-99x"}, format="json")
        self.assertEqual(r.status_code, 400)
        r = self.client.post("/api/auth/change-password/", {"old_password": PASSWORD, "new_password": "new-bones-99x"}, format="json")
        self.assertEqual(r.status_code, 200)
        user.refresh_from_db()
        self.assertTrue(user.check_password("new-bones-99x"))
        r = self.client.post("/api/auth/change-password/", {"old_password": "new-bones-99x", "new_password": "12345"}, format="json")
        self.assertEqual(r.status_code, 400)
        self.assertEqual([str(m) for m in r.data["new_password"]], ["Password must be at least 6 characters"])
        r = self.client.post("/api/auth/change-password/", {"old_password": "new-bones-99x", "new_password": "123456"}, format="json")
        self.assertEqual(r.status_code, 200)

    def test_password_rule_is_only_six_characters(self):
        for i, pw in enumerate(["123456", "abcdef", "femur1", "password"]):
            r = self.client.post("/api/auth/signup/", {"email": f"p{i}@example.com", "username": "femur1" if i == 2 else f"p{i}",
                                                       "password": pw}, format="json")
            self.assertEqual(r.status_code, 201, (pw, r.data))
        r = self.client.post("/api/auth/signup/", {"email": "short@example.com", "username": "short", "password": "abcde"}, format="json")
        self.assertEqual(r.status_code, 400)
        self.assertEqual([str(m) for m in r.data["password"]], ["Password must be at least 6 characters"])

    def test_health(self):
        r = self.client.get("/api/health/")
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.data["status"], "ok")


class FollowTests(APITestCase):
    def setUp(self):
        self.a = make_user("alice")
        self.b = make_user("bob", display_name="Bobby")
        auth(self.client, self.a)

    def test_search_and_profile(self):
        r = self.client.get("/api/users/?search=bob")
        self.assertEqual([u["username"] for u in r.data["results"]], ["bob"])
        self.assertEqual(self.client.get("/api/users/bob/").data["display_name"], "Bobby")

    def test_follow_unfollow_notifies(self):
        r = self.client.post("/api/users/bob/follow/")
        self.assertEqual(r.status_code, 201)
        self.assertTrue(r.data["is_following"])
        self.assertEqual(self.client.post("/api/users/bob/follow/").status_code, 200)  # idempotent
        self.assertEqual(Notification.objects.filter(recipient=self.b, kind="followed").count(), 1)
        self.assertEqual(self.client.get("/api/users/bob/followers/").data["results"][0]["username"], "alice")
        self.assertEqual(self.client.get("/api/users/alice/following/").data["results"][0]["username"], "bob")
        self.assertEqual(self.client.delete("/api/users/bob/follow/").status_code, 204)
        self.assertFalse(Follow.objects.exists())

    def test_cannot_follow_self(self):
        self.assertEqual(self.client.post("/api/users/alice/follow/").status_code, 400)
