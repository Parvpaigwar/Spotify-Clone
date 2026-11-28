"""InnerTube client (≈ SimpMusic Ytmusic.kt ytClient + YouTube.kt, §5 and §15.5).

Every request is a POST to music.youtube.com/youtubei/v1/<endpoint> with a `context.client` block that says
which official app we claim to be. No developer key. Anonymous requests carry a `visitorData` id fetched from
sw.js_data; signed-in requests add the user's cookies + a SAPISIDHASH header.
"""

import hashlib
import json
import logging
import re
import threading
import time

import httpx
from django.conf import settings
from django.core.cache import cache

from common.perf import perf
from domain.interfaces import ProviderBlocked, UpstreamError

from .clients import WEB_REMIX, YouTubeClient

log = logging.getLogger("youtube")
BASE = "https://music.youtube.com/youtubei/v1/"
VISITOR_KEY = "yt:visitorData"

_http = None
_visitor_lock = threading.Lock()  # one visitorData per session: continuation tokens are bound to it


def http() -> httpx.Client:
    global _http
    if _http is None:
        _http = httpx.Client(timeout=settings.YT.get("REQUEST_TIMEOUT", 15), follow_redirects=True)
    return _http


def _web_remix() -> YouTubeClient:
    version = settings.YT.get("WEB_REMIX_VERSION")
    if version and version != WEB_REMIX.version:
        return YouTubeClient(WEB_REMIX.name, version, WEB_REMIX.x_client_name, WEB_REMIX.user_agent)
    return WEB_REMIX


def find_visitor_data(node):
    """Depth-first search for the first string that looks like visitorData (layout of sw.js_data is undocumented)."""
    if isinstance(node, str) and node.startswith("Cg") and len(node) > 15 and " " not in node:
        return node
    if isinstance(node, list):
        for x in node:
            if v := find_visitor_data(x):
                return v
    if isinstance(node, dict):
        for x in node.values():
            if v := find_visitor_data(x):
                return v
    return None


def sapisid_hash(cookie: str, now: int | None = None, origin: str = "https://music.youtube.com") -> str | None:
    jar = dict(p.strip().split("=", 1) for p in cookie.split(";") if "=" in p)
    sapisid = jar.get("SAPISID") or jar.get("__Secure-3PAPISID")
    if not sapisid:
        return None
    t = int(now if now is not None else time.time())
    digest = hashlib.sha1(f"{t} {sapisid} {origin}".encode()).hexdigest()
    return f"SAPISIDHASH {t}_{digest}"


