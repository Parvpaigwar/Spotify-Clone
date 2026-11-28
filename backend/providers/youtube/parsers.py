"""Renderer tree -> domain parsers (≈ SimpMusic kotlinYtmusicScraper/pages/*, §5.7 and §15.6).

Rules learned from SimpMusic's changelog:
- read musicVideoType from every known place;
- `next` rows may be wrapped in playlistPanelVideoWrapperRenderer;
- one odd item/shelf must never blank a whole page: every item parser returns None instead of raising.
"""

import logging
import re

from common.text import best_thumbnail, parse_duration
from domain.models import AlbumRef, ArtistRef, Collection, MusicVideoType, Shelf, Track

log = logging.getLogger("youtube")
SEPARATORS = {" • ", " · ", ", ", " & ", " and ", " x "}
PAGE_KIND = {
    "MUSIC_PAGE_TYPE_ALBUM": "album",
    "MUSIC_PAGE_TYPE_PLAYLIST": "playlist",
    "MUSIC_PAGE_TYPE_ARTIST": "artist",
    "MUSIC_PAGE_TYPE_USER_CHANNEL": "artist",
    "MUSIC_PAGE_TYPE_LIBRARY_ARTIST": "artist",
    "MUSIC_PAGE_TYPE_PODCAST_SHOW_DETAIL_PAGE": "playlist",
    "MUSIC_PAGE_TYPE_AUDIOBOOK": "album",
}
PODCAST_SHOW_PAGE = "MUSIC_PAGE_TYPE_PODCAST_SHOW_DETAIL_PAGE"
KIND_WORDS = {"song", "songs", "video", "videos", "album", "single", "ep", "playlist", "artist", "episode", "podcast", "profile"}


# ---------- tiny helpers ----------
def dig(obj, *path, default=None):
    for p in path:
        try:
            obj = obj[p]
        except (KeyError, IndexError, TypeError):
            return default
    return obj if obj is not None else default


def runs(obj) -> list[dict]:
    return (obj or {}).get("runs", []) or []


def runs_text(obj) -> str:
    if isinstance(obj, dict) and "simpleText" in obj:
        return obj["simpleText"]
    return "".join(r.get("text", "") for r in runs(obj))


def find_all(node, key: str, out: list | None = None) -> list:
    out = [] if out is None else out
    if isinstance(node, dict):
        for k, v in node.items():
            if k == key:
                out.append(v)
            find_all(v, key, out)
    elif isinstance(node, list):
        for x in node:
            find_all(x, key, out)
    return out


def thumbs(obj) -> list[str]:
    for path in (
        ("thumbnail", "musicThumbnailRenderer", "thumbnail", "thumbnails"),
        ("thumbnailRenderer", "musicThumbnailRenderer", "thumbnail", "thumbnails"),
        ("thumbnail", "croppedSquareThumbnailRenderer", "thumbnail", "thumbnails"),
        ("thumbnail", "thumbnails"),
        ("foregroundThumbnail", "musicThumbnailRenderer", "thumbnail", "thumbnails"),
    ):
        if found := dig(obj, *path):
            return [t["url"] for t in found if t.get("url")]
    return []


def video_type_of(*endpoints) -> MusicVideoType | None:
    for we in endpoints:
        value = dig(we, "watchEndpointMusicSupportedConfigs", "watchEndpointMusicConfig", "musicVideoType")
        if value in MusicVideoType._value2member_map_:
            return MusicVideoType(value)
    return None


def words_duration(text: str | None) -> int | None:
    """Podcast lengths: '36 min' -> 2160, '2 hr 6 min' -> 7560, '45 sec' -> 45; anything else -> None."""
    parts = re.findall(r"(\d+)\s*(hr|hour|hours|min|mins|minute|minutes|sec|secs|second|seconds)\b", text or "")
    if not parts:
        return None
    unit = {"h": 3600, "m": 60, "s": 1}
    return sum(int(n) * unit[u[0]] for n, u in parts)


