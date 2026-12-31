"""/api/v1. Auth: `Authorization: Token <token>` from auth/signup or auth/login; without one, requests act as the
"guest" user when ALLOW_GUEST is on (local default), else 401. Endpoints that talk to YouTube answer
503 PIPELINE_DISABLED when YOUTUBE_PIPELINE is off (hosted server)."""

from django.http import JsonResponse
from django.urls import path

from .views import admin, auth, catalog, imports, library, lyrics, social, stream


def health(request):
    return JsonResponse({"status": "ok", "api": "v1"})


urlpatterns = [
    path("health", health),
    path("config", auth.config),
    path("admin/stats", admin.stats),
    path("auth/signup", auth.signup),
    path("auth/login", auth.login),
    path("auth/logout", auth.logout),
    path("auth/google", auth.google),
    path("auth/me", auth.me),
    path("auth/avatar", auth.set_avatar),
    path("auth/profile", auth.profile),
    path("auth/password", auth.password),
    path("auth/email", auth.set_email),
    path("auth/verify", auth.verify),
    path("auth/verify/resend", auth.verify_resend),
    path("auth/verify-code", auth.verify_code),
    path("me/preferences", social.preferences),
    path("me/taste", social.taste),
    path("me/app-icon", social.app_icon),
    path("import/spotify/parse", imports.spotify_parse),
    path("import/spotify/link", imports.spotify_link),
    path("library/import", imports.library_import),
    path("search", catalog.search),
    path("search/suggestions", catalog.suggestions),
    path("search/history", catalog.search_history),
    path("search/recent", catalog.search_recent),
    path("search/recent/<str:kind>/<path:item_id>", catalog.search_recent_item),
    path("home", catalog.home),
    path("browse/<str:browse_id>", catalog.browse),
    path("albums/<str:browse_id>", catalog.album),
    path("artists/<str:browse_id>", catalog.artist),
    path("playlists/<str:playlist_id>", catalog.playlist),
    path("songs/<str:video_id>", catalog.song),
    path("queue/<str:video_id>", catalog.queue),
    path("match", catalog.match),
    path("stream/<str:video_id>", stream.stream),
    path("stream/<str:video_id>/info", stream.stream_info),
    path("lyrics/<str:key>", lyrics.lyrics),
    path("sponsorblock/<str:video_id>", library.sponsor_segments),
    path("dislikes/<str:video_id>", library.dislikes),
    path("library/liked", library.liked),
    path("library/liked/<str:video_id>", library.liked_item),
    path("library/playlists", library.playlists),
    path("library/playlists/<int:pk>", library.playlist_detail),
    path("library/playlists/<int:pk>/order", library.playlist_order),
    path("library/playlists/<int:pk>/items", library.playlist_items),
    path("library/playlists/<int:pk>/items/<str:video_id>", library.playlist_items),
    path("library/playlists/<int:pk>/collaborators", library.playlist_collaborators),
    path("library/playlists/<int:pk>/collaborators/<str:username>", library.playlist_collaborators),
    path("library/saved", library.saved),
    path("library/saved/<str:kind>/<path:item_id>", library.saved_item),
    path("social/users", social.users),
    path("social/following", social.following),
    path("social/following/<str:username>", social.following),
    path("social/followers", social.followers),
    path("social/people/<str:username>", social.person),
    path("social/activity", social.activity),
    path("events/playback", library.playback_event),
    path("analytics/summary", library.analytics_summary),
    path("research/traces", library.research),
    path("accounts/youtube", library.youtube_account),
]

# share a playlist by link + Bone Blend (api/views/share.py)
from .views import share  # noqa: E402

urlpatterns += [
    path("library/playlists/<int:pk>/share", share.playlist_share),
    path("library/shares", share.snapshot_share),
    path("shared/<str:token>", share.shared),
    path("shared/<str:token>/save", share.shared_save),
    path("blends", share.blends),
    path("blends/<int:pk>", share.blend_detail),
    path("blends/<int:pk>/leave", share.blend_leave),
    path("blends/invite/<str:token>", share.blend_invite),
    path("blends/invite/<str:token>/join", share.blend_join),
]

# Jam: listen together in real time (api/views/jam.py, services/jam_service.py)
from .views import jam  # noqa: E402

urlpatterns += [
    path("jams", jam.jams),
    path("jams/time", jam.time_now),
    path("jams/<str:token>", jam.jam_detail),
    path("jams/<str:token>/join", jam.jam_join),
    path("jams/<str:token>/leave", jam.jam_leave),
    path("jams/<str:token>/end", jam.jam_end),
    path("jams/<str:token>/state", jam.jam_state),
    path("jams/<str:token>/queue", jam.jam_queue),
]

# admin panel (staff only) + bug reports / suggestions (api/views/admin.py, api/views/reports.py)
from .views import reports  # noqa: E402

urlpatterns += [
    path("admin/overview", admin.overview),
    path("admin/badge", admin.badge),
    path("admin/users", admin.users),
    path("admin/users/<int:pk>", admin.user_detail),
    path("admin/users/<int:pk>/verify", admin.user_verify),  # before <section>: the Verified toggle (POST)
    path("admin/users/<int:pk>/<str:section>", admin.user_section),
    path("admin/activity", admin.activity),
    path("admin/songs", admin.songs),
    path("admin/songs/<str:video_id>", admin.song_detail),
    path("admin/metric/<str:key>", admin.metric),
    path("admin/reports", admin.reports),
    path("admin/reports/<int:pk>", admin.report_detail),
    path("reports", reports.reports),
    path("reports/<int:pk>", reports.report_detail),
]

# Push notifications (api/views/push.py, services/push_service.py + push_triggers.py, docs/PUSH_SETUP.md)
from .views import push  # noqa: E402

urlpatterns += [
    path("me/devices", push.devices),
    path("me/notifications", push.notifications),
    path("admin/push", push.admin_stats),
    path("admin/push/test", push.admin_test),
    path("admin/push/broadcast", push.admin_broadcast),
    path("admin/push/search", push.admin_search),
    path("internal/push/run", push.internal_run),
]
