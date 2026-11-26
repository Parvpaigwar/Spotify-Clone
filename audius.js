// "Plays with screen off": a full-length copy of an iTunes song on Audius, uploaded by the artist's own
// VERIFIED account (rules in audiusMatch.js). It plays through our <audio> engine, so it keeps going on a
// locked phone, unlike the YouTube embed (which must stay visible). The listener only sees a small label.
//
// Audius public API (https://docs.audius.co): https://api.audius.co/v1/…, read-only, CORS open.
// Every request carries app_name; VITE_AUDIUS_API_KEY (optional, free from api.audius.co/plans, safe in
// client code) is sent as api_key when set. Free plan: 10 requests/s. We stay far below that:
// results (hits AND misses) are cached for 7 days, the same lookup never runs twice at once, and
// background look-ups (cards, queue) go one request per second, only when the browser is idle.
import { findArtistAccounts, findMatch } from "./audiusMatch";

const API = "https://api.audius.co";
const APP_NAME = "Marrow";
const API_KEY = import.meta.env.VITE_AUDIUS_API_KEY || "";

const MATCH_KEY = "audiusMatchLS"; // song id -> { at, hit: { audiusId, title, artist, duration } | null }
const ARTIST_KEY = "audiusArtistLS"; // folded artist name -> { at, accounts: [{ id, handle, name }] }
const TTL = 7 * 24 * 3600 * 1000;
const MAX_MATCHES = 600;
const MAX_ARTISTS = 400;

let disabled = false; // the API refused us (e.g. key rules changed): stop asking for this visit

const isItunes = (id) => String(id).startsWith("itunes:");
const params = (extra = {}) => new URLSearchParams({ ...extra, app_name: APP_NAME, ...(API_KEY ? { api_key: API_KEY } : {}) });

export const audiusStreamUrl = (audiusId) => `${API}/v1/tracks/${encodeURIComponent(audiusId)}/stream?${params()}`;

// ---------- localStorage caches ----------
const read = (key) => {
    try {
        return JSON.parse(localStorage.getItem(key)) || {};
    } catch {
        return {};
    }
};
const write = (key, map, max) => {
    const newest = Object.entries(map).sort((a, b) => b[1].at - a[1].at).slice(0, max);
    try {
        localStorage.setItem(key, JSON.stringify(Object.fromEntries(newest)));
    } catch {
        localStorage.removeItem(key); // storage full: start over
    }
};
const fresh = (entry) => entry && Date.now() - entry.at < TTL;
const remember = (key, max, name, value) => {
    const map = read(key);
    map[name] = { at: Date.now(), ...value };
    write(key, map, max);
};

// ---------- requests: foreground right away, background one per second in idle time ----------
const GAP = 1000;
let lastBackground = 0;
const backlog = []; // waiting background requests: { run }
let pumping = false;
const idle = () =>
    new Promise((resolve) => (window.requestIdleCallback ? requestIdleCallback(resolve, { timeout: 4000 }) : setTimeout(resolve, 200)));
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const fetchJson = async (path, query) => {
    if (disabled) throw new Error("Audius disabled");
    const res = await fetch(`${API}${path}?${params(query)}`);
    if (res.status === 401 || res.status === 403) disabled = true;
    if (!res.ok) throw new Error(`Audius ${res.status}`);
    return res.json();
};
const pump = async () => {
    if (pumping) return;
    pumping = true;
    while (backlog.length) {
        await wait(Math.max(0, lastBackground + GAP - Date.now()));
        await idle();
        const task = backlog.shift();
        if (await task.run()) lastBackground = Date.now(); // skipped tasks don't use up a slot
    }
    pumping = false;
};
// stillWanted(): checked right before the request; false (the card left the page, already known…) = skip it
const backgroundJson = (stillWanted) => (path, query) =>
    new Promise((resolve, reject) => {
        backlog.push({
            run: async () => {
                if (!stillWanted()) {
                    reject(new Error("no longer needed"));
                    return false;
                }
                await fetchJson(path, query).then(resolve, reject);
                return true;
            },
        });
        pump();
    });

