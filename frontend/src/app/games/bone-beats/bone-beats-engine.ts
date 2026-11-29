// Bone Beats: the game rules, no DOM and no Angular (bone-beats.component.ts drives it, bone-beats-renderer.ts
// draws it). Everything is in PLAYBACK seconds of the song that is playing.
//
//  chart     note times built from AudioAnalysisService.beats() for a difficulty:
//              easy   = every 2nd beat (≥ 0.45 s apart)
//              normal = every beat (≥ 0.25 s apart)
//              hard   = beats + strong onsets between them (precomputed: the analysed onset strength read ahead;
//                       live / synthetic, which can't be read ahead: the off-beat of every other gap)
//  judging   |tap − note| ≤ 60 ms Perfect, ≤ 120 ms Good, ≤ 250 ms Miss (the note is used up), farther = a stray tap
//            (ignored); a note nobody tapped is a Miss 120 ms after its time.
//  score     Perfect 300, Good 100, × combo multiplier (1 + 0.5 per 10 in a row, up to 2.5×);
//            accuracy = (Perfect + ½ Good) / judged notes.
// Notes are pooled objects (reused across rounds and live re-charts): nothing is allocated per frame.
export type Difficulty = 'easy' | 'normal' | 'hard';
export type Judgement = 'perfect' | 'good' | 'miss';

export const WINDOW = { perfect: 0.06, good: 0.12, miss: 0.25 } as const;
/** Seconds a comet flies before it reaches the ring, per difficulty. */
export const LEAD: Record<Difficulty, number> = { easy: 2.0, normal: 1.6, hard: 1.35 };
const MIN_GAP: Record<Difficulty, number> = { easy: 0.45, normal: 0.25, hard: 0.2 };
const POINTS = { perfect: 300, good: 100 };

/** pending → judged (perfect / good / miss) or skipped (seeked past, page hidden). */
export enum NoteState {
  Pending = 0,
  Perfect = 1,
  Good = 2,
  Miss = 3,
  Skipped = 4,
}

export interface Note {
  t: number;
  state: NoteState;
  /** where it lands on the ring (radians) and its tail colour (index into the palette) */
  angle: number;
  color: number;
  /** playback time it was judged at, and tap − note (s) */
  judgedAt: number;
  delta: number;
  /** running number in the round (angles / colours follow it, so a re-chart doesn't reshuffle what's on screen) */
  n: number;
}

const GOLDEN = 2.399963229728653;

/** Build the note times for a difficulty from a beat list (sorted seconds). onsetAt: onset strength 0..1 at a
 *  time, when the source can be read ahead (precomputed); otherwise hard mode adds rhythmic off-beats. */
export function buildChart(beats: readonly number[], difficulty: Difficulty, from: number, end: number, onsetAt?: (t: number) => number): number[] {
  const gap = MIN_GAP[difficulty];
  const base: number[] = [];
  let k = 0;
  let last = -1e9;
  for (const t of beats) {
    if (t < from || t > end - 0.05) continue;
    if (difficulty === 'easy' && k++ % 2) continue;
    if (t - last < gap) continue;
    base.push(t);
    last = t;
  }
  if (difficulty !== 'hard') return base;
  const out: number[] = [];
  for (let i = 0; i < base.length; i++) {
    out.push(base[i]);
    const a = base[i], b = base[i + 1];
    if (b === undefined || b - a < 0.5) continue;
    if (onsetAt) {
      // the strongest onset in the middle of the gap, if it's a real hit
      let best = 0, at = 0;
      for (let t = a + 0.2; t <= b - 0.2; t += 1 / 30) {
        const v = onsetAt(t);
        if (v > best) (best = v), (at = t);
      }
      if (best > 0.55) out.push(+at.toFixed(3));
    } else if (i % 2 === 1) {
      out.push(+((a + b) / 2).toFixed(3));
    }
  }
  return out;
}

export interface RoundStats {
  score: number;
  combo: number;
  bestCombo: number;
  perfect: number;
  good: number;
  miss: number;
  /** notes judged + still pending (skipped ones don't count) */
  total: number;
  pending: number;
}

export class BoneBeatsEngine {
  difficulty: Difficulty = 'normal';
  readonly notes: Note[] = [];
  /** notes[0 … count) are this round's chart */
  count = 0;
  /** first note that may still be pending (everything before it is resolved) */
  private head = 0;
  private pool: Note[] = [];
  private serial = 0;
  readonly stats: RoundStats = { score: 0, combo: 0, bestCombo: 0, perfect: 0, good: 0, miss: 0, total: 0, pending: 0 };
  /** taps that judged a note: tap − note (s), for the calibration hint / tests */
  readonly deltas: number[] = [];

  reset(difficulty: Difficulty): void {
    this.difficulty = difficulty;
    for (let i = 0; i < this.count; i++) this.pool.push(this.notes[i]);
    this.notes.length = 0;
    this.count = 0;
    this.head = 0;
    this.serial = 0;
    this.deltas.length = 0;
    Object.assign(this.stats, { score: 0, combo: 0, bestCombo: 0, perfect: 0, good: 0, miss: 0, total: 0, pending: 0 });
  }

