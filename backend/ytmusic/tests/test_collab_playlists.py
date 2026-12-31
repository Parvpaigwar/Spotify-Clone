"""Collaborative playlists (library/playlists/<id>/collaborators) and the Friends profile (social/people, followers)."""

from datetime import timedelta

from django.test import TestCase, override_settings
from django.utils import timezone

from ytmusic.models import LikedSong, LocalPlaylist, PlaybackEvent, PlaylistCollaborator, Song

from .test_accounts import PASSWORD, TRACK, TRACK2, get, post
from .test_library_social import TRACK3, send

API = "/api/v1"
PL = f"{API}/library/playlists"


class Base(TestCase):
    def user(self, name):
        return post(self.client, f"{API}/auth/signup", {"username": name, "password": PASSWORD}).json()["token"]

    def follow(self, token, name):
        self.assertEqual(post(self.client, f"{API}/social/following", {"username": name}, token).status_code, 201)

    def friends(self, a, an, b, bn):
        self.follow(a, bn)
        self.follow(b, an)

    def ids(self, data):
        return [t["videoId"] for t in data["tracks"]]

    def make(self, token, title="Ours"):
        p = post(self.client, PL, {"title": title}, token).json()
        post(self.client, f"{PL}/{p['id']}/items", {"tracks": [TRACK, TRACK2]}, token)
        return p["id"]

    def delete(self, path, token):
        return self.client.delete(path, HTTP_AUTHORIZATION=f"Token {token}")


