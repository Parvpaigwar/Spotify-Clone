"""Stream resolution with yt-dlp, tiered like SimpMusic's Extractor.newPipePlayer (§6, §15.7).

| Tier | Method                                    | Mirrors                         |
|------|-------------------------------------------|---------------------------------|
| 1    | yt-dlp default clients                    | PipePipe local + QuickJS        |
| 2    | yt-dlp with the `android_vr`/`ios` client | Different InnerTube identities  |
| 3    | yt-dlp with the `tv` / `web_safari` client| BravePipe (last resort)         |

yt-dlp solves signatureCipher and the `n` parameter. The chosen URL is HEAD/range-checked before use
(a 403 means a stale cipher: next tier). The URL is never sent to the browser: it carries the extractor's IP.
"""

import logging
import shutil
import threading
import time

import httpx
from django.conf import settings

from common.itags import AUDIO_PREFERENCE, TWINS
from common.perf import perf
from domain.interfaces import ProviderBlocked, UpstreamError
from domain.models import StreamFormat

log = logging.getLogger("streams")

TIERS = [None, "android_vr,ios", "tv,web_safari"]

# googlevideo URLs are bound to the extractor's IP (`ip=` in the URL). On a machine with IPv4 *and* IPv6, the
# extraction and the byte requests must leave from the same address family, or googlevideo answers 403 at once.
# FORCE_IPV4 (default on) pins both yt-dlp and the proxy to IPv4.
def _force_ipv4() -> bool:
    return settings.YT.get("FORCE_IPV4", True)


_http = None


def http_client() -> httpx.Client:
    """The one HTTP client for googlevideo (range check + proxy), same address family as yt-dlp."""
    global _http
    if _http is None:
        transport = httpx.HTTPTransport(local_address="0.0.0.0", retries=1) if _force_ipv4() else httpx.HTTPTransport(retries=1)
        _http = httpx.Client(transport=transport, timeout=httpx.Timeout(10, read=30), follow_redirects=True)
    return _http
BOT_WORDS = ("Sign in to confirm", "not a bot", "confirm you’re not a bot")


class StreamUnavailable(UpstreamError):
    def __init__(self, message: str, status: int = 502):
        super().__init__("STREAM_UNAVAILABLE", message, "youtube", status)


def _js_runtimes() -> dict | None:
    path = settings.YT.get("JS_RUNTIME") or shutil.which("deno")
    if not path:
        return None
    name = "node" if path.rstrip("/").endswith("node") else "bun" if path.endswith("bun") else "deno"
    return {name: {"path": path}}


def extract(video_id: str, player_client: str | None) -> dict:
    from yt_dlp import YoutubeDL  # imported lazily: it is big

    opts = {"quiet": True, "no_warnings": True, "skip_download": True, "noplaylist": True, "socket_timeout": 15}
    if _force_ipv4():
        opts["source_address"] = "0.0.0.0"
    if runtimes := _js_runtimes():
        opts["js_runtimes"] = runtimes
    if player_client:
        opts["extractor_args"] = {"youtube": {"player_client": player_client.split(",")}}
    with YoutubeDL(opts) as ydl:
        return ydl.extract_info(f"https://music.youtube.com/watch?v={video_id}", download=False)


def _itag(fmt: dict) -> int | None:
    fid = str(fmt.get("format_id", "")).split("-")[0]  # "251-drc" / "140-1" (multi-language) -> 251 / 140
    return int(fid) if fid.isdigit() else None


def pick(formats: list[dict], preferred: list[int], language: str | None = None) -> dict | None:
    """Audio-only formats; preferred itag first (then its 256 kbps twin), else the best bitrate.
    Multi-language audio (§6.5): same itag several times -> preferred language, then original, then others."""
    audio = [f for f in formats if f.get("acodec") not in (None, "none") and f.get("vcodec") in (None, "none")
             and _itag(f) and f.get("url") and f.get("protocol", "https").startswith("http")]
    if not audio:
        return None

    def lang_rank(f):
        note = (f.get("format_note") or "") + " " + (f.get("language") or "")
        if language and (f.get("language") or "").lower().startswith(language.lower()):
            return 0
        if "original" in note.lower() or f.get("language_preference", 0) >= 10:
            return 1
        return 2 if "dubbed" not in note.lower() else 3

    audio.sort(key=lambda f: (lang_rank(f), "drc" in str(f.get("format_id"))))
    by_itag: dict[int, dict] = {}
    for f in audio:
        by_itag.setdefault(_itag(f), f)
    order = list(preferred)
    for itag in preferred:
        if itag in TWINS and TWINS[itag] not in order:
            order.insert(order.index(itag) + 1, TWINS[itag])
    for itag in order:
        if itag in by_itag:
            return by_itag[itag]
    return max(by_itag.values(), key=lambda f: f.get("abr") or 0)


