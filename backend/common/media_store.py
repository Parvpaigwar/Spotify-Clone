"""Pictures on Cloudinary (profile pictures, playlist covers) instead of base64 data URLs in the database.

Only the image URL is stored in the DB; the bytes live on Cloudinary (the same cloud as the songs). Signed REST
calls with plain httpx (no SDK): https://cloudinary.com/documentation/upload_images#generating_authentication_signatures
signature = sha1("<k1>=<v1>&<k2>=<v2>..." sorted by key, without file / api_key / resource_type / cloud_name,
                 + API secret), hex.

Settings (env, never committed or printed): CLOUDINARY_CLOUD_NAME (falls back to VITE_CLOUDINARY_CLOUD_NAME),
CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET. All three missing → `is_configured()` is False and callers keep the old
behaviour (data URLs in the DB). `manage.py test` blanks them in settings.py, so tests never upload for real.
"""

from __future__ import annotations

import base64
import hashlib
import logging
import re
import time

import httpx
from django.conf import settings

from domain.interfaces import UpstreamError

log = logging.getLogger(__name__)

TIMEOUT = httpx.Timeout(20.0, connect=8.0)
# Served form of an uploaded picture: right format for the browser, sensible quality, 400×400 crop (covers and
# avatars are square everywhere in the UI; the browser picks the format via Accept).
DELIVERY = "f_auto,q_auto,c_fill,w_400,h_400"


def _cfg() -> tuple[str, str, str]:
    return (getattr(settings, "CLOUDINARY_CLOUD_NAME", "") or "",
            getattr(settings, "CLOUDINARY_API_KEY", "") or "",
            getattr(settings, "CLOUDINARY_API_SECRET", "") or "")


def is_configured() -> bool:
    return all(_cfg())


def cloud_name() -> str:
    return _cfg()[0]


def sign(params: dict, secret: str) -> str:
    """Cloudinary's API signature for `params` (already without file / api_key / resource_type / cloud_name)."""
    to_sign = "&".join(f"{k}={params[k]}" for k in sorted(params) if params[k] not in (None, ""))
    return hashlib.sha1((to_sign + secret).encode()).hexdigest()


def _post(url: str, data: dict) -> dict:
    """POST a form to Cloudinary's API → its JSON. Any failure → UpstreamError 502 (clean JSON error for the client)."""
    try:
        r = httpx.post(url, data=data, timeout=TIMEOUT)
    except httpx.HTTPError as e:
        log.warning("cloudinary: %s failed: %s", url.rsplit("/", 1)[-1], type(e).__name__)
        raise UpstreamError("IMAGE_STORE_FAILED", "The picture could not be saved, try again", source="cloudinary", status=502) from None
    try:
        body = r.json()
    except ValueError:
        body = {}
    if r.status_code >= 400 or "error" in body:
        msg = (body.get("error") or {}).get("message") if isinstance(body.get("error"), dict) else None
        log.warning("cloudinary: %s answered %s: %s", url.rsplit("/", 1)[-1], r.status_code, msg)
        raise UpstreamError("IMAGE_STORE_FAILED", "The picture could not be saved, try again", source="cloudinary", status=502)
    return body


def _signed(params: dict) -> dict:
    _, key, secret = _cfg()
    params = {**params, "timestamp": int(time.time())}
    return {**params, "api_key": key, "signature": sign(params, secret)}


def delivery_url(secure_url: str) -> str:
    """The stored / served URL: Cloudinary's secure_url with DELIVERY inserted after /image/upload/."""
    return secure_url.replace("/image/upload/", f"/image/upload/{DELIVERY}/", 1)


def _mime(data: bytes) -> str:
    if data.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if data.startswith(b"\x89PNG"):
        return "image/png"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    return "application/octet-stream"


def upload_image(data: bytes | str, folder: str, public_id: str | None = None) -> str | None:
    """Signed upload of image bytes into `folder` (e.g. "marrow/avatars"). With `public_id` the picture is stored
    as "<folder>/<public_id>" and overwrites an earlier one (CDN copy invalidated; the URL's version changes, so
    browsers load the new one); without it Cloudinary picks a random id inside `folder`. `data` may also be an
    https URL of one of OUR pictures (Cloudinary copies it server-side: a saved copy of a shared playlist gets its
    own cover). Returns the https URL to store (with DELIVERY), None when Cloudinary is not configured.
    Errors → UpstreamError 502."""
    if not is_configured():
        return None
    folder = folder.strip("/")
    if public_id:
        # full public id instead of folder + id: behaves the same in fixed and dynamic folder mode accounts
        params = {"public_id": f"{folder}/{public_id.strip('/')}", "overwrite": "true", "invalidate": "true"}
    else:
        params = {"folder": folder}
    form = _signed(params)
    if isinstance(data, str):
        if not is_own_url(data):
            raise UpstreamError("BAD_REQUEST", "Only Marrow's own pictures can be copied", source="marrow", status=400)
        form["file"] = data
    else:
        # base64 data URI as the `file` field: one urlencoded POST, no multipart needed
        form["file"] = f"data:{_mime(data)};base64," + base64.b64encode(data).decode()
    body = _post(f"https://api.cloudinary.com/v1_1/{cloud_name()}/image/upload", form)
    url = body.get("secure_url")
    if not isinstance(url, str) or not url.startswith("https://"):
        raise UpstreamError("IMAGE_STORE_FAILED", "The picture could not be saved, try again", source="cloudinary", status=502)
    return delivery_url(url)


# https://res.cloudinary.com/<cloud>/image/upload/[<transformations>/][v<version>/]<public_id>.<ext>
_URL = re.compile(r"https://res\.cloudinary\.com/([A-Za-z0-9_-]+)/image/upload/(?:([a-z0-9_,.:]*_[a-z0-9_,.:]*)/)?"
                  r"(?:v\d+/)?([A-Za-z0-9_-]+(?:/[A-Za-z0-9_-]+)*)(?:\.[A-Za-z0-9]{2,5})?")
_ID = re.compile(r"[A-Za-z0-9_-]+(?:/[A-Za-z0-9_-]+)*")


def public_id_of(url_or_public_id: str) -> str | None:
    """The public id inside one of OUR Cloudinary image URLs (another cloud / host → None); a bare id passes."""
    if not isinstance(url_or_public_id, str) or not url_or_public_id:
        return None
    if not url_or_public_id.startswith("https://"):
        return url_or_public_id if _ID.fullmatch(url_or_public_id) else None
    m = _URL.fullmatch(url_or_public_id)
    if not m or m.group(1) != cloud_name():
        return None
    return m.group(3)


def is_own_url(url: str, prefix: str = "marrow/") -> bool:
    """True for an image URL on our own cloud whose public id starts with `prefix` (default: Marrow's folder)."""
    if not (isinstance(url, str) and cloud_name() and url.startswith(f"https://res.cloudinary.com/{cloud_name()}/image/upload/")):
        return False
    pid = public_id_of(url)
    return bool(pid) and pid.startswith(prefix) and ".." not in pid and len(url) <= 1000


def delete_image(url_or_public_id: str) -> bool:
    """Signed destroy (+ CDN invalidation). Not configured / not ours → False. Never raises: a picture that stays
    behind on Cloudinary is better than a failed request for the listener."""
    if not is_configured():
        return False
    pid = public_id_of(url_or_public_id)
    if not pid:
        return False
    try:
        body = _post(f"https://api.cloudinary.com/v1_1/{cloud_name()}/image/destroy", _signed({"public_id": pid, "invalidate": "true"}))
    except UpstreamError:
        return False
    return body.get("result") in ("ok", "not found")
