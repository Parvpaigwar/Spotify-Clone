"""Bug reports and suggestions (every logged-in listener) + the admins' side (status, reply).

Screenshots: up to MAX_IMAGES JPEG / PNG / WebP files of at most MAX_IMAGE_BYTES each (the app shrinks them first).
With CLOUDINARY_CLOUD_NAME / _API_KEY / _API_SECRET set they go to Cloudinary (common/media_store.py, signed
upload, folder marrow/reports/<user id>/); otherwise, or when Cloudinary
fails, they are kept in the database as data URLs (like avatars), so reports always work.
"""

import base64
from datetime import timedelta

from django.db import transaction
from django.db.models import Q
from django.utils import timezone

from common import media_store
from domain.interfaces import UpstreamError
from ytmusic.models import Report, ReportImage

MAX_IMAGES = 3
MAX_IMAGE_BYTES = 5 * 1024 * 1024
MAX_TITLE = 120
MAX_BODY = 5000
MAX_REPLY = 5000
PER_HOUR = 10  # reports per listener per hour (spam guard)
CONTEXT_KEYS = ("appVersion", "mode", "platform", "screen", "viewport", "pixelRatio", "songId", "songTitle", "page",
                "userAgent", "language", "online", "time", "timezone")
_MAGIC = {"jpeg": (b"\xff\xd8\xff",), "png": (b"\x89PNG\r\n\x1a\n",), "webp": (b"RIFF",)}
STATUS_LABEL = {"open": "Open", "in_progress": "In progress", "fixed": "Fixed", "wont_fix": "Won't fix"}


def _bad(message: str, code: str = "BAD_REQUEST", status: int = 400):
    return UpstreamError(code, message, status=status, source="marrow")


def image_kind(raw: bytes) -> str | None:
    for kind, magics in _MAGIC.items():
        if any(raw.startswith(m) for m in magics) and (kind != "webp" or raw[8:12] == b"WEBP"):
            return kind
    return None


def store_image(raw: bytes, kind: str, user_id: int) -> dict:
    """Cloudinary (common/media_store.py) when configured, else (or when that fails) inline as a data URL."""
    try:
        url = media_store.upload_image(raw, f"marrow/reports/{user_id}")
    except UpstreamError:  # Cloudinary down / refused: keep the screenshot anyway
        url = None
    if url:
        # media_store serves square 400 px crops (avatars / covers); a screenshot is shown whole, full size
        url = url.replace(f"/image/upload/{media_store.DELIVERY}/", "/image/upload/f_auto,q_auto/", 1)
        return {"storage": "cloudinary", "url": url, "bytes": len(raw)}
    return {"storage": "inline", "url": f"data:image/{kind};base64,{base64.b64encode(raw).decode()}", "bytes": len(raw)}


def clean_context(ctx) -> dict:
    if not isinstance(ctx, dict):
        return {}
    out = {}
    for k in CONTEXT_KEYS:
        v = ctx.get(k)
        if v is None or v == "":
            continue
        out[k] = v if isinstance(v, (bool, int, float)) else str(v)[:300]
    return out


def validate_images(files) -> list[tuple[bytes, str]]:
    files = list(files or [])
    if len(files) > MAX_IMAGES:
        raise _bad(f"At most {MAX_IMAGES} screenshots")
    out = []
    for f in files:
        if f.size > MAX_IMAGE_BYTES:
            raise _bad("Each screenshot must be at most 5 MB", "PAYLOAD_TOO_LARGE", 413)
        raw = f.read()
        kind = image_kind(raw)
        if not kind:
            raise _bad("Screenshots must be JPEG, PNG or WebP images")
        out.append((raw, kind))
    return out


def create(user, kind: str, title: str, body: str, context, files) -> Report:
    kind = (kind or "bug").strip().lower()
    if kind not in Report.KINDS:
        raise _bad("type must be bug, suggestion or other")
    title = (title or "").strip()
    body = (body or "").strip()
    if not title:
        raise _bad("Give your report a short title")
    if len(title) > MAX_TITLE or len(body) > MAX_BODY:
        raise _bad(f"Title at most {MAX_TITLE} characters, description at most {MAX_BODY}")
    if Report.objects.filter(user=user, created_at__gte=timezone.now() - timedelta(hours=1)).count() >= PER_HOUR:
        raise _bad("That's a lot of reports in one hour. Try again a bit later.", "RATE_LIMITED", 429)
    images = validate_images(files)
    stored = [store_image(raw, k, user.id) for raw, k in images]  # before the transaction: may take a few seconds
    with transaction.atomic():
        report = Report.objects.create(user=user, kind=kind, title=title, body=body, context=clean_context(context))
        for i, img in enumerate(stored):
            ReportImage.objects.create(report=report, position=i, **img)
    return report


