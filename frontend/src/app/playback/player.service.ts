// The player (port of the old player.js; ≈ SimpMusic's MediaPlayerInterface, browser edition). Two engines:
//  - "audio":   the <audio id="audioPlayer"> element. Marrow's own files, iTunes previews, and YouTube Music songs
//               in app / server mode (core/mode.ts): a googlevideo URL resolved on the device, or Django's
//               /api/v1/stream proxy. Keeps playing with the screen off.
//  - "youtube": the IFrame player in the Now Playing panel (#ytPlayer), web mode only: the website plays full
//               songs found with the YouTube Data API. Its rules: shown in the page (≥200×200) while it plays, never
//               hidden by us. It keeps playing (and autoplay goes on) in a background browser tab.
// Controls (play/pause, progress, seek, volume, "ended") go through here, so they work for both. The <audio>
// element is rendered by the player bar (inside #player) and looked up lazily by id; #ytPlayer by the Now Playing
// panel. Panel state (hidden / data-mode / is-expanded) is written to UiStateService instead of the element.
import { dataSaverOn } from '../core/data-use';
import { isApp } from '../core/mode';
import { DOCUMENT, Injectable, Injector, afterNextRender, inject, NgZone } from '@angular/core';
import { UiStateService } from '../core/ui-state.service';
import { ToastService } from '../ui/toast.service';
import { audioRoute, prepareCrossOrigin } from '../core/audio-route';
import { smoothly } from '../core/view-transition';
import { describeUrl, playLog } from './playback-log';

type Listener = (value?: any) => void;

/** Lets the equalizer play a URL through another source (playback/equalizer/: a same-origin MediaSource in the
 *  native app, so the element can go through Web Audio). map() returns the src to use instead, or null = as is. */
export interface SourceHook {
  map(url: string, el: HTMLAudioElement): string | null;
  /** would map() take this URL? (then the preload warmer leaves it alone) */
  takes(url: string): boolean;
  /** the element's source is going away (new song / lookup): stop feeding the old one */
  release(): void;
  /** the next song (a URL takes() accepts): fetch it ahead in the hook's own way (after the current one is loaded) */
  prefetch?(url: string): void;
  /** the hook's stream is receiving bytes right now (the start watchdog gives it more time) */
  busy?(): boolean;
}

const MAX_ERRORS = 3;
// Autoplay watchdog: a song that was told to play but hasn't started after this long counts as failed (fresh link
// once, then the next song). Seen on phones: the link request or the stream hangs and the bar sits at 0:00 forever.
const START_TIMEOUT = 15_000;
// Play pressed while the next song's link has been loading for longer than this: start that song again.
const STALE_LOOKUP = 4_000;
// Play on a paused song (player bar, lock screen, notification, headset): if it hasn't moved on after this long, the
// old link / connection is dead (paused too long: link expired, the phone changed IP or network, the WebView dropped
// the stream) → a fresh link, continuing at the same second. At most RESUME_RETRIES fresh links per Play press.
const RESUME_TIMEOUT = 10_000;
const RESUME_RETRIES = 2;
// A googlevideo link that expires sooner than this is replaced before Play even tries it
const LINK_MARGIN_MS = 60_000;

/** Unix time (ms) a googlevideo link stops working (its expire= parameter), or null if it has none. */
export const linkExpiry = (url: string): number | null => {
  const m = /[?&]expire=(\d+)/.exec(url || '');
  return m ? Number(m[1]) * 1000 : null;
};
// A watchdog timer that fires much later than asked (background tab: Chrome throttles timers to once a second, or
// once a minute after 5 min hidden and silent; a frozen page fires them all at once when it thaws) hasn't measured
// a real stall: the media had no chance to run either. Then it looks again after this many awake seconds.
const LATE_BY = 5_000;
const LATE_GRACE = 4_000;

@Injectable({ providedIn: 'root' })
export class PlayerService {
  private readonly document = inject(DOCUMENT);
  private readonly injector = inject(Injector);
  private readonly zone = inject(NgZone);
  private readonly ui = inject(UiStateService);
  private readonly toast = inject(ToastService);

  private panelClosedByUser = false; // closed with ✕ → stays closed for non-YouTube songs until reopened

  private engine: 'audio' | 'youtube' = 'audio';
  private playToken = 0; // bumps on every new track, so late async work for an old track is ignored
  private volume = 1;
  private fade = 1; // sleep timer fade-out (playback/sleep-timer): multiplies the listener's volume, never saved
  private youtubeFallback: (() => any) | null = null;
  private pollTimer: any = null;

  private readonly listeners: Record<'time' | 'state' | 'ended' | 'loading' | 'seek', Set<Listener>> = {
    time: new Set(),
    state: new Set(),
    ended: new Set(),
    loading: new Set(),
    seek: new Set(),
  };
  private loadingTimer: any = null;
  private emit(type: 'time' | 'state' | 'ended' | 'loading' | 'seek', value?: any) {
    if (type === 'loading') {
      // never spin forever (a stalled network, a lookup that never answers)
      clearTimeout(this.loadingTimer);
      if (value) this.loadingTimer = setTimeout(() => this.emit('loading', false), 20000);
    }
    this.listeners[type].forEach((cb) => cb(value));
  }

