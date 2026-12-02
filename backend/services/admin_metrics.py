"""Admin panel: what is behind every number (GET admin/metric/<key>?period=&tz=&filter=<name>.<value>).

Every tile, chart bar and list row of the admin overview opens one of these pages (2026-12-02, "nothing is a dead
end"). One answer shape for all of them, rendered by one frontend component (browse/admin/admin-metric.component.ts):

  {key, period, title, note, unit, sum, filter: {name, value, label} | null,
   totals: [{key, label, value, unit?, metric?}],          tiles; `metric` = the page a tile opens
   chart:  {title, unit, hourly, series: [{date, label, count}]} | null,   bars; daily bars open filter day.<date>
   tables: [{id, title, columns: [{key, label, type}], rows: [...], sort, dir}]}

Rows are complete lists (sorted the default way, at most MAX_ROWS); the page sorts them by any column itself.
Cell types: user ({id, username, avatar}), song (song group brief), num, min (minutes), sec, date, text, filter
({name, value, label}: opens this page filtered), metric, report.

Keys: minutes · plays · listeners · sessions (listening, real seconds + the play rule of services/listening.py) ·
modes · platforms · active · activeNow · signups · verified · likes · playlists · searches · reports · devices ·
genres. Filters: day (local YYYY-MM-DD), slot (<weekday 0=Mon>-<hour>), mode, platform, artist, user, query, device,
genre. Guest (local development without an account) is never counted, like on the overview.
"""

from collections import Counter, defaultdict
from datetime import timedelta

from django.db.models import Count
from django.utils import timezone

from ytmusic.models import AuthToken, LikedSong, LocalPlaylist, Report, SearchHistory, Song, TasteProfile

from . import listening, song_identity
from .admin_service import (ACTIVE_NOW, HOW, PERIODS, _active_ids, _clamp_tz, _first_artist, _last_seen_map,
                            _local, _real_users, _user_brief, device_label, period_since, show_email)

MAX_ROWS = 1000
LOG_ROWS = 500
ALL_DAYS = 365  # an "all time" chart shows at most the last year
DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]
MODE_LABEL = {"web": "Website", "app": "App", "unknown": "Not recorded"}
PLATFORM_LABEL = {"web": "Website", "android": "Android", "ios": "iPhone", "unknown": "Not recorded"}

LISTENING = ("minutes", "plays", "listeners", "sessions")
METRICS = LISTENING + ("modes", "platforms", "active", "activeNow", "signups", "verified", "likes", "playlists",
                       "searches", "reports", "devices", "genres")
TITLES = {"minutes": "Minutes listened", "plays": "Plays", "listeners": "Listeners who played",
          "sessions": "Listening sessions", "modes": "Website or app", "platforms": "Platforms",
          "active": "Active listeners", "activeNow": "Active now", "signups": "New listeners",
          "verified": "Verified emails", "likes": "Liked songs", "playlists": "Playlists made", "searches": "Searches",
          "reports": "Reports", "devices": "Devices", "genres": "Genres"}


# ---------- song groups ----------
def artist_names(artists) -> str:
    return ", ".join(a.get("name", "") for a in (artists or []) if isinstance(a, dict) and a.get("name"))


def song_briefs(keys: dict, extra_ids=()) -> dict:
    """{group key: brief} for the groups of `keys` ({video id: key}) + songs in extra_ids (liked, never played)."""
    ids = set(keys) | set(extra_ids)
    songs = {s.video_id: s for s in Song.objects.filter(video_id__in=list(ids))}
    members = defaultdict(list)
    for vid in ids:
        members[keys.get(vid) or song_identity.plain_id(vid)].append(vid)
    out = {}
    for k, mids in members.items():
        mids.sort(key=song_identity._rank)
        have = [songs[m] for m in [k, *mids] if m in songs]
        if not have:
            continue
        main = have[0]
        out[k] = {"videoId": k, "key": k, "title": main.title, "artists": artist_names(main.artists),
                  "artist": _first_artist(main.artists), "thumbnail": next((s.thumbnail for s in have if s.thumbnail), None),
                  "durationS": next((s.duration_s for s in have if s.duration_s), None), "ids": mids}
    return out


# ---------- shared data of one request ----------
class Ctx:
    def __init__(self, tz_offset_min=0, period="7d", now=None):
        self.now = now or timezone.now()
        self.tz = _clamp_tz(tz_offset_min)
        self.period = period if period in PERIODS else "7d"
        self.since = period_since(self.period, self.tz, self.now)
        self.users = {u.id: u for u in _real_users()}
        self._keys = self._rows = self._briefs = None

    @property
    def keys(self):
        if self._keys is None:
            self._keys = song_identity.keys_for_events()
        return self._keys

    @property
    def rows(self):
        """Every listen of a real listener (all time) with seconds / key / play."""
        if self._rows is None:
            self._rows = [r for r in listening.rows(keys=self.keys) if r["user_id"] in self.users]
        return self._rows

    def briefs(self, extra_ids=()):
        if self._briefs is None or extra_ids:
            b = song_briefs(self.keys, extra_ids)
            if extra_ids:
                return b
            self._briefs = b
        return self._briefs

    def in_period(self, dt) -> bool:
        return dt is not None and (self.since is None or dt >= self.since)

    def local(self, dt):
        return _local(dt, self.tz)

    def day(self, dt) -> str:
        return self.local(dt).date().isoformat()

    def user(self, uid):
        u = self.users.get(uid)
        return _user_brief(u) if u else None

    def key_of(self, video_id):
        return self.keys.get(video_id) or song_identity.plain_id(video_id)