# Release dates on podcast episode rows: "Sep 1", "Jul 20, 2020", "1d ago", "3 weeks ago"
EPISODE_DATE = re.compile(
    r"(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]* \d{1,2}(, \d{4})?|\d+\s*[a-z]+ ago", re.IGNORECASE)


def _podcast_artists(t: Track) -> None:
    """Episode rows (MUSIC_VIDEO_TYPE_PODCAST_EPISODE) carry the release date where songs carry artists: drop
    unlinked artist names that are dates; if no artist is left and the row names its show (album = MPSP… show),
    the show's name becomes the artist (without a link: the show page is reached through the album link)."""
    if t.video_type != MusicVideoType.PODCAST:
        return
    t.artists = [a for a in t.artists if a.browse_id or not EPISODE_DATE.fullmatch(a.name.strip())]
    if not t.artists and t.album and (t.album.browse_id or "").startswith("MPSP"):
        t.artists = [ArtistRef(t.album.name, None)]


def browse_of(run_or_item) -> tuple[str | None, str | None]:
    be = dig(run_or_item, "navigationEndpoint", "browseEndpoint") or {}
    page = dig(be, "browseEndpointContextSupportedConfigs", "browseEndpointContextMusicConfig", "pageType")
    return be.get("browseId"), page


def _artists_album_duration(run_list: list[dict]):
    """Split a subtitle run list into artists / album / duration / plays (skipping 'Song • ' kind labels)."""
    artists, album, duration, plays = [], None, None, None
    for i, run in enumerate(run_list):
        text = run.get("text", "")
        if text in SEPARATORS or not text.strip():
            continue
        bid, page = browse_of(run)
        if bid and (bid.startswith("UC") or page in ("MUSIC_PAGE_TYPE_ARTIST", "MUSIC_PAGE_TYPE_USER_CHANNEL")):
            artists.append(ArtistRef(text, bid))
        elif bid and (bid.startswith("MPRE") or page == "MUSIC_PAGE_TYPE_ALBUM"):
            album = AlbumRef(text, bid)
        elif bid and (bid.startswith("MPSP") or page == PODCAST_SHOW_PAGE):
            album = AlbumRef(text, bid)  # podcast episode row: the show plays the album's role (link = show page)
        elif (d := parse_duration(text)) is not None:
            duration = d
        elif text.endswith((" plays", " views")):
            plays = text
        elif i == 0 and text.lower() in KIND_WORDS:
            continue
        elif not bid and not text[:1].isdigit():
            artists.append(ArtistRef(text, None))  # artist without a page (common on album rows)
    return artists, album, duration, plays


# ---------- item parsers ----------
def parse_responsive_item(r: dict) -> Track | Collection | None:
    """musicResponsiveListItemRenderer -> Track (has a videoId) or Collection (album/artist/playlist row)."""
    try:
        cols = [dig(c, "musicResponsiveListItemFlexColumnRenderer", "text") or {} for c in r.get("flexColumns", [])]
        if not cols or not runs(cols[0]):
            return None
        first = runs(cols[0])[0]
        we = dig(first, "navigationEndpoint", "watchEndpoint") or {}
        overlay_we = dig(r, "overlay", "musicItemThumbnailOverlayRenderer", "content", "musicPlayButtonRenderer",
                         "playNavigationEndpoint", "watchEndpoint") or {}
        video_id = we.get("videoId") or dig(r, "playlistItemData", "videoId") or overlay_we.get("videoId")
        title = runs_text(cols[0])
        sub_runs = [run for c in cols[1:] for run in (runs(c) + [{"text": " • "}])]
        if video_id:
            artists, album, duration, plays = _artists_album_duration(sub_runs)
            if duration is None:
                for fc in r.get("fixedColumns", []):
                    duration = parse_duration(runs_text(dig(fc, "musicResponsiveListItemFixedColumnRenderer", "text")))
                    if duration is not None:
                        break
            badges = r.get("badges", []) or []
            track = Track(
                video_id=video_id, title=title, artists=artists, album=album, duration_s=duration,
                thumbnails=thumbs(r), video_type=video_type_of(we, overlay_we),
                is_live=any("liveBadgeRenderer" in b for b in badges),
                is_explicit=any(dig(b, "musicInlineBadgeRenderer", "icon", "iconType") == "MUSIC_EXPLICIT_BADGE" for b in badges),
                plays=plays,
            )
            _podcast_artists(track)
            return track
        bid, page = browse_of(r)
        if not bid:
            return None
        kind = PAGE_KIND.get(page) or ("artist" if bid.startswith("UC") else "album" if bid.startswith("MPRE") else "playlist")
        subtitle = "".join(x.get("text", "") for x in sub_runs[:-1])
        return Collection(kind, bid, title, subtitle.strip(" •"), thumbs(r))
    except Exception:  # never let one item abort a list
        log.debug("skipped unreadable responsive item", exc_info=True)
        return None


