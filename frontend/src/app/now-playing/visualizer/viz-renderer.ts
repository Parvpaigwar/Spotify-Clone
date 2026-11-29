// Canvas 2D drawing of the radial visualizer (no libraries). Per size, once: the background + fine concentric
// "record groove" rings (bone-white / lavender on deep purple-black) and a lines-only copy for highlights, the
// glow ring around the centre disc and the particle glow sprites. The rings are drawn ONCE into a static background
// canvas under a transparent one; per frame (on the transparent canvas) only: a loudness lift and a beat ripple
// travelling outward (the lines-only copy through an annulus clip, additive), the jagged dark radial spectrum
// sweeping around, beat dust, the glow ring, and the orbiting "next songs".
import { AnalysisSource, BANDS } from '../../core/audio-analysis.service';

/** The visualizer's view of a moment: smoothed in visualizer.component.ts from AudioAnalysisService.frame(). */
export interface VizFrame {
  source: AnalysisSource;
  /** 0..1 overall loudness (smoothed) */
  energy: number;
  /** 0..1, jumps to 1 on a beat and decays */
  beat: number;
  /** true on the frame a beat starts */
  onset: boolean;
}

export interface Orbiter {
  id: string | number;
  name: string;
  singer: string;
  image: string;
  color: string;
  /** current position (CSS px), written by draw() for hit tests */
  x: number;
  y: number;
  angle: number;
  radius: number;
  speed: number;
  tail: Float32Array; // last 10 positions (x, y)
}

interface Ripple {
  born: number;
  strength: number;
}
interface Dust {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  max: number;
}

/** Marrow's five mood accents: the colours of the orbiting next songs. */
export const ORBIT_COLORS = ['#b07cff', '#3ee0d0', '#ff4fa3', '#c6ff3d', '#ff5a1f'];

const BG = '#0d0717';
const BAR = '#040108';

const offscreen = (w: number, h: number): HTMLCanvasElement => {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
};

export class VizRenderer {
  private ctx: CanvasRenderingContext2D;
  private w = 0;
  private h = 0;
  private dpr = 1;
  cx = 0;
  cy = 0;
  discR = 60;
  private maxR = 0;
  private ready = false;
  private lines: HTMLCanvasElement | null = null; // rings only (for the additive highlights)
  private glow: HTMLCanvasElement | null = null; // disc edge glow ring
  private sprites = new Map<string, HTMLCanvasElement>();
  private glowColor = '';
  private accent = '#b07cff';
  private rotation = -Math.PI / 2;
  private ripples: Ripple[] = [];
  private dust: Dust[] = [];
  private jitter = new Float32Array(0);
  private barCount = 0;
  private tipX = new Float32Array(0);
  private tipY = new Float32Array(0);
  private time = 0;
  reduced = false;

  /** bg: the static rings (drawn once per size); canvas: the per-frame layer above it (transparent). */
  constructor(private bg: HTMLCanvasElement, private canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d')!;
  }

  /** New size (CSS px). centerX/centerY: where the disc sits, as fractions of the canvas. */
  resize(w: number, h: number, dpr: number, centerX = 0.5, centerY = 0.5): boolean {
    dpr = Math.min(2, Math.max(1, dpr));
    if (w === this.w && h === this.h && dpr === this.dpr && this.cx === w * centerX && this.cy === h * centerY) return false;
    this.w = w;
    this.h = h;
    this.dpr = dpr;
    this.canvas.width = this.bg.width = Math.round(w * dpr);
    this.canvas.height = this.bg.height = Math.round(h * dpr);
    this.cx = w * centerX;
    this.cy = h * centerY;
    this.discR = Math.round(Math.max(40, Math.min(112, Math.min(w, h) * 0.15)));
    this.maxR = Math.hypot(Math.max(this.cx, w - this.cx), Math.max(this.cy, h - this.cy)) + 4;
    this.barCount = Math.round(Math.max(90, Math.min(170, (this.maxR * 2 * Math.PI * 0.6) / 7)));
    this.jitter = new Float32Array(this.barCount);
    this.tipX = new Float32Array(this.barCount * 2);
    this.tipY = new Float32Array(this.barCount * 2);
    let s = 1234567;
    for (let i = 0; i < this.barCount; i++) {
      s = (s * 1103515245 + 12345) % 2147483648;
      this.jitter[i] = s / 2147483648;
    }
    this.prerender();
    this.glow = null;
    return true;
  }

  /** Mood colours (from body's --mood-accent / --mood-glow). */
  setColors(accent: string, glow: string): void {
    if (accent === this.accent && glow === this.glowColor) return;
    this.accent = accent || '#b07cff';
    this.glowColor = glow || 'rgba(176, 124, 255, 0.9)';
    this.glow = null;
  }

