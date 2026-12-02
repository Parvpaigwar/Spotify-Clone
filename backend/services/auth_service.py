"""Marrow logins (not YouTube): sign up, log in, opaque API tokens, the guest user.

Tokens: `secrets.token_urlsafe(32)` is given to the client once; only sha256(token) is stored (AuthToken.key_hash),
so a leaked database can't be replayed. The client sends `Authorization: Token <token>`.
The user of the current request is also kept in a context variable so services without a request object
(the signed-in YouTube cookie used by the catalog) can find it.
"""

import contextvars
import hashlib
import secrets
import uuid

from django.contrib.auth import get_user_model
from django.contrib.auth.hashers import make_password
from django.contrib.auth.password_validation import validate_password
from django.core.exceptions import ValidationError
from django.core.validators import validate_email
from django.db import IntegrityError, transaction
from django.utils import timezone

from domain.interfaces import UpstreamError
from ytmusic.models import AuthToken

GUEST_USERNAME = "guest"
GUEST_EMAIL = "guest@guest.marrow.invalid"  # same as ytmusic/migrations/0003
NO_EMAIL_DOMAIN = "@no-email.marrow.invalid"  # accounts.User needs a unique email; signup makes it optional
RESERVED = {GUEST_USERNAME, "admin", "root", "marrow"}
USERNAME_MAX = 30

current_user_id: contextvars.ContextVar = contextvars.ContextVar("marrow_user_id", default=None)


def _bad(code: str, message: str, status: int = 400) -> UpstreamError:
    return UpstreamError(code, message, status=status, source="marrow")


def hash_token(raw: str) -> str:
    return hashlib.sha256(raw.encode()).hexdigest()


def user_json(user) -> dict:
    email = "" if (user.email or "").endswith(NO_EMAIL_DOMAIN) or user.email == GUEST_EMAIL else user.email
    return {"id": user.id, "username": user.username, "email": email,
            "emailVerified": bool(email and getattr(user, "email_verified_at", None)),
            # Marrow admin (is_staff): the frontend shows the Web | App mode switch only to admins (testing both modes)
            "isAdmin": bool(user.is_staff),
            # profile picture: a skull path, a data URL, or null (= show the initial)
            "avatar": getattr(user, "avatar", "") or None}


def set_avatar(user, value):
    """`value` None/"" clears it; else validated exactly like a playlist cover (library_service.clean_image:
    an allowed skull path or a JPEG/PNG/WebP data URL <= 400 KB). The shared guest user can't have one."""
    if user.username.lower() == GUEST_USERNAME:
        raise _bad("LOGIN_REQUIRED", "Log in to keep a profile picture", 403)
    from services.library_service import avatar_prefix, clean_image, release_image, store_image  # local import: library_service imports models of its own

    old = user.avatar or ""
    prefix = avatar_prefix(user.id)
    # an uploaded picture goes to Cloudinary (marrow/avatars/<id>, overwritten on change) when configured
    user.avatar = "" if value is None or value == "" else store_image(clean_image(value), prefix)
    user.save(update_fields=["avatar"])
    release_image(old, user.avatar, prefix)  # removed / replaced by a skull -> the old upload is deleted
    return user


def issue_token(user, user_agent: str = "") -> str:
    raw = secrets.token_urlsafe(32)
    AuthToken.objects.create(user=user, key_hash=hash_token(raw), user_agent=(user_agent or "")[:200])
    return raw


def user_for_token(raw: str):
    if not raw:
        return None
    tok = AuthToken.objects.select_related("user").filter(key_hash=hash_token(raw)).first()
    if tok is None or not tok.user.is_active:
        return None
    now = timezone.now()
    if tok.last_used_at is None or (now - tok.last_used_at).total_seconds() > 300:  # don't write on every request
        AuthToken.objects.filter(pk=tok.pk).update(last_used_at=now)
    return tok.user


def revoke(raw: str) -> None:
    AuthToken.objects.filter(key_hash=hash_token(raw)).delete()


def guest_user():
    User = get_user_model()
    user = User.objects.filter(username__iexact=GUEST_USERNAME).first()
    if user is None:
        try:
            with transaction.atomic():
                user = User.objects.create(username=GUEST_USERNAME, email=GUEST_EMAIL, password=make_password(None))
        except IntegrityError:  # created by a parallel request
            user = User.objects.get(username__iexact=GUEST_USERNAME)
    return user


def signup(username: str, password: str, email: str = "", user_agent: str = "") -> tuple:
    User = get_user_model()
    username = (username or "").strip()
    email = (email or "").strip().lower()
    if not username or not password:
        raise _bad("BAD_REQUEST", "username and password are required")
    if len(username) > USERNAME_MAX or not all(c.isalnum() or c in "._-" for c in username):
        raise _bad("INVALID_USERNAME", f"Usernames are 1-{USERNAME_MAX} letters, digits, '.', '_' or '-'")
    if username.lower() in RESERVED:
        raise _bad("USERNAME_TAKEN", "That username is taken", 409)
    if email:
        try:
            validate_email(email)
        except ValidationError:
            raise _bad("INVALID_EMAIL", "That email address is not valid")
    candidate = User(username=username, email=email)
    try:
        validate_password(password, user=candidate)
    except ValidationError as e:
        raise _bad("WEAK_PASSWORD", " ".join(e.messages))
    if User.objects.filter(username__iexact=username).exists():
        raise _bad("USERNAME_TAKEN", "That username is taken", 409)
    if email and User.objects.filter(email__iexact=email).exists():
        raise _bad("EMAIL_TAKEN", "An account with that email already exists", 409)
    try:
        with transaction.atomic():
            user = User.objects.create_user(
                email=email or f"{uuid.uuid4().hex}{NO_EMAIL_DOMAIN}", password=password, username=username
            )
    except IntegrityError:
        raise _bad("USERNAME_TAKEN", "That username is taken", 409)
    return user, issue_token(user, user_agent)


def login(username: str, password: str, user_agent: str = "") -> tuple:
    """`username` may also be the account's email. Same answer for unknown user and wrong password."""
    User = get_user_model()
    ident = (username or "").strip()
    user = None
    if ident and password:
        user = User.objects.filter(username__iexact=ident).first()
        if user is None and "@" in ident:
            user = User.objects.filter(email__iexact=ident).first()
    if user is None or user.username.lower() == GUEST_USERNAME or not user.is_active or not user.check_password(password):
        raise _bad("INVALID_CREDENTIALS", "Wrong username or password", 401)
    user.last_login = timezone.now()
    user.save(update_fields=["last_login"])
    return user, issue_token(user, user_agent)
