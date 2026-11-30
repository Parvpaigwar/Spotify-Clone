"""Share a playlist by link, and Bone Blend (services/share_service.py, services/blend_service.py).
Reading a share link or a Blend invite works without a login (@public_reads); everything else needs a user."""

from django.http import JsonResponse
from django.shortcuts import get_object_or_404
from django.views.decorators.csrf import csrf_exempt

from api.auth import public_reads, with_user
from api.errors import error, handle_errors
from services import blend_service, library_service, share_service
from ytmusic.models import LocalPlaylist

from .library import json_object


# ---------- share links ----------
@csrf_exempt
@handle_errors
@with_user
def playlist_share(request, pk):
    """POST: the playlist's share token (created on the first call, the same one afterwards)."""
    if request.method != "POST":
        return error("METHOD_NOT_ALLOWED", request.method, 405)
    p = get_object_or_404(LocalPlaylist, pk=pk, user=request.marrow_user)
    return JsonResponse(share_service.link_json(share_service.ensure_playlist_link(p)))


@csrf_exempt
@handle_errors
@with_user
def snapshot_share(request):
    """POST {source, title, image?, tracks}: share a mix / catalog playlist as it is now."""
    if request.method != "POST":
        return error("METHOD_NOT_ALLOWED", request.method, 405)
    body = json_object(request)
    if body is None:
        return error("BAD_REQUEST", "Send a JSON object", 400)
    return JsonResponse(share_service.link_json(share_service.snapshot_link(request.marrow_user, body)))


@handle_errors
@public_reads
def shared(request, token):
    if request.method != "GET":
        return error("METHOD_NOT_ALLOWED", request.method, 405)
    return JsonResponse(share_service.read(token, getattr(request, "marrow_user", None)))


@csrf_exempt
@handle_errors
@with_user
def shared_save(request, token):
    """POST: copy the shared playlist into my playlists → the new playlist (201)."""
    if request.method != "POST":
        return error("METHOD_NOT_ALLOWED", request.method, 405)
    p = share_service.save_copy(token, request.marrow_user)
    return JsonResponse(library_service.playlist_json(p), status=201)


# ---------- Bone Blend ----------
@csrf_exempt
@handle_errors
@with_user
def blends(request):
    if request.method == "POST":
        body = json_object(request)
        if body is None:
            return error("BAD_REQUEST", "Send a JSON object", 400)
        blend = blend_service.create(request.marrow_user, str(body.get("title") or ""))
        return JsonResponse(blend_service.blend_json(blend, request.marrow_user), status=201)
    if request.method != "GET":
        return error("METHOD_NOT_ALLOWED", request.method, 405)
    return JsonResponse({"blends": blend_service.mine(request.marrow_user)})


@csrf_exempt
@handle_errors
@with_user
def blend_detail(request, pk):
    blend = blend_service.get_for_member(pk, request.marrow_user)
    if request.method == "PATCH":
        body = json_object(request)
        if body is None:
            return error("BAD_REQUEST", "Send {title}", 400)
        blend_service.rename(blend, body.get("title"))
    elif request.method != "GET":
        return error("METHOD_NOT_ALLOWED", request.method, 405)
    return JsonResponse(blend_service.blend_json(blend, request.marrow_user, force=request.GET.get("refresh") == "1"))


@csrf_exempt
@handle_errors
@with_user
def blend_leave(request, pk):
    """POST: leave the Blend; the last member leaving deletes it → {deleted}."""
    if request.method != "POST":
        return error("METHOD_NOT_ALLOWED", request.method, 405)
    blend = blend_service.get_for_member(pk, request.marrow_user)
    return JsonResponse({"deleted": blend_service.leave(blend, request.marrow_user)})


@handle_errors
@public_reads
def blend_invite(request, token):
    if request.method != "GET":
        return error("METHOD_NOT_ALLOWED", request.method, 405)
    return JsonResponse(blend_service.invite_json(blend_service.by_invite(token), getattr(request, "marrow_user", None)))


@csrf_exempt
@handle_errors
@with_user
def blend_join(request, token):
    if request.method != "POST":
        return error("METHOD_NOT_ALLOWED", request.method, 405)
    blend = blend_service.join(token, request.marrow_user)
    return JsonResponse(blend_service.blend_json(blend, request.marrow_user))
