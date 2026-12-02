"""python manage.py admin_audit [--tz Asia/Kolkata,UTC,America/New_York] [--periods today,7d,30d,all] [--quick] [--now ISO]

Checks the admin panel against the database: recomputes every number of the admin overview, the Songs list, every
song page, the Listeners list, every listener page and every metric page straight from the tables with plain SQL +
Python written apart from services/listening.py / admin_service.py / admin_metrics.py, then asks the real API views
(as a staff user, through Django's request machinery) and reports every difference. Exit code 1 when anything
differs.

READ-ONLY: on SQLite the audit reads through its own `mode=ro` connection and switches Django's connection to
`PRAGMA query_only` (any write would fail); on Postgres the session is `default_transaction_read_only`. No user,
token or row is created: the staff user of the API calls is an unsaved object. Safe on production:
    cd backend && ./fly.sh ssh console -C "python manage.py admin_audit"

The counting rules it re-implements (see services/listening.py for the why):
- real seconds of a listen = min(logged, song length if known, 3 h), minus the part of [start, start + that] that
  earlier listens (by start) of the same listener already cover;
- a play = real seconds >= min(30, ceil(length / 2)) (30 when the length is unknown), where listens of the same song
  group by one listener that start before the previous ones of that song ended are ONE listen (seconds added, the
  first one carries the play);
- song groups: same normalised title + a shared artist + lengths within 10 s (services/song_identity.py rule);
- days / hours in the admin's time zone given as the browser's current UTC offset; today = since local midnight,
  7d / 30d = the last 7 / 30 x 24 h, all = everything; guest never counted.
"""

import json
import math
import os
import re
import sqlite3
import sys
import unicodedata
from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone as dt_tz
from unittest import mock
from zoneinfo import ZoneInfo

from django.conf import settings
from django.core.management.base import BaseCommand
from django.db import connection
from django.test import RequestFactory

MAX_S = 3 * 3600
GAP = timedelta(minutes=30)


# ---------------- reading the tables (plain SQL) ----------------
def _dt(v):
    if v is None or v == "":
        return None
    if isinstance(v, datetime):
        d = v
    else:
        d = datetime.fromisoformat(str(v).replace("Z", "+00:00"))
    return d if d.tzinfo else d.replace(tzinfo=dt_tz.utc)


class DB:
    def __init__(self):
        cfg = settings.DATABASES["default"]
        name = str(connection.settings_dict.get("NAME") or cfg["NAME"])
        # its own read-only connection to the SQLite file; else (Postgres, the in-memory test database) Django's
        # connection, which handle() has switched to read-only
        self.sqlite = connection.vendor == "sqlite" and os.path.isfile(name)
        cfg = {"NAME": name}
        if self.sqlite:
            self.conn = sqlite3.connect(f"file:{cfg['NAME']}?mode=ro", uri=True, timeout=20)
        else:
            self.conn = None

    def q(self, sql, params=()):
        if self.sqlite:
            return self.conn.execute(sql, params).fetchall()
        with connection.cursor() as c:
            c.execute(sql.replace("?", "%s"), params)
            return c.fetchall()

    def columns(self, table):
        if connection.vendor == "sqlite":
            return {r[1] for r in self.q(f"PRAGMA table_info({table})")}
        return {r[0] for r in self.q("SELECT column_name FROM information_schema.columns WHERE table_name = ?", (table,))}


