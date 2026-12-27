// Phone / OS media controls (lock screen, notification, quick settings, headphone / AirPods buttons, desktop media keys).
// Shows the song name, singer and cover instead of the page title, and wires prev / play / pause / next / seek.
//  - Android app: Marrow's own native plugin "MarrowMedia" (frontend/android/app/src/main/java/com/parvpaigwar/marrow/
//    media/): a real MediaSession + media notification + a mediaPlayback foreground service, because the Android
//    WebView ignores navigator.mediaSession and would otherwise be frozen in the background (the next song never loaded).
//  - Website and iOS: the web Media Session API (navigator.mediaSession), unchanged.
// Note: while a web-mode video song plays, the video player (its own frame) may show its own info there instead.
import { DestroyRef, Injectable, effect, inject } from '@angular/core';
import { Capacitor } from '@capacitor/core';
import { StoredSong } from '../core/models';
import { AccountService } from '../core/account.service';
import { MODE_SWITCH } from '../core/mode';
import { PlayerService } from './player.service';

import { MarrowMedia, MOCK, NativeAction } from './marrow-media';
import { BackgroundPlayService } from './background-play.service';
import { playLog } from './playback-log';

interface MediaActions {
  next: () => void;
  previous: () => void;
  playPause: () => void;
}

const LOGO_PATH = '/icons/marrow-artwork-512.png';
// Paused this long → the notification / lock-screen player goes away. While it shows, Android routes the earbuds' Play to
// Marrow and the foreground service keeps the app (and its WebView) awake enough to resume; after 10 min (the old
// value) a Play from the earbuds often went nowhere. The paused notification can be swiped away any time.
const PAUSED_KEEP_MS = 60 * 60_000;
// A system-control press older than this (kept by the plugin while the page reloaded) is not acted on any more
const STALE_ACTION_MS = 30_000;
// ...unless it is late because the phone had Marrow asleep (paused for minutes: Android / the maker's battery manager
// freezes the app and its WebView; the press waits in the queue until it wakes, often only when the app is opened).
// The listener asked for music, so it still plays, if the press is not older than this.
const LATE_PRESS_MAX_MS = 5 * 60_000;
// Several presses that waited together (Play, Play again…) count once
const LATE_BURST_MS = 3_000;
// Asleep = no timer ran for this long. A hidden, silent page still runs timers at least once a minute (Chrome's
// intensive throttling), so a longer gap means the page (or the whole app) was frozen.
const BEAT_MS = 15_000;
const ASLEEP_MS = 90_000;
const POSITION_EVERY_MS = 5_000; // the system moves the progress bar by itself in between
const NOISY_DEDUPE_MS = 3_000; // the native event and a device change for the same unplug count once

/** The biggest version of a cover the image servers offer (they're scaled down to ~384 px on the phone). */
export const largestCover = (src: string): string =>
  src
    .replace(/=w\d+-h\d+/, '=w544-h544') // catalog covers (googleusercontent)
    .replace(/\/\d+x\d+bb\./, '/600x600bb.'); // iTunes artwork

// Presses that still count when they arrive late after the page slept (they start music; see LATE_PRESS_MAX_MS)
const LATE_ACTIONS = new Set<NativeAction>(['play', 'playpause', 'nexttrack', 'previoustrack']);

@Injectable({ providedIn: 'root' })
export class MediaSessionService {
  private readonly player = inject(PlayerService);
  private readonly account = inject(AccountService);

  private readonly native = !!MOCK || (Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('MarrowMedia'));
  private readonly supported = this.native || 'mediaSession' in navigator;
  private readonly LOGO = { src: new URL(LOGO_PATH, location.href).href, sizes: '512x512', type: 'image/png' };
  private playing = false;
  private loading = false; // a song is being found / buffered (the player bar's ring spins)
  private lastNoisy = 0;
  private readonly background = inject(BackgroundPlayService);
  // Native only: when did this page last run (heartbeat), and the recent stretches it was asleep [from, to]
  private lastBeat = Date.now();
  private readonly asleep: [number, number][] = [];
  private lastLate = 0;
  /** Dev builds: the last system-control presses and what was done with them (window.__marrowMediaLog, tests). */
  private readonly log: { t: number; action: string; playing: boolean; loading: boolean; did: string }[] = [];

  // Native only
  private reportState: (isPlaying: boolean) => void = () => {};
  private shown = false; // the notification / lock-screen player is up (between the first play and 'none')
  private pausedTimer: ReturnType<typeof setTimeout> | undefined;
  private logoData: Promise<string | undefined> | undefined;
  private metaSeq = 0;

