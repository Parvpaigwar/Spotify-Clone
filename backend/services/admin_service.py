"""Admin panel data (/api/v1/admin/..., staff only): who joined Marrow and what is happening in it.

Admins see everything about listeners (user decision 2026-11-30): full emails, every account, plays, searches, likes,
playlists, devices (from login user agents). Only passwords and login tokens never leave this module.
Search queries are shown as typed. Day / hour buckets follow the admin's browser time zone (`tz_offset_min` =
getTimezoneOffset(), minutes UTC - local), like analytics_service.summary.

How the numbers are counted (also explained on the page, `HOW` below):
- "Minutes listened" = real seconds heard (services/listening.py): capped at the song length, the overlapping parts
  of one listener's listens counted once (several tabs / devices at once), only time while playing.
- "Active" = played a song, searched, used or got a login token (signup / login) in that window.
- "Active now" = the same in the last 5 minutes (a token's last use is written at most every 5 minutes).
- The guest user (local development without a login) is never a listener; its plays are shown separately.
- Sessions = one listener's listens with less than 30 minutes of silence between them.
"""

from collections import Counter, defaultdict
from datetime import timedelta

from django.contrib.auth import get_user_model
from django.db.models import Count, Max, Q
from django.utils import timezone

from ytmusic.models import (AuthToken, Blend, BlendMember, Follow, LikedSong, LocalPlaylist, LocalPlaylistItem,
                            PlaybackEvent, Report, SavedItem, SearchHistory, SearchRecentItem, Song, TasteProfile)

from . import listening, report_service
from .auth_service import GUEST_EMAIL, GUEST_USERNAME, NO_EMAIL_DOMAIN

CHART_DAYS = 30
TOP_DAYS = 7
TOP_N = 10
ALL_USERS = 500  # legacy admin/stats: every listener, newest first (capped so the answer stays small)
FEED_SIZE = 30
MAX_PAGE_SIZE = 100
MAX_FEED_WINDOW = 2000  # activity pages deeper than this are not served (merging needs page*size rows per kind)
ACTIVE_NOW = timedelta(minutes=5)
PERIODS = ("today", "7d", "30d", "all")

HOW = {
    "minutes": "Real time heard: each listen is capped at the song's length, the time is only counted while the song "
               "is playing, and when one listener had two tabs or devices playing at once the overlap counts once.",
    "plays": "A play = one song started and heard for at least 5 seconds. Replays after the end are new plays.",
    "active": "Active = played a song, searched, or opened Marrow with their login (or signed up / logged in) in "
              "that window. DAU / WAU / MAU = active today / in 7 days / in 30 days.",
    "activeNow": "Active in the last 5 minutes (playing, searching or using the app).",
    "sessions": "A session = one listener's songs with less than 30 minutes of silence between them.",
    "listeners": "Accounts only: the guest user of local development is never counted.",
    "mode": "Website or app, sent with each listen since 2026-12-02 (older listens: unknown).",
    "devices": "From the browser / app that logged in (each login remembers it).",
    "genres": "From the listeners' taste profiles (genres of the songs they play, like and skip).",
}


# ---------- helpers ----------
def show_email(email: str) -> str:
    """The listener's real email for the admin; placeholder (no email given) / guest addresses -> ''."""
    email = (email or "").strip()
    if not email or email.endswith(NO_EMAIL_DOMAIN) or email == GUEST_EMAIL or "@" not in email:
        return ""
    return email


def _real_users():
    return get_user_model().objects.exclude(username__iexact=GUEST_USERNAME)


def _guest_ids() -> set:
    return set(get_user_model().objects.filter(username__iexact=GUEST_USERNAME).values_list("id", flat=True))


def _clamp_tz(tz_offset_min) -> int:
    try:
        return max(-14 * 60, min(14 * 60, int(tz_offset_min or 0)))
    except (TypeError, ValueError):
        return 0


def _local(dt, tz_offset_min: int):
    return dt - timedelta(minutes=tz_offset_min)


def _local_day(dt, tz_offset_min: int):
    return _local(dt, tz_offset_min).date()


def _day_start(now, tz_offset_min: int):
    local_now = _local(now, tz_offset_min).replace(tzinfo=None)
    return now - (local_now - local_now.replace(hour=0, minute=0, second=0, microsecond=0))  # local midnight


def period_since(period: str, tz_offset_min: int = 0, now=None):
    """Start of a period (None = all time). today = the admin's local midnight."""
    now = now or timezone.now()
    if period == "today":
        return _day_start(now, tz_offset_min)
    if period == "30d":
        return now - timedelta(days=30)
    if period == "all":
        return None
    return now - timedelta(days=7)


def _days(today) -> list:
    return [today - timedelta(days=i) for i in range(CHART_DAYS - 1, -1, -1)]


def _day_series(datetimes, today, tz_offset_min: int) -> list[dict]:
    counts = Counter(_local_day(d, tz_offset_min) for d in datetimes if d)
    return [{"date": d.isoformat(), "count": counts.get(d, 0)} for d in _days(today)]


def _artist_names(song: Song) -> str:
    return ", ".join(a.get("name", "") for a in (song.artists or []) if isinstance(a, dict) and a.get("name"))


def _first_artist(artists) -> str:
    for a in (artists or [])[:1]:
        if isinstance(a, dict) and a.get("name"):
            return a["name"]
    return ""


def _song_brief(song: Song) -> dict:
    return {"videoId": song.video_id, "title": song.title, "artists": _artist_names(song),
            "thumbnail": song.thumbnail or None, "durationS": song.duration_s}


