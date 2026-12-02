import { Component, DestroyRef, ElementRef, NgZone, afterNextRender, computed, inject, signal, viewChild } from '@angular/core';
import { SongData } from '../../core/models';
import { imageUrl } from '../../core/media';
import { OnlineSongsService } from '../../core/online-songs.service';
import { LibraryActionsService } from '../library-actions.service';
import { VizBase } from './viz-base';
import { stage as stageWork } from '../../core/idle';

const DECADES = [2020, 2010, 2000, 1990, 1980, 1970, 1960, 1950];
/** One decade per third of a turn. */
const STEP = (Math.PI * 2) / 3;
const MAX_TURN = STEP * (DECADES.length - 1);
const ORBITERS = 8;
const COLORS = ['#c6ff3d', '#ff4fa3', '#7d8bff', '#ffc200', '#3ee0d0', '#ff7ad9', '#a45bff', '#f3ecdf'];

interface Dot {
  song: SongData;
  img: HTMLImageElement;
  color: string;
  x: number;
  y: number;
  r: number;
}

// "Dig through time" (home; phone + desktop; same in Web and App mode — only the search behind it differs):
// a record seen from above (fine concentric grooves, pre-rendered once per size into an offscreen canvas), a dark
// jagged "eclipse" sweeping around it, and a centre disc counting the year. Drag the record round (or ‹ › / arrow
// keys) to travel 2020 → 1950: one third of a turn per decade; on release it settles on the nearest decade, and that
// decade's songs (catalog / iTunes search "<decade>s hindi songs", cached per session) orbit as small glowing covers.
// Tap one to play it; "Play this decade" plays them all.
// Performance: ONE canvas, DPR ≤ 2; the rAF loop runs outside Angular and only while dragging or settling, and only
// while the dial is on screen; the year counter is written straight into the DOM (no change detection per frame);
// reduced motion = no settle animation (it jumps). The covers are not autoplay markers (songs from another era).
@Component({
  selector: 'section[app-time-dial]',
  host: { class: 'App__section hv-time', 'aria-label': 'Dig through time' },
  template: `
    <div class="App__section-header hv-grave-head">
      <img class="hv-grave-avatar" src="/theme/pins/vinyl-hands.webp" alt="" aria-hidden="true" />
      <span class="hv-grave-titles"><span class="hv-overline">Spin the record</span><h2>Dig through time</h2></span>
    </div>
    <div class="hv-time-stage" #stage>
      <canvas #canvas class="hv-time-canvas" aria-hidden="true"></canvas>
      <div class="hv-time-disc" aria-live="polite">
        <span class="hv-time-year" #year>2020</span>
        <span class="hv-time-sub">dig up the {{ label() }}' bones</span>
      </div>
      @if (loading()) {<span class="hv-time-hint">Digging…</span>} @else if (!songs().length) {<span class="hv-time-hint">Nothing dug up for the {{ label() }}</span>}
      @else {<span class="hv-time-hint">Drag the record to travel in time</span>}
    </div>
    <div class="hv-caption hv-time-bar">
      <button type="button" class="hv-time-step" aria-label="Newer decade" [disabled]="index() === 0" (click)="go(index() - 1)"><i class="fa-solid fa-chevron-left" aria-hidden="true"></i></button>
      <span class="hv-caption-text"><span class="hv-caption-title">The {{ label() }}</span><span class="hv-caption-sub">{{ songs().length ? songs().length + ' songs' : '…' }}</span></span>
      <button type="button" class="hv-time-step" aria-label="Older decade" [disabled]="index() === decades.length - 1" (click)="go(index() + 1)"><i class="fa-solid fa-chevron-right" aria-hidden="true"></i></button>
      <button type="button" class="m-playall hv-time-play" [disabled]="!songs().length || actions.isStarting('The ' + label())" [class.is-busy]="actions.isStarting('The ' + label())" [attr.aria-busy]="actions.isStarting('The ' + label())" (click)="playDecade()"><i [class]="actions.isStarting('The ' + label()) ? 'fa-solid fa-circle-notch fa-spin' : 'fa-solid fa-play'" aria-hidden="true"></i> Play this decade</button>
    </div>
    <!-- the orbiting songs for keyboards / screen readers (and tests): the canvas is decorative -->
    <ul class="hv-time-list">
      @for (s of songs(); track s.id) {<li><button type="button" [attr.data-time-song]="s.id" (click)="play(s)">{{ s.name }} · {{ s.singer }}</button></li>}
    </ul>
  `,
})
export class TimeDialComponent extends VizBase {
  private readonly online = inject(OnlineSongsService);
  protected readonly actions = inject(LibraryActionsService);
  private readonly zone = inject(NgZone);
  private readonly canvasRef = viewChild.required<ElementRef<HTMLCanvasElement>>('canvas');
  private readonly stageRef = viewChild.required<ElementRef<HTMLElement>>('stage');
  private readonly yearRef = viewChild.required<ElementRef<HTMLElement>>('year');

