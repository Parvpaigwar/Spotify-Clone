"""Per-user data, step 1: Marrow login tokens, per-user likes, and nullable `user` columns on personal tables."""

import django.db.models.deletion
from django.conf import settings
from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [
        ("ytmusic", "0001_initial"),
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
    ]

    operations = [
        migrations.CreateModel(
            name="AuthToken",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("key_hash", models.CharField(max_length=64, unique=True)),
                ("created_at", models.DateTimeField(auto_now_add=True)),
                ("last_used_at", models.DateTimeField(blank=True, null=True)),
                ("user_agent", models.CharField(blank=True, max_length=200)),
                ("user", models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name="marrow_tokens", to=settings.AUTH_USER_MODEL)),
            ],
        ),
        migrations.CreateModel(
            name="LikedSong",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("liked_at", models.DateTimeField(auto_now_add=True, db_index=True)),
                ("song", models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name="likes", to="ytmusic.song")),
                ("user", models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name="ytm_likes", to=settings.AUTH_USER_MODEL)),
            ],
            options={"constraints": [models.UniqueConstraint(fields=("user", "song"), name="unique_like_per_user")]},
        ),
        migrations.AddField(
            model_name="localplaylist",
            name="user",
            field=models.ForeignKey(null=True, on_delete=django.db.models.deletion.CASCADE, related_name="ytm_playlists", to=settings.AUTH_USER_MODEL),
        ),
        migrations.AddField(
            model_name="playbackevent",
            name="user",
            field=models.ForeignKey(null=True, on_delete=django.db.models.deletion.CASCADE, related_name="ytm_playback_events", to=settings.AUTH_USER_MODEL),
        ),
        migrations.AddField(
            model_name="searchhistory",
            name="user",
            field=models.ForeignKey(null=True, on_delete=django.db.models.deletion.CASCADE, related_name="ytm_search_history", to=settings.AUTH_USER_MODEL),
        ),
        migrations.AddField(
            model_name="provideraccount",
            name="user",
            field=models.ForeignKey(null=True, on_delete=django.db.models.deletion.CASCADE, related_name="provider_accounts", to=settings.AUTH_USER_MODEL),
        ),
        migrations.AlterField(
            model_name="provideraccount",
            name="provider",
            field=models.CharField(max_length=24),
        ),
    ]
