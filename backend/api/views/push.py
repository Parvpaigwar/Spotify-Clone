"""Push notifications (services/push_service.py + push_triggers.py, docs/PUSH_SETUP.md).

- me/devices        POST {token, platform, appVersion, replaces?} register this phone (bound to this login) · DELETE {token?}
- me/notifications  GET / PATCH {enabled, categories{releases, friends, recap, recommendations, news},
                    quietHours{enabled, start "22:00", end "08:00"}, tz, tzOffset}
- me/releases-seen  POST {releases: [{id, title, artist, artistId, kind, year, thumbnail}]} what the phone saw
- admin/push        GET stats · admin/push/test POST · admin/push/broadcast POST {title, body, link, dryRun}
- internal/push/run POST {job: all|recap|miss|queued|app_release, version} with `X-Push-Token: <PUSH_CRON_TOKEN>`
  (404 when the server has no PUSH_CRON_TOKEN, 403 on a wrong one): the hourly GitHub Actions cron.
"""

import hmac

from django.conf import settings
from django.http import HttpResponse, JsonResponse
from django.views.decorators.csrf import csrf_exempt

from api.auth import bearer_token, staff_only, with_user
from api.errors import error, handle_errors
from services import push_service, push_triggers, social_service
from services.auth_service import hash_token
from ytmusic.models import AuthToken

from .library import json_object


def _login_required(user):
    if social_service.is_guest(user):
        return error("LOGIN_REQUIRED", "Log in to get notifications", 403)
    return None


@csrf_exempt
@handle_errors
@with_user
def devices(request):
    user = request.marrow_user
    denied = _login_required(user)
    if denied:
        return denied
    body = json_object(request) or {}
    if request.method == "POST":
        token = body.get("token")
        if not isinstance(token, str) or not (20 <= len(token.strip()) <= 512):
            return error("BAD_REQUEST", "Send {token, platform, appVersion}", 400)
        raw = bearer_token(request)
        auth = AuthToken.objects.filter(key_hash=hash_token(raw)).first() if raw else None
        d = push_service.register_device(user, auth, token, str(body.get("platform") or "android"),
                                         str(body.get("appVersion") or ""))
        replaces = body.get("replaces")
        if isinstance(replaces, str) and replaces and replaces != token:  # FCM rotated the token: drop the old one
            push_service.unregister_device(user, replaces)
        return JsonResponse({"device": {"id": d.id, "platform": d.platform, "appVersion": d.app_version},
                             "configured": push_service.configured()}, status=201)
    if request.method == "DELETE":
        token = body.get("token") if isinstance(body.get("token"), str) else None
        push_service.unregister_device(user, token)
        return HttpResponse(status=204)
    return error("METHOD_NOT_ALLOWED", request.method, 405)


@csrf_exempt
@handle_errors
@with_user
def notifications(request):
    user = request.marrow_user
    denied = _login_required(user)
    if denied:
        return denied
    if request.method == "PATCH":
        body = json_object(request)
        if body is None:
            return error("BAD_REQUEST", "Send a JSON object", 400)
        return JsonResponse({"notifications": push_service.update_prefs(user, body)})
    if request.method != "GET":
        return error("METHOD_NOT_ALLOWED", request.method, 405)
    return JsonResponse({"notifications": push_service.prefs_json(push_service.prefs_for(user)),
                         "devices": push_service.active_devices(user).count()})


@csrf_exempt
@handle_errors
@with_user
def releases_seen(request):
    user = request.marrow_user
    denied = _login_required(user)
    if denied:
        return denied
    if request.method != "POST":
        return error("METHOD_NOT_ALLOWED", request.method, 405)
    body = json_object(request)
    if body is None or not isinstance(body.get("releases"), list):
        return error("BAD_REQUEST", "Send {releases: [...]}", 400)
    return JsonResponse(push_triggers.releases_seen(user, body["releases"]))


@handle_errors
@staff_only
def admin_stats(request):
    if request.method != "GET":
        return error("METHOD_NOT_ALLOWED", request.method, 405)
    return JsonResponse(push_service.stats())


@csrf_exempt
@handle_errors
@staff_only
def admin_test(request):
    if request.method != "POST":
        return error("METHOD_NOT_ALLOWED", request.method, 405)
    return JsonResponse(push_triggers.admin_test(request.marrow_user))


@csrf_exempt
@handle_errors
@staff_only
def admin_broadcast(request):
    if request.method != "POST":
        return error("METHOD_NOT_ALLOWED", request.method, 405)
    body = json_object(request) or {}
    title, text = str(body.get("title") or "").strip(), str(body.get("body") or "").strip()
    if not title or len(title) > 80 or len(text) > 240:
        return error("BAD_REQUEST", "A title (≤ 80 characters) and a message (≤ 240) please", 400)
    dry = body.get("dryRun", True) is not False
    return JsonResponse(push_triggers.broadcast(title, text, body.get("link"), dry_run=dry))


@csrf_exempt
@handle_errors
def internal_run(request):
    secret = getattr(settings, "PUSH_CRON_TOKEN", "") or ""
    if not secret:
        return error("NOT_FOUND", "Not found", 404)
    given = request.headers.get("X-Push-Token", "")
    if not given or not hmac.compare_digest(given.encode(), secret.encode()):
        return error("FORBIDDEN", "Wrong token", 403)
    if request.method != "POST":
        return error("METHOD_NOT_ALLOWED", request.method, 405)
    body = json_object(request) or {}
    job = str(body.get("job") or "all")
    if job == "app_release":
        return JsonResponse(push_triggers.app_release(str(body.get("version") or "")))
    if job not in ("all", "recap", "miss", "queued"):
        return error("BAD_REQUEST", "job = all | recap | miss | queued | app_release", 400)
    return JsonResponse(push_triggers.run_scheduled(job))
