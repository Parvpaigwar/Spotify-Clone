// Which songs can play with the screen off, and the library copy of an iTunes song.
// iTunes songs ("itunes:…") play from the YouTube embed, which must be visible, so they can't start
// while the page is hidden. Our own songs (and 30s previews when there's no YouTube key) play
// through <audio>, which keeps going on a locked phone.
import { getSongsFromLS } from "./getSongsFromLS";
import { firstArtist } from "./taste";
import { youtubeEnabled } from "./youtube";
import { knownBackgroundVersion } from "./audius";

export const isItunesId = (id) => String(id).startsWith("itunes:");

// "Shape of You (From "X") feat. Y" + "Ed Sheeran, Z" -> "shapeofyou|edsheeran"
const clean = (text = "") =>
    text
        .replace(/[([][^)\]]*(from|feat|ft\.)[^)\]]*[)\]]/gi, "")
        .replace(/\s+(feat\.?|ft\.?)\s.*$/i, "")
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, "");
const keyOf = (song) => `${clean(song.songName)}|${clean(firstArtist(song.songSinger))}`;

// songs array -> Map(key -> library song), built once per array
const indexes = new WeakMap();
const libraryIndex = (songs) => {
    if (!indexes.has(songs)) {
        const index = new Map();
        for (const song of songs) if (!isItunesId(song.id) && !index.has(keyOf(song))) index.set(keyOf(song), song);
        indexes.set(songs, index);
    }
    return indexes.get(songs);
};

// The same song from our own library (plays via <audio>), or null
export const libraryCopy = (song, songs = getSongsFromLS()) =>
    song && isItunesId(song.id) ? libraryIndex(songs).get(keyOf(song)) || null : null;

// true if this song would play through <audio> (so it can start while the page is hidden):
// our own songs, previews, iTunes songs with a library copy or a known verified Audius version (audius.js)
export const playsInBackground = (id, songs = getSongsFromLS()) => {
    const song = songs.find((s) => String(s.id) === String(id));
    if (!song) return false;
    if (!isItunesId(song.id)) return true;
    return !(youtubeEnabled && song.youtubeQuery) || Boolean(libraryCopy(song, songs)) || knownBackgroundVersion(song.id);
};
