"""Local data model of the research pipeline (≈ SimpMusic's Room DB v29, §12 and §15.12).

Song / album / artist / lyrics / format rows are a shared catalog cache. Everything personal (likes, local
playlists, playback events, search history, YouTube sign-in) belongs to a Marrow user (`settings.AUTH_USER_MODEL`;
requests without a token act as the "guest" user when ALLOW_GUEST is on). Rules kept from SimpMusic:
- timestamps are real UTC (USE_TZ = True), converted at display time;
- songs are upserted column by column (update_or_create), never REPLACEd wholesale.
ResearchTrace rows stay global: they are written by the PERF sink on the background writer thread, outside any
request (no user to attach).
"""

from django.conf import settings
from django.db import models
from django.utils import timezone

USER = settings.AUTH_USER_MODEL


class Artist(models.Model):
    browse_id = models.CharField(max_length=64, primary_key=True)
    name = models.CharField(max_length=255)
    thumbnail = models.URLField(max_length=1000, blank=True)
    followed = models.BooleanField(default=False)

    def __str__(self):
        return self.name


class Album(models.Model):
    browse_id = models.CharField(max_length=64, primary_key=True)
    title = models.CharField(max_length=500)
    year = models.IntegerField(null=True, blank=True)
    thumbnail = models.URLField(max_length=1000, blank=True)
    liked = models.BooleanField(default=False)

    def __str__(self):
        return self.title


class Song(models.Model):
    video_id = models.CharField(max_length=16, primary_key=True)
    title = models.CharField(max_length=500)
    artists = models.JSONField(default=list)  # [{"name", "browseId"}]
    album = models.ForeignKey(Album, null=True, blank=True, on_delete=models.SET_NULL)
    duration_s = models.IntegerField(null=True, blank=True)
    thumbnail = models.URLField(max_length=1000, blank=True)
    video_type = models.CharField(max_length=48, blank=True)
    is_live = models.BooleanField(default=False)
    in_library = models.DateTimeField(null=True, blank=True)
    updated_at = models.DateTimeField(auto_now=True)

    def __str__(self):
        return self.title


class StreamFormatRecord(models.Model):
    """Metadata of the last resolved format per video. The URL itself is NOT stored (it carries our IP)."""

    video_id = models.CharField(max_length=16, primary_key=True)
    itag = models.IntegerField()
    mime_type = models.CharField(max_length=96)
    bitrate = models.IntegerField(null=True)
    content_length = models.BigIntegerField(null=True)
    source = models.CharField(max_length=64)
    expires_at = models.BigIntegerField()
    resolved_at = models.DateTimeField(auto_now=True)


class LyricsCache(models.Model):
    video_id = models.CharField(max_length=64, primary_key=True)  # YouTube id or "local:12" for Marrow's own songs
    provider = models.CharField(max_length=24)
    provider_id = models.CharField(max_length=128, blank=True)
    sync_type = models.CharField(max_length=16)
    lines = models.JSONField()  # [{startMs, endMs, text, words:[{startMs, text}]}]
    fetched_at = models.DateTimeField(auto_now=True)


class DeletedLyrics(models.Model):
    """Provider copies the user rejected ("wrong lyrics"): never shown again for that song."""

    video_id = models.CharField(max_length=64)
    provider = models.CharField(max_length=24)
    provider_id = models.CharField(max_length=128)

    class Meta:
        unique_together = ("video_id", "provider", "provider_id")


class LikedSong(models.Model):
    user = models.ForeignKey(USER, on_delete=models.CASCADE, related_name="ytm_likes")
    song = models.ForeignKey(Song, on_delete=models.CASCADE, related_name="likes")
    liked_at = models.DateTimeField(auto_now_add=True, db_index=True)

    class Meta:
        constraints = [models.UniqueConstraint(fields=["user", "song"], name="unique_like_per_user")]


class LocalPlaylist(models.Model):
    user = models.ForeignKey(USER, on_delete=models.CASCADE, related_name="ytm_playlists")
    title = models.CharField(max_length=255)
    # Cover: a skull path from common.skulls ("/theme/..."), a Cloudinary URL of an uploaded picture (common.media_store),
    # or (Cloudinary not configured / not yet moved) an uploaded data:image/... URL (<= 400 KB decoded).
    image = models.TextField(blank=True, default="")
    # "" = the listener's own playlist; "graveyard-shift" / "bone-lounge" / "skeleton-party" = a starter playlist the
    # app created at email verification until 2026-12-02 (removed: user decision; manage.py remove_starter_playlists).
    starter_key = models.CharField(max_length=32, blank=True, default="")
    created_at = models.DateTimeField(auto_now_add=True)
    # Collaborative playlists (services/library_service.py, "Collaborative playlists" in Claude.md): the owner (`user`)
    # turned collaboration on and added mutual friends as PlaylistCollaborator rows; they can edit it like their own.
    collaborative = models.BooleanField(default=False)
    description = models.CharField(max_length=300, blank=True, default="")

    def __str__(self):
        return self.title


