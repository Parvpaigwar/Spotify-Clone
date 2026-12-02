// The player (port of the old player.js; ≈ SimpMusic's MediaPlayerInterface, browser edition). Two engines:
//  - "audio":   the <audio id="audioPlayer"> element. Marrow's own files, iTunes previews, and YouTube Music songs
//               in app / server mode (core/mode.ts): a googlevideo URL resolved on the device, or Django's
//               /api/v1/stream proxy. Keeps playing with the screen off.
//  - "youtube": the IFrame player in the Now Playing panel (#ytPlayer), web mode only: the website plays full
//               songs found with the YouTube Data API. Its rules: visible (≥200×200) while it plays, never hidden.
// Controls (play/pause, progress, seek, volume, "ended") go through here, so they work for both. The <audio>
// element is rendered by the player bar (inside #player) and looked up lazily by id; #ytPlayer by the Now Playing
// panel. Panel state (hidden / data-mode / is-expanded) is written to UiStateService instead of the element.
import { DOCUMENT, Injectable, Injector, afterNextRender, inject, NgZone } from '@angular/core';
import { StorageService } from '../core/storage.service';
import { UiStateService } from '../core/ui-state.service';
import { ToastService } from '../ui/toast.service';
import { audioRoute, prepareCrossOrigin } from '../core/audio-route';
import { smoothly } from '../core/view-transition';

type Listener = (value?: any) => void;

const MAX_ERRORS = 3;
const RESUME_KEY = 'resumeLS';
// Autoplay watchdog: a song that was told to play but hasn't started after this long counts as failed (fresh link
// once, then the next song). Seen on phones: the link request or the stream hangs and the bar sits at 0:00 forever.
const START_TIMEOUT = 15_000;
// Play pressed while the next song's link has been loading for longer than this: start that song again.
const STALE_LOOKUP = 4_000;

@Injectable({ providedIn: 'root' })
export class PlayerService {
  private readonly document = inject(DOCUMENT);
  private readonly injector = inject(Injector);
  private readonly zone = inject(NgZone);
  private readonly ui = inject(UiStateService);
  private readonly storage = inject(StorageService);
  private readonly toast = inject(ToastService);

  private panelClosedByUser = false; // closed with ✕ → stays closed for non-YouTube songs until reopened

