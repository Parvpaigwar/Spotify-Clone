"""Per-user data, step 2: everything recorded before accounts existed belongs to the "guest" user,
and the old shared `Song.liked` flag becomes that user's LikedSong rows."""

from django.conf import settings
from django.contrib.auth.hashers import make_password
from django.db import migrations
from django.utils import timezone

GUEST_USERNAME = "guest"
GUEST_EMAIL = "guest@guest.marrow.invalid"  # same as services.auth_service.GUEST_EMAIL


def forwards(apps, schema_editor):
    app_label, model_name = settings.AUTH_USER_MODEL.split(".")
    User = apps.get_model(app_label, model_name)
    Song = apps.get_model("ytmusic", "Song")
    LikedSong = apps.get_model("ytmusic", "LikedSong")

    personal = [apps.get_model("ytmusic", m) for m in ("LocalPlaylist", "PlaybackEvent", "SearchHistory", "ProviderAccount")]
    has_rows = any(M.objects.filter(user__isnull=True).exists() for M in personal) or Song.objects.filter(liked=True).exists()
    if not has_rows:
        return  # fresh database: the guest user is created on first use (if ALLOW_GUEST is on)

    guest = User.objects.filter(username__iexact=GUEST_USERNAME).first()
    if guest is None:
        guest = User.objects.create(username=GUEST_USERNAME, email=GUEST_EMAIL, password=make_password(None))
    for M in personal:
        M.objects.filter(user__isnull=True).update(user=guest)

    for song in Song.objects.filter(liked=True):
        like, _ = LikedSong.objects.get_or_create(user=guest, song=song)
        # auto_now_add set "now"; keep the original like time
        LikedSong.objects.filter(pk=like.pk).update(liked_at=song.liked_at or timezone.now())


def backwards(apps, schema_editor):
    Song = apps.get_model("ytmusic", "Song")
    LikedSong = apps.get_model("ytmusic", "LikedSong")
    for like in LikedSong.objects.all():
        Song.objects.filter(pk=like.song_id).update(liked=True, liked_at=like.liked_at)


class Migration(migrations.Migration):
    dependencies = [
        ("ytmusic", "0002_users_tokens_likes"),
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
    ]

    operations = [migrations.RunPython(forwards, backwards)]
