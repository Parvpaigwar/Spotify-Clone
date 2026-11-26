from django.db import transaction
from django.shortcuts import get_object_or_404
from rest_framework import status
from rest_framework.response import Response
from rest_framework.views import APIView

from .models import Song
from .serializers import SongInputSerializer, SongSerializer, upsert_song

MAX_BATCH = 500


class SongUpsertView(APIView):
    """POST one song object or a list of them; each is created or updated by its id."""

    def post(self, request):
        many = isinstance(request.data, list)
        if many and len(request.data) > MAX_BATCH:
            return Response({"detail": f"Send at most {MAX_BATCH} songs per request."}, status=400)
        serializer = SongInputSerializer(data=request.data, many=many)
        serializer.is_valid(raise_exception=True)
        with transaction.atomic():
            items = serializer.validated_data if many else [serializer.validated_data]
            songs = [upsert_song(item) for item in items]
        data = SongSerializer(songs, many=True).data
        return Response(data if many else data[0], status=status.HTTP_200_OK)


class SongDetailView(APIView):
    def get(self, request, external_id):
        return Response(SongSerializer(get_object_or_404(Song, external_id=external_id)).data)
