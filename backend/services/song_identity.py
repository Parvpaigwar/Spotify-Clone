"""One song, many ids: the admin panel groups the ids that are the same recording (2026-12-02).

The same song reaches PlaybackEvent under different ids: the app plays a YouTube Music video id ("FOA9iyxsW_A"),
the website an iTunes id ("it:1071074558"), Marrow's own files are "local:<n>", and YouTube itself has several
uploads of one song (official audio + topic channel). On the local DB 14 titles were split like that, on production
7 ("kala chashma", "sahiba", ...), so a song's plays were spread over two rows of the top list.

Rule: two ids are one song when
- their titles are equal after normalising (lower case, accents and punctuation removed, "(feat. ...)",
  "(From ...)", "(Official ...)", "(Lyrics)", "(Audio)", "(Video)", "[...]" of that kind dropped), AND
- they share at least one artist name (artist fields are split on "&", ",", " and ", "feat.", " x "; a song without
  artists matches any), AND
- their lengths differ by at most 10 s when both are known (a live or extended version stays separate).
Matching is transitive inside one title (union-find). The group's id (`key`) is the smallest plain YouTube id of the
group, else the smallest "it:" id, else the smallest other id, so it never changes with the period that is shown.
"yt:<id>" is the same as "<id>".
"""

import re
import unicodedata
from collections import defaultdict

DURATION_SLACK_S = 10

_DROP = re.compile(r"[\(\[]\s*(feat\.?|ft\.?|featuring|from|official|lyrics?|audio|video|visuali[sz]er|remaster(ed)?|"
                   r"full song|full video|hd|4k)\b[^\)\]]*[\)\]]", re.I)
_SPLIT = re.compile(r"\s*(?:&|,|\band\b|\bfeat\.?|\bft\.?|\bfeaturing\b|\bx\b|\bwith\b)\s*", re.I)


def _fold(text: str) -> str:
    text = unicodedata.normalize("NFKD", text or "")
    text = "".join(c for c in text if not unicodedata.combining(c)).lower()
    text = re.sub(r"[^\w\s]", " ", text)
    return re.sub(r"\s+", " ", text).strip()


def norm_title(title: str) -> str:
    t = _DROP.sub(" ", title or "")
    t = re.sub(r"\s+-\s+(official|lyrics?|audio|video)\b.*$", " ", t, flags=re.I)
    return _fold(t) or _fold(title)


def artist_tokens(artists) -> set:
    out = set()
    for a in artists or []:
        name = a.get("name") if isinstance(a, dict) else a
        for part in _SPLIT.split(str(name or "")):
            p = _fold(part)
            if p:
                out.add(p)
    return out


def plain_id(video_id: str) -> str:
    return video_id[3:] if video_id.startswith("yt:") else video_id


def _rank(video_id: str):
    v = plain_id(video_id)
    return (0 if ":" not in v else 1 if v.startswith("it:") else 2, v)


def group(songs) -> dict:
    """songs: iterable of (video_id, title, artists, duration_s). -> {video_id: key} for every id given."""
    by_title = defaultdict(list)
    for vid, title, artists, dur in songs:
        by_title[norm_title(title) or plain_id(vid)].append((vid, artist_tokens(artists), dur))
    out = {}
    for items in by_title.values():
        parent = list(range(len(items)))

        def find(i):
            while parent[i] != i:
                parent[i] = parent[parent[i]]
                i = parent[i]
            return i

        for i in range(len(items)):
            for j in range(i + 1, len(items)):
                vi, ai, di = items[i]
                vj, aj, dj = items[j]
                same = plain_id(vi) == plain_id(vj) or (
                    (not ai or not aj or bool(ai & aj))
                    and (not di or not dj or abs(int(di) - int(dj)) <= DURATION_SLACK_S))
                if same:
                    parent[find(i)] = find(j)
        groups = defaultdict(list)
        for i, it in enumerate(items):
            groups[find(i)].append(it[0])
        for ids in groups.values():
            key = plain_id(min(ids, key=_rank))
            for v in ids:
                out[v] = key
    return out


def keys_for_events() -> dict:
    """{video_id: key} for every song that has a listen (the grouping is always computed over all of them, so a
    song's key is the same in every period)."""
    from ytmusic.models import PlaybackEvent, Song

    ids = PlaybackEvent.objects.values("song_id").distinct()
    return group(Song.objects.filter(video_id__in=ids).values_list("video_id", "title", "artists", "duration_s"))
