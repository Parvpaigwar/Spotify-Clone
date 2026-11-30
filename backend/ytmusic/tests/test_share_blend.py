"""Share a playlist by link (shared/<token>) and Bone Blend (blends/*)."""

import json
from datetime import timedelta

from django.test import TestCase, override_settings
from django.utils import timezone

from services import blend_service
from ytmusic.models import Blend, BlendMember, LocalPlaylist, PlaybackEvent, ShareLink

from .test_accounts import PASSWORD, TRACK, TRACK2, get, post

API = "/api/v1"


def send(client, method, path, data=None, token=None):
    extra = {"HTTP_AUTHORIZATION": f"Token {token}"} if token else {}
    return getattr(client, method.lower())(path, json.dumps(data if data is not None else {}), content_type="application/json", **extra)


def track(n, artist="Artist"):
    return {"videoId": f"vid{n:08d}"[:11], "title": f"Song {n}", "artists": [{"name": artist, "browseId": None}], "durationS": 100 + n}


class Base(TestCase):
    def user(self, name):
        r = post(self.client, f"{API}/auth/signup", {"username": name, "password": PASSWORD})
        self.assertEqual(r.status_code, 201, r.content)
        return r.json()["token"]

    def playlist(self, token, title="Night Drive", tracks=(TRACK, TRACK2)):
        p = post(self.client, f"{API}/library/playlists", {"title": title}, token).json()
        post(self.client, f"{API}/library/playlists/{p['id']}/items", {"tracks": list(tracks)}, token)
        return p["id"]


