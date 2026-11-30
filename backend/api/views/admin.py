"""Admin overview (staff only): GET admin/stats?tz=<getTimezoneOffset()>."""

from django.http import JsonResponse

from api.auth import staff_only
from api.errors import error, handle_errors
from services import admin_service


@handle_errors
@staff_only
def stats(request):
    if request.method != "GET":
        return error("METHOD_NOT_ALLOWED", request.method, 405)
    try:
        tz = int(request.GET.get("tz", "0"))
    except ValueError:
        tz = 0
    return JsonResponse(admin_service.stats(tz))
