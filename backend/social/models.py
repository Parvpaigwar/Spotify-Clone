from django.conf import settings
from django.db import models


class Notification(models.Model):
    """'What's new' items, e.g. "X shared a playlist with you", "X followed you"."""

    class Kind(models.TextChoices):
        PLAYLIST_SHARED = "playlist_shared", "Playlist shared"
        FOLLOWED = "followed", "Followed you"
        COLLABORATOR_JOINED = "collaborator_joined", "Joined your playlist"
        SONG_ADDED = "song_added", "Added a song to your playlist"

    recipient = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="notifications")
    actor = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE, null=True, blank=True, related_name="+"
    )
    kind = models.CharField(max_length=30, choices=Kind.choices)
    playlist = models.ForeignKey("library.Playlist", on_delete=models.CASCADE, null=True, blank=True, related_name="+")
    read = models.BooleanField(default=False)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-created_at", "-id"]
        indexes = [models.Index(fields=["recipient", "read", "-created_at"])]

    def __str__(self):
        return f"{self.kind} for {self.recipient}"

    @property
    def message(self):
        actor = self.actor.name if self.actor else "Someone"
        playlist = f'"{self.playlist.name}"' if self.playlist else "a playlist"
        return {
            self.Kind.PLAYLIST_SHARED: f"{actor} shared {playlist} with you",
            self.Kind.FOLLOWED: f"{actor} followed you",
            self.Kind.COLLABORATOR_JOINED: f"{actor} joined {playlist}",
            self.Kind.SONG_ADDED: f"{actor} added a song to {playlist}",
        }.get(self.kind, "")


def notify(recipient, kind, actor=None, playlist=None):
    """Create a notification unless the user would be notifying themselves."""
    if actor is not None and actor.pk == recipient.pk:
        return None
    return Notification.objects.create(recipient=recipient, actor=actor, kind=kind, playlist=playlist)