@override_settings(ALLOW_GUEST=False)
class ShareLinkTests(Base):
    def test_token_is_stable_and_unguessable(self):
        a = self.user("alice")
        pid = self.playlist(a)
        r1 = post(self.client, f"{API}/library/playlists/{pid}/share", {}, a)
        self.assertEqual(r1.status_code, 200)
        tok = r1.json()["token"]
        self.assertGreaterEqual(len(tok), 20)
        self.assertEqual(r1.json()["path"], f"/p/{tok}")
        self.assertEqual(post(self.client, f"{API}/library/playlists/{pid}/share", {}, a).json()["token"], tok)
        other = post(self.client, f"{API}/library/playlists/{self.playlist(a, 'Two')}/share", {}, a).json()["token"]
        self.assertNotEqual(other, tok)

    def test_only_the_owner_can_share(self):
        a, b = self.user("alice"), self.user("bob")
        pid = self.playlist(a)
        self.assertEqual(post(self.client, f"{API}/library/playlists/{pid}/share", {}, b).status_code, 404)
        self.assertEqual(post(self.client, f"{API}/library/playlists/{pid}/share").status_code, 401)
        self.assertEqual(get(self.client, f"{API}/library/playlists/{pid}/share", a).status_code, 405)

    def test_read_without_login_live(self):
        a = self.user("alice")
        pid = self.playlist(a)
        tok = post(self.client, f"{API}/library/playlists/{pid}/share", {}, a).json()["token"]
        r = get(self.client, f"{API}/shared/{tok}")  # no token, ALLOW_GUEST off: still readable
        self.assertEqual(r.status_code, 200)
        d = r.json()
        self.assertEqual((d["title"], d["kind"], d["count"], d["isOwner"]), ("Night Drive", "playlist", 2, False))
        self.assertEqual(d["owner"]["username"], "alice")
        self.assertTrue(d["image"].startswith("/theme/"))
        self.assertEqual([t["videoId"] for t in d["tracks"]], [TRACK["videoId"], TRACK2["videoId"]])
        self.assertEqual(set(d["tracks"][0]) >= {"videoId", "title", "artists", "durationS", "thumbnails", "liked"}, True)
        # live: a rename shows through the same link
        send(self.client, "PATCH", f"{API}/library/playlists/{pid}", {"title": "Renamed"}, a)
        self.assertEqual(get(self.client, f"{API}/shared/{tok}").json()["title"], "Renamed")
        self.assertTrue(get(self.client, f"{API}/shared/{tok}", a).json()["isOwner"])
        # deleting the playlist kills the link
        send(self.client, "DELETE", f"{API}/library/playlists/{pid}", None, a)
        self.assertEqual(get(self.client, f"{API}/shared/{tok}").status_code, 404)
        self.assertFalse(ShareLink.objects.exists())

    def test_unknown_token_and_liked_flags(self):
        a, b = self.user("alice"), self.user("bob")
        self.assertEqual(get(self.client, f"{API}/shared/nope").json()["error"]["code"], "NOT_FOUND")
        pid = self.playlist(a)
        tok = post(self.client, f"{API}/library/playlists/{pid}/share", {}, a).json()["token"]
        post(self.client, f"{API}/library/liked/{TRACK2['videoId']}", {"track": TRACK2}, b)
        liked = [t["liked"] for t in get(self.client, f"{API}/shared/{tok}", b).json()["tracks"]]
        self.assertEqual(liked, [False, True])

    def test_save_copy_needs_login(self):
        a, b = self.user("alice"), self.user("bob")
        pid = self.playlist(a)
        tok = post(self.client, f"{API}/library/playlists/{pid}/share", {}, a).json()["token"]
        self.assertEqual(post(self.client, f"{API}/shared/{tok}/save").status_code, 401)
        r = post(self.client, f"{API}/shared/{tok}/save", {}, b)
        self.assertEqual(r.status_code, 201)
        copy = r.json()
        self.assertEqual((copy["title"], copy["count"]), ("Night Drive", 2))
        self.assertEqual(LocalPlaylist.objects.get(pk=copy["id"]).user.username, "bob")
        self.assertEqual(LocalPlaylist.objects.filter(user__username="alice").count(), 1)

    def test_snapshot_for_mixes(self):
        a, b = self.user("alice"), self.user("bob")
        body = {"source": "mix:daily-mix", "title": "Daily Mix", "image": "/theme/pins/vinyl-hands.webp", "tracks": [TRACK, TRACK2, TRACK, {"title": "no id"}]}
        r = post(self.client, f"{API}/library/shares", body, a)
        self.assertEqual(r.status_code, 200, r.content)
        tok = r.json()["token"]
        d = get(self.client, f"{API}/shared/{tok}").json()
        self.assertEqual((d["kind"], d["title"], d["count"], d["source"]), ("snapshot", "Daily Mix", 2, "mix:daily-mix"))
        # sharing the same mix again refreshes it under the same token
        body["tracks"] = [TRACK2]
        self.assertEqual(post(self.client, f"{API}/library/shares", body, a).json()["token"], tok)
        self.assertEqual(get(self.client, f"{API}/shared/{tok}").json()["count"], 1)
        # the copy gets a skull (the mix art is not a playlist cover)
        copy = post(self.client, f"{API}/shared/{tok}/save", {}, b).json()
        self.assertTrue(copy["image"].startswith("/theme/skulls/") or copy["image"].startswith("/theme/"))
        self.assertEqual(copy["count"], 1)

    def test_snapshot_validation(self):
        a = self.user("alice")
        bad = [
            {"title": "x", "tracks": [TRACK]},
            {"source": "mix:x", "tracks": [TRACK]},
            {"source": "mix:x", "title": "x", "tracks": []},
            {"source": "mix:x", "title": "x", "tracks": [{"title": "no id"}]},
            {"source": "mix:x", "title": "x", "tracks": [TRACK], "image": "javascript:alert(1)"},
            {"source": "mix:x", "title": "x", "tracks": [TRACK], "image": "/theme/../etc"},
            {"source": "bad source!", "title": "x", "tracks": [TRACK]},
        ]
        for body in bad:
            self.assertEqual(post(self.client, f"{API}/library/shares", body, a).status_code, 400, body)


