// AudioAnalysisService: what the current song SOUNDS like, for anything that reacts to the music (the Now Playing
// visualizer, the "Bone Beats" rhythm game, …). Same shape from every source.
//
//   const a = inject(AudioAnalysisService).acquire();   // start: nothing runs while no one holds a handle
//   … every animation frame:  const f = a.frame();      // { bands, rms, beat, onset, source, time }
//   a.beats()                                           // beat / onset times (s) of the current song, or []
//   a.release();                                        // stop (ngOnDestroy / page closed)
//
//   frame(timeSec?)  bands: Float32Array(BANDS = 56, log-spaced 40 Hz … 9 kHz, 0..1, AnalyserNode dB scale
//                    -92…-22 dB); rms: 0..1 loudness; beat: true when a beat/onset happened since THIS handle's
//                    previous frame() (each handle keeps its own position, so two consumers never steal beats
//                    from each other; a seek gives no beat); onset: 0..1 onset strength right now;
//                    time: the playback second used. timeSec defaults to PlayerService.getPlaybackTime(); a
//                    precomputed / synthetic source can be read AHEAD (timeSec in the future), the live one only
//                    reports the present. The returned object and its bands array are reused: copy what you keep.
//   beats()          precomputed: the detected onsets of the whole song. synthetic: the exact beat grid of its
//                    tempo. live: an estimate (tempo + phase from the onsets heard so far, ≥ 4 needed), from the
//                    last heard onset to the end of the song; it improves while the song plays.
//   tempo()          beats per minute (estimate for live), or null.
//   source           signal: 'precomputed' | 'live' | 'synthetic' | 'none' (nothing playing yet).
//   ready            signal: the best source for this song is active (live analyser connected, precomputed
//                    track loaded, or synthetic for web mode's video). whenReady() → Promise of the source.
//
// Sources, chosen per song (best first):
//  - 'precomputed': app-mode catalog songs (googlevideo through the device engine) and every song in the native
//    app. The playing <audio> is NEVER touched: the same bytes are fetched separately, decoded and analysed in a
//    worker (core/audio-analysis-track.ts), cached per song (LRU, ~0.5 MB each). Fetched only while acquired.
//  - 'live': browsers, CORS-capable sources (Marrow's own files, Cloudinary, iTunes previews): a Web Audio
//    AnalyserNode on #audioPlayer (createMediaElementSource, created once; rules in core/audio-route.ts).
//  - 'synthetic': web mode's video player (a cross-origin iframe: its sound can't be read and the website must not
//    fetch the audio), and until a real source is ready: a made-up reaction seeded per song (tempo 84–132 BPM,
//    spectral tilt, accents) as a function of the playback time, so pause / seek behave like a real song.
// Everything here is plain math on demand (no timers, no own animation loop): callers drive it from their rAF,
// outside Angular. Signals change only when the source changes.
import { Injectable, NgZone, computed, inject, signal } from '@angular/core';
import { audioRoute, corsSafe } from './audio-route';
import { isWeb } from './mode';
import { UiStateService } from './ui-state.service';
import { PlayerService } from '../playback/player.service';
import { BANDS, MAX_DB, MIN_DB, VizTrack, analyse } from './audio-analysis-track';

export { BANDS } from './audio-analysis-track';
export type AnalysisSource = 'precomputed' | 'live' | 'synthetic' | 'none';

export interface AnalysisFrame {
  bands: Float32Array;
  rms: number;
  beat: boolean;
  onset: number;
  source: AnalysisSource;
  time: number;
}

export interface AnalysisHandle {
  frame(timeSec?: number): AnalysisFrame;
  beats(): number[];
  tempo(): number | null;
  release(): void;
}

const CACHE_SIZE = 6;

const hash = (s: string) => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
};

@Injectable({ providedIn: 'root' })
export class AudioAnalysisService {
  private readonly player = inject(PlayerService);
  private readonly ui = inject(UiStateService);
  private readonly zone = inject(NgZone);

  private readonly sourceSig = signal<AnalysisSource>('none');
  private readonly readySig = signal(false);
  readonly source = this.sourceSig.asReadonly();
  readonly ready = computed(() => this.readySig());

  /** Research / tests: state of the precomputed track of the current song. */
  readonly stats = { trackKey: '', trackState: 'none' as 'none' | 'loading' | 'ready' | 'failed', timing: null as VizTrack['timing'] | null, liveEnergy: 0, consumers: 0 };