def parse_two_row(r: dict) -> Track | Collection | None:
    """musicTwoRowItemRenderer (home / carousel cards)."""
    try:
        title = runs_text(r.get("title"))
        sub = runs(r.get("subtitle"))
        nav = r.get("navigationEndpoint", {})
        we = nav.get("watchEndpoint")
        if we and we.get("videoId"):
            artists, album, duration, plays = _artists_album_duration(sub)
            return Track(we["videoId"], title, artists, album, duration, thumbs(r), video_type_of(we), plays=plays)
        bid, page = browse_of(r)
        if not bid:
            return None
        kind = PAGE_KIND.get(page) or ("artist" if bid.startswith("UC") else "album" if bid.startswith("MPRE") else "playlist")
        play_id = dig(r, "thumbnailOverlay", "musicItemThumbnailOverlayRenderer", "content", "musicPlayButtonRenderer",
                      "playNavigationEndpoint", "watchPlaylistEndpoint", "playlistId")
        return Collection(kind, bid, title, runs_text(r.get("subtitle")), thumbs(r), play_id)
    except Exception:
        log.debug("skipped unreadable two-row item", exc_info=True)
        return None


def parse_panel_video(item: dict) -> Track | None:
    """playlistPanelVideoRenderer, or the wrapper signed-in `next` responses use for ~80% of rows."""
    v = item.get("playlistPanelVideoRenderer") or dig(
        item, "playlistPanelVideoWrapperRenderer", "primaryRenderer", "playlistPanelVideoRenderer"
    )
    if not v or not v.get("videoId"):
        return None
    try:
        artists, album, _, _ = _artists_album_duration(runs(v.get("longBylineText")))
        if not artists:
            artists, album, _, _ = _artists_album_duration(runs(v.get("shortBylineText")))
        we = dig(v, "navigationEndpoint", "watchEndpoint") or {}
        badges = v.get("badges", []) or []
        return Track(
            video_id=v["videoId"], title=runs_text(v.get("title")), artists=artists, album=album,
            duration_s=parse_duration(runs_text(v.get("lengthText"))), thumbnails=thumbs(v),
            video_type=video_type_of(we), is_live=any("liveBadgeRenderer" in b for b in badges),
        )
    except Exception:
        log.debug("skipped unreadable panel video", exc_info=True)
        return None


def parse_multi_row(r: dict) -> Track | None:
    """musicMultiRowListItemRenderer: a podcast episode row on a show page (MPSP…). Length is in words."""
    try:
        we = dig(r, "onTap", "watchEndpoint") or dig(r, "overlay", "musicItemThumbnailOverlayRenderer", "content",
                                                   "musicPlayButtonRenderer", "playNavigationEndpoint", "watchEndpoint") or {}
        if not we.get("videoId"):
            return None
        progress = dig(r, "playbackProgress", "musicPlaybackProgressRenderer") or {}
        return Track(
            video_id=we["videoId"], title=runs_text(r.get("title")), artists=[], album=None,
            duration_s=words_duration(runs_text(progress.get("durationText"))), thumbnails=thumbs(r),
            video_type=video_type_of(we) or MusicVideoType.PODCAST,
        )
    except Exception:
        log.debug("skipped unreadable multi-row item", exc_info=True)
        return None


