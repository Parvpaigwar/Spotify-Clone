"""BetterLyrics: Apple-style TTML with word timing (§9.1, §15.10). XML is untrusted -> defusedxml."""

import hashlib

import httpx
from defusedxml import ElementTree as ET

from domain.models import LyricLine, Lyrics, LyricWord, SyncType

TT = "{http://www.w3.org/ns/ttml}"
ROLE = "{http://www.w3.org/ns/ttml#metadata}role"


def ttml_time(v: str) -> int:
    """'1:02.345' / '62.345' / '00:01:02.345' / '62.3s' -> ms"""
    parts = [float(p) for p in v.strip().rstrip("s").split(":")]
    return int(round(sum(p * 60**i for i, p in enumerate(reversed(parts))) * 1000))


def parse_ttml(ttml: str, provider: str = "BETTER_LYRICS") -> Lyrics | None:
    root = ET.fromstring(ttml)
    lines = []
    for p in root.iter(f"{TT}p"):
        if not p.get("begin"):
            continue
        words = []
        for span in p.iter(f"{TT}span"):
            if span.get(ROLE) == "x-bg" or not span.get("begin"):
                continue  # background vocals: kept in the line text, not as timed words
            text = (span.text or "") + (" " if (span.tail or "").startswith(" ") else "")
            if text.strip():
                words.append(LyricWord(ttml_time(span.get("begin")), text))
        text = " ".join("".join(p.itertext()).split())
        lines.append(LyricLine(ttml_time(p.get("begin")), ttml_time(p.get("end")) if p.get("end") else None, text or "♫", words))
    if not lines:
        return None
    lines.sort(key=lambda l: l.start_ms)
    return Lyrics(provider, SyncType.RICH if any(l.words for l in lines) else SyncType.LINE, lines)


class BetterLyricsProvider:
    name = "BETTER_LYRICS"

    def find(self, track):
        artist = track.artists[0].name if track.artists else ""
        r = httpx.get(
            "https://lyrics-api.boidu.dev/getLyrics",
            params={"s": track.title, "a": artist, "d": track.duration_s or ""},
            timeout=12,
        )
        if r.status_code != 200:
            return None
        ttml = (r.json() or {}).get("ttml")
        if not ttml:
            return None
        lyr = parse_ttml(ttml, self.name)
        if lyr:
            lyr.provider_id = hashlib.sha1(ttml.encode()).hexdigest()[:16]
        return lyr
