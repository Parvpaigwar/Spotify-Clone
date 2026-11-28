"""Offline tests for the research pipeline (§21.1). No network: parsers run on captured fixtures,
providers and googlevideo are faked."""

import json
from pathlib import Path
from unittest import mock

from django.core.cache import cache
from django.test import SimpleTestCase, TestCase, override_settings

from common.redact import redact
from domain.interfaces import ProviderBlocked
from domain.lrc import parse_lrc
from domain.models import ArtistRef, LyricLine, Lyrics, StreamFormat, SyncType, Track
from domain.track_match import match_score
from providers.lyrics.betterlyrics import parse_ttml
from providers.lyrics.lyricsfile import parse_lyricsfile
from providers.lyrics.simpmusic import map_simpmusic_response
from providers.youtube import parsers, streams
from providers.youtube.innertube import find_visitor_data, sapisid_hash
from services import lyrics_service
from ytmusic.models import DeletedLyrics, LikedSong, LyricsCache, PlaybackEvent, Song

FIX = Path(__file__).parent / "fixtures"


def fixture(name):
    return json.loads((FIX / f"{name}.json").read_text())


class LrcTests(SimpleTestCase):
    def test_line_sync(self):
        lyr = parse_lrc("[00:16.80] One teardrop\n[00:12.34] Just one more tear", "LRCLIB")
        self.assertEqual(lyr.sync_type, SyncType.LINE)
        self.assertEqual([l.start_ms for l in lyr.lines], [12340, 16800])  # unsorted input gets sorted
        self.assertEqual(lyr.lines[0].end_ms, 16800)

    def test_enhanced_lrc_words(self):
        lyr = parse_lrc("[00:12.34] <00:12.34>Just <00:12.80>one <00:13.10>more", "X")
        self.assertEqual(lyr.sync_type, SyncType.RICH)
        self.assertEqual(lyr.lines[0].text, "Just one more")
        self.assertEqual([w.start_ms for w in lyr.lines[0].words], [12340, 12800, 13100])

    def test_variants(self):
        lyr = parse_lrc("[01:02] no fraction\n[01:03:50] colon fraction\n[01:04.5]\n[00:01.00][00:30.00] twice", "X")
        self.assertEqual([l.start_ms for l in lyr.lines], [1000, 30000, 62000, 63500, 64500])
        self.assertEqual(lyr.lines[-1].text, "♫")  # empty line -> note
        self.assertIsNone(parse_lrc("no stamps here", "X"))


class TrackMatchTests(SimpleTestCase):
    def test_same_song(self):
        self.assertGreater(match_score("End of Beginning", ["Djo"], 160, "End of Beginning (Official Video)", ["Djo"], 159), 0)

    def test_remix_is_not_original(self):
        self.assertEqual(match_score("Tum Hi Ho", ["Arijit Singh"], 262, "Tum Hi Ho (Remix)", ["Arijit Singh"], 262), 0)

    def test_duration_boundary(self):
        self.assertGreater(match_score("Song", [], 200, "Song", [], 203), 0)
        self.assertEqual(match_score("Song", [], 200, "Song", [], 204), 0)

    def test_feat_and_artist(self):
        self.assertGreater(match_score("Kesariya", ["Arijit Singh"], None, "Kesariya feat. Someone", ["Pritam", "Arijit Singh"], None), 0)
        self.assertEqual(match_score("Kesariya", ["Arijit Singh"], None, "Kesariya", ["Totally Else"], None), 0)


class LyricFormatTests(SimpleTestCase):
    def test_ttml_words(self):
        ttml = ('<tt xmlns="http://www.w3.org/ns/ttml" xmlns:itunes="x"><body><div>'
                '<p begin="4.068" end="6.712"><span begin="4.068" end="4.6">Just</span> <span begin="4.7" end="5">one</span></p>'
                '<p begin="1:02.5" end="1:04"><span begin="1:02.5" end="1:03">Later</span></p></div></body></tt>')
        lyr = parse_ttml(ttml)
        self.assertEqual(lyr.sync_type, SyncType.RICH)
        self.assertEqual(lyr.lines[0].text, "Just one")
        self.assertEqual([w.start_ms for w in lyr.lines[0].words], [4068, 4700])
        self.assertEqual(lyr.lines[1].start_ms, 62500)

    def test_lyricsfile(self):
        text = "version: '1.0'\nlines:\n- text: Hello world\n  start_ms: 4030\n  end_ms: 5000\n  words:\n  - {text: 'Hello ', start_ms: 4030}\n  - {text: world, start_ms: 4500}\n"
        lyr = parse_lyricsfile(text)
        self.assertEqual(lyr.sync_type, SyncType.RICH)
        self.assertEqual(lyr.lines[0].words[1].start_ms, 4500)

    def test_lyricsfile_rejects_aliases(self):
        self.assertIsNone(parse_lyricsfile("a: &x [1]\nb: *x\nlines: []"))

    def test_simpmusic_mapping(self):
        lyr = map_simpmusic_response({"success": True, "data": [
            {"id": "a", "vote": 1, "plainLyric": "plain", "syncedLyrics": "[00:01.00] synced"},
            {"id": "b", "vote": 5, "plainLyric": "best voted", "syncedLyrics": None},
        ]})
        self.assertEqual((lyr.provider_id, lyr.sync_type), ("b", SyncType.UNSYNCED))