def parse_item(wrapper: dict):
    if "musicResponsiveListItemRenderer" in wrapper:
        return parse_responsive_item(wrapper["musicResponsiveListItemRenderer"])
    if "musicTwoRowItemRenderer" in wrapper:
        return parse_two_row(wrapper["musicTwoRowItemRenderer"])
    if "playlistPanelVideoRenderer" in wrapper or "playlistPanelVideoWrapperRenderer" in wrapper:
        return parse_panel_video(wrapper)
    if "musicMultiRowListItemRenderer" in wrapper:
        return parse_multi_row(wrapper["musicMultiRowListItemRenderer"])
    return None


def _add(shelf: Shelf, item):
    if isinstance(item, Track):
        shelf.tracks.append(item)
    elif isinstance(item, Collection):
        shelf.collections.append(item)


def _continuation_token(node) -> str | None:
    for key in ("nextContinuationData", "reloadContinuationData", "nextRadioContinuationData"):
        if found := find_all(node, key):
            return found[0].get("continuation")
    if found := find_all(node, "continuationCommand"):
        return found[0].get("token")
    return None


# ---------- shelves ----------
def parse_section(section: dict) -> list[Shelf]:
    """One entry of sectionListRenderer.contents -> 0..n shelves. Unknown renderers are skipped."""
    out = []
    for kind, body in section.items():
        try:
            if kind == "musicCarouselShelfRenderer":
                hdr = dig(body, "header", "musicCarouselShelfBasicHeaderRenderer") or {}
                shelf = Shelf(runs_text(hdr.get("title")) or "", more_browse_id=browse_of(dig(hdr, "moreContentButton", "buttonRenderer") or {})[0])
                for w in body.get("contents", []):
                    _add(shelf, parse_item(w))
                out.append(shelf)
            elif kind in ("musicShelfRenderer", "musicPlaylistShelfRenderer"):
                shelf = Shelf(runs_text(body.get("title")) or "")
                for w in body.get("contents", []):
                    _add(shelf, parse_item(w))
                bottom = dig(body, "bottomEndpoint", "browseEndpoint", "browseId")
                shelf.more_browse_id = bottom
                out.append(shelf)
            elif kind == "itemSectionRenderer":
                shelf = Shelf("")
                for w in body.get("contents", []):
                    if isinstance(w, dict) and any(k in w for k in ("musicShelfRenderer", "musicCarouselShelfRenderer")):
                        out.extend(parse_section(w))
                    else:
                        _add(shelf, parse_item(w))
                if shelf.tracks or shelf.collections:
                    out.append(shelf)
            elif kind == "musicCardShelfRenderer":  # search "top result" card
                shelf = Shelf("Top result")
                title_run = (runs(body.get("title")) or [{}])[0]
                we = dig(title_run, "navigationEndpoint", "watchEndpoint")
                if we and we.get("videoId"):
                    artists, album, duration, plays = _artists_album_duration(runs(body.get("subtitle")))
                    shelf.tracks.append(Track(we["videoId"], title_run.get("text", ""), artists, album, duration, thumbs(body), video_type_of(we), plays=plays))
                else:
                    bid, page = browse_of(title_run)
                    if bid:
                        shelf.collections.append(Collection(PAGE_KIND.get(page, "artist"), bid, title_run.get("text", ""),
                                                            runs_text(body.get("subtitle")), thumbs(body)))
                for w in body.get("contents", []) or []:
                    _add(shelf, parse_item(w))
                out.append(shelf)
            elif kind == "gridRenderer":
                shelf = Shelf(runs_text(dig(body, "header", "gridHeaderRenderer", "title")))
                for w in body.get("items", []):
                    _add(shelf, parse_item(w))
                out.append(shelf)
        except Exception:
            log.warning("skipped unreadable shelf %s", kind)
    return [s for s in out if s.tracks or s.collections]


def _section_list(node) -> list[dict]:
    lists = find_all(node, "sectionListRenderer")
    return [c for sl in lists for c in sl.get("contents", [])]


