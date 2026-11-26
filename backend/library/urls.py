from django.urls import include, path
from rest_framework.routers import DefaultRouter

from . import playlist_views, views

router = DefaultRouter(trailing_slash=True)
router.include_root_view = False
router.register("playlists", playlist_views.PlaylistViewSet, basename="playlist")

urlpatterns = [
    # Share links (before the router so "shared" is never read as a playlist id)
    path("playlists/shared/<str:token>/", playlist_views.SharedPlaylistView.as_view(), name="playlist-shared"),
    path("playlists/shared/<str:token>/save/", playlist_views.SharedPlaylistSaveView.as_view(), name="playlist-shared-save"),
    path("playlists/shared/<str:token>/join/", playlist_views.SharedPlaylistJoinView.as_view(), name="playlist-shared-join"),
    path("", include(router.urls)),
    path("library/", views.LibrarySummaryView.as_view(), name="library"),
    path("library/liked/", views.LikedSongListView.as_view(), name="liked-list"),
    path("library/liked/ids/", views.LikedSongIdsView.as_view(), name="liked-ids"),
    path("library/liked/<str:song_id>/", views.LikedSongDetailView.as_view(), name="liked-detail"),
    path("library/history/", views.HistoryView.as_view(), name="history"),
    path("library/history/recent/", views.RecentlyPlayedView.as_view(), name="history-recent"),
    path("library/taste/", views.TasteView.as_view(), name="taste"),
    path("library/taste/events/", views.TasteEventView.as_view(), name="taste-event"),
    path("library/settings/", views.SettingsView.as_view(), name="settings"),
    path("library/queue/", views.QueueView.as_view(), name="queue"),
]
