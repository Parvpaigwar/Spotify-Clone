// One player interface over two engines:
//  - "audio":   the <audio id="audioPlayer"> element (local / Cloudinary songs, iTunes previews)
//  - "youtube": the YouTube IFrame player, shown in the Now Playing panel (#youtubeBox) (YouTube requires it to be visible, ≥200×200)
// Controls (play/pause, progress, seek, volume, "ended") go through here, so they work for both.
import { getPlaysongData } from "./getPlaysongData";
import { getSongsFromLS } from "./getSongsFromLS";
import { showToast } from "./showToast";

const audio = document.querySelector("#audioPlayer");
const youtubeBox = document.querySelector("#youtubeBox"); // the Now Playing panel (video or cover + lyrics)
let panelClosedByUser = false; // closed with ✕ → stays closed for non-YouTube songs until reopened

// Phone layout places the video just above the player bar, so keep its height in a CSS variable
const playingBar = document.querySelector("#playingBar");
new ResizeObserver(() => {
    document.documentElement.style.setProperty("--player-bar-height", `${playingBar.offsetHeight}px`);
}).observe(playingBar);

let engine = "audio";
let playToken = 0; // bumps on every new track, so late async work for an old track is ignored
let volume = 1;
let youtubeFallback = null;
let pollTimer = null;

const listeners = { time: new Set(), state: new Set(), ended: new Set() };
const emit = (type, value) => listeners[type].forEach((cb) => cb(value));

export const onTimeUpdate = (cb) => listeners.time.add(cb); // cb({ current, duration })
export const onPlayStateChange = (cb) => listeners.state.add(cb); // cb(isPlaying)
export const onEnded = (cb) => listeners.ended.add(cb);

// ---------- <audio> engine ----------
const emitAudioTime = () => {
    if (engine === "audio") emit("time", { current: audio.currentTime || 0, duration: audio.duration || 0 });
};
audio.addEventListener("timeupdate", emitAudioTime);
audio.addEventListener("loadedmetadata", emitAudioTime);
audio.addEventListener("play", () => engine === "audio" && emit("state", true));
audio.addEventListener("pause", () => engine === "audio" && emit("state", false));
audio.addEventListener("ended", () => engine === "audio" && emit("ended"));

// A song that can't load (offline, 404, Cloudinary down): skip to the next one like "ended" does,
// but stop after 3 broken songs in a row instead of skipping forever.
const MAX_ERRORS = 3;
let audioErrors = 0;
let audioAutoplay = false;
let audioFallback = null; // playAudio's { fallback }: tried once instead of skipping; returning false = skip anyway
audio.addEventListener("playing", () => (audioErrors = 0));
audio.addEventListener("error", () => {
    if (engine !== "audio" || !audioAutoplay) return; // the startup song (not playing yet) just stays in the bar
    const fallback = audioFallback;
    audioFallback = null;
    if (fallback && fallback() !== false) return;
    audioErrors += 1;
    console.warn(`Song failed to load (${audioErrors}/${MAX_ERRORS}):`, audio.currentSrc || audio.src);
    emit("state", false);
    if (audioErrors >= MAX_ERRORS) {
        audioErrors = 0;
        showToast("error");
        return;
    }
    emit("ended", { error: true });
});

// Warms the browser cache for the next song (never played; the real playback stays on #audioPlayer)
const warmer = new Audio();
warmer.preload = "auto";
warmer.muted = true;
export const preloadNext = (url) => {
    if (!url) return;
    const href = new URL(url, location.href).href;
    if (warmer.src === href || audio.src === href) return;
    warmer.src = href;
    warmer.load();
};

// ---------- YouTube engine ----------
let youtubeApi = null;
const loadYouTubeApi = () =>
    (youtubeApi ??= new Promise((resolve, reject) => {
        if (window.YT?.Player) return resolve(window.YT);
        const previous = window.onYouTubeIframeAPIReady;
        window.onYouTubeIframeAPIReady = () => {
            previous?.();
            resolve(window.YT);
        };
        const script = document.createElement("script");
        script.src = "https://www.youtube.com/iframe_api";
        script.onerror = () => {
            youtubeApi = null;
            reject(new Error("YouTube player failed to load"));
        };
        document.head.append(script);
    }));