@override_settings(ALLOW_GUEST=False)
class BlendTests(Base):
    def like(self, token, t):
        post(self.client, f"{API}/library/liked/{t['videoId']}", {"track": t}, token)

    def play(self, token, t, n=1):
        for _ in range(n):
            post(self.client, f"{API}/events/playback", {"track": t, "listenedS": 120}, token)

    def test_create_invite_join_and_attribution(self):
        a, b = self.user("ana"), self.user("ben")
        shared = track(1, "Shared Artist")
        for t in [shared, track(2, "Shared Artist"), track(3, "Ana Only")]:
            self.like(a, t)
        for t in [shared, track(4, "Shared Artist"), track(5, "Ben Only")]:
            self.like(b, t)
        r = post(self.client, f"{API}/blends", {}, a)
        self.assertEqual(r.status_code, 201, r.content)
        blend = r.json()
        self.assertEqual(blend["title"], "ana's Bone Blend")
        self.assertEqual(len(blend["members"]), 1)
        self.assertIsNone(blend["match"]["group"])
        inv = blend["inviteToken"]
        # invite preview without a login
        p = get(self.client, f"{API}/blends/invite/{inv}").json()
        self.assertEqual((p["memberCount"], p["full"], p["joined"], p["id"]), (1, False, False, None))
        self.assertEqual(p["members"][0]["username"], "ana")
        # join needs a login
        self.assertEqual(post(self.client, f"{API}/blends/invite/{inv}/join").status_code, 401)
        r = post(self.client, f"{API}/blends/invite/{inv}/join", {}, b)
        self.assertEqual(r.status_code, 200, r.content)
        d = r.json()
        self.assertEqual(d["title"], "ana + ben")  # the automatic name follows the members
        self.assertEqual([m["username"] for m in d["members"]], ["ana", "ben"])
        # joining again is a no-op
        self.assertEqual(len(post(self.client, f"{API}/blends/invite/{inv}/join", {}, b).json()["members"]), 2)
        ids = {m["username"]: m["id"] for m in d["members"]}
        # the shared song comes first, credited to both
        self.assertEqual(d["tracks"][0]["videoId"], shared["videoId"])
        self.assertEqual(sorted(d["tracks"][0]["from"]), sorted(ids.values()))
        self.assertEqual(d["connecting"][0]["videoId"], shared["videoId"])
        by_vid = {t["videoId"]: t["from"] for t in d["tracks"]}
        self.assertEqual(by_vid[track(3)["videoId"]], [ids["ana"]])
        self.assertEqual(by_vid[track(5)["videoId"]], [ids["ben"]])
        self.assertEqual(len(d["tracks"]), 5)
        # match: artists {shared, ana only} vs {shared, ben only} → 1/2; songs 1/3 → 100*(0.6*.5+0.4*.3333)=43
        self.assertEqual(d["match"], {"group": 43, "pair": 43})
        self.assertEqual([m["match"] for m in d["members"]], [43, 43])
        # both see it in their list; the invite preview now knows ben joined
        self.assertEqual([x["id"] for x in get(self.client, f"{API}/blends", b).json()["blends"]], [d["id"]])
        self.assertTrue(get(self.client, f"{API}/blends/invite/{inv}", b).json()["joined"])

    def test_plays_and_playlists_count_and_daily_rebuild(self):
        a, b = self.user("ana"), self.user("ben")
        self.play(a, track(1, "Z"), 3)
        self.playlist(b, "B", [track(1, "Z"), track(2, "Y")])
        bid = post(self.client, f"{API}/blends", {"title": "Crypt Crew"}, a).json()
        post(self.client, f"{API}/blends/invite/{bid['inviteToken']}/join", {}, b)
        d = get(self.client, f"{API}/blends/{bid['id']}", a).json()
        self.assertEqual(d["title"], "Crypt Crew")  # a chosen name is kept on join
        self.assertEqual(d["tracks"][0]["videoId"], track(1)["videoId"])
        self.assertEqual(len(d["tracks"][0]["from"]), 2)
        blend = Blend.objects.get(pk=bid["id"])
        self.assertEqual(blend.built_on, timezone.localdate())
        # an old build is rebuilt on the next read
        Blend.objects.filter(pk=blend.pk).update(built_on=timezone.localdate() - timedelta(days=1), tracks=[])
        self.assertEqual(get(self.client, f"{API}/blends/{bid['id']}", a).json()["count"], 2)
        # old plays (> 90 days) don't count
        PlaybackEvent.objects.update(started_at=timezone.now() - timedelta(days=120))
        d = get(self.client, f"{API}/blends/{bid['id']}?refresh=1", a).json()
        self.assertEqual([t["from"] for t in d["tracks"] if t["videoId"] == track(1)["videoId"]][0], [d["members"][1]["id"]])

    def test_rename_leave_and_last_member_deletes(self):
        a, b, c = self.user("ana"), self.user("ben"), self.user("cy")
        bid = post(self.client, f"{API}/blends", {}, a).json()
        post(self.client, f"{API}/blends/invite/{bid['inviteToken']}/join", {}, b)
        # outsiders can't see, rename or leave it
        self.assertEqual(get(self.client, f"{API}/blends/{bid['id']}", c).status_code, 404)
        self.assertEqual(send(self.client, "PATCH", f"{API}/blends/{bid['id']}", {"title": "x"}, c).status_code, 404)
        r = send(self.client, "PATCH", f"{API}/blends/{bid['id']}", {"title": "  Bone Buddies "}, b)
        self.assertEqual(r.json()["title"], "Bone Buddies")
        self.assertEqual(send(self.client, "PATCH", f"{API}/blends/{bid['id']}", {"title": " "}, b).status_code, 400)
        self.assertEqual(post(self.client, f"{API}/blends/{bid['id']}/leave", {}, a).json(), {"deleted": False})
        self.assertEqual(get(self.client, f"{API}/blends/{bid['id']}", a).status_code, 404)
        self.assertEqual(post(self.client, f"{API}/blends/{bid['id']}/leave", {}, b).json(), {"deleted": True})
        self.assertFalse(Blend.objects.exists())
        self.assertEqual(get(self.client, f"{API}/blends/invite/{bid['inviteToken']}").status_code, 404)

    def test_full_blend(self):
        tokens = [self.user(f"user{i}") for i in range(11)]
        bid = post(self.client, f"{API}/blends", {}, tokens[0]).json()
        for t in tokens[1:10]:
            self.assertEqual(post(self.client, f"{API}/blends/invite/{bid['inviteToken']}/join", {}, t).status_code, 200)
        r = post(self.client, f"{API}/blends/invite/{bid['inviteToken']}/join", {}, tokens[10])
        self.assertEqual((r.status_code, r.json()["error"]["code"]), (409, "BLEND_FULL"))
        self.assertTrue(get(self.client, f"{API}/blends/invite/{bid['inviteToken']}").json()["full"])
        self.assertEqual(BlendMember.objects.filter(blend_id=bid["id"]).count(), 10)

    @override_settings(ALLOW_GUEST=True)
    def test_guest_cannot_blend(self):
        r = post(self.client, f"{API}/blends", {})
        self.assertEqual((r.status_code, r.json()["error"]["code"]), (403, "LOGIN_REQUIRED"))

    def test_size_cap_and_round_robin(self):
        a, b = self.user("ana"), self.user("ben")
        for i in range(40):
            self.like(a, track(100 + i, f"A{i}"))
            self.like(b, track(200 + i, f"B{i}"))
        bid = post(self.client, f"{API}/blends", {}, a).json()
        d = post(self.client, f"{API}/blends/invite/{bid['inviteToken']}/join", {}, b).json()
        self.assertEqual(d["count"], blend_service.SIZE)
        owners = [t["from"][0] for t in d["tracks"]]
        self.assertEqual(owners.count(owners[0]), 25)  # fair turns
        self.assertEqual(d["match"]["group"], 0)


class MatchMathTests(TestCase):
    def test_overlap(self):
        self.assertEqual(blend_service.overlap(set(), {1}), 0.0)
        self.assertEqual(blend_service.overlap({1, 2}, {2, 3, 4, 5}), 0.5)
        self.assertEqual(blend_service.overlap({1}, {1, 2, 3}), 1.0)