@override_settings(ALLOW_GUEST=False)
class CollaboratorTests(Base):
    def setUp(self):
        self.a, self.b, self.c = self.user("alice"), self.user("bob"), self.user("carol")
        self.friends(self.a, "alice", self.b, "bob")
        self.pk = self.make(self.a)

    def add(self, name, token=None):
        return post(self.client, f"{PL}/{self.pk}/collaborators", {"username": name}, token or self.a)

    def test_only_mutual_friends_can_be_added(self):
        self.follow(self.a, "carol")  # one-way: alice follows carol, carol doesn't follow back
        r = self.add("carol")
        self.assertEqual((r.status_code, r.json()["error"]["code"]), (403, "NOT_MUTUAL"))
        self.follow(self.c, "alice")
        self.assertEqual(self.add("carol").status_code, 201)
        self.assertEqual((self.add("nobody").status_code), 404)
        self.assertEqual((self.add("alice").status_code), 400)  # the owner herself

    def test_add_lists_it_for_the_collaborator_with_members(self):
        r = self.add("bob")
        self.assertEqual(r.status_code, 201)
        self.assertTrue(r.json()["collaborative"])
        self.assertEqual([c["username"] for c in r.json()["collaborators"]], ["bob"])
        self.assertEqual(self.add("bob").status_code, 201)  # idempotent
        self.assertEqual(PlaylistCollaborator.objects.count(), 1)
        mine = get(self.client, PL, self.b).json()["playlists"]
        self.assertEqual([p["id"] for p in mine], [self.pk])
        self.assertFalse(mine[0]["isOwner"])
        self.assertEqual(mine[0]["owner"]["username"], "alice")
        self.assertNotIn("email", mine[0]["owner"])
        self.assertTrue(get(self.client, PL, self.a).json()["playlists"][0]["isOwner"])
        # carol (a stranger) sees nothing and gets 404 everywhere
        self.assertEqual(get(self.client, PL, self.c).json()["playlists"], [])
        self.assertEqual(get(self.client, f"{PL}/{self.pk}", self.c).status_code, 404)
        self.assertEqual(post(self.client, f"{PL}/{self.pk}/items", {"track": TRACK3}, self.c).status_code, 404)
        self.assertEqual(get(self.client, f"{PL}/{self.pk}/collaborators", self.c).status_code, 404)

    def test_collaborator_edits_but_cannot_delete_or_manage(self):
        self.add("bob")
        r = post(self.client, f"{PL}/{self.pk}/items", {"track": TRACK3}, self.b)
        self.assertEqual(self.ids(r.json()), [TRACK["videoId"], TRACK2["videoId"], TRACK3["videoId"]])
        self.assertEqual(r.json()["tracks"][2]["addedBy"]["username"], "bob")
        self.assertEqual(r.json()["tracks"][0]["addedBy"]["username"], "alice")
        LocalPlaylist.objects.get(pk=self.pk).items.filter(song_id=TRACK["videoId"]).update(added_by=None)
        self.assertIsNone(get(self.client, f"{PL}/{self.pk}", self.b).json()["tracks"][0]["addedBy"])  # unknown: no face
        new = [TRACK3["videoId"], TRACK["videoId"], TRACK2["videoId"]]
        self.assertEqual(self.ids(send(self.client, "PUT", f"{PL}/{self.pk}/order", {"videoIds": new}, self.b).json()), new)
        self.assertEqual(self.delete(f"{PL}/{self.pk}/items/{TRACK['videoId']}", self.b).status_code, 200)
        r = send(self.client, "PATCH", f"{PL}/{self.pk}", {"title": "Bob's now", "description": "  late   night  "}, self.b)
        self.assertEqual((r.status_code, r.json()["title"], r.json()["description"]), (200, "Bob's now", "late night"))
        # the owner sees every change
        seen = get(self.client, f"{PL}/{self.pk}", self.a).json()
        self.assertEqual((seen["title"], self.ids(seen)), ("Bob's now", [TRACK3["videoId"], TRACK2["videoId"]]))
        # owner-only things
        r = self.delete(f"{PL}/{self.pk}", self.b)
        self.assertEqual((r.status_code, r.json()["error"]["code"]), (403, "OWNER_ONLY"))
        self.assertEqual(send(self.client, "PATCH", f"{PL}/{self.pk}", {"collaborative": False}, self.b).status_code, 403)
        self.follow(self.c, "bob")
        self.follow(self.b, "carol")
        self.assertEqual(self.add("carol", self.b).status_code, 403)  # bob can't invite
        self.assertEqual(self.delete(f"{PL}/{self.pk}/collaborators/alice", self.b).status_code, 403)
        self.assertTrue(LocalPlaylist.objects.filter(pk=self.pk).exists())

    def test_leave_remove_and_turn_off(self):
        self.add("bob")
        self.assertEqual(self.delete(f"{PL}/{self.pk}/collaborators/bob", self.b).status_code, 204)  # leave
        self.assertEqual(get(self.client, PL, self.b).json()["playlists"], [])
        self.assertEqual(get(self.client, f"{PL}/{self.pk}", self.b).status_code, 404)
        self.add("bob")
        r = self.delete(f"{PL}/{self.pk}/collaborators/bob", self.a)  # the owner removes him
        self.assertEqual((r.status_code, r.json()["collaborators"]), (200, []))
        self.assertEqual(get(self.client, PL, self.b).json()["playlists"], [])
        self.add("bob")
        post(self.client, f"{PL}/{self.pk}/items", {"track": TRACK3}, self.b)
        r = send(self.client, "PATCH", f"{PL}/{self.pk}", {"collaborative": False}, self.a)
        self.assertEqual((r.status_code, r.json()["collaborative"]), (200, False))
        self.assertEqual(get(self.client, PL, self.b).json()["playlists"], [])
        self.assertIn(TRACK3["videoId"], self.ids(get(self.client, f"{PL}/{self.pk}", self.a).json()))  # bob's song stays

    def test_owner_deletes(self):
        self.add("bob")
        self.assertEqual(self.delete(f"{PL}/{self.pk}", self.a).status_code, 204)
        self.assertEqual(PlaylistCollaborator.objects.count(), 0)
        self.assertEqual(get(self.client, PL, self.b).json()["playlists"], [])

    def test_create_together_and_limits(self):
        r = post(self.client, PL, {"title": "Together", "collaborators": ["bob"]}, self.a)
        self.assertEqual(r.status_code, 201)
        self.assertTrue(r.json()["collaborative"])
        self.assertEqual(len(get(self.client, PL, self.b).json()["playlists"]), 1)
        before = LocalPlaylist.objects.count()
        r = post(self.client, PL, {"title": "Nope", "collaborators": ["carol"]}, self.a)  # not mutual: nothing created
        self.assertEqual(r.status_code, 403)
        self.assertEqual(LocalPlaylist.objects.count(), before)
        self.assertEqual(post(self.client, PL, {"title": "x", "collaborators": "bob"}, self.a).status_code, 400)
        # max 10 collaborators
        for i in range(10):
            t = self.user(f"f{i}")
            self.friends(self.a, "alice", t, f"f{i}")
        pk = self.make(self.a, "Big")
        self.pk = pk
        for i in range(10):
            self.assertEqual(self.add(f"f{i}").status_code, 201)
        self.follow(self.c, "alice")
        self.follow(self.a, "carol")
        r = self.add("carol")
        self.assertEqual((r.status_code, r.json()["error"]["code"]), (400, "TOO_MANY"))

    def test_collaborators_endpoint_lists_addable_friends(self):
        r = get(self.client, f"{PL}/{self.pk}/collaborators", self.a).json()
        self.assertEqual([f["username"] for f in r["friends"]], ["bob"])
        self.assertEqual((r["collaborators"], r["max"], r["owner"]["username"]), ([], 10, "alice"))
        self.add("bob")
        r = get(self.client, f"{PL}/{self.pk}/collaborators", self.a).json()
        self.assertEqual(r["friends"], [])
        self.assertEqual(get(self.client, f"{PL}/{self.pk}/collaborators", self.b).json()["friends"], [])

    def test_concurrent_reorder_merge_keeps_new_songs(self):
        self.add("bob")
        stale = [TRACK2["videoId"], TRACK["videoId"]]  # alice's view before bob added TRACK3
        post(self.client, f"{PL}/{self.pk}/items", {"track": TRACK3}, self.b)
        r = send(self.client, "PUT", f"{PL}/{self.pk}/order", {"videoIds": stale}, self.a)
        self.assertEqual(r.status_code, 400)  # strict by default
        r = send(self.client, "PUT", f"{PL}/{self.pk}/order", {"videoIds": stale + ["goneSong001"], "merge": True}, self.a)
        self.assertEqual(self.ids(r.json()), [TRACK2["videoId"], TRACK["videoId"], TRACK3["videoId"]])
        r = send(self.client, "PUT", f"{PL}/{self.pk}/order", {"videoIds": [TRACK["videoId"], TRACK["videoId"]], "merge": True}, self.a)
        self.assertEqual(r.status_code, 400)  # duplicates still refused

    def test_guest_cannot_collaborate(self):
        with self.settings(ALLOW_GUEST=True):
            r = post(self.client, PL, {"title": "g", "collaborators": ["bob"]})
            self.assertEqual(r.status_code, 403)