  constructor() {
    if (!this.native) return;
    // Logging out stops the music (app.ts) and the lock screen must not keep showing the last song
    effect(() => {
      if (this.account.locked()) this.hideNative();
    });
    inject(DestroyRef).onDestroy(() => this.hideNative());
  }

  // song: an entry from songsLS ({ songName, songSinger, songImage })
  setMediaSong = (song: StoredSong) => {
    if (!this.supported || !song) return;
    if (this.native) {
      const seq = ++this.metaSeq;
      void this.nativeArtwork(song.songImage).then((artwork) => {
        if (seq !== this.metaSeq) return; // a newer song arrived while this cover was being read
        MarrowMedia.setMetadata({ title: song.songName || '', artist: song.songSinger || '', album: 'Marrow Music', artwork }).catch(() => {});
      });
      return;
    }
    const artwork: MediaImage[] = [];
    if (song.songImage) artwork.push({ src: new URL(song.songImage, location.href).href, sizes: '400x400' });
    artwork.push(this.LOGO); // fallback if the cover can't load
    navigator.mediaSession.metadata = new MediaMetadata({
      title: song.songName,
      artist: song.songSinger,
      album: 'Marrow Music',
      artwork,
    });
  };

  // actions: { next, previous, playPause } from NavigationService.init (same as the player-bar buttons)
  setupMediaSession = ({ next, previous, playPause }: { next: () => void; previous: () => void; playPause?: () => void }) => {
    const actions: MediaActions = { next, previous, playPause: playPause ?? (() => this.player.toggle()) };
    this.player.onLoading((loading) => (this.loading = loading));
    // Dev builds: the same handler the Android plugin's "action" event calls (test/media-resume.mjs)
    if (MODE_SWITCH) {
      (window as any).__marrowMediaAction = (action: NativeAction, seekTime?: number, at?: number) => this.handleNativeAction(action, seekTime, actions, at);
      (window as any).__marrowMediaLog = this.log;
      // ...and the one its "becomingNoisy" event calls (test/noisy.mjs)
      (window as any).__marrowBecomingNoisy = () => this.becomingNoisy('native', actions);
      if (!this.native) this.player.onPlayStateChange((isPlaying) => (this.playing = isPlaying));
    }
    this.watchOutputs(actions);
    if (!this.supported) return;
    if (this.native) return this.setupNative(actions);
    const { onPlayStateChange, onTimeUpdate, seek } = this.player;
    const session = navigator.mediaSession;
    const handle = (action: MediaSessionAction, fn: MediaSessionActionHandler) => {
      try {
        session.setActionHandler(action, fn);
      } catch {
        // action not supported by this browser
      }
    };

    // Same decisions as the Android plugin's buttons (what really plays, not a remembered flag)
    handle('play', () => this.handleNativeAction('play', undefined, actions));
    handle('pause', () => this.handleNativeAction('pause', undefined, actions));
    handle('stop', () => this.handleNativeAction('stop', undefined, actions));
    handle('nexttrack', next);
    handle('previoustrack', previous);

    let last = { current: 0, duration: 0 };
    const seekTo = (seconds: number) => last.duration && seek(Math.min(Math.max(seconds, 0), last.duration) / last.duration);
    handle('seekto', (e) => seekTo(e.seekTime));
    handle('seekforward', (e) => seekTo(last.current + (e.seekOffset || 10)));
    handle('seekbackward', (e) => seekTo(last.current - (e.seekOffset || 10)));

    onPlayStateChange((isPlaying) => {
      this.playing = isPlaying;
      session.playbackState = isPlaying ? 'playing' : 'paused';
    });

    // Progress bar in the notification
    let lastSent = 0;
    onTimeUpdate(({ current, duration }) => {
      last = { current, duration };
      if (!duration || !Number.isFinite(duration)) return;
      const now = Date.now();
      if (now - lastSent < 1000 && current > 1) return; // once a second is plenty
      lastSent = now;
      try {
        session.setPositionState({ duration, position: Math.min(current, duration), playbackRate: 1 });
      } catch {
        // older browsers
      }
    });
  };

  // ---- Android app (MarrowMedia plugin) ----

