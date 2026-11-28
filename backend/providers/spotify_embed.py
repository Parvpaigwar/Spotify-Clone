"""Spotify links → track lists, from Spotify's public embed page (no login, no API key).

https://open.spotify.com/embed/{playlist|album|track}/<id> carries the entity as JSON in <script id="__NEXT_DATA__">
(props.pageProps.state.data.entity: name/title, trackList[{title, subtitle = artists, duration ms, uri}]).
Works for public playlists, albums and tracks; private / deleted ones answer the embed's "Page not found".
(Research note 2026-11-28: a 50-song editorial playlist came back complete; very long playlists may be cut by
the embed, the importer then says so via `truncated`.)
"""

import json
import re

import httpx
from django.conf import settings

LINK = re.compile(r"(?:open\.spotify\.com/(?:intl-[a-z]{2}/)?(?:embed/)?|spotify:)(playlist|album|track)[/:]([A-Za-z0-9]{22})")
NEXT_DATA = re.compile(r'<script id="__NEXT_DATA__" type="application/json">(.*?)</script>', re.S)
UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"


class LinkError(ValueError):
    """code: BAD_LINK (not a Spotify link) | NOT_FOUND (private / deleted) | UPSTREAM (Spotify didn't answer)."""

    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


def parse_link(url: str) -> tuple[str, str]:
    m = LINK.search(url or "")
    if not m:
        raise LinkError("BAD_LINK", "Not a Spotify playlist, album or track link")
    return m.group(1), m.group(2)


def parse_embed(html: str) -> dict:
    """The embed page → {title, kind, items:[{title, artist, durationS, spotifyUri}]}."""
    m = NEXT_DATA.search(html or "")
    if not m:
        raise LinkError("UPSTREAM", "Spotify's page had no data")
    page = json.loads(m.group(1)).get("props", {}).get("pageProps", {})
    entity = (((page.get("state") or {}).get("data") or {}).get("entity")) or None
    if not entity or page.get("status") == 404:
        raise LinkError("NOT_FOUND", "Spotify says this playlist doesn't exist or is private. Make it public, or use the file export.")
    tracks = entity.get("trackList")
    if tracks is None and entity.get("type") == "track":  # a single track link
        artists = ", ".join(a.get("name", "") for a in entity.get("artists") or [])
        tracks = [{"title": entity.get("name") or entity.get("title"), "subtitle": artists,
                   "duration": entity.get("duration"), "uri": entity.get("uri")}]
    items = []
    for t in tracks or []:
        title = (t.get("title") or "").strip()
        if not title:
            continue
        duration = t.get("duration")
        items.append({
            "title": title[:500],
            "artist": (t.get("subtitle") or "").replace("\xa0", " ").strip()[:500],
            "album": "",
            "durationS": round(duration / 1000) if isinstance(duration, (int, float)) and duration > 0 else None,
            "spotifyUri": (t.get("uri") or "")[:200],
        })
    return {"title": (entity.get("name") or entity.get("title") or "Spotify playlist").strip()[:200],
            "kind": entity.get("type") or "playlist", "items": items}


def fetch(url: str) -> dict:
    kind, sid = parse_link(url)
    try:
        r = httpx.get(f"https://open.spotify.com/embed/{kind}/{sid}", headers={"User-Agent": UA, "Accept-Language": "en"},
                      timeout=settings.YT.get("REQUEST_TIMEOUT", 15), follow_redirects=True)
    except httpx.HTTPError as e:
        raise LinkError("UPSTREAM", f"Spotify didn't answer ({type(e).__name__})") from e
    if r.status_code == 404:
        raise LinkError("NOT_FOUND", "Spotify says this playlist doesn't exist or is private. Make it public, or use the file export.")
    if r.status_code >= 400:
        raise LinkError("UPSTREAM", f"Spotify answered {r.status_code}")
    return parse_embed(r.text)
