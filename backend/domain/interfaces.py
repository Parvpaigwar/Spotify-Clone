"""Contracts between services and providers (≈ SimpMusic's repository interfaces in core/domain)."""

from typing import Protocol

from .models import Lyrics, StreamFormat, Track


class ProviderBlocked(Exception):
    """The provider refused us (Cloudflare 403, bot check). The chain moves on; we never try to evade it."""


class UpstreamError(Exception):
    def __init__(self, code: str, message: str, source: str = "youtube", status: int = 502, extra: dict | None = None):
        super().__init__(message)
        self.code, self.message, self.source, self.status = code, message, source, status
        self.extra = extra or {}  # more fields for the error JSON (e.g. attemptsLeft)


class LyricsProvider(Protocol):
    name: str

    def find(self, track: Track) -> Lyrics | None: ...


class StreamResolver(Protocol):
    def resolve(self, video_id: str, preferred_itags: list[int]) -> StreamFormat: ...


class MusicCatalog(Protocol):
    def search(self, query: str, params: str | None = None) -> dict: ...

    def browse(self, browse_id: str, params: str | None = None) -> dict: ...

    def next(self, video_id: str | None = None, playlist_id: str | None = None, continuation: str | None = None) -> dict: ...
