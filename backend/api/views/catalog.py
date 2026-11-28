"""Search, home, browse, album, artist, playlist, song, queue (§16).
Everything here except the search history talks to YouTube: 503 PIPELINE_DISABLED when YOUTUBE_PIPELINE is off."""

import json

from django.http import HttpResponse, JsonResponse
from django.views.decorators.csrf import csrf_exempt
from django.views.decorators.http import require_GET, require_http_methods

from api.auth import with_user, youtube_pipeline
from api.errors import error, handle_errors
from services import catalog_service
from ytmusic.models import SearchHistory


@require_GET
@handle_errors
@youtube_pipeline
@with_user
def search(request):
    q = request.GET.get("q", "").strip()
    cont = request.GET.get("cont")
    if not q and not cont:
        return error("BAD_REQUEST", "q is required", 400)
    if q and not cont and request.GET.get("record") == "1":  # only queries the listener typed
        SearchHistory.objects.create(user=request.marrow_user, query=q[:255])
    return JsonResponse(catalog_service.search(q, request.GET.get("filter") or None, cont))


@require_GET
@handle_errors
@youtube_pipeline
@with_user
def suggestions(request):
    q = request.GET.get("q", "").strip()
    return JsonResponse({"suggestions": catalog_service.suggestions(q) if q else []})


@csrf_exempt
@require_http_methods(["GET", "POST", "DELETE"])
@handle_errors
@with_user
def search_history(request):
    """GET: my last typed searches · POST {query}: record one (the app searches YouTube Music itself when the
    server pipeline is off) · DELETE: clear mine. Works without the YouTube pipeline."""
    mine = SearchHistory.objects.filter(user=request.marrow_user)
    if request.method == "POST":
        try:
            body = json.loads(request.body or b"{}")
        except ValueError:
            body = {}
        q = str(body.get("query") or "").strip() if isinstance(body, dict) else ""
        if not q:
            return error("BAD_REQUEST", "query is required", 400)
        SearchHistory.objects.create(user=request.marrow_user, query=q[:255])
        return HttpResponse(status=201)
    if request.method == "DELETE":
        mine.delete()
        return HttpResponse(status=204)
    rows = mine.order_by("-searched_at", "-id").values_list("query", flat=True)[:50]
    seen, out = set(), []
    for q in rows:
        if q.lower() not in seen:
            seen.add(q.lower())
            out.append(q)
    return JsonResponse({"history": out[:15]})


@require_GET
@handle_errors
@youtube_pipeline
@with_user
def home(request):
    return JsonResponse(catalog_service.home(request.GET.get("cont")))


@require_GET
@handle_errors
@youtube_pipeline
@with_user
def browse(request, browse_id):
    return JsonResponse(catalog_service.browse(browse_id, request.GET.get("params")))


@require_GET
@handle_errors
@youtube_pipeline
@with_user
def album(request, browse_id):
    return JsonResponse(catalog_service.album(browse_id))


@require_GET
@handle_errors
@youtube_pipeline
@with_user
def artist(request, browse_id):
    return JsonResponse(catalog_service.artist(browse_id))


@require_GET
@handle_errors
@youtube_pipeline
@with_user
def playlist(request, playlist_id):
    return JsonResponse(catalog_service.playlist(playlist_id, request.GET.get("cont")))


@require_GET
@handle_errors
@youtube_pipeline
@with_user
def song(request, video_id):
    return JsonResponse(catalog_service.song(video_id))


@require_GET
@handle_errors
@youtube_pipeline
@with_user
def queue(request, video_id):
    return JsonResponse(catalog_service.queue(video_id, request.GET.get("playlistId"), request.GET.get("cont")))


@require_GET
@handle_errors
@youtube_pipeline
@with_user
def match(request):
    """Title + artist (+ duration) -> the YouTube Music song (used for Marrow's older iTunes cards)."""
    title = request.GET.get("title", "").strip()
    if not title:
        return error("BAD_REQUEST", "title is required", 400)
    duration = request.GET.get("duration")
    found = catalog_service.match(title, request.GET.get("artist", ""), int(float(duration)) if duration else None)
    if not found:
        return error("NOT_FOUND", "No YouTube Music song matches", 404, "youtube")
    return JsonResponse(found)