def day_series(ctx: Ctx, items, hourly=False, first_day=None) -> list[dict]:
    """items: [(datetime, amount)] already in the period. Daily bars over the period (all time: from the first item,
    at most a year), or 24 hourly bars (period today / one day)."""
    if hourly:
        acc = Counter()
        for dt, n in items:
            acc[ctx.local(dt).hour] += n
        return [{"date": f"h{h:02d}", "label": f"{h}:00", "count": acc.get(h, 0)} for h in range(24)]
    today = ctx.local(ctx.now).date()
    if ctx.since is not None:
        start = ctx.local(ctx.since).date()
    else:
        dates = [ctx.local(dt).date() for dt, _ in items]
        start = min(dates + ([first_day] if first_day else []), default=today)
    start = max(start, today - timedelta(days=ALL_DAYS - 1))
    acc = Counter()
    for dt, n in items:
        acc[ctx.local(dt).date()] += n
    out, d = [], start
    while d <= today:
        out.append({"date": d.isoformat(), "label": d.isoformat(), "count": acc.get(d, 0)})
        d += timedelta(days=1)
    return out


def col(key, label, type_="num"):
    return {"key": key, "label": label, "type": type_}


def table(id_, title, columns, rows, sort, direction="desc"):
    return {"id": id_, "title": title, "columns": columns, "rows": rows[:MAX_ROWS], "total": len(rows),
            "sort": sort, "dir": direction}


def _sorted(rows, *keys):
    """Default order: the given numeric keys descending, then the label."""
    return sorted(rows, key=lambda r: tuple(-(r.get(k) or 0) for k in keys) + (str(r.get("_name", "")),))


# ---------- filters ----------
def _filter_label(ctx: Ctx, name, value):
    if name == "user":
        u = ctx.users.get(_int(value))
        return f"listener {u.username}" if u else "listener ?"
    if name == "slot":
        try:
            wd, h = (int(x) for x in value.split("-"))
            return f"{DAYS[wd]} {h}:00"
        except (ValueError, IndexError):
            return value
    if name == "mode":
        return MODE_LABEL.get(value, value)
    if name == "platform":
        return PLATFORM_LABEL.get(value, value)
    if name == "query":
        return f"“{value}”"
    return value


def _int(v):
    try:
        return int(v)
    except (TypeError, ValueError):
        return None


def _match_time(ctx: Ctx, name, value, dt) -> bool:
    if name == "day":
        return ctx.day(dt) == value
    if name == "slot":
        loc = ctx.local(dt)
        return f"{loc.weekday()}-{loc.hour}" == value
    return True


# ---------- listening family ----------
def listen_rows(ctx: Ctx, fname="", fval=""):
    briefs = ctx.briefs()
    out = []
    for r in ctx.rows:
        if not ctx.in_period(r["started_at"]) or not _match_time(ctx, fname, fval, r["started_at"]):
            continue
        if fname == "mode" and (r["mode"] or "unknown") != fval:
            continue
        if fname == "platform" and (r["platform"] or "unknown") != fval:
            continue
        if fname == "artist" and (briefs.get(r["key"]) or {}).get("artist") != fval:
            continue
        if fname == "user" and r["user_id"] != _int(fval):
            continue
        out.append(r)
    return out


