"""Admin overview (GET /api/v1/admin/stats, staff only): how many people joined and what is happening in the app.

Admins see everything about listeners (user decision 2026-11-30): full emails, every account (newest first, up to
ALL_USERS), and per-user plays / likes / playlists / searches / last seen. Only passwords and login tokens never leave
this module. Search queries are shown as typed. Day buckets follow the admin's browser time zone
(`tz_offset_min` = getTimezoneOffset(), minutes UTC - local), like analytics_service.summary.
"Active" = played a song, used or got a login token (signup / login), or searched in that window (the guest user is not counted).
"""

from collections import Counter
from datetime import timedelta

from django.contrib.auth import get_user_model
from django.db.models import Count, Max, Sum
from django.utils import timezone

from ytmusic.models import AuthToken, LikedSong, LocalPlaylist, PlaybackEvent, SearchHistory, Song

from .auth_service import GUEST_EMAIL, GUEST_USERNAME, NO_EMAIL_DOMAIN

CHART_DAYS = 30
TOP_DAYS = 7
TOP_N = 10
ALL_USERS = 500  # every listener, newest first (capped so the answer stays small)
FEED_SIZE = 30


def show_email(email: str) -> str:
    """The listener's real email for the admin; placeholder (no email given) / guest addresses -> ''."""
    email = (email or "").strip()
    if not email or email.endswith(NO_EMAIL_DOMAIN) or email == GUEST_EMAIL or "@" not in email:
        return ""
    return email


def _real_users():
    return get_user_model().objects.exclude(username__iexact=GUEST_USERNAME)


def _local_day(dt, tz_offset_min: int):
    return (dt - timedelta(minutes=tz_offset_min)).date()


def _day_series(datetimes, today, tz_offset_min: int) -> list[dict]:
    counts = Counter(_local_day(d, tz_offset_min) for d in datetimes if d)
    days = [today - timedelta(days=i) for i in range(CHART_DAYS - 1, -1, -1)]
    return [{"date": d.isoformat(), "count": counts.get(d, 0)} for d in days]


def _artist_names(song: Song) -> str:
    return ", ".join(a.get("name", "") for a in (song.artists or []) if isinstance(a, dict) and a.get("name"))


def _song_brief(song: Song) -> dict:
    return {"videoId": song.video_id, "title": song.title, "artists": _artist_names(song),
            "thumbnail": song.thumbnail or None}


def _active_ids(since) -> set:
    ids = set(PlaybackEvent.objects.filter(started_at__gte=since).values_list("user_id", flat=True))
    ids |= set(AuthToken.objects.filter(last_used_at__gte=since).values_list("user_id", flat=True))
    ids |= set(get_user_model().objects.filter(last_login__gte=since).values_list("id", flat=True))
    ids |= set(AuthToken.objects.filter(created_at__gte=since).values_list("user_id", flat=True))  # signed up / logged in
    ids |= set(SearchHistory.objects.filter(searched_at__gte=since).values_list("user_id", flat=True))
    return ids


