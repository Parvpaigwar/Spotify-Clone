// EqualizerService: Marrow's equalizer (5 / 10 / 12 bands, bass boost, virtualizer, volume boost, limiter, presets,
// auto-apply, backup). All Web Audio, no native code, so it reaches phones with an OTA web bundle.
//
//   inject(EqualizerService).open()   // the Equalizer sheet (an overlay in the back stack: Back closes it)
//
// How the sound gets processed (core/audio-route.ts has the browser rules):
//  - Off (default) = #audioPlayer is NOT routed through Web Audio at all: playback exactly as before.
//  - On: the element is connected once to the shared graph and the chain (eq-graph.ts) sits between its input and
//    output. Browsers can't undo that connection, so switching off later = the chain is bypassed (input → output),
//    and the element stays routed until the page / app is reloaded.
//  - Website + local development: every <audio> source is CORS-capable → routed directly.
//  - Native app: googlevideo has no CORS for the app's origin, so with the equalizer on (or once routed) catalog
//    songs are fed through a same-origin MediaSource (byte-stream.ts, bytes over CapacitorHttp). Switching it on
//    during a song reloads that song at the same second through the MediaSource.
//  - Web mode's video player (cross-origin iframe) can't be processed: the sheet says so; previews still are.
// Settings: localStorage `marrowEqLS` (applied at startup before the first song) + preferences key `eq` (account).
import { DOCUMENT, Injectable, NgZone, computed, effect, inject, signal, untracked } from '@angular/core';
import { NavStackService } from '../../core/nav-stack.service';
import { PreferencesService } from '../../core/preferences.service';
import { UiStateService } from '../../core/ui-state.service';
import { MODE_SWITCH } from '../../core/mode';
import { audioRoute, corsSafe, routeElement, routeSafe } from '../../core/audio-route';
import { PlayerService } from '../player.service';
import { EqGraph } from './eq-graph';
import { ByteStream, mseTypeFor } from './byte-stream';
import { BAND_FREQS, BandCount, CustomPreset, EqSettings, PRESETS, isActive, presetGains, resample, sanitize, sanitizeCustom } from './eq-model';

const LS = 'marrowEqLS';
const BYTES_LS = 'marrowEqBytesLS'; // dev/tests: '1' = feed same-origin catalog audio through the MediaSource too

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
    });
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
    const preset: CustomPreset = { id: existing?.id || `u:${Date.now().toString(36)}`, name: clean, bands: s.bands, gains: s.gains.slice(), bass: s.bass, virt: s.virt };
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

  /** Should this URL play through the MediaSource (so the element can be routed)? */
  private wantsBytes(url: string): boolean {
    if (!url || !/^https?:/i.test(url)) return false;
    const force = this.forceBytes();
    if (!force && !audioRoute.native) return false; // browsers route CORS sources directly
    if (!force && corsSafe(url)) return false;
    if (!(isActive(this.settings()) || audioRoute.routed)) return false;
    return !!mseTypeFor(url);
  }

  private mapSource(url: string, el: HTMLAudioElement): string | null {
    if (!this.wantsBytes(url)) {
      // routed in the app + a source the MediaSource can't take: it would play as silence → warn (it errors instead)
      if (audioRoute.routed && audioRoute.native && !corsSafe(url)) console.warn('[eq] a non-CORS source on a routed player:', url.slice(0, 60));
      return null;
    }
    const dur = Number(/[?&]dur=([\d.]+)/.exec(url)?.[1] || 0);
    this.stream = new ByteStream(el, url, mseTypeFor(url)!, dur);
    return this.stream.objectUrl;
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
  private save(s: EqSettings): void {
    this.writeLocal(s);
    this.lastSaved = JSON.stringify(s);
    this.prefs.set('eq', s);
  }

  // ---------- tests (dev builds only) ----------
  private installTestHook(): void {
    let tap: AnalyserNode | null = null;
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
      settings: () => this.settings(),
      graph: () => this.graph?.snapshot() ?? null,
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