  /** A song was picked to play: show the loading ring right away, before its link / video is even known. */
  markLoading = (loading: boolean) => this.emit('loading', loading);

  onTimeUpdate = (cb: (t: { current: number; duration: number }) => void) => this.listeners.time.add(cb); // cb({ current, duration })
  onPlayStateChange = (cb: (isPlaying: boolean) => void) => this.listeners.state.add(cb); // cb(isPlaying)
  onEnded = (cb: (info?: { error?: boolean }) => void) => this.listeners.ended.add(cb);
  /** true while the audio waits for data (server resolving the stream, buffering). */
  onLoading = (cb: (loading: boolean) => void) => this.listeners.loading.add(cb);
  /** A jump to another time (seek bar, lyrics, Previous's restart): cb(seconds). Jam (jam/jam.service.ts) shares it. */
  onSeek = (cb: (seconds: number) => void) => this.listeners.seek.add(cb);

  // ---------- <audio> engine ----------
  // A song that can't load (offline, 404, backend down, link expired): skip to the next one like "ended" does,
  // but stop after 3 broken songs in a row instead of skipping forever.
  private audioErrors = 0;
  private audioAutoplay = false;
  private audioFallback: ((reason?: 'error' | 'timeout') => any) | null = null; // playAudio's { fallback }: tried once instead of skipping; returning false = skip anyway
  private audioStarted = false; // the current track fired 'playing' at least once
  private startTimer: any = null;
  private lookupSince = 0; // > 0 while PlaySongService looks up the current song's audio link (markLookup)
  // PlaySongService: start the current song again (resumeAt = continue at that second with a fresh link).
  // Returns false when it can't (then the player loads the same link again itself).
  private reloadCurrent: ((info: { broken: boolean; resumeAt?: number }) => boolean | void) | null = null;
  private wantPlay = false; // the listener wants the current <audio> song to play (false after Pause / stop)
  private lastTime = 0; // last position the current <audio> song reached (currentTime can read 0 after a dead stream)
  private resumeTimer: any = null;
  private resumeTries = 0; // fresh-link retries since the last Play press / since the song last really played
  private sourceHook: SourceHook | null = null;
  private requestedUrl = ''; // the URL playAudio was given (the element may play a blob: made from it)

  private audioEl: HTMLAudioElement | null = null;
  /** The <audio id="audioPlayer"> in the player bar (exists after the first render). Listeners are attached once. */
  private get audio(): HTMLAudioElement {
    if (this.audioEl) return this.audioEl;
    let el = this.document.getElementById('audioPlayer') as HTMLAudioElement | null;
    if (!el) {
      // Shouldn't happen (the shell plays only after the view is rendered); keep working with a detached element
      console.warn('#audioPlayer not rendered yet; using a detached <audio>.');
      el = new Audio();
    }
    this.audioEl = el;
    this.attachAudioListeners(el);
    return el;
  }

  private attachAudioListeners(audio: HTMLAudioElement) {
    const isAudio = () => this.engine === 'audio';
    const emitAudioTime = () => {
      if (!isAudio()) return;
      if (this.audioStarted && audio.currentTime > 0) this.lastTime = audio.currentTime;
      this.emit('time', { current: audio.currentTime || 0, duration: audio.duration || 0 });
    };
    // Time updates (~4 a second) run outside Angular: every listener updates the DOM or a signal itself, so a full
    // app change detection on each one would only steal frames from the animations (ride lane, lyrics, home).
    this.zone.runOutsideAngular(() => {
      audio.addEventListener('timeupdate', emitAudioTime);
      audio.addEventListener('loadedmetadata', emitAudioTime);
    });
    audio.addEventListener('play', () => isAudio() && this.emit('state', true));
    audio.addEventListener('pause', () => {
      if (!isAudio()) return;
      this.emit('loading', false);
      this.emit('state', false);
    });
    audio.addEventListener('ended', () => isAudio() && this.emit('ended'));
    audio.addEventListener('playing', () => {
      this.audioErrors = 0;
      this.audioStarted = true;
      this.resumeTries = 0;
      clearTimeout(this.startTimer);
      this.emit('loading', false);
    });
    audio.addEventListener('waiting', () => {
      playLog('media', `waiting at ${audio.currentTime.toFixed(1)} s`);
      this.emit('loading', true);
    });
    audio.addEventListener('playing', () => playLog('media', `playing at ${audio.currentTime.toFixed(1)} s / ${(audio.duration || 0).toFixed(0)} s`));
    audio.addEventListener('stalled', () => playLog('media', `stalled at ${audio.currentTime.toFixed(1)} s`));
    audio.addEventListener('seeking', () => playLog('media', `seeking to ${audio.currentTime.toFixed(1)} s`));
    audio.addEventListener('pause', () => playLog('media', `pause at ${audio.currentTime.toFixed(1)} s`));
    audio.addEventListener('canplay', () => this.emit('loading', false));
    audio.addEventListener('error', () => {
      if (!audio.hasAttribute('src')) return; // src removed on purpose (link lookup), not a broken song ('' = broken)
      playLog('media', `error code ${audio.error?.code} at ${audio.currentTime.toFixed(1)} s (${describeUrl(audio.currentSrc)})`, true);
      // A song that already played and is meant to play (Play after a long pause, or the link died mid-song):
      // a fresh link at the same second, instead of the song from 0:00 / the next song
      if (isAudio() && this.audioStarted && this.wantPlay) {
        const at = this.positionNow();
        console.warn(`[media] stream error (code ${audio.error?.code}) at ${at.toFixed(1)} s`);
        if (this.recoverAt(at, `error ${audio.error?.code}`)) return;
      } else if (isAudio() && this.audioStarted) {
        // Paused by the listener and the link died meanwhile: stay paused (never start music by itself);
        // the next Play sees the error (audioStuck) and continues at the same second with a fresh link
        console.info(`[media] stream error while paused (code ${audio.error?.code}): fresh link on the next Play`);
        clearTimeout(this.startTimer);
        this.emit('loading', false);
        return;
      }
      this.audioFailed();
    });
  }

