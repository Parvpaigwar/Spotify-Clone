from rest_framework.test import APITestCase

from accounts.models import Follow
from accounts.tests import make_user
from social.models import Notification

from .models import LikedSong, PlayEvent, Playlist, PlaylistShare, TasteScore

SONG_1 = {"id": 1, "name": "Night Changes", "singer": "One Direction", "image": "/images/n.jpg", "song": "/songs/n.mp3"}
SONG_2 = {"id": 2, "name": "Dekha Hazaro Dafaa", "singer": "Arijit Singh, Palak Muchhal", "image": "/images/d.jpg", "song": "/songs/d.mp3"}
SONG_3 = {"id": "itunes:42", "name": "Kesariya", "singer": "Pritam & Arijit Singh", "genre": "Bollywood",
          "image": "https://x/y.jpg", "song": "https://x/p.m4a", "youtubeQuery": "Kesariya Pritam"}


class PlaylistTests(APITestCase):
    def setUp(self):
        self.owner = make_user("owner")
        self.other = make_user("other")
        self.client.force_authenticate(self.owner)

    def create(self, **data):
        r = self.client.post("/api/playlists/", data, format="json")
        self.assertEqual(r.status_code, 201, r.data)
        return r.data

    def test_crud(self):
        p = self.create()
        self.assertEqual(p["name"], "My Playlist #1")
        self.assertEqual(p["my_role"], "owner")
        self.assertTrue(p["share_token"])
        r = self.client.patch(f"/api/playlists/{p['id']}/", {"name": "Graveyard Shift", "is_public": True}, format="json")
        self.assertEqual(r.data["name"], "Graveyard Shift")
        self.assertEqual(self.client.get("/api/playlists/").data["count"], 1)
        self.assertEqual(self.client.patch(f"/api/playlists/{p['id']}/", {"name": " "}, format="json").status_code, 400)
        self.assertEqual(self.client.delete(f"/api/playlists/{p['id']}/").status_code, 204)
        self.assertFalse(Playlist.objects.exists())

    def test_songs_add_remove_reorder(self):
        p = self.create(name="Mix")
        url = f"/api/playlists/{p['id']}/songs/"
        r = self.client.post(url, {"songs": [SONG_1, SONG_2]}, format="json")
        self.assertEqual(r.status_code, 201, r.data)
        r = self.client.post(url, {"song": SONG_3, "position": 0}, format="json")
        self.assertEqual([i["song"]["id"] for i in r.data["items"]], ["itunes:42", "1", "2"])
        self.assertEqual(r.data["cover_url"], "https://x/y.jpg")
        r = self.client.post(url, {"song": "1"}, format="json")  # by id, already there
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.data["skipped"], ["1"])
        self.assertEqual(self.client.post(url, {"song": "999"}, format="json").status_code, 400)  # unknown id

        r = self.client.post(f"/api/playlists/{p['id']}/reorder/", {"song_ids": ["2", "1", "itunes:42"]}, format="json")
        self.assertEqual([i["song"]["id"] for i in r.data["items"]], ["2", "1", "itunes:42"])
        r = self.client.post(f"/api/playlists/{p['id']}/reorder/", {"song_id": "itunes:42", "to_position": 0}, format="json")
        self.assertEqual([i["song"]["id"] for i in r.data["items"]], ["itunes:42", "2", "1"])
        self.assertEqual(self.client.post(f"/api/playlists/{p['id']}/reorder/", {"song_ids": ["1"]}, format="json").status_code, 400)

        self.assertEqual(self.client.delete(f"{url}2/").status_code, 204)
        items = self.client.get(f"/api/playlists/{p['id']}/").data["items"]
        self.assertEqual([(i["position"], i["song"]["id"]) for i in items], [(0, "itunes:42"), (1, "1")])
        self.assertEqual(self.client.delete(f"{url}2/").status_code, 404)

    def test_permissions(self):
        p = self.create(name="Private")
        detail = f"/api/playlists/{p['id']}/"
        self.client.force_authenticate(self.other)
        self.assertEqual(self.client.get(detail).status_code, 404)  # private, not shared
        self.assertEqual(self.client.patch(detail, {"name": "x"}, format="json").status_code, 404)
        self.assertEqual(self.client.get("/api/playlists/").data["count"], 0)

        Playlist.objects.filter(pk=p["id"]).update(is_public=True)
        r = self.client.get(detail)
        self.assertEqual(r.status_code, 200)
        self.assertIsNone(r.data["share_token"])  # only the owner sees it
        self.assertIsNone(r.data["my_role"])
        self.assertEqual(self.client.patch(detail, {"name": "x"}, format="json").status_code, 403)
        self.assertEqual(self.client.post(f"{detail}songs/", {"song": SONG_1}, format="json").status_code, 403)
        self.assertEqual(self.client.delete(detail).status_code, 403)

        self.client.force_authenticate(None)
        self.assertEqual(self.client.get(detail).status_code, 401)

    def test_share_token_public_access(self):
        p = self.create(name="Link only")
        self.client.post(f"/api/playlists/{p['id']}/songs/", {"song": SONG_1}, format="json")
        token = p["share_token"]
        self.client.force_authenticate(None)
        r = self.client.get(f"/api/playlists/shared/{token}/")
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.data["name"], "Link only")
        self.assertEqual(len(r.data["items"]), 1)
        self.assertNotIn("share_token", r.data)
        self.assertEqual(self.client.get("/api/playlists/shared/nope/").status_code, 404)

        # saving a copy needs login
        self.assertEqual(self.client.post(f"/api/playlists/shared/{token}/save/").status_code, 401)
        self.client.force_authenticate(self.other)
        r = self.client.post(f"/api/playlists/shared/{token}/save/", {"name": "My copy"}, format="json")
        self.assertEqual(r.status_code, 201)
        self.assertEqual((r.data["name"], r.data["my_role"], len(r.data["items"])), ("My copy", "owner", 1))

        # regenerating the token kills the old link
        self.client.force_authenticate(self.owner)
        new = self.client.post(f"/api/playlists/{p['id']}/share-token/").data["share_token"]
        self.assertNotEqual(new, token)
        self.assertEqual(self.client.get(f"/api/playlists/shared/{token}/").status_code, 404)
        self.client.force_authenticate(self.other)
        self.assertEqual(self.client.post(f"/api/playlists/{p['id']}/share-token/").status_code, 404)

    def test_share_with_user_creates_notification_and_roles(self):
        p = self.create(name="Duet")
        detail = f"/api/playlists/{p['id']}/"
        r = self.client.post(f"{detail}share/", {"user": "other", "role": "viewer"}, format="json")
        self.assertEqual(r.status_code, 201, r.data)
        n = Notification.objects.get(recipient=self.other)
        self.assertEqual(n.kind, "playlist_shared")
        self.assertEqual(n.message, 'owner shared "Duet" with you')
        self.assertEqual(self.client.post(f"{detail}share/", {"user": "nobody"}, format="json").status_code, 400)

        self.client.force_authenticate(self.other)
        r = self.client.get("/api/playlists/?scope=shared")
        self.assertEqual(r.data["results"][0]["my_role"], "viewer")
        self.assertEqual(self.client.post(f"{detail}songs/", {"song": SONG_1}, format="json").status_code, 403)
        self.assertEqual(self.client.post(f"{detail}share/", {"user": "owner"}, format="json").status_code, 403)
        r = self.client.get("/api/notifications/")
        self.assertEqual(r.data["unread_count"], 1)
        self.assertEqual(r.data["results"][0]["playlist"]["name"], "Duet")

        # upgrade to editor (collaborator): can add songs; owner gets notified, no duplicate share notification
        self.client.force_authenticate(self.owner)
        self.assertEqual(self.client.post(f"{detail}share/", {"user": "other@example.com", "role": "editor"}, format="json").status_code, 200)
        self.assertEqual(Notification.objects.filter(recipient=self.other).count(), 1)
        self.assertEqual(self.client.get(f"{detail}collaborators/").data["shares"][0]["role"], "editor")
        self.client.force_authenticate(self.other)
        self.assertEqual(self.client.post(f"{detail}songs/", {"song": SONG_1}, format="json").status_code, 201)
        self.assertTrue(Notification.objects.filter(recipient=self.owner, kind="song_added").exists())
        self.assertEqual(self.client.patch(detail, {"name": "mine now"}, format="json").status_code, 403)

        # leave
        self.assertEqual(self.client.delete(f"{detail}share/other/").status_code, 204)
        self.assertEqual(self.client.get(detail).status_code, 404)

    def test_join_collaborative_via_link(self):
        p = self.create(name="Open jam", is_collaborative=True)
        self.client.force_authenticate(self.other)
        r = self.client.post(f"/api/playlists/shared/{p['share_token']}/join/")
        self.assertEqual(r.status_code, 201)
        self.assertEqual(r.data["my_role"], "editor")
        self.assertTrue(PlaylistShare.objects.filter(user=self.other, role="editor").exists())
        self.assertTrue(Notification.objects.filter(recipient=self.owner, kind="collaborator_joined").exists())

    def test_duplicate(self):
        p = self.create(name="Orig", is_public=True)
        self.client.force_authenticate(self.other)
        r = self.client.post(f"/api/playlists/{p['id']}/duplicate/")
        self.assertEqual(r.status_code, 201)
        self.assertEqual(Playlist.objects.get(pk=r.data["id"]).owner, self.other)


