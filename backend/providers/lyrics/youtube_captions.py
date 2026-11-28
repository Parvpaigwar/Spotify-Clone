"""YOUTUBE provider: the video's timed captions (json3) if it has real ones, else YouTube Music's own Lyrics tab
(`next` -> MPLY… browse id -> plain text). Only for real YouTube video ids."""

from domain.models import LyricLine, Lyrics, SyncType
from domain.lrc import plain_lyrics


class YouTubeLyricsProvider:
    name = "YOUTUBE"

    def __init__(self, innertube_factory):
        self.innertube_factory = innertube_factory  # injected by the service layer (cookie-aware client)

    def find(self, track):
        if not track.video_id or ":" in track.video_id:
            return None
        from providers.youtube import parsers, streams

        try:
            events = streams.captions(track.video_id)
        except Exception:
            events = None
        if events:
            lines = []
            for e in events:
                text = "".join(s.get("utf8", "") for s in e.get("segs", []) or []).replace("\n", " ").strip()
                if text and "tStartMs" in e:
                    start = int(e["tStartMs"])
                    lines.append(LyricLine(start, start + int(e.get("dDurationMs", 0)) or None, text))
            if len(lines) >= 4:
                return Lyrics(self.name, SyncType.LINE, lines, provider_id=f"cc:{track.video_id}")

        client = self.innertube_factory()
        tab = parsers.parse_next(client.next(track.video_id)).get("lyricsBrowseId")
        if not tab:
            return None
        text = parsers.parse_lyrics_tab(client.browse(tab))
        lyr = plain_lyrics(text or "", self.name)
        if lyr:
            lyr.provider_id = tab
        return lyr