  private consumers = 0;
  private duration = 0;

  constructor() {
    this.player.onTimeUpdate(({ duration }) => (this.duration = duration || this.duration));
    // A new song: forget the live onsets; when someone is listening, start its precomputed track right away
    // (so beats() is known early, e.g. for a game scheduling notes)
    this.player.onPlayStateChange((playing) => playing && this.consumers && this.prepare());
  }

  // ---------- consumers ----------
  acquire(): AnalysisHandle {
    this.consumers++;
    this.stats.consumers = this.consumers;
    queueMicrotask(() => this.consumers && this.prepare());
    let lastTime = NaN;
    let released = false;
    const out: AnalysisFrame = { bands: new Float32Array(BANDS), rms: 0, beat: false, onset: 0, source: 'none', time: 0 };
    return {
      frame: (timeSec?: number) => {
        const now = this.compute(timeSec);
        out.bands.set(now.bands);
        out.rms = now.rms;
        out.onset = now.onset;
        out.source = now.source;
        out.time = now.time;
        // a beat since this handle's last frame (forward, < 0.5 s apart; seeks give none)
        const dt = now.time - lastTime;
        out.beat = dt > 0 && dt < 0.5 ? this.beatBetween(lastTime, now.time) : false;
        lastTime = now.time;
        return out;
      },
      beats: () => this.beats(),
      tempo: () => this.tempo(),
      release: () => {
        if (released) return;
        released = true;
        this.consumers = Math.max(0, this.consumers - 1);
        this.stats.consumers = this.consumers;
        if (!this.consumers) this.idle();
      },
    };
  }

  whenReady(): Promise<AnalysisSource> {
    if (this.readySig()) return Promise.resolve(this.sourceSig());
    return new Promise((resolve) => {
      const check = () => (this.readySig() ? resolve(this.sourceSig()) : setTimeout(check, 100));
      check();
    });
  }

  /** No consumer left: stop downloading / analysing. (A routed element stays routed: browsers can't undo it.) */
  private idle(): void {
    this.pending?.ctrl.abort();
    this.pending = null;
    if (this.stats.trackState === 'loading') this.stats.trackState = 'none';
  }

  // ---------- which source for the current song ----------
  private song(): { id: string; videoId: string | null } | null {
    const s = this.ui.nowSong();
    return s ? { id: String(s.id), videoId: s.videoId || null } : null;
  }
  private audioEl(): HTMLAudioElement | null {
    return document.getElementById('audioPlayer') as HTMLAudioElement | null;
  }
  private trackKey(song: { id: string; videoId: string | null }): string {
    return song.videoId ? `yt:${song.videoId}` : `src:${song.id}`;
  }
  /** Does this song get a precomputed track? (web mode never fetches catalog audio itself) */
  private wantsTrack(song: { videoId: string | null }): boolean {
    return this.player.currentEngine() === 'audio' && ((!isWeb && !!song.videoId) || !audioRoute.canRoute);
  }

  /** Start whatever the current song needs (precomputed track download / live routing). */
  private prepare(): void {
    const song = this.song();
    const el = this.audioEl();
    const src = el?.currentSrc || el?.src || '';
    if (!song || !src) return;
    if (this.wantsTrack(song)) this.request(this.trackKey(song), src);
    else if (this.player.currentEngine() === 'audio' && el) this.ensureLive(el);
  }

  // ---------- precomputed tracks ----------
  private readonly cache = new Map<string, VizTrack>(); // insertion order = LRU
  private pending: { key: string; ctrl: AbortController } | null = null;
  private readonly failed = new Set<string>();
  private trackBeatTimes = new Map<string, number[]>();

  private track(key: string): VizTrack | null {
    const t = this.cache.get(key);
    if (!t) return null;
    this.cache.delete(key);
    this.cache.set(key, t);
    return t;
  }

