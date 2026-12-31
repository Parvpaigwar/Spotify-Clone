// Equalizer settings: band layouts, presets, defaults and validation (plain data, no Angular).
// Feature set modelled on the popular Android "equalizer + bass booster" apps (user request 2026-12-05):
//  - 5 / 10 / 12 band equalizer, ±12 dB per band
//  - independent switches: Equalizer, Bass boost, Virtualizer (3D / wider stereo), Volume boost, Limiter
//  - limiter (anti-distortion) with threshold, ratio, attack, release and post gain
//  - genre presets + the listener's own saved presets
//  - auto-apply a preset when headphones / a speaker connect, and another one for the phone speaker
//  - backup / restore of the saved presets (a JSON file), plus the account copy (preferences key `eq`)
//  - Left / right balance (2026-12-10, user: "one earbud is quieter, let me set more volume in one ear"): a level per
//    ear, 0 … 150 % (100 = as recorded). Independent of the master switch (it's a hearing fix, not an effect).
//  - 8D (2026-12-31, user: "every song in 8D, like the 8D songs"): the song circles around the head (eight-d.ts).

export type BandCount = 5 | 10 | 12;
export const BAND_COUNTS: BandCount[] = [5, 10, 12];
export const MAX_DB = 12;
export const MIN_DB = -12;

/** Centre frequencies (Hz) per layout. 5 = Android's classic layout, 10 = ISO octaves, 12 = finer top end. */
export const BAND_FREQS: Record<BandCount, number[]> = {
  5: [60, 230, 910, 3600, 14000],
  10: [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000],
  12: [25, 50, 100, 200, 400, 800, 1600, 3200, 5000, 8000, 12000, 16000],
};

export interface LimiterSettings {
  on: boolean;
  threshold: number; // dB, -30 … 0
  ratio: number; // 1 … 20
  attack: number; // ms, 0 … 200
  release: number; // ms, 10 … 1000
  postGain: number; // dB, -12 … +12
}

/** Level per ear in % (0 … BAL_MAX, 100 = as recorded). */
export interface BalanceSettings {
  left: number;
  right: number;
}
export const BAL_MAX = 150;

/** 8D: the song circles around the listener's head (eight-d.ts). */
export type E8Shape = 'circle' | 'swing' | 'eight';
export const E8_SHAPES: E8Shape[] = ['circle', 'swing', 'eight'];
export interface E8Settings {
  on: boolean;
  /** seconds per turn, E8_SPEED_MIN … E8_SPEED_MAX */
  speed: number;
  /** how far it swings, 0 … 100 */
  depth: number;
  /** room (reverb) amount, 0 … 100 */
  room: number;
  shape: E8Shape;
}
export const E8_SPEED_MIN = 3;
export const E8_SPEED_MAX = 20;
export const E8_PRESETS: { id: string; name: string; e8: Omit<E8Settings, 'on'> }[] = [
  { id: 'classic', name: 'Classic 8D', e8: { speed: 8, depth: 100, room: 35, shape: 'circle' } },
  { id: 'slow', name: 'Slow orbit', e8: { speed: 14, depth: 85, room: 50, shape: 'circle' } },
  { id: 'spin', name: 'Fast spin', e8: { speed: 4, depth: 100, room: 20, shape: 'circle' } },
  { id: 'swing', name: 'Side to side', e8: { speed: 6, depth: 90, room: 25, shape: 'swing' } },
  { id: 'eight', name: 'Figure eight', e8: { speed: 10, depth: 100, room: 35, shape: 'eight' } },
];

/** Where the sound is at turn angle θ (radians): x = −1 left … +1 right, y = +1 in front … −1 behind. */
export function e8Pos(shape: E8Shape, th: number): { x: number; y: number } {
  const x = Math.sin(th);
  if (shape === 'swing') return { x, y: 1 };
  // a figure eight lying around the head: a loop round each ear (front → side → behind), crossing in the middle
  if (shape === 'eight') return { x, y: Math.sin(2 * th) };
  return { x, y: Math.cos(th) };
}

