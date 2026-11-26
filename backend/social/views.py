from django.db.models import OuterRef, Subquery
from django.shortcuts import get_object_or_404
from rest_framework import generics, serializers, status
from rest_framework.response import Response
from rest_framework.views import APIView

from accounts.models import User
from accounts.serializers import UserMiniSerializer
from library.models import PlayEvent
from music.serializers import SongSerializer

from .models import Notification


class NotificationSerializer(serializers.ModelSerializer):
    actor = UserMiniSerializer(read_only=True)
    playlist = serializers.SerializerMethodField()

    class Meta:
        model = Notification
        fields = ("id", "kind", "message", "actor", "playlist", "read", "created_at")

    def get_playlist(self, obj):
        return {"id": obj.playlist_id, "name": obj.playlist.name} if obj.playlist else None


class NotificationListView(generics.ListAPIView):
    """What's new. ?unread=1 for unread only. Response includes unread_count."""

    serializer_class = NotificationSerializer

    def get_queryset(self):
        qs = Notification.objects.filter(recipient=self.request.user).select_related("actor", "playlist")
        if self.request.query_params.get("unread") in ("1", "true"):
            qs = qs.filter(read=False)
        return qs

    def list(self, request, *args, **kwargs):
        response = super().list(request, *args, **kwargs)
        response.data["unread_count"] = Notification.objects.filter(recipient=request.user, read=False).count()
        return response


class NotificationReadView(APIView):
    def post(self, request, pk):
        notification = get_object_or_404(Notification, pk=pk, recipient=request.user)
        if not notification.read:
            notification.read = True
            notification.save(update_fields=["read"])
        return Response(NotificationSerializer(notification).data)


class NotificationReadAllView(APIView):
    def post(self, request):
        updated = Notification.objects.filter(recipient=request.user, read=False).update(read=True)
        return Response({"marked_read": updated}, status=status.HTTP_200_OK)


class FriendActivityView(APIView):
    """The last thing each person I follow played (people who turned off share_activity are left out)."""

    def get(self, request):
        latest = PlayEvent.objects.filter(user=OuterRef("pk"), event=PlayEvent.Event.PLAY).order_by("-created_at", "-id")
        friends = (User.objects.filter(follower_set__follower=request.user, is_active=True)
                   .exclude(settings__share_activity=False)
                   .annotate(last_event_id=Subquery(latest.values("id")[:1]))
                   .filter(last_event_id__isnull=False))
        friends = {f.last_event_id: f for f in friends}
        events = PlayEvent.objects.filter(id__in=friends).select_related("song").order_by("-created_at")
        return Response([
            {"user": UserMiniSerializer(friends[e.id]).data, "song": SongSerializer(e.song).data, "played_at": e.created_at}
            for e in events
        ])
