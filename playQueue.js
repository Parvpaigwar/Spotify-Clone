// Two queues, like Spotify:
//  - "Play next" (upNext): songs you picked with the card's Play next button. They always come first
//    (newest pick first) and survive clicking another card or starting Liked Songs.
//  - the context queue: a playlist being played in order (e.g. Liked Songs).
// When both are empty, "next" falls back to the up-next picker (upNext.js).
let upNext = [];
let queue = [];
let position = -1;
const upNextListeners = new Set();

// Subscribe to "Play next" changes (add, remove, or a song leaving it because it's about to play)
export const onUpNextChange = (cb) => upNextListeners.add(cb);
const upNextChanged = () => upNextListeners.forEach((cb) => cb([...upNext]));

export const isInUpNext = (id) => upNext.includes(String(id));

export const setQueue = (ids) => {
    queue = [...ids];
    position = 0;
};

export const clearQueue = () => {
    queue = [];
    position = -1;
};

// Put a song at the front of "Play next" (a song already waiting moves to the front)
export const playNext = (id) => {
    upNext = [String(id), ...upNext.filter((queued) => queued !== String(id))];
    upNextChanged();
};

export const removeFromUpNext = (id) => {
    if (!isInUpNext(id)) return;
    upNext = upNext.filter((queued) => queued !== String(id));
    upNextChanged();
};

// The song after the current one, without taking it (used to warm the cache), or undefined
export const peekQueue = () => upNext[0] ?? (position >= 0 ? queue[position + 1] : undefined);

// canPlay(id): false = can't play it right now (e.g. a YouTube song while the page is hidden).
// Such songs are skipped over but stay queued, in order, for later.
export const nextInQueue = (canPlay = () => true) => {
    const i = upNext.findIndex((id) => canPlay(id));
    if (i >= 0) {
        const [id] = upNext.splice(i, 1);
        upNextChanged();
        return id;
    }
    if (position >= 0 && position < queue.length - 1) {
        const p = queue.findIndex((id, index) => index > position && canPlay(id));
        if (p < 0) return undefined; // only songs that have to wait: keep them
        // Move the playable song right after the current one, so the skipped ones still come after it
        const [id] = queue.splice(p, 1);
        position += 1;
        queue.splice(position, 0, id);
        return id;
    }
    clearQueue();
    return undefined;
};