  private request(key: string, url: string): void {
    this.stats.trackKey = key;
    if (this.cache.has(key)) return void (this.stats.trackState = 'ready');
    if (this.failed.has(key)) return void (this.stats.trackState = 'failed');
    if (this.pending?.key === key || !this.consumers) return;
    this.pending?.ctrl.abort();
    const ctrl = new AbortController();
    this.pending = { key, ctrl };
    this.stats.trackState = 'loading';
    this.zone.runOutsideAngular(() =>
      analyse(key, url, ctrl.signal).then(
        (t) => {
          if (this.pending?.ctrl === ctrl) this.pending = null;
          this.cache.set(key, t);
          while (this.cache.size > CACHE_SIZE) {
            const old = this.cache.keys().next().value!;
            this.cache.delete(old);
            this.trackBeatTimes.delete(old);
          }
          if (this.stats.trackKey === key) (this.stats.trackState = 'ready'), (this.stats.timing = t.timing);
          console.info(`[analysis] track ready for ${key}: ${t.frames} frames, fetch ${t.timing.fetchMs} ms (${(t.timing.bytes / 1e6).toFixed(1)} MB), decode ${t.timing.decodeMs} ms, analyse ${t.timing.analyseMs} ms`);
        },
        (e) => {
          if (this.pending?.ctrl === ctrl) this.pending = null;
          if (e?.name === 'AbortError') return;
          this.failed.add(key);
          if (this.stats.trackKey === key) this.stats.trackState = 'failed';
          console.info(`[analysis] no track for ${key} (${e?.message || e}); synthetic instead`);
        },
      ),
    );
  }

  private beatTimesOf(t: VizTrack): number[] {
    let list = this.trackBeatTimes.get(t.key);
    if (!list) {
      list = [];
      for (let f = 0; f < t.frames; f++) if (t.beats[f]) list.push(f / t.fps);
      this.trackBeatTimes.set(t.key, list);
    }
    return list;
  }

  // ---------- live analyser ----------
  private analyser: AnalyserNode | null = null;
  private bins: Uint8Array<ArrayBuffer> | null = null;
  private wave: Float32Array<ArrayBuffer> | null = null;
  private bandBins: Uint16Array | null = null;
  private routing = false;

  /** Route #audioPlayer into an AnalyserNode once (browser, CORS-loaded source, running AudioContext). */
  private ensureLive(el: HTMLAudioElement): boolean {
    if (this.analyser) return true;
    if (!audioRoute.canRoute || this.routing) return false;
    // the current source must have been loaded with CORS, or it would play as silence once routed
    if (el.crossOrigin !== 'anonymous' || !corsSafe(el.currentSrc || el.src)) return false;
    const Ctx = window.AudioContext || (window as any).webkitAudioContext;
    if (!Ctx) return false;
    this.routing = true;
    const ctx: AudioContext = audioRoute.context || new Ctx({ latencyHint: 'playback' });
    audioRoute.context = ctx;
    const connect = () => {
      // never route into a suspended context: the element would go silent until it resumes
      if (ctx.state !== 'running' || this.analyser) return;
      const source = ctx.createMediaElementSource(el);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 2048;
      analyser.smoothingTimeConstant = 0.55;
      analyser.minDecibels = MIN_DB;
      analyser.maxDecibels = MAX_DB;
      source.connect(analyser);
      analyser.connect(ctx.destination);
      audioRoute.routed = true;
      const sink = (el as any).sinkId;
      if (sink && (ctx as any).setSinkId) (ctx as any).setSinkId(sink).catch(() => {});
      this.bins = new Uint8Array(analyser.frequencyBinCount);
      this.wave = new Float32Array(analyser.fftSize);
      const binHz = ctx.sampleRate / analyser.fftSize;
      const edges = new Uint16Array(BANDS + 1);
      for (let b = 0; b <= BANDS; b++) edges[b] = Math.round((40 * Math.pow(9000 / 40, b / BANDS)) / binHz);
      for (let b = 1; b <= BANDS; b++) if (edges[b] <= edges[b - 1]) edges[b] = edges[b - 1] + 1;
      this.bandBins = edges;
      this.analyser = analyser;
      console.info('[analysis] live analyser on the player (Web Audio)');
    };
    ctx.resume().then(connect, () => {}).finally(() => {
      this.routing = false;
      if (ctx.state !== 'running') {
        // no user activation yet: try again on the next tap / key press
        const retry = () => ctx.resume().then(connect, () => {});
        window.addEventListener('pointerdown', retry, { once: true, capture: true });
        window.addEventListener('keydown', retry, { once: true, capture: true });
      }
    });
    return false;
  }

  // live onsets (playback seconds) of the current song, for beat flags + the tempo estimate
  private liveSong = '';
  private liveOnsets: number[] = [];
  private fluxAvg = 0;
  private readonly prevLow = new Float32Array(BANDS);

