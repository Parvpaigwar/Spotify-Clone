"""LRC / enhanced LRC ("rich sync") parser -> domain Lyrics (§9.4, §15.10)."""

import re

from .models import LyricLine, Lyrics, LyricWord, SyncType

LINE = re.compile(r"^\[(\d+):(\d{2})(?:[.:](\d{1,3}))?\](.*)$")
WORD = re.compile(r"<(\d+):(\d{2})(?:[.:](\d{1,3}))?>([^<]*)")


def _ms(m, s, frac) -> int:
    frac = (frac or "0").ljust(3, "0")[:3]
    return int(m) * 60000 + int(s) * 1000 + int(frac)


def parse_lrc(text: str, provider: str) -> Lyrics | None:
    lines: list[LyricLine] = []
    for raw in (text or "").splitlines():
        raw = raw.strip()
        # A line may carry several stamps: "[00:12.00][01:30.00] chorus"
        stamps = []
        while (m := LINE.match(raw)) is not None:
            stamps.append(_ms(*m.groups()[:3]))
            raw = m.group(4)
            if not raw.startswith("["):
                break
        if not stamps:
            continue
        body = raw
        words = [LyricWord(_ms(a, b, c), w) for a, b, c, w in WORD.findall(body)]
        plain = re.sub(r"\s+", " ", WORD.sub(lambda x: x.group(4), body)).strip() if words else body.strip()
        for start in stamps:
            lines.append(LyricLine(start, None, plain or "♫", list(words)))
    if not lines:
        return None
    lines.sort(key=lambda l: l.start_ms)
    for a, b in zip(lines, lines[1:]):
        a.end_ms = b.start_ms
    sync = SyncType.RICH if any(l.words for l in lines) else SyncType.LINE
    return Lyrics(provider, sync, lines)


def plain_lyrics(text: str, provider: str) -> Lyrics | None:
    rows = [t.rstrip() for t in (text or "").splitlines()]
    if not any(rows):
        return None
    return Lyrics(provider, SyncType.UNSYNCED, [LyricLine(0, None, t) for t in rows])
