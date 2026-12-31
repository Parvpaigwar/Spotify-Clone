// EqualizerService: Marrow's equalizer (5 / 10 / 12 bands, bass boost, virtualizer, volume boost, limiter, presets,
// auto-apply, backup). All Web Audio, no native code, so it reaches phones with an OTA web bundle.
//
//   inject(EqualizerService).open()   // the Equalizer sheet (an overlay in the back stack: Back closes it)
//
// How the sound gets processed (core/audio-route.ts has the browser rules):
//  - Off (default) = #audioPlayer is NOT routed through Web Audio at all (catalog songs still play from the
//    MediaSource, see byte-stream.ts: googlevideo paces a plain <audio>'s whole-file request → start stutter).
//  - On: the element is connected once to the shared graph and the chain (eq-graph.ts) sits between its input and
//    output. Browsers can't undo that connection, so switching off later = the chain is bypassed (input → output),
//    and the element stays routed until the page / app is reloaded.
//  - Website + local development: every <audio> source is CORS-capable → routed directly.
//  - Native app: googlevideo has no CORS for the app's origin, so with the equalizer on (or once routed) catalog
//    songs are fed through a same-origin MediaSource (byte-stream.ts, bytes over CapacitorHttp). Switching it on
//    during a song reloads that song at the same second through the MediaSource.
//  - Web mode's video player (cross-origin iframe) can't be processed: the sheet says so; previews still are.
// Settings: localStorage `marrowEqLS` (applied at startup before the first song) + preferences key `eq` (account),
// saved by themselves 400 ms after the last change (`saveState` drives the sheet's "Saved ✓" button).
// Left / right balance (settings.balance): independent of the master switch; a non-even balance alone routes the
// element too (both even + equalizer off = not routed, as before). testEar() lets the listener check each ear.
// 8D (settings.e8, eight-d.ts): one of the effects (needs the master switch); setE8() / applyE8Preset().
import { DOCUMENT, Injectable, NgZone, computed, effect, inject, signal, untracked } from '@angular/core';
import { NavStackService } from '../../core/nav-stack.service';
import { PreferencesService } from '../../core/preferences.service';
import { UiStateService } from '../../core/ui-state.service';
import { MODE_SWITCH } from '../../core/mode';
import { audioRoute, corsSafe, routeElement, routeSafe } from '../../core/audio-route';
import { PlayerService } from '../player.service';
import { EqGraph } from './eq-graph';
import { ByteStream, Prefetch, byteFallback, mseTypeFor, songKey } from './byte-stream';
import { playLog } from '../playback-log';
import { Capacitor } from '@capacitor/core';
import { BAND_FREQS, BalanceSettings, BandCount, CustomPreset, E8Settings, E8_PRESETS, EqSettings, PRESETS, defaultSettings, isActive, presetGains, resample, sanitize, sanitizeCustom } from './eq-model';
import { audioContext } from '../../core/audio-route';

const LS = 'marrowEqLS';
/** Catalog audio: googlevideo directly (native app), or through the dev server's /__yt/gv proxy / the Marrow bridge.
 *  Not on iOS (ManagedMediaSource needs more care there; the iOS app isn't distributed). */
const catalogAudio = (url: string): boolean => {
  if (Capacitor.getPlatform() === 'ios') return false;
  try {
    const u = new URL(url, location.href);
    return /(^|\.)googlevideo\.com$/i.test(u.hostname) || u.pathname.includes('/__yt/gv/');
  } catch {
    return false;
  }
};
const BYTES_LS = 'marrowEqBytesLS'; // dev/tests: '1' = feed same-origin catalog audio through the MediaSource too
const SAVE_DELAY = 400; // ms after the last change
const SLOW_SYNC = 5000; // ms: the account hasn't confirmed by then → "Saved on this device"
const TEST_MS = 2400; // "Test left / right" length

