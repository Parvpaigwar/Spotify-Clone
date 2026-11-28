"""Search, home, browse pages, radio queue (≈ SimpMusic Search/Home/Album/Artist/Playlist/Song repositories).

Responses are cached briefly (Django cache) so repeated navigation doesn't hit InnerTube again;
songs seen in results are upserted into the Song table so likes/history/analytics can reference them.
"""

import urllib.parse

from django.core.cache import cache

from domain.interfaces import UpstreamError
from domain.models import collection_json, shelf_json, track_json
from providers.youtube import parsers

from .accounts_service import innertube, youtube_cookie
from .auth_service import current_user_id
from .library_service import remember_tracks

# Search filter params (opaque protobuf, same values the YouTube Music web app sends)
FILTERS = {
    "songs": "EgWKAQIIAWoMEAMQBBAJEA4QChAF",
    "videos": "EgWKAQIQAWoMEAMQBBAJEA4QChAF",
    "albums": "EgWKAQIYAWoMEAMQBBAJEA4QChAF",
    "artists": "EgWKAQIgAWoMEAMQBBAJEA4QChAF",
    "playlists": urllib.parse.unquote("EgeKAQQoAEABagwQAxAEEAkQDhAKEAU%3D"),
    # podcasts -> collections (kind "playlist", browseId MPSP… = show page); episodes -> tracks
    # (videoType MUSIC_VIDEO_TYPE_PODCAST_EPISODE, album = the show). Same params as ytmusicapi.
    "podcasts": urllib.parse.unquote("EgWKAQJQAWoKEAoQAxAEEAkQBQ%3D%3D"),
    "episodes": urllib.parse.unquote("EgWKAQJIAWoKEAoQAxAEEAkQBQ%3D%3D"),
}
SEARCH_TTL, HOME_TTL, PAGE_TTL = 600, 1800, 3600


def _signed() -> str:
    # anonymous answers are shared; a signed-in user's (personal Home etc.) are cached for that user only
    return f"u{current_user_id.get()}" if youtube_cookie() else "a"


def _cached(key: str, ttl: int, fn):
    key = f"{key}:{_signed()}"
    if (hit := cache.get(key)) is not None:
        return hit
    value = fn()
    cache.set(key, value, ttl)
    return value


def search(query: str, filter: str | None = None, cont: str | None = None) -> dict:
    if filter and filter not in FILTERS:
        raise UpstreamError("BAD_REQUEST", f"filter must be one of {', '.join(FILTERS)}", status=400)

    def load():
        client = innertube()
        data = client.search_continuation(cont) if cont else client.search(query, FILTERS.get(filter))
        res = parsers.parse_search(data)
        remember_tracks(res["tracks"])
        return {
            "tracks": [track_json(t) for t in res["tracks"]],
            "collections": [collection_json(c) for c in res["collections"]],
            "shelves": [shelf_json(s) for s in res["shelves"]] if not filter and not cont else [],
            "continuation": res["continuation"],
        }

    return _cached(f"search:{filter}:{cont or query.lower()}", SEARCH_TTL, load)


def suggestions(text: str) -> list[str]:
    return _cached(f"sugg:{text.lower()}", SEARCH_TTL, lambda: parsers.parse_suggestions(innertube().suggestions(text)))


HOME_MIN_SHELVES, HOME_MAX_PAGES = 8, 4


def home(cont: str | None = None) -> dict:
    """FEmusic_home answers ~2 shelves per page; follow continuations until there are enough to fill a page."""
    def load():
        client = innertube()
        res = parsers.parse_browse_sections(client.browse_continuation(cont) if cont else client.browse("FEmusic_home"))
        shelves, token, pages = list(res["shelves"]), res["continuation"], 1
        while token and len(shelves) < HOME_MIN_SHELVES and pages < HOME_MAX_PAGES:
            more = parsers.parse_browse_sections(client.browse_continuation(token))
            shelves += more["shelves"]
            token, pages = more["continuation"], pages + 1
        for s in shelves:
            remember_tracks(s.tracks)
        return {"sections": [shelf_json(s) for s in shelves], "continuation": token}

    return _cached(f"home:{cont}", HOME_TTL, load)