  private engine: 'audio' | 'youtube' = 'audio';
  private playToken = 0; // bumps on every new track, so late async work for an old track is ignored
  private volume = 1;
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
  private reloadCurrent: ((info: { broken: boolean }) => void) | null = null; // PlaySongService: start the current song again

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
    const emitAudioTime = () => isAudio() && this.emit('time', { current: audio.currentTime || 0, duration: audio.duration || 0 });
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
      clearTimeout(this.startTimer);
      this.emit('loading', false);
    });
    audio.addEventListener('waiting', () => this.emit('loading', true));
    audio.addEventListener('canplay', () => this.emit('loading', false));
    audio.addEventListener('error', () => {
      if (!audio.hasAttribute('src')) return; // src removed on purpose (link lookup), not a broken song ('' = broken)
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
  private armStartWatchdog() {
    clearTimeout(this.startTimer);
    const token = this.playToken;
    this.startTimer = setTimeout(() => {
      const audio = this.audio;
      if (token !== this.playToken || this.engine !== 'audio' || this.audioStarted || audio.paused) return;
      if (audio.readyState >= 3) return;
      console.warn('Song did not start in time:', audio.currentSrc || audio.src);
      this.audioFailed('timeout');
    }, START_TIMEOUT);
  }

  /** PlaySongService: how to start the current song again (used when Play is pressed on a song that never loaded). */
  setReloadCurrent = (fn: (info: { broken: boolean }) => void) => (this.reloadCurrent = fn);

  /** PlaySongService is looking up the next song's audio link: silence the old song so Play can't restart it. */
  markLookup = () => {
    this.playToken++;
    clearTimeout(this.startTimer);
    this.lookupSince = Date.now();
    this.ytWanted = false;
    this.pendingYouTube = null;
    this.stopYouTube();
    this.engine = 'audio';
    this.setPanelMode('audio');
    const audio = this.audio;
    audio.pause();
    audio.removeAttribute('src'); // the finished song must not restart from Play
    audio.load();
    this.audioStarted = false;
    this.emit('state', false);
    this.emit('time', { current: 0, duration: 0 });
    this.emit('loading', true);
  };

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
    if (this.warmer.src === href || this.audio.src === href) return;
    prepareCrossOrigin(this.warmer, href); // same CORS mode as #audioPlayer, so the warmed bytes are reused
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
                  if (this.document.visibilityState === 'hidden') return this.pauseHiddenYouTube(); // never plays hidden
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

  // ---------- leaving the page while a YouTube song plays ----------
  // YouTube may only play while visible. When the page is hidden we pause it, remember where it was
  // (localStorage resumeLS = { id, time }) and offer to pick it up again when the listener is back.
  private ytWanted = false; // a YouTube song is meant to be playing (not paused by the listener)
  private pendingYouTube: { videoId: string; fallback: any; start: number } | null = null; // picked while the page was hidden, not loaded yet

  private currentSongId = () => {
    const history = this.storage.getPlaysongData();
    return history[history.length - 1];
  };
  private readResume = () => {
    try {
      const saved = JSON.parse(localStorage.getItem(RESUME_KEY));
      return saved && String(saved.id) === String(this.currentSongId()) ? saved : null;
    } catch {
      return null;
    }
  };
  private clearResume = () => localStorage.removeItem(RESUME_KEY);

  private pauseHiddenYouTube = () => {
    this.ytPlayer?.pauseVideo?.();
    this.emit('state', false);
  };

  private onPageHidden = () => {
    if (this.engine !== 'youtube' || !this.ytWanted) return;
    const time = this.pendingYouTube ? this.pendingYouTube.start : this.ytPlayer?.getCurrentTime?.() || 0;
    localStorage.setItem(RESUME_KEY, JSON.stringify({ id: this.currentSongId(), time }));
    this.ytWanted = false;
    this.pauseHiddenYouTube();
  };

  // A YouTube song picked (or finished loading) while the page is hidden: don't load it now;
  // it waits for the listener to come back and tap the toast or Play.
  private deferYouTube = (videoId: string, fallback: any, start: number) => {
    this.pendingYouTube = { videoId, fallback, start };
    this.ytWanted = true;
    this.onPageHidden();
  };

  private formatTime = (t: number) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
  private onPageVisible = () => {
    const saved = this.readResume();
    if (!saved) return;
    const song = this.storage.getSongsFromLS().find((s) => String(s.id) === String(saved.id));
    this.toast.showToast('resume', song?.songName, { time: this.formatTime(saved.time), onClick: this.resumeYouTube });
  };

  // Click on the "resume" toast or Play: continue the YouTube song where it stopped (the page is visible now)
  private resumeYouTube = () => {
    const saved = this.readResume();
    this.clearResume();
    this.document.querySelector('.toast.is-action')?.remove();
    if (this.engine !== 'youtube' || this.document.visibilityState === 'hidden') return;
    if (this.pendingYouTube) {
      const { videoId, fallback } = this.pendingYouTube;
      this.playYouTube(videoId, { fallback, start: saved?.time || 0 });
      return;
    }
    if (!this.ytPlayer) return;
    this.ytWanted = true;
    this.ui.panelHidden.set(false); // the video must be visible while it plays
    if (saved) this.ytPlayer.seekTo(saved.time, true);
    this.ytPlayer.playVideo();
  };

  constructor() {
    const onVisibilityChange = () => (this.document.visibilityState === 'hidden' ? this.onPageHidden() : this.onPageVisible());
    this.document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pagehide', this.onPageHidden);
  }

  // ---------- public API ----------
  playAudio = (url: string, { autoplay = true, fallback = null as ((reason?: 'error' | 'timeout') => any) | null } = {}) => {
    const audio = this.audio;
    this.playToken++;
    this.lookupSince = 0;
    this.audioStarted = false;
    clearTimeout(this.startTimer);
    this.audioFallback = fallback;
    this.audioAutoplay = autoplay;
    this.ytWanted = false;
    this.pendingYouTube = null;
    this.clearResume();
    this.stopYouTube();
    this.engine = 'audio';
    this.setPanelMode('audio');
    if (!this.panelClosedByUser) this.ui.panelHidden.set(false);
    this.emit('time', { current: 0, duration: 0 });
    if (this.warmer.src === new URL(url, location.href).href) {
      // Free the warmed connection: without load() the warmer keeps its request open, and Chrome can make the
      // real player wait for that same URL forever (seen on phones: readyState stuck at 0)
      this.warmer.removeAttribute('src');
      this.warmer.load();
    }
    // CORS mode first (core/audio-route.ts): lets the visualizer read the sound without ever silencing it
    prepareCrossOrigin(audio, new URL(url, location.href).href);
    audio.src = url;
    audio.volume = this.volume;
    audio.load();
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
    const token = ++this.playToken;
    this.lookupSince = 0;
    clearTimeout(this.startTimer);
    this.audio.pause();
    this.engine = 'youtube';
    this.youtubeFallback = fallback;
    this.setPanelMode('youtube');
    this.emit('loading', true);
    this.panelClosedByUser = false;
    this.ui.panelHidden.set(false); // YouTube's rule: the video must be visible while it plays
    this.emit('time', { current: 0, duration: 0 });
    this.clearResume();
    if (this.document.visibilityState === 'hidden') return this.deferYouTube(videoId, fallback, start); // e.g. lookup finished after the phone was locked
    this.pendingYouTube = null;
    this.ytWanted = true;
    try {
      const yt = await this.getYouTubePlayer();
      if (token !== this.playToken) return; // another song was picked meanwhile
      if ((this.document.visibilityState as DocumentVisibilityState) === 'hidden') return this.deferYouTube(videoId, fallback, start);
      yt.setVolume(this.volume * 100);
      yt.loadVideoById({ videoId, startSeconds: start });
      // Watchdog: the video never started (still unstarted / cued, e.g. a phone that refused to start it) → the
      // song's fallback (preview) instead of a bar stuck at 0:00. Buffering (3) and paused (2) are left alone.
      this.startTimer = setTimeout(() => {
        if (token !== this.playToken || this.engine !== 'youtube' || !this.ytWanted) return;
        if (this.document.visibilityState === 'hidden') return;
        const state = yt.getPlayerState?.();
        if ((state === -1 || state === 5) && !(yt.getCurrentTime?.() > 0)) {
          console.warn('Video did not start in time:', videoId);
          fallback?.();
        }
      }, START_TIMEOUT);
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
    this.ytWanted = false;
    this.pendingYouTube = null;
    this.audio.pause();
    this.stopYouTube();
    this.emit('state', false);
    this.emit('time', { current: 0, duration: 0 });
  };

  toggle = () => {
    const audio = this.audio;
    if (this.engine === 'youtube' && (this.pendingYouTube || this.readResume())) {
      this.resumeYouTube(); // back from a hidden page: pick up where it stopped
      return;
    }
    if (this.engine === 'youtube' && !this.ytPlayer && this.reloadCurrent) {
      this.reloadCurrent({ broken: false }); // the video player never loaded: look the song up again
      return;
    }
    if (this.engine === 'youtube' && this.ytPlayer) {
      if (this.ytPlayer.getPlayerState() === (window as any).YT.PlayerState.PLAYING) {
        this.ytWanted = false;
        this.ytPlayer.pauseVideo();
      } else {
        if (this.document.visibilityState === 'hidden') return; // YouTube only plays while visible
        this.ytWanted = true;
        this.ui.panelHidden.set(false); // the video must be visible while it plays
        this.ytPlayer.playVideo();
      }
      return;
    }
    if (audio.paused && this.reloadCurrent && this.audioStuck()) {
      // Pressed Play on a song whose audio never arrived (link hung, load failed, nothing loaded): start it again
      // with a fresh link, instead of a Play button that does nothing at 0:00
      this.audioErrors = 0;
      this.reloadCurrent({ broken: !!audio.error }); // a link that errored is replaced; a hung lookup just retries
      return;
    }
    if (!audio.hasAttribute('src')) return;
    if (audio.paused) {
      this.audioAutoplay = true; // the startup song: from now on a load error skips like any other
      audio.play().catch(() => {});
    } else {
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
      if (!this.ytPlayer || this.document.visibilityState === 'hidden') return; // video only plays while visible
      this.ytWanted = true;
      this.ui.panelHidden.set(false); // the video must be visible while it plays
      this.ytPlayer.seekTo(0, true);
      this.ytPlayer.playVideo();
      return;
    }
    const audio = this.audio;
    if (!audio.src) return;
    this.audioAutoplay = true;
    audio.currentTime = 0;
    audio.play().catch(() => {});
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
    this.audio.volume = value;
    this.ytPlayer?.setVolume?.(value * 100);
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
