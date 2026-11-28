"""Playlist import: parse a Spotify data export, then store the matched playlists for the current user.

POST /api/v1/import/spotify/parse   multipart (one or more files) or JSON -> {"playlists": [{title, items}], ...}
POST /api/v1/library/import         {"playlists": [{"title", "tracks": [track JSON]}]} -> {"created", "skipped"}
Both accept up to MAX_UPLOAD bytes (Django's 2.5 MB DATA_UPLOAD_MAX_MEMORY_SIZE is bypassed on purpose here only).
"""

import json

from django.http import JsonResponse
from django.views.decorators.csrf import csrf_exempt
from django.views.decorators.http import require_POST

from api.auth import with_user
from api.errors import error, handle_errors
from providers import spotify_embed
from services import library_service, spotify_import

MAX_UPLOAD = 20 * 1024 * 1024


def _too_big(request) -> bool:
    try:
        return int(request.META.get("CONTENT_LENGTH") or 0) > MAX_UPLOAD
    except ValueError:
        return True


def _read_json(request):
    raw = request.read(MAX_UPLOAD + 1)
    if len(raw) > MAX_UPLOAD:
        raise OverflowError
    return json.loads(raw.decode("utf-8-sig") or "{}")


def _too_large():
    return error("PAYLOAD_TOO_LARGE", f"Uploads are limited to {MAX_UPLOAD // (1024 * 1024)} MB", 413)


@csrf_exempt
@require_POST
@handle_errors
@with_user
def spotify_parse(request):
    if _too_big(request):
        return _too_large()
    texts: list[tuple[str, str]] = []
    if request.content_type == "multipart/form-data":
        uploads = [f for key in request.FILES for f in request.FILES.getlist(key)]
        if sum(f.size for f in uploads) > MAX_UPLOAD:
            return _too_large()
        for f in uploads:
            try:
                texts.append((f.name, f.read().decode("utf-8-sig")))
            except UnicodeDecodeError:
                return error("BAD_REQUEST", f"{f.name} is not a UTF-8 JSON file", 400)
    else:
        try:
            body = _read_json(request)
        except OverflowError:
            return _too_large()
        except ValueError:
            return error("BAD_REQUEST", "Send the export files (multipart) or JSON {files: [{name, text}]}", 400)
        if isinstance(body, dict) and isinstance(body.get("files"), list):
            texts = [(str(f.get("name") or "file"), f["text"]) for f in body["files"] if isinstance(f, dict) and isinstance(f.get("text"), str)]
        elif isinstance(body, dict) and isinstance(body.get("text"), str):
            texts = [(str(body.get("name") or "file"), body["text"])]
        elif isinstance(body, dict) and ("playlists" in body or "tracks" in body):  # the export JSON itself
            texts = [("body", json.dumps(body))]
    if not texts:
        return error("BAD_REQUEST", "No files: upload Playlist1.json and/or YourLibrary.json", 400)
    try:
        result = spotify_import.parse_files(texts)
    except spotify_import.SpotifyParseError as e:
        return error("BAD_REQUEST", str(e), 400)
    if not result["playlists"]:
        return error("NOT_SPOTIFY_EXPORT", "No playlists found: expected Spotify's Playlist*.json or YourLibrary.json", 422)
    return JsonResponse(result)


@csrf_exempt
@require_POST
@handle_errors
@with_user
def library_import(request):
    if _too_big(request):
        return _too_large()
    try:
        body = _read_json(request)
    except OverflowError:
        return _too_large()
    except ValueError:
        return error("BAD_REQUEST", "Body must be JSON", 400)
    playlists = body.get("playlists") if isinstance(body, dict) else None
    if not isinstance(playlists, list) or not playlists:
        return error("BAD_REQUEST", "Send {playlists: [{title, tracks: [track]}]}", 400)
    result = library_service.import_playlists(request.marrow_user, playlists,
                                              spotify_import.MAX_PLAYLISTS, spotify_import.MAX_ITEMS)
    return JsonResponse(result, status=201)


@csrf_exempt
@require_POST
@handle_errors
@with_user
def spotify_link(request):
    """POST {url} (a public Spotify playlist / album / track link) -> {"playlists": [{title, items}]} like
    spotify_parse; items also carry durationS for the length check when matching. Read from Spotify's public embed
    page (providers/spotify_embed.py): no login, no key; private playlists -> 404 NOT_FOUND."""
    try:
        body = _read_json(request)
    except (OverflowError, ValueError):
        body = {}
    url = body.get("url") if isinstance(body, dict) else None
    if not isinstance(url, str) or not url.strip():
        return error("BAD_REQUEST", "Send {url: 'https://open.spotify.com/playlist/…'}", 400)
    try:
        found = spotify_embed.fetch(url.strip())
    except spotify_embed.LinkError as e:
        status = {"BAD_LINK": 400, "NOT_FOUND": 404}.get(e.code, 502)
        return error(e.code, str(e), status, "spotify")
    if not found["items"]:
        return error("NOT_FOUND", "That Spotify link has no songs", 404, "spotify")
    items = found["items"][: spotify_import.MAX_ITEMS]
    return JsonResponse({"playlists": [{"title": found["title"], "items": items}],
                         "skipped": 0, "truncated": len(found["items"]) > len(items), "files": []})