class LibraryTests(APITestCase):
    def setUp(self):
        self.user = make_user("listener")
        self.client.force_authenticate(self.user)

    def test_like_unlike(self):
        r = self.client.post("/api/library/liked/", {"song": SONG_3}, format="json")
        self.assertEqual(r.status_code, 201, r.data)
        self.assertEqual(self.client.post("/api/library/liked/", {"song": "itunes:42"}, format="json").status_code, 200)
        self.assertEqual(LikedSong.objects.count(), 1)
        self.assertEqual(self.client.get("/api/library/liked/").data["results"][0]["song"]["name"], "Kesariya")
        self.assertEqual(self.client.get("/api/library/liked/ids/").data["ids"], ["itunes:42"])
        self.assertTrue(self.client.get("/api/library/liked/itunes:42/").data["liked"])
        # like = +3 for first artist and genre
        self.assertEqual(self.client.get("/api/library/taste/").data, {"artists": {"Pritam": 3.0}, "genres": {"Bollywood": 3.0}})
        self.assertEqual(self.client.delete("/api/library/liked/itunes:42/").status_code, 204)
        self.assertEqual(self.client.delete("/api/library/liked/itunes:42/").status_code, 404)

    def test_taste_events_and_history(self):
        post = lambda **d: self.client.post("/api/library/taste/events/", d, format="json")
        self.assertEqual(post(song=SONG_2, event="play").status_code, 201)
        r = post(song="2", event="finish", seconds=210)
        self.assertEqual(r.data["taste"]["artists"], {"Arijit Singh": 3.0})
        post(song="2", event="skip", seconds=60)  # late skip: no change
        self.assertEqual(TasteScore.objects.get(key="Arijit Singh").score, 3.0)
        post(song=SONG_1, event="play")
        post(song="1", event="skip", seconds=5)  # 1 - 1.5 <= 0 -> removed
        self.assertFalse(TasteScore.objects.filter(key="One Direction").exists())
        self.assertEqual(post(song="1", event="like").status_code, 400)  # likes go through /liked/
        self.assertEqual(post(song="nope", event="play").status_code, 400)

        self.assertEqual(PlayEvent.objects.count(), 5)
        self.assertEqual(self.client.get("/api/library/history/").data["count"], 5)
        post(song="2", event="play")
        recent = self.client.get("/api/library/history/recent/").data
        self.assertEqual([r["song"]["id"] for r in recent], ["2", "1"])

        summary = self.client.get("/api/library/?sort=alpha").data
        self.assertEqual([a["name"] for a in summary["artists"]], ["Arijit Singh", "One Direction"])
        self.assertEqual(summary["artists"][0]["plays"], 2)
        self.assertEqual(self.client.get("/api/library/?search=one").data["artists"][0]["name"], "One Direction")

    def test_settings(self):
        self.assertEqual(self.client.get("/api/library/settings/").data["repeat_mode"], "off")
        r = self.client.patch("/api/library/settings/", {"shuffle": True, "repeat_mode": "one", "volume": 40}, format="json")
        self.assertEqual((r.data["shuffle"], r.data["repeat_mode"], r.data["volume"]), (True, "one", 40))
        self.assertEqual(self.client.patch("/api/library/settings/", {"volume": 101}, format="json").status_code, 400)
        self.assertEqual(self.client.patch("/api/library/settings/", {"repeat_mode": "twice"}, format="json").status_code, 400)

    def test_queue(self):
        self.assertEqual(self.client.get("/api/library/queue/").data["song_ids"], [])
        r = self.client.put("/api/library/queue/", {"song_ids": [1, "itunes:42", 3], "position": 1, "up_next": ["7"]}, format="json")
        self.assertEqual(r.status_code, 200, r.data)
        self.assertEqual(r.data["song_ids"], ["1", "itunes:42", "3"])
        r = self.client.patch("/api/library/queue/", {"position": 2}, format="json")
        self.assertEqual((r.data["position"], r.data["up_next"]), (2, ["7"]))
        self.assertEqual(self.client.put("/api/library/queue/", {"song_ids": ["1"], "position": 5}, format="json").status_code, 400)
        r = self.client.put("/api/library/queue/", {"up_next": ["9"]}, format="json")  # PUT resets the rest
        self.assertEqual((r.data["song_ids"], r.data["position"], r.data["up_next"]), ([], -1, ["9"]))

    def test_library_summary_playlists(self):
        self.client.post("/api/playlists/", {"name": "Zeta"}, format="json")
        self.client.post("/api/playlists/", {"name": "Alpha"}, format="json")
        self.client.post("/api/library/liked/", {"song": SONG_1}, format="json")
        data = self.client.get("/api/library/?sort=alpha").data
        self.assertEqual([p["name"] for p in data["playlists"]], ["Alpha", "Zeta"])
        self.assertEqual(data["liked_songs"]["count"], 1)
        self.assertEqual([p["name"] for p in self.client.get("/api/library/?search=zet").data["playlists"]], ["Zeta"])


