"""Request gates for /api/v1.

- `@with_user`: `Authorization: Token <token>` -> `request.marrow_user`. No header: the "guest" user when
  settings.ALLOW_GUEST is on, else 401 AUTH_REQUIRED. A header with an unknown token is always 401 INVALID_TOKEN.
- `@youtube_pipeline`: 503 PIPELINE_DISABLED when settings.YOUTUBE_PIPELINE is off (hosted server: YouTube
  blocks cloud IPs, so the app talks to YouTube Music itself).
"""

import functools

from django.conf import settings

from services import auth_service

from .errors import error


def bearer_token(request) -> str | None:
    """The raw token from `Authorization: Token <t>`, "" for a malformed header, None when there is none."""
    header = request.headers.get("Authorization", "")
    if not header:
        return None
    scheme, _, raw = header.partition(" ")
    return raw.strip() if scheme.lower() == "token" and raw.strip() else ""


def with_user(view):
    @functools.wraps(view)
    def wrapper(request, *args, **kwargs):
        raw = bearer_token(request)
        if raw is None:
            if not settings.ALLOW_GUEST:
                return error("AUTH_REQUIRED", "Log in to Marrow first (Authorization: Token <token>)", 401)
            user = auth_service.guest_user()
        else:
            user = auth_service.user_for_token(raw)
            if user is None:
                return error("INVALID_TOKEN", "Your session has expired, log in again", 401)
        request.marrow_user = user
        reset = auth_service.current_user_id.set(user.id)
        try:
            return view(request, *args, **kwargs)
        finally:
            auth_service.current_user_id.reset(reset)

    return wrapper


def staff_only(view):
    """Marrow admins only (Django is_staff): like @with_user, then 403 FORBIDDEN for everyone else (the guest
    user too, even when ALLOW_GUEST is on)."""

    @functools.wraps(view)
    def gate(request, *args, **kwargs):
        if not request.marrow_user.is_staff or request.marrow_user.username.lower() == auth_service.GUEST_USERNAME:
            return error("FORBIDDEN", "Only Marrow admins can open this", 403)
        return view(request, *args, **kwargs)

    return with_user(gate)


def public_reads(view):
    """GET works without a login (public data: lyrics, SponsorBlock, dislikes), so website visitors who never log
    in still get them on the hosted server (ALLOW_GUEST off). Other methods behave like @with_user."""
    authed = with_user(view)

    @functools.wraps(view)
    def wrapper(request, *args, **kwargs):
        if request.method == "GET" and bearer_token(request) is None:
            request.marrow_user = None
            return view(request, *args, **kwargs)
        return authed(request, *args, **kwargs)

    return wrapper


def youtube_pipeline(view):
    @functools.wraps(view)
    def wrapper(request, *args, **kwargs):
        if not settings.YOUTUBE_PIPELINE:
            return error("PIPELINE_DISABLED",
                         "This server does not talk to YouTube; the app fetches YouTube Music itself", 503, "server")
        return view(request, *args, **kwargs)

    return wrapper
