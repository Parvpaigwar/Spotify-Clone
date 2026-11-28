"""YouTube format codes (≈ SimpMusic core/common Config.kt ITAG / QUALITY)."""

# itag -> (container/codec, approx kbps)
AUDIO_ITAGS = {
    249: ("webm/opus", 50),
    250: ("webm/opus", 70),
    251: ("webm/opus", 160),
    139: ("mp4/aac", 48),
    140: ("mp4/aac", 128),
    141: ("mp4/aac", 256),  # Premium, twin of 774
    774: ("webm/opus", 256),  # Premium, twin of 141
}

# Quality presets (user setting) -> itags in order of preference.
# AAC (140) comes before Opus at "normal" because Safari / iOS WebViews can't decode WebM/Opus.
QUALITY = {
    "low": [139, 249, 250, 140],
    "normal": [140, 251, 250, 249, 139],
    "high": [774, 141, 251, 140],
}
AUDIO_PREFERENCE = QUALITY["normal"]
TWINS = {774: 141, 141: 774}


def preference(quality: str | None) -> list[int]:
    return QUALITY.get((quality or "normal").lower(), AUDIO_PREFERENCE)
