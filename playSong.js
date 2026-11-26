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
import { findAudiusVersion, forgetAudiusVersion, knownBackgroundVersion, prefetchAudiusVersion } from "./audius";

const AUDIUS_WAIT = 2500; // ms to wait for an Audius look-up before going to YouTube (it keeps going and is cached)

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
  // YouTube may only play while visible: never start it from a hidden page (callers already avoid this).
  // A known Audius version plays through <audio>, so that one is fine.
  if (usesYouTube && document.visibilityState === "hidden" && !knownBackgroundVersion(existingsong.id)) {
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
  const fromAudius = !isPreview && knownBackgroundVersion(key);
  setNowSource(key.startsWith("itunes:") ? (isPreview ? "preview" : fromAudius ? "background" : "youtube") : "library");
  showLyrics(existingsong, { synced: !isPreview });

  // iTunes results: the artist's own verified upload on Audius (plays with the screen off), else the full
  // song from YouTube, else the 30s preview
  if (usesYouTube) {
    const playPreview = () => {
      if (myRequest !== request) return;
      showToast("youtubeFallback");
      setNowSource("preview");
      useUnsyncedLyrics();
      playAudio(existingsong.songAudio);
    };
    const playFromYouTube = async () => {
      if (myRequest !== request) return;
      if (document.visibilityState === "hidden") return; // can't start YouTube now (player.js would hold it anyway)
      setNowSource("youtube");
      stop(); // silence the previous song while we look up the video
      try {
        const videoId = await findYouTubeVideo(existingsong);
        if (myRequest !== request) return;
        if (videoId) playYouTube(videoId, { fallback: playPreview });
        else playPreview();
        warmNext();
      } catch (error) {
        console.warn("YouTube lookup failed:", error.message);
        playPreview();
      }
    };

    stop(); // silence the previous song while we look up
    const audius = await Promise.race([
      findAudiusVersion(existingsong),
      new Promise((resolve) => setTimeout(() => resolve(null), AUDIUS_WAIT)),
    ]);
    if (myRequest !== request) return;
    if (audius) {
      setNowSource("background");
      playAudio(audius.streamUrl, {
        autoplay,
        // the Audius file won't load (removed since, node down): forget it and play the song from YouTube
        fallback: () => {
          forgetAudiusVersion(existingsong.id);
          if (myRequest !== request || document.visibilityState === "hidden") return false; // just skip like any broken song
          playFromYouTube();
        },
      });
      warmNext();
      return;
    }
    await playFromYouTube();
    return;
  }

  playAudio(existingsong.songAudio, { autoplay });
  warmNext();
};

// Warm the cache for the next queued song if it plays through <audio>, so it starts without a gap.
// (Only queued songs: the up-next picker is random, so guessing its choice would load the wrong song.)
// An iTunes song coming up next: look up its Audius version now (warmed once known).
const warmNext = () => {
  const id = peekQueue();
  if (id === undefined) return;
  const songs = getSongsFromLS();
  const song = songs.find((s) => String(s.id) === String(id));
  const target = libraryCopy(song, songs) || song;
  if (!target) return;
  if (!(target.youtubeQuery && youtubeEnabled)) return preloadNext(target.songAudio);
  prefetchAudiusVersion(target, { soon: true }).then((audius) => {
    if (audius && String(peekQueue()) === String(id)) preloadNext(audius.streamUrl);
  });
};
onUpNextChange(warmNext);