def parse_search(data: dict) -> dict:
    """Search -> {shelves, tracks, collections, continuation}. Works for old (musicShelfRenderer) and new
    (itemSectionRenderer per row) layouts, and for search continuations (musicShelfContinuation)."""
    shelves: list[Shelf] = []
    if cont := dig(data, "continuationContents", "musicShelfContinuation"):
        shelves = parse_section({"musicShelfRenderer": cont})
        token = _continuation_token(cont.get("continuations"))
    else:
        tab = dig(data, "contents", "tabbedSearchResultsRenderer", "tabs", 0, "tabRenderer", "content") or data
        for section in _section_list(tab):
            shelves.extend(parse_section(section))
        token = None
        for shelf_body in find_all(tab, "musicShelfRenderer"):
            token = token or _continuation_token(shelf_body.get("continuations"))
    tracks, collections, seen = [], [], set()
    for s in shelves:
        for t in s.tracks:
            if t.video_id not in seen:
                seen.add(t.video_id)
                tracks.append(t)
        for c in s.collections:
            if c.browse_id not in seen:
                seen.add(c.browse_id)
                collections.append(c)
    return {"shelves": shelves, "tracks": tracks, "collections": collections, "continuation": token}


def parse_browse_sections(data: dict) -> dict:
    """Home / explore / charts / moods -> {shelves, continuation}."""
    if cont := dig(data, "continuationContents", "sectionListContinuation"):
        shelves = [s for section in cont.get("contents", []) for s in parse_section(section)]
        return {"shelves": shelves, "continuation": _continuation_token(cont.get("continuations"))}
    shelves = [s for section in _section_list(data.get("contents")) for s in parse_section(section)]
    token = None
    for sl in find_all(data.get("contents"), "sectionListRenderer"):
        token = token or _continuation_token(sl.get("continuations"))
    return {"shelves": shelves, "continuation": token}


def parse_header(data: dict) -> dict:
    """Album / playlist / artist header -> {title, subtitle, description, thumbnails, artists, year, secondSubtitle}."""
    for key in ("musicResponsiveHeaderRenderer", "musicImmersiveHeaderRenderer", "musicVisualHeaderRenderer",
                "musicDetailHeaderRenderer", "musicEditablePlaylistDetailHeaderRenderer"):
        found = find_all(data, key)
        if found:
            h = found[0]
            if key == "musicEditablePlaylistDetailHeaderRenderer":
                h = dig(h, "header", "musicResponsiveHeaderRenderer") or dig(h, "header", "musicDetailHeaderRenderer") or h
            strap = runs(h.get("straplineTextOne"))
            artists = [ArtistRef(r["text"], browse_of(r)[0]) for r in strap if r.get("text") not in SEPARATORS]
            sub = runs_text(h.get("subtitle"))
            year = next((int(r["text"]) for r in runs(h.get("subtitle")) if r.get("text", "").isdigit() and len(r["text"]) == 4), None)
            desc = runs_text(dig(h, "description", "musicDescriptionShelfRenderer", "description")) or runs_text(h.get("description"))
            return {
                "title": runs_text(h.get("title")),
                "subtitle": sub,
                "secondSubtitle": runs_text(h.get("secondSubtitle")),
                "description": desc,
                "thumbnails": thumbs(h) or [t["url"] for t in (find_all(h.get("thumbnail"), "thumbnails") or [[]])[0]],
                "artists": [{"name": a.name, "browseId": a.browse_id} for a in artists],
                "year": year,
                "monthlyListeners": runs_text(h.get("monthlyListenerCount")),
            }
    return {"title": "", "subtitle": "", "secondSubtitle": "", "description": "", "thumbnails": [], "artists": [], "year": None}