  // The current <audio> song can't play (load error, or the start watchdog fired): its fallback once (e.g. a fresh
  // link), else skip like "ended" does, but stop after 3 broken songs in a row instead of skipping forever.
  private audioFailed(reason: 'error' | 'timeout' = 'error') {
    const audio = this.audio;
    clearTimeout(this.startTimer);
    this.emit('loading', false);
    if (this.engine !== 'audio' || !this.audioAutoplay) return; // the startup song (not playing yet) just stays in the bar
    const fallback = this.audioFallback;
    this.audioFallback = null;
    playLog('recover', `song failed (${reason})${fallback ? ': its fallback' : ''}`, true);
    if (fallback && fallback(reason) !== false) return;
    this.audioErrors += 1;
    console.warn(`Song failed to load (${this.audioErrors}/${MAX_ERRORS}):`, audio.currentSrc || audio.src);
    this.emit('state', false);
    if (this.audioErrors >= MAX_ERRORS) {
      this.audioErrors = 0;
      this.toast.showToast('error');
      return;
    }
    this.emit('ended', { error: true });
  }

  // Autoplay watchdog (see START_TIMEOUT). Buffering with data (readyState ≥ 3) is left alone.
  // A MediaSource that is still receiving bytes (slow phone network) gets one more START_TIMEOUT.
  private armStartWatchdog(extended = false) {
    clearTimeout(this.startTimer);
    const token = this.playToken;
    this.startTimer = this.watchdog(START_TIMEOUT, () => {
      const audio = this.audio;
      if (token !== this.playToken || this.engine !== 'audio' || this.audioStarted || audio.paused) return false;
      return audio.readyState < 3;
    }, () => {
      if (!extended && this.sourceHook?.busy?.()) {
        playLog('media', `not started after ${START_TIMEOUT / 1000} s but bytes are arriving: waiting longer`);
        return this.armStartWatchdog(true);
      }
      console.warn('Song did not start in time:', this.audio.currentSrc || this.audio.src);
      playLog('media', `did not start in time (readyState ${this.audio.readyState})`, true);
      this.audioFailed('timeout');
    });
  }

  // One watchdog timer measured in real elapsed time (performance.now). stuck() → true = still not started. A timer
  // that came LATE_BY too late (throttled / frozen page) checks again after LATE_GRACE before calling it a stall.
  private watchdog(ms: number, stuck: () => boolean, fail: () => void): any {
    const armed = performance.now();
    return setTimeout(() => {
      if (!stuck()) return;
      if (performance.now() - armed > ms + LATE_BY) {
        this.startTimer = setTimeout(() => stuck() && fail(), LATE_GRACE);
        return;
      }
      fail();
    }, ms);
  }

  /** PlaySongService: how to start the current song again (used when Play is pressed on a song that never loaded,
   *  and with resumeAt to continue a song whose link / stream died while it was paused). */
  setReloadCurrent = (fn: (info: { broken: boolean; resumeAt?: number }) => boolean | void) => (this.reloadCurrent = fn);

  /** Where the current <audio> song is (or was, before its stream died). */
  private positionNow(): number {
    const t = this.audio.currentTime;
    return t > 0 ? t : this.lastTime;
  }
  /** Same, for PlaySongService's fresh-link fallback (0 for a song that never got going). */
  resumePosition = (): number => (this.engine === 'audio' ? this.positionNow() : 0);

  private cancelResume() {
    clearTimeout(this.resumeTimer);
    this.resumeTimer = null;
  }