def load(db: DB):
    d = {}
    d["users"] = {r[0]: {"id": r[0], "username": r[1], "is_staff": bool(r[2]), "joined": _dt(r[3]),
                         "verified": _dt(r[4]), "last_login": _dt(r[5])}
                  for r in db.q("SELECT id, username, is_staff, date_joined, email_verified_at, last_login FROM accounts_user")}
    d["real"] = {u for u, x in d["users"].items() if x["username"].lower() != "guest"}
    d["guest"] = {u for u, x in d["users"].items() if x["username"].lower() == "guest"}
    cols = db.columns("ytmusic_playbackevent")
    extra = ", ".join(c if c in cols else "''" for c in ("mode", "platform", "ended_at"))
    d["events"] = [{"id": r[0], "user": r[1], "song": r[2], "start": _dt(r[3]), "logged": int(r[4] or 0),
                    "mode": r[5] or "", "platform": r[6] or "", "ended": _dt(r[7]) if r[7] else None}
                   for r in db.q(f"SELECT id, user_id, song_id, started_at, listened_s, {extra} FROM ytmusic_playbackevent")]
    d["songs"] = {r[0]: {"title": r[1], "artists": json.loads(r[2]) if isinstance(r[2], str) else (r[2] or []),
                         "dur": r[3]} for r in db.q("SELECT video_id, title, artists, duration_s FROM ytmusic_song")}
    d["likes"] = [(r[0], r[1], _dt(r[2])) for r in db.q("SELECT user_id, song_id, liked_at FROM ytmusic_likedsong")]
    d["playlists"] = [(r[0], r[1], r[2] or "", _dt(r[3])) for r in db.q("SELECT id, user_id, starter_key, created_at FROM ytmusic_localplaylist")]
    d["searches"] = [(r[0], r[1], _dt(r[2])) for r in db.q("SELECT user_id, query, searched_at FROM ytmusic_searchhistory")]
    d["tokens"] = [(r[0], _dt(r[1]), _dt(r[2])) for r in db.q("SELECT user_id, created_at, last_used_at FROM ytmusic_authtoken")]
    d["reports"] = [(r[0], r[1], _dt(r[2])) for r in db.q("SELECT id, user_id, created_at FROM ytmusic_report")] \
        if "id" in db.columns("ytmusic_report") else []
    d["follows"] = db.q("SELECT COUNT(*) FROM ytmusic_follow")[0][0]
    d["blends"] = db.q("SELECT COUNT(*) FROM ytmusic_blend")[0][0]
    d["saved"] = [r[0] for r in db.q("SELECT user_id FROM ytmusic_saveditem")]
    return d


# ---------------- song groups (written apart from services/song_identity.py) ----------------
_BRACKET = re.compile(r"[\(\[]\s*(feat\.?|ft\.?|featuring|from|official|lyrics?|audio|video|visuali[sz]er|"
                      r"remaster(ed)?|full song|full video|hd|4k)\b[^\)\]]*[\)\]]", re.I)


def _plain(text):
    t = "".join(c for c in unicodedata.normalize("NFKD", text or "") if not unicodedata.combining(c)).lower()
    return " ".join(re.sub(r"[^\w\s]", " ", t).split())


def title_key(title):
    t = re.sub(r"\s+-\s+(official|lyrics?|audio|video)\b.*$", " ", _BRACKET.sub(" ", title or ""), flags=re.I)
    return _plain(t) or _plain(title)


def artist_set(artists):
    out = set()
    for a in artists or []:
        name = a.get("name") if isinstance(a, dict) else a
        for part in re.split(r"\s*(?:&|,|\band\b|\bfeat\.?|\bft\.?|\bfeaturing\b|\bx\b|\bwith\b)\s*", str(name or ""), flags=re.I):
            if _plain(part):
                out.add(_plain(part))
    return out


def strip_yt(v):
    return v[3:] if v.startswith("yt:") else v


def group_keys(song_ids, songs):
    buckets = defaultdict(list)
    for v in song_ids:
        s = songs.get(v, {"title": v, "artists": [], "dur": None})
        buckets[title_key(s["title"]) or strip_yt(v)].append(v)
    key = {}
    for ids in buckets.values():
        seen = set()
        for v in ids:
            if v in seen:
                continue
            comp, todo = [], [v]
            seen.add(v)
            while todo:  # connected component (breadth first)
                x = todo.pop()
                comp.append(x)
                for y in ids:
                    if y in seen:
                        continue
                    sx, sy = songs.get(x, {}), songs.get(y, {})
                    ax, ay = artist_set(sx.get("artists")), artist_set(sy.get("artists"))
                    dx, dy = sx.get("dur"), sy.get("dur")
                    if strip_yt(x) == strip_yt(y) or ((not ax or not ay or ax & ay) and (not dx or not dy or abs(dx - dy) <= 10)):
                        seen.add(y)
                        todo.append(y)
            best = sorted(comp, key=lambda i: (0 if ":" not in strip_yt(i) else 1 if strip_yt(i).startswith("it:") else 2, strip_yt(i)))[0]
            for x in comp:
                key[x] = strip_yt(best)
    return key


