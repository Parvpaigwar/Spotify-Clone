"""Saved artists / albums / playlists / podcast episodes (Your Library), per user. Saving twice updates the row."""

import json

from domain.interfaces import UpstreamError
from ytmusic.models import SavedItem

KINDS = SavedItem.KINDS
MAX_DATA_BYTES = 64 * 1024


def _bad(code: str, message: str, status: int = 400) -> UpstreamError:
    return UpstreamError(code, message, status=status, source="marrow")


def check_kind(kind) -> str:
    if kind not in KINDS:
        raise _bad("BAD_REQUEST", f"kind must be one of {', '.join(KINDS)}")
    return kind


def item_json(s: SavedItem) -> dict:
    return {"kind": s.kind, "id": s.item_id, "title": s.title, "subtitle": s.subtitle, "thumbnails": s.thumbnails or [],
            "data": s.data, "savedAt": s.saved_at}


def items(user, kind: str | None = None) -> list[dict]:
    rows = SavedItem.objects.filter(user=user)
    if kind:
        rows = rows.filter(kind=check_kind(kind))
    return [item_json(s) for s in rows.order_by("-saved_at", "-id")]


def save(user, body: dict) -> tuple[dict, bool]:
    """Returns (item JSON, created)."""
    kind = check_kind(body.get("kind"))
    item_id = body.get("id")
    if not isinstance(item_id, str) or not item_id.strip() or len(item_id) > 64:
        raise _bad("BAD_REQUEST", "id is required (a string of at most 64 characters)")
    thumbnails = body.get("thumbnails") or []
    if not isinstance(thumbnails, list) or not all(isinstance(t, str) for t in thumbnails):
        raise _bad("BAD_REQUEST", "thumbnails must be a list of URLs")
    data = body.get("data")
    if data is not None and len(json.dumps(data, separators=(",", ":")).encode()) > MAX_DATA_BYTES:
        raise _bad("PAYLOAD_TOO_LARGE", "data is limited to 64 KB", 413)
    row, created = SavedItem.objects.update_or_create(
        user=user, kind=kind, item_id=item_id,
        defaults={"title": str(body.get("title") or "")[:500], "subtitle": str(body.get("subtitle") or "")[:500],
                  "thumbnails": thumbnails[:10], "data": data},
    )
    return item_json(row), created


def remove(user, kind: str, item_id: str) -> None:
    SavedItem.objects.filter(user=user, kind=check_kind(kind), item_id=item_id).delete()
