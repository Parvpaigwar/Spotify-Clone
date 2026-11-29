// Canvas drawing of Bone Beats. The background is the Now Playing visualizer's own renderer (VizRenderer, used as
// is: the pre-rendered groove rings, the song's dark radial spectrum sweeping around, the glow ring on the centre
// disc and its ripple + dust, here fired by HITS). On top of it, on the same canvas, per frame:
//  - comets: a bone-white head with a mood-coloured tail, spiralling in from outside the view to the ring; a tick on
//    the ring shows where each one will land;
//  - hit bursts (pooled dust + a shock ring), miss cracks (a jagged split in the ring), missed comets sinking in;
//  - the results scene: a starfield and a slowly turning HUD ring (as at the end of the reel).
// No allocations per frame: particles / rings / cracks live in fixed typed-array pools, sprites are pre-rendered
// once per size. Everything is in CSS px (the viz renderer leaves the context scaled by devicePixelRatio ≤ 2).
import { VizFrame, VizRenderer, ORBIT_COLORS } from '../../now-playing/visualizer/viz-renderer';
import { Note, NoteState, WINDOW } from './bone-beats-engine';

/** Comet tail colours: Marrow's five mood accents (same as the visualizer's orbiting songs). */
export const COMET_COLORS = ORBIT_COLORS;
const BONE = '#f3ecdd';
const CRACK = '#ff4fa3';
const SWIRL = 1.25; // radians a comet turns around the disc on its way in
const TAIL = 14;

const offscreen = (w: number, h: number): HTMLCanvasElement => {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
};

const P_MAX = 420;
const RING_MAX = 6;
const CRACK_MAX = 6;
const CRACK_PTS = 9;

export class BoneBeatsRenderer {
  readonly viz: VizRenderer;
  private readonly ctx: CanvasRenderingContext2D;
  private w = 0;
  private h = 0;
  private dpr = 1;
  private r0 = 300; // where comets appear (just outside the view)
  reduced = false;
  private accent = '#b07cff';

  // sprites (per size / dpr)
  private head: HTMLCanvasElement | null = null;
  private tails: HTMLCanvasElement[] = [];
  private stars: HTMLCanvasElement | null = null;

  // pools
  private readonly px = new Float32Array(P_MAX);
  private readonly py = new Float32Array(P_MAX);
  private readonly pvx = new Float32Array(P_MAX);
  private readonly pvy = new Float32Array(P_MAX);
  private readonly plife = new Float32Array(P_MAX);
  private readonly pmax = new Float32Array(P_MAX);
  private readonly pcol = new Uint8Array(P_MAX); // 0-4 palette, 5 bone
  private pNext = 0;
  private pAlive = 0;
  private readonly ringBorn = new Float64Array(RING_MAX);
  private readonly ringPower = new Float32Array(RING_MAX);
  private ringNext = 0;
  private readonly crackBorn = new Float64Array(CRACK_MAX);
  private readonly crackAngle = new Float32Array(CRACK_MAX);
  private readonly crackPts = new Float32Array(CRACK_MAX * CRACK_PTS * 2); // (radius factor, angle offset) pairs
  private crackNext = 0;
  private resultsSpin = 0;

  /** Counters for the tests: what was drawn in the last frame. */
  readonly drawn = { comets: 0, particles: 0 };

  constructor(bg: HTMLCanvasElement, private readonly canvas: HTMLCanvasElement) {
    this.viz = new VizRenderer(bg, canvas);
    this.ctx = canvas.getContext('2d')!;
    this.ringBorn.fill(-1e9);
    this.crackBorn.fill(-1e9);
  }

  get cx(): number {
    return this.viz.cx;
  }
  get cy(): number {
    return this.viz.cy;
  }
  get discR(): number {
    return this.viz.discR;
  }

  resize(w: number, h: number, dpr: number): boolean {
    const changed = this.viz.resize(w, h, dpr, 0.5, 0.5);
    if (!changed && this.head) return false;
    this.w = w;
    this.h = h;
    this.dpr = Math.min(2, Math.max(1, dpr));
    this.r0 = Math.max(w, h) / 2 + 12; // the long side's edge: comets are visible for (almost) their whole flight
    this.prerender();
    return true;
  }

  setColors(accent: string, glow: string): void {
    this.accent = accent || '#b07cff';
    this.viz.setColors(accent, glow);
  }

