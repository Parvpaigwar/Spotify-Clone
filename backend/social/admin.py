from django.contrib import admin

from .models import Notification


@admin.register(Notification)
class NotificationAdmin(admin.ModelAdmin):
    list_display = ("recipient", "kind", "actor", "playlist", "read", "created_at")
    list_filter = ("kind", "read")
    raw_id_fields = ("recipient", "actor", "playlist")
