"""Bug reports / suggestions of the logged-in listener (services/report_service.py). Login required: the guest
user (local development) gets 403 LOGIN_REQUIRED.

POST reports = multipart/form-data: kind, title, body, context (a JSON object as text), images (0-3 files).
"""

import json

from django.http import JsonResponse
from django.views.decorators.csrf import csrf_exempt

from api.auth import with_user
from api.errors import error, handle_errors
from services import report_service
from services.auth_service import GUEST_USERNAME


def _guest(request):
    if request.marrow_user.username.lower() == GUEST_USERNAME:
        return error("LOGIN_REQUIRED", "Log in to send a report", 403)
    return None


@csrf_exempt
@handle_errors
@with_user
def reports(request):
    if (denied := _guest(request)):
        return denied
    if request.method == "GET":
        return JsonResponse({"reports": report_service.mine(request.marrow_user),
                             "unreadReplies": report_service.unread_replies(request.marrow_user)})
    if request.method != "POST":
        return error("METHOD_NOT_ALLOWED", request.method, 405)
    if request.content_type == "application/json":  # no screenshots
        try:
            data = json.loads(request.body or b"{}")
        except ValueError:
            data = None
        if not isinstance(data, dict):
            return error("BAD_REQUEST", "Send a JSON object", 400)
        files, context = [], data.get("context")
    else:
        data = request.POST
        files = request.FILES.getlist("images")
        try:
            context = json.loads(data.get("context") or "{}")
        except ValueError:
            context = {}
    report = report_service.create(request.marrow_user, data.get("kind", "bug"), data.get("title", ""),
                                   data.get("body", ""), context, files)
    return JsonResponse(report_service.report_json(report), status=201)


@handle_errors
@with_user
def report_detail(request, pk: int):
    if (denied := _guest(request)):
        return denied
    if request.method != "GET":
        return error("METHOD_NOT_ALLOWED", request.method, 405)
    return JsonResponse(report_service.mine_detail(request.marrow_user, pk))