  /** Continue the current <audio> song at `at` seconds with a fresh link. false = no retries left (caller gives up). */
  private recoverAt(at: number, why: string): boolean {
    this.cancelResume();
    if (this.resumeTries >= RESUME_RETRIES) {
      console.warn(`[media] still not playing after ${RESUME_RETRIES} fresh links (${why})`);
      return false;
    }
    this.resumeTries += 1;
    this.wantPlay = true;
    this.audioAutoplay = true;
    console.warn(`[media] resume failed (${why}): fresh link, continuing at ${at.toFixed(1)} s (try ${this.resumeTries}/${RESUME_RETRIES})`);
    playLog('recover', `fresh link at ${at.toFixed(1)} s (${why}, try ${this.resumeTries})`, true);
    const src = this.requestedUrl || this.audio.currentSrc || this.audio.getAttribute('src') || '';
    const fallback = this.audioFallback;
    if (this.reloadCurrent?.({ broken: true, resumeAt: at }) === false || !this.reloadCurrent) {
      // No way to look the song up again (e.g. a website preview): load the same address again at that second
      if (!src) return false;
      this.playAudio(src, { autoplay: true, startAt: at, fallback });
    }
    return true;
  }

  private giveUpResume() {
    this.cancelResume();
    this.wantPlay = false;
    const audio = this.audio;
    if (!audio.paused) audio.pause();
    this.emit('loading', false);
    this.emit('state', false); // the lock screen / notification show Play again
    this.toast.showToast('error');
  }

  /** Play pressed on a paused <audio> song: play it, and make sure it really moves (see RESUME_TIMEOUT). */
  private resumeAudio() {
    const audio = this.audio;
    const at = this.positionNow();
    this.audioAutoplay = true; // the startup song: from now on a load error skips like any other
    this.wantPlay = true;
    this.resumeTries = 0; // a press by the listener always gets its own retries
    this.cancelResume();
    const expiry = linkExpiry(this.requestedUrl || audio.currentSrc || audio.getAttribute('src') || '');
    if (expiry !== null && expiry - Date.now() < LINK_MARGIN_MS && this.reloadCurrent) {
      console.info(`[media] link expired while paused: fresh link at ${at.toFixed(1)} s`);
      if (this.recoverAt(at, 'link expired')) return;
    }
    console.info(`[media] resume at ${at.toFixed(1)} s (readyState ${audio.readyState}, networkState ${audio.networkState})`);
    const token = this.playToken;
    this.resumeTimer = setTimeout(() => {
      this.resumeTimer = null;
      if (token !== this.playToken || this.engine !== 'audio' || !this.wantPlay) return;
      if (!audio.paused && audio.currentTime > at + 0.5) return; // it plays
      console.warn(
        `[media] Play did nothing for ${RESUME_TIMEOUT / 1000} s (paused ${audio.paused}, readyState ${audio.readyState}, ` +
          `networkState ${audio.networkState}, at ${audio.currentTime.toFixed(1)} s)`,
      );
      if (!this.recoverAt(at, 'timeout')) this.giveUpResume();
    }, RESUME_TIMEOUT);
    audio.play().catch((error) => {
      if (token !== this.playToken || !this.wantPlay) return;
      if (error?.name === 'AbortError') return; // a newer load / pause interrupted it (the timer above still watches)
      console.warn(`[media] play() was refused: ${error?.name} ${error?.message}`);
      if (error?.name === 'NotAllowedError') {
        // Autoplay policy (no user gesture; the app's WebView allows it): a fresh link wouldn't help
        this.cancelResume();
        this.wantPlay = false;
        this.emit('loading', false);
        this.emit('state', false);
        return;
      }
      if (!this.recoverAt(at, error?.name || 'play() failed')) this.giveUpResume();
    });
  }

  /** PlaySongService is looking up the next song's audio link: silence the old song so Play can't restart it. */
  markLookup = () => {
    this.playToken++;
    clearTimeout(this.startTimer);
    this.lookupSince = Date.now();
    this.cancelResume();
    this.lastTime = 0;
    this.ytWanted = false;
    this.stopYouTube();
    this.engine = 'audio';
    this.setPanelMode('audio');
    const audio = this.audio;
    audio.pause();
    this.sourceHook?.release();
    this.requestedUrl = '';
    playLog('src', 'cleared (looking up the next link)');
    audio.removeAttribute('src'); // the finished song must not restart from Play
    audio.load();
    this.audioStarted = false;
    this.emit('state', false);
    this.emit('time', { current: 0, duration: 0 });
    this.emit('loading', true);
  };

  /** A song that was already playing waits for data (buffering mid-song): Pause must pause it, not cancel it. */
  rebuffering = (): boolean => this.engine === 'audio' && this.audioStarted && !this.lookupSince && !this.audio.paused;

  /** The current <audio> song never got going: no source, a load error, nothing loaded, or a link lookup that hangs. */
  private audioStuck(): boolean {
    const audio = this.audio;
    if (this.lookupSince) return Date.now() - this.lookupSince > STALE_LOOKUP;
    if (!audio.hasAttribute('src') || audio.error) return true;
    return !this.audioStarted && audio.readyState === 0 && audio.currentTime === 0;
  }