class InnerTubeClient:
    def __init__(self, cookie: str | None = None, hl: str | None = None, gl: str | None = None):
        self.cookie = cookie or None
        self.hl = hl or settings.YT.get("HL", "en")
        self.gl = gl or settings.YT.get("GL", "US")

    # ---------- anonymous visitor id (≈ YouTube.visitorData / sw.js_data) ----------
    def visitor_data(self) -> str | None:
        if cached := cache.get(VISITOR_KEY):
            return cached
        with _visitor_lock:  # parallel first requests must share one id, not each fetch their own
            if cached := cache.get(VISITOR_KEY):
                return cached
            return self._fetch_visitor_data()

    def _fetch_visitor_data(self) -> str | None:
        started = time.perf_counter()
        try:
            r = http().get("https://music.youtube.com/sw.js_data", headers={"User-Agent": WEB_REMIX.user_agent})
            text = r.text.removeprefix(")]}'")
            try:
                vd = find_visitor_data(json.loads(text))
            except ValueError:
                m = re.search(r'"(Cg[A-Za-z0-9_\-%]{10,})"', text)
                vd = m.group(1) if m else None
        except httpx.HTTPError as e:
            log.warning("visitorData fetch failed: %s", type(e).__name__)
            vd = None
        perf("innertube.visitor", (time.perf_counter() - started) * 1000, result="ok" if vd else "miss")
        if vd:
            cache.set(VISITOR_KEY, vd, 60 * 60 * 6)
        return vd

    # ---------- request building ----------
    def headers(self, client: YouTubeClient, visitor: str | None = None) -> dict:
        h = {
            "Content-Type": "application/json",
            "User-Agent": client.user_agent,
            "X-Goog-Api-Format-Version": "1",
            "X-YouTube-Client-Name": str(client.x_client_name),
            "X-YouTube-Client-Version": client.version,
            "X-Goog-Authuser": "0",
            "X-Origin": client.origin,
        }
        if client.referer:
            h["Referer"] = client.referer
        if visitor:
            h["X-Goog-Visitor-Id"] = visitor
        if self.cookie:
            h["Cookie"] = self.cookie
            if auth := sapisid_hash(self.cookie, origin=client.origin):
                h["Authorization"] = auth
        return h

    def context(self, client: YouTubeClient, visitor: str | None) -> dict:
        c = {"clientName": client.name, "clientVersion": client.version, "hl": self.hl, "gl": self.gl}
        if visitor:
            c["visitorData"] = visitor
        return {"client": c}

    def post(self, endpoint: str, body: dict, client: YouTubeClient | None = None, params: dict | None = None) -> dict:
        client = client or _web_remix()
        visitor = self.visitor_data()
        payload = {"context": self.context(client, visitor), **body}
        started = time.perf_counter()
        try:
            r = http().post(
                BASE + endpoint,
                params={"prettyPrint": "false", **(params or {})},
                headers=self.headers(client, visitor),
                json=payload,
            )
        except httpx.TimeoutException:
            perf(f"innertube.{endpoint}", (time.perf_counter() - started) * 1000, result="timeout")
            raise UpstreamError("UPSTREAM_TIMEOUT", f"YouTube Music did not answer ({endpoint})", status=504)
        except httpx.HTTPError as e:
            perf(f"innertube.{endpoint}", (time.perf_counter() - started) * 1000, result="error")
            raise UpstreamError("UPSTREAM_ERROR", f"YouTube Music request failed: {type(e).__name__}")
        perf(f"innertube.{endpoint}", (time.perf_counter() - started) * 1000, result=str(r.status_code))
        if r.status_code in (403, 429):
            raise ProviderBlocked(f"YouTube Music answered {r.status_code}")
        if r.status_code == 404:
            raise UpstreamError("NOT_FOUND", "YouTube Music has no such page", status=404)
        if r.status_code >= 400:
            raise UpstreamError("UPSTREAM_ERROR", f"YouTube Music answered {r.status_code} ({endpoint})")
        try:
            return r.json()
        except ValueError:
            raise UpstreamError("PARSE_ERROR", "YouTube Music sent something that is not JSON")

    # ---------- endpoint helpers ----------
    def search(self, query: str, params: str | None = None) -> dict:
        return self.post("search", {"query": query, **({"params": params} if params else {})})

    def search_continuation(self, token: str) -> dict:
        return self.post("search", {}, params={"continuation": token, "ctoken": token, "type": "next"})

    def browse(self, browse_id: str, params: str | None = None) -> dict:
        return self.post("browse", {"browseId": browse_id, **({"params": params} if params else {})})

    def browse_continuation(self, token: str) -> dict:
        return self.post("browse", {}, params={"continuation": token, "ctoken": token, "type": "next"})

    def next(self, video_id: str | None = None, playlist_id: str | None = None, continuation: str | None = None) -> dict:
        body: dict = {"enablePersistentPlaylistPanel": True, "isAudioOnly": True, "tunerSettingValue": "AUTOMIX_SETTING_NORMAL"}
        if video_id:
            body["videoId"] = video_id
        if playlist_id:
            body["playlistId"] = playlist_id
        if continuation:
            body["continuation"] = continuation
        return self.post("next", body)

    def suggestions(self, text: str) -> dict:
        return self.post("music/get_search_suggestions", {"input": text})

    def account_menu(self) -> dict:
        return self.post("account/account_menu", {})