  private prerender(): void {
    const { w, h, dpr, cx, cy, discR } = this;
    const rings = this.bg;
    const lines = offscreen(w * dpr, h * dpr);
    const r = rings.getContext('2d')!;
    const l = lines.getContext('2d')!;
    r.scale(dpr, dpr);
    l.scale(dpr, dpr);
    // background: near-black with a deep purple bloom around the centre
    r.fillStyle = BG;
    r.fillRect(0, 0, w, h);
    const bloom = r.createRadialGradient(cx, cy, discR * 0.8, cx, cy, this.maxR);
    bloom.addColorStop(0, 'rgba(120, 86, 196, 0.7)');
    bloom.addColorStop(0.35, 'rgba(72, 44, 128, 0.5)');
    bloom.addColorStop(1, 'rgba(13, 7, 23, 0)');
    r.fillStyle = bloom;
    r.fillRect(0, 0, w, h);
    // grooves: a hairline every ~3 px, brightest near the disc, with broad soft bands like a record's tracks
    const gap = dpr >= 2 ? 2.6 : 3.2;
    const span = this.maxR - discR;
    for (const [c, alphaScale] of [[r, 1], [l, 1.25]] as [CanvasRenderingContext2D, number][]) {
      c.lineWidth = dpr >= 2 ? 0.75 : 1;
      let i = 0;
      for (let rad = discR + 3; rad < this.maxR; rad += gap, i++) {
        const x = (rad - discR) / span;
        const near = Math.exp(-x * 1.7);
        const bands = 0.78 + 0.22 * Math.sin(rad / 23) * Math.sin(rad / 61 + 1.3);
        const a = Math.min(1, (0.2 + 0.6 * near) * bands * alphaScale);
        // bone-white and lavender grooves, alternating softly
        c.strokeStyle = i % 3 === 0 ? `rgba(236, 229, 246, ${a})` : `rgba(178, 160, 226, ${a * 0.92})`;
        c.beginPath();
        c.arc(cx, cy, rad, 0, Math.PI * 2);
        c.stroke();
      }
    }
    // vignette at the edges
    const vig = r.createRadialGradient(cx, cy, this.maxR * 0.45, cx, cy, this.maxR);
    vig.addColorStop(0, 'rgba(13, 7, 23, 0)');
    vig.addColorStop(1, 'rgba(13, 7, 23, 0.5)');
    r.fillStyle = vig;
    r.fillRect(0, 0, w, h);
    this.ready = true;
    this.lines = lines;
  }