  // Warms the next song (never played; the real playback stays on #audioPlayer). For YouTube Music songs this
  // makes the backend resolve + cache the stream now, so the next song starts without the extraction delay.
  private readonly warmer = (() => {
    const warmer = new Audio();
    warmer.preload = 'auto';
    warmer.muted = true;
    return warmer;
  })();
  preloadNext = (url: string) => {
    if (!url) return;
    const href = new URL(url, location.href).href;
    if (this.warmer.src === href || this.audio.src === href || this.requestedUrl === href) return;
    // fed through a MediaSource: warming the direct URL is wasted; the hook fetches it once the current song is in
    if (this.sourceHook?.takes(href)) return void this.sourceHook.prefetch?.(href);
    prepareCrossOrigin(this.warmer, href); // same CORS mode as #audioPlayer, so the warmed bytes are reused
    this.warmer.preload = dataSaverOn() ? 'metadata' : 'auto'; // Data saver: only the file's first bytes
    this.warmer.src = href;
    this.warmer.load();
  };

  // ---------- YouTube engine ----------
  private youtubeApi: Promise<any> | null = null;
  private loadYouTubeApi = () =>
    (this.youtubeApi ??= new Promise((resolve, reject) => {
      const w = window as any;
      if (w.YT?.Player) return resolve(w.YT);
      const previous = w.onYouTubeIframeAPIReady;
      w.onYouTubeIframeAPIReady = () => {
        previous?.();
        resolve(w.YT);
      };
      const script = this.document.createElement('script');
      script.src = 'https://www.youtube.com/iframe_api';
      script.onerror = () => {
        this.youtubeApi = null;
        reject(new Error('YouTube player failed to load'));
      };
      this.document.head.append(script);
    }));

  private ytPlayer: any = null;
  private ytPlayerReady: Promise<any> | null = null;
  private getYouTubePlayer = () => {
    this.ytPlayerReady ??= this.loadYouTubeApi().then(
      (YT) =>
        new Promise((resolve) => {
          this.ytPlayer = new YT.Player('ytPlayer', {
            width: 356,
            height: 200,
            // controls: 0 hides YouTube's own buttons (our player bar has them);
            // iv_load_policy: 3 hides annotations; cc_load_policy: 1 turns on the
            // video's captions (often the lyrics). The video itself stays visible.
            playerVars: { playsinline: 1, rel: 0, controls: 0, disablekb: 1, iv_load_policy: 3, cc_load_policy: 1 },
            events: {
              onReady: () => resolve(this.ytPlayer),
              onStateChange: (e: any) => {
                if (this.engine !== 'youtube') return;
                if (e.data === YT.PlayerState.PLAYING) {
                  this.emit('loading', false);
                  this.emit('state', true);
                }
                if (e.data === YT.PlayerState.PAUSED) {
                  this.emit('loading', false);
                  this.emit('state', false);
                }
                if (e.data === YT.PlayerState.ENDED) {
                  this.emit('state', false);
                  this.emit('ended');
                }
              },
              // e.g. the video owner blocked embedding → play the preview instead
              onError: () => {
                if (this.engine !== 'youtube') return;
                this.emit('loading', false);
                this.youtubeFallback?.();
              },
            },
          });
        })
    );
    this.ytPlayerReady.catch(() => (this.ytPlayerReady = null));
    return this.ytPlayerReady;
  };

  private stopYouTube = () => {
    clearInterval(this.pollTimer);
    this.ytPlayer?.stopVideo?.();
  };

  // The panel shows the YouTube video ("youtube") or the cover + spinning record ("audio")
  private setPanelMode = (mode: 'audio' | 'youtube') => {
    this.ui.panelMode.set(mode);
  };

  // ---------- the page in the background (another tab / window in front) ----------
  // Both engines keep playing in a background tab, and autoplay goes on to the next song there (video songs too:
  // Chrome lets a tab that has had a user gesture start new media while hidden). Until 2026-12-02 a video song was
  // paused as soon as the tab was hidden (rule from 2026-11-26), which stopped the website's music whenever the
  // listener switched tabs. The video stays where it is in the page (never moved off screen or hidden by us).
  private ytWanted = false; // a video song is meant to be playing (not paused by the listener)

  constructor() {
    localStorage.removeItem('resumeLS'); // left over from the old pause-when-hidden + "resume" toast
  }

