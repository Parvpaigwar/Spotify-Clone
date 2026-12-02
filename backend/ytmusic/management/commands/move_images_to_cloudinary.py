"""Move uploaded pictures that are still stored as base64 data URLs in the database to Cloudinary.

    python manage.py move_images_to_cloudinary [--dry-run] [--batch 50]

Profile pictures (accounts.User.avatar) -> marrow/avatars/<user id>, playlist covers (ytmusic.LocalPlaylist.image)
-> marrow/covers/<user id>/<playlist id>; only the URL is written back. Idempotent: only values that still start
with "data:" are touched (skull paths and URLs are skipped), so it can be run again after a failure. Each row is
updated only if it still holds the value that was uploaded (a listener changing their picture meanwhile wins).
Not a Django migration on purpose: uploads need the network + secrets and must never block a deploy.
"""

from django.contrib.auth import get_user_model
from django.core.management.base import BaseCommand, CommandError

from common import media_store
from domain.interfaces import UpstreamError
from services.library_service import cover_prefix, data_url_bytes
from ytmusic.models import LocalPlaylist


class Command(BaseCommand):
    help = "Upload profile pictures / playlist covers stored as data URLs to Cloudinary and keep only the URL."

    def add_arguments(self, parser):
        parser.add_argument("--dry-run", action="store_true", help="Only count what would be moved.")
        parser.add_argument("--batch", type=int, default=50, help="Rows loaded per query (default 50).")

    def handle(self, *args, dry_run=False, batch=50, **opts):
        if not dry_run and not media_store.is_configured():
            raise CommandError("Cloudinary is not configured (CLOUDINARY_CLOUD_NAME / CLOUDINARY_API_KEY / CLOUDINARY_API_SECRET).")
        batch = max(1, batch)
        User = get_user_model()
        jobs = [
            ("avatars", User, "avatar", lambda row: ("marrow/avatars", str(row.pk))),
            ("covers", LocalPlaylist, "image", lambda row: (cover_prefix(row.user_id), str(row.pk))),
        ]
        total = {"moved": 0, "failed": 0, "skipped": 0}
        for label, model, field, place in jobs:
            counts = self._move(model, field, place, batch, dry_run)
            self.stdout.write(f"{label}: {counts['found']} data URLs, {counts['moved']} moved, "
                              f"{counts['failed']} failed, {counts['skipped']} changed meanwhile"
                              + (" (dry run)" if dry_run else ""))
            for k in total:
                total[k] += counts[k]
        if total["failed"]:
            self.stdout.write(self.style.WARNING(f"{total['failed']} failed: run the command again to retry them."))
        else:
            self.stdout.write(self.style.SUCCESS("Done."))

    def _move(self, model, field, place, batch, dry_run) -> dict:
        ids = list(model.objects.filter(**{f"{field}__startswith": "data:"}).order_by("pk").values_list("pk", flat=True))
        counts = {"found": len(ids), "moved": 0, "failed": 0, "skipped": 0}
        if dry_run:
            return counts
        for start in range(0, len(ids), batch):
            # load a batch at a time: each value can be ~550 KB of base64
            for row in model.objects.filter(pk__in=ids[start:start + batch]).order_by("pk"):
                old = getattr(row, field)
                raw = data_url_bytes(old) if old.startswith("data:") else None
                if raw is None:
                    counts["skipped" if not old.startswith("data:") else "failed"] += 1
                    continue
                folder, public_id = place(row)
                try:
                    url = media_store.upload_image(raw, folder, public_id)
                except UpstreamError as e:
                    counts["failed"] += 1
                    self.stderr.write(f"{model.__name__} {row.pk}: {e.message}")
                    continue
                if not url:
                    counts["failed"] += 1
                    continue
                # compare-and-set: only if the row still holds the picture that was uploaded
                if model.objects.filter(pk=row.pk, **{field: old}).update(**{field: url}):
                    counts["moved"] += 1
                else:
                    counts["skipped"] += 1
        return counts
