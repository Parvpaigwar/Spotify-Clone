from django.contrib import admin

from .models import Song


@admin.register(Song)
class SongAdmin(admin.ModelAdmin):
    list_display = ("external_id", "name", "singer", "source", "genre", "mood", "updated_at")
    list_filter = ("source", "mood")
    search_fields = ("external_id", "name", "singer", "genre")