def stats(tz_offset_min: int = 0) -> dict:
    now = timezone.now()
    tz_offset_min = max(-14 * 60, min(14 * 60, int(tz_offset_min or 0)))
    today = _local_day(now, tz_offset_min)
    local_now = (now - timedelta(minutes=tz_offset_min)).replace(tzinfo=None)
    day_start = now - (local_now - local_now.replace(hour=0, minute=0, second=0, microsecond=0))  # local midnight
    chart_since = day_start - timedelta(days=CHART_DAYS - 1)
    week_ago = now - timedelta(days=TOP_DAYS)

    users = _real_users()
    real_ids = set(users.values_list("id", flat=True))
    guest_ids = set(get_user_model().objects.filter(username__iexact=GUEST_USERNAME).values_list("id", flat=True))

    plays = PlaybackEvent.objects.all()
    week = plays.filter(started_at__gte=week_ago)
    top_rows = list(week.values("song").annotate(plays=Count("id"), listeners=Count("user", distinct=True))
                    .order_by("-plays", "-listeners")[:TOP_N])
    songs = {s.video_id: s for s in Song.objects.filter(video_id__in=[t["song"] for t in top_rows])}
    artists = Counter()
    for artist_list in week.values_list("song__artists", flat=True):
        for a in (artist_list or [])[:1]:
            if isinstance(a, dict) and a.get("name"):
                artists[a["name"]] += 1

    searches = SearchHistory.objects.filter(searched_at__gte=week_ago)
    query_counts = Counter((q or "").strip().lower() for q in searches.values_list("query", flat=True))
    query_counts.pop("", None)

    play_counts = dict(plays.values("user").annotate(n=Count("id")).values_list("user", "n"))
    last_seen = dict(AuthToken.objects.values("user").annotate(at=Max("last_used_at")).values_list("user", "at"))
    all_plays = dict(PlaybackEvent.objects.values("user").annotate(n=Count("id")).values_list("user", "n"))
    likes = dict(LikedSong.objects.values("user").annotate(n=Count("id")).values_list("user", "n"))
    playlists = dict(LocalPlaylist.objects.values("user").annotate(n=Count("id")).values_list("user", "n"))
    search_counts = dict(SearchHistory.objects.values("user").annotate(n=Count("id")).values_list("user", "n"))
    latest = []
    for u in users.order_by("-date_joined", "-id")[:ALL_USERS]:
        seen = max([d for d in (last_seen.get(u.id), u.last_login) if d], default=None)
        latest.append({"id": u.id, "username": u.username, "email": show_email(u.email), "joined": u.date_joined,
                       "verified": bool(u.email_verified_at), "verifiedAt": u.email_verified_at,
                       "plays": all_plays.get(u.id, 0), "playsWeek": play_counts.get(u.id, 0),
                       "likes": likes.get(u.id, 0), "playlists": playlists.get(u.id, 0),
                       "searches": search_counts.get(u.id, 0), "lastLogin": u.last_login, "lastSeen": seen,
                       "isAdmin": bool(u.is_staff), "isActive": bool(u.is_active), "avatar": u.avatar or None})

    return {
        "generatedAt": now,
        "users": {
            "total": len(real_ids),
            "verified": users.filter(email_verified_at__isnull=False).count(),
            "admins": users.filter(is_staff=True).count(),
            "newToday": users.filter(date_joined__gte=day_start).count(),
            "new7d": users.filter(date_joined__gte=week_ago).count(),
            "activeToday": len(_active_ids(day_start) & real_ids),
            "active7d": len(_active_ids(week_ago) & real_ids),
            "active30d": len(_active_ids(now - timedelta(days=30)) & real_ids),
        },
        "plays": {
            "total": plays.count(),
            "today": plays.filter(started_at__gte=day_start).count(),
            "last7d": week.count(),
            "minutes7d": (week.aggregate(s=Sum("listened_s"))["s"] or 0) // 60,
            "guest": plays.filter(user_id__in=guest_ids).count(),
        },
        "library": {
            "playlists": LocalPlaylist.objects.filter(starter_key="").count(),
            "starterPlaylists": LocalPlaylist.objects.exclude(starter_key="").count(),
            "likes": LikedSong.objects.count(),
            "likes7d": LikedSong.objects.filter(liked_at__gte=week_ago).count(),
        },
        "searches": {
            "total": SearchHistory.objects.count(),
            "last7d": searches.count(),
            "top": [{"query": q, "count": c} for q, c in query_counts.most_common(TOP_N)],
        },
        "charts": {
            "signups": _day_series(users.filter(date_joined__gte=chart_since).values_list("date_joined", flat=True),
                                   today, tz_offset_min),
            "plays": _day_series(plays.filter(started_at__gte=chart_since).values_list("started_at", flat=True),
                                 today, tz_offset_min),
        },
        "topSongs": [{**_song_brief(songs[t["song"]]), "plays": t["plays"], "listeners": t["listeners"]}
                     for t in top_rows if t["song"] in songs],
        "topArtists": [{"name": n, "plays": c} for n, c in artists.most_common(TOP_N)],
        "latestUsers": latest,
        "activity": activity_feed(),
    }


def activity_feed(limit: int = FEED_SIZE) -> list[dict]:
    """Newest first: plays, likes, new playlists, signups and searches of every user."""
    items = []
    for e in PlaybackEvent.objects.select_related("user", "song").order_by("-started_at", "-id")[:limit]:
        items.append({"kind": "play", "at": e.started_at, "username": e.user.username,
                      "text": e.song.title, "detail": _artist_names(e.song), "seconds": e.listened_s})
    for like in LikedSong.objects.select_related("user", "song").order_by("-liked_at", "-id")[:limit]:
        items.append({"kind": "like", "at": like.liked_at, "username": like.user.username,
                      "text": like.song.title, "detail": _artist_names(like.song)})
    for p in LocalPlaylist.objects.select_related("user").order_by("-created_at", "-id")[:limit]:
        items.append({"kind": "starter" if p.starter_key else "playlist", "at": p.created_at,
                      "username": p.user.username, "text": p.title, "detail": ""})
    for u in _real_users().order_by("-date_joined", "-id")[:limit]:
        items.append({"kind": "signup", "at": u.date_joined, "username": u.username, "text": "", "detail": ""})
    for s in SearchHistory.objects.select_related("user").order_by("-searched_at", "-id")[:limit]:
        items.append({"kind": "search", "at": s.searched_at, "username": s.user.username, "text": s.query,
                      "detail": ""})
    items.sort(key=lambda i: i["at"], reverse=True)
    return items[:limit]
