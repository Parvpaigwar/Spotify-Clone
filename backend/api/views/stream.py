"""GET /api/v1/stream/<videoId>: Django resolves the googlevideo URL and proxies the bytes (§14.3, §15.8).

Why proxy: googlevideo URLs are bound to the extractor's IP (`ip=` in the URL), browsers can't set the headers
some formats need, and every byte passes one measurable point. The browser's Range header is forwarded so
seeking works (206).
No Marrow token here: an <audio src> can't send an Authorization header. The proxy only exists while
YOUTUBE_PIPELINE is on (local research mode); the hosted server answers 503 PIPELINE_DISABLED. A 403 from googlevideo means an expired URL or a stale cipher: first resolve the same tier
again (fresh URL), then fall to the next tier, like SimpMusic's HEAD-check -> invalidate -> next tier.
"""

import re
import time

from django.http import JsonResponse, StreamingHttpResponse
from django.views.decorators.http import require_http_methods

from api.auth import youtube_pipeline
from api.errors import error, handle_errors
from common.perf import perf
from providers.youtube.streams import http_client
from services import stream_service

CHUNK = 64 * 1024
MAX_UPSTREAM_RANGE = 10 * 1024 * 1024  # googlevideo throttles huge single ranges; the player asks for the rest
PASS_HEADERS = ("Content-Type", "Content-Length", "Content-Range")
VIDEO_ID = re.compile(r"^[A-Za-z0-9_-]{11}$")


def _upstream_range(header: str | None, length: int | None) -> str:
    m = re.match(r"bytes=(\d*)-(\d*)", header or "bytes=0-")
    start = int(m.group(1) or 0) if m else 0
    end = int(m.group(2)) if m and m.group(2) else None
    if end is None or end - start + 1 > MAX_UPSTREAM_RANGE:
        end = start + MAX_UPSTREAM_RANGE - 1
    if length:
        end = min(end, length - 1)
    return f"bytes={start}-{end}"


@require_http_methods(["GET", "HEAD"])
@handle_errors
@youtube_pipeline
def stream(request, video_id: str):
    if not VIDEO_ID.match(video_id):
        return error("NOT_FOUND", "Not a YouTube video id", 404)
    quality = request.GET.get("quality", "normal")
    client = http_client()
    skip, fresh = 0, False
    for attempt in (1, 2, 3):
        fmt = stream_service.get_format(video_id, quality, skip_tiers=skip, fresh=fresh)
        rng = _upstream_range(request.headers.get("Range"), fmt.content_length)
        started = time.perf_counter()
        upstream = client.send(client.build_request("GET", fmt.url, headers={**fmt.headers, "Range": rng}), stream=True)
        if upstream.status_code in (403, 410) and attempt < 3:
            upstream.close()
            perf("stream.proxy", (time.perf_counter() - started) * 1000, video=video_id, result=str(upstream.status_code), attempt=attempt)
            stream_service.invalidate(video_id, quality)
            # 1st 403: expired / stale URL -> resolve the same tier again; 2nd: this tier is broken -> next tier
            fresh = True
            if attempt == 2:
                skip = stream_service.tier_of(fmt)
            continue
        if upstream.status_code >= 400:
            upstream.close()
            return error("STREAM_UNAVAILABLE", f"googlevideo answered {upstream.status_code}", 502, "googlevideo")
        if rng.startswith("bytes=0-"):  # first byte of a play = time-to-first-audio stage (§22.4)
            perf("stream.first_byte", (time.perf_counter() - started) * 1000, video=video_id, result="206", itag=fmt.itag)

        def body(resp=upstream):
            try:
                yield from resp.iter_bytes(CHUNK)
            finally:
                resp.close()

        out = StreamingHttpResponse(body() if request.method == "GET" else iter(()), status=upstream.status_code)
        for h in PASS_HEADERS:
            if h in upstream.headers:
                out[h] = upstream.headers[h]
        if "Content-Type" not in upstream.headers or upstream.headers["Content-Type"].startswith("application/"):
            out["Content-Type"] = fmt.mime_type.split(";")[0]
        out["Accept-Ranges"] = "bytes"
        out["Cache-Control"] = "no-store"
        return out
    return error("STREAM_UNAVAILABLE", "googlevideo refused every tier", 502, "googlevideo")


@handle_errors
@youtube_pipeline
def stream_info(request, video_id: str):
    if not VIDEO_ID.match(video_id):
        return error("NOT_FOUND", "Not a YouTube video id", 404)
    fmt = stream_service.get_format(video_id, request.GET.get("quality", "normal"))
    data = fmt.public()
    data["expiresAt"] = data.pop("expires_at")
    return JsonResponse(data)
