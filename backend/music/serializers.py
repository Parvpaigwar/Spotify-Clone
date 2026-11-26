import re

from rest_framework import serializers

from .models import Song

LOCAL_ID = re.compile(r"^\d+$")
ITUNES_ID = re.compile(r"^itunes:\d+$")

# Accept the client's own shapes: api/*.json ({id, name, singer, image, song}) and
# localStorage songsLS ({id, songName, songSinger, songImage, songAudio, youtubeQuery, duration}).
ALIASES = {
    "id": "external_id",
    "songName": "name",
    "songSinger": "singer",
    "songImage": "image",
    "song": "audio_url",
    "songAudio": "audio_url",
    "youtubeQuery": "youtube_query",
    "durationMs": "duration_ms",
}
UPDATABLE = ("name", "singer", "image", "audio_url", "genre", "mood", "duration_ms", "youtube_query")


class SongSerializer(serializers.ModelSerializer):
    """Output shape. `id` is the client's song ID ("12" or "itunes:456")."""

    id = serializers.CharField(source="external_id", read_only=True)

    class Meta:
        model = Song
        fields = ("id", "source", "name", "singer", "image", "audio_url", "genre", "mood", "duration_ms", "youtube_query")
        read_only_fields = fields


class SongInputSerializer(serializers.Serializer):
    external_id = serializers.CharField(max_length=100)
    name = serializers.CharField(max_length=300, required=False)
    singer = serializers.CharField(max_length=300, required=False, allow_blank=True)
    image = serializers.CharField(max_length=500, required=False, allow_blank=True)
    audio_url = serializers.CharField(max_length=500, required=False, allow_blank=True)
    genre = serializers.CharField(max_length=100, required=False, allow_blank=True)
    mood = serializers.CharField(max_length=30, required=False, allow_blank=True)
    duration_ms = serializers.IntegerField(min_value=0, required=False, allow_null=True)
    youtube_query = serializers.CharField(max_length=300, required=False, allow_blank=True)

    def to_internal_value(self, data):
        if not isinstance(data, dict):
            raise serializers.ValidationError("Expected a song object.")
        data = {ALIASES.get(key, key): value for key, value in data.items()}
        # songsLS stores the length in seconds as `duration`
        if data.get("duration_ms") in (None, "") and data.get("duration") not in (None, ""):
            try:
                data["duration_ms"] = round(float(data["duration"]) * 1000)
            except (TypeError, ValueError):
                raise serializers.ValidationError({"duration": "Must be a number of seconds."})
        data.pop("duration", None)
        return super().to_internal_value(data)

    def validate_external_id(self, value):
        value = value.strip()
        if not (LOCAL_ID.match(value) or ITUNES_ID.match(value)):
            raise serializers.ValidationError('Song id must be a number or "itunes:<trackId>".')
        return value

    def save(self, **kwargs):
        return upsert_song(self.validated_data)


def upsert_song(data):
    """Create or update a Song by external_id. New songs need a name; existing ones keep omitted fields."""
    external_id = data["external_id"]
    fields = {key: data[key] for key in UPDATABLE if key in data}
    song = Song.objects.filter(external_id=external_id).first()
    if song is None:
        if not fields.get("name"):
            raise serializers.ValidationError({"name": f"Song {external_id} is new, so its name is required."})
        source = Song.Source.ITUNES if external_id.startswith("itunes:") else Song.Source.LOCAL
        return Song.objects.create(external_id=external_id, source=source, **fields)
    changed = [key for key, value in fields.items() if getattr(song, key) != value]
    if changed:
        for key in changed:
            setattr(song, key, fields[key])
        song.save(update_fields=[*changed, "updated_at"])
    return song


def resolve_song(value):
    """A song reference from the client: a full song object (upserted) or just its id (must exist)."""
    if isinstance(value, dict):
        serializer = SongInputSerializer(data=value)
        serializer.is_valid(raise_exception=True)
        return serializer.save()
    if isinstance(value, bool) or not isinstance(value, (str, int)):
        raise serializers.ValidationError("Expected a song id or a song object.")
    song = Song.objects.filter(external_id=str(value).strip()).first()
    if song is None:
        raise serializers.ValidationError(f"Unknown song {value!r}; send the full song object instead of its id.")
    return song


class SongRefField(serializers.Field):
    """Writable field that accepts a song id or a song object and returns a Song."""

    def to_internal_value(self, data):
        return resolve_song(data)

    def to_representation(self, value):
        return SongSerializer(value).data