  // ---------- computing (once per moment; several handles in one animation frame share it) ----------
  private readonly cur = { bands: new Float32Array(BANDS), rms: 0, onset: 0, source: 'none' as AnalysisSource, time: 0 };
  private curKey = '';

  private compute(timeSec?: number) {
    const pt = this.player.getPlaybackTime();
    const time = timeSec ?? pt.time;
    const song = this.song();
    const key = `${song?.id}|${time.toFixed(4)}|${pt.playing}`;
    if (key === this.curKey) return this.cur;
    this.curKey = key;
    const c = this.cur;
    c.time = time;
    const el = this.audioEl();
    let source: AnalysisSource = 'none';
    let ready = false;
    if (song && (pt.playing || timeSec !== undefined)) {
      const src = el?.currentSrc || el?.src || '';
      const track = this.wantsTrack(song) && src ? this.track(this.trackKey(song)) : null;
      if (this.wantsTrack(song) && src && !track && this.consumers) this.request(this.trackKey(song), src);
      if (track) {
        source = 'precomputed';
        ready = true;
        const pos = Math.max(0, time * track.fps);
        const f = Math.min(track.frames - 1, Math.floor(pos));
        const g = Math.min(track.frames - 1, f + 1);
        const k = pos - f;
        const a = f * track.bands, b = g * track.bands;
        for (let i = 0; i < BANDS; i++) c.bands[i] = ((1 - k) * track.spectrum[a + i] + k * track.spectrum[b + i]) / 255;
        c.rms = track.rms[f] / 255;
        c.onset = track.onset[f] / 255;
      } else if (this.player.currentEngine() === 'audio' && el && audioRoute.canRoute && corsSafe(src) && !this.wantsTrack(song) && this.ensureLive(el)) {
        source = 'live';
        ready = true;
        this.readLive(c, song.id, pt.time);
      } else if (this.player.currentEngine() === 'audio' && el && audioRoute.routed && this.analyser && corsSafe(src)) {
        // a catalog song while its track loads, on an element that is routed anyway: the live sound meanwhile
        source = 'live';
        this.readLive(c, song.id, pt.time);
      } else {
        source = 'synthetic';
        ready = this.player.currentEngine() === 'youtube' || this.stats.trackState === 'failed';
        this.synthetic(c, song.id, time);
      }
    } else {
      c.bands.fill(0);
      c.rms = 0;
      c.onset = 0;
    }
    c.source = source;
    if (this.sourceSig() !== source) this.zone.run(() => this.sourceSig.set(source));
    if (song && this.readySig() !== ready) this.zone.run(() => this.readySig.set(ready));
    return c;
  }

  private readLive(c: { bands: Float32Array; rms: number; onset: number }, songId: string, time: number): void {
    if (this.liveSong !== songId) (this.liveSong = songId), (this.liveOnsets = []), (this.fluxAvg = 0);
    this.analyser!.getByteFrequencyData(this.bins!);
    this.analyser!.getFloatTimeDomainData(this.wave!);
    const bins = this.bins!, edges = this.bandBins!;
    let sum = 0;
    for (let i = 0; i < BANDS; i++) {
      let peak = 0;
      for (let k = edges[i]; k < edges[i + 1] && k < bins.length; k++) if (bins[k] > peak) peak = bins[k];
      c.bands[i] = peak / 255;
      sum += c.bands[i];
    }
    this.stats.liveEnergy = sum / BANDS;
    let sq = 0;
    for (let i = 0; i < this.wave!.length; i++) sq += this.wave![i] * this.wave![i];
    c.rms = Math.min(1, Math.sqrt(sq / this.wave!.length) * 4); // same scale as the precomputed rms
    // onsets: low-band flux over its running average
    let flux = 0;
    for (let i = 0; i < BANDS * 0.35; i++) {
      const d = c.bands[i] - this.prevLow[i];
      if (d > 0) flux += d;
      this.prevLow[i] = c.bands[i];
    }
    this.fluxAvg = this.fluxAvg * 0.94 + flux * 0.06;
    c.onset = Math.min(1, flux / (this.fluxAvg * 3 + 0.3));
    const last = this.liveOnsets[this.liveOnsets.length - 1] ?? -1;
    if (flux > this.fluxAvg * 1.9 + 0.25 && (time - last > 0.22 || time < last)) {
      if (time < last) this.liveOnsets = []; // seeked back
      this.liveOnsets.push(time);
      if (this.liveOnsets.length > 64) this.liveOnsets.shift();
    }
  }

