"""Domain models (≈ SimpMusic core/domain). Plain dataclasses: no Django imports in this package."""

from dataclasses import asdict, dataclass, field
from enum import Enum


class MusicVideoType(str, Enum):
    ATV = "MUSIC_VIDEO_TYPE_ATV"  # song (audio track)
    OMV = "MUSIC_VIDEO_TYPE_OMV"  # official music video
    UGC = "MUSIC_VIDEO_TYPE_UGC"  # user upload
    PODCAST = "MUSIC_VIDEO_TYPE_PODCAST_EPISODE"


@dataclass
class ArtistRef:
    name: str
    browse_id: str | None = None


@dataclass
class AlbumRef:
    name: str
    browse_id: str | None = None


@dataclass
class Track:
    video_id: str
    title: str
    artists: list[ArtistRef] = field(default_factory=list)
    album: AlbumRef | None = None
    duration_s: int | None = None
    thumbnails: list[str] = field(default_factory=list)  # small -> large
    video_type: MusicVideoType | None = None  # None = YouTube did not say
    is_live: bool = False
    is_explicit: bool = False
    plays: str | None = None  # "455M plays" when YouTube shows it

    @property
    def artist_names(self) -> list[str]:
        return [a.name for a in self.artists]


@dataclass
class Collection:
    """Album / single / EP / playlist / artist card (musicTwoRowItemRenderer or a search row)."""

    kind: str  # album | playlist | artist
    browse_id: str
    title: str
    subtitle: str = ""
    thumbnails: list[str] = field(default_factory=list)
    playlist_id: str | None = None  # for albums/playlists: what to play


@dataclass
class Shelf:
    title: str
    tracks: list[Track] = field(default_factory=list)
    collections: list[Collection] = field(default_factory=list)
    more_browse_id: str | None = None


@dataclass
class StreamFormat:
    video_id: str
    itag: int
    mime_type: str
    bitrate: int | None
    sample_rate: int | None
    content_length: int | None
    loudness_db: float | None
    url: str  # NEVER returned to the client (contains the extractor's IP); proxied instead
    expires_at: int  # unix seconds
    source: str  # "yt-dlp:default", "yt-dlp:android", ...
    headers: dict = field(default_factory=dict)

    def public(self) -> dict:
        data = asdict(self)
        data.pop("url")
        data.pop("headers")
        return data


class SyncType(str, Enum):
    RICH = "RICH_SYNCED"
    LINE = "LINE_SYNCED"
    UNSYNCED = "UNSYNCED"


@dataclass
class LyricWord:
    start_ms: int
    text: str


@dataclass
class LyricLine:
    start_ms: int
    end_ms: int | None
    text: str
    words: list[LyricWord] = field(default_factory=list)


@dataclass
class Lyrics:
    provider: str  # SIMPMUSIC | LRCLIB | BETTER_LYRICS | YOUTUBE | SPOTIFY | OFFLINE
    sync_type: SyncType
    lines: list[LyricLine]
    provider_id: str | None = None

    def to_json(self) -> dict:
        return {
            "provider": self.provider,
            "syncType": self.sync_type.value,
            "providerId": self.provider_id,
            "lines": [
                {
                    "startMs": line.start_ms,
                    "endMs": line.end_ms,
                    "text": line.text,
                    "words": [{"startMs": w.start_ms, "text": w.text} for w in line.words],
                }
                for line in self.lines
            ],
        }

    @classmethod
    def from_json(cls, data: dict) -> "Lyrics":
        return cls(
            provider=data["provider"],
            sync_type=SyncType(data["syncType"]),
            provider_id=data.get("providerId"),
            lines=[
                LyricLine(
                    l["startMs"], l.get("endMs"), l["text"], [LyricWord(w["startMs"], w["text"]) for w in l.get("words", [])]
                )
                for l in data["lines"]
            ],
        )


# ---------- JSON for the REST API (camelCase, mirrors frontend/src/app/core/ytmusic models) ----------


def track_json(t: Track) -> dict:
    return {
        "videoId": t.video_id,
        "title": t.title,
        "artists": [{"name": a.name, "browseId": a.browse_id} for a in t.artists],
        "album": {"name": t.album.name, "browseId": t.album.browse_id} if t.album else None,
        "durationS": t.duration_s,
        "thumbnails": t.thumbnails,
        "videoType": t.video_type.value if t.video_type else None,
        "isLive": t.is_live,
        "isExplicit": t.is_explicit,
        "plays": t.plays,
    }


def collection_json(c: Collection) -> dict:
    return {
        "kind": c.kind,
        "browseId": c.browse_id,
        "title": c.title,
        "subtitle": c.subtitle,
        "thumbnails": c.thumbnails,
        "playlistId": c.playlist_id,
    }


def shelf_json(s: Shelf) -> dict:
    return {
        "title": s.title,
        "tracks": [track_json(t) for t in s.tracks],
        "collections": [collection_json(c) for c in s.collections],
        "moreBrowseId": s.more_browse_id,
    }