  // ---------- public API ----------
  // startAt: continue at that second (a fresh link for a song that was already playing)
  playAudio = (
    url: string,
    { autoplay = true, fallback = null as ((reason?: 'error' | 'timeout') => any) | null, startAt = 0 } = {},
  ) => {
    const audio = this.audio;
    this.playToken++;
    this.lookupSince = 0;
    this.audioStarted = false;
    this.cancelResume();
    this.wantPlay = autoplay;
    this.lastTime = startAt > 0 ? startAt : 0;
    clearTimeout(this.startTimer);
    this.audioFallback = fallback;
    this.audioAutoplay = autoplay;
    this.ytWanted = false;
    this.stopYouTube();
    this.engine = 'audio';
    this.setPanelMode('audio');
    if (!this.panelClosedByUser) this.ui.panelHidden.set(false);
    this.emit('time', { current: startAt > 0 ? startAt : 0, duration: 0 });
    if (this.warmer.src === new URL(url, location.href).href) {
      // Free the warmed connection: without load() the warmer keeps its request open, and Chrome can make the
      // real player wait for that same URL forever (seen on phones: readyState stuck at 0)
      this.warmer.removeAttribute('src');
      this.warmer.load();
    }
    // The equalizer may feed this URL through a same-origin MediaSource (native app) instead
    this.sourceHook?.release();
    this.requestedUrl = url ? new URL(url, location.href).href : '';
    const mapped = url ? this.sourceHook?.map(this.requestedUrl, audio) ?? null : null;
    // CORS mode first (core/audio-route.ts): lets the visualizer / equalizer read the sound without ever silencing it
    prepareCrossOrigin(audio, mapped || this.requestedUrl);
    playLog('src', `${mapped ? 'mediasource' : 'direct'} ${describeUrl(this.requestedUrl)}${startAt > 0 ? ` from ${startAt.toFixed(1)} s` : ''}${autoplay ? '' : ' (paused)'}`);
    audio.src = mapped || url;
    audio.volume = this.volume * this.fade;
    audio.load();
    if (startAt > 0) {
      const token = this.playToken;
      const seek = () => {
        if (token !== this.playToken) return;
        const d = audio.duration;
        audio.currentTime = Number.isFinite(d) && d > 0 ? Math.min(startAt, Math.max(0, d - 1)) : startAt;
        console.info(`[media] continuing at ${audio.currentTime.toFixed(1)} s`);
      };
      audio.addEventListener('loadedmetadata', seek, { once: true });
    }
    if (!autoplay) this.emit('loading', false); // a lookup (markLookup) may have shown the spinner
    if (autoplay) {
      this.emit('loading', true);
      this.armStartWatchdog();
      audio.play().catch((error) => {
        // Browsers block autoplay until the user interacts with the page
        if (error.name !== 'AbortError') console.warn('Playback was blocked:', error.message);
        if (error.name === 'NotAllowedError') clearTimeout(this.startTimer); // blocked ≠ broken: Play will start it
        this.emit('loading', false);
      });
    }
  };

  playYouTube = async (videoId: string, { fallback = undefined as (() => any) | undefined, start = 0 } = {}) => {
    if (isApp) return void (console.warn('[player] the video player is website-only; App mode plays on the device'), fallback ? fallback() : this.stop());
    const token = ++this.playToken;
    this.lookupSince = 0;
    clearTimeout(this.startTimer);
    this.cancelResume();
    this.wantPlay = false;
    this.audio.pause();
    this.engine = 'youtube';
    this.youtubeFallback = fallback;
    this.setPanelMode('youtube');
    this.emit('loading', true);
    this.panelClosedByUser = false;
    this.ui.panelHidden.set(false); // YouTube's rule: the video must be visible while it plays
    this.emit('time', { current: 0, duration: 0 });
    this.ytWanted = true;
    try {
      const yt = await this.getYouTubePlayer();
      if (token !== this.playToken) return; // another song was picked meanwhile
      yt.setVolume(this.volume * this.fade * 100);
      yt.loadVideoById({ videoId, startSeconds: start });
      // Watchdog: the video never started (still unstarted / cued: a phone, or a browser that refuses to start a new
      // video in a background tab) → ask it to play once more, then the song's fallback (preview, through <audio>,
      // which a background tab may start) instead of a bar stuck at 0:00. Buffering (3) and paused (2) are left alone.
      const notStarted = () => {
        if (token !== this.playToken || this.engine !== 'youtube' || !this.ytWanted) return false;
        const state = yt.getPlayerState?.();
        return (state === -1 || state === 5) && !(yt.getCurrentTime?.() > 0);
      };
      this.startTimer = this.watchdog(START_TIMEOUT, notStarted, () => {
        yt.playVideo?.();
        this.startTimer = this.watchdog(LATE_GRACE, notStarted, () => {
          console.warn('Video did not start in time:', videoId);
          fallback?.();
        });
      });
      clearInterval(this.pollTimer);
      this.pollTimer = this.zone.runOutsideAngular(() => setInterval(() => {
        if (this.engine === 'youtube') {
          this.emit('time', { current: yt.getCurrentTime() || 0, duration: yt.getDuration() || 0 });
        }
      }, 500));
    } catch (error) {
      console.warn(error);
      if (token === this.playToken) fallback?.();
    }
  };

  // Stop everything (used while looking up a song)
  stop = () => {
    this.playToken++;
    this.lookupSince = 0;
    clearTimeout(this.startTimer);
    this.cancelResume();
    this.wantPlay = false;
    this.ytWanted = false;
    this.audio.pause();
    this.stopYouTube();
    this.emit('state', false);
    this.emit('time', { current: 0, duration: 0 });
  };