  protected readonly decades = DECADES;
  protected readonly index = signal(0);
  protected readonly label = computed(() => `${String(DECADES[this.index()]).slice(2)}s`.replace(/^(\d)/, "'$1"));
  protected readonly songs = signal<SongData[]>([]);
  protected readonly loading = signal(false);
  private readonly cache = new Map<number, SongData[]>();

  // dial state (plain fields: the frame loop must not touch signals)
  private turn = 0; // radians, 0 = 2020s
  private target: number | null = null;
  private velocity = 0;
  private dragging = false;
  private frame = 0;
  private visible = false;
  private started = false;
  private w = 0;
  private h = 0;
  private dpr = 1;
  private grooves: HTMLCanvasElement | null = null;
  /** The staged background preparation ran (before it, sizes are not measured and nothing is drawn). */
  private prepared = false;
  private jag: number[] = [];
  private dots: Dot[] = [];
  private reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;

  constructor() {
    super();
    // jagged eclipse edge: 240 spokes, smooth swell + random bars, over ~210° of the circle
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < 240; i++) {
      const a = (i / 240) * Math.PI * 2;
      const inSpan = a < Math.PI * 1.17;
      const swell = Math.sin((a / (Math.PI * 1.17)) * Math.PI);
      this.jag.push(inSpan ? 0.12 + swell * 0.7 + (rnd() < 0.55 ? rnd() * 0.22 : rnd() * 0.05) : 0);
    }
    const destroyRef = inject(DestroyRef);
    afterNextRender(() => {
      const canvas = this.canvasRef().nativeElement;
      const stage = this.stageRef().nativeElement;
      this.zone.runOutsideAngular(() => {
        // Startup (2026-12-02): the grooves are pre-rendered and the first decade searched in the BACKGROUND after
        // the first screen (core/idle.ts stage: an idle moment, never mid-scroll), not during the first render and
        // not only when the dial scrolls near: by the time the listener gets here it is drawn and filled.
        stageWork(20, () => {
          this.prepared = true;
          this.resize();
          this.draw(true);
          if (!this.started) {
            this.started = true;
            this.zone.run(() => this.load(0));
          }
        });
        const ro = new ResizeObserver(() => this.prepared && this.resize());
        ro.observe(stage);
        const io = new IntersectionObserver(
          ([e]) => {
          this.visible = e.isIntersecting;
          // the first decade is searched only when the dial comes near the screen (no extra work at start-up)
          if (this.visible && !this.started) {
            this.started = true;
            this.zone.run(() => this.load(0));
          }
          if (this.visible) {
            if (!this.prepared) {
              this.prepared = true; // scrolled here before the background got to it: prepare now
              this.resize();
            }
            this.draw();
          } else this.stop();
          },
          { rootMargin: '400px 0px' },
        );
        io.observe(stage);
        const down = (e: PointerEvent) => this.onDown(e);
        const move = (e: PointerEvent) => this.onMove(e);
        const up = (e: PointerEvent) => this.onUp(e);
        canvas.addEventListener('pointerdown', down);
        canvas.addEventListener('pointermove', move);
        canvas.addEventListener('pointerup', up);
        canvas.addEventListener('pointercancel', up);
        destroyRef.onDestroy(() => {
          ro.disconnect();
          io.disconnect();
          this.stop();
        });
      });
    });
  }

  // ---------- data ----------
  private async load(i: number): Promise<void> {
    const decade = DECADES[i];
    let list = this.cache.get(decade);
    if (!list) {
      this.loading.set(true);
      list = await this.online.searchSongs(`${decade}s hindi songs`, 16).catch(() => [] as SongData[]);
      this.cache.set(decade, list);
    }
    if (DECADES[this.index()] !== decade) return; // the dial moved on meanwhile
    this.loading.set(false);
    this.songs.set(list);
    this.makeDots(list.slice(0, ORBITERS));
  }

  private makeDots(list: SongData[]): void {
    this.dots = list.map((song, i) => {
      const img = new Image();
      img.decoding = 'async';
      img.onload = () => this.draw();
      img.src = imageUrl(song.image);
      return { song, img, color: COLORS[i % COLORS.length], x: 0, y: 0, r: 0 };
    });
    this.draw();
  }

  protected go(i: number): void {
    const next = Math.max(0, Math.min(DECADES.length - 1, i));
    this.settleTo(next * STEP);
  }

  protected playDecade(): void {
    const list = this.songs();
    if (list.length) this.actions.playAll(list, 0, `The ${this.label()}`);
  }

  // ---------- interaction ----------
  private last: { a: number; t: number } | null = null;
  private downAt: { x: number; y: number; moved: boolean } | null = null;

  private angleOf(e: PointerEvent): number {
    const r = this.canvasRef().nativeElement.getBoundingClientRect();
    return Math.atan2(e.clientY - r.top - this.h / 2, e.clientX - r.left - this.w / 2);
  }

  private onDown(e: PointerEvent): void {
    this.downAt = { x: e.clientX, y: e.clientY, moved: false };
    this.last = { a: this.angleOf(e), t: e.timeStamp };
    this.dragging = true;
    this.target = null;
    this.velocity = 0;
    (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
  }

  private onMove(e: PointerEvent): void {
    if (!this.dragging || !this.last) return;
    if (this.downAt && Math.hypot(e.clientX - this.downAt.x, e.clientY - this.downAt.y) > 6) this.downAt.moved = true;
    const a = this.angleOf(e);
    let d = a - this.last.a;
    if (d > Math.PI) d -= Math.PI * 2;
    if (d < -Math.PI) d += Math.PI * 2;
    const dt = Math.max(1, e.timeStamp - this.last.t);
    this.last = { a, t: e.timeStamp };
    this.turn = Math.max(-0.3, Math.min(MAX_TURN + 0.3, this.turn + d)); // clockwise = back in time
    this.velocity = (d / dt) * 16;
    this.kick();
  }

  private onUp(e: PointerEvent): void {
    if (!this.dragging) return;
    this.dragging = false;
    const tap = this.downAt && !this.downAt.moved;
    this.downAt = null;
    if (tap) {
      const r = this.canvasRef().nativeElement.getBoundingClientRect();
      const x = e.clientX - r.left;
      const y = e.clientY - r.top;
      const hit = this.dots.find((d) => Math.hypot(d.x - x, d.y - y) <= d.r + 8);
      if (hit) this.zone.run(() => this.play(hit.song));
      this.settleTo(Math.round(this.turn / STEP) * STEP);
      return;
    }
    // a flick carries on a little, then lands on a decade
    const projected = this.turn + this.velocity * 12;
    this.settleTo(Math.round(Math.max(0, Math.min(MAX_TURN, projected)) / STEP) * STEP);
  }

  private settleTo(turn: number): void {
    this.target = Math.max(0, Math.min(MAX_TURN, turn));
    if (this.reduced) {
      this.turn = this.target;
      this.landed();
      this.draw();
      return;
    }
    this.kick();
  }

  private landed(): void {
    this.target = null;
    const i = Math.round(this.turn / STEP);
    if (i !== this.index()) {
      this.zone.run(() => {
        this.index.set(i);
        this.dots = [];
        this.load(i);
      });
    }
  }

  // ---------- frame loop: only while dragging / settling and on screen ----------
  private kick(): void {
    if (this.frame || !this.visible) return void this.draw();
    this.frame = requestAnimationFrame(this.tick);
  }
  private stop(): void {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
  }
  private readonly tick = () => {
    this.frame = 0;
    if (this.target !== null && !this.dragging) {
      const d = this.target - this.turn;
      this.turn += d * 0.16;
      if (Math.abs(d) < 0.002) {
        this.turn = this.target;
        this.landed();
      }
    }
    this.draw();
    if (this.visible && (this.dragging || this.target !== null)) this.frame = requestAnimationFrame(this.tick);
  };

  // ---------- drawing ----------
  private resize(): void {
    const stage = this.stageRef().nativeElement;
    const w = Math.round(stage.clientWidth);
    const h = Math.round(stage.clientHeight);
    if (!w || !h || (w === this.w && h === this.h)) return;
    this.w = w;
    this.h = h;
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    const canvas = this.canvasRef().nativeElement;
    canvas.width = w * this.dpr;
    canvas.height = h * this.dpr;
    this.grooves = this.renderGrooves();
    // the DOM disc sits exactly on the canvas' centre hole
    const disc = stage.querySelector<HTMLElement>('.hv-time-disc');
    if (disc) disc.style.width = `${Math.round(this.discR() * 2)}px`;
    this.draw();
  }

  private discR(): number {
    return Math.min(this.w, this.h) * 0.2;
  }

  /** The record: fine grooves, a soft light, the bone ring round the centre disc. Drawn once per size. */
  private renderGrooves(): HTMLCanvasElement {
    const c = document.createElement('canvas');
    c.width = this.w * this.dpr;
    c.height = this.h * this.dpr;
    const g = c.getContext('2d')!;
    g.scale(this.dpr, this.dpr);
    const cx = this.w / 2;
    const cy = this.h / 2;
    const R = Math.hypot(cx, cy);
    const base = g.createRadialGradient(cx, cy, 0, cx, cy, R);
    base.addColorStop(0, '#3a2a63');
    base.addColorStop(0.45, '#2a1d48');
    base.addColorStop(1, '#120a1f');
    g.fillStyle = base;
    g.fillRect(0, 0, this.w, this.h);
    g.lineWidth = 0.6;
    for (let r = this.discR() + 4, i = 0; r < R; r += 2.2, i++) {
      g.strokeStyle = `rgba(205, 192, 245, ${i % 2 ? 0.1 : 0.22})`;
      g.beginPath();
      g.arc(cx, cy, r, 0, Math.PI * 2);
      g.stroke();
    }
    // sheen: two faint light wedges, like light on vinyl
    for (const a of [-0.6, Math.PI - 0.6]) {
      const sheen = g.createRadialGradient(cx, cy, this.discR(), cx, cy, R);
      sheen.addColorStop(0, 'rgba(243, 236, 223, 0.10)');
      sheen.addColorStop(1, 'rgba(243, 236, 223, 0)');
      g.fillStyle = sheen;
      g.beginPath();
      g.moveTo(cx, cy);
      g.arc(cx, cy, R, a, a + 0.5);
      g.closePath();
      g.fill();
    }
    // the glowing bone ring round the disc (shadowBlur here once, never per frame)
    g.shadowColor = 'rgba(203, 182, 255, 0.9)';
    g.shadowBlur = 18;
    g.strokeStyle = 'rgba(243, 236, 223, 0.9)';
    g.lineWidth = 2;
    g.beginPath();
    g.arc(cx, cy, this.discR() + 1, 0, Math.PI * 2);
    g.stroke();
    return c;
  }

  private draw(force = false): void {
    if (!this.w || !this.grooves || (!this.visible && !force)) return;
    const g = this.canvasRef().nativeElement.getContext('2d')!;
    const { w, h } = this;
    const cx = w / 2;
    const cy = h / 2;
    const disc = this.discR();
    const R = Math.hypot(cx, cy);
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.drawImage(this.grooves, 0, 0);
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

    // the eclipse: a dark jagged shape that turns with the record
    const rot = this.turn * 1.0 - Math.PI / 2;
    const span = R - disc;
    g.fillStyle = 'rgba(6, 3, 12, 0.86)';
    g.beginPath();
    const n = this.jag.length;
    let started = false;
    for (let i = 0; i <= n; i++) {
      const k = this.jag[i % n];
      const a = rot + (i / n) * Math.PI * 2;
      const r = disc + 2 + k * span;
      const x = cx + Math.cos(a) * r;
      const y = cy + Math.sin(a) * r;
      if (!started) {
        g.moveTo(cx + Math.cos(a) * (disc + 2), cy + Math.sin(a) * (disc + 2));
        started = true;
      }
      g.lineTo(x, y);
    }
    g.arc(cx, cy, disc + 2, rot + Math.PI * 2, rot, true);
    g.closePath();
    g.fill();

    // the decade's songs orbiting as small glowing covers
    const count = this.dots.length;
    const small = w < 600;
    this.dots.forEach((d, i) => {
      const a = this.turn * 0.65 + (i / Math.max(1, count)) * Math.PI * 2 - Math.PI / 2;
      const orbit = disc + (small ? 34 : 44) + (i % 2) * (small ? 30 : 42);
      d.r = small ? 15 : 19;
      d.x = cx + Math.cos(a) * orbit * (w > h * 1.3 ? 1.5 : 1);
      d.y = cy + Math.sin(a) * orbit;
      g.fillStyle = d.color;
      g.globalAlpha = 0.28;
      g.beginPath();
      g.arc(d.x, d.y, d.r + 6, 0, Math.PI * 2);
      g.fill();
      g.globalAlpha = 1;
      g.save();
      g.beginPath();
      g.arc(d.x, d.y, d.r, 0, Math.PI * 2);
      g.clip();
      if (d.img.complete && d.img.naturalWidth) g.drawImage(d.img, d.x - d.r, d.y - d.r, d.r * 2, d.r * 2);
      else {
        g.fillStyle = '#1c1027';
        g.fill();
      }
      g.restore();
      g.strokeStyle = d.color;
      g.lineWidth = 2;
      g.beginPath();
      g.arc(d.x, d.y, d.r, 0, Math.PI * 2);
      g.stroke();
    });

    // the year counter, straight into the DOM
    const year = Math.round(2020 - (Math.max(0, Math.min(MAX_TURN, this.turn)) / STEP) * 10);
    const el = this.yearRef().nativeElement;
    if (el.textContent !== String(year)) el.textContent = String(year);
  }
}