def listen_tables(ctx: Ctx, rows, log=True):
    """Listeners / songs / artists (/ log) of listening rows: the same numbers the overview shows."""
    briefs = ctx.briefs()
    sess = Counter(s["user_id"] for s in listening.sessions(rows))
    users = defaultdict(lambda: {"seconds": 0, "plays": 0, "events": 0, "songs": set(), "last": None})
    songs = defaultdict(lambda: {"seconds": 0, "plays": 0, "events": 0, "users": set(), "last": None})
    artists = defaultdict(lambda: {"seconds": 0, "plays": 0, "users": set(), "songs": set()})
    for r in rows:
        for a, key in ((users[r["user_id"]], None), (songs[r["key"]], None)):
            a["seconds"] += r["seconds"]
            a["plays"] += 1 if r["play"] else 0
            a["events"] += 1
            a["last"] = max(a["last"], r["started_at"]) if a["last"] else r["started_at"]
        if r["play"]:
            users[r["user_id"]]["songs"].add(r["key"])
            songs[r["key"]]["users"].add(r["user_id"])
        name = (briefs.get(r["key"]) or {}).get("artist")
        if name:
            a = artists[name]
            a["seconds"] += r["seconds"]
            a["plays"] += 1 if r["play"] else 0
            if r["play"]:
                a["users"].add(r["user_id"])
                a["songs"].add(r["key"])
    user_rows = [{"user": ctx.user(uid), "_name": ctx.users[uid].username, "minutes": a["seconds"] // 60,
                  "seconds": a["seconds"], "plays": a["plays"], "skips": a["events"] - a["plays"],
                  "songs": len(a["songs"]), "sessions": sess.get(uid, 0), "lastPlayed": a["last"]}
                 for uid, a in users.items()]
    song_rows = [{"song": briefs.get(k) or {"videoId": k, "key": k, "title": k, "artists": "", "ids": [k]},
                  "_name": k, "plays": a["plays"], "minutes": a["seconds"] // 60, "seconds": a["seconds"],
                  "listeners": len(a["users"]), "skips": a["events"] - a["plays"], "lastPlayed": a["last"]}
                 for k, a in songs.items()]
    artist_rows = [{"artist": {"name": "artist", "value": n, "label": n}, "_name": n, "plays": a["plays"],
                    "minutes": a["seconds"] // 60, "seconds": a["seconds"], "listeners": len(a["users"]),
                    "songs": len(a["songs"])} for n, a in artists.items()]
    out = {
        "users": _sorted(user_rows, "seconds", "plays"),
        "songs": _sorted(song_rows, "plays", "seconds"),
        "artists": _sorted(artist_rows, "plays", "seconds"),
    }
    if log:
        newest = sorted(rows, key=lambda r: (r["started_at"], r["id"]), reverse=True)[:LOG_ROWS]
        out["log"] = [{"at": r["started_at"], "user": ctx.user(r["user_id"]), "song": briefs.get(r["key"]),
                       "seconds": r["seconds"], "logged": r["listened_s"], "counted": r["why"],
                       "mode": r["mode"] or "", "platform": r["platform"] or ""} for r in newest]
    return out


USER_COLS = [col("user", "Listener", "user"), col("minutes", "Minutes", "min"), col("plays", "Plays"),
             col("songs", "Songs"), col("skips", "Skips"), col("sessions", "Sessions"), col("lastPlayed", "Last", "date")]
SONG_COLS = [col("song", "Song", "song"), col("plays", "Plays"), col("minutes", "Minutes", "min"),
             col("listeners", "Listeners"), col("skips", "Skips"), col("lastPlayed", "Last", "date")]
ARTIST_COLS = [col("artist", "Artist", "filter"), col("plays", "Plays"), col("minutes", "Minutes", "min"),
               col("listeners", "Listeners"), col("songs", "Songs")]
LOG_COLS = [col("at", "When", "date"), col("user", "Listener", "user"), col("song", "Song", "song"),
            col("seconds", "Heard", "sec"), col("logged", "Logged", "sec"), col("counted", "Counted", "text"),
            col("mode", "Mode", "text"), col("platform", "Platform", "text")]


def listening_totals(ctx: Ctx, rows) -> dict:
    secs = sum(r["seconds"] for r in rows)
    plays = sum(1 for r in rows if r["play"])
    sess = listening.sessions(rows)
    return {"minutes": secs // 60, "plays": plays, "listeners": len({r["user_id"] for r in rows if r["play"]}),
            "skips": len(rows) - plays, "events": len(rows), "loggedMinutes": sum(r["listened_s"] for r in rows) // 60,
            "sessions": len(sess), "avgSessionMin": round(sum(s["seconds"] for s in sess) / len(sess) / 60, 1) if sess else 0}


