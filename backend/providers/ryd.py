"""Return YouTube Dislike (public API): like / dislike / view counts (§11)."""

import httpx


def votes(video_id: str) -> dict | None:
    r = httpx.get("https://returnyoutubedislikeapi.com/votes", params={"videoId": video_id}, timeout=8)
    if r.status_code != 200:
        return None
    d = r.json()
    return {"likes": d.get("likes"), "dislikes": d.get("dislikes"), "views": d.get("viewCount"), "rating": d.get("rating")}
