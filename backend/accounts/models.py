from django.contrib.auth.models import AbstractUser, UserManager as DjangoUserManager
from django.db import models
from django.db.models import F, Q


class UserManager(DjangoUserManager):
    """Users log in with their email; username is the public handle."""

    def _create_user(self, username, email, password, **extra_fields):
        if not email:
            raise ValueError("Users must have an email address.")
        if not username:
            raise ValueError("Users must have a username.")
        return super()._create_user(username, self.normalize_email(email).lower(), password, **extra_fields)

    def create_user(self, email=None, password=None, username=None, **extra_fields):
        extra_fields.setdefault("is_staff", False)
        extra_fields.setdefault("is_superuser", False)
        return self._create_user(username, email, password, **extra_fields)

    def create_superuser(self, email=None, password=None, username=None, **extra_fields):
        extra_fields.setdefault("is_staff", True)
        extra_fields.setdefault("is_superuser", True)
        return self._create_user(username, email, password, **extra_fields)


class User(AbstractUser):
    email = models.EmailField(unique=True)
    display_name = models.CharField(max_length=80, blank=True)
    avatar_url = models.URLField(max_length=500, blank=True)
    bio = models.CharField(max_length=300, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    # Email verification (services/email_verification.py): set when the link in the email is opened; cleared again
    # when the email changes. `starter_playlists_at`: first verification done = welcome email sent (once, ever; until
    # 2026-12-02 it also marked the 3 starter playlists, which are gone).
    email_verified_at = models.DateTimeField(null=True, blank=True)
    starter_playlists_at = models.DateTimeField(null=True, blank=True)
    # Profile picture (services/auth_service.set_avatar): "" = none (the frontend shows the initial), a skull path
    # from common/skulls.py, a Cloudinary URL of the uploaded picture (marrow/avatars/<id>, common.media_store) or, when
    # Cloudinary is not configured, the uploaded JPEG/PNG/WebP data URL <= 400 KB. Validated like playlist covers.
    avatar = models.TextField(blank=True, default="")

    USERNAME_FIELD = "email"
    REQUIRED_FIELDS = ["username"]

    objects = UserManager()

    class Meta:
        ordering = ["username"]

    def __str__(self):
        return self.username

    @property
    def name(self):
        return self.display_name or self.username


class Follow(models.Model):
    follower = models.ForeignKey(User, on_delete=models.CASCADE, related_name="following_set")
    following = models.ForeignKey(User, on_delete=models.CASCADE, related_name="follower_set")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-created_at"]
        constraints = [
            models.UniqueConstraint(fields=["follower", "following"], name="unique_follow"),
            models.CheckConstraint(condition=~Q(follower=F("following")), name="no_self_follow"),
        ]

    def __str__(self):
        return f"{self.follower} -> {self.following}"


class GoogleAccount(models.Model):
    """"Continue with Google" (services/google_auth.py): the Google account (`sub`, Google's stable user id) linked
    to a Marrow user. One Google account per Marrow user and vice versa. `email` = the Google email at the last
    sign-in (for the record; the Marrow account's own email is never changed by it)."""

    user = models.OneToOneField(User, on_delete=models.CASCADE, related_name="google_account")
    sub = models.CharField(max_length=255, unique=True)
    email = models.EmailField(blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    last_login_at = models.DateTimeField(null=True, blank=True)

    def __str__(self):
        return f"{self.user} <google {self.sub}>"