def _listening_metric(ctx: Ctx, key, fname, fval):
    rows = listen_rows(ctx, fname, fval)
    t = listening_totals(ctx, rows)
    tabs = listen_tables(ctx, rows)
    hourly = ctx.period == "today" or fname == "day"
    if key == "plays":
        items = [(r["started_at"], 1) for r in rows if r["play"]]
    elif key == "listeners":
        seen, items = set(), []
        for r in sorted(rows, key=lambda r: r["started_at"]):
            b = (ctx.local(r["started_at"]).hour if hourly else ctx.day(r["started_at"]), r["user_id"])
            if r["play"] and b not in seen:
                seen.add(b)
                items.append((r["started_at"], 1))
    elif key == "sessions":
        items = [(s["start"], 1) for s in listening.sessions(rows)]
    else:
        items = [(r["started_at"], r["seconds"]) for r in rows]
    series = day_series(ctx, items, hourly)
    if key == "minutes":
        series = [{**p, "count": p["count"] // 60} for p in series]
    users_sort = {"plays": "plays", "sessions": "sessions"}.get(key, "minutes")
    tables = [table("users", "Listeners", USER_COLS, tabs["users"], users_sort),
              table("songs", "Songs", SONG_COLS, tabs["songs"], "plays"),
              table("artists", "Artists", ARTIST_COLS, tabs["artists"], "plays"),
              table("log", "Play log", LOG_COLS, tabs["log"], "at")]
    if key == "sessions":
        tables[0]["rows"] = _sorted(tabs["users"], "sessions", "seconds")
    elif key == "plays":
        tables[0]["rows"] = _sorted(tabs["users"], "plays", "seconds")
    if key in ("plays",) and not fname:
        tables.insert(0, tables.pop(1))  # plays: songs first
    totals = [{"key": "minutes", "label": "minutes listened", "value": t["minutes"], "metric": "minutes"},
              {"key": "plays", "label": "plays", "value": t["plays"], "metric": "plays"},
              {"key": "listeners", "label": "listeners who played", "value": t["listeners"], "metric": "listeners"},
              {"key": "skips", "label": "skipped / not counted", "value": t["skips"], "metric": "plays"},
              {"key": "sessions", "label": "sessions", "value": t["sessions"], "metric": "sessions"},
              {"key": "avgSessionMin", "label": "min per session", "value": t["avgSessionMin"], "metric": "sessions"},
              {"key": "loggedMinutes", "label": "minutes logged by the apps", "value": t["loggedMinutes"], "metric": "minutes"}]
    note = {"minutes": HOW["minutes"], "plays": HOW["plays"], "listeners": HOW["listeners"] + " " + HOW["plays"],
            "sessions": HOW["sessions"]}[key]
    unit = {"minutes": "min", "plays": "plays", "listeners": "listeners", "sessions": "sessions"}[key]
    chart = {"title": TITLES[key] + (" per hour" if hourly else " per day"), "unit": unit, "hourly": hourly,
             "series": series}
    return {"sum": t[key], "unit": unit, "note": note, "totals": totals, "chart": chart, "tables": tables}


def _split_metric(ctx: Ctx, key, fname, fval):
    """modes / platforms: plays + minutes + listeners per website / app (per platform), and each listener's split."""
    field, labels = ("mode", MODE_LABEL) if key == "modes" else ("platform", PLATFORM_LABEL)
    rows = listen_rows(ctx, fname, fval)
    acc = defaultdict(lambda: {"plays": 0, "seconds": 0, "users": set()})
    per_user = defaultdict(lambda: defaultdict(int))
    for r in rows:
        k = r[field] or "unknown"
        acc[k]["seconds"] += r["seconds"]
        if r["play"]:
            acc[k]["plays"] += 1
            acc[k]["users"].add(r["user_id"])
            per_user[r["user_id"]][k] += 1
        per_user[r["user_id"]]["_s"] += r["seconds"]
    split = _sorted([{field: {"name": field, "value": k, "label": labels.get(k, k)}, "_name": k, "plays": a["plays"],
                      "minutes": a["seconds"] // 60, "seconds": a["seconds"], "listeners": len(a["users"])}
                     for k, a in acc.items()], "plays", "seconds")
    names = sorted(acc, key=lambda k: -acc[k]["plays"])
    urows = _sorted([{"user": ctx.user(uid), "_name": ctx.users[uid].username, "minutes": d["_s"] // 60,
                      "plays": sum(v for k, v in d.items() if k != "_s"), **{f"p_{k}": d.get(k, 0) for k in names}}
                     for uid, d in per_user.items()], "plays", "minutes")
    ucols = [col("user", "Listener", "user"), col("plays", "Plays"), col("minutes", "Minutes", "min")] + [
        col(f"p_{k}", f"{labels.get(k, k)} plays") for k in names]
    hourly = ctx.period == "today" or fname == "day"
    return {"sum": sum(a["plays"] for a in acc.values()), "unit": "plays", "note": HOW["mode"],
            "totals": [{"key": k, "label": f"{labels.get(k, k)} plays", "value": acc[k]["plays"],
                        "filter": {"name": field, "value": k}} for k in names],
            "chart": {"title": "Plays per " + ("hour" if hourly else "day"), "unit": "plays", "hourly": hourly,
                      "series": day_series(ctx, [(r["started_at"], 1) for r in rows if r["play"]], hourly)},
            "tables": [table("split", TITLES[key], [col(field, "Where", "filter"), col("plays", "Plays"),
                                                     col("minutes", "Minutes", "min"), col("listeners", "Listeners")],
                             split, "plays"),
                       table("users", "Listeners", ucols, urows, "plays")]}


# ---------- people ----------
def _user_stats(ctx: Ctx):
    """{uid: {"plays", "seconds"}} over the period (for people tables)."""
    acc = defaultdict(lambda: {"plays": 0, "seconds": 0})
    for r in ctx.rows:
        if ctx.in_period(r["started_at"]):
            acc[r["user_id"]]["plays"] += 1 if r["play"] else 0
            acc[r["user_id"]]["seconds"] += r["seconds"]
    return acc


def active_signals(ctx: Ctx, since, until=None):
    """[(user id, when, what)] of every activity signal (the ones admin_service._active_ids counts)."""
    from ytmusic.models import PlaybackEvent

    out = []

    def win(qs, field):
        qs = qs.filter(**{f"{field}__gte": since}) if since else qs.exclude(**{f"{field}__isnull": True})
        return qs.filter(**{f"{field}__lt": until}) if until else qs

    out += [(u, t, "played") for u, t in win(PlaybackEvent.objects, "started_at").values_list("user_id", "started_at")]
    out += [(u, t, "played") for u, t in win(PlaybackEvent.objects, "ended_at").values_list("user_id", "ended_at")]
    out += [(u, t, "used the app") for u, t in win(AuthToken.objects, "last_used_at").values_list("user_id", "last_used_at")]
    out += [(u, t, "logged in") for u, t in win(AuthToken.objects, "created_at").values_list("user_id", "created_at")]
    out += [(u, t, "logged in") for u, t in win(_real_users(), "last_login").values_list("id", "last_login")]
    out += [(u, t, "searched") for u, t in win(SearchHistory.objects, "searched_at").values_list("user_id", "searched_at")]
    return [s for s in out if s[0] in ctx.users]


def _active_metric(ctx: Ctx, key, fname, fval):
    now = ctx.now
    since = now - ACTIVE_NOW if key == "activeNow" else ctx.since
    signals = active_signals(ctx, since)
    if fname in ("day", "slot"):
        signals = [s for s in signals if _match_time(ctx, fname, fval, s[1])]
    ids = _active_ids(since) if since else set(ctx.users) & set(u for u, _, _ in active_signals(ctx, None))
    if fname in ("day", "slot"):
        ids = {u for u, _, _ in signals}
    ids &= set(ctx.users)
    last, what = {}, defaultdict(set)
    for uid, t, w in signals:
        if uid in ids:
            last[uid] = max(last[uid], t) if uid in last else t
            what[uid].add(w)
    stats = _user_stats(ctx)
    searches = Counter(u for u, _, w in signals if w == "searched")
    rows = _sorted([{"user": ctx.user(uid), "_name": ctx.users[uid].username, "lastActive": last.get(uid),
                     "_t": last[uid].timestamp() if uid in last else 0, "doing": " · ".join(sorted(what[uid])),
                     "plays": stats[uid]["plays"], "minutes": stats[uid]["seconds"] // 60, "searches": searches[uid]}
                    for uid in ids], "_t")
    for r in rows:
        r.pop("_t")
    hourly = ctx.period == "today" or fname == "day" or key == "activeNow"
    seen, items = set(), []
    for uid, t, _ in sorted(signals, key=lambda s: s[1]):
        b = (ctx.local(t).hour if hourly else ctx.day(t), uid)
        if b not in seen:
            seen.add(b)
            items.append((t, 1))
    day_start = period_since("today", ctx.tz, now)
    return {"sum": len(rows), "unit": "listeners",
            "note": HOW["activeNow"] if key == "activeNow" else HOW["active"] + " Past days in the chart can only show "
            "the last use of each login, so they may be a little low.",
            "totals": [{"key": "activeNow", "label": "active now", "value": len(_active_ids(now - ACTIVE_NOW) & set(ctx.users)), "metric": "activeNow"},
                       {"key": "dau", "label": "active today (DAU)", "value": len(_active_ids(day_start) & set(ctx.users)), "metric": "active", "period": "today"},
                       {"key": "wau", "label": "this week (WAU)", "value": len(_active_ids(now - timedelta(days=7)) & set(ctx.users)), "metric": "active", "period": "7d"},
                       {"key": "mau", "label": "in 30 days (MAU)", "value": len(_active_ids(now - timedelta(days=30)) & set(ctx.users)), "metric": "active", "period": "30d"}],
            "chart": None if key == "activeNow" else {"title": "Active listeners per " + ("hour" if hourly else "day"),
                                                      "unit": "listeners", "hourly": hourly, "series": day_series(ctx, items, hourly)},
            "tables": [table("users", "Who", [col("user", "Listener", "user"), col("lastActive", "Last active", "date"),
                                              col("doing", "Did", "text"), col("plays", "Plays"),
                                              col("minutes", "Minutes", "min"), col("searches", "Searches")], rows, "lastActive")]}


def _people_metric(ctx: Ctx, key, fname, fval):
    """signups (date_joined) / verified (email_verified_at)."""
    field = "date_joined" if key == "signups" else "email_verified_at"
    stats = _user_stats(ctx)
    seen = _last_seen_map()
    sel = [u for u in ctx.users.values() if getattr(u, field) and ctx.in_period(getattr(u, field))
           and _match_time(ctx, fname, fval, getattr(u, field))]
    sel.sort(key=lambda u: (getattr(u, field), u.id), reverse=True)
    rows = [{"user": ctx.user(u.id), "_name": u.username, "email": show_email(u.email) or "no email",
             "joined": u.date_joined, "verifiedAt": u.email_verified_at, "plays": stats[u.id]["plays"],
             "minutes": stats[u.id]["seconds"] // 60,
             "lastSeen": max([d for d in (seen.get(u.id), u.last_login) if d], default=None)} for u in sel]
    hourly = ctx.period == "today" or fname == "day"
    total = len(ctx.users)
    verified = sum(1 for u in ctx.users.values() if u.email_verified_at)
    in_period = [getattr(u, field) for u in ctx.users.values() if getattr(u, field) and ctx.in_period(getattr(u, field))]
    cols = [col("user", "Listener", "user"), col("email", "Email", "text"),
            col("joined" if key == "signups" else "verifiedAt", "Joined" if key == "signups" else "Verified", "date"),
            col("plays", "Plays"), col("minutes", "Minutes", "min"), col("lastSeen", "Last seen", "date")]
    return {"sum": len(rows), "unit": "listeners",
            "note": HOW["listeners"] if key == "signups" else "Listeners who typed the 6-digit code or opened the link of the verification email.",
            "totals": [{"key": "total", "label": "listeners in all", "value": total, "metric": "signups", "period": "all"},
                       {"key": "verified", "label": "verified emails", "value": verified, "metric": "verified", "period": "all"},
                       {"key": "unverified", "label": "not verified", "value": total - verified}],
            "chart": {"title": TITLES[key] + " per " + ("hour" if hourly else "day"), "unit": "", "hourly": hourly,
                      "series": day_series(ctx, [(d, 1) for d in in_period if _match_time(ctx, fname, fval, d)], hourly)},
            "tables": [table("users", TITLES[key], cols, rows, cols[2]["key"])]}


# ---------- things listeners made ----------
def _likes_metric(ctx: Ctx, key, fname, fval):
    qs = LikedSong.objects.filter(user_id__in=list(ctx.users)).order_by("-liked_at", "-id")
    if ctx.since:
        qs = qs.filter(liked_at__gte=ctx.since)
    if fname == "user":
        qs = qs.filter(user_id=_int(fval))
    likes = [x for x in qs.values("user_id", "song_id", "liked_at") if _match_time(ctx, fname, fval, x["liked_at"])]
    briefs = ctx.briefs(extra_ids={x["song_id"] for x in likes})
    songs = defaultdict(lambda: {"likes": 0, "last": None, "users": set()})
    users = defaultdict(lambda: {"likes": 0, "last": None})
    for x in likes:
        k = ctx.key_of(x["song_id"])
        for a in (songs[k], users[x["user_id"]]):
            a["likes"] += 1
            a["last"] = max(a["last"], x["liked_at"]) if a["last"] else x["liked_at"]
        songs[k]["users"].add(x["user_id"])
    hourly = ctx.period == "today" or fname == "day"
    return {"sum": len(likes), "unit": "likes", "note": "Hearts on songs, by listeners with an account.",
            "totals": [{"key": "likes", "label": "likes", "value": len(likes)},
                       {"key": "songs", "label": "songs liked", "value": len(songs)},
                       {"key": "users", "label": "listeners who liked", "value": len(users)}],
            "chart": {"title": "Likes per " + ("hour" if hourly else "day"), "unit": "", "hourly": hourly,
                      "series": day_series(ctx, [(x["liked_at"], 1) for x in likes], hourly)},
            "tables": [table("songs", "Songs", [col("song", "Song", "song"), col("likes", "Likes"),
                                                 col("listeners", "Listeners"), col("lastLiked", "Last", "date")],
                             _sorted([{"song": briefs.get(k), "_name": k, "likes": a["likes"], "listeners": len(a["users"]),
                                       "lastLiked": a["last"]} for k, a in songs.items() if briefs.get(k)], "likes"), "likes"),
                       table("users", "Listeners", [col("user", "Listener", "user"), col("likes", "Likes"),
                                                     col("lastLiked", "Last", "date")],
                             _sorted([{"user": ctx.user(u), "_name": ctx.users[u].username, "likes": a["likes"],
                                       "lastLiked": a["last"]} for u, a in users.items()], "likes"), "likes"),
                       table("log", "Every like", [col("at", "When", "date"), col("user", "Listener", "user"),
                                                   col("song", "Song", "song")],
                             [{"at": x["liked_at"], "user": ctx.user(x["user_id"]),
                               "song": briefs.get(ctx.key_of(x["song_id"]))} for x in likes[:LOG_ROWS]], "at")]}


def _playlists_metric(ctx: Ctx, key, fname, fval):
    qs = LocalPlaylist.objects.filter(user_id__in=list(ctx.users)).annotate(n=Count("items")).order_by("-created_at", "-id")
    if ctx.since:
        qs = qs.filter(created_at__gte=ctx.since)
    if fname == "user":
        qs = qs.filter(user_id=_int(fval))
    pls = [p for p in qs if _match_time(ctx, fname, fval, p.created_at)]
    made = [p for p in pls if not p.starter_key]
    per = defaultdict(lambda: {"made": 0, "starter": 0, "songs": 0})
    for p in pls:
        per[p.user_id]["starter" if p.starter_key else "made"] += 1
        per[p.user_id]["songs"] += p.n
    hourly = ctx.period == "today" or fname == "day"
    return {"sum": len(made), "unit": "playlists",
            "note": "Playlists listeners made themselves; starter playlists (given once after verifying the email) are counted apart.",
            "totals": [{"key": "made", "label": "playlists made", "value": len(made)},
                       {"key": "starter", "label": "starter playlists", "value": len(pls) - len(made)},
                       {"key": "songs", "label": "songs in them", "value": sum(p.n for p in pls)}],
            "chart": {"title": "Playlists made per " + ("hour" if hourly else "day"), "unit": "", "hourly": hourly,
                      "series": day_series(ctx, [(p.created_at, 1) for p in made], hourly)},
            "tables": [table("playlists", "Playlists", [col("title", "Playlist", "text"), col("user", "Listener", "user"),
                                                         col("songs", "Songs"), col("starter", "Starter", "text"),
                                                         col("createdAt", "Made", "date")],
                             [{"title": p.title, "user": ctx.user(p.user_id), "songs": p.n, "starter": "yes" if p.starter_key else "",
                               "createdAt": p.created_at} for p in pls], "createdAt"),
                       table("users", "Listeners", [col("user", "Listener", "user"), col("made", "Made"),
                                                     col("starter", "Starter"), col("songs", "Songs")],
                             _sorted([{"user": ctx.user(u), "_name": ctx.users[u].username, **a} for u, a in per.items()],
                                     "made", "songs"), "made")]}


def norm_query(q) -> str:
    return (q or "").strip().lower()


def _searches_metric(ctx: Ctx, key, fname, fval):
    qs = SearchHistory.objects.filter(user_id__in=list(ctx.users)).order_by("-searched_at", "-id")
    if ctx.since:
        qs = qs.filter(searched_at__gte=ctx.since)
    if fname == "user":
        qs = qs.filter(user_id=_int(fval))
    items = [s for s in qs.values("user_id", "query", "searched_at") if _match_time(ctx, fname, fval, s["searched_at"])
             and (fname != "query" or norm_query(s["query"]) == norm_query(fval))]
    queries = defaultdict(lambda: {"count": 0, "users": set(), "last": None})
    users = defaultdict(lambda: {"count": 0, "last": None})
    for s in items:
        q = norm_query(s["query"])
        if not q:
            continue
        for a in (queries[q], users[s["user_id"]]):
            a["count"] += 1
            a["last"] = max(a["last"], s["searched_at"]) if a["last"] else s["searched_at"]
        queries[q]["users"].add(s["user_id"])
    hourly = ctx.period == "today" or fname == "day"
    return {"sum": len(items), "unit": "searches", "note": "Searches typed and sent (Enter or a suggestion), as typed.",
            "totals": [{"key": "searches", "label": "searches", "value": len(items)},
                       {"key": "queries", "label": "different searches", "value": len(queries)},
                       {"key": "users", "label": "listeners who searched", "value": len(users)}],
            "chart": {"title": "Searches per " + ("hour" if hourly else "day"), "unit": "", "hourly": hourly,
                      "series": day_series(ctx, [(s["searched_at"], 1) for s in items], hourly)},
            "tables": [table("queries", "Searches", [col("query", "Search", "filter"), col("count", "Times"),
                                                      col("listeners", "Listeners"), col("last", "Last", "date")],
                             _sorted([{"query": {"name": "query", "value": q, "label": q}, "_name": q, "count": a["count"],
                                       "listeners": len(a["users"]), "last": a["last"]} for q, a in queries.items()], "count"),
                             "count"),
                       table("users", "Listeners", [col("user", "Listener", "user"), col("count", "Searches"),
                                                     col("last", "Last", "date")],
                             _sorted([{"user": ctx.user(u), "_name": ctx.users[u].username, "count": a["count"],
                                       "last": a["last"]} for u, a in users.items()], "count"), "count"),
                       table("log", "Every search", [col("at", "When", "date"), col("user", "Listener", "user"),
                                                     col("query", "Search", "text")],
                             [{"at": s["searched_at"], "user": ctx.user(s["user_id"]), "query": s["query"]}
                              for s in items[:LOG_ROWS]], "at")]}


def _reports_metric(ctx: Ctx, key, fname, fval):
    from . import report_service

    qs = Report.objects.all().order_by("-created_at", "-id")
    if ctx.since:
        qs = qs.filter(created_at__gte=ctx.since)
    if fname == "user":
        qs = qs.filter(user_id=_int(fval))
    reps = [r for r in qs if _match_time(ctx, fname, fval, r.created_at)]
    c = report_service.counts()
    per = Counter(r.user_id for r in reps)
    hourly = ctx.period == "today" or fname == "day"
    return {"sum": len(reps), "unit": "reports", "note": "Bug reports and suggestions sent from Profile → Report a bug.",
            "totals": [{"key": "open", "label": "open", "value": c.get("open", 0)},
                       {"key": "in_progress", "label": "in progress", "value": c.get("in_progress", 0)},
                       {"key": "new", "label": "not opened yet", "value": c.get("new", 0)},
                       {"key": "total", "label": "in all", "value": c.get("total", 0)}],
            "chart": {"title": "Reports per " + ("hour" if hourly else "day"), "unit": "", "hourly": hourly,
                      "series": day_series(ctx, [(r.created_at, 1) for r in reps], hourly)},
            "tables": [table("reports", "Reports", [col("report", "Report", "report"), col("kind", "Type", "text"),
                                                     col("status", "Status", "text"), col("user", "From", "user"),
                                                     col("createdAt", "Sent", "date")],
                             [{"report": {"id": r.id, "title": r.title}, "kind": r.kind,
                               "status": report_service.STATUS_LABEL.get(r.status, r.status),
                               "user": _user_brief(r.user), "createdAt": r.created_at} for r in reps], "createdAt"),
                       table("users", "Listeners", [col("user", "Listener", "user"), col("count", "Reports")],
                             _sorted([{"user": _user_brief(r.user), "_name": r.user.username, "count": per[r.user_id]}
                                      for r in {r.user_id: r for r in reps}.values()], "count"), "count")]}


def _devices_metric(ctx: Ctx, key, fname, fval):
    qs = AuthToken.objects.filter(user_id__in=list(ctx.users)).order_by("-last_used_at")
    if ctx.since:
        qs = qs.filter(last_used_at__gte=ctx.since)
    toks = [(t.user_id, device_label(t.user_agent), t.last_used_at, t.user_agent) for t in qs]
    devs = defaultdict(lambda: {"logins": 0, "users": set(), "last": None})
    for uid, label, at, _ in toks:
        d = devs[label]
        d["logins"] += 1
        d["users"].add(uid)
        d["last"] = max(d["last"], at) if (d["last"] and at) else (at or d["last"])
    if fname == "device":
        toks = [t for t in toks if t[1] == fval]
    return {"sum": len(toks), "unit": "logins", "note": HOW["devices"],
            "totals": [{"key": "logins", "label": "logins used", "value": len(toks)},
                       {"key": "devices", "label": "kinds of device", "value": len(devs)}],
            "chart": None,
            "tables": [table("devices", "Devices", [col("device", "Device", "filter"), col("logins", "Logins"),
                                                     col("listeners", "Listeners"), col("last", "Last used", "date")],
                             _sorted([{"device": {"name": "device", "value": n, "label": n}, "_name": n,
                                       "logins": d["logins"], "listeners": len(d["users"]), "last": d["last"]}
                                      for n, d in devs.items()], "logins"), "logins"),
                       table("users", "Logins", [col("user", "Listener", "user"), col("device", "Device", "text"),
                                                 col("lastUsed", "Last used", "date"), col("agent", "Browser / app", "text")],
                             [{"user": ctx.user(uid), "device": label, "lastUsed": at, "agent": ua}
                              for uid, label, at, ua in toks], "lastUsed")]}


def _genres_metric(ctx: Ctx, key, fname, fval):
    gen = defaultdict(lambda: {"score": 0.0, "users": {}})
    for uid, g in TasteProfile.objects.filter(user_id__in=list(ctx.users)).values_list("user_id", "genres"):
        for name, score in (g or {}).items():
            if isinstance(score, (int, float)) and score > 0:
                gen[name]["score"] += score
                gen[name]["users"][uid] = score
    users = []
    if fname == "genre" and fval in gen:
        users = _sorted([{"user": ctx.user(u), "_name": ctx.users[u].username, "score": round(s, 1)}
                         for u, s in gen[fval]["users"].items()], "score")
    tables = [table("genres", "Genres", [col("genre", "Genre", "filter"), col("score", "Score"), col("listeners", "Listeners")],
                    _sorted([{"genre": {"name": "genre", "value": n, "label": n}, "_name": n, "score": round(a["score"], 1),
                              "listeners": len(a["users"])} for n, a in gen.items()], "score"), "score")]
    if fname == "genre":
        tables.insert(0, table("users", "Listeners", [col("user", "Listener", "user"), col("score", "Score")], users, "score"))
    return {"sum": len(gen), "unit": "genres", "note": HOW["genres"] + " Taste is all time: the period does not apply.",
            "totals": [{"key": "genres", "label": "genres", "value": len(gen)}], "chart": None, "tables": tables}


HANDLERS = {**{k: _listening_metric for k in LISTENING}, "modes": _split_metric, "platforms": _split_metric,
            "active": _active_metric, "activeNow": _active_metric, "signups": _people_metric,
            "verified": _people_metric, "likes": _likes_metric, "playlists": _playlists_metric,
            "searches": _searches_metric, "reports": _reports_metric, "devices": _devices_metric,
            "genres": _genres_metric}
FILTERS = ("day", "slot", "mode", "platform", "artist", "user", "query", "device", "genre")


def metric(key: str, period: str = "7d", tz_offset_min: int = 0, filt: str = "", now=None) -> dict:
    from domain.interfaces import UpstreamError

    if key not in HANDLERS:
        raise UpstreamError("NOT_FOUND", "Unknown number", status=404, source="marrow")
    ctx = Ctx(tz_offset_min, period, now)
    fname, _, fval = (filt or "").partition(".")
    if fname not in FILTERS or not fval:
        fname = fval = ""
    out = HANDLERS[key](ctx, key, fname, fval)
    for t in out["tables"]:
        for r in t["rows"]:
            r.pop("_name", None)
    return {"key": key, "period": ctx.period, "title": TITLES[key],
            "filter": {"name": fname, "value": fval, "label": _filter_label(ctx, fname, fval)} if fname else None,
            "generatedAt": ctx.now, **out}
