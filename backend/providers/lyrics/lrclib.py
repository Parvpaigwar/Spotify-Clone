"""LRCLIB (open, documented lyrics DB): search by artist + title, pick with match_score (§9.1, §15.10)."""

import httpx
from django.conf import settings

from domain.lrc import parse_lrc, plain_lyrics
from domain.track_match import match_score

from .lyricsfile import parse_lyricsfile


class LrclibProvider:
    name = "LRCLIB"

    def find(self, track):
        artist = track.artists[0].name if track.artists else ""
        r = httpx.get(
            "https://lrclib.net/api/search",
            params={"q": f"{artist} {track.title}".strip()},
            headers={"User-Agent": settings.LRCLIB_USER_AGENT},
            timeout=10,
        )
        r.raise_for_status()
        names = [a.name for a in track.artists]
        scored = []
        for c in r.json() or []:
            score = match_score(track.title, names, track.duration_s, c.get("trackName", ""), [c.get("artistName", "")], c.get("duration"))
            if score > 0 and (c.get("syncedLyrics") or c.get("plainLyrics") or c.get("lyricsfile")):
                scored.append((score, c))
        if not scored:
            return None
        # Prefer word-synced, then line-synced, then the best title score
        scored.sort(key=lambda x: (not x[1].get("hasWordSync", False), not x[1].get("syncedLyrics"), -x[0]))
        best = scored[0][1]
        lyr = None
        if best.get("hasWordSync") and best.get("lyricsfile"):
            lyr = parse_lyricsfile(best["lyricsfile"], self.name)
        if not lyr and best.get("syncedLyrics"):
            lyr = parse_lrc(best["syncedLyrics"], self.name)
        if not lyr and best.get("lyricsfile"):
            lyr = parse_lyricsfile(best["lyricsfile"], self.name)
        if not lyr and best.get("plainLyrics"):
            lyr = plain_lyrics(best["plainLyrics"], self.name)
        if lyr:
            lyr.provider_id = str(best.get("id"))
        return lyr
