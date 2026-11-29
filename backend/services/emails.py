"""Marrow's emails (verification, welcome), rendered from ytmusic/templates/emails/*.html + .txt.

Email-client rules followed by the templates: table layout, inline styles, PNG images (no WebP) loaded from the
website (settings.EMAIL_ASSET_BASE + "/email/…", files in public/email/), a bulletproof button, a plain-text part.
Sending uses Django's email backend (console locally; SMTP on Fly from the EMAIL_* secrets)."""

from django.conf import settings
from django.core.mail import EmailMultiAlternatives
from django.template.loader import render_to_string

# The starter playlists as shown in emails (keys from common/default_playlists.json; PNG copies of their covers)
STARTERS = [
    {"key": "graveyard-shift", "title": "Graveyard Shift", "img": "pinkskull.png", "vibe": "Late-night & dark"},
    {"key": "bone-lounge", "title": "Bone Lounge", "img": "walkman.png", "vibe": "Lo-fi & chill"},
    {"key": "skeleton-party", "title": "Skeleton Party", "img": "boombox.png", "vibe": "Loud & upbeat"},
]


def _context(**extra) -> dict:
    site = settings.FRONTEND_URL.rstrip("/")
    return {
        "site": site,
        "site_label": site.split("://", 1)[-1],
        "assets": (getattr(settings, "EMAIL_ASSET_BASE", "") or site).rstrip("/"),
        "starters": STARTERS,
        **extra,
    }


def render(template: str, **extra) -> tuple[str, str]:
    """-> (text, html) of emails/<template>.txt / .html."""
    ctx = _context(**extra)
    return render_to_string(f"emails/{template}.txt", ctx), render_to_string(f"emails/{template}.html", ctx)


def send(to: str, subject: str, template: str, preheader: str = "", **extra) -> None:
    text, html = render(template, subject=subject, preheader=preheader, **extra)
    msg = EmailMultiAlternatives(subject, text, settings.DEFAULT_FROM_EMAIL, [to])
    msg.attach_alternative(html, "text/html")
    msg.send()