def images_json(report: Report) -> list[dict]:
    return [{"url": i.url, "storage": i.storage, "width": i.width, "height": i.height, "bytes": i.bytes}
            for i in report.images.all()]


def report_json(report: Report, *, full: bool = True) -> dict:
    out = {"id": report.id, "kind": report.kind, "title": report.title, "status": report.status,
           "statusLabel": STATUS_LABEL.get(report.status, report.status), "reply": report.reply or "",
           "repliedAt": report.replied_at, "createdAt": report.created_at, "updatedAt": report.updated_at,
           "replyNew": bool(report.reply and not report.reply_seen_at), "imageCount": report.images.count()}
    if full:
        out.update({"body": report.body, "context": report.context or {}, "images": images_json(report)})
    else:
        out["preview"] = (report.body or "")[:140]
    return out


def mine(user) -> list[dict]:
    return [report_json(r, full=False) for r in Report.objects.filter(user=user).prefetch_related("images")[:200]]


def mine_detail(user, pk: int) -> dict:
    report = Report.objects.filter(user=user, pk=pk).first()
    if not report:
        raise _bad("Report not found", "NOT_FOUND", 404)
    data = report_json(report)
    if report.reply and not report.reply_seen_at:
        Report.objects.filter(pk=report.pk).update(reply_seen_at=timezone.now())
    return data


def unread_replies(user) -> int:
    return Report.objects.filter(user=user, reply_seen_at__isnull=True).exclude(reply="").count()


# ---------- admins ----------
def _reporter(user) -> dict:
    from .admin_service import show_email

    return {"id": user.id, "username": user.username, "email": show_email(user.email), "avatar": user.avatar or None}


def admin_json(report: Report, full: bool = False) -> dict:
    return {**report_json(report, full=full), "user": _reporter(report.user), "adminNew": report.admin_seen_at is None}


def admin_list(status: str = "", kind: str = "", user_id=None, q: str = "", page: int = 1, size: int = 20) -> dict:
    qs = Report.objects.select_related("user").prefetch_related("images")
    if status in Report.STATUSES:
        qs = qs.filter(status=status)
    elif status == "active":
        qs = qs.filter(status__in=("open", "in_progress"))
    if kind in Report.KINDS:
        qs = qs.filter(kind=kind)
    if user_id:
        qs = qs.filter(user_id=user_id)
    if q:
        qs = qs.filter(Q(title__icontains=q) | Q(body__icontains=q) | Q(user__username__icontains=q))
    from .admin_service import paginate

    res = paginate(qs.order_by("-created_at", "-id"), page, size)
    res["results"] = [admin_json(r) for r in res["results"]]
    res["counts"] = counts()
    return res


def counts() -> dict:
    out = {s: Report.objects.filter(status=s).count() for s in Report.STATUSES}
    out["new"] = Report.objects.filter(admin_seen_at__isnull=True).count()
    out["total"] = Report.objects.count()
    return out


def admin_detail(pk: int) -> dict:
    report = Report.objects.select_related("user", "replied_by").filter(pk=pk).first()
    if not report:
        raise _bad("Report not found", "NOT_FOUND", 404)
    if report.admin_seen_at is None:
        Report.objects.filter(pk=pk).update(admin_seen_at=timezone.now())
    data = admin_json(report, full=True)
    data["repliedBy"] = report.replied_by.username if report.replied_by else None
    return data


def admin_update(admin, pk: int, body: dict) -> dict:
    report = Report.objects.filter(pk=pk).first()
    if not report:
        raise _bad("Report not found", "NOT_FOUND", 404)
    fields = ["updated_at"]
    if "status" in body:
        if body["status"] not in Report.STATUSES:
            raise _bad("status must be open, in_progress, fixed or wont_fix")
        report.status = body["status"]
        fields.append("status")
    if "reply" in body:
        reply = str(body.get("reply") or "").strip()
        if len(reply) > MAX_REPLY:
            raise _bad(f"Reply at most {MAX_REPLY} characters")
        if reply != report.reply:
            report.reply = reply
            report.replied_at = timezone.now() if reply else None
            report.replied_by = admin if reply else None
            report.reply_seen_at = None
            fields += ["reply", "replied_at", "replied_by", "reply_seen_at"]
    if report.admin_seen_at is None:
        report.admin_seen_at = timezone.now()
        fields.append("admin_seen_at")
    report.save(update_fields=fields)
    return admin_detail(pk)
