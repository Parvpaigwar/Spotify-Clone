"""Marrow's only password rule: at least 6 characters. Any characters are allowed (digits only, letters only, ...).

Used as the single entry of AUTH_PASSWORD_VALIDATORS, so every path that calls Django's validate_password (API signup in
services/auth_service.py, accounts/serializers.py signup + change password, admin, createsuperuser) gets the same rule.
The frontend checks the same length (MIN_PASSWORD_LENGTH in core/account.service.ts).
"""
from django.core.exceptions import ValidationError

MIN_PASSWORD_LENGTH = 6
PASSWORD_TOO_SHORT = f"Password must be at least {MIN_PASSWORD_LENGTH} characters"


class MinimumLengthValidator:
    def __init__(self, min_length: int = MIN_PASSWORD_LENGTH):
        self.min_length = min_length

    def validate(self, password, user=None):
        if len(password or "") < self.min_length:
            raise ValidationError(PASSWORD_TOO_SHORT, code="password_too_short")

    def get_help_text(self):
        return PASSWORD_TOO_SHORT


def check_password_rule(password) -> None:
    """Raise django ValidationError(PASSWORD_TOO_SHORT) unless the password has at least 6 characters."""
    MinimumLengthValidator().validate(password)
