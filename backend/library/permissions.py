from .models import PlaylistShare

OWNER, EDITOR, VIEWER = "owner", "editor", "viewer"


def playlist_role(playlist, user):
    """The user's role on a playlist: "owner", "editor", "viewer" or None."""
    if user is None or not user.is_authenticated:
        return None
    if playlist.owner_id == user.pk:
        return OWNER
    share = PlaylistShare.objects.filter(playlist=playlist, user=user).only("role").first()
    return share.role if share else None


def can_view(playlist, user):
    return playlist.is_public or playlist_role(playlist, user) is not None


def can_edit_songs(playlist, user):
    return playlist_role(playlist, user) in (OWNER, EDITOR)
