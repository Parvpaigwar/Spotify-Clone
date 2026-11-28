"""Resolve + cache stream formats (≈ SimpMusic StreamRepositoryImpl + NewFormatEntity, §6.7, §15.9).

The resolved URL lives only in the process cache until ~5 min before it expires; the DB keeps the metadata
(itag, bitrate, source tier) for research, never the URL.
"""

import time

from django.core.cache import cache

from common.itags import preference
from providers.youtube import streams
from ytmusic.models import StreamFormatRecord

from .writer import background


def _key(video_id: str, quality: str) -> str:
    return f"fmt:{video_id}:{quality}"


def get_format(video_id: str, quality: str = "normal", skip_tiers: int = 0, fresh: bool = False):
    key = _key(video_id, quality)
    fmt = cache.get(key)
    if fmt and fmt.expires_at > time.time() + 60 and not skip_tiers and not fresh:
        return fmt
    with streams.lock_for(video_id):  # the browser fires several Range requests at once: resolve only once
        fmt = cache.get(key)
        if fmt and fmt.expires_at > time.time() + 60 and not skip_tiers and (not fresh or time.time() - getattr(fmt, "resolved_at", 0) < 5):
            return fmt  # (fresh: another request re-resolved it a moment ago)
        fmt = streams.resolve(video_id, preference(quality), skip_tiers=skip_tiers)
        fmt.resolved_at = time.time()
        cache.set(key, fmt, max(60, fmt.expires_at - int(time.time())))
    record = dict(itag=fmt.itag, mime_type=fmt.mime_type[:96], bitrate=fmt.bitrate, content_length=fmt.content_length,
                  source=fmt.source, expires_at=fmt.expires_at)
    background(lambda: StreamFormatRecord.objects.update_or_create(video_id=video_id, defaults=record))
    return fmt


def invalidate(video_id: str, quality: str = "normal") -> None:
    cache.delete(_key(video_id, quality))


def tier_of(fmt) -> int:
    client = fmt.source.split(":", 1)[-1]
    for i, tier in enumerate(streams.TIERS, start=1):
        if (tier or "default") == client:
            return i
    return 1
