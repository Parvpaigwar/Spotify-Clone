"""Friends: follow other Marrow users and see what they played. The guest user can't follow and can't be followed."""

from datetime import timedelta

from django.contrib.auth import get_user_model
from django.db.models import Case, IntegerField, Value, When
from django.db.models.functions import Lower
from django.utils import timezone

from domain.interfaces import UpstreamError
from ytmusic.models import Follow, PlaybackEvent

from .auth_service import GUEST_USERNAME
from .library_service import liked_ids, song_json

SEARCH_LIMIT = 20
ACTIVITY_DAYS = 7
RECENT_PLAYS = 20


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
    return [{"username": u.username, "following": u.pk in mine} for u in rows]


def following(user) -> list[dict]:
    rows = Follow.objects.filter(follower=user, followee__is_active=True).select_related("followee").order_by("-created_at", "-id")
    return [{"username": f.followee.username, "since": f.created_at} for f in rows]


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
    return {"username": target.username, "since": f.created_at}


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
    return [{"username": e.user.username, "track": song_json(e.song, liked=e.song_id in mine), "playedAt": e.started_at}
            for e in rows]
