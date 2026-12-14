"""Marrow accounts: /api/v1/auth/{signup,login,logout,me} and the public /api/v1/config.

Token API called cross-origin (web + Capacitor app), no cookies/sessions involved, so CSRF doesn't apply
(csrf_exempt, like every other POST in /api/v1)."""

import json

from django.conf import settings
from django.http import HttpResponse, JsonResponse
from django.views.decorators.csrf import csrf_exempt
from django.views.decorators.http import require_GET, require_POST

from api.auth import bearer_token, with_user
from api.errors import error, handle_errors
from services import auth_service, email_verification, google_auth


def _body(request) -> dict:
    try:
        data = json.loads(request.body or b"{}")
        return data if isinstance(data, dict) else {}
    except ValueError:
        return {}


def _ua(request) -> str:
    return request.headers.get("User-Agent", "")


@require_GET
def config(request):
    features = dict(settings.FEATURES)
    if not settings.YOUTUBE_PIPELINE:
        features["YOUTUBE"] = False  # YouTube lyrics come from the device
    return JsonResponse({"youtubePipeline": settings.YOUTUBE_PIPELINE, "allowGuest": settings.ALLOW_GUEST,
                         "googleSignIn": bool(settings.GOOGLE_CLIENT_IDS),
                         # hard-update floor for the Android app (env MIN_APP_VERSION, e.g. "1.3.0"; empty = none)
                         "minAppVersion": settings.MIN_APP_VERSION or None, "features": features})


@csrf_exempt
@require_POST
@handle_errors
def signup(request):
    """POST {username, email} (2026-12-03: no password; the code is mandatory, then "Set your password").
    `password` is still accepted for v1.1.0 apps. Same username + same email of a half-finished signup (unverified, no
    password) = 200 {resumed: true}: logged back in and the code sent again. `codeSent` = an email went out now
    (false when the 1-per-minute limit held it back: the code sent a moment ago still works)."""
    b = _body(request)
    user, token, resumed = auth_service.signup(b.get("username", ""), b.get("password") or "", b.get("email") or "",
                                               _ua(request))
    sent = False
    if email_verification.has_real_email(user) and not user.email_verified_at:
        sent = email_verification.send(user, quiet=True)  # signup never fails on the email; "Resend" on the gate
    return JsonResponse({"token": token, "user": auth_service.user_json(user), "resumed": resumed, "codeSent": sent},
                        status=200 if resumed else 201)


@csrf_exempt
@require_POST
@handle_errors
def login(request):
    b = _body(request)
    user, token = auth_service.login(b.get("username", ""), b.get("password", ""), _ua(request))
    return JsonResponse({"token": token, "user": auth_service.user_json(user)})


@csrf_exempt
@require_POST
@handle_errors
def logout(request):
    raw = bearer_token(request)
    if not raw:
        return error("AUTH_REQUIRED", "Send the token to log out (Authorization: Token <token>)", 401)
    auth_service.revoke(raw)
    return HttpResponse(status=204)


@require_GET
@handle_errors
def me(request):
    if not bearer_token(request):
        return error("AUTH_REQUIRED", "Not logged in", 401)
    return _me(request)


@with_user
def _me(request):
    return JsonResponse({"user": auth_service.user_json(request.marrow_user)})


@csrf_exempt
@require_POST
@handle_errors
def set_avatar(request):
    """POST {avatar}: a skull path, a JPEG/PNG/WebP data URL (<= 400 KB) or null to clear. Guest -> 403
    LOGIN_REQUIRED (the frontend then keeps the picture in localStorage only)."""
    return _set_avatar(request)


@with_user
def _set_avatar(request):
    b = _body(request)
    if "avatar" not in b:
        return error("BAD_REQUEST", "Send {avatar: <skull path | data URL | null>}", 400)
    user = auth_service.set_avatar(request.marrow_user, b["avatar"])
    return JsonResponse({"user": auth_service.user_json(user)})


# ---------- Edit profile: display name + password (2026-12-02) ----------
@csrf_exempt
@handle_errors
def profile(request):
    """PATCH / POST {displayName}: the shown name ("" / null = the username). -> {user}. Guest -> 403."""
    if request.method not in ("PATCH", "POST"):
        return error("METHOD_NOT_ALLOWED", "Use PATCH", 405)
    if not bearer_token(request):
        return error("AUTH_REQUIRED", "Log in to Marrow first", 401)
    return _profile(request)


@with_user
def _profile(request):
    b = _body(request)
    if "displayName" not in b:
        return error("BAD_REQUEST", "Send {displayName}", 400)
    user = auth_service.set_display_name(request.marrow_user, b["displayName"])
    return JsonResponse({"user": auth_service.user_json(user)})


@csrf_exempt
@require_POST
@handle_errors
def password(request):
    """POST {current, password}: change the password (`current` not needed when the account has none: Google-only).
    Other devices are signed out; this one stays logged in. -> {user}."""
    if not bearer_token(request):
        return error("AUTH_REQUIRED", "Log in to Marrow first", 401)
    return _password(request)


@with_user
def _password(request):
    b = _body(request)
    user = auth_service.change_password(request.marrow_user, b.get("current"), b.get("password"), bearer_token(request) or "")
    return JsonResponse({"user": auth_service.user_json(user)})


# ---------- email verification (services/email_verification.py) ----------
@csrf_exempt
@require_POST
@handle_errors
def set_email(request):
    if not bearer_token(request):
        return error("AUTH_REQUIRED", "Log in to Marrow first", 401)
    return _set_email(request)


@with_user
def _set_email(request):
    user = email_verification.set_email(request.marrow_user, _body(request).get("email") or "")
    return JsonResponse({"user": auth_service.user_json(user)})


@csrf_exempt
@require_POST
@handle_errors
def verify_resend(request):
    if not bearer_token(request):
        return error("AUTH_REQUIRED", "Log in to Marrow first", 401)
    return _verify_resend(request)


@with_user
def _verify_resend(request):
    email_verification.send(request.marrow_user)
    return JsonResponse({"sent": True, "retryAfter": email_verification.RESEND_SECONDS})


@csrf_exempt
@require_POST
@handle_errors
def verify(request):
    """No login needed: the link may be opened on another device. The signed token names the user."""
    return _verified(email_verification.verify(str(_body(request).get("token") or "")))


def _verified(user) -> JsonResponse:
    # `starterPlaylists` stays (always empty since 2026-12-02: no starter playlists any more) for older app versions
    return JsonResponse({"user": auth_service.user_json(user), "starterPlaylists": []})


@csrf_exempt
@require_POST
@handle_errors
def verify_code(request):
    """The 6-digit code from the email, for the logged-in user (same answer as auth/verify)."""
    if not bearer_token(request):
        return error("AUTH_REQUIRED", "Log in to Marrow first", 401)
    return _verify_code(request)


@with_user
def _verify_code(request):
    return _verified(email_verification.verify_code(request.marrow_user, _body(request).get("code")))


# ---------- Continue with Google (services/google_auth.py) ----------
@csrf_exempt
@require_POST
@handle_errors
def google(request):
    """POST {idToken}: a Google ID token (website: Google Identity Services; Android app: Credential Manager).
    -> the same JSON as auth/login + `created` (new Marrow account) + `starterPlaylists` (always [] since 2026-12-02)."""
    user, token, created = google_auth.sign_in(str(_body(request).get("idToken") or ""), _ua(request))
    return JsonResponse({"token": token, "user": auth_service.user_json(user), "created": created,
                         "starterPlaylists": []},
                        status=201 if created else 200)
