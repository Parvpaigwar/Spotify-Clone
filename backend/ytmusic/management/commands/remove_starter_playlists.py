"""Delete the 3 system-made starter playlists (Graveyard Shift / Bone Lounge / Skeleton Party) from every account.

    python manage.py remove_starter_playlists [--dry-run]

Until 2026-12-02 verifying an email (code, link or "Continue with Google") created them once per user; the developer
removed that and asked to delete the existing ones, all of them, changed or not (user decision 2026-12-02).

Which rows: every ytmusic.LocalPlaylist with a `starter_key` (set by the old services/starter_playlists.py), plus,
for rows made before that column existed, a playlist whose user has `starter_playlists_at` set, whose title is one
of the 3 starter titles and that was created within 10 minutes of `starter_playlists_at` (the old code made them in
the same transaction). The report says per user which ones the listener had changed (renamed, new cover, songs
added / removed / reordered), only for information: they are deleted too.
Idempotent: a second run finds nothing. Covers: starters had skull paths, so nothing is uploaded; any uploaded
cover is still released through library_service.delete_playlist (Cloudinary, only the owner's own uploads).
Not a migration on purpose: run it once on Fly after the deploy (`./fly.sh ssh console -C "python manage.py
remove_starter_playlists --dry-run"`, then without --dry-run).
"""

from collections import defaultdict
from datetime import timedelta

from django.core.management.base import BaseCommand
from django.db import transaction

from services.library_service import delete_playlist
from ytmusic.models import LocalPlaylist

# What the old common/default_playlists.json created (key -> title, cover, songs in order), to tell changed ones.
ORIGINAL = {
    "graveyard-shift": ("Graveyard Shift", "/theme/pinkskull.png",
                        ["local:25", "local:30", "local:28", "local:27", "local:12", "local:1"]),
    "bone-lounge": ("Bone Lounge", "/theme/walkman.png",
                    ["local:6", "local:13", "local:21", "local:20", "local:10", "local:15"]),
    "skeleton-party": ("Skeleton Party", "/theme/boombox.png",
                       ["local:8", "local:7", "local:16", "local:18", "local:3", "local:26"]),
}
BY_TITLE = {title: key for key, (title, _, _) in ORIGINAL.items()}
WINDOW = timedelta(minutes=10)


def starter_playlists():
    """-> [(playlist, key)] of every starter playlist still in the database."""
    found = {p.pk: (p, p.starter_key) for p in LocalPlaylist.objects.exclude(starter_key="").select_related("user")}
    legacy = (LocalPlaylist.objects.filter(starter_key="", title__in=list(BY_TITLE), user__starter_playlists_at__isnull=False)
              .select_related("user"))
    for p in legacy:
        given = p.user.starter_playlists_at
        if given and abs(p.created_at - given) <= WINDOW:
            found.setdefault(p.pk, (p, BY_TITLE[p.title]))
    return sorted(found.values(), key=lambda t: (t[0].user_id, t[0].pk))


def changes(p: LocalPlaylist, key: str) -> list[str]:
    """What the listener changed compared with what Marrow made (information only)."""
    title, image, songs = ORIGINAL.get(key, (None, None, None))
    if title is None:
        return ["unknown starter key"]
    out = []
    if p.title != title:
        out.append(f"renamed to {p.title!r}")
    if p.image != image:
        out.append("new cover")
    now = list(p.items.order_by("position").values_list("song_id", flat=True))
    added = [s for s in now if s not in songs]
    removed = [s for s in songs if s not in now]
    if added:
        out.append(f"{len(added)} song{'s' if len(added) != 1 else ''} added")
    if removed:
        out.append(f"{len(removed)} song{'s' if len(removed) != 1 else ''} removed")
    if not added and not removed and now != songs:
        out.append("reordered")
    return out


class Command(BaseCommand):
    help = "Delete the starter playlists (Graveyard Shift / Bone Lounge / Skeleton Party) the app used to create."

    def add_arguments(self, parser):
        parser.add_argument("--dry-run", action="store_true", help="Only report what would be deleted.")

    def handle(self, *args, dry_run=False, **opts):
        rows = starter_playlists()
        per_user = defaultdict(list)
        for p, key in rows:
            per_user[p.user_id].append((p, key, changes(p, key)))
        verb = "would delete" if dry_run else "deleted"
        changed_total = 0
        for user_id, items in per_user.items():
            user = items[0][0].user
            changed = [(p, c) for p, _, c in items if c]
            changed_total += len(changed)
            self.stdout.write(f"user {user_id} ({user.username}): {verb} {len(items)} starter playlist"
                              f"{'s' if len(items) != 1 else ''}, {len(changed)} changed by the listener")
            for p, key, c in items:
                note = "; ".join(c) if c else "unchanged"
                self.stdout.write(f"    #{p.pk} {p.title!r} [{key}] {p.items.count()} songs: {note}")
        if not dry_run:
            with transaction.atomic():
                for p, _ in rows:
                    delete_playlist(p)  # also releases an uploaded cover (starters have skull paths: nothing)
        self.stdout.write(self.style.SUCCESS(
            f"{'Dry run: ' if dry_run else ''}{len(rows)} starter playlist{'s' if len(rows) != 1 else ''} of "
            f"{len(per_user)} user{'s' if len(per_user) != 1 else ''} {'would be deleted' if dry_run else 'deleted'} ({changed_total} changed by their listener)."))