let ytPlayer = null;
let ytPlayerReady = null;
const getYouTubePlayer = () => {
    ytPlayerReady ??= loadYouTubeApi().then(
        (YT) =>
            new Promise((resolve) => {
                ytPlayer = new YT.Player("ytPlayer", {
                    width: 356,
                    height: 200,
                    // controls: 0 hides YouTube's own buttons (our player bar has them);
                    // iv_load_policy: 3 hides annotations; cc_load_policy: 1 turns on the
                    // video's captions (often the lyrics). The video itself stays visible.
                    playerVars: { playsinline: 1, rel: 0, controls: 0, disablekb: 1, iv_load_policy: 3, cc_load_policy: 1 },
                    events: {
                        onReady: () => resolve(ytPlayer),
                        onStateChange: (e) => {
                            if (engine !== "youtube") return;
                            if (e.data === YT.PlayerState.PLAYING) {
                                if (document.visibilityState === "hidden") return pauseHiddenYouTube(); // never plays hidden
                                emit("state", true);
                            }
                            if (e.data === YT.PlayerState.PAUSED) emit("state", false);
                            if (e.data === YT.PlayerState.ENDED) {
                                emit("state", false);
                                emit("ended");
                            }
                        },
                        // e.g. the video owner blocked embedding → play the preview instead
                        onError: () => engine === "youtube" && youtubeFallback?.(),
                    },
                });
            })
    );
    ytPlayerReady.catch(() => (ytPlayerReady = null));
    return ytPlayerReady;
};

const stopYouTube = () => {
    clearInterval(pollTimer);
    ytPlayer?.stopVideo?.();
};

// The panel shows the YouTube video ("youtube") or the cover + spinning record ("audio")
const setPanelMode = (mode) => {
    youtubeBox.dataset.mode = mode;
};

// ---------- leaving the page while a YouTube song plays ----------
// YouTube may only play while visible. When the page is hidden we pause it, remember where it was
// (localStorage resumeLS = { id, time }) and offer to pick it up again when the listener is back.
const RESUME_KEY = "resumeLS";
let ytWanted = false; // a YouTube song is meant to be playing (not paused by the listener)
let pendingYouTube = null; // { videoId, fallback }: picked while the page was hidden, not loaded yet

const currentSongId = () => {
    const history = getPlaysongData();
    return history[history.length - 1];
};
const readResume = () => {
    try {
        const saved = JSON.parse(localStorage.getItem(RESUME_KEY));
        return saved && String(saved.id) === String(currentSongId()) ? saved : null;
    } catch {
        return null;
    }
};
const clearResume = () => localStorage.removeItem(RESUME_KEY);

const pauseHiddenYouTube = () => {
    ytPlayer?.pauseVideo?.();
    emit("state", false);
};

const onPageHidden = () => {
    if (engine !== "youtube" || !ytWanted) return;
    const time = pendingYouTube ? pendingYouTube.start : ytPlayer?.getCurrentTime?.() || 0;
    localStorage.setItem(RESUME_KEY, JSON.stringify({ id: currentSongId(), time }));
    ytWanted = false;
    pauseHiddenYouTube();
};

// A YouTube song picked (or finished loading) while the page is hidden: don't load it now;
// it waits for the listener to come back and tap the toast or Play.
const deferYouTube = (videoId, fallback, start) => {
    pendingYouTube = { videoId, fallback, start };
    ytWanted = true;
    onPageHidden();
};