@Injectable({ providedIn: 'root' })
export class EqualizerService {
  private readonly document = inject(DOCUMENT);
  private readonly zone = inject(NgZone);
  private readonly prefs = inject(PreferencesService);
  private readonly player = inject(PlayerService);
  private readonly ui = inject(UiStateService);

  readonly settings = signal<EqSettings>(this.readLocal());
  readonly isOpen = signal(false);
  /** The Web Audio chain is in the sound path right now. */
  readonly live = signal(false);
  /** Web mode's video player is playing: its sound can't be processed (previews / app songs can). */
  readonly unavailable = computed(() => this.ui.panelMode() === 'youtube');
  readonly presets = PRESETS;
  readonly freqs = computed(() => BAND_FREQS[this.settings().bands]);
  /** Which ear "Test left / right" is playing right now. */
  readonly testing = signal<'left' | 'right' | null>(null);
  private readonly dirty = signal(false);
  private readonly slow = signal(false);
  /** saving = a change waits to be saved / sent; saved = on this device and (if possible) the account;
   *  device = saved here, the account copy will follow when the server answers. */
  readonly saveState = computed<'saving' | 'saved' | 'device'>(() => {
    if (this.dirty()) return 'saving';
    if (!this.prefs.unsynced().includes('eq')) return 'saved';
    return this.slow() ? 'device' : 'saving';
  });
  private saveTimer: any = null;
  private slowTimer: any = null;
  private pendingSave: EqSettings | null = null;

  private graph: EqGraph | null = null;
  private stream: ByteStream | null = null;
  private lastSaved = '';
  private routingWanted = false;
  /** The custom curve as the listener last shaped it (switching 10 → 5 → 10 bands must not lose detail). */
  private shaped: { bands: BandCount; gains: number[] } | null = null;

  constructor() {
    inject(NavStackService).overlay('equalizer', () => this.isOpen(), () => this.isOpen.set(false));
    this.lastSaved = JSON.stringify(this.settings());
    // The account's copy (server preferences) wins when it differs from what this device last saved
    effect(() => {
      const remote = this.prefs.value()['eq'];
      if (!remote) return;
      const clean = sanitize(remote);
      const text = JSON.stringify(clean);
      if (text === this.lastSaved) return;
      if (untracked(() => this.dirty())) return; // a local change is about to be saved: it wins
      untracked(() => {
        this.lastSaved = text;
        this.settings.set(clean);
        this.writeLocal(clean);
        this.sync();
      });
    });
    this.player.setSourceHook({
      map: (url, el) => this.mapSource(url, el),
      takes: (url) => this.wantsBytes(url),
      release: () => {
        this.stream?.stop();
        this.stream = null;
      },
      prefetch: (url) => this.prefetch(url),
      busy: () => !!this.stream?.progressing,
    });
    // first song / every song that starts: route once the source is safe and a context can run
    this.zone.runOutsideAngular(() => {
      const el = () => this.document.getElementById('audioPlayer') as HTMLAudioElement | null;
      const onPlaying = () => this.routingWanted && !audioRoute.graph && this.sync();
      const attach = () => {
        const a = el();
        if (!a) return void setTimeout(attach, 500);
        a.addEventListener('playing', onPlaying);
      };
      attach();
      window.addEventListener('pointerdown', () => this.routingWanted && !this.graph && this.sync(), { capture: true, passive: true });
      // leaving: a change still waiting for its save goes now (PreferencesService sends it with keepalive)
      window.addEventListener('pagehide', () => this.saveNow());
      this.document.addEventListener('visibilitychange', () => this.document.visibilityState === 'hidden' && this.saveNow());
      this.watchDevices();
    });
    queueMicrotask(() => this.sync());
    if (MODE_SWITCH) this.installTestHook();
  }

  // ---------- opening ----------
  open(): void {
    this.isOpen.set(true);
  }
  close(): void {
    this.isOpen.set(false);
  }