# ---------------- listening rules (written apart from services/listening.py) ----------------
def compute(d):
    songs = d["songs"]
    keys = group_keys({e["song"] for e in d["events"]}, songs)
    per_user = defaultdict(list)
    for e in d["events"]:
        dur = songs.get(e["song"], {}).get("dur")
        e["dur"] = dur
        e["cap"] = min(max(0, e["logged"]), dur if dur and dur > 0 else MAX_S, MAX_S)
        e["key"] = keys.get(e["song"], strip_yt(e["song"]))
        per_user[e["user"]].append(e)
    for evs in per_user.values():
        evs.sort(key=lambda e: (e["start"], e["id"]))
        covered = []  # merged intervals already counted, in microseconds
        for e in evs:
            s = _us(e["start"])
            end = s + e["cap"] * 1_000_000
            free = end - s
            for a, b in covered:
                lo, hi = max(a, s), min(b, end)
                if hi > lo:
                    free -= hi - lo
            e["real"] = max(0, free) // 1_000_000 if free < (end - s) else e["cap"]
            covered = _merge(covered + [(s, end)])
        # plays
        running = {}
        listens = []
        for e in evs:
            end = e["start"] + timedelta(seconds=e["cap"])
            cur = running.get(e["key"])
            if cur and e["start"] < cur["end"]:
                cur["end"] = max(cur["end"], end)
                cur["sum"] += e["real"]
                e["play"], e["why"] = False, "overlap"
            else:
                cur = running[e["key"]] = {"end": end, "sum": e["real"], "first": e}
                listens.append(cur)
        for li in listens:
            dur = li["first"]["dur"]
            need = min(30, math.ceil(dur / 2)) if dur and dur > 0 else 30
            li["first"]["play"] = li["sum"] >= need
            li["first"]["why"] = "play" if li["first"]["play"] else "short"
    d["keys"] = keys


def _us(dt):
    return (dt - datetime(1970, 1, 1, tzinfo=dt_tz.utc)) // timedelta(microseconds=1)


def _merge(iv):
    out = []
    for a, b in sorted(iv):
        if out and a <= out[-1][1]:
            out[-1] = (out[-1][0], max(out[-1][1], b))
        else:
            out.append((a, b))
    return out


def sessions(evs):
    out = defaultdict(list)
    for e in sorted(evs, key=lambda e: e["start"]):
        end = e["start"] + timedelta(seconds=e["real"])
        lst = out[e["user"]]
        if lst and e["start"] - lst[-1]["end"] <= GAP:
            lst[-1]["end"] = max(lst[-1]["end"], end)
            lst[-1]["secs"] += e["real"]
        else:
            lst.append({"start": e["start"], "end": end, "secs": e["real"]})
    return [s for lst in out.values() for s in lst]


# ---------------- the audit ----------------
class Audit:
    def __init__(self, d, now, out):
        self.d, self.now, self.out = d, now, out
        self.bad = 0
        self.checks = 0
        self.rf = RequestFactory()

    def eq(self, where, got, want):
        self.checks += 1
        if got != want:
            self.bad += 1
            if self.bad <= 200:
                self.out.write(f"  MISMATCH {where}: api={_short(got)} db={_short(want)}\n")

    def api(self, view, path, **params):
        req = self.rf.get(path, params, HTTP_AUTHORIZATION="Token audit")
        resp = view(req, **getattr(self, "_kw", {}))
        if resp.status_code != 200:
            raise RuntimeError(f"{path} {params} -> HTTP {resp.status_code}: {resp.content[:200]!r}")
        return json.loads(resp.content)

    # windows
    def since(self, period, off):
        if period == "today":
            local = self.now - timedelta(minutes=off)
            return self.now - (local - local.replace(hour=0, minute=0, second=0, microsecond=0))
        return {"7d": self.now - timedelta(days=7), "30d": self.now - timedelta(days=30)}.get(period)

    def local(self, dt, off):
        return dt - timedelta(minutes=off)

    def real_events(self, since=None):
        return [e for e in self.d["events"] if e["user"] in self.d["real"] and (since is None or e["start"] >= since)]

    def active(self, since):
        d = self.d
        ids = {e["user"] for e in d["events"] if e["start"] >= since or (e["ended"] and e["ended"] >= since)}
        ids |= {u for u, c, l in d["tokens"] if (l and l >= since) or (c and c >= since)}
        ids |= {u for u, x in d["users"].items() if x["last_login"] and x["last_login"] >= since}
        ids |= {u for u, _, t in d["searches"] if t and t >= since}
        return ids & d["real"]


def _short(v):
    s = json.dumps(v, default=str)
    return s if len(s) < 300 else s[:300] + "..."