export interface EqSettings {
  v: 1;
  /** master switch: off = the element's sound is not processed at all */
  on: boolean;
  eqOn: boolean;
  bands: BandCount;
  gains: number[]; // dB per band (length = bands)
  preset: string; // id of the preset the gains came from ('custom' once edited)
  bassOn: boolean;
  bass: number; // 0 … 100
  virtOn: boolean;
  virt: number; // 0 … 100
  boostOn: boolean;
  boost: number; // 0 … 100 (→ 0 … +12 dB)
  limiter: LimiterSettings;
  /** the listener's own presets */
  custom: CustomPreset[];
  /** auto-apply: preset ids for "headphones / speaker connected" and "phone speaker" ('' = leave as is) */
  auto: { on: boolean; external: string; builtin: string };
  /** left / right ear levels (added 2026-12-10; older saved settings without it = even) */
  balance: BalanceSettings;
  /** 8D (added 2026-12-31; older saved settings without it = off) */
  e8: E8Settings;
}

export interface CustomPreset {
  id: string; // 'u:<time36>'
  name: string;
  bands: BandCount;
  gains: number[];
  bass?: number; // effect levels saved with it (applied when the effect is on)
  virt?: number;
  /** 8D saved with it (2026-12-31): applied as saved, on or off */
  e8?: E8Settings;
}

export interface Preset {
  id: string;
  name: string;
  /** curve as [Hz, dB] points (log-interpolated onto any band layout) */
  curve: [number, number][];
}

// Curves after the classic Android presets + common genre curves, written once as points so they fit 5, 10 or 12 bands.
export const PRESETS: Preset[] = [
  { id: 'flat', name: 'Flat', curve: [[20, 0], [20000, 0]] },
  { id: 'bass', name: 'Bass boost', curve: [[31, 7], [62, 6], [125, 4.5], [250, 2], [500, 0], [20000, 0]] },
  { id: 'rock', name: 'Rock', curve: [[31, 5], [62, 4], [125, 3], [250, 1], [500, -1], [1000, -1], [2000, 1], [4000, 3], [8000, 4], [16000, 4.5]] },
  { id: 'pop', name: 'Pop', curve: [[31, -1], [62, 1], [125, 3], [250, 4], [500, 4], [1000, 2], [2000, 0], [4000, -1], [8000, -1], [16000, -1.5]] },
  { id: 'hiphop', name: 'Hip-hop', curve: [[31, 6], [62, 5], [125, 2], [250, 3], [500, -1], [1000, -1], [2000, 1], [4000, 0], [8000, 2], [16000, 3]] },
  { id: 'edm', name: 'Dance / EDM', curve: [[31, 6], [62, 5], [125, 2], [250, 0], [500, 1], [1000, 2], [2000, 3], [4000, 3], [8000, 4], [16000, 3]] },
  { id: 'classical', name: 'Classical', curve: [[31, 4], [62, 3], [125, 2], [250, 1], [500, -1], [1000, -1], [2000, 0], [4000, 2], [8000, 3], [16000, 4]] },
  { id: 'jazz', name: 'Jazz', curve: [[31, 3], [62, 2], [125, 1], [250, 2], [500, -1], [1000, -1], [2000, 0], [4000, 1], [8000, 2], [16000, 3]] },
  { id: 'folk', name: 'Folk', curve: [[31, 2], [62, 2], [125, 1], [250, 0], [500, 1], [1000, 2], [2000, 2], [4000, 1], [8000, 0], [16000, 0]] },
  { id: 'metal', name: 'Heavy metal', curve: [[31, 4], [62, 4], [125, 2], [250, 0], [500, -2], [1000, -1], [2000, 2], [4000, 5], [8000, 4], [16000, 2]] },
  { id: 'vocal', name: 'Vocal', curve: [[31, -3], [62, -2], [125, -1], [250, 1], [500, 3], [1000, 4], [2000, 4], [4000, 3], [8000, 1], [16000, 0]] },
  { id: 'acoustic', name: 'Acoustic', curve: [[31, 4], [62, 4], [125, 3], [250, 1], [500, 1.5], [1000, 1], [2000, 2.5], [4000, 3], [8000, 3], [16000, 2]] },
  { id: 'lofi', name: 'Lo-fi', curve: [[31, 3], [62, 3.5], [125, 2], [250, 1], [500, 0], [1000, -0.5], [2000, -1.5], [4000, -3], [8000, -5], [16000, -7]] },
  { id: 'treble', name: 'Treble boost', curve: [[20, 0], [1000, 0], [2000, 1.5], [4000, 4], [8000, 6], [16000, 7]] },
  { id: 'night', name: 'Late night', curve: [[31, -4], [62, -3], [125, -1], [250, 0], [500, 1], [1000, 2], [2000, 2], [4000, 1], [8000, -1], [16000, -2]] },
];

