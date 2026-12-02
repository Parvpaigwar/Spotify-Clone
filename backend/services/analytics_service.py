"""Listening analytics (≈ SimpMusic AnalyticsRepository, per user) and research metrics (§21-22).
Research traces are global: the PERF sink writes them on the background thread, outside any request."""

import csv
import io
from collections import Counter, defaultdict
from datetime import timedelta

from django.db.models import Avg, Count
from django.utils import timezone

from ytmusic.models import PlaybackEvent, ResearchTrace, Song

from . import listening
from .library_service import liked_ids, song_json, upsert_song_json


def record(user, track: dict, started_at, listened_s: int, device: str = "", *, client_id: str = "",
           media_s=None, ended_at=None, mode: str = "", platform: str = "") -> PlaybackEvent:
    """One listen. With a `client_id` (the app since 2026-12-02) a re-send of the same listen (checkpoint when the
    page is hidden, then the final one) updates that row and never lowers its seconds; without one (older apps)
    every call is a new row. Seconds are capped at the played file's length (`media_s`, e.g. a 30 s preview)."""
    song = upsert_song_json(track) if track.get("title") else Song.objects.get_or_create(video_id=track["videoId"], defaults={"title": track["videoId"]})[0]
    secs = max(0, int(listened_s or 0))
    try:
        if media_s and float(media_s) > 0:
            secs = min(secs, int(float(media_s)) + 2)
    except (TypeError, ValueError):
        pass
    fields = {"device": (device or "")[:64], "mode": (mode or "")[:8], "platform": (platform or "")[:16],
              "ended_at": ended_at or timezone.now()}
    client_id = (client_id or "")[:40]
    if client_id:
        existing = PlaybackEvent.objects.filter(user=user, client_id=client_id).first()
        if existing:
            existing.listened_s = max(existing.listened_s, secs)
            for k, v in fields.items():
                setattr(existing, k, v)
            existing.save(update_fields=["listened_s", *fields])
            return existing
    return PlaybackEvent.objects.create(user=user, song=song, started_at=started_at or timezone.now(), listened_s=secs,
                                        client_id=client_id, **fields)


def summary(user, days: int = 7, tz_offset_min: int = 0) -> dict:
    since = timezone.now() - timedelta(days=days)
    events = PlaybackEvent.objects.filter(user=user, started_at__gte=since).select_related("song", "song__album")
    real_rows = {r["id"]: r for r in listening.rows(PlaybackEvent.objects.filter(user=user), since)}
    real = {i: r["seconds"] for i, r in real_rows.items()}
    counted = {i for i, r in real_rows.items() if r["play"]}  # the play rule: >= 30 s (or half a short song), once per listen
    song_secs, song_plays = defaultdict(int), Counter()
    for e in events:
        song_secs[e.song_id] += real.get(e.id, 0)
        if e.id in counted:
            song_plays[e.song_id] += 1
    top = [{"song": sid, "plays": n, "seconds": song_secs[sid]} for sid, n in song_plays.items()]
    top = sorted(top, key=lambda t: (-t["plays"], -t["seconds"], t["song"]))[:10]
    songs = {s.video_id: s for s in Song.objects.filter(video_id__in=[t["song"] for t in top]).select_related("album")}
    artists = Counter()
    artist_seconds = defaultdict(int)
    hours = [0] * 24
    days_hist = defaultdict(int)
    total = 0
    for e in events:
        secs = real.get(e.id, 0)  # real seconds: capped at the song length, overlaps counted once
        total += secs
        for a in (e.song.artists or [])[:1]:
            artists[a.get("name")] += 1 if e.id in counted else 0
            artist_seconds[a.get("name")] += secs
        # tz_offset_min = the browser's getTimezoneOffset() (minutes, UTC - local): hour histogram in local time
        local = e.started_at - timedelta(minutes=tz_offset_min)
        hours[local.hour] += secs // 60
        days_hist[local.date().isoformat()] += secs // 60
    mine = liked_ids(user, songs)
    return {
        "days": days,
        "minutes": total // 60,
        "plays": len(counted),
        "topTracks": [{**song_json(songs[t["song"]], liked=t["song"] in mine), "plays": t["plays"], "minutes": (t["seconds"] or 0) // 60} for t in top if t["song"] in songs],
        "topArtists": [{"name": n, "plays": c, "minutes": artist_seconds[n] // 60} for n, c in artists.most_common(10) if c],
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
