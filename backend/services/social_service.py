"""Friends: follow other Marrow users and see what they played. The guest user can't follow and can't be followed.

What another listener sees about a user (and nothing more; never the email): username, display name, picture,
whether they follow each other, the taste match (Bone Blend's pair score, services/blend_service.py), what they
played in the last few minutes ("Listening now", followers could already see plays in social/activity), and — only
between mutual friends — their top artists and the collaborative playlists both are in."""

from datetime import timedelta

from django.contrib.auth import get_user_model
from django.db.models import Case, IntegerField, Value, When
from django.db.models.functions import Lower
from django.utils import timezone

from domain.interfaces import UpstreamError
from ytmusic.models import Follow, LocalPlaylist, PlaybackEvent

from .auth_service import GUEST_USERNAME
from .library_service import liked_ids, person_json, playlist_json, song_json

SEARCH_LIMIT = 20
ACTIVITY_DAYS = 7
RECENT_PLAYS = 20
LISTENING_MIN = 10  # a play that started in the last 10 minutes = "Listening now"
FRIENDS_LIMIT = 200
TOP_ARTISTS_SHOWN = 6


def _bad(code: str, message: str, status: int = 400) -> UpstreamError:
    return UpstreamError(code, message, status=status, source="marrow")


def is_guest(user) -> bool:
    return user.username.lower() == GUEST_USERNAME


def _real_users():
    return get_user_model().objects.filter(is_active=True).exclude(username__iexact=GUEST_USERNAME)


def find_users(user, q: str) -> list[dict]:
    q = (q or "").strip()
    if not q:
        return []
    rows = (_real_users().exclude(pk=user.pk).filter(username__icontains=q)
            .annotate(rank=Case(When(username__iexact=q, then=Value(0)), When(username__istartswith=q, then=Value(1)),
                                default=Value(2), output_field=IntegerField()))
            .order_by("rank", Lower("username"))[:SEARCH_LIMIT])
    rows = list(rows)
    mine = set(Follow.objects.filter(follower=user, followee__in=rows).values_list("followee_id", flat=True))
    back = set(Follow.objects.filter(followee=user, follower__in=rows).values_list("follower_id", flat=True))
    return [{**person_json(u), "following": u.pk in mine, "followsYou": u.pk in back, "mutual": u.pk in mine and u.pk in back}
            for u in rows]


def _listening(user_ids) -> dict:
    """{user id: {"track", "playedAt"}} for plays that started in the last LISTENING_MIN minutes."""
    since = timezone.now() - timedelta(minutes=LISTENING_MIN)
    out = {}
    for e in (PlaybackEvent.objects.filter(user_id__in=list(user_ids), started_at__gte=since)
              .select_related("song", "song__album").order_by("-started_at", "-id")):
        out.setdefault(e.user_id, {"track": song_json(e.song), "playedAt": e.started_at})
    return out


def _matches(user, others) -> dict:
    """{user id: taste match 0..100 with `user`} (blend_service.pair_score)."""
    from . import blend_service
    others = list(others)
    if not others:
        return {}
    tastes, _ = blend_service._tastes([user, *others])
    me = tastes[0]
    return {t.user.id: blend_service.pair_score(me, t) for t in tastes[1:]}


def _people(user, users, since: dict | None = None) -> list[dict]:
    users = list(users)
    ids = [u.pk for u in users]
    mine = set(Follow.objects.filter(follower=user, followee_id__in=ids).values_list("followee_id", flat=True))
    back = set(Follow.objects.filter(followee=user, follower_id__in=ids).values_list("follower_id", flat=True))
    listening = _listening(ids)
    match = _matches(user, users)
    out = []
    for u in users:
        row = {**person_json(u), "following": u.pk in mine, "followsYou": u.pk in back,
               "mutual": u.pk in mine and u.pk in back, "match": match.get(u.pk), "listening": listening.get(u.pk)}
        if since is not None:
            row["since"] = since.get(u.pk)
        out.append(row)
    return out


def following(user) -> list[dict]:
    """People `user` follows, newest first, with picture, name, mutual flag, taste match and "Listening now"."""
    rows = list(Follow.objects.filter(follower=user, followee__is_active=True).select_related("followee")
                .order_by("-created_at", "-id")[:FRIENDS_LIMIT])
    return _people(user, [f.followee for f in rows], {f.followee_id: f.created_at for f in rows})


def followers(user) -> list[dict]:
    """People who follow `user` (follow them back to become mutual friends)."""
    rows = list(Follow.objects.filter(followee=user, follower__is_active=True).select_related("follower")
                .order_by("-created_at", "-id")[:FRIENDS_LIMIT])
    return _people(user, [f.follower for f in rows], {f.follower_id: f.created_at for f in rows})