class LocalPlaylistItem(models.Model):
    playlist = models.ForeignKey(LocalPlaylist, related_name="items", on_delete=models.CASCADE)
    song = models.ForeignKey(Song, on_delete=models.CASCADE)
    position = models.IntegerField()
    # who put the song in (collaborative playlists show a small face per row); null = before 2026-12-31 / the owner
    added_by = models.ForeignKey(USER, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    added_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ["position"]


class PlaylistCollaborator(models.Model):
    """A mutual friend of the owner who may edit `playlist` (add / remove / reorder songs, rename, cover,
    description). Only the owner deletes the playlist or manages collaborators; a collaborator can leave."""

    MAX_PER_PLAYLIST = 10

    playlist = models.ForeignKey(LocalPlaylist, on_delete=models.CASCADE, related_name="collaborators")
    user = models.ForeignKey(USER, on_delete=models.CASCADE, related_name="marrow_collab_playlists")
    added_by = models.ForeignKey(USER, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    added_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["added_at", "id"]
        constraints = [models.UniqueConstraint(fields=["playlist", "user"], name="unique_playlist_collaborator")]


class PlaybackEvent(models.Model):
    user = models.ForeignKey(USER, on_delete=models.CASCADE, related_name="ytm_playback_events")
    song = models.ForeignKey(Song, on_delete=models.CASCADE, related_name="events")
    started_at = models.DateTimeField(db_index=True)
    listened_s = models.IntegerField()  # seconds really heard (wall clock while playing; see services/listening.py)
    device = models.CharField(max_length=64, blank=True)
    # Since 2026-12-02 (migration 0012): the app sends one id per listen and re-sends it (checkpoint when the page
    # is hidden, final when the song changes), so the server updates ONE row instead of adding duplicates.
    client_id = models.CharField(max_length=40, blank=True, default="", db_index=True)
    ended_at = models.DateTimeField(null=True, blank=True)  # when the last second was counted
    mode = models.CharField(max_length=8, blank=True, default="")  # web | app ("" = older rows, unknown)
    platform = models.CharField(max_length=16, blank=True, default="")  # web | android | ios


class SearchHistory(models.Model):
    user = models.ForeignKey(USER, on_delete=models.CASCADE, related_name="ytm_search_history")
    query = models.CharField(max_length=255)
    searched_at = models.DateTimeField(auto_now_add=True)


class SearchRecentItem(models.Model):
    """"Recent searches" thumbnails on the search page: a song / artist / album / playlist the listener opened or
    played from search (SimpMusic's search screen keeps the same). One row per (user, kind, item), newest
    `opened_at` first, capped at RECENT_ITEMS_MAX per user. A table (not a preferences key) so that recording one
    item is a single upsert that can't race with other preference writes, and delete-one is a plain DELETE."""

    KINDS = ("song", "artist", "album", "playlist")

    user = models.ForeignKey(USER, on_delete=models.CASCADE, related_name="search_recent_items")
    kind = models.CharField(max_length=16)
    item_id = models.CharField(max_length=128)
    title = models.CharField(max_length=255)
    subtitle = models.CharField(max_length=255, blank=True)
    thumbnail = models.CharField(max_length=1000, blank=True)
    data = models.JSONField(default=dict, blank=True)  # songs: the small song record needed to play it again
    opened_at = models.DateTimeField(db_index=True)

    class Meta:
        constraints = [models.UniqueConstraint(fields=["user", "kind", "item_id"], name="one_recent_item_per_user")]


class ProviderAccount(models.Model):
    """Signed-in sessions (YouTube cookie). Secret is Fernet-encrypted at rest and never logged."""

    user = models.ForeignKey(USER, on_delete=models.CASCADE, related_name="provider_accounts")
    provider = models.CharField(max_length=24)  # YOUTUBE
    secret_encrypted = models.BinaryField()
    display_name = models.CharField(max_length=255, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [models.UniqueConstraint(fields=["user", "provider"], name="one_provider_account_per_user")]


class AuthToken(models.Model):
    """Marrow login token. Only sha256(token) is stored; the raw token is shown to the client once."""

    user = models.ForeignKey(USER, on_delete=models.CASCADE, related_name="marrow_tokens")
    key_hash = models.CharField(max_length=64, unique=True)
    created_at = models.DateTimeField(auto_now_add=True)
    last_used_at = models.DateTimeField(null=True, blank=True)
    user_agent = models.CharField(max_length=200, blank=True)


class ResearchTrace(models.Model):
    """One PERF line (§21.3): which stage/provider, result, latency."""

    at = models.DateTimeField(auto_now_add=True, db_index=True)
    stage = models.CharField(max_length=64, db_index=True)
    provider = models.CharField(max_length=32, blank=True)
    result = models.CharField(max_length=32, blank=True)
    latency_ms = models.IntegerField()
    video_id = models.CharField(max_length=32, blank=True)
    extra = models.JSONField(default=dict, blank=True)

    class Meta:
        ordering = ["-at"]


class UserPreferences(models.Model):
    """One JSON object per user (app settings that follow the account: style, playback, playlist orders, home…).
    Only whitelisted top-level keys (services/preferences_service.ALLOWED_KEYS), at most 64 KB."""

    user = models.OneToOneField(USER, on_delete=models.CASCADE, related_name="marrow_preferences")
    data = models.JSONField(default=dict)
    updated_at = models.DateTimeField(auto_now=True)


class TasteProfile(models.Model):
    """The listener's taste scores (≈ the frontend's taste.service: play +1, finish +2, like +3, early skip −1.5)
    per artist and per genre, kept per account so a new device / another account gets its own home page.
    Devices send deltas (services/taste_service.add), so two devices of one account add up instead of
    overwriting each other. Created on first use from the account's history (PlaybackEvent + LikedSong)."""

    user = models.OneToOneField(USER, on_delete=models.CASCADE, related_name="marrow_taste")
    artists = models.JSONField(default=dict)  # {"Arijit Singh": 12.5, ...}
    genres = models.JSONField(default=dict)  # {"Bollywood": 6, ...}
    updated_at = models.DateTimeField(auto_now=True)


class SavedItem(models.Model):
    """Saved artists / albums / playlists / podcast episodes (Your Library chips). `data` is optional extra JSON,
    e.g. an episode's track JSON so it can be played without a lookup."""

    KINDS = ("artist", "album", "playlist", "episode")

    user = models.ForeignKey(USER, on_delete=models.CASCADE, related_name="marrow_saved_items")
    kind = models.CharField(max_length=16, choices=[(k, k) for k in KINDS])
    item_id = models.CharField(max_length=64)
    title = models.CharField(max_length=500, blank=True)
    subtitle = models.CharField(max_length=500, blank=True)
    thumbnails = models.JSONField(default=list, blank=True)
    data = models.JSONField(null=True, blank=True)
    saved_at = models.DateTimeField(auto_now_add=True, db_index=True)

    class Meta:
        constraints = [models.UniqueConstraint(fields=["user", "kind", "item_id"], name="unique_saved_item_per_user")]

    def __str__(self):
        return f"{self.kind}:{self.item_id}"


class Follow(models.Model):
    """Marrow user `follower` follows `followee` (Friends: see what they're listening to)."""

    follower = models.ForeignKey(USER, on_delete=models.CASCADE, related_name="marrow_following")
    followee = models.ForeignKey(USER, on_delete=models.CASCADE, related_name="marrow_followers")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [models.UniqueConstraint(fields=["follower", "followee"], name="unique_follow_pair")]

    def __str__(self):
        return f"{self.follower_id} -> {self.followee_id}"


class EmailCode(models.Model):
    """The current 6-digit email verification code of a user (one row per user, replaced on every send).
    Only an HMAC of the code is stored (services/email_verification.py); the code itself exists only in the email."""

    user = models.OneToOneField(USER, on_delete=models.CASCADE, related_name="email_code")
    email = models.CharField(max_length=254)
    code_hash = models.CharField(max_length=64)
    expires_at = models.DateTimeField()
    attempts = models.PositiveSmallIntegerField(default=0)
    created_at = models.DateTimeField(auto_now_add=True)


class ShareLink(models.Model):
    """A "copy link" share of a playlist (services/share_service.py), read by anyone with the token
    (GET shared/<token>; playing still needs a Marrow account in the app).
    - `playlist` set: one of the owner's LocalPlaylists, shown live (renames / new songs show up); one stable token
      per playlist, deleted with it.
    - `playlist` null: a snapshot of a list Marrow builds or the catalog has (a made-for-you mix, a catalog
      playlist): `source` names it ("mix:daily-mix", "playlist:VL…"); `title` / `image` / `tracks` (track JSON) are
      what the owner saw when sharing. Sharing the same source again updates the snapshot; the token stays."""

    token = models.CharField(max_length=32, unique=True)
    user = models.ForeignKey(USER, on_delete=models.CASCADE, related_name="marrow_share_links")
    playlist = models.OneToOneField(LocalPlaylist, null=True, blank=True, on_delete=models.CASCADE, related_name="share_link")
    source = models.CharField(max_length=96, blank=True, default="")
    title = models.CharField(max_length=255, blank=True, default="")
    image = models.CharField(max_length=1000, blank=True, default="")
    tracks = models.JSONField(default=list, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        constraints = [models.UniqueConstraint(fields=["user", "source"], condition=~models.Q(source=""),
                                               name="one_share_link_per_source")]


class Blend(models.Model):
    """"Bone Blend" (services/blend_service.py): one shared playlist from up to 10 members' tastes, rebuilt once a
    day. `tracks` caches the last build: [{"v": videoId, "by": [user ids whose taste it came from]}]; `built_on` =
    the day it was built (server-local date), None = rebuild on the next read (a member joined or left)."""

    MAX_MEMBERS = 10

    title = models.CharField(max_length=120)
    invite_token = models.CharField(max_length=32, unique=True)
    created_by = models.ForeignKey(USER, null=True, on_delete=models.SET_NULL, related_name="marrow_blends_created")
    created_at = models.DateTimeField(auto_now_add=True)
    built_on = models.DateField(null=True, blank=True)
    tracks = models.JSONField(default=list, blank=True)

    def __str__(self):
        return self.title


class BlendMember(models.Model):
    blend = models.ForeignKey(Blend, on_delete=models.CASCADE, related_name="members")
    user = models.ForeignKey(USER, on_delete=models.CASCADE, related_name="marrow_blend_memberships")
    joined_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["joined_at", "id"]
        constraints = [models.UniqueConstraint(fields=["blend", "user"], name="unique_blend_member")]


class Jam(models.Model):
    """"Jam" = listen together in real time (services/jam_service.py; Spotify Jam / Group Session's idea).
    The shared playback state is ONE timeline: `song` (the playable song record; every member's device plays it
    itself, through its own pipeline), `position_ms` at the server time `position_at` (epoch ms) and `playing`.
    While playing, the position now = position_ms + (server now - position_at). `version` grows on every change
    (clients long-poll on it). `queue` = songs added for the Jam (song records), taken in order when a song ends."""

    MAX_MEMBERS = 10

    token = models.CharField(max_length=32, unique=True)
    host = models.ForeignKey(USER, on_delete=models.CASCADE, related_name="marrow_jams_hosted")
    everyone_controls = models.BooleanField(default=False)
    song = models.JSONField(null=True, blank=True)
    position_ms = models.BigIntegerField(default=0)
    position_at = models.BigIntegerField(default=0)
    playing = models.BooleanField(default=False)
    queue = models.JSONField(default=list, blank=True)
    version = models.PositiveIntegerField(default=1)
    updated_by = models.ForeignKey(USER, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)


class JamMember(models.Model):
    """One Jam per user at a time (starting / joining another leaves the old one). `last_seen` = when the member's
    device last asked for the state (every ≤ 25 s while long-polling): members not seen for a while show as away."""

    jam = models.ForeignKey(Jam, on_delete=models.CASCADE, related_name="members")
    user = models.OneToOneField(USER, on_delete=models.CASCADE, related_name="marrow_jam_membership")
    joined_at = models.DateTimeField(auto_now_add=True)
    last_seen = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["joined_at", "id"]


class Report(models.Model):
    """A bug report / suggestion from a listener (services/report_service.py). Admins see every report, set the
    status and write one reply the listener reads under "My reports". `context` = what the app attached
    automatically (version, mode, platform, screen, page, song id), shown to the listener before sending."""

    KINDS = ("bug", "suggestion", "other")
    STATUSES = ("open", "in_progress", "fixed", "wont_fix")

    user = models.ForeignKey(USER, on_delete=models.CASCADE, related_name="marrow_reports")
    kind = models.CharField(max_length=16, default="bug")
    title = models.CharField(max_length=120)
    body = models.TextField(blank=True, default="")
    status = models.CharField(max_length=16, default="open", db_index=True)
    reply = models.TextField(blank=True, default="")
    replied_at = models.DateTimeField(null=True, blank=True)
    replied_by = models.ForeignKey(USER, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    reply_seen_at = models.DateTimeField(null=True, blank=True)  # the listener opened the reply
    admin_seen_at = models.DateTimeField(null=True, blank=True)  # null = "new" badge for admins
    context = models.JSONField(default=dict, blank=True)
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["-created_at", "-id"]


class ReportImage(models.Model):
    """A screenshot of a report: on Cloudinary (`url` = secure URL, `public_id`) when the server has the
    Cloudinary keys, else inline (`url` = a data URL, like avatars)."""

    report = models.ForeignKey(Report, on_delete=models.CASCADE, related_name="images")
    position = models.PositiveSmallIntegerField(default=0)
    storage = models.CharField(max_length=12, default="inline")  # cloudinary | inline
    url = models.TextField()
    public_id = models.CharField(max_length=255, blank=True, default="")
    width = models.IntegerField(null=True, blank=True)
    height = models.IntegerField(null=True, blank=True)
    bytes = models.IntegerField(default=0)

    class Meta:
        ordering = ["position", "id"]


# --- Push notifications (services/push_service.py, services/push_triggers.py; Claude.md "Push notifications") ---


class PushDevice(models.Model):
    """One phone that can receive push notifications (Firebase Cloud Messaging registration token). Bound to the
    login that registered it (`auth_token`): logging out deletes the AuthToken and with it this row, so a phone that
    logged out never gets the old account's notifications. `disabled_at` = FCM said the token is dead
    (UNREGISTERED / invalid); a new registration with the same token brings it back."""

    user = models.ForeignKey(USER, on_delete=models.CASCADE, related_name="marrow_push_devices")
    auth_token = models.ForeignKey(AuthToken, null=True, blank=True, on_delete=models.CASCADE, related_name="push_devices")
    token = models.CharField(max_length=512, unique=True)
    platform = models.CharField(max_length=16, default="android")
    app_version = models.CharField(max_length=32, blank=True, default="")
    created = models.DateTimeField(auto_now_add=True)
    last_seen = models.DateTimeField(auto_now=True)
    disabled_at = models.DateTimeField(null=True, blank=True)


class NotificationPrefs(models.Model):
    """What a listener wants to be told (GET/PATCH me/notifications). `categories` = {releases, friends, recap,
    recommendations, news}: bool (missing = on). Quiet hours in the phone's time zone (`tz` IANA name; `tz_offset`
    minutes east of UTC as the fallback when the server has no time zone database)."""

    user = models.OneToOneField(USER, on_delete=models.CASCADE, related_name="marrow_notification_prefs")
    enabled = models.BooleanField(default=True)
    categories = models.JSONField(default=dict, blank=True)
    quiet_enabled = models.BooleanField(default=True)
    quiet_start = models.CharField(max_length=5, default="22:00")
    quiet_end = models.CharField(max_length=5, default="08:00")
    tz = models.CharField(max_length=64, blank=True, default="")
    tz_offset = models.IntegerField(default=0)
    updated_at = models.DateTimeField(auto_now=True)


class NotificationLog(models.Model):
    """Every push Marrow decided to send (or hold): caps per day, dedupe by `key` (e.g. "follow:12",
    "recap:2026-W50", "release:MPREb_x"), quiet-hours queue (`status` queued + `payload`) and the admin's numbers.
    status: sent | queued | failed | dropped | unconfigured | no_devices."""

    user = models.ForeignKey(USER, on_delete=models.CASCADE, related_name="marrow_notification_logs")
    kind = models.CharField(max_length=24, db_index=True)
    key = models.CharField(max_length=160, blank=True, default="", db_index=True)
    title = models.CharField(max_length=200, blank=True, default="")
    body = models.CharField(max_length=400, blank=True, default="")
    payload = models.JSONField(default=dict, blank=True)
    status = models.CharField(max_length=16, default="sent", db_index=True)
    sent_at = models.DateTimeField(default=timezone.now, db_index=True)  # notify(now=…) stamps its own clock
    devices = models.PositiveSmallIntegerField(default=0)

    class Meta:
        ordering = ["-sent_at", "-id"]
        indexes = [models.Index(fields=["user", "kind", "-sent_at"])]
