""""Continue with Google": sign in / sign up with a Google ID token (POST /api/v1/auth/google {idToken}).

Why: verification emails often land in spam. A Google account's email is already verified by Google, so a Google
user skips the 6-digit code and gets the starter playlists right away (email_verification.mark_verified).

Where the token comes from:
- Website: Google Identity Services (accounts.google.com/gsi/client), the official button -> a JWT for the Web
  client id.
- Android app: Credential Manager "Sign in with Google" (local plugin MarrowGoogle) with serverClientId = the Web
  client id, so the token's `aud` is the Web client id there too (`azp` = the Android client id).

Verification (no extra library: PyJWT + cryptography are already installed): the signature against Google's public
keys (JWKS, cached by PyJWKClient), RS256 only, `aud` in settings.GOOGLE_CLIENT_IDS, `iss` = accounts.google.com,
`exp` / `iat` (60 s leeway), a `sub`, and `email_verified` true.

Which Marrow account:
1. the one already linked to this Google `sub` (accounts.GoogleAccount);
2. else the account with the same email (Google verified that this person owns it). If that account had NOT
   verified its email yet, whoever made it never proved the address: its password is made unusable and its tokens
   revoked (else someone could sign up with another person's email, wait, and share their account); the owner logs
   in with Google from then on (or sets a password later). A verified account keeps its password;
3. else a new account: username from the Google name / email (made unique), unusable password, avatar = the Google
   picture URL.
Every path marks the email verified (once) and gives the starter playlists once ever.
"""

import logging
import re
import unicodedata

import jwt
from django.conf import settings
from django.contrib.auth import get_user_model
from django.db import IntegrityError, transaction
from django.utils import timezone

from accounts.models import GoogleAccount
from domain.interfaces import UpstreamError
from ytmusic.models import AuthToken

from . import auth_service, email_verification

log = logging.getLogger("perf")

JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs"
ISSUERS = ("accounts.google.com", "https://accounts.google.com")
_jwks = None


def _bad(code: str, message: str, status: int = 400) -> UpstreamError:
    return UpstreamError(code, message, status=status, source="marrow")


def _jwks_client() -> jwt.PyJWKClient:
    global _jwks
    if _jwks is None:
        _jwks = jwt.PyJWKClient(JWKS_URL, cache_jwk_set=True, lifespan=3600, timeout=10)
    return _jwks


def verify_id_token(id_token: str) -> dict:
    """-> the token's claims, or UpstreamError. Tests replace this function."""
    audiences = list(settings.GOOGLE_CLIENT_IDS)
    try:
        key = _jwks_client().get_signing_key_from_jwt(id_token).key
    except jwt.PyJWKClientConnectionError:
        raise _bad("GOOGLE_UNREACHABLE", "Google could not be reached, try again", 502) from None
    except (jwt.PyJWKClientError, jwt.InvalidTokenError):
        raise _bad("GOOGLE_TOKEN_INVALID", "That Google sign-in is not valid, try again", 401) from None
    try:
        claims = jwt.decode(id_token, key, algorithms=["RS256"], audience=audiences, leeway=60,
                            options={"require": ["exp", "iat", "iss", "aud", "sub"]})
    except jwt.ExpiredSignatureError:
        raise _bad("GOOGLE_TOKEN_EXPIRED", "That Google sign-in expired, try again", 401) from None
    except jwt.InvalidTokenError:
        raise _bad("GOOGLE_TOKEN_INVALID", "That Google sign-in is not valid, try again", 401) from None
    if claims.get("iss") not in ISSUERS:
        raise _bad("GOOGLE_TOKEN_INVALID", "That Google sign-in is not valid, try again", 401)
    return claims


def _verified_email(claims: dict) -> str:
    email = str(claims.get("email") or "").strip().lower()
    verified = claims.get("email_verified")
    if not email or not (verified is True or str(verified).lower() == "true"):
        raise _bad("GOOGLE_EMAIL_UNVERIFIED", "Your Google account's email is not verified", 400)
    return email


def _username_base(claims: dict, email: str) -> str:
    for raw in (claims.get("given_name"), claims.get("name"), email.split("@")[0]):
        plain = unicodedata.normalize("NFKD", str(raw or "")).encode("ascii", "ignore").decode()  # "Zoë" -> "Zoe"
        base = re.sub(r"[^A-Za-z0-9._-]", "", plain.replace(" ", "."))[:24].strip("._-")
        if base and base.lower() not in auth_service.RESERVED:
            return base
    return "bones"