def parse_collection_page(data: dict) -> dict:
    """Album (MPREb_…), playlist (VL…) or podcast show (MPSP…) page -> {header, tracks, more (other shelves), continuation}."""
    header = parse_header(data)
    tracks: list[Track] = []
    more: list[Shelf] = []
    token = None
    # musicShelfContinuation: next page of a podcast show (MPSP…, musicMultiRowListItemRenderer rows)
    if cont := dig(data, "continuationContents", "musicPlaylistShelfContinuation") or dig(data, "continuationContents", "musicShelfContinuation"):
        for w in cont.get("contents", []):
            if isinstance(item := parse_item(w), Track):
                tracks.append(item)
        token = _continuation_token(cont)
        return {"header": header, "tracks": tracks, "more": more, "continuation": token}
    if items := dig(data, "onResponseReceivedActions", 0, "appendContinuationItemsAction", "continuationItems"):
        for w in items:
            if isinstance(item := parse_item(w), Track):
                tracks.append(item)
        return {"header": header, "tracks": tracks, "more": more, "continuation": _continuation_token(items[-1:])}
    for section in _section_list(data.get("contents")):
        for kind in ("musicShelfRenderer", "musicPlaylistShelfRenderer"):
            if body := section.get(kind):
                for w in body.get("contents", []):
                    if isinstance(item := parse_item(w), Track):
                        tracks.append(item)
                token = token or _continuation_token(body.get("continuations")) or _continuation_token(body.get("contents", [])[-1:])
                break
        else:
            more.extend(parse_section(section))
    # Album rows have no cover and often no artist link: take them from the header
    head_artists = [ArtistRef(a["name"], a["browseId"]) for a in header["artists"]]
    for t in tracks:
        if not t.thumbnails:
            t.thumbnails = header["thumbnails"]
        if not t.artists:
            t.artists = list(head_artists)
        else:  # attach the header's artist links to rows that name the same artist without a link
            links = {a.name.lower(): a.browse_id for a in head_artists}
            for a in t.artists:
                a.browse_id = a.browse_id or links.get(a.name.lower())
    return {"header": header, "tracks": tracks, "more": more, "continuation": token}


def parse_artist_page(data: dict) -> dict:
    header = parse_header(data)
    shelves = [s for section in _section_list(data.get("contents")) for s in parse_section(section)]
    radio = dig(find_all(data, "startRadioButton"), 0, "buttonRenderer", "navigationEndpoint", "watchPlaylistEndpoint", "playlistId")
    shuffle = dig(find_all(data, "playButton"), 0, "buttonRenderer", "navigationEndpoint", "watchPlaylistEndpoint", "playlistId")
    return {"header": header, "shelves": shelves, "radioPlaylistId": radio, "shufflePlaylistId": shuffle}


def parse_next(data: dict) -> dict:
    """`next` -> {tracks, continuation, playlistId, lyricsBrowseId, relatedBrowseId}."""
    panel = dig(find_all(data, "playlistPanelRenderer"), 0) or dig(data, "continuationContents", "playlistPanelContinuation") or {}
    tracks = [t for t in (parse_panel_video(w) for w in panel.get("contents", [])) if t]
    tabs = find_all(data, "tabRenderer")
    tab_ids = {}
    for tab in tabs:
        bid = dig(tab, "endpoint", "browseEndpoint", "browseId") or ""
        if bid.startswith("MPLY"):
            tab_ids["lyricsBrowseId"] = bid
        elif bid.startswith("MPTR"):
            tab_ids["relatedBrowseId"] = bid
    return {
        "tracks": tracks,
        "continuation": _continuation_token(panel.get("continuations")),
        "playlistId": panel.get("playlistId"),
        **tab_ids,
    }


def parse_suggestions(data: dict) -> list[str]:
    out = []
    for s in find_all(data, "searchSuggestionRenderer"):
        text = runs_text(s.get("suggestion"))
        if text and text not in out:
            out.append(text)
    return out


def parse_lyrics_tab(data: dict) -> str | None:
    """browse MPLY… -> plain lyrics text (YouTube Music's own lyrics tab, from Musixmatch/LyricFind)."""
    shelf = dig(find_all(data, "musicDescriptionShelfRenderer"), 0)
    return runs_text(shelf.get("description")) if shelf else None


def thumbnail(track_or_collection) -> str:
    return best_thumbnail(track_or_collection.thumbnails)
