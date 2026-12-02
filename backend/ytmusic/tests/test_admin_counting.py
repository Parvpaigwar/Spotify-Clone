"""The admin panel's counting rules (2026-12-02): what is a play, duplicates / overlaps, short listens, one song under
several ids, time zone day boundaries, and the read-only `manage.py admin_audit` that re-checks every number."""

from datetime import datetime, timedelta, timezone as dt_tz
from io import StringIO
from unittest import mock

from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.test import TestCase

from services import admin_metrics, admin_service, listening, song_identity
from ytmusic.models import PlaybackEvent, Song

T0 = datetime(2026, 11, 20, 10, 0, tzinfo=dt_tz.utc)


def rows(*events):
    """events: (user, start offset s, logged s, song, duration) -> rows with seconds / play / why."""
    data = [{"id": i + 1, "user_id": u, "song_id": s, "started_at": T0 + timedelta(seconds=t), "listened_s": secs,
             "song__duration_s": dur, "mode": "", "platform": ""} for i, (u, t, secs, s, dur) in enumerate(events)]
    eff = listening.effective(data)
    for r in data:
        r["seconds"] = eff[r["id"]]
    listening.qualify(data, {r["song_id"]: r["song_id"].replace("it:", "") for r in data})
    return data


class PlayRuleTests(TestCase):
    def test_short_listens_are_skips(self):
        r = rows((1, 0, 2, "a", 200), (1, 10, 29, "b", 200), (1, 100, 30, "c", 200), (1, 200, 18, "d", 35),
                 (1, 300, 29, "local:1", None))
        self.assertEqual([x["why"] for x in r], ["short", "short", "play", "play", "short"])  # 18 s of a 35 s song = half

    def test_same_song_in_two_tabs_is_one_play(self):
        r = rows((1, 0, 200, "a", 200), (1, 60, 200, "a", 200))  # the 2nd tab starts while the 1st still plays
        self.assertEqual([x["why"] for x in r], ["play", "overlap"])
        self.assertEqual([x["seconds"] for x in r], [200, 60])  # the overlap counts once: 260 s of real time

    def test_short_first_tab_then_long_second_is_one_play(self):
        r = rows((1, 0, 10, "a", 200), (1, 5, 200, "a", 200))
        self.assertEqual(sum(x["play"] for x in r), 1)

    def test_replays_and_repeat_one_are_new_plays(self):
        r = rows((1, 0, 100, "a", 100), (1, 100, 100, "a", 100), (1, 500, 100, "a", 100))
        self.assertEqual([x["why"] for x in r], ["play", "play", "play"])

    def test_parallel_chain_of_other_songs_gets_only_what_sticks_out(self):
        # tab A plays a 300 s song, tab B starts another song 20 s later (production: 2-3 autoplay chains at once)
        r = rows((1, 0, 300, "a", 300), (1, 20, 300, "b", 300))
        self.assertEqual([x["seconds"] for x in r], [300, 20])
        self.assertEqual([x["why"] for x in r], ["play", "short"])

    def test_other_listeners_never_merge(self):
        r = rows((1, 0, 200, "a", 200), (2, 10, 200, "a", 200))
        self.assertEqual([x["why"] for x in r], ["play", "play"])

    def test_same_song_under_two_ids_merges(self):
        r = rows((1, 0, 200, "x1", 200), (1, 30, 200, "it:x1", 200))  # key map turns it:x1 into x1
        self.assertEqual([x["why"] for x in r], ["play", "overlap"])

    def test_cap_at_song_length(self):
        r = rows((1, 0, 999, "a", 100))
        self.assertEqual(r[0]["seconds"], 100)


class SongIdentityTests(TestCase):
    def test_grouping(self):
        g = song_identity.group([
            ("FOA9iyxsW_A", "AGAR TUM SAATH HO", [{"name": "Arijit Singh"}, {"name": "Alka Yagnik"}], 342),
            ("it:1071074558", "Agar Tum Saath Ho", [{"name": "Alka Yagnik & Arijit Singh"}], 341),
            ("yt:FOA9iyxsW_A", "Agar Tum Saath Ho", [], None),
            ("i1o1p_DD6TU", 'Gehra Hua (From "Dhurandhar")', [{"name": "Arijit Singh"}], 363),
            ("it:1856547753", "Gehra Hua (feat. Someone)", [{"name": "Irshad Kamil & Arijit Singh"}], 362),
            ("-K9VwBEOI-Q", "I Ain't Worried", [{"name": "OneRepublic"}], 149),
            ("OT-Cgj6zxo8", "I Ain't Worried", [{"name": "James Major"}], 150),  # another artist: separate
            ("live1", "Tum Hi Ho", [{"name": "Arijit Singh"}], 400),
            ("studio", "Tum Hi Ho", [{"name": "Arijit Singh"}], 262),  # 138 s longer: another version
            ("local:2", "Dekha Hazaro Dafaa", [{"name": "Arijit Singh "}], None),
        ])
        self.assertEqual({g["FOA9iyxsW_A"], g["it:1071074558"], g["yt:FOA9iyxsW_A"]}, {"FOA9iyxsW_A"})
        self.assertEqual(g["it:1856547753"], "i1o1p_DD6TU")
        self.assertNotEqual(g["-K9VwBEOI-Q"], g["OT-Cgj6zxo8"])
        self.assertNotEqual(g["live1"], g["studio"])
        self.assertEqual(g["local:2"], "local:2")


def make_user(name, **kw):
    return get_user_model().objects.create_user(username=name, email=f"{name}@example.com", password="x-12345678", **kw)