class ParserTests(SimpleTestCase):
    def test_search_new_layout(self):
        res = parsers.parse_search(fixture("search"))
        self.assertGreaterEqual(len(res["tracks"]), 10)
        t = res["tracks"][0]
        self.assertEqual(len(t.video_id), 11)
        self.assertTrue(t.title and t.artists and t.duration_s and t.thumbnails)
        self.assertIn("artist", {c.kind for c in res["collections"]})

    def test_song_filter_with_album_and_continuation(self):
        res = parsers.parse_search(fixture("songs"))
        self.assertEqual(len(res["tracks"]), 20)
        self.assertTrue(res["tracks"][0].album.browse_id.startswith("MPRE"))
        self.assertTrue(res["continuation"])

    def test_home_charts_next(self):
        self.assertTrue(parsers.parse_browse_sections(fixture("home"))["shelves"])
        self.assertTrue(parsers.parse_browse_sections(fixture("charts"))["shelves"])
        nxt = parsers.parse_next(fixture("next"))
        self.assertEqual(len(nxt["tracks"]), 50)
        self.assertTrue(nxt["continuation"] and nxt["lyricsBrowseId"].startswith("MPLY"))

    def test_wrapped_panel_rows_are_kept(self):
        row = fixture("next")
        panel = parsers.find_all(row, "playlistPanelRenderer")[0]
        panel["contents"] = [{"playlistPanelVideoWrapperRenderer": {"primaryRenderer": c}} for c in panel["contents"]]
        self.assertEqual(len(parsers.parse_next(row)["tracks"]), 50)

    def test_album_playlist_artist(self):
        album = parsers.parse_collection_page(fixture("album"))
        self.assertEqual(len(album["tracks"]), 5)
        self.assertTrue(all(t.thumbnails and t.artists for t in album["tracks"]))  # filled from the header
        self.assertEqual(len(parsers.parse_collection_page(fixture("playlist"))["tracks"]), 99)
        self.assertGreaterEqual(len(parsers.parse_artist_page(fixture("artist"))["shelves"]), 5)

    def test_unknown_and_broken_items_are_skipped(self):
        data = fixture("songs")
        shelf = parsers.find_all(data, "musicShelfRenderer")[0]
        shelf["contents"].insert(0, {"someNewRenderer": {}})
        shelf["contents"].insert(1, {"musicResponsiveListItemRenderer": {"flexColumns": "garbage"}})
        self.assertEqual(len(parsers.parse_search(data)["tracks"]), 20)

    def test_suggestions(self):
        self.assertIn("arijit singh", parsers.parse_suggestions(fixture("sugg")))


class SessionTests(SimpleTestCase):
    def test_visitor_data_search(self):
        self.assertEqual(find_visitor_data([[1, {"x": ["CgtABCDEFGHIJK1234"]}]]), "CgtABCDEFGHIJK1234")

    def test_sapisidhash(self):
        import hashlib

        expected = hashlib.sha1(b"1700000000 abc https://music.youtube.com").hexdigest()  # T + " " + SAPISID + " " + origin
        self.assertEqual(sapisid_hash("A=1; SAPISID=abc; B=2", now=1700000000), f"SAPISIDHASH 1700000000_{expected}")
        self.assertIsNone(sapisid_hash("A=1"))

    def test_redaction(self):
        line = "Cookie: SAPISID=secret; x=1 url https://rr1---sn-x.googlevideo.com/videoplayback?ip=1.2.3.4&sig=zz"
        out = redact(line)
        self.assertNotIn("secret", out)
        self.assertNotIn("1.2.3.4", out)


