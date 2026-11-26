from django.contrib import admin

from .models import LikedSong, PlayEvent, Playlist, PlaylistShare, PlaylistSong, QueueState, TasteScore, UserSettings


class PlaylistSongInline(admin.TabularInline):
    model = PlaylistSong
    extra = 0
    raw_id_fields = ("song", "added_by")


class PlaylistShareInline(admin.TabularInline):
    model = PlaylistShare
    extra = 0
    raw_id_fields = ("user", "shared_by")


@admin.register(Playlist)
class PlaylistAdmin(admin.ModelAdmin):
    list_display = ("name", "owner", "is_public", "is_collaborative", "updated_at")
    list_filter = ("is_public", "is_collaborative")
    search_fields = ("name", "owner__username")
    readonly_fields = ("share_token", "created_at", "updated_at")
    raw_id_fields = ("owner",)
    inlines = [PlaylistSongInline, PlaylistShareInline]


@admin.register(PlaylistSong)
class PlaylistSongAdmin(admin.ModelAdmin):
    list_display = ("playlist", "position", "song", "added_by", "added_at")
    raw_id_fields = ("playlist", "song", "added_by")


@admin.register(PlaylistShare)
class PlaylistShareAdmin(admin.ModelAdmin):
    list_display = ("playlist", "user", "role", "created_at")
    list_filter = ("role",)
    raw_id_fields = ("playlist", "user", "shared_by")


@admin.register(LikedSong)
class LikedSongAdmin(admin.ModelAdmin):
    list_display = ("user", "song", "created_at")
    raw_id_fields = ("user", "song")


@admin.register(PlayEvent)
class PlayEventAdmin(admin.ModelAdmin):
    list_display = ("user", "song", "event", "seconds", "created_at")
    list_filter = ("event",)
    raw_id_fields = ("user", "song")


@admin.register(TasteScore)
class TasteScoreAdmin(admin.ModelAdmin):
    list_display = ("user", "kind", "key", "score", "updated_at")
    list_filter = ("kind",)
    search_fields = ("key", "user__username")


@admin.register(UserSettings)
class UserSettingsAdmin(admin.ModelAdmin):
    list_display = ("user", "shuffle", "repeat_mode", "volume", "share_activity")


@admin.register(QueueState)
class QueueStateAdmin(admin.ModelAdmin):
    list_display = ("user", "position", "updated_at")