  /** Lock screen / notification / quick settings / headset buttons → the same actions as the player bar.
   *  play / pause go through the player bar's own Play button (NavigationService.pauseButton): it also restarts a
   *  song whose lookup was cancelled and cancels a lookup that is still running (a plain toggle did neither), and
   *  PlayerService.toggle continues a song whose link died during a long pause at the same second. */
  private handleNativeAction(action: NativeAction, seekTime: number | undefined, a: MediaActions, at?: number) {
    // Decide from what the player really does: the remembered `playing` flag follows the element's play / pause
    // events and could say "playing" for a play() that never started, which made a Play press do nothing.
    const playing = this.player.getPlaybackTime().playing;
    const loading = this.loading;
    const now = Date.now();
    this.noteAwake(now);
    const age = at ? now - at : 0;
    const pressed = action;
    let did = '';
    // Late because this page was asleep when it was pressed (not a press kept across a reload): still wanted
    const late = age > STALE_ACTION_MS && !!at && this.wasAsleepAt(at);
    if (late && LATE_ACTIONS.has(action) && age <= LATE_PRESS_MAX_MS) {
      if (now - this.lastLate < LATE_BURST_MS) did = 'late: same burst';
      else {
        this.lastLate = now;
        // Asleep = nothing was playing then: the earbuds' play-pause key meant Play
        if (action === 'playpause') action = 'play';
        this.background.sleptThroughPress(age / 60_000);
      }
    } else if (age > STALE_ACTION_MS) did = late ? 'late: too old' : 'stale';
    if (!did && action === 'playpause') action = playing || loading ? 'pause' : 'play';
    console.info(`[media] ${action} from the system controls (playing ${playing}, loading ${loading}${age > 1000 ? `, ${Math.round(age / 1000)} s old` : ''}${late ? ', page was asleep' : ''})`);
    if (!did) did = (late ? 'late: ' : '') + this.runAction(action, seekTime, a, playing, loading);
    // The phone's playback log (admins: Profile → Settings → Playback log): shows whether presses arrive, how late
    if (this.native) playLog('media', `press ${pressed}${age > 1000 ? ` ${Math.round(age / 1000)} s late` : ''}${late ? ' (page was asleep)' : ''} → ${did} (playing ${playing}, loading ${loading}, ${document.visibilityState})`);
    this.log.push({ t: now, action, playing, loading, did });
    if (this.log.length > 50) this.log.shift();
  }

  private runAction(action: NativeAction, seekTime: number | undefined, a: MediaActions, playing: boolean, loading: boolean): string {
    switch (action) {
      case 'play':
        if (playing) {
          this.reportState(true); // already playing: the notification / lock screen must say so (it showed Play)
          return 'already playing';
        }
        if (loading) {
          // A song is being started (its link is looked up / it buffers before playing). The player bar's button
          // would cancel it; toggle() starts a lookup that hangs again and otherwise leaves a starting song alone.
          this.player.toggle();
          return 'loading: toggle';
        }
        a.playPause();
        return 'play';
      case 'pause':
      case 'stop':
        if (playing || loading) {
          a.playPause();
          return 'pause';
        }
        this.reportState(false); // already paused: make sure the notification says so
        return 'already paused';
      case 'nexttrack':
        a.next();
        return 'next';
      case 'previoustrack':
        a.previous();
        return 'previous';
      case 'seekto':
        if (typeof seekTime === 'number' && Number.isFinite(seekTime)) this.player.seekTo(seekTime);
        return 'seek';
    }
    return '';
  }

  // ---- headphones / Bluetooth going away: pause, like every music app ----

  /** The sound is about to move to the phone / computer speaker: pause through the player bar's Play button (so the
   *  bar, lock screen and resume point stay right). A song still loading is cancelled (it would start on the speaker).
   *  Nothing playing → nothing happens; the native event and a device change for the same unplug count once. */
  private becomingNoisy(source: 'native' | 'devices', a: MediaActions) {
    const now = Date.now();
    const playing = this.player.getPlaybackTime().playing || this.loading;
    console.info(`[media] audio output went away (${source}; playing ${playing})`);
    if (!playing || now - this.lastNoisy < NOISY_DEDUPE_MS) return;
    this.lastNoisy = now;
    a.playPause();
  }

  /** JS fallback that works without a new APK where the browser tells: the number of real audio outputs dropped
   *  (devicechange + enumerateDevices). Browsers list real outputs only after a media permission (empty ids before),
   *  so without one this never fires: it can't pause wrongly, it only helps where devices are visible. The Android
   *  WebView doesn't list audio outputs at all, so on the phone the native event above is what works. */
  private watchOutputs(a: MediaActions) {
    const md = navigator.mediaDevices;
    if (!md?.enumerateDevices || !md.addEventListener) return;
    const count = async () =>
      (await md.enumerateDevices()).filter((d) => d.kind === 'audiooutput' && d.deviceId && d.deviceId !== 'default' && d.deviceId !== 'communications').length;
    let outputs = -1;
    count().then((n) => (outputs = n), () => {});
    md.addEventListener('devicechange', async () => {
      const n = await count().catch(() => -1);
      const before = outputs;
      outputs = n;
      if (n >= 0 && before > 0 && n < before) this.becomingNoisy('devices', a);
    });
  }

