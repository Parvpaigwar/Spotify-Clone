"""Listening analytics (≈ SimpMusic AnalyticsRepository, per user) and research metrics (§21-22).
Research traces are global: the PERF sink writes them on the background thread, outside any request."""

import csv
import io
from collections import Counter, defaultdict
from datetime import timedelta

from django.db.models import Avg, Count, Sum
from django.utils import timezone

from ytmusic.models import PlaybackEvent, ResearchTrace, Song

from .library_service import liked_ids, song_json, upsert_song_json


def record(user, track: dict, started_at, listened_s: int, device: str = "") -> None:
    song = upsert_song_json(track) if track.get("title") else Song.objects.get_or_create(video_id=track["videoId"], defaults={"title": track["videoId"]})[0]
    PlaybackEvent.objects.create(user=user, song=song, started_at=started_at or timezone.now(), listened_s=max(0, int(listened_s)), device=device[:64])


def summary(user, days: int = 7, tz_offset_min: int = 0) -> dict:
    since = timezone.now() - timedelta(days=days)
    events = PlaybackEvent.objects.filter(user=user, started_at__gte=since).select_related("song", "song__album")
    top = (events.values("song").annotate(plays=Count("id"), seconds=Sum("listened_s")).order_by("-plays", "-seconds")[:10])
    songs = {s.video_id: s for s in Song.objects.filter(video_id__in=[t["song"] for t in top]).select_related("album")}
    artists = Counter()
    artist_seconds = defaultdict(int)
    hours = [0] * 24
    days_hist = defaultdict(int)
    total = 0
    for e in events:
        total += e.listened_s
        for a in (e.song.artists or [])[:1]:
            artists[a.get("name")] += 1
            artist_seconds[a.get("name")] += e.listened_s
        # tz_offset_min = the browser's getTimezoneOffset() (minutes, UTC - local): hour histogram in local time
        local = e.started_at - timedelta(minutes=tz_offset_min)
        hours[local.hour] += e.listened_s // 60
        days_hist[local.date().isoformat()] += e.listened_s // 60
    mine = liked_ids(user, songs)
    return {
        "days": days,
        "minutes": total // 60,
        "plays": events.count(),
        "topTracks": [{**song_json(songs[t["song"]], liked=t["song"] in mine), "plays": t["plays"], "minutes": (t["seconds"] or 0) // 60} for t in top if t["song"] in songs],
        "topArtists": [{"name": n, "plays": c, "minutes": artist_seconds[n] // 60} for n, c in artists.most_common(10)],
        "hourHistogram": hours,
        "dayHistogram": dict(sorted(days_hist.items())),
    }


def research(limit: int = 200) -> dict:
    traces = ResearchTrace.objects.all()[:limit]
    by_stage = (ResearchTrace.objects.values("stage", "provider", "result")
                .annotate(n=Count("id"), avg_ms=Avg("latency_ms")).order_by("stage", "provider", "result"))
    return {
        "recent": [
            {"at": t.at, "stage": t.stage, "provider": t.provider, "result": t.result, "ms": t.latency_ms,
             "videoId": t.video_id, "extra": t.extra}
            for t in traces
        ],
        "summary": [{**row, "avg_ms": int(row["avg_ms"] or 0)} for row in by_stage],
    }


def traces_csv() -> str:
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(["at", "stage", "provider", "result", "latency_ms", "video_id", "extra"])
    for t in ResearchTrace.objects.order_by("at").iterator():
        w.writerow([t.at.isoformat(), t.stage, t.provider, t.result, t.latency_ms, t.video_id,
                    ";".join(f"{k}={v}" for k, v in (t.extra or {}).items())])
    return buf.getvalue()