  // ---------- changing settings ----------
  /** Change settings: applied to the sound at once, saved (device + account). */
  update(patch: Partial<EqSettings>, { save = true } = {}): void {
    const next = sanitize({ ...this.settings(), ...patch });
    if (patch.gains && !('bands' in patch)) this.shaped = { bands: next.bands, gains: next.gains.slice() };
    this.settings.set(next);
    this.sync();
    if (save) this.save(next);
  }

  /** While dragging: only the sound changes (no signal, no saving). Call update() when the drag ends. */
  preview(patch: Partial<EqSettings>): void {
    const next = { ...this.settings(), ...patch } as EqSettings;
    this.graph?.apply(next);
  }

  /** Save a waiting change right now (the "Save" button, leaving the page). */
  saveNow(): void {
    if (!this.pendingSave) return;
    clearTimeout(this.saveTimer);
    const s = this.pendingSave;
    this.pendingSave = null;
    this.writeLocal(s);
    this.prefs.set('eq', s);
    this.prefs.flushNow();
    this.dirty.set(false);
    this.watchSync();
  }

  setBand(i: number, db: number, opts?: { save?: boolean }): void {
    const gains = this.settings().gains.slice();
    gains[i] = db;
    this.update({ gains, preset: 'custom' }, opts);
  }

  setBands(count: BandCount): void {
    const s = this.settings();
    if (s.bands === count) return;
    const preset = PRESETS.find((p) => p.id === s.preset);
    const src = this.shaped && this.shaped.gains.length === this.shaped.bands ? this.shaped : { bands: s.bands, gains: s.gains };
    const gains = preset ? presetGains(preset, count) : this.customGains(s.preset, count) ?? resample(src.gains, src.bands, count);
    this.update({ bands: count, gains });
  }

  applyPreset(id: string): void {
    const s = this.settings();
    const builtin = PRESETS.find((p) => p.id === id);
    if (builtin) return this.update({ preset: id, gains: presetGains(builtin, s.bands), eqOn: true, on: true });
    const mine = s.custom.find((p) => p.id === id);
    if (!mine) return;
    this.update({
      preset: id,
      gains: resample(mine.gains, mine.bands, s.bands),
      eqOn: true,
      on: true,
      ...(mine.bass !== undefined ? { bass: mine.bass } : {}),
      ...(mine.virt !== undefined ? { virt: mine.virt } : {}),
      ...(mine.e8 ? { e8: { ...mine.e8 } } : {}),
    });
  }

  // ---------- 8D ----------
  readonly e8Presets = E8_PRESETS;
  /** Change 8D settings (switching 8D on also switches the equalizer on: 8D is one of its effects). */
  setE8(patch: Partial<E8Settings>, opts?: { save?: boolean }): void {
    const e8 = { ...this.settings().e8, ...patch };
    this.update({ e8, ...(e8.on ? { on: true } : {}) }, opts);
  }
  applyE8Preset(id: string): void {
    const p = E8_PRESETS.find((x) => x.id === id);
    if (p) this.setE8({ ...p.e8, on: true });
  }
  /** The 8D preset the settings match right now ('' = own mix). */
  e8PresetId(): string {
    const e = this.settings().e8;
    return E8_PRESETS.find((p) => p.e8.speed === e.speed && p.e8.depth === e.depth && p.e8.room === e.room && p.e8.shape === e.shape)?.id ?? '';
  }
  /** Where the 8D turn is right now (0 … 1; null = 8D isn't in the sound path). */
  e8Phase(): number | null {
    return this.graph?.e8Phase() ?? null;
  }

  // ---------- left / right balance ----------
  setBalance(b: BalanceSettings, opts?: { save?: boolean }): void {
    this.update({ balance: b }, opts);
  }
  resetBalance(): void {
    this.update({ balance: { left: 100, right: 100 } });
  }

