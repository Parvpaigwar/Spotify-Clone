"""The 3 bone-style starter playlists ("Graveyard Shift", "Bone Lounge", "Skeleton Party") a Marrow user gets ONCE,
when their email is verified. Defined in common/default_playlists.json: skull covers from common/skulls.py and
Marrow's own local songs ("local:<n>", no network needed). They are normal playlists afterwards (rename, reorder,
add / remove songs, delete); `LocalPlaylist.starter_key` only marks where they came from."""

import json
from functools import lru_cache
from pathlib import Path

from django.contrib.auth import get_user_model
from django.db import transaction
from django.utils import timezone

from common.skulls import SKULL_SET
from ytmusic.models import LocalPlaylist

from . import library_service

DATA = Path(__file__).resolve().parent.parent / "common" / "default_playlists.json"


@lru_cache(maxsize=1)
def definitions() -> list[dict]:
    playlists = json.loads(DATA.read_text(encoding="utf-8"))["playlists"]
    for p in playlists:
        assert p["image"] in SKULL_SET, p["image"]
    return playlists


@transaction.atomic
def give_once(user) -> list[LocalPlaylist]:
    """Create the starter playlists unless this user already got them (ever: deleting them or verifying again
    never brings them back). The claim is one conditional UPDATE, so two parallel verifications can't both win."""
    claimed = get_user_model().objects.filter(pk=user.pk, starter_playlists_at__isnull=True).update(
        starter_playlists_at=timezone.now()
    )
    if not claimed:
        return []
    created = []
    # Created last-to-first: lists sorted newest first (sidebar "Recents", quick links) then show them in file order.
    for d in reversed(definitions()):
        p = LocalPlaylist.objects.create(user=user, title=d["title"], image=d["image"], starter_key=d["key"])
        library_service.add_to_playlist(p, d["tracks"])
        created.append(p)
    return created[::-1]