  toggle = () => {
    const audio = this.audio;
    if (this.engine === 'youtube' && !this.ytPlayer && this.reloadCurrent) {
      this.reloadCurrent({ broken: false }); // the video player never loaded: look the song up again
      return;
    }
    if (this.engine === 'youtube' && this.ytPlayer) {
      if (this.ytPlayer.getPlayerState() === (window as any).YT.PlayerState.PLAYING) {
        this.ytWanted = false;
        this.ytPlayer.pauseVideo();
      } else {
        this.ytWanted = true;
        this.ui.panelHidden.set(false); // the video must be visible while it plays
        this.ytPlayer.playVideo();
      }
      return;
    }
    if (audio.paused && this.reloadCurrent && this.audioStuck()) {
      this.audioErrors = 0;
      // A song that had played and broke while paused (its stream errored): fresh link, same second
      const at = this.audioStarted && !this.lookupSince ? this.positionNow() : 0;
      if (at > 0) {
        this.resumeTries = 0;
        if (this.recoverAt(at, audio.error ? `error ${audio.error.code}` : 'no source')) return;
      }
      // Pressed Play on a song whose audio never arrived (link hung, load failed, nothing loaded): start it again
      // with a fresh link, instead of a Play button that does nothing at 0:00
      console.info('[media] Play on a song that never loaded: looking it up again');
      this.reloadCurrent({ broken: !!audio.error }); // a link that errored is replaced; a hung lookup just retries
      return;
    }
    if (!audio.hasAttribute('src')) return;
    if (audio.paused) {
      this.resumeAudio();
    } else {
      this.cancelResume();
      this.wantPlay = false;
      audio.pause();
    }
  };

  // Exact position right now (read every animation frame by the lyrics)
  getPlaybackTime = (): { time: number; playing: boolean } => {
    if (this.engine === 'youtube' && this.ytPlayer?.getCurrentTime) {
      return {
        time: this.ytPlayer.getCurrentTime() || 0,
        playing: this.ytPlayer.getPlayerState?.() === (window as any).YT?.PlayerState?.PLAYING,
      };
    }
    const audio = this.audio;
    return { time: audio.currentTime || 0, playing: !audio.paused && !audio.ended };
  };

  /** Jump to a time in seconds (SponsorBlock, lyrics clicks). */
  seekTo = (seconds: number) => {
    this.emit('seek', Math.max(0, seconds));
    if (this.engine === 'youtube') return this.ytPlayer?.seekTo?.(Math.max(0, seconds), true);
    if (this.audio.duration) this.audio.currentTime = Math.max(0, Math.min(seconds, this.audio.duration));
  };

  /** Jam drift correction (jam/jam.service.ts): play the <audio> a little faster / slower (pitch kept). The video
   *  player only has coarse speeds, so web-mode songs are corrected by seeking instead. */
  setRate = (rate: number) => {
    if (this.engine !== 'audio') return;
    const r = Math.max(0.5, Math.min(2, rate || 1));
    if (Math.abs(this.audio.playbackRate - r) > 0.001) this.audio.playbackRate = r;
  };

  /** Repeat one: start the current song again (audio or video), e.g. when it ended. */
  replay = () => {
    if (this.engine === 'youtube') {
      if (!this.ytPlayer) return;
      this.ytWanted = true;
      this.ui.panelHidden.set(false); // the video must be visible while it plays
      this.ytPlayer.seekTo(0, true);
      this.ytPlayer.playVideo();
      return;
    }
    const audio = this.audio;
    if (!audio.src) return;
    this.audioAutoplay = true;
    this.wantPlay = true;
    audio.currentTime = 0;
    audio.play().catch(() => {});
  };

  /** The equalizer (playback/equalizer/equalizer.service.ts) registers how URLs reach the element. */
  setSourceHook = (hook: SourceHook | null) => (this.sourceHook = hook);

  /** The URL of the current <audio> song as playAudio got it ('' while none). */
  currentUrl = () => (this.engine === 'audio' ? this.requestedUrl : '');

  /** Load the current <audio> song again at the same second, keeping play / pause (the equalizer switches its
   *  source to a same-origin stream). false = nothing to reload. */
  restartSource = (): boolean => {
    if (this.engine !== 'audio' || !this.requestedUrl || this.lookupSince) return false;
    const audio = this.audio;
    const playing = !audio.paused && this.wantPlay;
    playLog('recover', `same song again at ${this.positionNow().toFixed(1)} s (source switch)`);
    this.playAudio(this.requestedUrl, { autoplay: playing, startAt: this.positionNow(), fallback: this.audioFallback });
    return true;
  };

  /** Which engine plays the current song ('youtube' = the web-mode video player). */
  currentEngine = () => this.engine;

  // ---------- output device ("Connect to a device") ----------
  // <audio> songs can be sent to another speaker with HTMLMediaElement.setSinkId (Chrome, Edge, Firefox; not
  // Safari / iOS WebViews). The video player is a cross-origin iframe: it always uses the system output.
  canPickOutput = () =>
    typeof (HTMLMediaElement.prototype as any).setSinkId === 'function' && !!navigator.mediaDevices?.enumerateDevices;

  /** Audio outputs the browser lists. Names stay empty until the site may see devices (see unlockOutputNames). */
  outputDevices = async (): Promise<MediaDeviceInfo[]> => {
    if (!this.canPickOutput()) return [];
    const all = await navigator.mediaDevices.enumerateDevices();
    return all.filter((d) => d.kind === 'audiooutput');
  };