  /** Play something in one ear only, so the listener can check it: the current music when it goes through the
   *  chain (the other ear is muted for a moment), otherwise a soft tone at that ear's level. */
  testEar(side: 'left' | 'right'): void {
    clearTimeout(this.testTimer);
    const el = this.document.getElementById('audioPlayer') as HTMLAudioElement | null;
    const music = !!this.graph && !!el && !el.paused && this.player.currentEngine() === 'audio';
    this.graph?.soloEar(null);
    this.testing.set(side);
    if (music) {
      this.graph!.soloEar(side);
      this.lastTest = { side, via: 'music' };
    } else this.tone(side);
    this.testTimer = setTimeout(() => {
      this.graph?.soloEar(null);
      this.testing.set(null);
    }, TEST_MS);
  }
  private testTimer: any = null;
  /** For tests: what the last ear test played. */
  private lastTest: { side: string; via: 'music' | 'tone' } | null = null;

  private tone(side: 'left' | 'right'): void {
    const ctx = audioContext();
    this.lastTest = { side, via: 'tone' };
    if (!ctx) return;
    ctx.resume().catch(() => {});
    const b = this.settings().balance;
    const level = (side === 'left' ? b.left : b.right) / 100;
    const t0 = ctx.currentTime + 0.05;
    const merge = ctx.createChannelMerger(2);
    const ear = ctx.createGain();
    ear.gain.value = Math.min(1.5, level);
    merge.connect(ear).connect(ctx.destination);
    // three soft pips (A4 + a quiet octave), each faded in / out: easy to hear, never harsh
    for (let i = 0; i < 3; i++) {
      const start = t0 + i * 0.55;
      for (const [hz, vol] of [[440, 0.16], [880, 0.04]] as const) {
        const osc = ctx.createOscillator();
        osc.type = 'sine';
        osc.frequency.value = hz;
        const env = ctx.createGain();
        env.gain.setValueAtTime(0, start);
        env.gain.linearRampToValueAtTime(vol, start + 0.04);
        env.gain.setTargetAtTime(0, start + 0.3, 0.06);
        osc.connect(env).connect(merge, 0, side === 'left' ? 0 : 1);
        osc.start(start);
        osc.stop(start + 0.6);
      }
    }
    setTimeout(() => merge.disconnect(), TEST_MS + 400);
  }

  /** Everything back to the start (bands flat, effects off, balance even, equalizer off); the listener's own presets
   *  and auto-apply choices stay. */
  resetAll(): void {
    const s = this.settings();
    this.shaped = null;
    this.update({ ...defaultSettings(), custom: s.custom, auto: s.auto });
  }

  /** Reset the bands to flat (effects keep their switches). */
  reset(): void {
    this.update({ preset: 'flat', gains: new Array(this.settings().bands).fill(0) });
  }

  saveCustom(name: string): CustomPreset | null {
    const clean = name.trim().slice(0, 32);
    if (!clean) return null;
    const s = this.settings();
    const existing = s.custom.find((p) => p.name.toLowerCase() === clean.toLowerCase());
    const preset: CustomPreset = { id: existing?.id || `u:${Date.now().toString(36)}`, name: clean, bands: s.bands, gains: s.gains.slice(), bass: s.bass, virt: s.virt, e8: { ...s.e8 } };
    const custom = existing ? s.custom.map((p) => (p.id === existing.id ? preset : p)) : [preset, ...s.custom].slice(0, 30);
    this.update({ custom, preset: preset.id });
    return preset;
  }

  deleteCustom(id: string): void {
    const s = this.settings();
    const auto = { ...s.auto };
    if (auto.external === id) auto.external = '';
    if (auto.builtin === id) auto.builtin = '';
    this.update({ custom: s.custom.filter((p) => p.id !== id), preset: s.preset === id ? 'custom' : s.preset, auto });
  }

  presetName(id: string): string {
    return PRESETS.find((p) => p.id === id)?.name || this.settings().custom.find((p) => p.id === id)?.name || '';
  }

