"""Jam: listen together in real time (services/jam_service.py has the model, the timeline and why long-polling).
Reading an invite works without a login (@public_reads); everything else needs a Marrow account."""

from django.http import JsonResponse
from django.views.decorators.csrf import csrf_exempt

from api.auth import public_reads, with_user
from api.errors import error, handle_errors
from services import jam_service

from .library import json_object


def _body(request):
    body = json_object(request)
    if body is None:
        raise jam_service._bad("Send a JSON object")
    return body


@handle_errors
def time_now(request):
    """GET: the server clock (epoch ms) for the clients' NTP-style offset; no login, no database."""
    return JsonResponse({"serverTime": jam_service.now_ms()})


@csrf_exempt
@handle_errors
@with_user
def jams(request):
    """POST {song?, positionMs?, playing?, queue?, everyoneControls?}: start a Jam (201).
    GET: the Jam I'm in → {jam: state | null}."""
    if request.method == "POST":
        jam = jam_service.create(request.marrow_user, _body(request))
        return JsonResponse(jam_service.jam_json(jam, request.marrow_user), status=201)
    if request.method != "GET":
        return error("METHOD_NOT_ALLOWED", request.method, 405)
    jam = jam_service.current(request.marrow_user)
    return JsonResponse({"jam": jam_service.jam_json(jam, request.marrow_user) if jam else None,
                         "serverTime": jam_service.now_ms()})


@csrf_exempt
@handle_errors
@public_reads
def jam_detail(request, token):
    """GET ?since=<version>&wait=<s>: members get the state (held until it changes, ≤ 25 s); others the invite.
    PATCH {everyoneControls} (host)."""
    user = getattr(request, "marrow_user", None)
    if request.method == "GET":
        return JsonResponse(jam_service.read(token, user, request.GET.get("since"), float(request.GET.get("wait") or 0)))
    if request.method == "PATCH":
        jam = jam_service.settings_update(jam_service.get_for_member(token, user), user, _body(request))
        return JsonResponse(jam_service.jam_json(jam, user))
    return error("METHOD_NOT_ALLOWED", request.method, 405)


def _post(action):
    @csrf_exempt
    @handle_errors
    @with_user
    def view(request, token):
        if request.method != "POST":
            return error("METHOD_NOT_ALLOWED", request.method, 405)
        return action(request, token, request.marrow_user)

    view.__name__ = action.__name__
    return view


@_post
def jam_join(request, token, user):
    return JsonResponse(jam_service.jam_json(jam_service.join(token, user), user))


@_post
def jam_leave(request, token, user):
    closed = jam_service.leave(jam_service.get_for_member(token, user), user)
    return JsonResponse({"left": True, "closed": closed, "serverTime": jam_service.now_ms()})


@_post
def jam_end(request, token, user):
    jam_service.end(jam_service.get_for_member(token, user), user)
    return JsonResponse({"ended": True, "serverTime": jam_service.now_ms()})


@_post
def jam_state(request, token, user):
    jam = jam_service.set_state(jam_service.get_for_member(token, user), user, _body(request))
    return JsonResponse(jam_service.jam_json(jam, user))


@_post
def jam_queue(request, token, user):
    jam = jam_service.add_to_queue(jam_service.get_for_member(token, user), user, _body(request).get("song"))
    return JsonResponse(jam_service.jam_json(jam, user))