  private prerender(): void {
    const d = this.dpr;
    // comet head: bone-white core with a soft halo
    const hs = 36;
    this.head = offscreen(hs * d, hs * d);
    let g = this.head.getContext('2d')!;
    g.scale(d, d);
    let grad = g.createRadialGradient(hs / 2, hs / 2, 0, hs / 2, hs / 2, hs / 2);
    grad.addColorStop(0, '#ffffff');
    grad.addColorStop(0.14, BONE);
    grad.addColorStop(0.3, 'rgba(243, 236, 221, 0.45)');
    grad.addColorStop(1, 'rgba(243, 236, 221, 0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, hs, hs);
    // tails: one soft dot per mood colour
    this.tails = COMET_COLORS.map((c) => {
      const s = offscreen(24 * d, 24 * d);
      const t = s.getContext('2d')!;
      t.scale(d, d);
      const gr = t.createRadialGradient(12, 12, 0, 12, 12, 12);
      gr.addColorStop(0, c);
      gr.addColorStop(0.35, c + 'aa');
      gr.addColorStop(1, c + '00');
      t.fillStyle = gr;
      t.fillRect(0, 0, 24, 24);
      return s;
    });
    // results starfield: dense around the ring, sparse farther out (seeded: the same sky every time)
    const { w, h } = this;
    this.stars = offscreen(w * d, h * d);
    g = this.stars.getContext('2d')!;
    g.scale(d, d);
    g.fillStyle = '#06030b';
    g.fillRect(0, 0, w, h);
    grad = g.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, Math.max(w, h) * 0.6);
    grad.addColorStop(0, 'rgba(76, 44, 128, 0.32)');
    grad.addColorStop(0.5, 'rgba(40, 22, 70, 0.18)');
    grad.addColorStop(1, 'rgba(6, 3, 11, 0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, w, h);
    let s = 987654321;
    const rnd = () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648;
    const ring = this.resultsR();
    for (let i = 0; i < 420; i++) {
      const a = rnd() * Math.PI * 2;
      const spread = rnd() < 0.7 ? ring * (1.05 + Math.abs(rnd() + rnd() - 1) * 1.1) : rnd() * Math.hypot(w, h) * 0.6;
      const x = w / 2 + Math.cos(a) * spread, y = h / 2 + Math.sin(a) * spread;
      const big = rnd();
      g.globalAlpha = 0.25 + 0.75 * rnd();
      g.fillStyle = big > 0.93 ? '#e8d8ff' : '#f6f1ff';
      const r = big > 0.93 ? 1.4 : 0.8;
      g.fillRect(x - r / 2, y - r / 2, r, r);
    }
    g.globalAlpha = 1;
  }

  private resultsR(): number {
    return Math.max(118, Math.min(230, Math.min(this.w, this.h) * 0.4));
  }

  // ---------------------------------------------------------------- effects (pooled)
  /** A hit at the ring, at `angle`: dust + a shock ring. power: 1 perfect, 0.6 good. */
  hit(angle: number, color: number, power: number, now: number): void {
    const { cx, cy, discR } = this;
    const x = cx + Math.cos(angle) * discR, y = cy + Math.sin(angle) * discR;
    const n = this.reduced ? 6 : Math.round(14 + 14 * power);
    for (let i = 0; i < n; i++) {
      const a = angle + (Math.random() - 0.5) * 2.4;
      const sp = 30 + Math.random() * 150 * power;
      this.spawn(x, y, Math.cos(a) * sp, Math.sin(a) * sp, 0.35 + Math.random() * 0.55, i % 3 === 0 ? color : 5);
    }
    this.ringBorn[this.ringNext] = now;
    this.ringPower[this.ringNext] = power;
    this.ringNext = (this.ringNext + 1) % RING_MAX;
  }

  /** A miss at `angle`: a crack in the ring + a few grey splinters. */
  miss(angle: number, now: number): void {
    const k = this.crackNext;
    this.crackNext = (k + 1) % CRACK_MAX;
    this.crackBorn[k] = now;
    this.crackAngle[k] = angle;
    // a jagged line from the ring outward (radius factor, angle offset), with a kink or two
    let off = 0;
    for (let i = 0; i < CRACK_PTS; i++) {
      off += (Math.random() - 0.5) * 0.09;
      this.crackPts[(k * CRACK_PTS + i) * 2] = 0.94 + i * (0.6 / (CRACK_PTS - 1)) + (Math.random() - 0.5) * 0.03;
      this.crackPts[(k * CRACK_PTS + i) * 2 + 1] = off;
    }
    const { cx, cy, discR } = this;
    const x = cx + Math.cos(angle) * discR, y = cy + Math.sin(angle) * discR;
    const n = this.reduced ? 3 : 8;
    for (let i = 0; i < n; i++) {
      const a = angle + Math.PI + (Math.random() - 0.5) * 1.6;
      const sp = 20 + Math.random() * 60;
      this.spawn(x, y, Math.cos(a) * sp, Math.sin(a) * sp, 0.4 + Math.random() * 0.4, 6);
    }
  }

  private spawn(x: number, y: number, vx: number, vy: number, life: number, col: number): void {
    // round robin over the pool: the oldest particle is replaced when it's full
    const i = this.pNext;
    this.pNext = (i + 1) % P_MAX;
    if (this.plife[i] <= 0) this.pAlive++;
    this.px[i] = x;
    this.py[i] = y;
    this.pvx[i] = vx;
    this.pvy[i] = vy;
    this.plife[i] = this.pmax[i] = life;
    this.pcol[i] = col;
  }

  clearEffects(): void {
    this.plife.fill(0);
    this.pAlive = 0;
    this.ringBorn.fill(-1e9);
    this.crackBorn.fill(-1e9);
  }

  // ---------------------------------------------------------------- the game frame
  /**
   * bands / vf: the music (VizRenderer). notes[from … count): the chart; tv: heard playback time; lead: comet
   * flight time (s); now: performance.now().
   */
  draw(bands: Float32Array, vf: VizFrame, notes: Note[], from: number, count: number, tv: number, lead: number, dt: number, playing: boolean, now: number): void {
    this.viz.draw(bands, vf, [], dt, playing, now);
    const ctx = this.ctx;
    const { cx, cy, discR } = this;
    ctx.globalCompositeOperation = 'lighter';
    this.drawShockRings(now);
    // landing ticks on the ring, then the comets
    let comets = 0;
    const span = this.r0 - discR;
    for (let i = from; i < count; i++) {
      const n = notes[i];
      const rem = n.t - tv;
      if (rem > lead) break;
      const p = 1 - rem / lead;
      if (n.state === NoteState.Pending) {
        if (p > 0.5) {
          const k = Math.min(1, (p - 0.5) / 0.5);
          ctx.globalAlpha = 0.15 + 0.75 * k * k;
          ctx.strokeStyle = COMET_COLORS[n.color];
          ctx.lineWidth = 2 + 2 * k;
          ctx.beginPath();
          ctx.arc(cx, cy, discR + 1, n.angle - 0.09, n.angle + 0.09);
          ctx.stroke();
        }
        this.drawComet(n, p, span, rem);
        comets++;
      } else if (n.state === NoteState.Miss) {
        // a missed comet sinks into the disc and fades
        const age = tv - n.judgedAt;
        if (age < 0.35 && age >= 0) {
          const r = discR * (1 - age * 1.2);
          ctx.globalAlpha = 0.6 * (1 - age / 0.35);
          const s = 16;
          ctx.drawImage(this.tails[n.color], cx + Math.cos(n.angle) * r - s / 2, cy + Math.sin(n.angle) * r - s / 2, s, s);
        }
      }
    }
    this.drawn.comets = comets;
    ctx.globalAlpha = 1;
    this.drawParticles(dt);
    ctx.globalCompositeOperation = 'source-over';
    this.drawCracks(now);
    ctx.globalAlpha = 1;
  }

  private drawComet(n: Note, p: number, span: number, rem: number): void {
    const ctx = this.ctx;
    const { cx, cy, discR } = this;
    const tail = this.tails[n.color];
    // tail: earlier points of the same path, smaller and fainter
    for (let k = TAIL; k >= 1; k--) {
      const pk = p - k * 0.013;
      if (pk < 0) continue;
      const q = 1 - pk;
      const r = discR + span * q;
      const a = n.angle - SWIRL * q * q;
      const f = 1 - k / (TAIL + 1);
      const s = 5 + 13 * f;
      ctx.globalAlpha = 0.75 * f * Math.min(1, pk / 0.1);
      ctx.drawImage(tail, cx + Math.cos(a) * r - s / 2, cy + Math.sin(a) * r - s / 2, s, s);
    }
    // head (late notes keep going a little into the disc while they can still be hit)
    const q = 1 - p;
    const r = q >= 0 ? discR + span * q : discR * (1 + q * 0.8);
    const a = n.angle - SWIRL * Math.max(0, q) * Math.max(0, q);
    const near = rem < 0.18 && rem > -WINDOW.good ? 1 - Math.abs(rem) / 0.18 : 0;
    const s = 26 + 12 * Math.max(0, near);
    ctx.globalAlpha = Math.min(1, p / 0.1); // fades in where it enters (the short side starts inside the view)
    ctx.drawImage(this.head!, cx + Math.cos(a) * r - s / 2, cy + Math.sin(a) * r - s / 2, s, s);
  }

  private drawShockRings(now: number): void {
    const ctx = this.ctx;
    const { cx, cy, discR } = this;
    for (let i = 0; i < RING_MAX; i++) {
      const age = (now - this.ringBorn[i]) / 1000;
      if (age < 0 || age > 0.5) continue;
      const k = age / 0.5;
      ctx.globalAlpha = (1 - k) * (0.35 + 0.5 * this.ringPower[i]);
      ctx.strokeStyle = BONE;
      ctx.lineWidth = 2.5 * (1 - k) + 0.5;
      ctx.beginPath();
      ctx.arc(cx, cy, discR + 4 + k * discR * 0.9, 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  private drawParticles(dt: number): void {
    if (!this.pAlive) return (this.drawn.particles = 0), undefined;
    const ctx = this.ctx;
    let alive = 0;
    // one fillStyle per colour group (7 groups), no sorting / allocation
    for (let col = 0; col < 7; col++) {
      ctx.fillStyle = col < 5 ? COMET_COLORS[col] : col === 5 ? BONE : '#8d7fa6';
      for (let i = 0; i < P_MAX; i++) {
        if (this.plife[i] <= 0 || this.pcol[i] !== col) continue;
        const l = (this.plife[i] -= dt);
        if (l <= 0) continue;
        alive++;
        this.pvx[i] *= 0.96;
        this.pvy[i] *= 0.96;
        const x = (this.px[i] += this.pvx[i] * dt);
        const y = (this.py[i] += this.pvy[i] * dt);
        const k = l / this.pmax[i];
        ctx.globalAlpha = k;
        const s = col === 6 ? 2.2 : 1.2 + 1.3 * k;
        ctx.fillRect(x - s / 2, y - s / 2, s, s);
      }
    }
    this.pAlive = alive;
    this.drawn.particles = alive;
    ctx.globalAlpha = 1;
  }

  private drawCracks(now: number): void {
    const ctx = this.ctx;
    const { cx, cy, discR } = this;
    for (let k = 0; k < CRACK_MAX; k++) {
      const age = (now - this.crackBorn[k]) / 1000;
      if (age < 0 || age > 0.8) continue;
      const fade = 1 - age / 0.8;
      const base = this.crackAngle[k];
      const grow = Math.min(1, age / 0.08); // splits open fast
      const pts = Math.max(2, Math.round(CRACK_PTS * grow));
      for (const [color, width, alpha] of CRACK_STROKES) {
        ctx.globalAlpha = fade * alpha;
        ctx.strokeStyle = color === 'accent' ? CRACK : color;
        ctx.lineWidth = width;
        ctx.beginPath();
        for (let i = 0; i < pts; i++) {
          const rf = this.crackPts[(k * CRACK_PTS + i) * 2];
          const a = base + this.crackPts[(k * CRACK_PTS + i) * 2 + 1];
          const x = cx + Math.cos(a) * discR * rf, y = cy + Math.sin(a) * discR * rf;
          if (i) ctx.lineTo(x, y);
          else ctx.moveTo(x, y);
        }
        ctx.stroke();
      }
      // the ring itself goes dark where it cracked
      ctx.globalAlpha = fade * 0.85;
      ctx.strokeStyle = '#05020a';
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.arc(cx, cy, discR + 1, base - 0.07, base + 0.07);
      ctx.stroke();
    }
  }

  // ---------------------------------------------------------------- results: the star ring
  drawResults(dt: number, accuracy: number): void {
    const ctx = this.ctx;
    const { w, h, dpr } = this;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    ctx.drawImage(this.stars!, 0, 0);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (!this.reduced) this.resultsSpin += dt * 0.12;
    const cx = w / 2, cy = h / 2, R = this.resultsR();
    // ticks (alternating long / short), turning slowly
    ctx.strokeStyle = BONE;
    ctx.globalAlpha = 0.85;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    const ticks = 120;
    for (let i = 0; i < ticks; i++) {
      const a = this.resultsSpin + (i / ticks) * Math.PI * 2;
      const len = i % 5 === 0 ? 9 : 4.5;
      const c = Math.cos(a), s = Math.sin(a);
      ctx.moveTo(cx + c * R, cy + s * R);
      ctx.lineTo(cx + c * (R + len), cy + s * (R + len));
    }
    ctx.stroke();
    // thin bone ring, then the accuracy arc in the mood colour on a faint track
    ctx.globalAlpha = 0.7;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(cx, cy, R * 0.9, 0, Math.PI * 2);
    ctx.stroke();
    ctx.globalAlpha = 0.25;
    ctx.strokeStyle = this.accent;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(cx, cy, R * 0.78, 0, Math.PI * 2);
    ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.lineWidth = 3;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(cx, cy, R * 0.78, -Math.PI / 2, -Math.PI / 2 + (Math.PI * 2 * Math.max(0, Math.min(100, accuracy))) / 100);
    ctx.stroke();
    ctx.lineCap = 'butt';
  }
}

const CRACK_STROKES: [string, number, number][] = [
  ['accent', 4, 0.35],
  ['#05020a', 2.2, 0.9],
  [BONE, 0.9, 0.9],
];