  // ---------- backup / restore ----------
  backupText(): string {
    const s = this.settings();
    return JSON.stringify({ marrowEq: 1, savedAt: new Date().toISOString(), presets: s.custom, settings: { ...s, custom: undefined } }, null, 1);
  }

  /** Restore presets (merged by name) and, if present, the settings. Returns how many presets came in. */
  restore(text: string): number {
    let data: any;
    try {
      data = JSON.parse(text);
    } catch {
      throw new Error('That file is not an equalizer backup');
    }
    if (!data || data.marrowEq !== 1) throw new Error('That file is not an equalizer backup');
    const incoming = sanitizeCustom(data.presets);
    const s = this.settings();
    const byName = new Map(s.custom.map((p) => [p.name.toLowerCase(), p]));
    for (const p of incoming) byName.set(p.name.toLowerCase(), { ...p, id: byName.get(p.name.toLowerCase())?.id || p.id });
    const custom = [...byName.values()].slice(0, 30);
    const settings = data.settings ? sanitize({ ...data.settings, custom }) : { ...s, custom };
    this.update(settings);
    return incoming.length;
  }

  // ---------- applying to the sound ----------
  /** Bring the audio path in line with the settings (route when needed, then apply). */
  private sync(): void {
    const s = this.settings();
    const want = isActive(s);
    this.routingWanted = want;
    audioRoute.wanted = want;
    if (this.graph) this.graph.apply(s);
    this.setLive(!!this.graph && s.on);
    if (!want || this.graph) return;
    const el = this.document.getElementById('audioPlayer') as HTMLAudioElement | null;
    if (!el || this.player.currentEngine() !== 'audio') return;
    // app: a song loaded before the equalizer was on (a direct catalog URL, or a CORS host loaded without CORS
    // mode) → the same song again at the same second, through the MediaSource / in CORS mode
    const cur = this.player.currentUrl();
    if (!routeSafe(el) && cur && (this.wantsBytes(cur) || corsSafe(cur))) {
      if (this.player.restartSource()) console.info('[eq] current song reloaded through the MediaSource');
      return; // routed on 'playing'
    }
    routeElement(el).then((g) => {
      if (!g || this.graph) return;
      this.graph = new EqGraph(g.ctx, g.input, g.output);
      this.graph.apply(this.settings());
      this.zone.run(() => this.setLive(this.settings().on));
    });
  }

  private setLive(v: boolean): void {
    if (this.live() !== v) this.live.set(v);
  }

  private forceBytes(): boolean {
    try {
      return MODE_SWITCH && localStorage.getItem(BYTES_LS) === '1';
    } catch {
      return false;
    }
  }

  /** Should this URL play through the MediaSource (so the element can be routed, or to avoid the paced stream)? */
  private wantsBytes(url: string): boolean {
    if (!url || !/^https?:/i.test(url)) return false;
    // catalog audio (googlevideo, or its dev proxy / the Marrow bridge): always, equalizer or not, because a plain
    // <audio> gets a paced whole-file stream and stutters at the start of fresh songs (byte-stream.ts, Claude.md)
    // …unless its byte stream already failed in this session (then the direct link, like before v1.3.0; not while
    // the element is routed through Web Audio: a direct googlevideo link would play as silence there)
    if (catalogAudio(url) && !!mseTypeFor(url)) return !(byteFallback.skips(url) && !audioRoute.routed);
    const force = this.forceBytes();
    if (!force && !audioRoute.native) return false; // browsers route CORS sources directly
    if (!force && corsSafe(url)) return false;
    if (!(isActive(this.settings()) || audioRoute.routed)) return false;
    return !!mseTypeFor(url);
  }