  private setupNative(a: MediaActions) {
    const { onPlayStateChange, onTimeUpdate } = this.player;
    let last = { current: 0, duration: 0 };

    // Heartbeat: notices when the phone had this page asleep (a gap with no timers), so a press that waited through
    // that sleep is recognised as late rather than stale (handleNativeAction), and the playback log says how long.
    setInterval(() => this.noteAwake(Date.now()), BEAT_MS);
    document.addEventListener('resume', () => this.noteAwake(Date.now())); // Page Lifecycle: thawed

    // Headphones unplugged / Bluetooth audio gone (Android's ACTION_AUDIO_BECOMING_NOISY; APKs after 1.1.1)
    void MarrowMedia.addListener('becomingNoisy', () => this.becomingNoisy('native', a)).catch(() => {});
    void MarrowMedia.addListener('action', ({ action, seekTime, at }) => this.handleNativeAction(action, seekTime, a, at)).catch((e) =>
      console.warn('[media] could not listen to the system controls:', e),
    );
    this.reportState = (isPlaying: boolean) => {
      if (!this.shown) return;
      const { current, duration } = last;
      const times = duration && Number.isFinite(duration) ? { position: Math.min(current, duration), duration } : {};
      MarrowMedia.setPlaybackState({ state: isPlaying ? 'playing' : 'paused', ...times }).catch(() => {});
      if (isPlaying) this.background.autoAsk(); // once ever, on an APK that can ask (no message, no setting)
    };

    onPlayStateChange((isPlaying) => {
      this.playing = isPlaying;
      clearTimeout(this.pausedTimer);
      if (!isPlaying && !this.shown) return; // nothing played yet (startup song waiting in the bar): show nothing
      this.shown = true;
      this.reportState(isPlaying);
      // Paused for a long time: hide the player and let the background service go
      if (!isPlaying) this.pausedTimer = setTimeout(() => this.hideNative(), PAUSED_KEEP_MS);
    });

    // Progress: every few seconds while playing, at once after a seek / new song (the system extrapolates between)
    let lastSent = 0;
    let lastPos = 0;
    onTimeUpdate(({ current, duration }) => {
      last = { current, duration };
      if (!this.shown || !duration || !Number.isFinite(duration)) return;
      const now = Date.now();
      const expected = lastPos + (this.playing ? (now - lastSent) / 1000 : 0);
      const jumped = Math.abs(current - expected) > 2;
      if (!jumped && now - lastSent < POSITION_EVERY_MS) return;
      lastSent = now;
      lastPos = current;
      MarrowMedia.setPositionState({ position: Math.min(current, duration), duration, playbackRate: 1 }).catch(() => {});
    });
  }

  /** Called by the heartbeat and by every press: a long gap since the last beat = the page was asleep until now. */
  private noteAwake(now: number) {
    const gap = now - this.lastBeat;
    if (gap > ASLEEP_MS) {
      this.asleep.push([this.lastBeat, now]);
      if (this.asleep.length > 8) this.asleep.shift();
      playLog('media', `page was asleep ${Math.round(gap / 1000)} s (${this.playing ? 'playing' : 'paused'}, ${document.visibilityState})`);
    }
    this.lastBeat = now;
  }

  /** Was this page asleep at `t` (unix ms)? Only a page that existed then counts (a reload's kept press is stale). */
  private wasAsleepAt(t: number): boolean {
    if (t < performance.timeOrigin) return false;
    return this.asleep.some(([from, to]) => t >= from && t <= to);
  }

  private hideNative() {
    clearTimeout(this.pausedTimer);
    if (!this.shown) return;
    this.shown = false;
    MarrowMedia.setPlaybackState({ state: 'none' }).catch(() => {});
  }

  /** A URL the native side can load: https covers as they are (largest size), the app's own files (the logo, local
   *  covers) as data: URLs, because https://localhost only exists inside the WebView. */
  private async nativeArtwork(src: string | undefined): Promise<string | undefined> {
    if (src) {
      const url = new URL(src, location.href);
      if (url.origin !== location.origin && /^https?:$/.test(url.protocol)) return largestCover(url.href);
      if (url.protocol === 'data:') return url.href;
      const own = await toDataUrl(url.href);
      if (own) return own;
    }
    return (this.logoData ??= toDataUrl(this.LOGO.src));
  }
}

async function toDataUrl(url: string): Promise<string | undefined> {
  try {
    const res = await fetch(url);
    if (!res.ok) return undefined;
    const blob = await res.blob();
    return await new Promise<string | undefined>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : undefined);
      reader.onerror = () => resolve(undefined);
      reader.readAsDataURL(blob);
    });
  } catch {
    return undefined;
  }
}