  private take(t: number): Note {
    const n = this.pool.pop() || ({} as Note);
    const i = this.serial++;
    n.t = t;
    n.state = NoteState.Pending;
    n.angle = (i * GOLDEN) % (Math.PI * 2) - Math.PI / 2;
    n.color = i % 5;
    n.judgedAt = 0;
    n.delta = 0;
    n.n = i;
    return n;
  }

  /** Replace the notes after `keepBefore` (not on screen yet) with `times` (a fresh chart, e.g. a better live
   *  tempo estimate). Notes before it stay as they are. */
  setChart(times: readonly number[], keepBefore: number): void {
    let keep = this.count;
    while (keep > 0 && this.notes[keep - 1].t >= keepBefore && this.notes[keep - 1].state === NoteState.Pending) keep--;
    for (let i = keep; i < this.count; i++) this.pool.push(this.notes[i]);
    this.notes.length = keep;
    this.serial = keep ? this.notes[keep - 1].n + 1 : 0;
    const last = keep ? this.notes[keep - 1].t : -1e9;
    const gap = MIN_GAP[this.difficulty];
    let prev = last;
    for (const t of times) {
      if (t < keepBefore || t - prev < gap) continue;
      this.notes.push(this.take(t));
      prev = t;
    }
    this.count = this.notes.length;
    this.recount();
  }

  private recount(): void {
    let pending = 0;
    for (let i = this.head; i < this.count; i++) if (this.notes[i].state === NoteState.Pending) pending++;
    const s = this.stats;
    s.pending = pending;
    s.total = s.perfect + s.good + s.miss + pending;
  }

  /** Notes whose time passed beyond the window: Miss (returns how many, for the crack effect via onMiss). */
  update(time: number, onMiss?: (n: Note) => void): void {
    while (this.head < this.count && this.notes[this.head].state !== NoteState.Pending) this.head++;
    for (let i = this.head; i < this.count; i++) {
      const n = this.notes[i];
      if (n.t + WINDOW.good >= time) break;
      if (n.state !== NoteState.Pending) continue;
      this.judge(n, 'miss', time, time - n.t);
      onMiss?.(n);
    }
  }

  /** Playback jumped (seek, page was hidden): notes in between are skipped, not missed. */
  skipBetween(from: number, to: number): void {
    for (let i = this.head; i < this.count; i++) {
      const n = this.notes[i];
      if (n.t > to) break;
      if (n.state === NoteState.Pending && n.t >= from - WINDOW.good) n.state = NoteState.Skipped;
    }
    this.recount();
  }

  /** A tap at playback time `time` (latency offset already applied). Returns the judged note or null (stray). */
  tap(time: number): Note | null {
    let best: Note | null = null;
    let bestD = Infinity;
    for (let i = this.head; i < this.count; i++) {
      const n = this.notes[i];
      const d = n.t - time;
      if (d > WINDOW.miss) break;
      if (n.state !== NoteState.Pending) continue;
      if (Math.abs(d) < Math.abs(bestD)) (best = n), (bestD = d);
    }
    if (!best || Math.abs(bestD) > WINDOW.miss) return null;
    const delta = -bestD;
    const abs = Math.abs(delta);
    this.judge(best, abs <= WINDOW.perfect ? 'perfect' : abs <= WINDOW.good ? 'good' : 'miss', time, delta);
    if (abs <= WINDOW.good) {
      this.deltas.push(delta);
      if (this.deltas.length > 400) this.deltas.shift();
    }
    return best;
  }

  private judge(n: Note, j: Judgement, time: number, delta: number): void {
    const s = this.stats;
    n.judgedAt = time;
    n.delta = delta;
    if (j === 'miss') {
      n.state = NoteState.Miss;
      s.miss++;
      s.combo = 0;
    } else {
      n.state = j === 'perfect' ? NoteState.Perfect : NoteState.Good;
      if (j === 'perfect') s.perfect++;
      else s.good++;
      s.combo++;
      if (s.combo > s.bestCombo) s.bestCombo = s.combo;
      s.score += Math.round(POINTS[j] * this.multiplier());
    }
    s.pending = Math.max(0, s.pending - 1);
  }

  multiplier(): number {
    return 1 + Math.min(3, Math.floor(this.stats.combo / 10)) * 0.5;
  }

  /** 0..100, one decimal (100 before anything was judged). */
  accuracy(): number {
    const s = this.stats;
    const judged = s.perfect + s.good + s.miss;
    return judged ? Math.round(((s.perfect + 0.5 * s.good) / judged) * 1000) / 10 : 100;
  }

  /** Index range of the notes that can be on screen at visual time `tv` (lead seconds ahead, a moment behind). */
  firstVisible(tv: number): number {
    let i = this.head;
    // judged notes just before head may still be fading out: walk back a little
    while (i > 0 && this.notes[i - 1].judgedAt > tv - 0.6) i--;
    return i;
  }

  /** The note times of the chart (tests / research). */
  times(): number[] {
    return this.notes.slice(0, this.count).map((n) => n.t);
  }
}