  /** The next song: fetched into memory once the current song is completely loaded or its read-ahead is full
   *  (never competing with its start; the old preload warmer downloaded the next song in parallel from the first
   *  seconds on). Not on Wi-Fi only its first seconds (byte-stream.ts Prefetch). */
  // (2026-12-27, "the next song takes 10–18 s" on phones: its first seconds now come once the current song is
  // HEAD_AFTER_S ahead, the rest (Wi-Fi) after settledAhead as before)
  private prefetch(url: string): void {
    if (this.nextUp?.url === url && this.nextUp.started) return;
    this.nextUp?.stop();
    const job = (this.nextUp = new Prefetch(url));
    const current = this.stream;
    const start = () => this.nextUp === job && songKey(url) !== songKey(this.player.currentUrl()) && job.run(current?.settledAhead);
    if (current) current.headReady.then((ok) => ok && start());
    else start();
  }
  private nextUp: Prefetch | null = null;
  private mappedKey = '';

  private mapSource(url: string, el: HTMLAudioElement): string | null {
    const key = songKey(url);
    if (this.nextUp && (songKey(this.nextUp.url) === key || key !== this.mappedKey)) {
      // the prefetched song is playing now: ByteStream starts from what came (byteCache); another song started
      // (a tap on Up next, a search result): that prefetch was for the old song's next one, it only takes bandwidth
      this.nextUp.stop();
      this.nextUp = null;
    }
    this.mappedKey = key;
    if (!this.wantsBytes(url)) {
      // routed in the app + a source the MediaSource can't take: it would play as silence → warn (it errors instead)
      if (audioRoute.routed && audioRoute.native && !corsSafe(url)) console.warn('[eq] a non-CORS source on a routed player:', url.slice(0, 60));
      return null;
    }
    const dur = Number(/[?&]dur=([\d.]+)/.exec(url)?.[1] || 0);
    const stream = (this.stream = new ByteStream(el, url, mseTypeFor(url)!, dur));
    stream.onFail = (why) => this.streamFailed(stream, url, why);
    return stream.objectUrl;
  }

  /** Safety net (2026-12-15, phone: a failing stream made the element error → the whole song reloaded, again and
   *  again): ONE recovery per song, at the same second, without an element error. Not routed → the song's direct
   *  link (as before v1.3.0; after 2 failures every song this session). Routed (equalizer on) → a fresh stream once.
   *  false = not handled (the element errors and the player's usual recovery runs). */
  private readonly restarted = new Set<string>();
  private streamFailed(stream: ByteStream, url: string, why: string): boolean {
    if (stream !== this.stream || this.player.currentUrl() !== url) return false;
    const key = songKey(url);
    if (audioRoute.routed) {
      if (this.restarted.has(key)) return false;
      this.restarted.add(key);
      playLog('recover', `stream failed (${why}): fresh stream at the same second (equalizer on)`, true);
    } else {
      if (byteFallback.songs.has(key)) return false;
      byteFallback.mark(key, why);
    }
    queueMicrotask(() => {
      if (!this.player.restartSource()) playLog('recover', 'could not restart the song', true);
    });
    return true;
  }

  // ---------- auto-apply on output changes ----------
  private outputs = -1;
  private watchDevices(): void {
    const md = navigator.mediaDevices;
    if (!md?.enumerateDevices || !md.addEventListener) return;
    const count = async () => (await md.enumerateDevices()).filter((d) => d.kind === 'audiooutput' && d.deviceId !== 'default' && d.deviceId !== 'communications').length;
    count().then((n) => (this.outputs = n), () => {});
    md.addEventListener('devicechange', async () => {
      const n = await count().catch(() => -1);
      const before = this.outputs;
      this.outputs = n;
      const auto = this.settings().auto;
      if (!auto.on || n < 0 || before < 0 || n === before) return;
      const id = n > before ? auto.external : auto.builtin;
      if (id) this.zone.run(() => this.applyPreset(id));
    });
  }