def song(vid, title, artist, dur):
    return Song.objects.create(video_id=vid, title=title, artists=[{"name": artist}], duration_s=dur)


class AdminCountingApiTests(TestCase):
    def setUp(self):
        self.now = datetime(2026, 12, 2, 20, 0, tzinfo=dt_tz.utc)  # = 3 Dec 01:30 in India (UTC+5:30)
        self.a, self.b = make_user("ana"), make_user("ben")
        make_user("guest")  # local development's shared user: never counted
        song("vidA", "Kala Chashma", "Badshah", 187)
        song("it:555", "Kala Chashma", "Badshah & Neha Kakkar", 188)  # the website's copy of the same song
        song("vidB", "Sahiba", "Aditya Rikhari", 150)

        def ev(user, sid, at, secs):
            PlaybackEvent.objects.create(user=user, song_id=sid, started_at=at, listened_s=secs, mode="web", platform="web")

        n = self.now
        ev(self.a, "vidA", n - timedelta(hours=3), 187)  # 17:00 UTC = 22:30 IST on 2 Dec
        ev(self.a, "it:555", n - timedelta(hours=3) + timedelta(seconds=40), 188)  # same song, 2nd tab: no new play
        ev(self.a, "vidB", n - timedelta(minutes=100), 3)  # 18:20 UTC = 23:50 IST 2 Dec: a 3 s skip
        ev(self.b, "it:555", n - timedelta(minutes=80), 120)  # 18:40 UTC = 00:10 IST 3 Dec: a play
        ev(self.b, "vidB", n - timedelta(minutes=60), 150)  # 19:00 UTC = 00:30 IST 3 Dec
        ev(get_user_model().objects.get(username="guest"), "vidA", n - timedelta(minutes=30), 187)

    def test_overview_counts(self):
        d = admin_service.overview(0, "all", now=self.now)
        self.assertEqual(d["listening"]["all"]["plays"], 3)
        self.assertEqual(d["listening"]["all"]["events"], 5)
        self.assertEqual(d["listening"]["guest"]["plays"], 1)
        self.assertEqual([(s["videoId"], s["plays"], s["listeners"]) for s in d["top"]["songs"]], [("vidA", 2, 2), ("vidB", 1, 1)])

    def test_timezone_day_boundary(self):
        utc = admin_service.overview(0, "today", now=self.now)
        india = admin_service.overview(-330, "today", now=self.now)
        self.assertEqual(utc["listening"]["today"]["plays"], 3)  # all on 2 Dec UTC
        self.assertEqual(india["listening"]["today"]["plays"], 2)  # only ben's two after IST midnight
        self.assertEqual(india["charts"]["plays"][-1]["count"], 2)
        self.assertEqual(india["charts"]["plays"][-2]["count"], 1)
        m = admin_metrics.metric("plays", "7d", -330, "day.2026-12-03", now=self.now)
        self.assertEqual(m["sum"], 2)
        self.assertEqual(admin_metrics.metric("plays", "7d", -330, "day.2026-12-02", now=self.now)["sum"], 1)

    def test_songs_list_groups_ids_and_sorts(self):
        d = admin_service.songs_list("all", 0, now=self.now)
        self.assertEqual([(r["videoId"], r["plays"], sorted(r["ids"])) for r in d["results"]],
                         [("vidA", 2, ["it:555", "vidA"]), ("vidB", 1, ["vidB"])])
        d = admin_service.songs_list("all", 0, sort="plays", direction="asc", now=self.now)
        self.assertEqual([r["videoId"] for r in d["results"]], ["vidB", "vidA"])
        one = admin_service.song_detail("it:555", "all", 0, now=self.now)  # either id opens the group
        self.assertEqual(one["song"]["videoId"], "vidA")
        self.assertEqual((one["totals"]["plays"], one["totals"]["events"], one["totals"]["listeners"]), (2, 3, 2))
        self.assertEqual(sorted(x["counted"] for x in one["log"]), ["overlap", "play", "play"])

    def test_every_metric_and_filter_answers(self):
        for key in admin_metrics.METRICS:
            for period in admin_service.PERIODS:
                d = admin_metrics.metric(key, period, -330, now=self.now)
                self.assertTrue(d["tables"], key)
        m = admin_metrics.metric("minutes", "all", 0, f"user.{self.b.id}", now=self.now)
        self.assertEqual(m["sum"], (120 + 150) // 60)
        m = admin_metrics.metric("plays", "all", 0, "artist.Badshah", now=self.now)
        self.assertEqual(m["sum"], 2)
        m = admin_metrics.metric("modes", "all", 0, now=self.now)
        self.assertEqual(m["sum"], 3)

    def test_audit_command_finds_nothing_and_writes_nothing(self):
        before = PlaybackEvent.objects.count(), get_user_model().objects.count()
        out = StringIO()
        call_command("admin_audit", "--tz", "Asia/Kolkata,UTC", "--now", self.now.isoformat(), stdout=out)
        self.assertIn(" 0 mismatches", out.getvalue())
        self.assertEqual((PlaybackEvent.objects.count(), get_user_model().objects.count()), before)

    def test_audit_command_reports_a_mismatch(self):
        out = StringIO()
        with mock.patch("services.listening.MIN_PLAY_S", 2), self.assertRaises(SystemExit):
            call_command("admin_audit", "--quick", "--tz", "UTC", "--now", self.now.isoformat(), stdout=out)
        self.assertIn("MISMATCH", out.getvalue())
