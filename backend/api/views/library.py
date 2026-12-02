"""Likes, local playlists, playback events, analytics, accounts, extras, research (§16).
Every personal endpoint is scoped to request.marrow_user (api.auth.with_user); another user's playlist is a 404."""

import json

from django.conf import settings
from django.http import HttpResponse, JsonResponse
from django.shortcuts import get_object_or_404
from django.utils.dateparse import parse_datetime
from django.views.decorators.csrf import csrf_exempt

from api.auth import public_reads, with_user, youtube_pipeline
from api.errors import error, handle_errors
from providers import ryd, sponsorblock
from services import accounts_service, analytics_service, library_service, saved_service
from ytmusic.models import LocalPlaylist, LocalPlaylistItem


def _body(request) -> dict:
    try:
        data = json.loads(request.body or b"{}")
        return data if isinstance(data, dict) else {}
    except ValueError:
        return {}


def json_object(request) -> dict | None:
    """The request body as a JSON object, or None when it is not one (callers answer 400)."""
    try:
        data = json.loads(request.body or b"{}")
    except ValueError:
        return None
    return data if isinstance(data, dict) else None


# ---------- likes ----------
@handle_errors
@with_user
def liked(request):
    return JsonResponse({"tracks": library_service.liked(request.marrow_user)})


@csrf_exempt
@handle_errors
@with_user
def liked_item(request, video_id):
    if len(video_id) > 16:
        return error("NOT_FOUND", "Bad videoId", 404)
    if request.method == "POST":
        library_service.set_liked(request.marrow_user, video_id, True, _body(request).get("track"))
    elif request.method == "DELETE":
        library_service.set_liked(request.marrow_user, video_id, False)
    else:
        return error("METHOD_NOT_ALLOWED", request.method, 405)
    return HttpResponse(status=204)


# ---------- local playlists ----------
@csrf_exempt
@handle_errors
@with_user
def playlists(request):
    if request.method == "POST":
        body = _body(request)
        p = library_service.create_playlist(request.marrow_user, str(body.get("title") or ""), body.get("image"))
        return JsonResponse(library_service.playlist_json(p), status=201)
    return JsonResponse({"playlists": library_service.playlists(request.marrow_user)})


def _my_playlist(request, pk) -> LocalPlaylist:
    return get_object_or_404(LocalPlaylist, pk=pk, user=request.marrow_user)


@csrf_exempt
@handle_errors
@with_user
def playlist_detail(request, pk):
    p = _my_playlist(request, pk)
    if request.method == "DELETE":
        library_service.delete_playlist(p)
        return HttpResponse(status=204)
    if request.method in ("PATCH", "PUT"):
        # {title} and/or {image}; image null/"" -> a new random skull (library_service.clean_image)
        body = json_object(request)
        if body is None or not ({"title", "image"} & body.keys()):
            return error("BAD_REQUEST", "Send {title} and/or {image}", 400)
        fields = []
        if "title" in body:
            title = body["title"]
            if not isinstance(title, str) or not title.strip():
                return error("BAD_REQUEST", "title is required", 400)
            p.title = title.strip()[:255]
            fields.append("title")
        if "image" in body:
            library_service.set_cover(p, body["image"])  # saves itself, then deletes the old upload
        if fields:
            p.save(update_fields=fields)
    return JsonResponse(library_service.playlist_json(p))


@csrf_exempt
@handle_errors
@with_user
def playlist_order(request, pk):
    """PUT {videoIds: [...]}: a permutation of the playlist's current songs -> the reordered playlist."""
    if request.method != "PUT":
        return error("METHOD_NOT_ALLOWED", request.method, 405)
    p = _my_playlist(request, pk)
    library_service.reorder_playlist(p, _body(request).get("videoIds"))
    return JsonResponse(library_service.playlist_json(p))


