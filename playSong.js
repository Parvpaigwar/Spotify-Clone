import { getSongsFromLS } from "./getSongsFromLS";
import { setMarqueeText } from "./marquee";
import { playAudio, playYouTube, preloadNext, stop } from "./player";
import { savingPlaySongData } from "./savingPlaySongData";
import { showToast } from "./showToast";
import { findYouTubeVideo, youtubeEnabled } from "./youtube";
import { setNowSong, setNowSource } from "./nowPanel";
import { showLyrics, useUnsyncedLyrics } from "./lyrics";
import { applyVibe } from "./moods";
import { recordTaste } from "./taste";
import { setMediaSong } from "./mediaSession";
import { onUpNextChange, peekQueue, removeFromUpNext } from "./playQueue";
import { libraryCopy } from "./libraryCopy";

let request = 0; // latest playSong call; older YouTube lookups are ignored

export const playSong = async (id, { autoplay = true } = {}) => {
  const arrLocalStoragesong = getSongsFromLS();
  // IDs: numbers for local songs, strings like "itunes:123" for search results
  const existingsong = arrLocalStoragesong.find((currsong) => String(currsong.id) === String(id));

  if (!existingsong) {
    console.error(`Song ${id} not found in local storage.`);
    return;
  }

  // An iTunes song we also have in our own library: play our copy (<audio>: works with the screen off, no YouTube quota)
  const copy = libraryCopy(existingsong, arrLocalStoragesong);
  if (copy) {
    removeFromUpNext(existingsong.id);
    return playSong(copy.id, { autoplay });
  }

  const usesYouTube = Boolean(existingsong.youtubeQuery && youtubeEnabled && autoplay);
  // YouTube may only play while visible: never start it from a hidden page (callers already avoid this)
  if (usesYouTube && document.visibilityState === "hidden") {
    console.warn(`Not starting YouTube song ${id} while the page is hidden.`);
    return;
  }

  const myRequest = ++request;
  savingPlaySongData(existingsong.id);
  removeFromUpNext(existingsong.id); // started by any route (card, search, Liked Songs, back) → no longer waiting in Play next

  // Long names scroll side to side instead of being cut off
  setMarqueeText(document.querySelector("#playingBarName"), existingsong.songName);
  setMarqueeText(document.querySelector("#playingBarSinger"), existingsong.songSinger);
  document.querySelector("#playingBarImage").src = existingsong.songImage;
  setNowSong(existingsong);
  setMediaSong(existingsong); // phone notification / lock screen
  applyVibe(existingsong); // vehicle + colours for this song's mood
  if (autoplay) recordTaste(existingsong, "play");

  // Where it plays from + lyrics (30s previews start mid-song, so their lyrics can't be synced)
  const key = String(existingsong.id);
  const isPreview = key.startsWith("itunes:") && !(youtubeEnabled && existingsong.youtubeQuery && autoplay);
  setNowSource(key.startsWith("itunes:") ? (isPreview ? "preview" : "youtube") : "library");
  showLyrics(existingsong, { synced: !isPreview });

  // iTunes results: play the full song from YouTube, fall back to the 30s preview
  if (usesYouTube) {
    const playPreview = () => {
      if (myRequest !== request) return;
      showToast("youtubeFallback");
      setNowSource("preview");
      useUnsyncedLyrics();
      playAudio(existingsong.songAudio);
    };
    stop(); // silence the previous song while we look up the video
    try {
      const videoId = await findYouTubeVideo(existingsong);
      if (myRequest !== request) return;
      if (videoId) {
        playYouTube(videoId, { fallback: playPreview });
      } else {
        playPreview();
      }
    } catch (error) {
      console.warn("YouTube lookup failed:", error.message);
      playPreview();
    }
    return;
  }

  playAudio(existingsong.songAudio, { autoplay });
  warmNext();
};

// Warm the cache for the next queued song if it plays through <audio>, so it starts without a gap.
// (Only queued songs: the up-next picker is random, so guessing its choice would load the wrong song.)
const warmNext = () => {
  const id = peekQueue();
  if (id === undefined) return;
  const songs = getSongsFromLS();
  const song = songs.find((s) => String(s.id) === String(id));
  const target = libraryCopy(song, songs) || song;
  if (!target || (target.youtubeQuery && youtubeEnabled)) return;
  preloadNext(target.songAudio);
};
onUpNextChange(warmNext);
