"""LRCLIB "Lyricsfile" (YAML v1.0) -> domain Lyrics (≈ SimpMusic LyricsfileParser.kt, §9.4).

Safety limits copied from SimpMusic: max 1,000,000 chars, nesting depth <= 12, no anchors/aliases.
"""

import yaml

from domain.models import LyricLine, Lyrics, LyricWord, SyncType

MAX_CHARS = 1_000_000
MAX_DEPTH = 12


class _NoAliasLoader(yaml.SafeLoader):
    def compose_node(self, parent, index):
        if self.check_event(yaml.events.AliasEvent):
            raise yaml.YAMLError("aliases are not allowed")
        event = self.peek_event()
        if getattr(event, "anchor", None):
            raise yaml.YAMLError("anchors are not allowed")
        return super().compose_node(parent, index)


def _depth(node, level=0) -> int:
    if level > MAX_DEPTH:
        return level
    if isinstance(node, dict):
        return max([_depth(v, level + 1) for v in node.values()] or [level])
    if isinstance(node, list):
        return max([_depth(v, level + 1) for v in node] or [level])
    return level


def parse_lyricsfile(text: str, provider: str = "LRCLIB") -> Lyrics | None:
    if not text or len(text) > MAX_CHARS:
        return None
    try:
        data = yaml.load(text, Loader=_NoAliasLoader)  # noqa: S506 - SafeLoader subclass
    except yaml.YAMLError:
        return None
    if not isinstance(data, dict) or _depth(data) > MAX_DEPTH:
        return None
    rows = data.get("lines")
    if isinstance(rows, list) and rows:
        lines = []
        for row in rows:
            if not isinstance(row, dict) or "start_ms" not in row:
                continue
            words = []
            for w in row.get("words") or []:
                if isinstance(w, dict) and "start_ms" in w and "text" in w:
                    words.append(LyricWord(int(w["start_ms"]), str(w["text"])))
            text_line = str(row.get("text") or "".join(w.text for w in words)).strip()
            lines.append(LyricLine(int(row["start_ms"]), int(row["end_ms"]) if row.get("end_ms") is not None else None,
                                   text_line or "♫", words))
        if lines:
            lines.sort(key=lambda l: l.start_ms)
            sync = SyncType.RICH if any(l.words for l in lines) else SyncType.LINE
            return Lyrics(provider, sync, lines)
    plain = data.get("plain")
    if isinstance(plain, str) and plain.strip():
        return Lyrics(provider, SyncType.UNSYNCED, [LyricLine(0, None, t) for t in plain.splitlines()])
    return None
