from django.db import transaction
from django.db.models import Max, Q
from django.shortcuts import get_object_or_404
from rest_framework import permissions, status, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import NotFound, PermissionDenied, ValidationError
from rest_framework.response import Response
from rest_framework.views import APIView

from accounts.models import User
from social.models import Notification, notify

from .models import Playlist, PlaylistShare, PlaylistSong
from .permissions import EDITOR, OWNER, can_edit_songs, can_view, playlist_role
from .serializers import (
    AddSongsSerializer,
    DuplicateSerializer,
    PlaylistDetailSerializer,
    PlaylistSerializer,
    PlaylistShareSerializer,
    PublicPlaylistSerializer,
    ReorderSerializer,
    ShareSerializer,
)


def renumber(playlist):
    """Positions back to 0..n-1 in current order."""
    items = list(playlist.items.order_by("position", "id"))
    changed = []
    for index, item in enumerate(items):
        if item.position != index:
            item.position = index
            changed.append(item)
    PlaylistSong.objects.bulk_update(changed, ["position"])
    return items


def move_to(playlist, item, to_position):
    items = [i for i in playlist.items.order_by("position", "id") if i.pk != item.pk]
    items.insert(min(to_position, len(items)), item)
    for index, current in enumerate(items):
        current.position = index
    PlaylistSong.objects.bulk_update(items, ["position"])


def copy_playlist(source, owner, name=None):
    copy = Playlist.objects.create(
        owner=owner,
        name=name or source.name,
        description=source.description,
        cover=source.cover,
    )
    PlaylistSong.objects.bulk_create(
        PlaylistSong(playlist=copy, song_id=item.song_id, position=index, added_by=owner)
        for index, item in enumerate(source.items.order_by("position", "id"))
    )
    return copy


class PlaylistViewSet(viewsets.ModelViewSet):
    """
    list:     my playlists + ones shared with me (?scope=mine|shared|all, ?search=)
    retrieve: any playlist I own, was shared with, or that is public (includes songs)
    update:   owner only (name, description, cover, is_public, is_collaborative)
    """

    lookup_value_regex = r"\d+"

    def get_serializer_class(self):
        return PlaylistSerializer if self.action == "list" else PlaylistDetailSerializer

    def get_queryset(self):
        user = self.request.user
        if self.action != "list":
            return Playlist.objects.all()
        scope = self.request.query_params.get("scope", "all")
        mine, shared = Q(owner=user), Q(shares__user=user)
        filters = {"mine": mine, "shared": shared}.get(scope, mine | shared)
        qs = Playlist.objects.filter(filters).distinct().select_related("owner")
        search = self.request.query_params.get("search", "").strip()
        if search:
            qs = qs.filter(name__icontains=search)
        return qs.order_by("name" if self.request.query_params.get("sort") == "alpha" else "-updated_at")

    def get_object(self):
        playlist = get_object_or_404(Playlist.objects.select_related("owner"), pk=self.kwargs["pk"])
        if not can_view(playlist, self.request.user):
            raise NotFound()  # don't reveal private playlists
        return playlist

    def _require(self, playlist, *roles):
        if playlist_role(playlist, self.request.user) not in roles:
            raise PermissionDenied("Only the owner can do that." if roles == (OWNER,) else "You can't change this playlist.")

    def perform_create(self, serializer):
        name = serializer.validated_data.get("name")
        if not name:
            name = f"My Playlist #{Playlist.objects.filter(owner=self.request.user).count() + 1}"
        serializer.save(owner=self.request.user, name=name)

    def perform_update(self, serializer):
        self._require(serializer.instance, OWNER)
        serializer.save()

    def perform_destroy(self, instance):
        self._require(instance, OWNER)
        instance.delete()

    # ----- songs -----

    @action(detail=True, methods=["post"], url_path="songs")
    def add_songs(self, request, pk=None):
        playlist = self.get_object()
        self._require(playlist, OWNER, EDITOR)
        serializer = AddSongsSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        songs = serializer.validated_data["all_songs"]
        position = serializer.validated_data.get("position")
        with transaction.atomic():
            existing = set(playlist.items.values_list("song_id", flat=True))
            next_pos = (playlist.items.aggregate(m=Max("position"))["m"] or -1) + 1
            added, skipped = [], []
            for song in songs:
                if song.pk in existing:
                    skipped.append(song.external_id)
                    continue
                existing.add(song.pk)
                item = PlaylistSong.objects.create(playlist=playlist, song=song, position=next_pos, added_by=request.user)
                next_pos += 1
                added.append(item)
            if added and position is not None:
                for offset, item in enumerate(added):
                    move_to(playlist, item, position + offset)
            if added:
                playlist.save(update_fields=["updated_at"])
                if request.user.pk != playlist.owner_id:
                    notify(playlist.owner, Notification.Kind.SONG_ADDED, actor=request.user, playlist=playlist)
        data = PlaylistDetailSerializer(playlist, context={"request": request}).data
        data["skipped"] = skipped
        return Response(data, status=status.HTTP_201_CREATED if added else status.HTTP_200_OK)

    @action(detail=True, methods=["delete"], url_path=r"songs/(?P<song_id>[^/]+)")
    def remove_song(self, request, pk=None, song_id=None):
        playlist = self.get_object()
        self._require(playlist, OWNER, EDITOR)
        with transaction.atomic():
            deleted, _ = playlist.items.filter(song__external_id=song_id).delete()
            if not deleted:
                raise NotFound("That song isn't in this playlist.")
            renumber(playlist)
            playlist.save(update_fields=["updated_at"])
        return Response(status=status.HTTP_204_NO_CONTENT)

    @action(detail=True, methods=["post"])
    def reorder(self, request, pk=None):
        playlist = self.get_object()
        self._require(playlist, OWNER, EDITOR)
        serializer = ReorderSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        with transaction.atomic():
            items = {item.song.external_id: item for item in playlist.items.select_related("song")}
            if "song_ids" in data:
                order = [str(i) for i in data["song_ids"]]
                if sorted(order) != sorted(items):
                    raise ValidationError({"song_ids": "Must list every song in the playlist exactly once."})
                for index, song_id in enumerate(order):
                    items[song_id].position = index
                PlaylistSong.objects.bulk_update(items.values(), ["position"])
            else:
                item = items.get(str(data["song_id"]))
                if item is None:
                    raise ValidationError({"song_id": "That song isn't in this playlist."})
                move_to(playlist, item, data["to_position"])
            playlist.save(update_fields=["updated_at"])
        return Response(PlaylistDetailSerializer(playlist, context={"request": request}).data)

    # ----- sharing -----

    @action(detail=True, methods=["post"], url_path="share-token")
    def regenerate_share_token(self, request, pk=None):
        """New share link token; the old link stops working."""
        playlist = self.get_object()
        self._require(playlist, OWNER)
        playlist.regenerate_share_token()
        return Response({"share_token": playlist.share_token})

    @action(detail=True, methods=["get"])
    def collaborators(self, request, pk=None):
        playlist = self.get_object()
        shares = playlist.shares.select_related("user", "shared_by")
        return Response({
            "owner": PlaylistSerializer(playlist, context={"request": request}).data["owner"],
            "shares": PlaylistShareSerializer(shares, many=True).data,
        })

    @action(detail=True, methods=["post"])
    def share(self, request, pk=None):
        """Share with a user as viewer or editor (collaborator). Re-sharing changes the role."""
        playlist = self.get_object()
        self._require(playlist, OWNER)
        serializer = ShareSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        target, role = serializer.validated_data["user"], serializer.validated_data["role"]
        if target.pk == playlist.owner_id:
            raise ValidationError({"user": "That's the owner."})
        share, created = PlaylistShare.objects.update_or_create(
            playlist=playlist, user=target, defaults={"role": role, "shared_by": request.user}
        )
        if created:
            notify(target, Notification.Kind.PLAYLIST_SHARED, actor=request.user, playlist=playlist)
        return Response(PlaylistShareSerializer(share).data, status=status.HTTP_201_CREATED if created else 200)

    @action(detail=True, methods=["delete"], url_path=r"share/(?P<username>[^/]+)")
    def unshare(self, request, pk=None, username=None):
        """Owner removes someone, or a user leaves a playlist shared with them."""
        playlist = self.get_object()
        target = get_object_or_404(User, username=username)
        if playlist_role(playlist, request.user) != OWNER and target.pk != request.user.pk:
            raise PermissionDenied("Only the owner can remove other people.")
        deleted, _ = PlaylistShare.objects.filter(playlist=playlist, user=target).delete()
        if not deleted:
            raise NotFound("Not shared with that user.")
        return Response(status=status.HTTP_204_NO_CONTENT)

    @action(detail=True, methods=["post"])
    def duplicate(self, request, pk=None):
        """Save a copy (private, owned by me) of any playlist I can see."""
        source = self.get_object()
        serializer = DuplicateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        with transaction.atomic():
            copy = copy_playlist(source, request.user, serializer.validated_data.get("name"))
        return Response(PlaylistDetailSerializer(copy, context={"request": request}).data, status=201)


