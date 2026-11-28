"""Per-user data, step 3: `user` is required, likes live only in LikedSong."""

import django.db.models.deletion
from django.conf import settings
from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [
        ("ytmusic", "0003_assign_rows_to_guest"),
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
    ]

    operations = [
        migrations.RemoveField(model_name="song", name="liked"),
        migrations.RemoveField(model_name="song", name="liked_at"),
        migrations.AlterField(
            model_name="localplaylist",
            name="user",
            field=models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name="ytm_playlists", to=settings.AUTH_USER_MODEL),
        ),
        migrations.AlterField(
            model_name="playbackevent",
            name="user",
            field=models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name="ytm_playback_events", to=settings.AUTH_USER_MODEL),
        ),
        migrations.AlterField(
            model_name="searchhistory",
            name="user",
            field=models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name="ytm_search_history", to=settings.AUTH_USER_MODEL),
        ),
        migrations.AlterField(
            model_name="provideraccount",
            name="user",
            field=models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name="provider_accounts", to=settings.AUTH_USER_MODEL),
        ),
        migrations.AddConstraint(
            model_name="provideraccount",
            constraint=models.UniqueConstraint(fields=("user", "provider"), name="one_provider_account_per_user"),
        ),
    ]
