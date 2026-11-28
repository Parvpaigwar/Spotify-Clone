"""SimpMusic Lyrics DB (crowd-sourced, keyed by YouTube videoId), read-only (§9.7, §15.10).

Response (from SimpMusic's org.simpmusic.lyrics.models.response): BaseResponse{success, error, data} where data is a
LyricsResponse or a list of them: {id, videoId, songTitle, artistName, durationSeconds, plainLyric, syncedLyrics,
richSyncLyrics, vote, ...}. It sits behind Cloudflare; a 403 HTML page raises ProviderBlocked and the chain moves on.
"""

import httpx

from domain.interfaces import ProviderBlocked
from domain.lrc import parse_lrc, plain_lyrics


def map_simpmusic_response(data) -> "Lyrics | None":  # noqa: F821
    items = data.get("data") if isinstance(data, dict) and "data" in data else data
    if isinstance(items, dict):
        items = [items]
    if not isinstance(items, list) or not items:
        return None
    items.sort(key=lambda x: -(x.get("vote") or 0))  # best-voted copy first
    for item in items:
        lyr = None
        if item.get("richSyncLyrics"):
            lyr = parse_lrc(item["richSyncLyrics"], "SIMPMUSIC")
        if not lyr and item.get("syncedLyrics"):
            lyr = parse_lrc(item["syncedLyrics"], "SIMPMUSIC")
        if not lyr and item.get("plainLyric"):
            lyr = plain_lyrics(item["plainLyric"], "SIMPMUSIC")
        if lyr:
            lyr.provider_id = str(item.get("id") or "")
            return lyr
    return None


class SimpMusicLyricsProvider:
    name = "SIMPMUSIC"

    def find(self, track):
        if not track.video_id or ":" in track.video_id:  # only real YouTube ids
            return None
        r = httpx.get(
            f"https://api-lyrics.simpmusic.org/v1/{track.video_id}",
            headers={"Accept": "application/json", "User-Agent": "SimpMusicLyrics/1.0"},
            timeout=10,
        )
        if r.status_code == 403 or "text/html" in r.headers.get("content-type", ""):
            raise ProviderBlocked("simpmusic lyrics blocked (Cloudflare)")
        if r.status_code != 200:
            return None
        return map_simpmusic_response(r.json())
