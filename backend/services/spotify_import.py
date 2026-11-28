"""Parse Spotify's "Download your data" export into plain playlists (no network calls; SimpMusic-style caps).

Understood files (recognised by content, not by file name; unknown keys are ignored):
- `Playlist1.json`, `Playlist2.json`, …: {"playlists": [{"name", "lastModifiedDate", "items": [{"track": {...}}]}]}
  Items with "episode" are skipped; "localTrack" items are kept when they carry a name.
- `YourLibrary.json`: {"tracks": [{"artist", "album", "track", "uri"}], ...} -> one playlist "Liked on Spotify".
Matching the songs to YouTube Music happens on the device; the result goes to POST /library/import.
"""

import json
import urllib.parse

MAX_PLAYLISTS = 500
MAX_ITEMS = 10_000
LIKED_TITLE = "Liked on Spotify"


class SpotifyParseError(ValueError):
    pass


def _s(value, limit=500) -> str:
    return value.strip()[:limit] if isinstance(value, str) else ""


def _item(title, artist, album="", uri="") -> dict | None:
    title = _s(title)
    if not title:
        return None
    return {"title": title, "artist": _s(artist), "album": _s(album), "spotifyUri": _s(uri, 200)}


def _local_track(lt: dict) -> dict | None:
    """localTrack: either named fields or only a `spotify:local:<artist>:<album>:<title>:<seconds>` uri."""
    if not isinstance(lt, dict):
        return None
    uri = _s(lt.get("uri"), 1000)
    title = lt.get("trackName") or lt.get("name") or lt.get("title")
    artist = lt.get("artistName") or lt.get("artist")
    album = lt.get("albumName") or lt.get("album")
    if not title and uri.startswith("spotify:local:"):
        parts = [urllib.parse.unquote_plus(p) for p in uri[len("spotify:local:"):].split(":")]
        if len(parts) >= 3:
            artist, album, title = artist or parts[0], album or parts[1], parts[2]
    return _item(title, artist, album, uri)


def _playlist_items(raw_items) -> tuple[list, int]:
    items, skipped = [], 0
    for entry in raw_items if isinstance(raw_items, list) else []:
        if not isinstance(entry, dict):
            skipped += 1
            continue
        item = None
        if isinstance(entry.get("track"), dict):
            t = entry["track"]
            item = _item(t.get("trackName") or t.get("name"), t.get("artistName") or t.get("artist"),
                         t.get("albumName") or t.get("album"), t.get("trackUri") or t.get("uri"))
        elif entry.get("localTrack"):
            item = _local_track(entry["localTrack"])
        # "episode" (podcasts) and anything unknown: skipped
        if item:
            items.append(item)
        else:
            skipped += 1
    return items, skipped


def parse_document(doc) -> tuple[list, int]:
    """One decoded JSON file -> (playlists, skipped item count). Unknown shapes give no playlists."""
    playlists, skipped = [], 0
    if not isinstance(doc, dict):
        return playlists, skipped
    if isinstance(doc.get("playlists"), list):
        for pl in doc["playlists"]:
            if not isinstance(pl, dict):
                continue
            items, n = _playlist_items(pl.get("items"))
            skipped += n
            playlists.append({"title": _s(pl.get("name"), 255) or "Spotify playlist", "items": items})
    if isinstance(doc.get("tracks"), list):  # YourLibrary.json
        items = []
        for t in doc["tracks"]:
            item = _item(t.get("track"), t.get("artist"), t.get("album"), t.get("uri")) if isinstance(t, dict) else None
            if item:
                items.append(item)
            else:
                skipped += 1
        playlists.append({"title": LIKED_TITLE, "items": items})
    return playlists, skipped


def parse_files(texts: list[tuple[str, str]]) -> dict:
    """[(file name, text)] -> {"playlists": [{title, items}], "skipped": n, "truncated": bool, "files": [...]}."""
    playlists, skipped, files = [], 0, []
    for name, text in texts:
        try:
            doc = json.loads(text.lstrip("﻿"))
        except ValueError:
            raise SpotifyParseError(f"{name or 'file'} is not valid JSON")
        found, n = parse_document(doc)
        skipped += n
        files.append({"name": name, "playlists": len(found)})
        playlists.extend(found)

    truncated = len(playlists) > MAX_PLAYLISTS
    out, budget = [], MAX_ITEMS
    for pl in playlists[:MAX_PLAYLISTS]:
        if budget <= 0 and pl["items"]:
            truncated = True
            break
        items = pl["items"]
        if len(items) > budget:
            truncated = True
            items = items[:budget]
        budget -= len(items)
        out.append({"title": pl["title"], "items": items})
    return {"playlists": out, "skipped": skipped, "truncated": truncated, "files": files}
