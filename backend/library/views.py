from django.db.models import Count, Max, Q
from django.shortcuts import get_object_or_404
from rest_framework import generics, status
from rest_framework.response import Response
from rest_framework.views import APIView

from music.models import Song
from music.serializers import SongSerializer

from .models import LikedSong, PlayEvent, Playlist, QueueState, UserSettings
from .serializers import (
    LikedSongSerializer,
    LikeSerializer,
    PlayEventSerializer,
    PlaylistSerializer,
    QueueStateSerializer,
    TasteEventSerializer,
    UserSettingsSerializer,
)
from .taste import record_taste, taste_profile


class LibrarySummaryView(APIView):
    """
    GET /api/library/?search=&sort=recent|alpha
    The "Your Library" panel: playlists (mine + shared), liked songs count, artists (from likes + history).
    """

    def get(self, request):
        user = request.user
        search = request.query_params.get("search", "").strip().lower()
        alpha = request.query_params.get("sort", "recent") == "alpha"

        playlists = Playlist.objects.filter(Q(owner=user) | Q(shares__user=user)).distinct().select_related("owner")
        if search:
            playlists = playlists.filter(name__icontains=search)
        playlists = playlists.order_by("name" if alpha else "-updated_at")

        # Artists: from liked songs and played songs, keyed by first credited artist.
        artists = {}

        def add(song, when, liked=False, plays=0):
            name = song.first_artist
            if not name:
                return
            entry = artists.setdefault(name.lower(), {"name": name, "image": song.image, "liked_songs": 0, "plays": 0, "last_at": when})
            entry["liked_songs"] += int(liked)
            entry["plays"] += plays
            if when > entry["last_at"]:
                entry["last_at"], entry["image"] = when, song.image or entry["image"]

        for like in LikedSong.objects.filter(user=user).select_related("song"):
            add(like.song, like.created_at, liked=True)
        played = list(PlayEvent.objects.filter(user=user, event=PlayEvent.Event.PLAY)
                      .values("song").annotate(last=Max("created_at"), plays=Count("id")))
        songs = Song.objects.in_bulk([row["song"] for row in played])
        for row in played:
            add(songs[row["song"]], row["last"], plays=row["plays"])

        artist_list = [a for a in artists.values() if not search or search in a["name"].lower()]
        artist_list.sort(key=(lambda a: a["name"].lower()) if alpha else (lambda a: a["last_at"]), reverse=not alpha)

        liked = LikedSong.objects.filter(user=user)
        return Response({
            "liked_songs": {"count": liked.count(), "last_liked_at": liked.aggregate(m=Max("created_at"))["m"]},
            "playlists": PlaylistSerializer(playlists, many=True, context={"request": request}).data,
            "artists": artist_list,
            "albums": [],  # the client has no album data yet
        })


# ----- liked songs -----

class LikedSongListView(generics.ListAPIView):
    """GET liked songs (newest first). POST {song: id-or-object} likes a song (+3 taste)."""

    serializer_class = LikedSongSerializer

    def get_queryset(self):
        return LikedSong.objects.filter(user=self.request.user).select_related("song")

    def post(self, request):
        serializer = LikeSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        song = serializer.validated_data["song"]
        like, created = LikedSong.objects.get_or_create(user=request.user, song=song)
        if created:
            record_taste(request.user, song, "like")
        return Response(LikedSongSerializer(like).data, status=status.HTTP_201_CREATED if created else status.HTTP_200_OK)


class LikedSongIdsView(APIView):
    """All liked song ids, newest first (for syncing the client's likedsongDataLS)."""

    def get(self, request):
        ids = LikedSong.objects.filter(user=request.user).values_list("song__external_id", flat=True)
        return Response({"ids": list(ids)})


class LikedSongDetailView(APIView):
    def get(self, request, song_id):
        liked = LikedSong.objects.filter(user=request.user, song__external_id=song_id).exists()
        return Response({"id": song_id, "liked": liked})

    def delete(self, request, song_id):
        like = get_object_or_404(LikedSong, user=request.user, song__external_id=song_id)
        like.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)


# ----- history & taste -----

class HistoryView(generics.ListAPIView):
    """Every play/finish/skip event, newest first. ?event=play to filter."""

    serializer_class = PlayEventSerializer

    def get_queryset(self):
        qs = PlayEvent.objects.filter(user=self.request.user).select_related("song")
        event = self.request.query_params.get("event")
        if event:
            qs = qs.filter(event=event)
        return qs


class RecentlyPlayedView(APIView):
    """Distinct songs, most recently played first. ?limit= (default 20, max 100)."""

    def get(self, request):
        try:
            limit = max(1, min(int(request.query_params.get("limit", 20)), 100))
        except ValueError:
            limit = 20
        rows = (PlayEvent.objects.filter(user=request.user, event=PlayEvent.Event.PLAY)
                .values("song").annotate(last=Max("created_at")).order_by("-last")[:limit])
        songs = Song.objects.in_bulk([row["song"] for row in rows])
        return Response([{"song": SongSerializer(songs[row["song"]]).data, "played_at": row["last"]} for row in rows])


class TasteView(APIView):
    def get(self, request):
        return Response(taste_profile(request.user))

    def delete(self, request):
        request.user.taste_scores.all().delete()
        return Response(status=status.HTTP_204_NO_CONTENT)


class TasteEventView(APIView):
    """
    POST {song, event: play|finish|skip, seconds?}
    Records the event in play history and updates taste: play +1, finish +2, skip (before 20s) -1.5.
    Likes are scored by the like endpoint (+3).
    """

    def post(self, request):
        serializer = TasteEventSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        event = PlayEvent.objects.create(user=request.user, song=data["song"], event=data["event"], seconds=data.get("seconds"))
        record_taste(request.user, data["song"], data["event"], data.get("seconds"))
        return Response({"event": PlayEventSerializer(event).data, "taste": taste_profile(request.user)}, status=201)


# ----- settings & queue -----

class SettingsView(generics.RetrieveUpdateAPIView):
    serializer_class = UserSettingsSerializer
    http_method_names = ["get", "patch", "head", "options"]

    def get_object(self):
        return UserSettings.objects.get_or_create(user=self.request.user)[0]


class QueueView(generics.RetrieveUpdateAPIView):
    """GET / PUT (replace) / PATCH the saved play queue."""

    serializer_class = QueueStateSerializer

    def get_object(self):
        return QueueState.objects.get_or_create(user=self.request.user)[0]

    def put(self, request, *args, **kwargs):
        # PUT replaces the whole queue: missing fields are reset.
        if not isinstance(request.data, dict):
            return Response({"detail": "Expected an object."}, status=400)
        data = {"song_ids": [], "position": -1, "up_next": [], **request.data}
        serializer = self.get_serializer(self.get_object(), data=data)
        serializer.is_valid(raise_exception=True)
        serializer.save()
        return Response(serializer.data)