class FormatPickTests(SimpleTestCase):
    def fmt(self, fid, abr, lang=None, note=""):
        return {"format_id": fid, "acodec": "opus", "vcodec": "none", "abr": abr, "url": f"https://x/{fid}", "language": lang, "format_note": note}

    def test_preference_and_twin(self):
        formats = [self.fmt("251", 130), self.fmt("140", 129), self.fmt("141", 256)]
        self.assertEqual(streams.pick(formats, [140, 251])["format_id"], "140")
        self.assertEqual(streams.pick(formats, [774, 251])["format_id"], "141")  # 774 missing -> its twin 141
        self.assertEqual(streams.pick([self.fmt("249", 50)], [140])["format_id"], "249")  # anything audio

    def test_language_order(self):
        formats = [self.fmt("140-0", 129, "vi", "dubbed-auto"), self.fmt("140-1", 129, "en", "original (default)")]
        self.assertEqual(streams.pick(formats, [140])["language"], "en")
        self.assertEqual(streams.pick(formats, [140], language="vi")["language"], "vi")


class FakeProvider:
    def __init__(self, name, outcome):
        self.name, self.outcome, self.calls = name, outcome, 0

    def find(self, track):
        self.calls += 1
        if self.outcome == "blocked":
            raise ProviderBlocked("cloudflare")
        if self.outcome == "error":
            raise RuntimeError("boom")
        if self.outcome == "hit":
            return Lyrics(self.name, SyncType.LINE, [LyricLine(0, None, "la")], provider_id="p1")
        return None


class LyricsChainTests(TestCase):
    def setUp(self):
        self.track = Track("abcdefghijk", "Song", [ArtistRef("Artist")], duration_s=100)

    def chain(self, **outcomes):
        fakes = {name: FakeProvider(name, o) for name, o in outcomes.items()}
        return mock.patch.dict(lyrics_service.PROVIDERS, fakes, clear=True), fakes

    def test_order_trace_and_cache(self):
        patch, fakes = self.chain(SIMPMUSIC="blocked", LRCLIB="hit", BETTER_LYRICS="hit")
        with patch:
            lyr, trace = lyrics_service.get_lyrics("abcdefghijk", self.track, "SIMPMUSIC")
            self.assertEqual(lyr.provider, "LRCLIB")
            self.assertEqual([(t["provider"], t["result"]) for t in trace],
                             [("SIMPMUSIC", "blocked"), ("SPOTIFY", "disabled"), ("LRCLIB", "hit")])
            self.assertEqual(fakes["BETTER_LYRICS"].calls, 0)
            _, trace2 = lyrics_service.get_lyrics("abcdefghijk", self.track, "SIMPMUSIC")
            self.assertEqual(trace2[0]["provider"], "OFFLINE")

    def test_error_moves_on_and_rejected_copy_is_skipped(self):
        patch, _ = self.chain(SIMPMUSIC="error", LRCLIB="hit", BETTER_LYRICS="miss")
        with patch:
            lyrics_service.get_lyrics("abcdefghijk", self.track)
            lyrics_service.delete("abcdefghijk")
            self.assertTrue(DeletedLyrics.objects.exists())
            lyr, trace = lyrics_service.get_lyrics("abcdefghijk", self.track)
            self.assertIsNone(lyr)
            self.assertIn(("LRCLIB", "rejected"), [(t["provider"], t["result"]) for t in trace])

    def test_live_has_no_lyrics(self):
        self.track.is_live = True
        self.assertIsNone(lyrics_service.get_lyrics("abcdefghijk", self.track)[0])


class FakeUpstream:
    def __init__(self, status, body=b"audio", headers=None):
        self.status_code, self.body = status, body
        self.headers = headers or {"Content-Type": "audio/mp4", "Content-Range": "bytes 0-4/5", "Content-Length": "5"}

    def iter_bytes(self, n):
        yield self.body

    def close(self):
        pass


def fake_format(source="yt-dlp:default"):
    return StreamFormat("Kf5pXDhx5Vc", 140, "audio/mp4", 128000, 44100, 5, None, "https://rr.googlevideo.com/x?ip=1", 9999999999, source)


def fake_client(*responses):
    import httpx

    client = mock.Mock()
    client.build_request = lambda method, url, headers: httpx.Request(method, url, headers=headers)
    client.send = mock.Mock(side_effect=list(responses))
    return client