def unique_username(claims: dict, email: str) -> str:
    User = get_user_model()
    base = _username_base(claims, email)
    name, n = base, 1
    while name.lower() in auth_service.RESERVED or User.objects.filter(username__iexact=name).exists():
        n += 1
        name = f"{base}{n}"[: auth_service.USERNAME_MAX]
    return name


def _picture(claims: dict) -> str:
    pic = str(claims.get("picture") or "")
    return pic if pic.startswith("https://") and len(pic) <= 1000 else ""


def _create(claims: dict, email: str):
    User = get_user_model()
    for _ in range(5):  # a parallel signup may take the same username: try the next one
        try:
            with transaction.atomic():
                user = User.objects.create_user(email=email, password=None, username=unique_username(claims, email))
                user.set_unusable_password()
                user.avatar = _picture(claims)
                user.display_name = str(claims.get("name") or "")[:80]
                user.save(update_fields=["password", "avatar", "display_name"])
                GoogleAccount.objects.create(user=user, sub=claims["sub"], email=email, last_login_at=timezone.now())
                return user
        except IntegrityError:
            if User.objects.filter(email__iexact=email).exists() or GoogleAccount.objects.filter(sub=claims["sub"]).exists():
                raise _bad("GOOGLE_RETRY", "Signing in took two tries at once, try again", 409) from None
    raise _bad("GOOGLE_RETRY", "Could not create the account, try again", 409)


def _link(user, claims: dict, email: str) -> None:
    if GoogleAccount.objects.filter(user=user).exists():
        # this Marrow account is already linked to ANOTHER Google account with the same email (rare: Google reused
        # an address). Don't silently switch it.
        raise _bad("GOOGLE_ACCOUNT_CONFLICT", "This email belongs to a Marrow account linked to another Google account", 409)
    with transaction.atomic():
        if not user.email_verified_at:
            # the address was never proved by whoever made this account: only the Google owner gets in from now on
            user.set_unusable_password()
            user.save(update_fields=["password"])
            AuthToken.objects.filter(user=user).delete()
        if not user.avatar and _picture(claims):
            user.avatar = _picture(claims)
            user.save(update_fields=["avatar"])
        try:
            GoogleAccount.objects.create(user=user, sub=claims["sub"], email=email, last_login_at=timezone.now())
        except IntegrityError:
            raise _bad("GOOGLE_RETRY", "Signing in took two tries at once, try again", 409) from None


def sign_in(id_token: str, user_agent: str = "") -> tuple:
    """-> (user, token, created: bool, starter playlists created now)."""
    if not settings.GOOGLE_CLIENT_IDS:
        raise _bad("GOOGLE_DISABLED", "Google sign-in is not set up on this server", 503)
    id_token = (id_token or "").strip()
    if not id_token or len(id_token) > 8192:
        raise _bad("BAD_REQUEST", "Send {idToken: <Google ID token>}")
    claims = verify_id_token(id_token)
    if not claims.get("sub"):
        raise _bad("GOOGLE_TOKEN_INVALID", "That Google sign-in is not valid, try again", 401)
    claims["sub"] = str(claims["sub"])
    email = _verified_email(claims)
    User = get_user_model()

    created = False
    link = GoogleAccount.objects.select_related("user").filter(sub=claims["sub"]).first()
    if link is not None:
        user = link.user
        GoogleAccount.objects.filter(pk=link.pk).update(email=email, last_login_at=timezone.now())
    else:
        user = User.objects.filter(email__iexact=email).first()
        if user is not None:
            if user.username.lower() == auth_service.GUEST_USERNAME:
                raise _bad("GOOGLE_ACCOUNT_CONFLICT", "That account can't be used", 409)
            _link(user, claims, email)
        else:
            user = _create(claims, email)
            created = True
    if not user.is_active:
        raise _bad("ACCOUNT_DISABLED", "This Marrow account is disabled", 403)

    starters = []
    # Google verified the address: same effects as the emailed code, when it is this account's email
    if (user.email or "").lower() == email and (not user.email_verified_at or not user.starter_playlists_at):
        user, starters = email_verification.mark_verified(user)
    user.last_login = timezone.now()
    user.save(update_fields=["last_login"])
    log.info("google sign-in user=%s created=%s starters=%d", user.pk, created, len(starters))
    return user, auth_service.issue_token(user, user_agent), created, starters