class SocialTests(APITestCase):
    def test_notifications_read_and_friend_activity(self):
        me, friend, hidden = make_user("me"), make_user("friend"), make_user("hidden")
        Follow.objects.create(follower=me, following=friend)
        Follow.objects.create(follower=me, following=hidden)
        Follow.objects.create(follower=friend, following=me)
        Notification.objects.create(recipient=me, actor=friend, kind="followed")
        Notification.objects.create(recipient=me, actor=hidden, kind="followed")

        self.client.force_authenticate(friend)
        self.client.post("/api/library/taste/events/", {"song": SONG_1, "event": "play"}, format="json")
        self.client.post("/api/library/taste/events/", {"song": SONG_2, "event": "play"}, format="json")
        self.client.force_authenticate(hidden)
        self.client.patch("/api/library/settings/", {"share_activity": False}, format="json")
        self.client.post("/api/library/taste/events/", {"song": "1", "event": "play"}, format="json")

        self.client.force_authenticate(me)
        activity = self.client.get("/api/friends/activity/").data
        self.assertEqual([(a["user"]["username"], a["song"]["id"]) for a in activity], [("friend", "2")])

        r = self.client.get("/api/notifications/")
        self.assertEqual(r.data["unread_count"], 2)
        self.assertEqual(r.data["results"][0]["message"], "hidden followed you")
        first = r.data["results"][0]["id"]
        self.assertTrue(self.client.post(f"/api/notifications/{first}/read/").data["read"])
        self.assertEqual(self.client.get("/api/notifications/?unread=1").data["count"], 1)
        self.assertEqual(self.client.post("/api/notifications/read-all/").data["marked_read"], 1)
        self.assertEqual(self.client.get("/api/notifications/").data["unread_count"], 0)
        other = Notification.objects.create(recipient=friend, kind="followed")
        self.assertEqual(self.client.post(f"/api/notifications/{other.id}/read/").status_code, 404)
