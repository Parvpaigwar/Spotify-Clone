"""Per-user preferences: one JSON object, PATCH merges top-level keys (a key set to null is stored as null)."""

import json

from django.db import transaction

from domain.interfaces import UpstreamError
from ytmusic.models import UserPreferences

ALLOWED_KEYS = ("style", "playback", "playlistOrders", "home", "whatsNewSeenAt", "nowPlayingSize", "resume", "appIcon", "homeStyle", "eq")
# resume: {id, time, at, song}; appIcon: chosen app / tab icon id ("custom" = appIconCustom, website tab icon only) (frontend core/app-icons.ts; the launcher icon itself is per device)
# homeStyle: "classic" | "bubbles" (home page look, frontend browse/bubbles/home-style.service.ts)
# eq: equalizer settings + saved presets (frontend playback/equalizer/eq-model.ts, sanitized there)
# Keys of removed features: silently ignored when sent (older app versions still send them; refusing would make
# their whole save fail) and dropped from stored rows (boneBeats = Bone Beats, removed 2026-12-02)
REMOVED_KEYS = ("boneBeats",)
# Keys only the server writes (never through PATCH): appIconCustom = the listener's own app icon picture
# (POST me/app-icon, set_custom_icon below): our Cloudinary URL, or a data URL when Cloudinary is not configured.
# Not counted in MAX_BYTES (a data URL can be up to ~540 KB in local dev).
SERVER_KEYS = ("appIconCustom",)
MAX_BYTES = 64 * 1024
APP_ICON_PREFIX = "marrow/app-icons"


def _bad(code: str, message: str, status: int = 400) -> UpstreamError:
    return UpstreamError(code, message, status=status, source="marrow")


def get(user) -> dict:
    row = UserPreferences.objects.filter(user=user).first()
    return _without_removed(row.data) if row else {}


def _without_removed(data) -> dict:
    return {k: v for k, v in (data or {}).items() if k not in REMOVED_KEYS}


@transaction.atomic
def patch(user, changes) -> dict:
    if not isinstance(changes, dict):
        raise _bad("BAD_REQUEST", "Send a JSON object of preferences")
    changes = _without_removed(changes)
    server_only = sorted(set(changes) & set(SERVER_KEYS))
    if server_only:
        raise _bad("BAD_REQUEST", f"{', '.join(server_only)} is set with POST me/app-icon")
    unknown = sorted(set(changes) - set(ALLOWED_KEYS))
    if unknown:
        raise _bad("BAD_REQUEST", f"Unknown preference keys: {', '.join(unknown)} (allowed: {', '.join(ALLOWED_KEYS)})")
    row, _ = UserPreferences.objects.select_for_update().get_or_create(user=user)
    merged = {**_without_removed(row.data), **changes}
    counted = {k: v for k, v in merged.items() if k not in SERVER_KEYS}
    if len(json.dumps(counted, separators=(",", ":")).encode()) > MAX_BYTES:
        raise _bad("PAYLOAD_TOO_LARGE", "Preferences are limited to 64 KB", 413)
    row.data = merged
    row.save()
    return merged


def app_icon_prefix(user_id) -> str:
    return f"{APP_ICON_PREFIX}/{user_id}"


def set_custom_icon(user, value) -> dict:
    """The listener's own picture as app icon (Profile → App icon → "Your picture"). `value` = a JPEG/PNG/WebP
    data URL (square-cropped to 512x512 in the browser, <= 400 KB decoded; validated like avatars by
    library_service.clean_image) or None/"" to remove it. Uploaded to Cloudinary as marrow/app-icons/<user id>
    (overwritten on change, deleted on remove); without Cloudinary keys the data URL itself is kept. Stored in the
    preferences under the server-only key `appIconCustom`; removing it while `appIcon` is "custom" sets it back to
    "default". Guest -> 403 LOGIN_REQUIRED. Returns the new preferences."""
    from services.auth_service import GUEST_USERNAME  # local imports: avoid import cycles at module load
    from services.library_service import clean_image, release_image, store_image

    if user.username.lower() == GUEST_USERNAME:
        raise _bad("LOGIN_REQUIRED", "Log in to use your own picture as the app icon", 403)
    if value not in (None, "") and not (isinstance(value, str) and value.startswith("data:")):
        raise _bad("BAD_REQUEST", "image must be a JPEG/PNG/WebP data URL or null")
    prefix = app_icon_prefix(user.id)
    new = "" if value in (None, "") else store_image(clean_image(value), prefix)
    with transaction.atomic():
        row, _ = UserPreferences.objects.select_for_update().get_or_create(user=user)
        data = _without_removed(row.data)
        old = data.get("appIconCustom") or ""
        if new:
            data["appIconCustom"] = new
        else:
            data.pop("appIconCustom", None)
            if data.get("appIcon") == "custom":
                data["appIcon"] = "default"
        row.data = data
        row.save()
        release_image(old, new, prefix)  # removed -> the Cloudinary picture is deleted (after the commit)
    return data
