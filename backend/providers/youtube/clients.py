"""InnerTube client identities (≈ SimpMusic models/YouTubeClient.kt, §5.2).

Versions go stale: when requests start failing, refresh them first (settings.YT overrides WEB_REMIX).
"""

from dataclasses import dataclass

CHROME_UA = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36"
)


@dataclass(frozen=True)
class YouTubeClient:
    name: str
    version: str
    x_client_name: int
    user_agent: str
    referer: str | None = "https://music.youtube.com/"
    origin: str = "https://music.youtube.com"


WEB_REMIX = YouTubeClient("WEB_REMIX", "1.20260304.03.00", 67, CHROME_UA)
WEB = YouTubeClient("WEB", "2.20250312.04.00", 1, CHROME_UA, "https://www.youtube.com/", "https://www.youtube.com")
ANDROID_MUSIC = YouTubeClient(
    "ANDROID_MUSIC", "7.27.52", 21, "com.google.android.apps.youtube.music/7.27.52 (Linux; U; Android 11) gzip", None
)

CLIENTS = {c.name: c for c in (WEB_REMIX, WEB, ANDROID_MUSIC)}
