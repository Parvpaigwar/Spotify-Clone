import secrets

from django.conf import settings
from django.core.validators import MaxValueValidator
from django.db import models

from music.models import Song

User = settings.AUTH_USER_MODEL


def new_share_token():
    return secrets.token_urlsafe(16)


class Playlist(models.Model):
    owner = models.ForeignKey(User, on_delete=models.CASCADE, related_name="playlists")
    name = models.CharField(max_length=120)
    description = models.CharField(max_length=500, blank=True)
    cover = models.CharField(max_length=500, blank=True)
    is_public = models.BooleanField(default=False)
    is_collaborative = models.BooleanField(default=False)
    share_token = models.CharField(max_length=40, unique=True, default=new_share_token, editable=False)
    songs = models.ManyToManyField(Song, through="PlaylistSong", related_name="playlists")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["-updated_at"]

    def __str__(self):
        return self.name

    def regenerate_share_token(self):
        self.share_token = new_share_token()
        self.save(update_fields=["share_token", "updated_at"])


class PlaylistSong(models.Model):
    playlist = models.ForeignKey(Playlist, on_delete=models.CASCADE, related_name="items")
    song = models.ForeignKey(Song, on_delete=models.CASCADE, related_name="playlist_items")
    position = models.PositiveIntegerField(default=0)
    added_by = models.ForeignKey(User, on_delete=models.SET_NULL, null=True, blank=True, related_name="+")
    added_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["position", "id"]
        constraints = [models.UniqueConstraint(fields=["playlist", "song"], name="unique_playlist_song")]

    def __str__(self):
        return f"{self.playlist} #{self.position}: {self.song}"


class PlaylistShare(models.Model):
    """A playlist shared with a specific user. Editors (collaborators) can add/remove/reorder songs."""

    class Role(models.TextChoices):
        VIEWER = "viewer", "Viewer"
        EDITOR = "editor", "Editor"

    playlist = models.ForeignKey(Playlist, on_delete=models.CASCADE, related_name="shares")
    user = models.ForeignKey(User, on_delete=models.CASCADE, related_name="playlist_shares")
    role = models.CharField(max_length=10, choices=Role.choices, default=Role.VIEWER)
    shared_by = models.ForeignKey(User, on_delete=models.SET_NULL, null=True, blank=True, related_name="+")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["created_at"]
        constraints = [models.UniqueConstraint(fields=["playlist", "user"], name="unique_playlist_share")]

    def __str__(self):
        return f"{self.playlist} -> {self.user} ({self.role})"


class LikedSong(models.Model):
    user = models.ForeignKey(User, on_delete=models.CASCADE, related_name="liked_songs")
    song = models.ForeignKey(Song, on_delete=models.CASCADE, related_name="likes")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-created_at"]
        constraints = [models.UniqueConstraint(fields=["user", "song"], name="unique_like")]

    def __str__(self):
        return f"{self.user} likes {self.song}"


class PlayEvent(models.Model):
    class Event(models.TextChoices):
        PLAY = "play", "Play"
        FINISH = "finish", "Finished"
        SKIP = "skip", "Skipped"

    user = models.ForeignKey(User, on_delete=models.CASCADE, related_name="play_events")
    song = models.ForeignKey(Song, on_delete=models.CASCADE, related_name="play_events")
    event = models.CharField(max_length=10, choices=Event.choices, default=Event.PLAY)
    seconds = models.FloatField(null=True, blank=True, help_text="Playback position when the event happened")
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)

    class Meta:
        ordering = ["-created_at", "-id"]
        indexes = [models.Index(fields=["user", "-created_at"])]

    def __str__(self):
        return f"{self.user} {self.event} {self.song}"


class TasteScore(models.Model):
    class Kind(models.TextChoices):
        ARTIST = "artist", "Artist"
        GENRE = "genre", "Genre"

    user = models.ForeignKey(User, on_delete=models.CASCADE, related_name="taste_scores")
    kind = models.CharField(max_length=10, choices=Kind.choices)
    key = models.CharField(max_length=200)
    score = models.FloatField(default=0)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["-score"]
        constraints = [models.UniqueConstraint(fields=["user", "kind", "key"], name="unique_taste_key")]

    def __str__(self):
        return f"{self.user} {self.kind}:{self.key} = {self.score}"


class UserSettings(models.Model):
    class Repeat(models.TextChoices):
        OFF = "off", "Off"
        ALL = "all", "All"
        ONE = "one", "One"

    user = models.OneToOneField(User, on_delete=models.CASCADE, related_name="settings")
    shuffle = models.BooleanField(default=False)
    repeat_mode = models.CharField(max_length=3, choices=Repeat.choices, default=Repeat.OFF)
    volume = models.PositiveSmallIntegerField(default=80, validators=[MaxValueValidator(100)])
    share_activity = models.BooleanField(default=True, help_text="Show my listening in followers' Friend activity")
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        verbose_name_plural = "user settings"

    def __str__(self):
        return f"Settings for {self.user}"


class QueueState(models.Model):
    """The client's play queue: context queue (song_ids + position) and "Play next" picks (up_next)."""

    user = models.OneToOneField(User, on_delete=models.CASCADE, related_name="queue_state")
    song_ids = models.JSONField(default=list, blank=True)
    position = models.IntegerField(default=-1)
    up_next = models.JSONField(default=list, blank=True)
    updated_at = models.DateTimeField(auto_now=True)

    def __str__(self):
        return f"Queue for {self.user}"
