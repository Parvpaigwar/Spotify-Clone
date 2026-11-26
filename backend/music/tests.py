from rest_framework.test import APITestCase

from accounts.tests import make_user

from .models import Song


class SongUpsertTests(APITestCase):
    def setUp(self):
        self.client.force_authenticate(make_user("dj"))

    def test_upsert_single_client_shape(self):
        r = self.client.post("/api/songs/", {"id": 1, "name": "Night Changes", "singer": "One Direction",
                                             "image": "/images/Nightchanges.jpg", "song": "/songs/Nightchanges.mp3"}, format="json")
        self.assertEqual(r.status_code, 200, r.data)
        self.assertEqual(r.data["id"], "1")
        self.assertEqual(r.data["source"], "local")
        self.assertEqual(r.data["audio_url"], "/songs/Nightchanges.mp3")

    def test_upsert_list_updates_existing(self):
        Song.objects.create(external_id="itunes:9", name="Old", source="itunes")
        r = self.client.post("/api/songs/", [
            {"id": "itunes:9", "songName": "New", "songSinger": "X", "genre": "Pop", "duration": 200},
            {"id": "itunes:10", "name": "Other", "youtubeQuery": "other x"},
        ], format="json")
        self.assertEqual(r.status_code, 200, r.data)
        song = Song.objects.get(external_id="itunes:9")
        self.assertEqual((song.name, song.duration_ms, song.source), ("New", 200000, "itunes"))
        self.assertEqual(Song.objects.get(external_id="itunes:10").youtube_query, "other x")

    def test_bad_id_and_missing_name(self):
        self.assertEqual(self.client.post("/api/songs/", {"id": "audius:1", "name": "x"}, format="json").status_code, 400)
        self.assertEqual(self.client.post("/api/songs/", {"id": 77}, format="json").status_code, 400)
