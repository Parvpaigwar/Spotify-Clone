"""One error format for every endpoint (§16):
{"error": {"code": "STREAM_UNAVAILABLE", "message": "...", "source": "youtube"}}"""

import functools
import logging

from django.http import Http404, JsonResponse

from domain.interfaces import ProviderBlocked, UpstreamError

log = logging.getLogger("youtube")


def error(code: str, message: str, status: int, source: str = "marrow", **extra) -> JsonResponse:
    return JsonResponse({"error": {"code": code, "message": message, "source": source, **extra}}, status=status)


def handle_errors(view):
    @functools.wraps(view)
    def wrapper(*args, **kwargs):
        try:
            return view(*args, **kwargs)
        except Http404:  # get_object_or_404, e.g. someone else's playlist
            return error("NOT_FOUND", "Not found", 404)
        except ProviderBlocked as e:
            return error("UPSTREAM_BLOCKED", str(e), 503, "youtube")
        except UpstreamError as e:
            return error(e.code, e.message, e.status, e.source, **e.extra)
        except Exception as e:  # last resort: typed, logged, never a stack trace to the client
            log.exception("unhandled error in %s", view.__name__)
            return error("INTERNAL", type(e).__name__, 500)

    return wrapper