def check(url: str, headers: dict) -> bool:
    """Range GET of the first bytes (googlevideo answers HEAD inconsistently). 403 = stale cipher / wrong IP."""
    try:
        r = http_client().get(url, headers={**headers, "Range": "bytes=0-1"})
        return r.status_code in (200, 206)
    except httpx.HTTPError:
        return False


_locks: dict[str, threading.Lock] = {}
_locks_guard = threading.Lock()


def lock_for(video_id: str) -> threading.Lock:
    """One extraction per video at a time (the browser fires several Range requests at once)."""
    with _locks_guard:
        return _locks.setdefault(video_id, threading.Lock())


def resolve(video_id: str, preferred: list[int] | None = None, language: str | None = None, skip_tiers: int = 0) -> StreamFormat:
    preferred = preferred or AUDIO_PREFERENCE
    last_reason = "no playable audio"
    for tier, client in enumerate(TIERS, start=1):
        if tier <= skip_tiers:
            continue
        started = time.perf_counter()
        try:
            info = extract(video_id, client)
        except Exception as e:  # yt-dlp raises DownloadError with YouTube's reason in the message
            text = str(e)
            perf("stream.extract", (time.perf_counter() - started) * 1000, video=video_id, tier=tier,
                 client=client or "default", result="error")
            if any(w in text for w in BOT_WORDS):
                raise ProviderBlocked("YouTube asked for a bot check; stopping (we don't evade it)")
            if "Video unavailable" in text or "Private video" in text or "This video is not available" in text:
                raise StreamUnavailable("This video is unavailable (removed, private or region-locked)", 404)
            if "age" in text.lower() and "confirm" in text.lower():
                raise StreamUnavailable("Age-restricted video: needs a signed-in account", 403)
            last_reason = text.split(":")[-1].strip()[:200] or last_reason
            log.warning("tier %d extract failed for %s: %s", tier, video_id, type(e).__name__)
            continue
        if info.get("is_live") or info.get("live_status") in ("is_live", "is_upcoming"):
            raise StreamUnavailable("Live streams are out of scope for this prototype", 422)
        f = pick(info.get("formats") or [], preferred, language)
        ms = (time.perf_counter() - started) * 1000
        if not f:
            perf("stream.extract", ms, video=video_id, tier=tier, client=client or "default", result="no-audio")
            continue
        headers = {k: v for k, v in (f.get("http_headers") or {}).items() if k.lower() in ("user-agent", "referer", "origin")}
        perf("stream.extract", ms, video=video_id, tier=tier, client=client or "default", result="ok", itag=_itag(f))
        with_check = time.perf_counter()
        ok = check(f["url"], headers)
        perf("stream.head", (time.perf_counter() - with_check) * 1000, video=video_id, tier=tier, result="200" if ok else "403")
        if not ok:
            log.warning("tier %d rejected by googlevideo for %s itag %s", tier, video_id, _itag(f))
            continue
        expires = int(f["url"].split("expire=")[1].split("&")[0]) if "expire=" in f["url"] else int(time.time()) + 6 * 3600
        return StreamFormat(
            video_id=video_id,
            itag=_itag(f),
            mime_type=f"audio/{'mp4' if f.get('ext') == 'm4a' else f.get('ext', 'webm')}; codecs=\"{f.get('acodec', '')}\"",
            bitrate=int((f.get("abr") or 0) * 1000) or None,
            sample_rate=f.get("asr"),
            content_length=f.get("filesize") or f.get("filesize_approx"),
            loudness_db=None,
            url=f["url"],
            expires_at=expires - 300,
            source=f"yt-dlp:{client or 'default'}",
            headers=headers,
        )
    raise StreamUnavailable(f"No playable audio for {video_id}: {last_reason}")


def captions(video_id: str, language: str = "en") -> list[dict] | None:
    """YouTube caption track (json3 events) for the YOUTUBE lyrics provider, or None."""
    info = extract(video_id, None)
    subs = info.get("subtitles") or {}
    tracks = subs.get(language) or next((v for k, v in subs.items() if k.startswith(language)), None)
    if not tracks and subs:
        tracks = next(iter(subs.values()))
    if not tracks:
        return None
    url = next((t["url"] for t in tracks if t.get("ext") == "json3"), None)
    if not url:
        return None
    r = http_client().get(url)
    if r.status_code != 200:
        return None
    return r.json().get("events") or None
