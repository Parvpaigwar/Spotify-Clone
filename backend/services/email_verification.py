"""Email verification for Marrow accounts.

- Token: django.core.signing.TimestampSigner with its own salt (single purpose: a token signed for anything else
  fails), carrying {user id, email}; valid for 3 days. Changing the email makes older links useless.
- Link: settings.FRONTEND_URL + "/?verify=<token>"; the frontend calls POST auth/verify with it.
- Sending: Django's email backend (console locally = printed in the runserver log; SMTP from env on Fly).
- Sends are rate-limited to one per minute per user (cache), for both "send again" and email changes.
- Verifying the first time gives the 3 starter playlists (services/starter_playlists.py, once per user, ever).
"""

import logging
from datetime import timedelta

from django.conf import settings
from django.contrib.auth import get_user_model
from django.core import signing
from django.core.cache import cache
from django.core.exceptions import ValidationError
from django.core.mail import EmailMultiAlternatives
from django.core.validators import validate_email
from django.db import IntegrityError, transaction
from django.utils import timezone
from django.utils.html import escape

from domain.interfaces import UpstreamError

from . import auth_service, starter_playlists

log = logging.getLogger("perf")

SALT = "marrow.accounts.verify-email"
MAX_AGE = timedelta(days=3)
RESEND_SECONDS = 60


def _bad(code: str, message: str, status: int = 400) -> UpstreamError:
    return UpstreamError(code, message, status=status, source="marrow")


def has_real_email(user) -> bool:
    return bool(auth_service.user_json(user)["email"])


def make_token(user) -> str:
    return signing.TimestampSigner(salt=SALT).sign_object({"u": user.pk, "e": user.email.lower()})


def link(token: str) -> str:
    return f"{settings.FRONTEND_URL.rstrip('/')}/?verify={token}"


def _claim_send_slot(user) -> None:
    if not cache.add(f"marrow:verify-mail:{user.pk}", 1, RESEND_SECONDS):
        raise _bad("RATE_LIMITED", "One email per minute: check your inbox (and spam) first", 429)


def _send(user) -> None:
    url = link(make_token(user))
    name = escape(user.username)
    text = (
        f"Hey {user.username},\n\n"
        "Dig up your bones: confirm this email for your Marrow account and three starter playlists "
        "(Graveyard Shift, Bone Lounge, Skeleton Party) rise from the grave in your library.\n\n"
        f"{url}\n\n"
        "The link stays alive for 3 days. Didn't sign up for Marrow? Ignore this and nothing happens.\n\n"
        "Marrow: music you feel in your bones"
    )
    html = (
        '<div style="font-family:system-ui,sans-serif;background:#121212;color:#eee;padding:24px;border-radius:12px;max-width:520px">'
        f'<h2 style="margin:0 0 12px;color:#b98cff">Dig up your bones, {name}</h2>'
        "<p>Confirm this email for your Marrow account and three starter playlists "
        "(<b>Graveyard Shift</b>, <b>Bone Lounge</b>, <b>Skeleton Party</b>) rise from the grave in your library.</p>"
        f'<p style="margin:24px 0"><a href="{escape(url)}" style="background:#b98cff;color:#121212;padding:12px 22px;'
        'border-radius:999px;text-decoration:none;font-weight:700">Verify my email</a></p>'
        "<p style=\"color:#aaa;font-size:13px\">The link stays alive for 3 days. Didn't sign up for Marrow? "
        "Ignore this and nothing happens.</p>"
        '<p style="color:#777;font-size:12px">Marrow: music you feel in your bones</p></div>'
    )
    msg = EmailMultiAlternatives("Dig up your bones: verify your Marrow email", text, settings.DEFAULT_FROM_EMAIL, [user.email])
    msg.attach_alternative(html, "text/html")
    msg.send()


def _deliver(user) -> None:
    try:
        _send(user)
    except Exception as e:  # SMTP down / misconfigured: let the user try again right away
        cache.delete(f"marrow:verify-mail:{user.pk}")
        log.warning("verification email to user %s failed: %s", user.pk, type(e).__name__)
        raise _bad("EMAIL_FAILED", "The email could not be sent, try again later", 502) from None


def send(user, quiet: bool = False) -> bool:
    """Send the verification email (rate-limited). quiet=True (signup): failures are logged, never raised."""
    try:
        if not has_real_email(user):
            raise _bad("NO_EMAIL", "Add an email address first")
        if user.email_verified_at:
            raise _bad("ALREADY_VERIFIED", "This email is already verified", 409)
        _claim_send_slot(user)
        _deliver(user)
        return True
    except UpstreamError:
        if quiet:
            return False
        raise


def set_email(user, email: str):
    """Add or change the account's email: unverified again, and a new verification email goes out."""
    email = (email or "").strip().lower()
    try:
        validate_email(email)
    except ValidationError:
        raise _bad("INVALID_EMAIL", "That email address is not valid") from None
    if email.endswith(auth_service.NO_EMAIL_DOMAIN) or email == auth_service.GUEST_EMAIL:
        raise _bad("INVALID_EMAIL", "That email address is not valid")
    if user.username.lower() == auth_service.GUEST_USERNAME:
        raise _bad("AUTH_REQUIRED", "Log in to Marrow first", 401)
    if email == user.email.lower():
        if not user.email_verified_at:
            send(user)
        return user
    User = get_user_model()
    if User.objects.filter(email__iexact=email).exclude(pk=user.pk).exists():
        raise _bad("EMAIL_TAKEN", "An account with that email already exists", 409)
    _claim_send_slot(user)
    try:
        with transaction.atomic():
            user.email, user.email_verified_at = email, None
            user.save(update_fields=["email", "email_verified_at"])
    except IntegrityError:
        cache.delete(f"marrow:verify-mail:{user.pk}")
        raise _bad("EMAIL_TAKEN", "An account with that email already exists", 409) from None
    try:
        _deliver(user)
    except UpstreamError:
        pass  # the email is saved either way; "Send again" retries
    return user


def verify(token: str) -> tuple:
    """-> (user, starter playlists created now). Works without a login: the signed token names the user."""
    try:
        data = signing.TimestampSigner(salt=SALT).unsign_object(token or "", max_age=MAX_AGE)
    except signing.SignatureExpired:
        raise _bad("TOKEN_EXPIRED", "This link has expired, send a new one from Settings") from None
    except (signing.BadSignature, ValueError, TypeError):
        raise _bad("INVALID_TOKEN", "This verification link is not valid") from None
    if not isinstance(data, dict):
        raise _bad("INVALID_TOKEN", "This verification link is not valid")
    user = get_user_model().objects.filter(pk=data.get("u"), is_active=True).first()
    if user is None or user.email.lower() != str(data.get("e", "")).lower():
        raise _bad("INVALID_TOKEN", "This link is for an older email address, send a new one from Settings")
    with transaction.atomic():
        if not user.email_verified_at:
            user.email_verified_at = timezone.now()
            user.save(update_fields=["email_verified_at"])
        created = starter_playlists.give_once(user)
    return user, created
