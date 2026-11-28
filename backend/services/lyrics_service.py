"""Lyrics fallback chain (≈ SimpMusic SharedViewModel.getLyricsFromFormat, §9.2 and §15.10).

The trace (provider -> hit / miss / blocked / error / disabled) is returned with every answer so the research can
measure provider hit rates (§22.3). Each provider call is also a PERF line / ResearchTrace row.
"""

import logging
import time

from django.conf import settings

from common.perf import perf
from domain.interfaces import ProviderBlocked
from domain.lrc import parse_lrc, plain_lyrics
from domain.models import ArtistRef, Lyrics, Track
from providers.lyrics.betterlyrics import BetterLyricsProvider
from providers.lyrics.lrclib import LrclibProvider
from providers.lyrics.simpmusic import SimpMusicLyricsProvider
from providers.lyrics.youtube_captions import YouTubeLyricsProvider
from ytmusic.models import DeletedLyrics, LyricsCache

from .accounts_service import innertube

log = logging.getLogger("lyrics")

PROVIDERS = {
    "SIMPMUSIC": SimpMusicLyricsProvider(),
    "LRCLIB": LrclibProvider(),
    "BETTER_LYRICS": BetterLyricsProvider(),
    "YOUTUBE": YouTubeLyricsProvider(innertube),
}
# SimpMusic's order per main provider. SPOTIFY sits where SimpMusic has it but is disabled (no sp_dc, §10).
ORDER = {
    "SIMPMUSIC": ["SIMPMUSIC", "SPOTIFY", "LRCLIB", "BETTER_LYRICS"],
    "LRCLIB": ["LRCLIB", "BETTER_LYRICS"],
    "YOUTUBE": ["YOUTUBE", "SIMPMUSIC", "SPOTIFY", "LRCLIB"],
    "BETTER_LYRICS": ["BETTER_LYRICS", "SIMPMUSIC", "SPOTIFY", "LRCLIB"],
}
MAIN_PROVIDERS = list(ORDER)


def _cache_to_domain(c: LyricsCache) -> Lyrics:
    return Lyrics.from_json({"provider": c.provider, "syncType": c.sync_type, "providerId": c.provider_id, "lines": c.lines})


def _save(key: str, lyr: Lyrics) -> None:
    data = lyr.to_json()
    LyricsCache.objects.update_or_create(
        video_id=key,
        defaults={"provider": lyr.provider, "provider_id": lyr.provider_id or "", "sync_type": data["syncType"], "lines": data["lines"]},
    )


def _rejected(key: str, lyr: Lyrics) -> bool:
    return DeletedLyrics.objects.filter(video_id=key, provider=lyr.provider, provider_id=lyr.provider_id or "").exists()


def get_lyrics(key: str, track: Track, main: str = "SIMPMUSIC", refresh: bool = False, skip_youtube: bool = False):
    """skip_youtube: the app fetches YouTube lyrics on the device (`youtube=0`), or the server has no YouTube
    pipeline (settings.YOUTUBE_PIPELINE off). The YOUTUBE step then shows as "skipped" in the trace."""
    skip_youtube = skip_youtube or not settings.YOUTUBE_PIPELINE
    if track.is_live:
        return None, [{"provider": "LIVE", "result": "skipped"}]
    if not refresh and (cached := LyricsCache.objects.filter(video_id=key).first()):
        return _cache_to_domain(cached), [{"provider": "OFFLINE", "result": "hit", "source": cached.provider}]
    trace = []
    for name in ORDER.get(main, ORDER["SIMPMUSIC"]):
        if name == "YOUTUBE" and skip_youtube:
            trace.append({"provider": name, "result": "skipped"})
            continue
        if not settings.FEATURES.get(name, True) or name not in PROVIDERS:
            trace.append({"provider": name, "result": "disabled"})
            continue
        provider = PROVIDERS[name]
        started = time.perf_counter()
        result, lyr = "miss", None
        try:
            lyr = provider.find(track)
            if lyr and _rejected(key, lyr):
                lyr, result = None, "rejected"
            elif lyr:
                result = "hit"
        except ProviderBlocked:
            result = "blocked"
        except Exception as e:
            log.warning("lyrics %s failed: %s", name, type(e).__name__)
            result = "error"
        ms = (time.perf_counter() - started) * 1000
        perf("lyrics", ms, video=key, provider=name, result=result, sync=lyr.sync_type.value if lyr else "")
        trace.append({"provider": name, "result": result, "ms": int(ms), **({"sync": lyr.sync_type.value} if lyr else {})})
        if lyr:
            _save(key, lyr)
            return lyr, trace
    return None, trace


def track_from_params(key: str, title: str, artist: str, duration) -> Track:
    artists = [ArtistRef(a.strip()) for a in (artist or "").split(",") if a.strip()]
    try:
        dur = int(float(duration)) if duration else None
    except ValueError:
        dur = None
    return Track(video_id=key, title=title or "", artists=artists, duration_s=dur)


def delete(key: str) -> None:
    """'Wrong lyrics': remember the provider copy so the chain skips it, and clear the cache."""
    cached = LyricsCache.objects.filter(video_id=key).first()
    if cached:
        DeletedLyrics.objects.get_or_create(video_id=key, provider=cached.provider, provider_id=cached.provider_id or "")
        cached.delete()


def add_user_lyrics(key: str, text: str) -> Lyrics | None:
    lyr = parse_lrc(text, "OFFLINE") or plain_lyrics(text, "OFFLINE")
    if lyr:
        lyr.provider_id = "user"
        _save(key, lyr)
    return lyr
