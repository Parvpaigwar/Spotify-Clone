from rest_framework import serializers

from accounts.models import User
from accounts.serializers import UserMiniSerializer
from music.serializers import SongRefField, SongSerializer

from .models import LikedSong, PlayEvent, Playlist, PlaylistShare, PlaylistSong, QueueState, UserSettings
from .permissions import OWNER, playlist_role


class PlaylistItemSerializer(serializers.ModelSerializer):
    song = SongSerializer(read_only=True)
    added_by = UserMiniSerializer(read_only=True)

    class Meta:
        model = PlaylistSong
        fields = ("position", "song", "added_by", "added_at")


class PlaylistSerializer(serializers.ModelSerializer):
    owner = UserMiniSerializer(read_only=True)
    my_role = serializers.SerializerMethodField()
    song_count = serializers.SerializerMethodField()
    cover_url = serializers.SerializerMethodField()
    share_token = serializers.SerializerMethodField()

    class Meta:
        model = Playlist
        fields = (
            "id", "name", "description", "cover", "cover_url", "is_public", "is_collaborative",
            "owner", "my_role", "song_count", "share_token", "created_at", "updated_at",
        )
        read_only_fields = ("id", "created_at", "updated_at")
        extra_kwargs = {"name": {"required": False}}

    def _user(self):
        request = self.context.get("request")
        return getattr(request, "user", None)

    def get_my_role(self, obj):
        return playlist_role(obj, self._user())

    def get_song_count(self, obj):
        return obj.items.count()

    def get_cover_url(self, obj):
        """The playlist's own cover, else the first song's image (like Spotify)."""
        if obj.cover:
            return obj.cover
        first = obj.items.select_related("song").first()
        return first.song.image if first else ""

    def get_share_token(self, obj):
        # Only the owner sees (and hands out) the share link token.
        return obj.share_token if self.get_my_role(obj) == OWNER else None

    def validate_name(self, value):
        value = value.strip()
        if not value:
            raise serializers.ValidationError("Name can't be empty.")
        return value


class PlaylistDetailSerializer(PlaylistSerializer):
    items = serializers.SerializerMethodField()

    class Meta(PlaylistSerializer.Meta):
        fields = PlaylistSerializer.Meta.fields + ("items",)

    def get_items(self, obj):
        items = obj.items.select_related("song", "added_by")
        return PlaylistItemSerializer(items, many=True, context=self.context).data


class PublicPlaylistSerializer(PlaylistDetailSerializer):
    """Read-only view for share links (no auth)."""

    class Meta(PlaylistDetailSerializer.Meta):
        fields = tuple(f for f in PlaylistDetailSerializer.Meta.fields if f not in ("share_token",))


class AddSongsSerializer(serializers.Serializer):
    song = SongRefField(required=False)
    songs = serializers.ListField(child=SongRefField(), required=False, max_length=500)
    position = serializers.IntegerField(min_value=0, required=False)

    def validate(self, attrs):
        songs = list(attrs.get("songs") or [])
        if "song" in attrs:
            songs.insert(0, attrs["song"])
        if not songs:
            raise serializers.ValidationError({"song": "Send `song` (id or object) or `songs` (a list)."})
        attrs["all_songs"] = songs
        return attrs


class ReorderSerializer(serializers.Serializer):
    song_ids = serializers.ListField(child=serializers.CharField(), required=False)
    song_id = serializers.CharField(required=False)
    to_position = serializers.IntegerField(min_value=0, required=False)

    def validate(self, attrs):
        if "song_ids" in attrs:
            return attrs
        if "song_id" in attrs and "to_position" in attrs:
            return attrs
        raise serializers.ValidationError("Send `song_ids` (the full new order) or `song_id` + `to_position`.")


class ShareSerializer(serializers.Serializer):
    user = serializers.CharField(help_text="Username or email")
    role = serializers.ChoiceField(choices=PlaylistShare.Role.choices, default=PlaylistShare.Role.VIEWER)

    def validate_user(self, value):
        value = value.strip()
        field = "email__iexact" if "@" in value else "username__iexact"
        user = User.objects.filter(**{field: value}, is_active=True).first()
        if user is None:
            raise serializers.ValidationError("No user with that username or email.")
        return user


class PlaylistShareSerializer(serializers.ModelSerializer):
    user = UserMiniSerializer(read_only=True)
    shared_by = UserMiniSerializer(read_only=True)

    class Meta:
        model = PlaylistShare
        fields = ("user", "role", "shared_by", "created_at")


class DuplicateSerializer(serializers.Serializer):
    name = serializers.CharField(max_length=120, required=False)


# ----- library -----

class LikedSongSerializer(serializers.ModelSerializer):
    song = SongSerializer(read_only=True)

    class Meta:
        model = LikedSong
        fields = ("song", "created_at")


class LikeSerializer(serializers.Serializer):
    song = SongRefField()


class PlayEventSerializer(serializers.ModelSerializer):
    song = SongSerializer(read_only=True)

    class Meta:
        model = PlayEvent
        fields = ("id", "song", "event", "seconds", "created_at")


class TasteEventSerializer(serializers.Serializer):
    song = SongRefField()
    event = serializers.ChoiceField(choices=PlayEvent.Event.choices)
    seconds = serializers.FloatField(min_value=0, required=False, allow_null=True)


class UserSettingsSerializer(serializers.ModelSerializer):
    class Meta:
        model = UserSettings
        fields = ("shuffle", "repeat_mode", "volume", "share_activity", "updated_at")
        read_only_fields = ("updated_at",)


MAX_QUEUE = 1000


class QueueStateSerializer(serializers.ModelSerializer):
    song_ids = serializers.ListField(child=serializers.CharField(max_length=100), max_length=MAX_QUEUE, required=False)
    up_next = serializers.ListField(child=serializers.CharField(max_length=100), max_length=200, required=False)
    position = serializers.IntegerField(min_value=-1, required=False)

    class Meta:
        model = QueueState
        fields = ("song_ids", "position", "up_next", "updated_at")
        read_only_fields = ("updated_at",)

    def validate(self, attrs):
        song_ids = attrs.get("song_ids", getattr(self.instance, "song_ids", []))
        position = attrs.get("position", getattr(self.instance, "position", -1))
        if position >= len(song_ids):
            raise serializers.ValidationError({"position": "Must be -1 or an index into song_ids."})
        if not song_ids:
            attrs["position"] = -1
        return attrs
