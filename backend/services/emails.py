"""Marrow's emails (verification, welcome), rendered from ytmusic/templates/emails/*.html + .txt.

Email-client rules followed by the templates: table layout, inline styles, PNG images (no WebP) loaded from the
website (settings.EMAIL_ASSET_BASE + "/email/…", files in public/email/), a bulletproof button, a plain-text part.
Sending uses Django's email backend (console locally; SMTP on Fly from the EMAIL_* secrets)."""

from email.utils import formataddr, parseaddr

from django.conf import settings
from django.core.mail import EmailMultiAlternatives
from django.template.loader import render_to_string


def _context(**extra) -> dict:
    site = settings.FRONTEND_URL.rstrip("/")
    return {
        "site": site,
        "site_label": site.split("://", 1)[-1],
        "assets": (getattr(settings, "EMAIL_ASSET_BASE", "") or site).rstrip("/"),
        **extra,
    }


def render(template: str, **extra) -> tuple[str, str]:
    """-> (text, html) of emails/<template>.txt / .html."""
    ctx = _context(**extra)
    return render_to_string(f"emails/{template}.txt", ctx), render_to_string(f"emails/{template}.html", ctx)


SENDER_NAME = "Marrow Music"


def sender() -> str:
    """DEFAULT_FROM_EMAIL's address with the product's name as the sender name (2026-12-03: "Marrow Music"), whatever
    name the Fly secret carries."""
    name, addr = parseaddr(settings.DEFAULT_FROM_EMAIL)
    return formataddr((SENDER_NAME, addr)) if addr else settings.DEFAULT_FROM_EMAIL


def send(to: str, subject: str, template: str, preheader: str = "", **extra) -> None:
    text, html = render(template, subject=subject, preheader=preheader, **extra)
    msg = EmailMultiAlternatives(subject, text, sender(), [to])
    msg.attach_alternative(html, "text/html")
    msg.send()
