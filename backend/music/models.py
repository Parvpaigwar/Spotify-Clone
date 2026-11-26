import re

from django.db import models

ARTIST_SPLIT = re.compile(r",|&| x | and |feat\.?|ft\.", re.I)


class Song(models.Model):
    """A song the client knows about. Identified by the client's ID: "12" (local library) or "itunes:456"."""

    class Source(models.TextChoices):
        LOCAL = "local", "Local library"
        ITUNES = "itunes", "iTunes"

    external_id = models.CharField(max_length=100, unique=True)
    source = models.CharField(max_length=10, choices=Source.choices, default=Source.LOCAL)
    name = models.CharField(max_length=300)
    singer = models.CharField(max_length=300, blank=True)
    image = models.CharField(max_length=500, blank=True)
    audio_url = models.CharField(max_length=500, blank=True)
    genre = models.CharField(max_length=100, blank=True)
    mood = models.CharField(max_length=30, blank=True)
    duration_ms = models.PositiveIntegerField(null=True, blank=True)
    youtube_query = models.CharField(max_length=300, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["name"]

    def __str__(self):
        return f"{self.name} - {self.singer}" if self.singer else self.name

    @property
    def first_artist(self):
        """First credited artist, same rule as the client taste.js: "A, B & C" -> "A"."""
        return ARTIST_SPLIT.split(self.singer or "")[0].strip()
