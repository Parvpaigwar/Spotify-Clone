"""Per-user preferences: one JSON object, PATCH merges top-level keys (a key set to null is stored as null)."""

import json

from django.db import transaction

from domain.interfaces import UpstreamError
from ytmusic.models import UserPreferences

ALLOWED_KEYS = ("style", "playback", "playlistOrders", "home", "whatsNewSeenAt", "nowPlayingSize", "resume", "boneBeats", "appIcon")
# appIcon: chosen app / tab icon id (frontend core/app-icons.ts; the launcher icon itself is per device)
# resume: {id, time, at, song}; boneBeats: {songKey: {best, acc, at}} (Bone Beats rhythm game, best score per song)
MAX_BYTES = 64 * 1024


def _bad(code: str, message: str, status: int = 400) -> UpstreamError:
    return UpstreamError(code, message, status=status, source="marrow")


def get(user) -> dict:
    row = UserPreferences.objects.filter(user=user).first()
    return row.data if row else {}


@transaction.atomic
def patch(user, changes) -> dict:
    if not isinstance(changes, dict):
        raise _bad("BAD_REQUEST", "Send a JSON object of preferences")
    unknown = sorted(set(changes) - set(ALLOWED_KEYS))
    if unknown:
        raise _bad("BAD_REQUEST", f"Unknown preference keys: {', '.join(unknown)} (allowed: {', '.join(ALLOWED_KEYS)})")
    row, _ = UserPreferences.objects.select_for_update().get_or_create(user=user)
    merged = {**(row.data or {}), **changes}
    if len(json.dumps(merged, separators=(",", ":")).encode()) > MAX_BYTES:
        raise _bad("PAYLOAD_TOO_LARGE", "Preferences are limited to 64 KB", 413)
    row.data = merged
    row.save()
    return merged
