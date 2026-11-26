import { nextInQueue } from "./playQueue";
import { playSong } from "./playSong";
import { pickNext } from "./upNext";
import { getSongsFromLS } from "./getSongsFromLS";
import { playsInBackground } from "./libraryCopy";

// Next song:
//  1. "Play next" songs, then the active playlist queue (e.g. Liked Songs) — playQueue.js
//  2. otherwise the up-next picker (upNext.js): session-aware, artist-diverse, learns from skips
// Page hidden (phone locked, other tab): YouTube songs can't start, so only <audio> songs are picked;
// queued YouTube songs stay in the queue for when the page is visible again. Nothing left → just stop.
export const forwardButton = () => {
    const hidden = document.visibilityState === "hidden";
    const songs = hidden ? getSongsFromLS() : null;
    const queued = nextInQueue(hidden ? (id) => playsInBackground(id, songs) : undefined);
    if (queued !== undefined) {
        playSong(queued);
        return;
    }
    const next = pickNext({ backgroundOnly: hidden });
    if (next !== undefined) playSong(next);
};
