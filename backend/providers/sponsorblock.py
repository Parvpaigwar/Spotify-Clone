"""SponsorBlock (public API): community timestamps of non-music parts to skip (§11)."""

import json

import httpx

CATEGORIES = ["sponsor", "selfpromo", "interaction", "intro", "outro", "music_offtopic", "preview", "filler"]


def segments(video_id: str) -> list[dict]:
    r = httpx.get(
        "https://sponsor.ajay.app/api/skipSegments",
        params={"videoID": video_id, "categories": json.dumps(CATEGORIES)},
        timeout=8,
    )
    if r.status_code == 404:
        return []
    r.raise_for_status()
    return [
        {"start": s["segment"][0], "end": s["segment"][1], "category": s.get("category")}
        for s in r.json()
        if s.get("actionType", "skip") == "skip"
    ]
