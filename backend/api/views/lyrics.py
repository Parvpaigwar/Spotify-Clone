"""GET/POST/DELETE /api/v1/lyrics/<key> (§16). `key` = YouTube videoId, or "local:<id>" for Marrow's own songs."""

import json
import re

from django.http import HttpResponse, JsonResponse
from django.views.decorators.csrf import csrf_exempt

from api.auth import public_reads
from api.errors import error, handle_errors
from services import lyrics_service
from ytmusic.models import Song

KEY = re.compile(r"^[A-Za-z0-9_:-]{1,64}$")


@csrf_exempt
@handle_errors
@public_reads
def lyrics(request, key):
    """GET ?youtube=0 skips the YOUTUBE provider (the app does YouTube lyrics on the device); it is always
    skipped when settings.YOUTUBE_PIPELINE is off. The lyrics cache itself is shared by all users."""
    if not KEY.match(key):
        return error("NOT_FOUND", "Bad lyrics key", 404)
    if request.method == "DELETE":
        lyrics_service.delete(key)
        return HttpResponse(status=204)
    if request.method == "POST":
        body = json.loads(request.body or b"{}")
        lyr = lyrics_service.add_user_lyrics(key, body.get("lrc", ""))
        if not lyr:
            return error("BAD_REQUEST", "Send {lrc: '[mm:ss.xx] line…'} or plain text", 400)
        return JsonResponse({"lyrics": lyr.to_json(), "trace": [{"provider": "OFFLINE", "result": "user"}]}, status=201)
    if request.method != "GET":
        return error("METHOD_NOT_ALLOWED", request.method, 405)

    title, artist, duration = request.GET.get("title"), request.GET.get("artist"), request.GET.get("duration")
    if not title and (song := Song.objects.filter(video_id=key).first()):
        title = song.title
        artist = ", ".join(a.get("name", "") for a in song.artists)
        duration = song.duration_s
    track = lyrics_service.track_from_params(key, title or "", artist or "", duration)
    main = (request.GET.get("provider") or "SIMPMUSIC").upper()
    if main not in lyrics_service.MAIN_PROVIDERS:
        main = "SIMPMUSIC"
    lyr, trace = lyrics_service.get_lyrics(key, track, main, refresh=request.GET.get("refresh") == "1",
                                          skip_youtube=request.GET.get("youtube") in ("0", "false", "no"))
    return JsonResponse({"lyrics": lyr.to_json() if lyr else None, "trace": trace})