def _user_brief(u) -> dict:
    return {"id": u.id, "username": u.username, "avatar": u.avatar or None, "isAdmin": bool(u.is_staff)}


def paginate(seq, page=1, size=20) -> dict:
    try:
        page = max(1, int(page or 1))
    except (TypeError, ValueError):
        page = 1
    try:
        size = max(1, min(MAX_PAGE_SIZE, int(size or 20)))
    except (TypeError, ValueError):
        size = 20
    total = seq.count() if hasattr(seq, "count") and not isinstance(seq, list) else len(seq)
    start = (page - 1) * size
    return {"results": list(seq[start:start + size]), "page": page, "size": size, "total": total,
            "pages": max(1, -(-total // size))}


def _active_ids(since, until=None) -> set:
    def win(qs, field):
        qs = qs.filter(**{f"{field}__gte": since})
        return qs.filter(**{f"{field}__lt": until}) if until else qs

    ids = set(win(PlaybackEvent.objects, "started_at").values_list("user_id", flat=True))
    ids |= set(win(PlaybackEvent.objects, "ended_at").values_list("user_id", flat=True))
    ids |= set(win(AuthToken.objects, "last_used_at").values_list("user_id", flat=True))
    ids |= set(win(get_user_model().objects, "last_login").values_list("id", flat=True))
    ids |= set(win(AuthToken.objects, "created_at").values_list("user_id", flat=True))  # signed up / logged in
    ids |= set(win(SearchHistory.objects, "searched_at").values_list("user_id", flat=True))
    return ids


def _last_seen_map() -> dict:
    seen = dict(AuthToken.objects.values("user").annotate(at=Max("last_used_at")).values_list("user", "at"))
    for uid, at in PlaybackEvent.objects.values("user").annotate(at=Max("started_at")).values_list("user", "at"):
        if at and (seen.get(uid) is None or at > seen[uid]):
            seen[uid] = at
    return seen


def device_label(ua: str) -> str:
    """A friendly name for a login's user agent: "Android app", "Chrome on Mac", ..."""
    ua = ua or ""
    low = ua.lower()
    if not ua:
        return "Unknown device"
    if "android" in low and ("; wv)" in low or "marrow" in low):
        return "Android app"
    os_name = ("iPhone" if "iphone" in low else "iPad" if "ipad" in low else "Android" if "android" in low
               else "Mac" if "mac os" in low or "macintosh" in low else "Windows" if "windows" in low
               else "Linux" if "linux" in low else "")
    browser = ("Edge" if "edg/" in low else "Opera" if "opr/" in low else "Firefox" if "firefox" in low
               else "Chrome" if "chrome" in low or "crios" in low else "Safari" if "safari" in low
               else "Node" if "node" in low else "")
    if "headlesschrome" in low:
        browser = "Headless Chrome"
    if browser and os_name:
        return f"{browser} on {os_name}"
    return browser or os_name or ua[:40]


# ---------- legacy overview (GET admin/stats; the older app copies still call it) ----------
def stats(tz_offset_min: int = 0) -> dict:
    now = timezone.now()
    tz_offset_min = _clamp_tz(tz_offset_min)
    today = _local_day(now, tz_offset_min)
    day_start = _day_start(now, tz_offset_min)
    chart_since = day_start - timedelta(days=CHART_DAYS - 1)
    week_ago = now - timedelta(days=TOP_DAYS)

    users = _real_users()
    real_ids = set(users.values_list("id", flat=True))
    guest_ids = _guest_ids()

    plays = PlaybackEvent.objects.all()
    week = plays.filter(started_at__gte=week_ago)
    top_rows = list(week.values("song").annotate(plays=Count("id"), listeners=Count("user", distinct=True))
                    .order_by("-plays", "-listeners")[:TOP_N])
    songs = {s.video_id: s for s in Song.objects.filter(video_id__in=[t["song"] for t in top_rows])}
    artists = Counter()
    for artist_list in week.values_list("song__artists", flat=True):
        name = _first_artist(artist_list)
        if name:
            artists[name] += 1

    searches = SearchHistory.objects.filter(searched_at__gte=week_ago)
    query_counts = Counter((q or "").strip().lower() for q in searches.values_list("query", flat=True))
    query_counts.pop("", None)

    play_counts = dict(week.values("user").annotate(n=Count("id")).values_list("user", "n"))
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
            "minutes7d": listening.total_seconds(since=week_ago) // 60,  # real minutes (was SUM(listened_s))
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


# ---------- overview (GET admin/overview?tz=&period=) ----------
def _listen_block(real_rows, since) -> dict:
    sel = [r for r in real_rows if since is None or r["started_at"] >= since]
    raw = sum(r["listened_s"] for r in sel)
    secs = sum(r["seconds"] for r in sel)
    return {"plays": len(sel), "minutes": secs // 60, "loggedMinutes": raw // 60,
            "listeners": len({r["user_id"] for r in sel})}


def overview(tz_offset_min: int = 0, period: str = "7d") -> dict:
    now = timezone.now()
    tz = _clamp_tz(tz_offset_min)
    period = period if period in PERIODS else "7d"
    today = _local_day(now, tz)
    day_start = _day_start(now, tz)
    chart_since = day_start - timedelta(days=CHART_DAYS - 1)
    since = period_since(period, tz, now)
    week_ago, month_ago = now - timedelta(days=7), now - timedelta(days=30)

    users = _real_users()
    real_ids = set(users.values_list("id", flat=True))
    guest_ids = _guest_ids()

    all_rows = listening.rows()  # every event with its real seconds (research scale: a few thousand rows)
    real_rows = [r for r in all_rows if r["user_id"] in real_ids]
    guest_rows = [r for r in all_rows if r["user_id"] in guest_ids]
    period_rows = [r for r in real_rows if since is None or r["started_at"] >= since]

    # sessions (last 30 days)
    sess = listening.sessions([r for r in real_rows if r["started_at"] >= month_ago])
    avg_session = (sum(s["seconds"] for s in sess) / len(sess) / 60) if sess else 0

    # top songs / artists / searches / genres for the period
    song_acc = defaultdict(lambda: {"plays": 0, "seconds": 0, "users": set()})
    for r in period_rows:
        a = song_acc[r["song_id"]]
        a["plays"] += 1
        a["seconds"] += r["seconds"]
        a["users"].add(r["user_id"])
    top_ids = sorted(song_acc, key=lambda k: (-song_acc[k]["plays"], -song_acc[k]["seconds"]))[:TOP_N]
    songs = {s.video_id: s for s in Song.objects.filter(video_id__in=list(song_acc))}
    artist_acc = defaultdict(lambda: {"plays": 0, "seconds": 0})
    for sid, a in song_acc.items():
        name = _first_artist(songs[sid].artists) if sid in songs else ""
        if name:
            artist_acc[name]["plays"] += a["plays"]
            artist_acc[name]["seconds"] += a["seconds"]
    searches = SearchHistory.objects.filter(user_id__in=real_ids)
    if since:
        searches = searches.filter(searched_at__gte=since)
    query_counts = Counter((q or "").strip().lower() for q in searches.values_list("query", flat=True))
    query_counts.pop("", None)
    genres = Counter()
    for g in TasteProfile.objects.filter(user_id__in=real_ids).values_list("genres", flat=True):
        for name, score in (g or {}).items():
            if isinstance(score, (int, float)) and score > 0:
                genres[name] += score

    # mode / platform split of the period's listens
    meta = {e["id"]: e for e in PlaybackEvent.objects.filter(id__in=[r["id"] for r in period_rows])
            .values("id", "mode", "platform")}
    modes = defaultdict(lambda: {"plays": 0, "minutes": 0})
    platforms = defaultdict(lambda: {"plays": 0, "minutes": 0})
    msecs, psecs = defaultdict(int), defaultdict(int)
    for r in period_rows:
        m = meta.get(r["id"], {})
        mk, pk = m.get("mode") or "unknown", m.get("platform") or "unknown"
        modes[mk]["plays"] += 1
        msecs[mk] += r["seconds"]
        platforms[pk]["plays"] += 1
        psecs[pk] += r["seconds"]
    for k in modes:
        modes[k]["minutes"] = msecs[k] // 60
    for k in platforms:
        platforms[k]["minutes"] = psecs[k] // 60
    devices = Counter()
    for uid, ua in AuthToken.objects.filter(user_id__in=real_ids, last_used_at__gte=month_ago).values_list("user_id", "user_agent"):
        devices[device_label(ua)] += 1

    # charts (30 local days) + hour-of-day heatmap (weekday x hour, real minutes, 30 days)
    chart_rows = [r for r in real_rows if r["started_at"] >= chart_since]
    by_day_secs, by_day_plays, by_day_users = defaultdict(int), Counter(), defaultdict(set)
    heat = [[0] * 24 for _ in range(7)]
    for r in chart_rows:
        loc = _local(r["started_at"], tz)
        d = loc.date()
        by_day_secs[d] += r["seconds"]
        by_day_plays[d] += 1
        by_day_users[d].add(r["user_id"])
        heat[loc.weekday()][loc.hour] += r["seconds"]
    days = _days(today)

    active_today = _active_ids(day_start) & real_ids
    return {
        "generatedAt": now,
        "period": period,
        "users": {
            "total": len(real_ids),
            "verified": users.filter(email_verified_at__isnull=False).count(),
            "admins": users.filter(is_staff=True).count(),
            "newToday": users.filter(date_joined__gte=day_start).count(),
            "new7d": users.filter(date_joined__gte=week_ago).count(),
            "new30d": users.filter(date_joined__gte=month_ago).count(),
            "activeNow": len(_active_ids(now - ACTIVE_NOW) & real_ids),
            "dau": len(active_today),
            "wau": len(_active_ids(week_ago) & real_ids),
            "mau": len(_active_ids(month_ago) & real_ids),
        },
        "listening": {
            "today": _listen_block(real_rows, day_start),
            "7d": _listen_block(real_rows, week_ago),
            "30d": _listen_block(real_rows, month_ago),
            "all": _listen_block(real_rows, None),
            "guest": _listen_block(guest_rows, None),
            "avgSessionMin": round(avg_session, 1),
            "sessions30d": len(sess),
        },
        "library": {
            "playlists": LocalPlaylist.objects.filter(starter_key="", user_id__in=real_ids).count(),
            "starterPlaylists": LocalPlaylist.objects.exclude(starter_key="").count(),
            "likes": LikedSong.objects.filter(user_id__in=real_ids).count(),
            "likes7d": LikedSong.objects.filter(user_id__in=real_ids, liked_at__gte=week_ago).count(),
            "follows": Follow.objects.count(),
            "blends": Blend.objects.count(),
            "saved": SavedItem.objects.filter(user_id__in=real_ids).count(),
        },
        "searches": {
            "total": SearchHistory.objects.filter(user_id__in=real_ids).count(),
            "period": searches.count(),
        },
        "top": {
            "songs": [{**_song_brief(songs[k]), "plays": song_acc[k]["plays"], "minutes": song_acc[k]["seconds"] // 60,
                       "listeners": len(song_acc[k]["users"])} for k in top_ids if k in songs],
            "artists": [{"name": n, "plays": a["plays"], "minutes": a["seconds"] // 60}
                        for n, a in sorted(artist_acc.items(), key=lambda x: (-x[1]["plays"], -x[1]["seconds"]))[:TOP_N]],
            "searches": [{"query": q, "count": c} for q, c in query_counts.most_common(TOP_N)],
            "genres": [{"name": n, "score": round(s, 1)} for n, s in genres.most_common(TOP_N)],
        },
        "modes": dict(modes),
        "platforms": dict(platforms),
        "devices": [{"name": n, "count": c} for n, c in devices.most_common(8)],
        "charts": {
            "signups": _day_series(users.filter(date_joined__gte=chart_since).values_list("date_joined", flat=True),
                                   today, tz),
            "plays": [{"date": d.isoformat(), "count": by_day_plays.get(d, 0)} for d in days],
            "minutes": [{"date": d.isoformat(), "count": by_day_secs.get(d, 0) // 60} for d in days],
            "listeners": [{"date": d.isoformat(), "count": len(by_day_users.get(d, ()))} for d in days],
        },
        "heatmap": [[s // 60 for s in row] for row in heat],  # [weekday 0 = Monday][hour] = real minutes
        "reports": report_service.counts(),
        "how": HOW,
    }


# ---------- listeners (GET admin/users) ----------
USER_SORTS = ("joined", "seen", "plays", "minutes", "name", "likes", "searches")
USER_FILTERS = ("verified", "unverified", "admin", "active7d", "inactive30d", "new7d", "noplays")


def users_list(q: str = "", sort: str = "joined", direction: str = "desc", flt: str = "", page=1, size=25) -> dict:
    now = timezone.now()
    qs = _real_users()
    if q:
        qs = qs.filter(Q(username__icontains=q) | Q(email__icontains=q) | Q(display_name__icontains=q))
    if flt == "verified":
        qs = qs.filter(email_verified_at__isnull=False)
    elif flt == "unverified":
        qs = qs.filter(email_verified_at__isnull=True)
    elif flt == "admin":
        qs = qs.filter(is_staff=True)
    elif flt == "new7d":
        qs = qs.filter(date_joined__gte=now - timedelta(days=7))
    users = list(qs)
    ids = {u.id for u in users}
    if flt == "active7d":
        act = _active_ids(now - timedelta(days=7))
        users = [u for u in users if u.id in act]
    elif flt == "inactive30d":
        act = _active_ids(now - timedelta(days=30))
        users = [u for u in users if u.id not in act]

    per = listening.per_user(PlaybackEvent.objects.filter(user_id__in=ids))
    week = listening.per_user(PlaybackEvent.objects.filter(user_id__in=ids), since=now - timedelta(days=7))
    likes = dict(LikedSong.objects.filter(user_id__in=ids).values("user").annotate(n=Count("id")).values_list("user", "n"))
    playlists = dict(LocalPlaylist.objects.filter(user_id__in=ids).values("user").annotate(n=Count("id")).values_list("user", "n"))
    searches = dict(SearchHistory.objects.filter(user_id__in=ids).values("user").annotate(n=Count("id")).values_list("user", "n"))
    reports = dict(Report.objects.filter(user_id__in=ids).values("user").annotate(n=Count("id")).values_list("user", "n"))
    seen = _last_seen_map()
    if flt == "noplays":
        users = [u for u in users if not per.get(u.id)]

    def row(u):
        last = max([d for d in (seen.get(u.id), u.last_login) if d], default=None)
        p = per.get(u.id, {})
        return {"id": u.id, "username": u.username, "displayName": u.display_name or "", "email": show_email(u.email),
                "avatar": u.avatar or None, "joined": u.date_joined, "verified": bool(u.email_verified_at),
                "isAdmin": bool(u.is_staff), "isActive": bool(u.is_active), "lastSeen": last,
                "activeNow": bool(last and now - last <= ACTIVE_NOW),
                "plays": p.get("plays", 0), "minutes": p.get("seconds", 0) // 60,
                "plays7d": week.get(u.id, {}).get("plays", 0), "minutes7d": week.get(u.id, {}).get("seconds", 0) // 60,
                "likes": likes.get(u.id, 0), "playlists": playlists.get(u.id, 0), "searches": searches.get(u.id, 0),
                "reports": reports.get(u.id, 0)}

    out = [row(u) for u in users]
    epoch = timezone.now() - timedelta(days=365 * 100)
    key = {"joined": lambda r: r["joined"], "seen": lambda r: r["lastSeen"] or epoch, "plays": lambda r: r["plays"],
           "minutes": lambda r: r["minutes"], "name": lambda r: r["username"].lower(), "likes": lambda r: r["likes"],
           "searches": lambda r: r["searches"]}.get(sort if sort in USER_SORTS else "joined")
    out.sort(key=lambda r: (key(r), r["id"]), reverse=(direction != "asc"))
    return {**paginate(out, page, size), "sort": sort, "dir": direction, "filter": flt, "q": q}


# ---------- one listener (GET admin/users/<id>, admin/users/<id>/<section>) ----------
def _user_or_404(uid):
    from domain.interfaces import UpstreamError

    u = get_user_model().objects.filter(pk=uid).first()
    if u is None:
        raise UpstreamError("NOT_FOUND", "No such listener", status=404, source="marrow")
    return u


def _history_rows(u, page=1, size=30) -> dict:
    real = {r["id"]: r["seconds"] for r in listening.rows(PlaybackEvent.objects.filter(user=u))}
    qs = PlaybackEvent.objects.filter(user=u).select_related("song").order_by("-started_at", "-id")
    res = paginate(qs, page, size)
    res["results"] = [{"id": e.id, "at": e.started_at, "endedAt": e.ended_at, "song": _song_brief(e.song),
                       "loggedSeconds": e.listened_s, "seconds": real.get(e.id, 0), "mode": e.mode or None,
                       "platform": e.platform or None} for e in res["results"]]
    return res


def user_section(uid, section: str, page=1, size=30) -> dict:
    u = _user_or_404(uid)
    if section == "history":
        return _history_rows(u, page, size)
    if section == "searches":
        res = paginate(SearchHistory.objects.filter(user=u).order_by("-searched_at", "-id"), page, size)
        res["results"] = [{"query": s.query, "at": s.searched_at} for s in res["results"]]
        return res
    if section == "likes":
        res = paginate(LikedSong.objects.filter(user=u).select_related("song").order_by("-liked_at", "-id"), page, size)
        res["results"] = [{"at": like.liked_at, "song": _song_brief(like.song)} for like in res["results"]]
        return res
    from domain.interfaces import UpstreamError

    raise UpstreamError("NOT_FOUND", "Unknown section (history, searches, likes)", status=404, source="marrow")


def user_detail(uid, tz_offset_min: int = 0) -> dict:
    u = _user_or_404(uid)
    now = timezone.now()
    tz = _clamp_tz(tz_offset_min)
    rows = listening.rows(PlaybackEvent.objects.filter(user=u))
    secs = sum(r["seconds"] for r in rows)
    week_ago = now - timedelta(days=7)
    songs = {s.video_id: s for s in Song.objects.filter(video_id__in={r["song_id"] for r in rows})}
    song_acc = defaultdict(lambda: {"plays": 0, "seconds": 0})
    artist_acc = defaultdict(lambda: {"plays": 0, "seconds": 0})
    hours = [0] * 24
    today = _local_day(now, tz)
    by_day = defaultdict(int)
    for r in rows:
        song_acc[r["song_id"]]["plays"] += 1
        song_acc[r["song_id"]]["seconds"] += r["seconds"]
        name = _first_artist(songs[r["song_id"]].artists) if r["song_id"] in songs else ""
        if name:
            artist_acc[name]["plays"] += 1
            artist_acc[name]["seconds"] += r["seconds"]
        loc = _local(r["started_at"], tz)
        hours[loc.hour] += r["seconds"] // 60
        by_day[loc.date()] += r["seconds"]
    sess = listening.sessions(rows)
    last = PlaybackEvent.objects.filter(user=u).select_related("song").order_by("-started_at", "-id").first()
    first = PlaybackEvent.objects.filter(user=u).order_by("started_at").values_list("started_at", flat=True).first()
    seen = max([d for d in (AuthToken.objects.filter(user=u).aggregate(m=Max("last_used_at"))["m"], u.last_login,
                            last.started_at if last else None) if d], default=None)
    taste = TasteProfile.objects.filter(user=u).first()
    top = lambda d, n=10: sorted(((k, v) for k, v in (d or {}).items() if isinstance(v, (int, float))), key=lambda x: -x[1])[:n]  # noqa: E731

    playlists = []
    for p in LocalPlaylist.objects.filter(user=u).order_by("-created_at", "-id"):
        items = list(LocalPlaylistItem.objects.filter(playlist=p).select_related("song").order_by("position")[:200])
        playlists.append({"id": p.id, "title": p.title, "starter": p.starter_key or None, "createdAt": p.created_at,
                          "image": p.image if p.image.startswith(("/theme/", "https://")) else None,
                          "count": len(items), "songs": [_song_brief(i.song) for i in items]})

    tokens = AuthToken.objects.filter(user=u).order_by("-last_used_at", "-created_at")
    platforms = Counter(PlaybackEvent.objects.filter(user=u).exclude(platform="").values_list("platform", flat=True))
    modes = Counter(PlaybackEvent.objects.filter(user=u).exclude(mode="").values_list("mode", flat=True))
    blends = BlendMember.objects.filter(user=u).select_related("blend")

    return {
        "profile": {"id": u.id, "username": u.username, "displayName": u.display_name or "", "email": show_email(u.email),
                    "avatar": u.avatar or None, "joined": u.date_joined, "lastLogin": u.last_login, "lastSeen": seen,
                    "activeNow": bool(seen and now - seen <= ACTIVE_NOW), "verified": bool(u.email_verified_at),
                    "verifiedAt": u.email_verified_at, "isAdmin": bool(u.is_staff), "isActive": bool(u.is_active),
                    "starterPlaylistsAt": u.starter_playlists_at, "isGuest": u.username.lower() == GUEST_USERNAME},
        "totals": {
            "plays": len(rows), "minutes": secs // 60,
            "loggedMinutes": sum(r["listened_s"] for r in rows) // 60,
            "plays7d": sum(1 for r in rows if r["started_at"] >= week_ago),
            "minutes7d": sum(r["seconds"] for r in rows if r["started_at"] >= week_ago) // 60,
            "likes": LikedSong.objects.filter(user=u).count(),
            "playlists": len(playlists),
            "searches": SearchHistory.objects.filter(user=u).count(),
            "following": Follow.objects.filter(follower=u).count(),
            "followers": Follow.objects.filter(followee=u).count(),
            "blends": blends.count(),
            "saved": SavedItem.objects.filter(user=u).count(),
            "reports": Report.objects.filter(user=u).count(),
            "sessions": len(sess),
            "avgSessionMin": round(sum(s["seconds"] for s in sess) / len(sess) / 60, 1) if sess else 0,
        },
        "lastPlayed": {"song": _song_brief(last.song), "at": last.started_at, "seconds": next(
            (r["seconds"] for r in rows if r["id"] == last.id), 0)} if last else None,
        "firstPlayedAt": first,
        "topSongs": [{**_song_brief(songs[k]), "plays": a["plays"], "minutes": a["seconds"] // 60}
                     for k, a in sorted(song_acc.items(), key=lambda x: (-x[1]["plays"], -x[1]["seconds"]))[:TOP_N] if k in songs],
        "topArtists": [{"name": n, "plays": a["plays"], "minutes": a["seconds"] // 60}
                       for n, a in sorted(artist_acc.items(), key=lambda x: (-x[1]["plays"], -x[1]["seconds"]))[:TOP_N]],
        "taste": {"artists": [{"name": k, "score": round(v, 1)} for k, v in top(taste.artists if taste else {})],
                  "genres": [{"name": k, "score": round(v, 1)} for k, v in top(taste.genres if taste else {})]},
        "hours": hours,
        "chart": [{"date": d.isoformat(), "count": by_day.get(d, 0) // 60} for d in _days(today)],
        "devices": [{"name": device_label(t.user_agent), "userAgent": t.user_agent, "since": t.created_at,
                     "lastUsed": t.last_used_at} for t in tokens[:20]],
        "platforms": dict(platforms), "modes": dict(modes),
        "history": _history_rows(u, 1, 30),
        "searches": [{"query": s.query, "at": s.searched_at} for s in SearchHistory.objects.filter(user=u).order_by("-searched_at", "-id")[:30]],
        "likes": [{"at": like.liked_at, "song": _song_brief(like.song)} for like in LikedSong.objects.filter(user=u).select_related("song").order_by("-liked_at", "-id")[:30]],
        "playlistsList": playlists,
        "recentItems": [{"kind": r.kind, "id": r.item_id, "title": r.title, "subtitle": r.subtitle,
                         "thumbnail": r.thumbnail or None, "at": r.opened_at}
                        for r in SearchRecentItem.objects.filter(user=u).order_by("-opened_at")[:20]],
        "saved": [{"kind": s.kind, "id": s.item_id, "title": s.title, "subtitle": s.subtitle, "at": s.saved_at}
                  for s in SavedItem.objects.filter(user=u).order_by("-saved_at")[:50]],
        "following": [_user_brief(f.followee) for f in Follow.objects.filter(follower=u).select_related("followee")[:50]],
        "followers": [_user_brief(f.follower) for f in Follow.objects.filter(followee=u).select_related("follower")[:50]],
        "blends": [{"id": m.blend.id, "title": m.blend.title, "joinedAt": m.joined_at,
                    "members": m.blend.members.count()} for m in blends],
        "reports": [report_service.admin_json(r) for r in Report.objects.filter(user=u).select_related("user").prefetch_related("images")[:50]],
    }


# ---------- live activity (GET admin/activity?kind=&user=&page=) ----------
FEED_KINDS = ("play", "like", "playlist", "starter", "signup", "search", "report", "follow", "blend")


def activity(kind: str = "", user_id=None, page=1, size=30) -> dict:
    try:
        page = max(1, int(page or 1))
        size = max(1, min(MAX_PAGE_SIZE, int(size or 30)))
    except (TypeError, ValueError):
        page, size = 1, 30
    window = min(page * size, MAX_FEED_WINDOW) + 1  # one more than shown: tells whether there is a next page
    kinds = {kind} if kind in FEED_KINDS else set(FEED_KINDS)
    uf = (lambda qs, f="user_id": qs.filter(**{f: user_id})) if user_id else (lambda qs, f="user_id": qs)
    items = []
    if "play" in kinds:
        evs = list(uf(PlaybackEvent.objects).select_related("user", "song").order_by("-started_at", "-id")[:window])
        real = {}
        if evs:
            for uid in {e.user_id for e in evs}:
                lo = min(e.started_at for e in evs if e.user_id == uid)
                real.update({r["id"]: r["seconds"] for r in listening.rows(PlaybackEvent.objects.filter(user_id=uid), since=lo)})
        for e in evs:
            items.append({"kind": "play", "at": e.started_at, "user": _user_brief(e.user), "username": e.user.username,
                          "text": e.song.title, "detail": _artist_names(e.song), "seconds": real.get(e.id, 0),
                          "videoId": e.song_id, "mode": e.mode or None, "platform": e.platform or None})
    if "like" in kinds:
        for like in uf(LikedSong.objects).select_related("user", "song").order_by("-liked_at", "-id")[:window]:
            items.append({"kind": "like", "at": like.liked_at, "user": _user_brief(like.user), "username": like.user.username,
                          "text": like.song.title, "detail": _artist_names(like.song), "videoId": like.song_id})
    if kinds & {"playlist", "starter"}:
        qs = uf(LocalPlaylist.objects).select_related("user").order_by("-created_at", "-id")
        if kinds.isdisjoint({"starter"}):
            qs = qs.filter(starter_key="")
        elif kinds.isdisjoint({"playlist"}):
            qs = qs.exclude(starter_key="")
        for p in qs[:window]:
            items.append({"kind": "starter" if p.starter_key else "playlist", "at": p.created_at, "user": _user_brief(p.user),
                          "username": p.user.username, "text": p.title, "detail": ""})
    if "signup" in kinds:
        qs = _real_users().filter(pk=user_id) if user_id else _real_users()
        for u in qs.order_by("-date_joined", "-id")[:window]:
            items.append({"kind": "signup", "at": u.date_joined, "user": _user_brief(u), "username": u.username,
                          "text": "", "detail": ""})
    if "search" in kinds:
        for s in uf(SearchHistory.objects).select_related("user").order_by("-searched_at", "-id")[:window]:
            items.append({"kind": "search", "at": s.searched_at, "user": _user_brief(s.user), "username": s.user.username,
                          "text": s.query, "detail": ""})
    if "report" in kinds:
        for r in uf(Report.objects).select_related("user").order_by("-created_at", "-id")[:window]:
            items.append({"kind": "report", "at": r.created_at, "user": _user_brief(r.user), "username": r.user.username,
                          "text": r.title, "detail": r.kind, "reportId": r.id})
    if "follow" in kinds:
        for f in uf(Follow.objects, "follower_id").select_related("follower", "followee").order_by("-created_at", "-id")[:window]:
            items.append({"kind": "follow", "at": f.created_at, "user": _user_brief(f.follower), "username": f.follower.username,
                          "text": f.followee.username, "detail": "", "otherUserId": f.followee_id})
    if "blend" in kinds:
        for m in uf(BlendMember.objects).select_related("user", "blend").order_by("-joined_at", "-id")[:window]:
            items.append({"kind": "blend", "at": m.joined_at, "user": _user_brief(m.user), "username": m.user.username,
                          "text": m.blend.title, "detail": ""})
    items.sort(key=lambda i: i["at"], reverse=True)
    start = (page - 1) * size
    return {"results": items[start:start + size], "page": page, "size": size,
            "hasMore": len(items) > start + size and window < MAX_FEED_WINDOW, "kind": kind or "", "user": user_id}


def activity_feed(limit: int = FEED_SIZE) -> list[dict]:
    """Legacy (admin/stats): newest first, every kind, `username` + text."""
    return activity(page=1, size=limit)["results"]


# ---------- songs (GET admin/songs, admin/songs/<videoId>) ----------
def songs_list(period: str = "7d", tz_offset_min: int = 0, q: str = "", sort: str = "plays", page=1, size=30) -> dict:
    tz = _clamp_tz(tz_offset_min)
    since = period_since(period, tz)
    real_ids = set(_real_users().values_list("id", flat=True))
    acc = defaultdict(lambda: {"plays": 0, "seconds": 0, "users": set(), "last": None})
    for r in listening.rows(since=since):
        if r["user_id"] not in real_ids:
            continue
        a = acc[r["song_id"]]
        a["plays"] += 1
        a["seconds"] += r["seconds"]
        a["users"].add(r["user_id"])
        a["last"] = max(a["last"], r["started_at"]) if a["last"] else r["started_at"]
    songs = Song.objects.filter(video_id__in=list(acc))
    if q:
        songs = songs.filter(Q(title__icontains=q) | Q(artists__icontains=q))
    out = [{**_song_brief(s), "plays": acc[s.video_id]["plays"], "minutes": acc[s.video_id]["seconds"] // 60,
            "listeners": len(acc[s.video_id]["users"]), "lastPlayed": acc[s.video_id]["last"]} for s in songs]
    key = {"minutes": "minutes", "listeners": "listeners", "recent": "lastPlayed"}.get(sort, "plays")
    out.sort(key=lambda r: (r[key] or 0, r["plays"]) if key != "lastPlayed" else (r[key], r["plays"]), reverse=True)
    return {**paginate(out, page, size), "period": period if period in PERIODS else "7d", "sort": sort}


def song_detail(video_id: str, period: str = "all", tz_offset_min: int = 0) -> dict:
    from domain.interfaces import UpstreamError

    song = Song.objects.filter(video_id=video_id).first()
    if not song:
        raise UpstreamError("NOT_FOUND", "No such song", status=404, source="marrow")
    since = period_since(period, _clamp_tz(tz_offset_min))
    rows = listening.rows(PlaybackEvent.objects.filter(song_id=video_id), since=since)
    # overlap is per listener across all their songs: re-read with every event of those listeners
    uids = {r["user_id"] for r in rows}
    real = {r["id"]: r["seconds"] for r in listening.rows(PlaybackEvent.objects.filter(user_id__in=uids), since=since)}
    users = {u.id: u for u in get_user_model().objects.filter(id__in=uids)}
    per = defaultdict(lambda: {"plays": 0, "seconds": 0, "last": None})
    for r in rows:
        p = per[r["user_id"]]
        p["plays"] += 1
        p["seconds"] += real.get(r["id"], 0)
        p["last"] = max(p["last"], r["started_at"]) if p["last"] else r["started_at"]
    listeners = sorted(({"user": _user_brief(users[uid]), "plays": p["plays"], "minutes": p["seconds"] // 60,
                         "seconds": p["seconds"], "lastPlayed": p["last"]} for uid, p in per.items() if uid in users),
                       key=lambda x: (-x["plays"], -x["seconds"]))
    recent = PlaybackEvent.objects.filter(song_id=video_id).select_related("user").order_by("-started_at", "-id")
    if since:
        recent = recent.filter(started_at__gte=since)
    return {
        "song": _song_brief(song),
        "period": period,
        "totals": {"plays": len(rows), "minutes": sum(real.get(r["id"], 0) for r in rows) // 60,
                   "listeners": len(listeners), "likes": LikedSong.objects.filter(song_id=video_id).count(),
                   "inPlaylists": LocalPlaylistItem.objects.filter(song_id=video_id).values("playlist").distinct().count()},
        "listeners": listeners,
        "recent": [{"at": e.started_at, "user": _user_brief(e.user), "seconds": real.get(e.id, 0),
                    "loggedSeconds": e.listened_s} for e in recent[:50]],
        "likedBy": [{"user": _user_brief(like.user), "at": like.liked_at}
                    for like in LikedSong.objects.filter(song_id=video_id).select_related("user").order_by("-liked_at")[:50]],
    }


# ---------- a number's breakdown (GET admin/metric/<key>?period=) ----------
METRICS = ("minutes", "plays", "listeners", "active", "signups", "verified", "likes", "playlists", "searches", "sessions")


def metric(key: str, period: str = "7d", tz_offset_min: int = 0, page=1, size=50) -> dict:
    from domain.interfaces import UpstreamError

    if key not in METRICS:
        raise UpstreamError("NOT_FOUND", "Unknown number", status=404, source="marrow")
    tz = _clamp_tz(tz_offset_min)
    period = period if period in PERIODS else "7d"
    since = period_since(period, tz)
    users = {u.id: u for u in _real_users()}
    rows = []
    note = HOW.get(key, "")
    if key in ("minutes", "plays", "listeners", "sessions"):
        per = listening.per_user(PlaybackEvent.objects.filter(user_id__in=users), since=since)
        if key == "sessions":
            sess = listening.sessions(listening.rows(PlaybackEvent.objects.filter(user_id__in=users), since=since))
            cnt, secs = Counter(), Counter()
            for s in sess:
                cnt[s["user_id"]] += 1
                secs[s["user_id"]] += s["seconds"]
            rows = [{"user": _user_brief(users[uid]), "value": cnt[uid],
                     "label": f"{cnt[uid]} sessions · avg {round(secs[uid] / cnt[uid] / 60, 1)} min"} for uid in cnt]
        else:
            for uid, p in per.items():
                rows.append({"user": _user_brief(users[uid]),
                             "value": p["seconds"] // 60 if key in ("minutes", "listeners") else p["plays"],
                             "seconds": p["seconds"],
                             "label": f"{p['seconds'] // 60} min · {p['plays']} plays"})
        note = HOW["minutes"] if key in ("minutes", "listeners") else HOW.get(key, "")
    elif key == "active":
        act = _active_ids(since or timezone.now() - timedelta(days=365 * 50))
        seen = _last_seen_map()
        for uid in act:
            if uid in users:
                rows.append({"user": _user_brief(users[uid]), "at": seen.get(uid), "value": None, "label": ""})
        rows.sort(key=lambda r: r["at"] or timezone.now() - timedelta(days=36500), reverse=True)
    elif key == "signups":
        for u in sorted(users.values(), key=lambda u: u.date_joined, reverse=True):
            if since is None or u.date_joined >= since:
                rows.append({"user": _user_brief(u), "at": u.date_joined, "label": show_email(u.email) or "no email"})
    elif key == "verified":
        for u in sorted((u for u in users.values() if u.email_verified_at), key=lambda u: u.email_verified_at, reverse=True):
            rows.append({"user": _user_brief(u), "at": u.email_verified_at, "label": show_email(u.email)})
    elif key == "likes":
        qs = LikedSong.objects.filter(user_id__in=users).select_related("user", "song").order_by("-liked_at")
        if since:
            qs = qs.filter(liked_at__gte=since)
        rows = [{"user": _user_brief(x.user), "at": x.liked_at, "text": x.song.title, "label": _artist_names(x.song),
                 "videoId": x.song_id} for x in qs[:1000]]
    elif key == "playlists":
        qs = LocalPlaylist.objects.filter(user_id__in=users).select_related("user").annotate(n=Count("items")).order_by("-created_at")
        if since:
            qs = qs.filter(created_at__gte=since)
        rows = [{"user": _user_brief(p.user), "at": p.created_at, "text": p.title,
                 "label": f"{p.n} songs" + (" · starter" if p.starter_key else ""), "value": p.n} for p in qs[:1000]]
    elif key == "searches":
        qs = SearchHistory.objects.filter(user_id__in=users).select_related("user").order_by("-searched_at")
        if since:
            qs = qs.filter(searched_at__gte=since)
        rows = [{"user": _user_brief(s.user), "at": s.searched_at, "text": s.query, "label": ""} for s in qs[:1000]]
    if key in ("minutes", "plays", "listeners", "sessions"):
        rows.sort(key=lambda r: (-(r["value"] or 0), -(r.get("seconds") or 0)))
    total = sum(r.get("value") or 0 for r in rows) if key in ("minutes", "plays", "sessions") else len(rows)
    return {**paginate(rows, page, size), "key": key, "period": period, "note": note, "sum": total}
