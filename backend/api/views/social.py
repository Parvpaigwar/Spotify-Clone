"""Preferences (me/preferences) and Friends (social/*). All per user (api.auth.with_user)."""

from django.http import HttpResponse, JsonResponse
from django.views.decorators.csrf import csrf_exempt

from api.auth import with_user
from api.errors import error, handle_errors
from services import preferences_service, social_service, taste_service

from .library import _body, json_object


@csrf_exempt
@handle_errors
@with_user
def preferences(request):
    if request.method == "PATCH":
        body = json_object(request)
        if body is None:
            return error("BAD_REQUEST", "Send a JSON object of preferences", 400)
        return JsonResponse({"preferences": preferences_service.patch(request.marrow_user, body)})
    if request.method != "GET":
        return error("METHOD_NOT_ALLOWED", request.method, 405)
    return JsonResponse({"preferences": preferences_service.get(request.marrow_user)})


@csrf_exempt
@handle_errors
@with_user
def taste(request):
    """GET: {taste, seeds} for the personal home page · POST {artists, genres}: add score deltas → {taste}."""
    if request.method == "POST":
        body = json_object(request)
        if body is None:
            return error("BAD_REQUEST", "Send a JSON object {artists, genres}", 400)
        return JsonResponse({"taste": taste_service.add(request.marrow_user, body)})
    if request.method != "GET":
        return error("METHOD_NOT_ALLOWED", request.method, 405)
    return JsonResponse(taste_service.get(request.marrow_user))


@handle_errors
@with_user
def users(request):
    return JsonResponse({"users": social_service.find_users(request.marrow_user, request.GET.get("q", ""))})


@csrf_exempt
@handle_errors
@with_user
def following(request, username=None):
    user = request.marrow_user
    if request.method == "GET" and username is None:
        return JsonResponse({"users": social_service.following(user)})
    if request.method == "POST" and username is None:
        name = _body(request).get("username")
        return JsonResponse(social_service.follow(user, name if isinstance(name, str) else ""), status=201)
    if request.method == "DELETE" and username is not None:
        social_service.unfollow(user, username)
        return HttpResponse(status=204)
    return error("METHOD_NOT_ALLOWED", request.method, 405)


@handle_errors
@with_user
def activity(request):
    return JsonResponse({"activity": social_service.activity(request.marrow_user)})