  // ---------- beats ----------
  private beatBetween(from: number, to: number): boolean {
    const list = this.currentBeatList(from, to);
    for (const t of list) if (t > from && t <= to) return true;
    return false;
  }

  /** Beat times worth checking for (from, to]: the precomputed list, the live onsets, or the synthetic grid. */
  private currentBeatList(from: number, to: number): number[] {
    const song = this.song();
    if (!song) return [];
    switch (this.cur.source) {
      case 'precomputed': {
        const t = this.track(this.trackKey(song));
        return t ? this.beatTimesOf(t) : [];
      }
      case 'live':
        return this.liveOnsets;
      case 'synthetic': {
        const len = 60 / this.syntheticTempo(song.id);
        const out: number[] = [];
        for (let k = Math.ceil(from / len); k * len <= to; k++) out.push(k * len);
        return out;
      }
      default:
        return [];
    }
  }

  beats(): number[] {
    const song = this.song();
    if (!song) return [];
    const total = this.duration || 0;
    if (this.cur.source === 'precomputed') {
      const t = this.track(this.trackKey(song));
      return t ? this.beatTimesOf(t) : [];
    }
    const bpm = this.tempo();
    if (!bpm || !total) return [];
    const len = 60 / bpm;
    // synthetic: the grid from 0; live: from the last heard onset (phase), both to the end of the song
    const phase = this.cur.source === 'live' ? this.liveOnsets[this.liveOnsets.length - 1] % len : 0;
    const out: number[] = [];
    const start = this.cur.source === 'live' ? this.liveOnsets[this.liveOnsets.length - 1] : 0;
    for (let k = Math.ceil((start - phase) / len); k * len + phase <= total; k++) out.push(+(k * len + phase).toFixed(3));
    return out;
  }

  tempo(): number | null {
    const song = this.song();
    if (!song) return null;
    if (this.cur.source === 'synthetic') return this.syntheticTempo(song.id);
    let list: number[] = [];
    if (this.cur.source === 'live') list = this.liveOnsets;
    else if (this.cur.source === 'precomputed') {
      const t = this.track(this.trackKey(song));
      list = t ? this.beatTimesOf(t) : [];
    }
    if (list.length < 4) return null;
    // median inter-onset interval, folded into 70–180 BPM
    const gaps = list.slice(1).map((t, i) => t - list[i]).filter((g) => g > 0.2 && g < 2).sort((a, b) => a - b);
    if (!gaps.length) return null;
    let bpm = 60 / gaps[Math.floor(gaps.length / 2)];
    while (bpm < 70) bpm *= 2;
    while (bpm > 180) bpm /= 2;
    return Math.round(bpm * 10) / 10;
  }

  // ---------- synthetic ----------
  private syntheticTempo(id: string): number {
    return 84 + (hash(id + ':bpm') % 49);
  }

  private synthetic(c: { bands: Float32Array; rms: number; onset: number }, id: string, t: number): void {
    const h = hash(id);
    const beatLen = 60 / this.syntheticTempo(id);
    const phase = (t % beatLen) / beatLen;
    const kick = Math.exp(-phase * 6); // decays after each beat
    const bar = Math.floor(t / (beatLen * 4));
    const offbeat = Math.exp(-(((t + beatLen / 2) % beatLen) / beatLen) * 9);
    const section = 0.75 + 0.25 * Math.sin(t / 23 + (h % 7)); // verses / choruses
    let sum = 0;
    for (let i = 0; i < BANDS; i++) {
      const x = i / BANDS;
      const tilt = 0.82 - 0.45 * x;
      const wobble = 0.5 + 0.5 * Math.sin(t * (1.3 + ((h >> (i % 13)) & 7) * 0.21) + i * 0.7 + (h % 97)) * Math.sin(t * 0.37 + i * 0.23 + bar);
      const low = x < 0.3 ? kick * (1 - x / 0.3) : 0;
      const high = x > 0.6 ? offbeat * (x - 0.6) * 1.4 : 0;
      const v = Math.min(1, section * (tilt * (0.35 + 0.4 * wobble) + 0.45 * low + high));
      c.bands[i] = v;
      sum += v;
    }
    c.rms = Math.min(1, (sum / BANDS) * (0.8 + 0.4 * kick));
    c.onset = kick;
  }
}
