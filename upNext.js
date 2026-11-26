// "Up next" picker, used when nothing is queued (autoplay + the forward button).
//
// Spotify and YouTube Music don't publish their exact formulas, but they describe the same building blocks,
// and this follows them in small, on-device form:
//   1. Candidate generation — every song card on the page (your rows, online rows, "Picked for your bones",
//      search results), minus what you just heard.
//   2. Ranking from the *session*, not just the last song — the last few plays count, newest most
//      (YouTube Music's sequence model idea), plus your long-term taste (taste.js).
//   3. Skips are strong negative signals for the rest of the session: skipping a song pushes its artist,
//      row and genre down right away.
//   4. Diversity re-ranking — the same artist is never played twice in a row, at most twice in the last
//      six songs, and after a streak in one "scene" (e.g. Bollywood) it drifts to another one you like
//      (this is what YouTube Music changed in 2023: more artist diversity in radio).
//   5. Exploration — sometimes (and always after a streak) it leans towards things you haven't heard.
//   6. The pick is sampled from the best few, not always #1, so the same song doesn't always follow.
import { getPlaysongData } from "./getPlaysongData";
import { getSongsFromLS } from "./getSongsFromLS";
import { moodFor } from "./moods";
import { firstArtist, tasteScore } from "./taste";
import { playsInBackground } from "./libraryCopy";

const RECENT = 15; // never repeat one of the last 15 songs (if anything else is left)
const CONTEXT = 5; // how many recent plays shape "what this session sounds like"
const DECAY = 0.6; // each older play counts 60% of the one after it

// ---------- session signals (reset on reload, like a listening session) ----------
const skipped = []; // songs skipped in the first 20 seconds this session, newest last

// song: an entry from songsLS
export const noteSkip = (song) => {
    if (song) skipped.push(featuresOf(song, sceneOf(String(song.id))));
    if (skipped.length > 10) skipped.shift();
};

// ---------- features ----------
const norm = (text = "") => text.trim().toLowerCase();

// The row a card sits in ("Punjabi hits", "Top Bollywood Songs", …) — a rough language / scene label
const sceneOf = (id) => {
    const card = document.querySelector(`.App__section-grid-item[data-song-id="${CSS.escape(id)}"]`);
    // The header right above the card's row (search results hold several rows in one <section>)
    const heading = card?.closest(".songRow")?.parentElement?.querySelector(".App__section-header h2, .App__section-header h3");
    return norm(heading?.textContent);
};

const featuresOf = (song, scene) => ({
    id: String(song.id),
    artist: norm(firstArtist(song.songSinger)),
    genre: norm(song.genre),
    mood: moodFor(song),
    scene,
    song,
});

// 0..1: how alike two songs are
const similarity = (a, b) => {
    let s = 0;
    if (a.artist && a.artist === b.artist) s += 0.45;
    if (a.scene && a.scene === b.scene) s += 0.3;
    if (a.genre && a.genre === b.genre) s += 0.2;
    if (a.mood === b.mood) s += 0.05;
    return s;
};

const random = (list) => list[Math.floor(Math.random() * list.length)];

// Returns the id of the song to play next, or undefined if there are no cards.
// backgroundOnly (page hidden): only songs that play through <audio> — YouTube songs can't start hidden.
export const pickNext = ({ backgroundOnly = false } = {}) => {
    const songList = getSongsFromLS();
    let cardIds = [...new Set([...document.querySelectorAll(".App__section-grid-item")].map((c) => c.dataset.songId))];
    if (backgroundOnly) cardIds = cardIds.filter((id) => playsInBackground(id, songList));
    if (cardIds.length === 0) return undefined;

    const songs = new Map(songList.map((song) => [String(song.id), song]));
    const history = getPlaysongData().map(String);
    const everPlayed = new Set(history);
    const recentIds = new Set(history.slice(-RECENT));
    const skippedIds = new Set(skipped.map((s) => s.id));

    // 1. candidates
    let pool = cardIds.filter((id) => songs.has(id) && !recentIds.has(id) && !skippedIds.has(id));
    if (pool.length === 0) pool = cardIds.filter((id) => songs.has(id) && id !== history[history.length - 1]);
    if (pool.length === 0) return random(cardIds);

    // 2. session context: the last few plays, newest first
    const context = history
        .slice(-CONTEXT)
        .reverse()
        .map((id) => songs.get(id))
        .filter(Boolean)
        .map((song) => featuresOf(song, sceneOf(String(song.id))));
    const current = context[0];

    const recentArtists = history.slice(-6).map((id) => songs.get(id)).filter(Boolean).map((s) => norm(firstArtist(s.songSinger)));
    const artistCount = (artist) => recentArtists.filter((a) => a === artist).length;

    // A streak: the last 3 songs all from the same scene → time to drift somewhere else
    const streakScene = context.length >= 3 && context.slice(0, 3).every((c) => c.scene && c.scene === context[0].scene) ? context[0].scene : null;
    const explore = Boolean(streakScene) || Math.random() < 0.2;

    const scored = pool.map((id) => {
        const f = featuresOf(songs.get(id), sceneOf(id));

        // session fit (weighted by recency)
        let fit = 0;
        let weight = 0;
        context.forEach((c, i) => {
            const w = DECAY ** i;
            fit += w * similarity(f, c);
            weight += w;
        });
        fit = weight ? fit / weight : 0;

        // skipped this session: stay away from what was skipped (newest skips count most)
        let skipPenalty = 0;
        skipped.forEach((s, i) => {
            skipPenalty += DECAY ** (skipped.length - 1 - i) * similarity(f, s);
        });

        // long-term taste (−1..1)
        const taste = Math.tanh(tasteScore(f.song) / 8);

        // new to you
        const novelty = everPlayed.has(id) ? 0 : 1;

        let score = (explore ? 0.4 : 1.6) * fit + 0.8 * taste - 1.5 * skipPenalty + (explore ? 0.6 : 0.2) * novelty;

        // 4. diversity rules
        if (current && f.artist && f.artist === current.artist) score -= 3; // never the same artist twice in a row
        if (f.artist && artistCount(f.artist) >= 2) score -= 3; // at most twice in the last six
        else if (f.artist && artistCount(f.artist) === 1) score -= 0.5;
        if (streakScene && f.scene === streakScene) score -= 1; // drift after a streak

        return { id, score };
    });

    // 6. sample one of the best few (softmax, so better fits are more likely but not certain)
    const top = scored.sort((a, b) => b.score - a.score).slice(0, 6);
    const temperature = 0.35;
    const weights = top.map((s) => Math.exp((s.score - top[0].score) / temperature));
    let r = Math.random() * weights.reduce((a, b) => a + b, 0);
    for (let i = 0; i < top.length; i++) {
        r -= weights[i];
        if (r <= 0) return top[i].id;
    }
    return top[0].id;
};
