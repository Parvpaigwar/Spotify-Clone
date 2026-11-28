"""Logging filter that hides secrets (§15.13): cookies, tokens (incl. Marrow `Authorization: Token`), passwords and googlevideo URLs (they contain our IP)."""

import logging
import re

PATTERNS = [
    (re.compile(r"(SAPISID|__Secure-[0-9A-Za-z]+|sp_dc|SID|HSID|SSID|APISID)=[^;\s]+"), r"\1=[REDACTED]"),
    (re.compile(r"(Authorization['\"]?:?\s*['\"]?)(SAPISIDHASH|Bearer|Token)\s+[^\s'\",}]+", re.I), r"\1\2 [REDACTED]"),
    # Marrow login bodies / responses: {"password": "..."}, {"token": "..."}
    (re.compile(r"(['\"](?:password|token|cookie)['\"]\s*:\s*['\"])[^'\"]*", re.I), r"\1[REDACTED]"),
    (re.compile(r"(https?://[^/\s]*googlevideo\.com/[^?\s]*)\?\S+"), r"\1?[REDACTED]"),
]


def redact(text: str) -> str:
    for pattern, repl in PATTERNS:
        text = pattern.sub(repl, text)
    return text


class RedactFilter(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        try:
            message = record.getMessage()
        except Exception:  # pragma: no cover - malformed record
            return True
        clean = redact(message)
        if clean != message:
            record.msg, record.args = clean, ()
        return True
