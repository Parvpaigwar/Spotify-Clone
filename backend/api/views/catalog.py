"""Search, home, browse, album, artist, playlist, song, queue (§16).
Everything here except the search history talks to YouTube: 503 PIPELINE_DISABLED when YOUTUBE_PIPELINE is off."""

import json

from django.http import HttpResponse, JsonResponse
from django.utils import timezone
from django.views.decorators.csrf import csrf_exempt
from django.views.decorators.http import require_GET, require_http_methods

from api.auth import with_user, youtube_pipeline
from api.errors import error, handle_errors
from services import catalog_service
from ytmusic.models import SearchHistory, SearchRecentItem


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


HISTORY_MAX = 20  # recent query texts shown on the search page
HISTORY_ROWS_KEPT = 200  # raw SearchHistory rows kept per user (older ones are pruned on write)
RECENT_ITEMS_MAX = 20  # "recent searches" thumbnails per user
DATA_MAX_BYTES = 4000  # a recent song's playable record (id, title, artist, cover, audio, videoId...)


def _body(request):
    try:
        body = json.loads(request.body or b"{}")
    except ValueError:
        return {}
    return body if isinstance(body, dict) else {}


def _recent_json(row):
    return {"kind": row.kind, "id": row.item_id, "title": row.title, "subtitle": row.subtitle,
            "thumbnail": row.thumbnail, "data": row.data or {}, "at": row.opened_at.isoformat()}


def _recent_items(user):
    rows = SearchRecentItem.objects.filter(user=user).order_by("-opened_at", "-id")[:RECENT_ITEMS_MAX]
    return [_recent_json(r) for r in rows]


def _history(user):
    rows = SearchHistory.objects.filter(user=user).order_by("-searched_at", "-id").values_list("query", flat=True)[:HISTORY_ROWS_KEPT]
    seen, out = set(), []
    for q in rows:
        if q.lower() not in seen:
            seen.add(q.lower())
            out.append(q)
            if len(out) >= HISTORY_MAX:
                break
    return out


@csrf_exempt
@require_http_methods(["GET", "POST", "DELETE"])
@handle_errors
@with_user
def search_history(request):
    """The search page's history (per user; works without the YouTube pipeline).
    GET: {history: my last typed searches (deduped, newest first, 20), items: my recent opened results (20)}
    POST {query}: record one (the app / website search on their own, so they tell the server)
    DELETE ?q=<text>: forget that query (any letter case) / DELETE: clear all (queries and recent items)."""
    user = request.marrow_user
    mine = SearchHistory.objects.filter(user=user)
    if request.method == "POST":
        q = str(_body(request).get("query") or "").strip()
        if not q:
            return error("BAD_REQUEST", "query is required", 400)
        SearchHistory.objects.create(user=user, query=q[:255])
        old = list(mine.order_by("-searched_at", "-id").values_list("id", flat=True)[HISTORY_ROWS_KEPT:])
        if old:
            SearchHistory.objects.filter(id__in=old).delete()
        return HttpResponse(status=201)
    if request.method == "DELETE":
        one = request.GET.get("q")
        if one is not None:
            if not one.strip():
                return error("BAD_REQUEST", "q is empty", 400)
            mine.filter(query__iexact=one.strip()[:255]).delete()
        else:
            mine.delete()
            SearchRecentItem.objects.filter(user=user).delete()
        return HttpResponse(status=204)
    return JsonResponse({"history": _history(user), "items": _recent_items(user)})


def _clean_text(value, limit):
    return str(value or "").strip()[:limit]


@csrf_exempt
@require_http_methods(["POST"])
@handle_errors
@with_user
def search_recent(request):
    """POST {kind, id, title, subtitle?, thumbnail?, data?}: a result opened / played from search goes to the front
    of my recent items (one per kind + id, 20 kept). Answers 201 {items}."""
    body = _body(request)
    kind = _clean_text(body.get("kind"), 16)
    item_id = _clean_text(body.get("id"), 128)
    title = _clean_text(body.get("title"), 255)
    if kind not in SearchRecentItem.KINDS:
        return error("BAD_REQUEST", f"kind must be one of {', '.join(SearchRecentItem.KINDS)}", 400)
    if not item_id or not title:
        return error("BAD_REQUEST", "id and title are required", 400)
    thumbnail = _clean_text(body.get("thumbnail"), 1000)
    if thumbnail and not thumbnail.startswith(("https://", "http://", "/")):
        thumbnail = ""  # no data: URLs or other schemes: keep rows small and safe
    data = body.get("data") or {}
    if not isinstance(data, dict) or len(json.dumps(data)) > DATA_MAX_BYTES:
        return error("BAD_REQUEST", f"data must be an object of at most {DATA_MAX_BYTES} bytes", 400)
    user = request.marrow_user
    SearchRecentItem.objects.update_or_create(
        user=user, kind=kind, item_id=item_id,
        defaults={"title": title, "subtitle": _clean_text(body.get("subtitle"), 255), "thumbnail": thumbnail,
                  "data": data, "opened_at": timezone.now()},
    )
    old = list(SearchRecentItem.objects.filter(user=user).order_by("-opened_at", "-id").values_list("id", flat=True)[RECENT_ITEMS_MAX:])
    if old:
        SearchRecentItem.objects.filter(id__in=old).delete()
    return JsonResponse({"items": _recent_items(user)}, status=201)


@csrf_exempt
@require_http_methods(["DELETE"])
@handle_errors
@with_user
def search_recent_item(request, kind, item_id):
    """DELETE: remove one recent item (204 also when it was not there)."""
    SearchRecentItem.objects.filter(user=request.marrow_user, kind=kind, item_id=item_id).delete()
    return HttpResponse(status=204)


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