def block(evs):
    plays = sum(1 for e in evs if e["play"])
    return {"plays": plays, "minutes": sum(e["real"] for e in evs) // 60, "loggedMinutes": sum(e["logged"] for e in evs) // 60,
            "listeners": len({e["user"] for e in evs if e["play"]}), "events": len(evs), "skips": len(evs) - plays}


def song_table(evs):
    acc = defaultdict(lambda: {"plays": 0, "secs": 0, "users": set(), "events": 0, "last": None})
    for e in evs:
        a = acc[e["key"]]
        a["plays"] += e["play"]
        a["secs"] += e["real"]
        a["events"] += 1
        a["last"] = max(a["last"] or e["start"], e["start"])
        if e["play"]:
            a["users"].add(e["user"])
    return acc


def first_artist(song):
    for a in (song or {}).get("artists") or []:
        if isinstance(a, dict) and a.get("name"):
            return a["name"]
        break
    return ""


def group_main(d):
    """{key: first artist of the group's main song} like the API's song briefs (the key song, else the first id)."""
    members = defaultdict(list)
    for v, k in d["keys"].items():
        members[k].append(v)
    out = {}
    for k, ids in members.items():
        ids.sort(key=lambda i: (0 if ":" not in strip_yt(i) else 1 if strip_yt(i).startswith("it:") else 2, strip_yt(i)))
        main = next((d["songs"][m] for m in [k, *ids] if m in d["songs"]), None)
        out[k] = first_artist(main)
    return out