const clamp = (v: unknown, lo: number, hi: number, dflt: number) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt;
};
const round1 = (v: number) => Math.round(v * 10) / 10;

/** dB of a curve at `hz` (linear in log-frequency between points, flat outside). */
export function curveAt(curve: [number, number][], hz: number): number {
  if (!curve.length) return 0;
  if (hz <= curve[0][0]) return curve[0][1];
  for (let i = 1; i < curve.length; i++) {
    const [f1, g1] = curve[i];
    if (hz <= f1) {
      const [f0, g0] = curve[i - 1];
      const k = Math.log(hz / f0) / Math.log(f1 / f0);
      return g0 + (g1 - g0) * k;
    }
  }
  return curve[curve.length - 1][1];
}

export function presetGains(preset: Preset, bands: BandCount): number[] {
  return BAND_FREQS[bands].map((f) => round1(curveAt(preset.curve, f)));
}

/** The same sound on another band layout (the current gains resampled). */
export function resample(gains: number[], from: BandCount, to: BandCount): number[] {
  if (from === to) return gains.slice();
  const curve = BAND_FREQS[from].map((f, i) => [f, gains[i] ?? 0] as [number, number]);
  return BAND_FREQS[to].map((f) => round1(curveAt(curve, f)));
}

export function defaultSettings(): EqSettings {
  return {
    v: 1,
    on: false,
    eqOn: true,
    bands: 10,
    gains: new Array(10).fill(0),
    preset: 'flat',
    bassOn: false,
    bass: 40,
    virtOn: false,
    virt: 40,
    boostOn: false,
    boost: 30,
    limiter: { on: true, threshold: -3, ratio: 12, attack: 3, release: 250, postGain: 0 },
    custom: [],
    auto: { on: false, external: '', builtin: '' },
    balance: { left: 100, right: 100 },
    e8: { on: false, speed: 8, depth: 100, room: 35, shape: 'circle' },
  };
}

/** Anything (localStorage, the server, an imported file) → valid settings. */
export function sanitize(raw: any): EqSettings {
  const d = defaultSettings();
  if (!raw || typeof raw !== 'object') return d;
  const bands: BandCount = BAND_COUNTS.includes(raw.bands) ? raw.bands : 10;
  const gains = Array.isArray(raw.gains) && raw.gains.length === bands ? raw.gains.map((g: unknown) => round1(clamp(g, MIN_DB, MAX_DB, 0))) : new Array(bands).fill(0);
  const l = raw.limiter || {};
  return {
    v: 1,
    on: !!raw.on,
    eqOn: raw.eqOn !== false,
    bands,
    gains,
    preset: typeof raw.preset === 'string' ? raw.preset.slice(0, 40) : 'custom',
    bassOn: !!raw.bassOn,
    bass: Math.round(clamp(raw.bass, 0, 100, d.bass)),
    virtOn: !!raw.virtOn,
    virt: Math.round(clamp(raw.virt, 0, 100, d.virt)),
    boostOn: !!raw.boostOn,
    boost: Math.round(clamp(raw.boost, 0, 100, d.boost)),
    limiter: {
      on: l.on !== false,
      threshold: round1(clamp(l.threshold, -30, 0, d.limiter.threshold)),
      ratio: round1(clamp(l.ratio, 1, 20, d.limiter.ratio)),
      attack: Math.round(clamp(l.attack, 0, 200, d.limiter.attack)),
      release: Math.round(clamp(l.release, 10, 1000, d.limiter.release)),
      postGain: round1(clamp(l.postGain, -12, 12, d.limiter.postGain)),
    },
    custom: sanitizeCustom(raw.custom),
    auto: {
      on: !!raw.auto?.on,
      external: typeof raw.auto?.external === 'string' ? raw.auto.external.slice(0, 40) : '',
      builtin: typeof raw.auto?.builtin === 'string' ? raw.auto.builtin.slice(0, 40) : '',
    },
    balance: {
      left: Math.round(clamp(raw.balance?.left, 0, BAL_MAX, 100)),
      right: Math.round(clamp(raw.balance?.right, 0, BAL_MAX, 100)),
    },
    e8: {
      on: !!raw.e8?.on,
      speed: round1(clamp(raw.e8?.speed, E8_SPEED_MIN, E8_SPEED_MAX, d.e8.speed)),
      depth: Math.round(clamp(raw.e8?.depth, 0, 100, d.e8.depth)),
      room: Math.round(clamp(raw.e8?.room, 0, 100, d.e8.room)),
      shape: E8_SHAPES.includes(raw.e8?.shape) ? raw.e8.shape : d.e8.shape,
    },
  };
}

