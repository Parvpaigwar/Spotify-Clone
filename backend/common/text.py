"""Small text helpers shared by parsers and matchers."""

import re


def parse_duration(text: str | None) -> int | None:
    """'3:59' -> 239, '1:02:03' -> 3723, anything else -> None."""
    if not text or not re.fullmatch(r"\d+(:\d{1,2}){1,2}", text.strip()):
        return None
    seconds = 0
    for part in text.strip().split(":"):
        seconds = seconds * 60 + int(part)
    return seconds


def best_thumbnail(urls: list[str], size: int = 544) -> str:
    """Largest thumbnail; googleusercontent URLs are resized to `size` (=wN-hN in the URL)."""
    if not urls:
        return ""
    url = urls[-1]
    if "googleusercontent.com" in url:
        url = re.sub(r"=w\d+-h\d+", f"=w{size}-h{size}", url)
    return url