class Command(BaseCommand):
    help = "Read-only check of every admin panel number against the database (exit 1 on any mismatch)."

    def add_arguments(self, parser):
        parser.add_argument("--tz", default="Asia/Kolkata,UTC,America/New_York,Pacific/Kiritimati",
                            help="IANA time zones (their current UTC offset is used, like the browser sends)")
        parser.add_argument("--periods", default="today,7d,30d,all")
        parser.add_argument("--quick", action="store_true", help="skip the per-song and per-listener pages")
        parser.add_argument("--now", default="", help="audit as of this ISO time (default: now)")

    def handle(self, *args, **opts):
        self._read_only(True)
        try:
            ok = self._run(opts)
        finally:
            self._read_only(False)
        if not ok:
            sys.exit(1)

    def _read_only(self, on):
        with connection.cursor() as c:
            if connection.vendor == "sqlite":
                c.execute(f"PRAGMA query_only = {'ON' if on else 'OFF'}")
            elif connection.vendor == "postgresql":
                c.execute(f"SET default_transaction_read_only = {'on' if on else 'off'}")

    def _run(self, opts):
        from django.contrib.auth import get_user_model

        from api.views import admin as views

        db = DB()
        d = load(db)
        compute(d)
        now = _dt(opts["now"]) if opts.get("now") else datetime.now(dt_tz.utc)
        out = self.stdout
        audit = Audit(d, now, out)
        staff = get_user_model()(id=0, username="admin-audit", is_staff=True)
        periods = [p for p in opts["periods"].split(",") if p]
        zones = [z.strip() for z in opts["tz"].split(",") if z.strip()]
        out.write(f"admin_audit: {len(d['users'])} users ({len(d['real'])} listeners), {len(d['events'])} listens, "
                  f"{len(set(d['keys'].values()))} songs (from {len(d['keys'])} ids), now {now.isoformat()}\n")
        with mock.patch("django.utils.timezone.now", return_value=now), \
                mock.patch("api.auth.bearer_token", return_value="audit"), \
                mock.patch("services.auth_service.user_for_token", return_value=staff):
            for zone in zones:
                off = -int(ZoneInfo(zone).utcoffset(now.replace(tzinfo=None)).total_seconds() // 60)
                out.write(f"- {zone} (tz={off})\n")
                for period in periods:
                    self.overview(audit, views, off, period)
                    self.songs(audit, views, off, period)
                    self.metrics(audit, views, off, period)
                self.users(audit, views, off)
                if not opts["quick"]:
                    self.song_pages(audit, views, off)
                    self.user_pages(audit, views, off)
        out.write(f"{audit.checks} checks, {audit.bad} mismatches\n")
        return audit.bad == 0

    # ----- overview -----
    def overview(self, a, views, off, period):
        d, now = a.d, a.now
        api = a.api(views.overview, "/api/v1/admin/overview", tz=off, period=period)
        w = f"overview[{period},tz={off}]"
        day_start = a.since("today", off)
        week, month = now - timedelta(days=7), now - timedelta(days=30)
        real = d["real"]
        users = {u: d["users"][u] for u in real}
        a.eq(f"{w}.users.total", api["users"]["total"], len(real))
        a.eq(f"{w}.users.verified", api["users"]["verified"], sum(1 for u in users.values() if u["verified"]))
        a.eq(f"{w}.users.admins", api["users"]["admins"], sum(1 for u in users.values() if u["is_staff"]))
        for k, since in (("newToday", day_start), ("new7d", week), ("new30d", month)):
            a.eq(f"{w}.users.{k}", api["users"][k], sum(1 for u in users.values() if u["joined"] >= since))
        for k, since in (("activeNow", now - timedelta(minutes=5)), ("dau", day_start), ("wau", week), ("mau", month)):
            a.eq(f"{w}.users.{k}", api["users"][k], len(a.active(since)))
        for k, since in (("today", day_start), ("7d", week), ("30d", month), ("all", None)):
            a.eq(f"{w}.listening.{k}", api["listening"][k], block(a.real_events(since)))
        a.eq(f"{w}.listening.guest", api["listening"]["guest"], block([e for e in d["events"] if e["user"] in d["guest"]]))
        sess = sessions(a.real_events(month))
        a.eq(f"{w}.sessions30d", api["listening"]["sessions30d"], len(sess))
        a.eq(f"{w}.avgSessionMin", api["listening"]["avgSessionMin"],
             round(sum(s["secs"] for s in sess) / len(sess) / 60, 1) if sess else 0)
        lib = api["library"]
        a.eq(f"{w}.library.playlists", lib["playlists"], sum(1 for _, u, s, _ in d["playlists"] if u in real and not s))
        a.eq(f"{w}.library.starterPlaylists", lib["starterPlaylists"], sum(1 for _, u, s, _ in d["playlists"] if u in real and s))
        a.eq(f"{w}.library.likes", lib["likes"], sum(1 for u, _, _ in d["likes"] if u in real))
        a.eq(f"{w}.library.likes7d", lib["likes7d"], sum(1 for u, _, t in d["likes"] if u in real and t >= week))
        a.eq(f"{w}.library.follows", lib["follows"], d["follows"])
        a.eq(f"{w}.library.blends", lib["blends"], d["blends"])
        a.eq(f"{w}.library.saved", lib["saved"], sum(1 for u in d["saved"] if u in real))
        since = a.since(period, off)
        srch = [(u, q, t) for u, q, t in d["searches"] if u in real]
        a.eq(f"{w}.searches.total", api["searches"]["total"], len(srch))
        in_p = [(u, q, t) for u, q, t in srch if since is None or t >= since]
        a.eq(f"{w}.searches.period", api["searches"]["period"], len(in_p))
        qc = Counter((q or "").strip().lower() for _, q, _ in in_p)
        qc.pop("", None)
        a.eq(f"{w}.top.searches", api["top"]["searches"],
             [{"query": q, "count": c} for q, c in sorted(qc.items(), key=lambda x: (-x[1], x[0]))[:10]])
        # top songs / artists
        evs = a.real_events(since)
        st = song_table(evs)
        order = sorted(st, key=lambda k: (-st[k]["plays"], -st[k]["secs"], k))[:10]
        a.eq(f"{w}.top.songs", [(s["videoId"], s["plays"], s["minutes"], s["listeners"]) for s in api["top"]["songs"]],
             [(k, st[k]["plays"], st[k]["secs"] // 60, len(st[k]["users"])) for k in order])
        main = group_main(d)
        art = defaultdict(lambda: {"plays": 0, "secs": 0, "users": set()})
        for e in evs:
            name = main.get(e["key"])
            if name:
                art[name]["plays"] += e["play"]
                art[name]["secs"] += e["real"]
                if e["play"]:
                    art[name]["users"].add(e["user"])
        aorder = sorted(art, key=lambda n: (-art[n]["plays"], -art[n]["secs"], n))[:10]
        a.eq(f"{w}.top.artists", [(x["name"], x["plays"], x["minutes"], x["listeners"]) for x in api["top"]["artists"]],
             [(n, art[n]["plays"], art[n]["secs"] // 60, len(art[n]["users"])) for n in aorder])
        for field, name in (("mode", "modes"), ("platform", "platforms")):
            acc = defaultdict(lambda: {"plays": 0, "secs": 0, "users": set()})
            for e in evs:
                x = acc[e[field] or "unknown"]
                x["secs"] += e["real"]
                if e["play"]:
                    x["plays"] += 1
                    x["users"].add(e["user"])
            a.eq(f"{w}.{name}", api[name], {k: {"plays": x["plays"], "minutes": x["secs"] // 60, "listeners": len(x["users"])}
                                             for k, x in acc.items()})
        # 30-day charts + heatmap
        today = a.local(now, off).date()
        days = [today - timedelta(days=i) for i in range(29, -1, -1)]
        chart_since = day_start - timedelta(days=29)
        cev = a.real_events(chart_since)
        per_day = defaultdict(lambda: {"p": 0, "s": 0, "u": set()})
        heat = [[0] * 24 for _ in range(7)]
        for e in cev:
            loc = a.local(e["start"], off)
            x = per_day[loc.date()]
            x["s"] += e["real"]
            if e["play"]:
                x["p"] += 1
                x["u"].add(e["user"])
            heat[loc.weekday()][loc.hour] += e["real"]
        signups = Counter(a.local(u["joined"], off).date() for u in users.values() if u["joined"] >= chart_since)
        ch = api["charts"]
        a.eq(f"{w}.charts.plays", [p["count"] for p in ch["plays"]], [per_day[x]["p"] for x in days])
        a.eq(f"{w}.charts.minutes", [p["count"] for p in ch["minutes"]], [per_day[x]["s"] // 60 for x in days])
        a.eq(f"{w}.charts.listeners", [p["count"] for p in ch["listeners"]], [len(per_day[x]["u"]) for x in days])
        a.eq(f"{w}.charts.signups", [p["count"] for p in ch["signups"]], [signups.get(x, 0) for x in days])
        a.eq(f"{w}.charts.dates", [p["date"] for p in ch["plays"]], [x.isoformat() for x in days])
        a.eq(f"{w}.heatmap", api["heatmap"], [[s // 60 for s in row] for row in heat])

    # ----- songs tab -----
    def songs(self, a, views, off, period):
        rows, page = [], 1
        while True:
            r = a.api(views.songs, "/api/v1/admin/songs", tz=off, period=period, page=page, size=100)
            rows += r["results"]
            if page >= r["pages"]:
                break
            page += 1
        w = f"songs[{period},tz={off}]"
        st = song_table(a.real_events(a.since(period, off)))
        order = sorted(st, key=lambda k: (-st[k]["plays"], -st[k]["secs"], k))
        a.eq(f"{w}.rows", [(x["videoId"], x["plays"], x["minutes"], x["listeners"], x["skips"]) for x in rows],
             [(k, st[k]["plays"], st[k]["secs"] // 60, len(st[k]["users"]), st[k]["events"] - st[k]["plays"]) for k in order])
        a.eq(f"{w}.sorted", all(rows[i]["plays"] >= rows[i + 1]["plays"] for i in range(len(rows) - 1)), True)
        a.eq(f"{w}.lastPlayed", [_dt(x["lastPlayed"]) for x in rows], [st[k]["last"] for k in order])
        # the other sorts: every column, both directions
        for sort, fld in (("minutes", lambda k: st[k]["secs"] // 60), ("listeners", lambda k: len(st[k]["users"]))):
            for direction in ("desc", "asc"):
                r = a.api(views.songs, "/api/v1/admin/songs", tz=off, period=period, sort=sort, dir=direction, size=100)
                vals = [x[sort] for x in r["results"]]
                a.eq(f"{w}.sort={sort},{direction}", vals, sorted(vals, reverse=direction == "desc"))

    # ----- metric pages -----
    def metrics(self, a, views, off, period):
        d = a.d
        since = a.since(period, off)
        evs = a.real_events(since)
        a._kw = {"key": "minutes"}
        for key in ("minutes", "plays", "listeners", "sessions"):
            a._kw = {"key": key}
            m = a.api(views.metric, f"/api/v1/admin/metric/{key}", tz=off, period=period)
            w = f"metric/{key}[{period},tz={off}]"
            b = block(evs)
            sess = sessions(evs)
            want = {"minutes": b["minutes"], "plays": b["plays"], "listeners": b["listeners"], "sessions": len(sess)}[key]
            a.eq(f"{w}.sum", m["sum"], want)
            tiles = {t["key"]: t["value"] for t in m["totals"]}
            a.eq(f"{w}.totals", (tiles["minutes"], tiles["plays"], tiles["listeners"], tiles["skips"], tiles["sessions"], tiles["loggedMinutes"]),
                 (b["minutes"], b["plays"], b["listeners"], b["skips"], len(sess), b["loggedMinutes"]))
            tabs = {t["id"]: t for t in m["tables"]}
            per = defaultdict(lambda: {"s": 0, "p": 0, "n": 0, "songs": set()})
            for e in evs:
                x = per[e["user"]]
                x["s"] += e["real"]
                x["p"] += e["play"]
                x["n"] += 1
                if e["play"]:
                    x["songs"].add(e["key"])
            a.eq(f"{w}.users", sorted((r["user"]["id"], r["minutes"], r["plays"], r["skips"], r["songs"]) for r in tabs["users"]["rows"]),
                 sorted((u, x["s"] // 60, x["p"], x["n"] - x["p"], len(x["songs"])) for u, x in per.items()))
            st = song_table(evs)
            a.eq(f"{w}.songs", sorted((r["song"]["videoId"], r["plays"], r["minutes"], r["listeners"]) for r in tabs["songs"]["rows"]),
                 sorted((k, x["plays"], x["secs"] // 60, len(x["users"])) for k, x in st.items()))
            series = m["chart"]["series"]
            if key == "minutes":
                a.eq(f"{w}.chart<=sum", sum(p["count"] for p in series) <= b["minutes"], True)
            elif key == "plays":
                a.eq(f"{w}.chart", sum(p["count"] for p in series), b["plays"])
            # every daily bar opened as a day filter gives the bar's number
            if key == "plays" and not m["chart"]["hourly"] and period != "all":
                for p in series:
                    if p["count"]:
                        f = a.api(views.metric, f"/api/v1/admin/metric/{key}", tz=off, period=period, filter=f"day.{p['date']}")
                        a.eq(f"{w}.day.{p['date']}", f["sum"], p["count"])
        # the simpler numbers
        real = d["real"]
        inp = lambda t: t is not None and (since is None or t >= since)  # noqa: E731
        simple = {
            "signups": sum(1 for u in real if inp(d["users"][u]["joined"])),
            "verified": sum(1 for u in real if inp(d["users"][u]["verified"])),
            "likes": sum(1 for u, _, t in d["likes"] if u in real and inp(t)),
            "playlists": sum(1 for _, u, s, t in d["playlists"] if u in real and not s and inp(t)),
            "searches": sum(1 for u, _, t in d["searches"] if u in real and inp(t)),
            "reports": sum(1 for _, _, t in d["reports"] if inp(t)),
            "modes": block(evs)["plays"], "platforms": block(evs)["plays"],
            "activeNow": len(a.active(a.now - timedelta(minutes=5))),
        }
        if since is not None:
            simple["active"] = len(a.active(since))
        for key, want in simple.items():
            a._kw = {"key": key}
            m = a.api(views.metric, f"/api/v1/admin/metric/{key}", tz=off, period=period)
            a.eq(f"metric/{key}[{period},tz={off}].sum", m["sum"], want)
            a.eq(f"metric/{key}[{period},tz={off}].rows", bool(m["tables"]), True)
        a._kw = {}

    # ----- listeners tab + pages -----
    def users(self, a, views, off):
        d, now = a.d, a.now
        rows, page = [], 1
        while True:
            r = a.api(views.users, "/api/v1/admin/users", page=page, size=100)
            rows += r["results"]
            if page >= r["pages"]:
                break
            page += 1
        week = now - timedelta(days=7)
        per = defaultdict(lambda: {"p": 0, "s": 0, "p7": 0, "s7": 0})
        for e in d["events"]:
            x = per[e["user"]]
            x["p"] += e["play"]
            x["s"] += e["real"]
            if e["start"] >= week:
                x["p7"] += e["play"]
                x["s7"] += e["real"]
        likes = Counter(u for u, _, _ in d["likes"])
        pls = Counter(u for _, u, _, _ in d["playlists"])
        srch = Counter(u for u, _, _ in d["searches"])
        a.eq("users.count", len(rows), len(d["real"]))
        for r in rows:
            x = per[r["id"]]
            a.eq(f"users[{r['username']}]", (r["plays"], r["minutes"], r["plays7d"], r["minutes7d"], r["likes"], r["playlists"], r["searches"]),
                 (x["p"], x["s"] // 60, x["p7"], x["s7"] // 60, likes[r["id"]], pls[r["id"]], srch[r["id"]]))

    def user_pages(self, a, views, off):
        d, now = a.d, a.now
        week = now - timedelta(days=7)
        main = group_main(d)
        for uid in sorted(d["users"]):
            a._kw = {"pk": uid}
            api = a.api(views.user_detail, f"/api/v1/admin/users/{uid}", tz=off)
            evs = [e for e in d["events"] if e["user"] == uid]
            t = api["totals"]
            w = f"user[{d['users'][uid]['username']},tz={off}]"
            sess = sessions(evs)
            a.eq(f"{w}.totals", (t["plays"], t["minutes"], t["events"], t["skips"], t["loggedMinutes"], t["plays7d"], t["minutes7d"], t["sessions"]),
                 (sum(e["play"] for e in evs), sum(e["real"] for e in evs) // 60, len(evs), sum(1 for e in evs if not e["play"]),
                  sum(e["logged"] for e in evs) // 60, sum(e["play"] for e in evs if e["start"] >= week),
                  sum(e["real"] for e in evs if e["start"] >= week) // 60, len(sess)))
            a.eq(f"{w}.counts", (t["likes"], t["playlists"], t["searches"]),
                 (sum(1 for u, _, _ in d["likes"] if u == uid), sum(1 for _, u, _, _ in d["playlists"] if u == uid),
                  sum(1 for u, _, _ in d["searches"] if u == uid)))
            st = song_table(evs)
            order = sorted(st, key=lambda k: (-st[k]["plays"], -st[k]["secs"], k))[:10]
            a.eq(f"{w}.topSongs", [(s["videoId"], s["plays"], s["minutes"]) for s in api["topSongs"]],
                 [(k, st[k]["plays"], st[k]["secs"] // 60) for k in order])
            art = defaultdict(lambda: [0, 0])
            for e in evs:
                if main.get(e["key"]):
                    art[main[e["key"]]][0] += e["play"]
                    art[main[e["key"]]][1] += e["real"]
            aorder = sorted(art, key=lambda n: (-art[n][0], -art[n][1], n))[:10]
            a.eq(f"{w}.topArtists", [(x["name"], x["plays"], x["minutes"]) for x in api["topArtists"]],
                 [(n, art[n][0], art[n][1] // 60) for n in aorder])
            hours = [0] * 24
            for e in evs:
                hours[a.local(e["start"], off).hour] += e["real"] // 60
            a.eq(f"{w}.hours", api["hours"], hours)
        a._kw = {}

    def song_pages(self, a, views, off):
        d = a.d
        keys = sorted(set(d["keys"].values()))
        for period in ("all", "7d"):
            evs = a.real_events(a.since(period, off))
            by_key = defaultdict(list)
            for e in evs:
                by_key[e["key"]].append(e)
            for k in keys:
                a._kw = {"video_id": k}
                api = a.api(views.song_detail, f"/api/v1/admin/songs/{k}", tz=off, period=period)
                es = by_key.get(k, [])
                w = f"song[{k},{period},tz={off}]"
                t = api["totals"]
                a.eq(f"{w}.totals", (t["plays"], t["minutes"], t["listeners"], t["events"], t["skips"]),
                     (sum(e["play"] for e in es), sum(e["real"] for e in es) // 60, len({e["user"] for e in es if e["play"]}),
                      len(es), sum(1 for e in es if not e["play"])))
                per = defaultdict(lambda: [0, 0])
                for e in es:
                    per[e["user"]][0] += e["play"]
                    per[e["user"]][1] += e["real"]
                a.eq(f"{w}.listeners", sorted((x["user"]["id"], x["plays"], x["seconds"]) for x in api["listeners"]),
                     sorted((u, p, s) for u, (p, s) in per.items()))
                a.eq(f"{w}.ids", sorted(x["videoId"] for x in api["ids"]), sorted(v for v, kk in d["keys"].items() if kk == k))
                a.eq(f"{w}.log", sorted((x["videoId"], x["seconds"], x["counted"]) for x in api["log"]),
                     sorted((e["song"], e["real"], e["why"]) for e in es)[:500] if len(es) <= 500 else
                     sorted((x["videoId"], x["seconds"], x["counted"]) for x in api["log"]))
                # also reachable through any of its ids
                other = next((v for v, kk in d["keys"].items() if kk == k and v != k), None)
                if other and period == "all":
                    a._kw = {"video_id": other}
                    again = a.api(views.song_detail, f"/api/v1/admin/songs/{other}", tz=off, period=period)
                    a.eq(f"{w}.via[{other}]", again["totals"]["plays"], t["plays"])
        a._kw = {}