class SharedPlaylistView(APIView):
    """GET /api/playlists/shared/<token>/ — anyone with the link, no login, read-only."""

    permission_classes = [permissions.AllowAny]

    def get(self, request, token):
        playlist = get_object_or_404(Playlist.objects.select_related("owner"), share_token=token)
        return Response(PublicPlaylistSerializer(playlist, context={"request": request}).data)


class SharedPlaylistSaveView(APIView):
    """POST /api/playlists/shared/<token>/save/ — copy a shared playlist into my library."""

    def post(self, request, token):
        source = get_object_or_404(Playlist, share_token=token)
        serializer = DuplicateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        with transaction.atomic():
            copy = copy_playlist(source, request.user, serializer.validated_data.get("name"))
        return Response(PlaylistDetailSerializer(copy, context={"request": request}).data, status=201)


class SharedPlaylistJoinView(APIView):
    """
    POST /api/playlists/shared/<token>/join/ — add a shared playlist to my library without copying.
    Collaborative playlists make me an editor; others a viewer.
    """

    def post(self, request, token):
        playlist = get_object_or_404(Playlist, share_token=token)
        if playlist.owner_id == request.user.pk:
            raise ValidationError({"detail": "This is your own playlist."})
        role = PlaylistShare.Role.EDITOR if playlist.is_collaborative else PlaylistShare.Role.VIEWER
        share, created = PlaylistShare.objects.get_or_create(playlist=playlist, user=request.user, defaults={"role": role})
        if not created and share.role != role and role == PlaylistShare.Role.EDITOR:
            share.role = role
            share.save(update_fields=["role"])
        if created and role == PlaylistShare.Role.EDITOR:
            notify(playlist.owner, Notification.Kind.COLLABORATOR_JOINED, actor=request.user, playlist=playlist)
        data = PlaylistDetailSerializer(playlist, context={"request": request}).data
        return Response(data, status=status.HTTP_201_CREATED if created else status.HTTP_200_OK)
