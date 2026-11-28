"""Signed-in YouTube session (Phase 8): the user pastes their own music.youtube.com cookie string.
Stored Fernet-encrypted per Marrow user; turned into a cookie-aware InnerTubeClient for that user's requests
(the user comes from auth_service.current_user_id, set by api.auth.with_user)."""

import base64
import hashlib

from cryptography.fernet import Fernet, InvalidToken
from django.conf import settings
from django.core.cache import cache

from domain.interfaces import UpstreamError
from providers.youtube import parsers
from providers.youtube.innertube import InnerTubeClient
from ytmusic.models import ProviderAccount

from .auth_service import current_user_id


def _cache_key(user_id) -> str:
    return f"yt:cookie:{user_id}"


def _fernet() -> Fernet:
    key = settings.ACCOUNT_ENCRYPTION_KEY
    if not key:
        key = base64.urlsafe_b64encode(hashlib.sha256(("marrow-accounts:" + settings.SECRET_KEY).encode()).digest())
    return Fernet(key)


def youtube_cookie() -> str | None:
    user_id = current_user_id.get()
    if user_id is None:
        return None
    cached = cache.get(_cache_key(user_id))
    if cached is not None:
        return cached or None
    acc = ProviderAccount.objects.filter(user_id=user_id, provider="YOUTUBE").first()
    cookie = ""
    if acc:
        try:
            cookie = _fernet().decrypt(bytes(acc.secret_encrypted)).decode()
        except InvalidToken:
            cookie = ""
    cache.set(_cache_key(user_id), cookie, 300)
    return cookie or None


def innertube() -> InnerTubeClient:
    return InnerTubeClient(cookie=youtube_cookie())


def status(user) -> dict:
    acc = ProviderAccount.objects.filter(user=user, provider="YOUTUBE").first()
    return {"signedIn": bool(acc), "name": acc.display_name if acc else None}


def sign_in(user, cookie: str) -> dict:
    cookie = (cookie or "").strip()
    if "SAPISID=" not in cookie and "__Secure-3PAPISID=" not in cookie:
        raise UpstreamError("NOT_SIGNED_IN", "That cookie has no SAPISID: copy the whole Cookie header from music.youtube.com", status=400)
    client = InnerTubeClient(cookie=cookie)
    data = client.account_menu()
    name = ""
    header = parsers.find_all(data, "activeAccountHeaderRenderer")
    if header:
        name = parsers.runs_text(header[0].get("accountName"))
    if not name:
        raise UpstreamError("NOT_SIGNED_IN", "YouTube did not accept that cookie (signed out or expired)", status=400)
    ProviderAccount.objects.update_or_create(
        user=user, provider="YOUTUBE", defaults={"secret_encrypted": _fernet().encrypt(cookie.encode()), "display_name": name}
    )
    cache.delete(_cache_key(user.id))  # catalog caches are keyed by signed-in state, so the personal Home loads next
    return {"signedIn": True, "name": name}


def sign_out(user):
    ProviderAccount.objects.filter(user=user, provider="YOUTUBE").delete()
    cache.delete(_cache_key(user.id))
