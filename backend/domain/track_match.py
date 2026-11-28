"""Port of SimpMusic TrackMatch.kt (trackMatchScore): is this candidate the same recording?

1. duration within ±3 s, 2. same set of version words, 3. title Dice >= 0.6, 4. one artist in common.
Score 0 = not this song.
"""

import re

VERSION_WORDS = {
    "remix", "live", "acoustic", "edit", "mix", "instrumental", "cover", "karaoke",
    "sped", "slowed", "nightcore", "demo", "unplugged", "version", "reverb", "lofi",
}
NOISE = re.compile(
    r"[(\[](official|lyric|lyrics|audio|video|visualizer|music video|from|full song|hd|4k)[^)\]]*[)\]]", re.I
)
FEAT = re.compile(r"\b(feat\.?|ft\.?|featuring)\b.*$", re.I)


def words(s: str) -> list[str]:
    s = NOISE.sub(" ", (s or "").lower())
    s = FEAT.sub(" ", s)
    return [w for w in re.findall(r"\w+", s) if w != "remastered"]


def dice(a: list[str], b: list[str]) -> float:
    if not a or not b:
        return 0.0
    sa, sb = set(a), set(b)
    return 2 * len(sa & sb) / (len(sa) + len(sb))


def match_score(want_title, want_artists, want_dur, cand_title, cand_artists, cand_dur, max_diff=3) -> float:
    if want_dur and cand_dur and abs(float(want_dur) - float(cand_dur)) > max_diff:
        return 0.0
    wt, ct = words(want_title), words(cand_title)
    if (set(wt) & VERSION_WORDS) != (set(ct) & VERSION_WORDS):
        return 0.0
    title = dice(wt, ct)
    if title < 0.6:
        return 0.0
    want_artists = [a for a in (want_artists or []) if a]
    cand_artists = [a for a in (cand_artists or []) if a]
    if want_artists and cand_artists:
        if not any(dice(words(a), words(b)) >= 0.5 for a in want_artists for b in cand_artists):
            return 0.0
    return title
