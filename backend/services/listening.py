"""Real listening time from PlaybackEvent rows ("minutes listened" on the admin page and the Stats page).

Why not just SUM(listened_s) (what the admin page did until 2026-12-02): on the local database that sum said
2,001 minutes, but a lot of it was never heard:
- the same account playing in several tabs / devices at once (every e2e test tab is the shared "guest"; a real
  listener with the website and the phone open) logged overlapping listens: e.g. "Pakki Kanak" 311 s at 16:56:37
  AND 311 s at 16:57:06, three listens of one song inside 31 s, each claiming ~3 minutes;
- the app counted media seconds, not real seconds: with a faster playbackRate (tests) or a stalled clock jumping
  less than 2 s at a time, a 311 s song "was heard" in 29 s;
- a song on repeat-one kept adding up past its length in one event;
- songs without a known length (Marrow's own files, website songs) were never capped.

The rule now, per listener (one account = one person, who can only hear one thing at a time):
1. each event's seconds are capped at the song's length (when known) and at MAX_EVENT_S;
2. the event covers [started_at, started_at + seconds] (a lower bound of when it was really heard: pauses only
   push the end later, so back-to-back songs never overlap);
3. overlapping parts of one listener's events count once (union of the intervals).
The app (playback/playback-extras.service.ts) also sends better rows since 2026-12-02: real (wall-clock) seconds
while playing, one `clientId` per listen (re-sends update the same row), the played file's length, mode + platform.
"""

from collections import defaultdict
from datetime import timedelta

from ytmusic.models import PlaybackEvent

MAX_EVENT_S = 3 * 3600  # one listen never counts for more than 3 hours (live streams, mixes)
LOOKBACK = timedelta(seconds=MAX_EVENT_S)  # earlier events that may overlap the first ones of a period
SESSION_GAP = timedelta(minutes=30)  # a listening session ends after 30 minutes without music

FIELDS = ("id", "user_id", "song_id", "started_at", "listened_s", "song__duration_s")


def capped(listened_s: int, duration_s: int | None) -> int:
    s = max(0, int(listened_s or 0))
    if duration_s and duration_s > 0:
        s = min(s, int(duration_s))
    return min(s, MAX_EVENT_S)


def effective(rows) -> dict:
    """{event id: real seconds} for rows (dicts with FIELDS) of any users, any order."""
    by_user = defaultdict(list)
    for r in rows:
        by_user[r["user_id"]].append(r)
    out = {}
    for events in by_user.values():
        events.sort(key=lambda r: (r["started_at"], r["id"]))
        cursor = None  # end of what this listener has already been counted for
        for r in events:
            secs = capped(r["listened_s"], r.get("song__duration_s"))
            start = r["started_at"]
            end = start + timedelta(seconds=secs)
            if cursor is not None and start < cursor:
                secs = max(0, int((end - cursor).total_seconds())) if end > cursor else 0
            out[r["id"]] = secs
            cursor = end if cursor is None else max(cursor, end)
    return out


def rows(qs=None, since=None, until=None):
    """Events (as dicts with an added "seconds" = real seconds) started in [since, until), overlap handled with the
    events just before `since` too."""
    qs = PlaybackEvent.objects.all() if qs is None else qs
    scan = qs
    if since is not None:
        scan = scan.filter(started_at__gte=since - LOOKBACK)
    if until is not None:
        scan = scan.filter(started_at__lt=until)
    data = list(scan.values(*FIELDS))
    eff = effective(data)
    out = []
    for r in data:
        if since is not None and r["started_at"] < since:
            continue
        r["seconds"] = eff[r["id"]]
        out.append(r)
    return out


def total_seconds(qs=None, since=None, until=None) -> int:
    return sum(r["seconds"] for r in rows(qs, since, until))


def per_user(qs=None, since=None, until=None) -> dict:
    """{user id: {"seconds", "plays"}}."""
    acc = defaultdict(lambda: {"seconds": 0, "plays": 0})
    for r in rows(qs, since, until):
        acc[r["user_id"]]["seconds"] += r["seconds"]
        acc[r["user_id"]]["plays"] += 1
    return dict(acc)


def sessions(event_rows) -> list[dict]:
    """Listening sessions: a listener's events with less than SESSION_GAP of silence between them.
    [{user_id, start, end, seconds, plays}]"""
    by_user = defaultdict(list)
    for r in event_rows:
        by_user[r["user_id"]].append(r)
    out = []
    for uid, events in by_user.items():
        events.sort(key=lambda r: r["started_at"])
        cur = None
        for r in events:
            end = r["started_at"] + timedelta(seconds=r["seconds"])
            if cur and r["started_at"] - cur["end"] <= SESSION_GAP:
                cur["end"] = max(cur["end"], end)
                cur["seconds"] += r["seconds"]
                cur["plays"] += 1
            else:
                cur = {"user_id": uid, "start": r["started_at"], "end": end, "seconds": r["seconds"], "plays": 1}
                out.append(cur)
    return out
