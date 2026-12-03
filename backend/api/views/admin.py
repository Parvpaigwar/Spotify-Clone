"""Admin panel (staff only, services/admin_service.py + report_service.py). Every GET takes tz=<getTimezoneOffset()>
where days / hours matter, and page / size where it is a list."""

import json

from django.http import JsonResponse
from django.views.decorators.csrf import csrf_exempt

from api.auth import staff_only
from api.errors import error, handle_errors
from services import admin_service, report_service


def _tz(request) -> int:
    try:
        return int(request.GET.get("tz", "0"))
    except ValueError:
        return 0


def _get_only(request):
    return None if request.method == "GET" else error("METHOD_NOT_ALLOWED", request.method, 405)


def _int(value):
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


@handle_errors
@staff_only
def stats(request):
    if request.method != "GET":
        return error("METHOD_NOT_ALLOWED", request.method, 405)
    return JsonResponse(admin_service.stats(_tz(request)))


@handle_errors
@staff_only
def overview(request):
    return _get_only(request) or JsonResponse(admin_service.overview(_tz(request), request.GET.get("period", "7d")))


@handle_errors
@staff_only
def users(request):
    g = request.GET
    return _get_only(request) or JsonResponse(admin_service.users_list(
        g.get("q", "").strip(), g.get("sort", "joined"), g.get("dir", "desc"), g.get("filter", ""),
        g.get("page", 1), g.get("size", 25)))


@handle_errors
@staff_only
def user_detail(request, pk: int):
    return _get_only(request) or JsonResponse(admin_service.user_detail(pk, _tz(request)))


@handle_errors
@staff_only
def user_section(request, pk: int, section: str):
    return _get_only(request) or JsonResponse(admin_service.user_section(
        pk, section, request.GET.get("page", 1), request.GET.get("size", 30)))


@handle_errors
@staff_only
def activity(request):
    g = request.GET
    return _get_only(request) or JsonResponse(admin_service.activity(
        g.get("kind", ""), _int(g.get("user")), g.get("page", 1), g.get("size", 30)))


@handle_errors
@staff_only
def songs(request):
    g = request.GET
    return _get_only(request) or JsonResponse(admin_service.songs_list(
        g.get("period", "7d"), _tz(request), g.get("q", "").strip(), g.get("sort", "plays"), g.get("page", 1), g.get("size", 30),
        g.get("dir", "")))


@handle_errors
@staff_only
def song_detail(request, video_id: str):
    return _get_only(request) or JsonResponse(admin_service.song_detail(video_id, request.GET.get("period", "all"), _tz(request)))


@handle_errors
@staff_only
def metric(request, key: str):
    g = request.GET
    return _get_only(request) or JsonResponse(admin_service.metric(
        key, g.get("period", "7d"), _tz(request), g.get("filter", "")))


@handle_errors
@staff_only
def badge(request):
    """Tiny poll for the Profile page's Admin row: how many reports no admin has opened yet."""
    return _get_only(request) or JsonResponse({"newReports": report_service.counts()["new"]})


@handle_errors
@staff_only
def reports(request):
    g = request.GET
    return _get_only(request) or JsonResponse(report_service.admin_list(
        g.get("status", ""), g.get("kind", ""), _int(g.get("user")), g.get("q", "").strip(), g.get("page", 1), g.get("size", 20)))


@csrf_exempt
@handle_errors
@staff_only
def report_detail(request, pk: int):
    if request.method == "GET":
        return JsonResponse(report_service.admin_detail(pk))
    if request.method == "PATCH":
        try:
            body = json.loads(request.body or b"{}")
        except ValueError:
            body = None
        if not isinstance(body, dict):
            return error("BAD_REQUEST", "Send a JSON object {status?, reply?}", 400)
        return JsonResponse(report_service.admin_update(request.marrow_user, pk, body))
    return error("METHOD_NOT_ALLOWED", request.method, 405)


@csrf_exempt
@handle_errors
@staff_only
def user_verify(request, pk: int):
    """POST {verified: true|false}: the admin's Verified toggle (admin_service.set_verified; 403 for non-admins)."""
    if request.method != "POST":
        return error("METHOD_NOT_ALLOWED", request.method, 405)
    try:
        body = json.loads(request.body or b"{}")
    except ValueError:
        body = None
    if not isinstance(body, dict) or not isinstance(body.get("verified"), bool):
        return error("BAD_REQUEST", "Send {verified: true|false}", 400)
    return JsonResponse(admin_service.set_verified(pk, body["verified"]))