@override_settings(ALLOW_GUEST=False)
class FriendProfileTests(Base):
    def setUp(self):
        self.a, self.b, self.c = self.user("alice"), self.user("bob"), self.user("carol")

    def test_following_rows_have_people_fields(self):
        self.follow(self.a, "bob")
        self.follow(self.a, "carol")
        self.follow(self.b, "alice")
        rows = {u["username"]: u for u in get(self.client, f"{API}/social/following", self.a).json()["users"]}
        self.assertEqual(rows["bob"]["displayName"], "bob")
        self.assertTrue(rows["bob"]["mutual"])
        self.assertFalse(rows["carol"]["mutual"])
        self.assertIn("match", rows["bob"])
        self.assertIn("avatar", rows["bob"])
        self.assertNotIn("email", rows["bob"])
        fol = get(self.client, f"{API}/social/followers", self.c).json()["users"]
        self.assertEqual([(u["username"], u["following"], u["followsYou"]) for u in fol], [("alice", False, True)])
        found = get(self.client, f"{API}/social/users?q=bo", self.a).json()["users"]
        self.assertEqual((found[0]["username"], found[0]["mutual"]), ("bob", True))

    def test_profile_match_listening_and_privacy(self):
        song = Song.objects.create(video_id="sharedsong1", title="Bones", artists=[{"name": "Djo"}])
        other = Song.objects.create(video_id="othersong01", title="Skin", artists=[{"name": "Djo"}])
        alice, bob = (LocalPlaylist._meta.get_field("user").related_model.objects.get(username=n) for n in ("alice", "bob"))
        LikedSong.objects.create(user=alice, song=song)
        LikedSong.objects.create(user=bob, song=song)
        LikedSong.objects.create(user=bob, song=other)
        PlaybackEvent.objects.create(user=bob, song=other, started_at=timezone.now() - timedelta(minutes=2), listened_s=30)
        self.follow(self.a, "bob")
        r = get(self.client, f"{API}/social/people/bob", self.a).json()
        self.assertEqual((r["username"], r["following"], r["mutual"]), ("bob", True, False))
        self.assertEqual(r["match"], 100)
        self.assertEqual(r["listening"]["track"]["videoId"], "othersong01")
        self.assertEqual((r["topArtists"], r["playlists"]), ([], []))  # one-way: no top artists / playlists
        self.follow(self.b, "alice")
        pk = post(self.client, PL, {"title": "Ours", "collaborators": ["bob"]}, self.a).json()["id"]
        post(self.client, PL, {"title": "Alice only"}, self.a)
        r = get(self.client, f"{API}/social/people/bob", self.a).json()
        self.assertTrue(r["mutual"])
        self.assertEqual(r["topArtists"], ["Djo"])
        self.assertEqual([p["id"] for p in r["playlists"]], [pk])
        self.assertEqual(r["followers"], 1)
        self.assertEqual(get(self.client, f"{API}/social/people/nobody", self.a).status_code, 404)
        self.assertEqual(get(self.client, f"{API}/social/people/guest", self.a).status_code, 404)
        # an old play is not "listening now"
        PlaybackEvent.objects.update(started_at=timezone.now() - timedelta(hours=1))
        self.assertIsNone(get(self.client, f"{API}/social/people/bob", self.a).json()["listening"])