const formatTime = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`;
const onPageVisible = () => {
    const saved = readResume();
    if (!saved) return;
    const song = getSongsFromLS().find((s) => String(s.id) === String(saved.id));
    showToast("resume", song?.songName, { time: formatTime(saved.time), onClick: resumeYouTube });
};

// Click on the "resume" toast or Play: continue the YouTube song where it stopped (the page is visible now)
const resumeYouTube = () => {
    const saved = readResume();
    clearResume();
    document.querySelector(".toast.is-action")?.remove();
    if (engine !== "youtube" || document.visibilityState === "hidden") return;
    if (pendingYouTube) {
        const { videoId, fallback } = pendingYouTube;
        playYouTube(videoId, { fallback, start: saved?.time || 0 });
        return;
    }
    if (!ytPlayer) return;
    ytWanted = true;
    youtubeBox.hidden = false; // the video must be visible while it plays
    if (saved) ytPlayer.seekTo(saved.time, true);
    ytPlayer.playVideo();
};

const onVisibilityChange = () => (document.visibilityState === "hidden" ? onPageHidden() : onPageVisible());
document.addEventListener("visibilitychange", onVisibilityChange);
window.addEventListener("pagehide", onPageHidden);

// ---------- public API ----------
export const playAudio = (url, { autoplay = true, fallback = null } = {}) => {
    playToken++;
    audioFallback = fallback;
    ytWanted = false;
    pendingYouTube = null;
    clearResume();
    audioAutoplay = autoplay;
    stopYouTube();
    engine = "audio";
    setPanelMode("audio");
    if (!panelClosedByUser) youtubeBox.hidden = false;
    emit("time", { current: 0, duration: 0 });
    audio.src = url;
    audio.volume = volume;
    audio.load();
    if (autoplay) {
        audio.play().catch((error) => {
            // Browsers block autoplay until the user interacts with the page
            console.warn("Playback was blocked:", error.message);
        });
    }
};

export const playYouTube = async (videoId, { fallback, start = 0 } = {}) => {
    const token = ++playToken;
    audio.pause();
    engine = "youtube";
    youtubeFallback = fallback;
    setPanelMode("youtube");
    panelClosedByUser = false;
    youtubeBox.hidden = false; // YouTube's rule: the video must be visible while it plays
    emit("time", { current: 0, duration: 0 });
    clearResume();
    if (document.visibilityState === "hidden") return deferYouTube(videoId, fallback, start); // e.g. lookup finished after the phone was locked
    pendingYouTube = null;
    ytWanted = true;
    try {
        const yt = await getYouTubePlayer();
        if (token !== playToken) return; // another song was picked meanwhile
        if (document.visibilityState === "hidden") return deferYouTube(videoId, fallback, start);
        yt.setVolume(volume * 100);
        yt.loadVideoById({ videoId, startSeconds: start });
        clearInterval(pollTimer);
        pollTimer = setInterval(() => {
            if (engine === "youtube") {
                emit("time", { current: yt.getCurrentTime() || 0, duration: yt.getDuration() || 0 });
            }
        }, 500);
    } catch (error) {
        console.warn(error);
        if (token === playToken) fallback?.();
    }
};

// Stop everything (used while looking up a YouTube video)
export const stop = () => {
    playToken++;
    ytWanted = false;
    pendingYouTube = null;
    audio.pause();
    stopYouTube();
    emit("state", false);
    emit("time", { current: 0, duration: 0 });
};

export const toggle = () => {
    if (engine === "youtube" && (pendingYouTube || readResume())) {
        resumeYouTube(); // back from a hidden page: pick up where it stopped
    } else if (engine === "youtube" && ytPlayer) {
        if (ytPlayer.getPlayerState() === window.YT.PlayerState.PLAYING) {
            ytWanted = false;
            ytPlayer.pauseVideo();
        } else {
            if (document.visibilityState === "hidden") return; // YouTube only plays while visible
            ytWanted = true;
            youtubeBox.hidden = false; // the video must be visible while it plays
            ytPlayer.playVideo();
        }
    } else if (audio.src) {
        audio.paused ? audio.play().catch(() => {}) : audio.pause();
    }
};

// Exact position right now (read every animation frame by the lyrics)
export const getPlaybackTime = () => {
    if (engine === "youtube" && ytPlayer?.getCurrentTime) {
        return { time: ytPlayer.getCurrentTime() || 0, playing: ytPlayer.getPlayerState?.() === window.YT?.PlayerState?.PLAYING };
    }
    return { time: audio.currentTime || 0, playing: !audio.paused && !audio.ended };
};

// fraction: 0..1 of the song
export const seek = (fraction) => {
    if (engine === "youtube" && ytPlayer) {
        ytPlayer.seekTo(fraction * (ytPlayer.getDuration() || 0), true);
    } else if (audio.duration) {
        audio.currentTime = fraction * audio.duration;
    }
};

// value: 0..1
export const setVolume = (value) => {
    volume = value;
    audio.volume = value;
    ytPlayer?.setVolume?.(value * 100);
};

// Close the Now Playing panel. A YouTube song pauses (it can't keep playing hidden); other songs keep playing.
const isPhone = () => window.matchMedia("(max-width: 768px)").matches;

// Phones: the panel is a full-screen sheet when "is-expanded"; collapsed, YouTube songs keep a small
// floating video (it must stay visible) and other songs show nothing.
export const closeNowPanel = () => {
    if (isPhone() && youtubeBox.classList.contains("is-expanded")) {
        youtubeBox.classList.remove("is-expanded"); // back to the small view; nothing pauses
        youtubeBox.scrollTop = 0;
        return;
    }
    if (engine === "youtube") {
        ytWanted = false;
        ytPlayer?.pauseVideo?.();
        emit("state", false);
    }
    panelClosedByUser = true;
    youtubeBox.hidden = true;
};

export const openNowPanel = () => {
    panelClosedByUser = false;
    youtubeBox.hidden = false;
    if (isPhone()) youtubeBox.classList.add("is-expanded");
    youtubeBox.scrollTop = 0; // the phone sheet scrolls; always open it at the top
    markLyricsReached();
};

// Phone sheet: "is-at-lyrics" once it's scrolled down to the lyrics card (then the card scrolls by hand)
const markLyricsReached = () =>
    youtubeBox.classList.toggle("is-at-lyrics", youtubeBox.scrollTop >= youtubeBox.scrollHeight - youtubeBox.clientHeight - 8);
youtubeBox.addEventListener("scroll", markLyricsReached, { passive: true });

export const toggleNowPanel = () => {
    const open = isPhone() ? youtubeBox.classList.contains("is-expanded") && !youtubeBox.hidden : !youtubeBox.hidden;
    return open ? closeNowPanel() : openNowPanel();
};

document.querySelector("#youtubeClose")?.addEventListener("click", closeNowPanel);