@csrf_exempt
@handle_errors
@with_user
def playlist_items(request, pk, video_id=None):
    p = _my_playlist(request, pk)
    if request.method == "POST":
        body = _body(request)
        tracks = body.get("tracks") or ([body["track"]] if body.get("track") else [])
        library_service.add_to_playlist(p, tracks)
    elif request.method == "DELETE" and video_id:
        LocalPlaylistItem.objects.filter(playlist=p, song_id=video_id).delete()
    return JsonResponse(library_service.playlist_json(p))


# ---------- saved artists / albums / playlists / episodes ----------
@csrf_exempt
@handle_errors
@with_user
def saved(request):
    if request.method == "POST":
        body = json_object(request)
        if body is None:
            return error("BAD_REQUEST", "Send a JSON object", 400)
        item, created = saved_service.save(request.marrow_user, body)
        return JsonResponse(item, status=201 if created else 200)
    if request.method != "GET":
        return error("METHOD_NOT_ALLOWED", request.method, 405)
    return JsonResponse({"items": saved_service.items(request.marrow_user, request.GET.get("kind") or None)})


@csrf_exempt
@handle_errors
@with_user
def saved_item(request, kind, item_id):
    if request.method != "DELETE":
        return error("METHOD_NOT_ALLOWED", request.method, 405)
    saved_service.remove(request.marrow_user, kind, item_id)
    return HttpResponse(status=204)


# ---------- analytics ----------
@csrf_exempt
@handle_errors
@with_user
def playback_event(request):
    if request.method != "POST":
        return error("METHOD_NOT_ALLOWED", request.method, 405)
    body = _body(request)
    track = body.get("track") or {"videoId": body.get("videoId")}
    if not track.get("videoId"):
        return error("BAD_REQUEST", "videoId is required", 400)
    analytics_service.record(request.marrow_user, track, parse_datetime(body.get("startedAt") or ""), body.get("listenedS", 0),
                             body.get("device", "web"), client_id=str(body.get("clientId") or ""),
                             media_s=body.get("mediaDurationS"), ended_at=parse_datetime(body.get("endedAt") or ""),
                             mode=str(body.get("mode") or ""), platform=str(body.get("platform") or ""))
    return HttpResponse(status=201)


@handle_errors
@with_user
def analytics_summary(request):
    return JsonResponse(analytics_service.summary(request.marrow_user, int(request.GET.get("days", 7)), int(request.GET.get("tz", 0))))


@handle_errors
@with_user
def research(request):
    """Research traces are global (written by the PERF sink outside any request), but only for logged-in users."""
    if request.GET.get("format") == "csv":
        resp = HttpResponse(analytics_service.traces_csv(), content_type="text/csv")
        resp["Content-Disposition"] = 'attachment; filename="marrow-research-traces.csv"'
        return resp
    return JsonResponse({**analytics_service.research(int(request.GET.get("limit", 200))), "features": settings.FEATURES})


# ---------- accounts ----------
@csrf_exempt
@handle_errors
@youtube_pipeline
@with_user
def youtube_account(request):
    if request.method == "POST":
        return JsonResponse(accounts_service.sign_in(request.marrow_user, str(_body(request).get("cookie") or "")))
    if request.method == "DELETE":
        accounts_service.sign_out(request.marrow_user)
        return HttpResponse(status=204)
    return JsonResponse(accounts_service.status(request.marrow_user))


# ---------- extras ----------
@handle_errors
@public_reads
def sponsor_segments(request, video_id):
    if not settings.FEATURES.get("SPONSORBLOCK"):
        return JsonResponse({"segments": []})
    try:
        return JsonResponse({"segments": sponsorblock.segments(video_id)})
    except Exception:
        return JsonResponse({"segments": []})


@handle_errors
@public_reads
def dislikes(request, video_id):
    if not settings.FEATURES.get("RYD"):
        return JsonResponse({"votes": None})
    return JsonResponse({"votes": ryd.votes(video_id)})