def browse(browse_id: str, params: str | None = None) -> dict:
    def load():
        res = parsers.parse_browse_sections(innertube().browse(browse_id, params))
        return {"sections": [shelf_json(s) for s in res["shelves"]], "continuation": res["continuation"]}

    return _cached(f"browse:{browse_id}:{params}", HOME_TTL, load)


def _collection(browse_id: str, cont: str | None):
    client = innertube()
    res = parsers.parse_collection_page(client.browse_continuation(cont) if cont else client.browse(browse_id))
    remember_tracks(res["tracks"])
    return {
        "header": res["header"],
        "tracks": [track_json(t) for t in res["tracks"]],
        "more": [shelf_json(s) for s in res["more"]],
        "continuation": res["continuation"],
    }


def album(browse_id: str) -> dict:
    """Albums (MPRE…) and podcast shows (MPSP…: an episode's album link points at its show)."""
    if not browse_id.startswith(("MPRE", "MPSP")):
        raise UpstreamError("NOT_FOUND", "Album ids start with MPRE (podcast shows: MPSP)", status=404)
    return _cached(f"album:{browse_id}", PAGE_TTL, lambda: _collection(browse_id, None))


def playlist(playlist_id: str, cont: str | None = None) -> dict:
    # podcast shows (MPSP…, from the podcasts search filter) are browsed as they are; playlists need "VL"
    browse_id = playlist_id if playlist_id.startswith(("VL", "MPSP")) else f"VL{playlist_id}"
    return _cached(f"playlist:{browse_id}:{cont}", PAGE_TTL, lambda: _collection(browse_id, cont))


def artist(browse_id: str) -> dict:
    def load():
        res = parsers.parse_artist_page(innertube().browse(browse_id))
        for s in res["shelves"]:
            remember_tracks(s.tracks)
        return {
            "header": res["header"],
            "sections": [shelf_json(s) for s in res["shelves"]],
            "radioPlaylistId": res["radioPlaylistId"],
            "shufflePlaylistId": res["shufflePlaylistId"],
        }

    return _cached(f"artist:{browse_id}", PAGE_TTL, load)


def queue(video_id: str, playlist_id: str | None = None, cont: str | None = None) -> dict:
    """`next` -> up-next / radio. Song radio = RDAMVM<videoId> (§8). Not cached: continuation tokens are per session."""
    playlist_id = playlist_id or f"RDAMVM{video_id}"
    data = innertube().next(None if cont else video_id, playlist_id, cont)
    res = parsers.parse_next(data)
    remember_tracks(res["tracks"])
    return {
        "tracks": [track_json(t) for t in res["tracks"] if not t.is_live],
        "continuation": res["continuation"],
        "playlistId": res.get("playlistId") or playlist_id,
        "isRadio": playlist_id.startswith("RD") and not playlist_id.startswith("RDCLAK"),
        "lyricsBrowseId": res.get("lyricsBrowseId"),
        "relatedBrowseId": res.get("relatedBrowseId"),
    }


def song(video_id: str) -> dict:
    """One track's metadata: first row of its own `next` answer."""
    def load():
        res = parsers.parse_next(innertube().next(video_id))
        match = next((t for t in res["tracks"] if t.video_id == video_id), None)
        if not match:
            raise UpstreamError("NOT_FOUND", f"No song {video_id}", status=404)
        remember_tracks([match])
        return track_json(match)

    return _cached(f"song:{video_id}", PAGE_TTL, load)


def match(title: str, artist: str, duration: int | None) -> dict | None:
    """Find the YouTube Music song for a title/artist (used for Marrow's old iTunes cards). Same rules as lyrics:
    duration ±3 s, version words, title Dice >= 0.6, one artist in common; falls back to the top song result."""
    from domain.track_match import match_score

    res = search(f"{title} {artist}".strip(), "songs")
    best, best_score = None, 0.0
    for t in res["tracks"]:
        score = match_score(title, [artist], duration, t["title"], [a["name"] for a in t["artists"]], t["durationS"])
        if score > best_score:
            best, best_score = t, score
    if best is None and res["tracks"]:
        loose = [t for t in res["tracks"] if match_score(title, [artist], None, t["title"], [a["name"] for a in t["artists"]], None) > 0]
        best = (loose or res["tracks"])[0]
    return best
