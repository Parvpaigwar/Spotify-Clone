"""Taste scores, same points as the client's taste.js: play +1, finish +2, like +3, skip in the first 20s -1.5."""

from django.db import transaction

from .models import TasteScore

POINTS = {"play": 1.0, "finish": 2.0, "like": 3.0, "skip": -1.5}
SKIP_WINDOW_SECONDS = 20


def record_taste(user, song, event, seconds=None):
    points = POINTS.get(event)
    if not points:
        return
    if event == "skip" and seconds is not None and seconds >= SKIP_WINDOW_SECONDS:
        return  # a late skip says nothing about taste
    keys = [(TasteScore.Kind.ARTIST, song.first_artist), (TasteScore.Kind.GENRE, (song.genre or "").strip())]
    with transaction.atomic():
        for kind, key in keys:
            if not key:
                continue
            row = TasteScore.objects.select_for_update().filter(user=user, kind=kind, key=key[:200]).first()
            score = round(((row.score if row else 0) + points) * 10) / 10
            if score <= 0:
                if row:
                    row.delete()
            elif row:
                row.score = score
                row.save(update_fields=["score", "updated_at"])
            else:
                TasteScore.objects.create(user=user, kind=kind, key=key[:200], score=score)


def taste_profile(user):
    """{"artists": {name: score}, "genres": {name: score}}, highest first (the client's tasteLS shape)."""
    profile = {"artists": {}, "genres": {}}
    for row in TasteScore.objects.filter(user=user).order_by("-score", "key"):
        profile["artists" if row.kind == TasteScore.Kind.ARTIST else "genres"][row.key] = row.score
    return profile