  /** Chrome shows output names (and non-default outputs) only after a media permission: Firefox has
   *  selectAudioOutput() for exactly this, elsewhere a short microphone grant is the standard way. */
  unlockOutputNames = async (): Promise<string | null> => {
    const md: any = navigator.mediaDevices;
    if (typeof md?.selectAudioOutput === 'function') {
      const device = await md.selectAudioOutput();
      await this.setOutputDevice(device.deviceId);
      return device.deviceId;
    }
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach((t) => t.stop());
    return null;
  };

  currentOutputDevice = (): string => (this.audio as any).sinkId || '';

  setOutputDevice = async (deviceId: string): Promise<void> => {
    await (this.audio as any).setSinkId(deviceId);
    // Routed through the visualizer's AudioContext: the sound leaves through the context, so it follows too
    if (audioRoute.routed) await (audioRoute.context as any)?.setSinkId?.(deviceId).catch?.(() => {});
  };

  // fraction: 0..1 of the song
  seek = (fraction: number) => {
    const total = this.engine === 'youtube' ? this.ytPlayer?.getDuration?.() || 0 : this.audio.duration || 0;
    if (total) this.emit('seek', fraction * total);
    if (this.engine === 'youtube' && this.ytPlayer) {
      this.ytPlayer.seekTo(fraction * (this.ytPlayer.getDuration() || 0), true);
    } else if (this.audio.duration) {
      this.audio.currentTime = fraction * this.audio.duration;
    }
  };

  // value: 0..1
  setVolume = (value: number) => {
    this.volume = value;
    this.applyVolume();
  };

  /** Sleep timer fade (playback/sleep-timer): 0..1 on top of the listener's volume (the slider never moves).
   *  1 = back to normal. Applies to whichever engine plays now and to every song started while it is set. */
  setFade = (factor: number) => {
    const f = Math.max(0, Math.min(1, Number.isFinite(factor) ? factor : 1));
    if (f === this.fade) return;
    this.fade = f;
    this.applyVolume();
  };
  private applyVolume() {
    const v = this.volume * this.fade;
    this.audio.volume = v;
    this.ytPlayer?.setVolume?.(Math.round(v * 100));
  }

  /** Pause whichever player is active (sleep timer). Keeps the song and its position: Play continues it.
   *  Unlike toggle() it never starts anything, and the start / resume watchdogs stand down (wantPlay = false). */
  pause = () => {
    if (this.engine === 'youtube') {
      this.ytWanted = false;
      this.ytPlayer?.pauseVideo?.();
      return;
    }
    this.cancelResume();
    this.wantPlay = false;
    if (!this.audio.paused) this.audio.pause();
    this.emit('loading', false);
  };

  private isPhone = () => window.matchMedia('(max-width: 768px)').matches;

  // Phones: the panel is a full-screen sheet when "is-expanded"; collapsed, a YouTube song keeps a small floating
  // video (it must stay visible) and other songs show nothing. Closing pauses only a YouTube song.
  // Both animate (core/view-transition.ts): the sheet slides, the side panel morphs.
  closeNowPanel = () => smoothly(this.injector, this.closeNowPanelNow);
  openNowPanel = () => smoothly(this.injector, this.openNowPanelNow);

  private closeNowPanelNow = () => {
    if (this.isPhone() && this.ui.panelExpanded()) {
      this.ui.panelExpanded.set(false); // back to the small view; nothing pauses
      this.afterPanelRender(() => {
        const box = this.panelBox();
        if (box) box.scrollTop = 0;
      });
      return;
    }
    if (this.engine === 'youtube') {
      this.ytWanted = false;
      this.ytPlayer?.pauseVideo?.();
      this.emit('state', false);
    }
    this.panelClosedByUser = true;
    this.ui.panelHidden.set(true);
  };

  private openNowPanelNow = () => {
    this.panelClosedByUser = false;
    this.ui.panelHidden.set(false);
    if (this.isPhone()) this.ui.panelExpanded.set(true);
    // The phone sheet scrolls; always open it at the top. Runs after the new [hidden]/.is-expanded are rendered.
    const phone = this.isPhone();
    this.afterPanelRender(() => {
      const box = this.panelBox();
      if (!box) return;
      // Closed again before this render (e.g. two taps in one tick): don't measure the collapsed panel.
      if (this.ui.panelHidden() || (phone && !this.ui.panelExpanded())) {
        if (phone) this.ui.panelAtLyrics.set(false);
        return;
      }
      box.scrollTop = 0;
      this.markLyricsReached(box);
    });
  };

  // Phone sheet: "is-at-lyrics" once it's scrolled down to the lyrics card (then the card scrolls by hand).
  private markLyricsReached = (box: HTMLElement) =>
    this.ui.panelAtLyrics.set(box.scrollTop >= box.scrollHeight - box.clientHeight - 8);

  private panelBox = () => this.document.getElementById('youtubeBox');
  private afterPanelRender = (fn: () => void) => afterNextRender(fn, { injector: this.injector });

  toggleNowPanel = () => {
    const open = this.isPhone() ? this.ui.panelExpanded() && !this.ui.panelHidden() : !this.ui.panelHidden();
    return open ? this.closeNowPanel() : this.openNowPanel();
  };
}