// ---------- lookups ----------
const inFlight = new Map(); // dedupe: key -> Promise

const accountsFor = (getJson) => async (artist) => {
    const name = artist.trim().toLowerCase();
    const cached = read(ARTIST_KEY)[name];
    if (fresh(cached)) return cached.accounts;
    const key = `artist:${name}:${getJson === fetchJson ? "now" : "idle"}`; // a play never waits behind the idle queue
    if (!inFlight.has(key)) {
        inFlight.set(
            key,
            findArtistAccounts(artist, getJson)
                .then((accounts) => {
                    remember(ARTIST_KEY, MAX_ARTISTS, name, { accounts });
                    return accounts;
                })
                .finally(() => inFlight.delete(key))
        );
    }
    return inFlight.get(key);
};

// song: a songsLS entry ({ id, songName, songSinger, duration }) or a card song ({ id, name, singer, duration })
const asQuery = (song) => ({ name: song.songName ?? song.name, singer: song.songSinger ?? song.singer, duration: song.duration });

const withStream = (hit) => (hit ? { ...hit, streamUrl: audiusStreamUrl(hit.audiusId) } : null);

// Sync, cache only: { audiusId, title, artist, streamUrl } / null (known: no match) / undefined (not looked up yet)
const cachedMatch = (id) => {
    const entry = read(MATCH_KEY)[String(id)];
    return fresh(entry) ? withStream(entry.hit) : undefined;
};

// true if this iTunes song is known to have a verified Audius version (so it can play with the screen off)
export const knownBackgroundVersion = (id) => Boolean(isItunes(id) && cachedMatch(id));

// The verified Audius version of an iTunes song, or null. { background: true } = throttled, idle-time request.
export const findAudiusVersion = (song, { background = false, soon = false, stillWanted = () => true } = {}) => {
    if (!song || !isItunes(song.id) || disabled) return Promise.resolve(null);
    const known = cachedMatch(song.id);
    if (known !== undefined) return Promise.resolve(known);
    // The song coming up next ({ soon }) is asked right away like a play (one song, a few requests);
    // cards wait their turn in the idle queue.
    const idleOnly = background && !soon;
    const key = `song:${song.id}:${idleOnly ? "idle" : "now"}`;
    if (!inFlight.has(key)) {
        // a play may have found it meanwhile: then the idle look-up stops asking
        const getJson = idleOnly ? backgroundJson(() => stillWanted() && cachedMatch(song.id) === undefined) : fetchJson;
        inFlight.set(
            key,
            findMatch(asQuery(song), { getJson, accountsFor: accountsFor(getJson) })
                .then((hit) => {
                    remember(MATCH_KEY, MAX_MATCHES, String(song.id), { hit });
                    if (hit) found.forEach((cb) => cb(String(song.id)));
                    return withStream(hit);
                })
                .catch((error) => {
                    // network / API trouble / not needed any more: nothing cached (unless another look-up found it)
                    console.debug("Audius lookup skipped:", error.message);
                    return cachedMatch(song.id) ?? null;
                })
                .finally(() => inFlight.delete(key))
        );
    }
    return inFlight.get(key);
};

// Look-up for songs on screen (cards: idle queue) or coming up next ({ soon: true }: right away). Resolves to the match or null.
export const prefetchAudiusVersion = (song, { stillWanted, soon = false } = {}) =>
    findAudiusVersion(song, { background: true, soon, ...(stillWanted ? { stillWanted } : {}) });

// cb(songId) whenever a verified version is found (by a play or a background look-up): card badges
const found = new Set();
export const onBackgroundVersionFound = (cb) => found.add(cb);

// The stream stopped working (deleted since, node trouble): forget it so the song goes back to YouTube
export const forgetAudiusVersion = (id) => remember(MATCH_KEY, MAX_MATCHES, String(id), { hit: null });