  private prerenderGlow(): void {
    const { discR, dpr } = this;
    const size = (discR + 46) * 2;
    const c = offscreen(size * dpr, size * dpr);
    const g = c.getContext('2d')!;
    g.scale(dpr, dpr);
    const m = size / 2;
    const grad = g.createRadialGradient(m, m, discR - 6, m, m, discR + 44);
    grad.addColorStop(0, 'rgba(255, 255, 255, 0)');
    grad.addColorStop(0.1, 'rgba(255, 255, 255, 0.95)');
    grad.addColorStop(0.16, this.glowColor);
    grad.addColorStop(0.42, this.glowColor.replace(/[\d.]+\)$/, '0.28)'));
    grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
    g.fillStyle = grad;
    g.beginPath();
    g.arc(m, m, discR + 44, 0, Math.PI * 2);
    g.arc(m, m, discR - 6, 0, Math.PI * 2, true);
    g.fill();
    this.glow = c;
  }

  private sprite(color: string): HTMLCanvasElement {
    let s = this.sprites.get(color);
    if (s) return s;
    const size = 40;
    s = offscreen(size * this.dpr, size * this.dpr);
    const g = s.getContext('2d')!;
    g.scale(this.dpr, this.dpr);
    const grad = g.createRadialGradient(20, 20, 0, 20, 20, 20);
    grad.addColorStop(0, '#ffffff');
    grad.addColorStop(0.16, color);
    grad.addColorStop(0.4, color + '66');
    grad.addColorStop(1, color + '00');
    g.fillStyle = grad;
    g.fillRect(0, 0, size, size);
    this.sprites.set(color, s);
    return s;
  }

  /** One frame. bands: BANDS values 0..1. dt in seconds. playing: rotate / orbit only while playing. */
  draw(bands: Float32Array, f: VizFrame, orbiters: Orbiter[], dt: number, playing: boolean, now: number): void {
    const { ctx, dpr, w, h, cx, cy, discR } = this;
    if (!this.ready) return;
    this.time += dt;
    if (!this.glow) this.prerenderGlow();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const motion = !this.reduced;
    // ---- grooves light up with the loudness, plus a ripple running outward on each beat
    if (motion && f.onset && f.source !== 'none') this.ripples.push({ born: now, strength: 0.5 + 0.5 * f.energy });
    if (this.ripples.length > 4) this.ripples.shift();
    ctx.globalCompositeOperation = 'lighter';
    const lift = (motion ? 0.1 + 0.4 * f.energy : 0.15 + 0.1 * f.energy) * (f.source === 'none' ? 0.4 : 1);
    if (lift > 0.02) {
      ctx.save();
      ctx.globalAlpha = lift;
      ctx.beginPath();
      ctx.arc(cx, cy, discR + (this.maxR - discR) * (0.3 + 0.35 * f.energy), 0, Math.PI * 2);
      ctx.clip();
      this.blitLines(discR + (this.maxR - discR) * (0.3 + 0.35 * f.energy));
      ctx.restore();
    }
    for (let i = this.ripples.length - 1; i >= 0; i--) {
      const rp = this.ripples[i];
      const age = (now - rp.born) / 1000;
      const rad = discR + age * (this.maxR * 0.9);
      if (rad - 40 > this.maxR) {
        this.ripples.splice(i, 1);
        continue;
      }
      const a = rp.strength * Math.max(0, 1 - age / 1.6) * 0.8;
      if (a < 0.02) continue;
      ctx.save();
      ctx.globalAlpha = a;
      ctx.beginPath();
      ctx.arc(cx, cy, rad + 26, 0, Math.PI * 2);
      ctx.arc(cx, cy, Math.max(discR, rad - 26), 0, Math.PI * 2, true);
      ctx.clip('evenodd');
      this.blitLines(rad + 26);
      ctx.restore();
    }
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;

    // ---- the dark radial spectrum: a sector of thin wedges, lows in the middle, highs at its edges
    if (playing && motion) this.rotation += dt * (0.12 + 0.55 * f.energy);
    if (motion) this.drawSpectrum(bands, f); // reduced motion: no moving bars, only the gentle glow pulse

    // ---- beat dust around the disc
    if (motion) this.drawDust(f, dt);

    // ---- glow ring on the disc edge (pulses on beats)
    const pulse = motion ? 0.16 + 0.84 * f.beat : 0.25 + 0.35 * (0.5 + 0.5 * Math.sin(this.time * 1.6)) * (0.4 + f.energy);
    const scale = 1 + (motion ? 0.035 * f.beat : 0);
    const g = this.glow!;
    const gs = (g.width / dpr) * scale;
    ctx.globalAlpha = Math.min(1, pulse);
    ctx.drawImage(g, cx - gs / 2, cy - gs / 2, gs, gs);
    ctx.globalAlpha = 1;
    // the disc itself is HTML above the canvas (cover + time); keep the area under it dark
    ctx.fillStyle = BG;
    ctx.beginPath();
    ctx.arc(cx, cy, discR * scale - 1, 0, Math.PI * 2);
    ctx.fill();

    // ---- next songs orbiting the disc
    this.drawOrbiters(orbiters, f, dt, playing && motion);
  }

  /** The lines-only rings, only the part inside a circle of radius r around the centre (less to copy). */
  private blitLines(r: number): void {
    const { ctx, dpr, cx, cy, w, h } = this;
    const x0 = Math.max(0, Math.floor(cx - r)), y0 = Math.max(0, Math.floor(cy - r));
    const x1 = Math.min(w, Math.ceil(cx + r)), y1 = Math.min(h, Math.ceil(cy + r));
    if (x1 <= x0 || y1 <= y0) return;
    ctx.drawImage(this.lines!, x0 * dpr, y0 * dpr, (x1 - x0) * dpr, (y1 - y0) * dpr, x0, y0, x1 - x0, y1 - y0);
  }

  private drawSpectrum(bands: Float32Array, f: VizFrame): void {
    const { ctx, cx, cy, discR } = this;
    const n = this.barCount;
    const span = Math.PI * (1.05 + 0.25 * f.energy); // the sector widens when it gets loud
    const step = span / n;
    const start = this.rotation - span / 2;
    const reach = this.maxR - discR;
    const inner = discR * 1.02;
    ctx.beginPath();
    let first = true;
    const { tipX, tipY } = this;
    for (let i = 0; i < n; i++) {
      const u = (i + 0.5) / n;
      const d = Math.abs(u - 0.5) * 2; // 0 middle … 1 edges
      const band = Math.min(BANDS - 1, Math.floor(d * d * 0.92 * BANDS + (this.jitter[i] > 0.7 ? 1 : 0)));
      const v = bands[band];
      const env = Math.pow(Math.sin(Math.PI * u), 0.55);
      const tilt = 1 + d * 0.9; // highs carry less energy: lift them a little
      const len = (0.07 + Math.pow(Math.min(1, v * tilt), 1.25) * (0.6 + 0.55 * this.jitter[i])) * env * reach;
      const r = inner + Math.max(2, len);
      const a0 = start + i * step;
      const a1 = a0 + step * 1.02; // touching wedges: one solid shape with a stepped edge
      const c0 = Math.cos(a0), s0 = Math.sin(a0), c1 = Math.cos(a1), s1 = Math.sin(a1);
      if (first) {
        ctx.moveTo(cx + c0 * inner, cy + s0 * inner);
        first = false;
      }
      ctx.lineTo(cx + c0 * r, cy + s0 * r);
      ctx.lineTo(cx + c1 * r, cy + s1 * r);
      ctx.lineTo(cx + c1 * inner, cy + s1 * inner);
      tipX[i * 2] = cx + c0 * r;
      tipY[i * 2] = cy + s0 * r;
      tipX[i * 2 + 1] = cx + c1 * r;
      tipY[i * 2 + 1] = cy + s1 * r;
    }
    ctx.arc(cx, cy, inner, start + span, start, true);
    ctx.closePath();
    ctx.fillStyle = BAR;
    ctx.fill();
    // a thin mood-coloured rim on the bar tips
    ctx.globalAlpha = 0.22 + 0.5 * f.beat;
    ctx.strokeStyle = this.accent;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 0; i < n; i++) {
      ctx.moveTo(tipX[i * 2], tipY[i * 2]);
      ctx.lineTo(tipX[i * 2 + 1], tipY[i * 2 + 1]);
    }
    ctx.stroke();
    ctx.globalAlpha = 1;
  }

  private drawDust(f: VizFrame, dt: number): void {
    const { ctx, cx, cy, discR } = this;
    if (f.onset && f.source !== 'none') {
      const count = Math.round(10 + 22 * f.energy);
      for (let i = 0; i < count && this.dust.length < 180; i++) {
        const a = Math.random() * Math.PI * 2;
        const r = discR * (1.04 + Math.random() * 0.3);
        const sp = 8 + Math.random() * 40;
        const life = 0.6 + Math.random() * 0.9;
        this.dust.push({ x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life, max: life });
      }
    }
    if (!this.dust.length) return;
    ctx.fillStyle = '#f1ebfa';
    for (let i = this.dust.length - 1; i >= 0; i--) {
      const d = this.dust[i];
      d.life -= dt;
      if (d.life <= 0) {
        this.dust[i] = this.dust[this.dust.length - 1];
        this.dust.pop();
        continue;
      }
      d.x += d.vx * dt;
      d.y += d.vy * dt;
      ctx.globalAlpha = (d.life / d.max) * 0.9;
      ctx.fillRect(d.x - 0.75, d.y - 0.75, 1.5, 1.5);
    }
    ctx.globalAlpha = 1;
  }

  private drawOrbiters(orbiters: Orbiter[], f: VizFrame, dt: number, moving: boolean): void {
    const { ctx, cx, cy } = this;
    for (const o of orbiters) {
      if (moving) o.angle += dt * o.speed * (1 + 0.8 * f.energy);
      const x = cx + Math.cos(o.angle) * o.radius;
      const y = cy + Math.sin(o.angle) * o.radius;
      // comet tail: the last positions, fading
      const t = o.tail;
      if (moving) {
        t.copyWithin(2, 0, t.length - 2);
        t[0] = x;
        t[1] = y;
      } else if (!t[0]) for (let i = 0; i < t.length; i += 2) (t[i] = x), (t[i + 1] = y);
      ctx.fillStyle = o.color;
      for (let i = 2; i < t.length; i += 2) {
        const k = 1 - i / t.length;
        ctx.globalAlpha = k * 0.55;
        const s = 1 + 2.2 * k;
        ctx.fillRect(t[i] - s / 2, t[i + 1] - s / 2, s, s);
      }
      ctx.globalAlpha = 1;
      const sp = this.sprite(o.color);
      const size = 30 + 8 * f.beat;
      ctx.drawImage(sp, x - size / 2, y - size / 2, size, size);
      o.x = x;
      o.y = y;
    }
  }

  /** The next song under a point (CSS px), or null. */
  hit(orbiters: Orbiter[], x: number, y: number): Orbiter | null {
    let best: Orbiter | null = null;
    let bestD = 22 * 22;
    for (const o of orbiters) {
      const d = (o.x - x) ** 2 + (o.y - y) ** 2;
      if (d < bestD) (best = o), (bestD = d);
    }
    return best;
  }
}