export function sanitizeCustom(list: any): CustomPreset[] {
  if (!Array.isArray(list)) return [];
  const out: CustomPreset[] = [];
  for (const p of list) {
    if (!p || typeof p !== 'object') continue;
    const bands: BandCount = BAND_COUNTS.includes(p.bands) ? p.bands : 10;
    if (!Array.isArray(p.gains) || p.gains.length !== bands) continue;
    const name = String(p.name || '').trim().slice(0, 32);
    if (!name) continue;
    out.push({
      id: typeof p.id === 'string' && p.id.startsWith('u:') ? p.id.slice(0, 24) : `u:${Date.now().toString(36)}${out.length}`,
      name,
      bands,
      gains: p.gains.map((g: unknown) => round1(clamp(g, MIN_DB, MAX_DB, 0))),
      ...(p.bass !== undefined ? { bass: Math.round(clamp(p.bass, 0, 100, 0)) } : {}),
      ...(p.virt !== undefined ? { virt: Math.round(clamp(p.virt, 0, 100, 0)) } : {}),
      ...(p.e8 && typeof p.e8 === 'object' ? { e8: sanitize({ e8: p.e8 }).e8 } : {}),
    });
    if (out.length >= 30) break;
  }
  return out;
}

/** Both ears at 100 % (nothing to do). */
export const balanceEven = (b: BalanceSettings) => b.left === 100 && b.right === 100;

/** One balance number from the two levels: −100 = only left … 0 = even … +100 = only right. */
export function panOf(b: BalanceSettings): number {
  if (b.left === b.right) return 0;
  return b.left > b.right ? -Math.round((1 - b.right / b.left) * 100) : Math.round((1 - b.left / b.right) * 100);
}

/** Levels for a balance number, keeping the louder ear where it is (100 % when both are silent). */
export function withPan(b: BalanceSettings, pan: number): BalanceSettings {
  const top = Math.max(b.left, b.right) || 100;
  const p = Math.max(-100, Math.min(100, Math.round(pan)));
  if (p < 0) return { left: top, right: Math.round(top * (1 + p / 100)) };
  if (p > 0) return { left: Math.round(top * (1 - p / 100)), right: top };
  return { left: top, right: top };
}

/** The equalizer / effects part changes the sound (master on + something on). */
export function effectsActive(s: EqSettings): boolean {
  if (!s.on) return false;
  const eq = s.eqOn && s.gains.some((g) => Math.abs(g) >= 0.05);
  return eq || (s.bassOn && s.bass > 0) || (s.virtOn && s.virt > 0) || (s.boostOn && s.boost > 0) || s.limiter.on || s.e8.on;
}

/** Does anything actually change the sound? (false = no need to route the element at all) */
export function isActive(s: EqSettings): boolean {
  return effectsActive(s) || !balanceEven(s.balance);
}

export const fmtHz = (hz: number) => (hz >= 1000 ? `${+(hz / 1000).toFixed(hz % 1000 ? 1 : 0)}k` : `${hz}`);
export const fmtDb = (db: number) => `${db > 0 ? '+' : ''}${db.toFixed(Math.abs(db) < 10 && db % 1 ? 1 : 0)}`;
