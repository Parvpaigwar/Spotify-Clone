"""Email verification for Marrow accounts.

- Code (main path since 2026-11-29): every verification email carries a random 6-digit code (secrets.randbelow),
  valid for 10 minutes. Only an HMAC-SHA256 of it (key = SECRET_KEY, bound to the user id + email) is stored, in
  ytmusic.EmailCode (one row per user, replaced on every send; a DB row, not the cache, so a Fly restart keeps it).
  POST auth/verify-code {code} (logged in) checks it: max 5 wrong attempts per code, then it is dead and the user
  must send a new one. Same effects as the link.
- Token (fallback, still in every email as "or verify with this link"): django.core.signing.TimestampSigner with its own salt (single purpose: a token signed for anything else
  fails), carrying {user id, email}; valid for 3 days. Changing the email makes older links useless.
- Link: settings.FRONTEND_URL + "/?verify=<token>"; the frontend calls POST auth/verify with it.
- Sending: Django's email backend (console locally = printed in the runserver log; SMTP from env on Fly).
- Sends are rate-limited to one per minute per user (cache), for both "send again" and email changes.
- Verifying the first time sends the welcome email (once per user, ever). Until 2026-12-02 it also created 3 starter
  playlists; that was removed (user decision; manage.py remove_starter_playlists deletes the old ones).
"""

import hashlib
import hmac
import logging
import secrets
from datetime import timedelta

from django.conf import settings
from django.contrib.auth import get_user_model
from django.core import signing
from django.core.cache import cache
from django.core.exceptions import ValidationError
from django.core.validators import validate_email
from django.db import IntegrityError, transaction
from django.db.models import F
from django.utils import timezone

from domain.interfaces import UpstreamError

from ytmusic.models import EmailCode

from . import auth_service, emails

log = logging.getLogger("perf")

SALT = "marrow.accounts.verify-email"
MAX_AGE = timedelta(days=3)
RESEND_SECONDS = 60
CODE_TTL = timedelta(minutes=10)
CODE_MAX_ATTEMPTS = 5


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


def _code_hash(user, email: str, code: str) -> str:
    msg = f"marrow.email-code:{user.pk}:{email.lower()}:{code}".encode()
    return hmac.new(settings.SECRET_KEY.encode(), msg, hashlib.sha256).hexdigest()


def new_code(user) -> str:
    """A fresh 6-digit code for the user's current email; replaces any older code (and its attempts)."""
    code = f"{secrets.randbelow(10 ** 6):06d}"
    EmailCode.objects.update_or_create(user=user, defaults={
        "email": user.email.lower(), "code_hash": _code_hash(user, user.email, code),
        "expires_at": timezone.now() + CODE_TTL, "attempts": 0,
    })
    return code


def _send(user) -> None:
    code = new_code(user)
    emails.send(
        user.email,
        f"Your Marrow Music code: {code[:3]} {code[3:]}",
        "verify",
        preheader=f"Your code is {code}",
        name=user.username,
        code=code,
        minutes=int(CODE_TTL.total_seconds() // 60),
        url=link(make_token(user)),
    )


def send_welcome(user) -> None:
    """After the first verification (quiet: a failed welcome email never breaks verifying)."""
    try:
        emails.send(user.email, "Welcome to the crypt: your Marrow Music account is ready", "welcome",
                    preheader="Your email is verified. Like songs, make playlists, dig in.", name=user.username)
    except Exception as e:
        log.warning("welcome email to user %s failed: %s", user.pk, type(e).__name__)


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


def verify(token: str):
    """-> the verified user. Works without a login: the signed token names the user."""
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
    return _complete(user)


def verify_code(user, code):
    """-> the verified user, for the logged-in user and the 6-digit code from the email."""
    if not has_real_email(user):
        raise _bad("NO_EMAIL", "Add an email address first")
    if user.email_verified_at:
        raise _bad("ALREADY_VERIFIED", "This email is already verified", 409)
    code = "".join(ch for ch in str(code or "") if ch.isdigit())
    row = EmailCode.objects.filter(user=user).first()
    if row is None or row.email != user.email.lower():
        raise _bad("NO_CODE", "No code is waiting for this email, send a new one")
    if row.attempts >= CODE_MAX_ATTEMPTS:
        raise _bad("TOO_MANY_ATTEMPTS", "Too many wrong codes: send a new one", 429)
    if row.expires_at <= timezone.now():
        raise _bad("CODE_EXPIRED", "This code has expired, send a new one")
    # claim one attempt BEFORE comparing, so parallel guesses can never get more than CODE_MAX_ATTEMPTS checks
    if not EmailCode.objects.filter(pk=row.pk, attempts__lt=CODE_MAX_ATTEMPTS).update(attempts=F("attempts") + 1):
        raise _bad("TOO_MANY_ATTEMPTS", "Too many wrong codes: send a new one", 429)
    if len(code) != 6 or not hmac.compare_digest(row.code_hash, _code_hash(user, user.email, code)):
        left = max(0, CODE_MAX_ATTEMPTS - (row.attempts + 1))
        if left == 0:
            raise UpstreamError("TOO_MANY_ATTEMPTS", "Too many wrong codes: send a new one", source="marrow",
                                status=429, extra={"attemptsLeft": 0})
        raise UpstreamError("CODE_INVALID", f"That code is not right: {left} {'try' if left == 1 else 'tries'} left",
                            source="marrow", status=400, extra={"attemptsLeft": left})
    return _complete(user)


def mark_verified(user):
    """For callers that proved the email another way ("Continue with Google": Google verified it; an admin's
    Verified toggle, services/admin_service.set_verified)."""
    return _complete(user)


def _complete(user):
    """Mark verified + the welcome email the first time ever. Shared by link, code and Google. No playlists any more:
    the 3 starter playlists were removed on 2026-12-02 (user decision). `User.starter_playlists_at` is kept as the
    "first verification done / welcome sent" mark (one conditional UPDATE, so two parallel verifications send one)."""
    EmailCode.objects.filter(user=user).delete()
    with transaction.atomic():
        if not user.email_verified_at:
            user.email_verified_at = timezone.now()
            user.save(update_fields=["email_verified_at"])
        # no welcome without a real address (an admin can verify an account that never gave one)
        first = has_real_email(user) and get_user_model().objects.filter(
            pk=user.pk, starter_playlists_at__isnull=True).update(starter_playlists_at=timezone.now())
    if first:  # first verification: the welcome email (after the transaction, so it never rolls it back)
        send_welcome(user)
    return user
