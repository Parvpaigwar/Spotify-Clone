from django.contrib import admin

from . import models


@admin.register(models.Song)
class SongAdmin(admin.ModelAdmin):
    list_display = ("video_id", "title", "duration_s", "video_type")
    search_fields = ("title", "video_id")
    list_filter = ("video_type",)


@admin.register(models.ResearchTrace)
class ResearchTraceAdmin(admin.ModelAdmin):
    list_display = ("at", "stage", "provider", "result", "latency_ms", "video_id")
    list_filter = ("stage", "provider", "result")


@admin.register(models.ProviderAccount)
class ProviderAccountAdmin(admin.ModelAdmin):
    list_display = ("user", "provider", "display_name", "created_at")
    exclude = ("secret_encrypted",)  # never show the cookie


@admin.register(models.AuthToken)
class AuthTokenAdmin(admin.ModelAdmin):
    list_display = ("user", "created_at", "last_used_at", "user_agent")
    exclude = ("key_hash",)


for m in (models.LikedSong, models.Artist, models.Album, models.StreamFormatRecord, models.LyricsCache, models.DeletedLyrics,
          models.LocalPlaylist, models.LocalPlaylistItem, models.PlaybackEvent, models.SearchHistory):
    admin.site.register(m)


@admin.register(models.UserPreferences)
class UserPreferencesAdmin(admin.ModelAdmin):
    list_display = ("user", "updated_at")


@admin.register(models.SavedItem)
class SavedItemAdmin(admin.ModelAdmin):
    list_display = ("user", "kind", "item_id", "title", "saved_at")
    list_filter = ("kind",)
    search_fields = ("title", "item_id")


@admin.register(models.Follow)
class FollowAdmin(admin.ModelAdmin):
    list_display = ("follower", "followee", "created_at")