def mutual_friends(user) -> list[dict]:
    """Mutual friends (both follow each other): the only people `user` can make playlists with."""
    back = Follow.objects.filter(followee=user).values_list("follower_id", flat=True)
    rows = (Follow.objects.filter(follower=user, followee_id__in=back, followee__is_active=True)
            .select_related("followee").order_by(Lower("followee__username")))
    return [person_json(f.followee) for f in rows]


def person(user, username: str) -> dict:
    """A listener's profile page as `user` sees it (social/people/<username>)."""
    target = _real_users().filter(username__iexact=(username or "").strip()).first() if username else None
    if target is None:
        raise _bad("USER_NOT_FOUND", "No Marrow user with that name", 404)
    row = _people(user, [target])[0]
    row["isMe"] = target.pk == user.pk
    row["followers"] = Follow.objects.filter(followee=target, follower__is_active=True).count()
    row["followingCount"] = Follow.objects.filter(follower=target, followee__is_active=True).count()
    row["topArtists"] = []
    row["playlists"] = []
    if row["mutual"] or row["isMe"]:
        from . import blend_service
        tastes, _ = blend_service._tastes([target])
        ranked = sorted(tastes[0].artist_points.items(), key=lambda kv: (-kv[1], kv[0]))[:TOP_ARTISTS_SHOWN]
        names = _artist_names(tastes[0])
        row["topArtists"] = [names.get(a, a) for a, _ in ranked]
        if not row["isMe"]:
            # collaborative playlists both are in (owned by either, the other one a collaborator; or both collaborators)
            from django.db.models import Q
            qs = (LocalPlaylist.objects.filter(collaborative=True)
                  .filter(Q(user=target) | Q(collaborators__user=target))
                  .filter(Q(user=user) | Q(collaborators__user=user)).distinct().select_related("user")
                  .order_by("-created_at", "-id"))
            row["playlists"] = [playlist_json(p, with_items=False, viewer=user) for p in qs[:20]]
    return row


def _artist_names(taste) -> dict:
    """lower-case artist key → the name as written on a song (for display)."""
    from ytmusic.models import Song
    out = {}
    for s in Song.objects.filter(video_id__in=list(taste.points)[:400]).only("artists"):
        for a in s.artists or []:
            if isinstance(a, dict) and (n := (a.get("name") or "").strip()):
                out.setdefault(n.lower(), n)
                break
    return out


def follow(user, username: str) -> dict:
    if is_guest(user):
        raise _bad("LOGIN_REQUIRED", "Log in to follow friends", 403)
    target = _real_users().filter(username__iexact=(username or "").strip()).first() if username else None
    if target is None:
        raise _bad("USER_NOT_FOUND", "No Marrow user with that name", 404)
    if target.pk == user.pk:
        raise _bad("BAD_REQUEST", "You can't follow yourself")
    f, created = Follow.objects.get_or_create(follower=user, followee=target)
    if created:
        from . import push_triggers  # push: "<name> followed you" (once per follower, services/push_triggers.py)
        push_triggers.on_follow(user, target)
    return {"username": target.username, "since": f.created_at, "mutual": Follow.objects.filter(follower=target, followee=user).exists()}


def unfollow(user, username: str) -> None:
    if is_guest(user):
        raise _bad("LOGIN_REQUIRED", "Log in to follow friends", 403)
    Follow.objects.filter(follower=user, followee__username__iexact=username).delete()


def activity(user) -> list[dict]:
    """Plays of the people `user` follows in the last 7 days: each friend's latest play, plus the 20 most recent
    plays among them; deduplicated, newest first."""
    friend_ids = list(Follow.objects.filter(follower=user, followee__is_active=True).values_list("followee_id", flat=True))
    if not friend_ids:
        return []
    events = PlaybackEvent.objects.filter(user_id__in=friend_ids, started_at__gte=timezone.now() - timedelta(days=ACTIVITY_DAYS))
    picked = {}
    for e in events.select_related("user", "song", "song__album").order_by("-started_at", "-id")[:RECENT_PLAYS]:
        picked[e.pk] = e
    latest_ids = []
    for fid in friend_ids:  # one query per friend; friends lists are small (no window functions on old SQLite)
        if (eid := events.filter(user_id=fid).order_by("-started_at", "-id").values_list("id", flat=True).first()) and eid not in picked:
            latest_ids.append(eid)
    if latest_ids:
        for e in PlaybackEvent.objects.filter(pk__in=latest_ids).select_related("user", "song", "song__album"):
            picked[e.pk] = e
    rows = sorted(picked.values(), key=lambda e: (e.started_at, e.pk), reverse=True)
    mine = liked_ids(user, [e.song_id for e in rows])
    return [{**person_json(e.user), "track": song_json(e.song, liked=e.song_id in mine), "playedAt": e.started_at}
            for e in rows]
