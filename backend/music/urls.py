from django.urls import path

from . import views

urlpatterns = [
    path("songs/", views.SongUpsertView.as_view(), name="song-upsert"),
    path("songs/<str:external_id>/", views.SongDetailView.as_view(), name="song-detail"),
]