  // ---------- storage ----------
  private customGains(id: string, count: BandCount): number[] | null {
    const p = this.settings().custom.find((c) => c.id === id);
    return p ? resample(p.gains, p.bands, count) : null;
  }

  private readLocal(): EqSettings {
    try {
      return sanitize(JSON.parse(localStorage.getItem(LS) || 'null'));
    } catch {
      return sanitize(null);
    }
  }
  private writeLocal(s: EqSettings): void {
    try {
      localStorage.setItem(LS, JSON.stringify(s));
    } catch {}
  }
  /** Debounced: several quick changes (a drag, arrow keys) → one save. The local copy is written at once too, so a
   *  reload right after a change keeps it. */
  private save(s: EqSettings): void {
    this.lastSaved = JSON.stringify(s);
    this.writeLocal(s);
    this.pendingSave = s;
    this.dirty.set(true);
    this.slow.set(false);
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.saveNow(), SAVE_DELAY);
  }
  private watchSync(): void {
    this.slow.set(false);
    clearTimeout(this.slowTimer);
    this.slowTimer = setTimeout(() => this.slow.set(true), SLOW_SYNC);
  }

  // ---------- tests (dev builds only) ----------
  private installTestHook(): void {
    let tap: AnalyserNode | null = null;
    let ears: AnalyserNode[] | null = null;
    (window as any).__marrowEq = {
      /** RMS (0..1) of what leaves the graph right now (null = not routed): proves routed playback isn't silent */
      level: () => {
        const g = audioRoute.graph;
        if (!g) return null;
        if (!tap) {
          tap = g.ctx.createAnalyser();
          tap.fftSize = 2048;
          g.output.connect(tap);
        }
        const buf = new Float32Array(tap.fftSize);
        tap.getFloatTimeDomainData(buf);
        let sq = 0;
        for (const x of buf) sq += x * x;
        return Math.sqrt(sq / buf.length);
      },
      /** RMS per ear of what leaves the graph: { left, right } (null = not routed) */
      ears: () => {
        const g = audioRoute.graph;
        if (!g) return null;
        if (!ears) {
          const split = g.ctx.createChannelSplitter(2);
          ears = [g.ctx.createAnalyser(), g.ctx.createAnalyser()];
          g.output.connect(split);
          ears.forEach((a, i) => {
            a.fftSize = 2048;
            split.connect(a, i);
          });
        }
        const read = (a: AnalyserNode) => {
          const buf = new Float32Array(a.fftSize);
          a.getFloatTimeDomainData(buf);
          let sq = 0;
          let peak = 0;
          for (const x of buf) {
            sq += x * x;
            peak = Math.max(peak, Math.abs(x));
          }
          return { rms: +Math.sqrt(sq / buf.length).toFixed(5), peak: +peak.toFixed(4) };
        };
        const l = read(ears[0]);
        const r = read(ears[1]);
        return { left: l.rms, right: r.rms, peak: Math.max(l.peak, r.peak) };
      },
      saveState: () => this.saveState(),
      lastTest: () => this.lastTest,
      testEar: (side: 'left' | 'right') => this.zone.run(() => this.testEar(side)),
      e8Phase: () => this.e8Phase(),
      setE8: (p: Partial<E8Settings>) => this.zone.run(() => this.setE8(p)),
      settings: () => this.settings(),
      graph: () => this.graph?.snapshot() ?? null,
      context: () => audioRoute.context,
      routed: () => audioRoute.routed,
      stream: () => this.stream?.info ?? null,
      open: () => this.zone.run(() => this.open()),
      update: (p: Partial<EqSettings>) => this.zone.run(() => this.update(p)),
      preset: (id: string) => this.zone.run(() => this.applyPreset(id)),
      backupText: () => this.backupText(),
      restore: (text: string) => this.zone.run(() => this.restore(text)),
      deleteCustom: (id: string) => this.zone.run(() => this.deleteCustom(id)),
    };
  }
}