@override_settings(YOUTUBE_PIPELINE=True)
class StreamProxyTests(TestCase):
    def setUp(self):
        cache.clear()

    def test_range_passthrough(self):
        client = fake_client(FakeUpstream(206))
        with mock.patch("services.stream_service.streams.resolve", return_value=fake_format()), \
             mock.patch("api.views.stream.http_client", return_value=client):
            r = self.client.get("/api/v1/stream/Kf5pXDhx5Vc", HTTP_RANGE="bytes=0-")
        self.assertEqual(r.status_code, 206)
        self.assertEqual(r["Content-Range"], "bytes 0-4/5")
        self.assertEqual(b"".join(r.streaming_content), b"audio")
        self.assertEqual(client.send.call_args[0][0].headers["Range"], "bytes=0-4")  # clamped to content length

    def test_403_first_re_resolves_same_tier(self):
        resolve = mock.Mock(side_effect=[fake_format(), fake_format()])
        with mock.patch("services.stream_service.streams.resolve", resolve), \
             mock.patch("api.views.stream.http_client", return_value=fake_client(FakeUpstream(403), FakeUpstream(206))):
            r = self.client.get("/api/v1/stream/Kf5pXDhx5Vc")
        self.assertEqual(r.status_code, 206)
        self.assertEqual(resolve.call_count, 2)
        self.assertEqual(resolve.call_args.kwargs["skip_tiers"], 0)

    def test_second_403_falls_to_next_tier(self):
        resolve = mock.Mock(side_effect=[fake_format(), fake_format(), fake_format("yt-dlp:android_vr,ios")])
        with mock.patch("services.stream_service.streams.resolve", resolve), \
             mock.patch("api.views.stream.http_client", return_value=fake_client(FakeUpstream(403), FakeUpstream(403), FakeUpstream(206))):
            r = self.client.get("/api/v1/stream/Kf5pXDhx5Vc")
        self.assertEqual(r.status_code, 206)
        self.assertEqual(resolve.call_count, 3)
        self.assertEqual(resolve.call_args.kwargs["skip_tiers"], 1)

    def test_url_never_leaves_the_server(self):
        with mock.patch("services.stream_service.streams.resolve", return_value=fake_format()):
            r = self.client.get("/api/v1/stream/Kf5pXDhx5Vc/info")
        self.assertNotIn("googlevideo", r.content.decode())

    def test_bad_id(self):
        self.assertEqual(self.client.get("/api/v1/stream/nope").status_code, 404)


@override_settings(ALLOW_GUEST=True, YOUTUBE_PIPELINE=True)
class LibraryApiTests(TestCase):
    track = {"videoId": "Kf5pXDhx5Vc", "title": "End of Beginning", "artists": [{"name": "Djo", "browseId": None}], "durationS": 160, "thumbnails": ["https://i/x.jpg"]}

    def test_like_playlist_event_analytics(self):
        r = self.client.post("/api/v1/library/liked/Kf5pXDhx5Vc", {"track": self.track}, content_type="application/json")
        self.assertEqual(r.status_code, 204)
        self.assertEqual(self.client.get("/api/v1/library/liked").json()["tracks"][0]["title"], "End of Beginning")
        p = self.client.post("/api/v1/library/playlists", {"title": "Bones"}, content_type="application/json").json()
        r = self.client.post(f"/api/v1/library/playlists/{p['id']}/items", {"tracks": [self.track, self.track]}, content_type="application/json")
        self.assertEqual(len(r.json()["tracks"]), 1)  # duplicates skipped
        self.client.post("/api/v1/events/playback", {"track": self.track, "listenedS": 125}, content_type="application/json")
        summary = self.client.get("/api/v1/analytics/summary?days=7").json()
        self.assertEqual((summary["minutes"], summary["topArtists"][0]["name"]), (2, "Djo"))
        self.assertEqual(PlaybackEvent.objects.count(), 1)
        self.client.delete("/api/v1/library/liked/Kf5pXDhx5Vc")
        self.assertFalse(LikedSong.objects.filter(song_id="Kf5pXDhx5Vc").exists())
        self.assertTrue(Song.objects.filter(pk="Kf5pXDhx5Vc").exists())

    def test_user_lyrics(self):
        r = self.client.post("/api/v1/lyrics/local:3", {"lrc": "[00:01.00] mine"}, content_type="application/json")
        self.assertEqual(r.status_code, 201)
        self.assertEqual(LyricsCache.objects.get(pk="local:3").provider, "OFFLINE")

    def test_error_format(self):
        r = self.client.get("/api/v1/search?q=x&filter=nope")
        self.assertEqual(r.json()["error"]["code"], "BAD_REQUEST")
