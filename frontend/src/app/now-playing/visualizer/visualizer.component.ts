import { bigCover } from '../../core/media';
import { Component, ElementRef, NgZone, OnDestroy, ViewEncapsulation, afterNextRender, computed, effect, inject, signal, untracked } from '@angular/core';
import { UiStateService } from '../../core/ui-state.service';
import { PlayQueueService } from '../../core/play-queue.service';
import { PlayerService } from '../../playback/player.service';
import { PlaySongService } from '../../playback/play-song.service';
import { RadioService } from '../../playback/radio.service';
import { AnalysisHandle, AudioAnalysisService, BANDS } from '../../core/audio-analysis.service';
import { ORBIT_COLORS, Orbiter, VizFrame, VizRenderer } from './viz-renderer';

const CLOCK_KEY = 'marrowVizClockLS'; // 'left' (countdown to the end, default) | 'in' (elapsed)
const ORBITERS = 5;

// Now Playing visualizer (a radial "record groove" visualizer, after a reel the user sent): fine concentric rings,
// a jagged dark radial spectrum sweeping around them with the music, the song's cover in the centre disc with a
// countdown (tap: elapsed), a glow ring + dust on beats, and the NEXT SONGS as coloured particles orbiting the
// disc (tap one to jump to it). Where it shows: the "Visualizer" tab of the side panel / phone sheet, and the
// full-bleed hero of the song page (toggle on the cover; ui.vizHero). One element; CSS places it
// (src/visualizer.css). What it reacts to: core/audio-analysis.service.ts (live analyser / precomputed track /
// synthetic), held (acquire) only while the visualizer is on screen, so nothing is analysed or fetched otherwise.
// Performance: everything moving is drawn on one canvas in requestAnimationFrame OUTSIDE Angular, devicePixelRatio
// ≤ 2, static rings pre-rendered once per size (viz-renderer.ts); the loop runs only while the element is on
// screen, the page is visible and a song plays (then settles and stops); prefers-reduced-motion → static rings
// and a gentle glow pulse at a low frame rate.
@Component({
  selector: 'section[app-visualizer]',
  encapsulation: ViewEncapsulation.None,
  host: { class: 'App__viz', 'aria-label': 'Visualizer' },
  template: `<canvas class="App__viz-canvas App__viz-bg" aria-hidden="true"></canvas>
    <canvas class="App__viz-canvas" aria-hidden="true"></canvas>
    <div class="App__viz-disc" role="button" tabindex="0" [attr.aria-label]="clockLeft() ? 'Time left; show time played' : 'Time played; show time left'" (click)="toggleClock()" (keydown.enter)="toggleClock()" (keydown.space)="toggleClock(); $event.preventDefault()">
      <img class="App__viz-cover" alt="" aria-hidden="true" />
      <span class="App__viz-time">0:00</span>
      <small class="App__viz-label">{{ clockLeft() ? 'left' : 'played' }}</small>
    </div>
    <div class="App__viz-tip" aria-hidden="true"><img alt="" /><span><b></b><small></small></span></div>
    <button type="button" class="App__viz-close" (click)="ui.vizHero.set(false)" aria-label="Back to the cover" title="Back to the cover"><i class="fa-solid fa-compact-disc" aria-hidden="true"></i></button>
    @if (next().length) {
      <ol class="App__viz-next" aria-label="Orbiting: up next">
        @for (s of next(); track s.id; let i = $index) {
          <li><button type="button" (click)="jump(s.id)" [style.--orbit-color]="colors[i % colors.length]">Play {{ s.name }}</button></li>
        }
      </ol>
    }`,
})
export class VisualizerComponent implements OnDestroy {
  protected readonly ui = inject(UiStateService);
  private readonly player = inject(PlayerService);
  private readonly analysis = inject(AudioAnalysisService);
  private handle: AnalysisHandle | null = null;
  private readonly radio = inject(RadioService);
  private readonly queue = inject(PlayQueueService);
  private readonly songs = inject(PlaySongService);
  private readonly zone = inject(NgZone);
  private readonly host: HTMLElement = inject(ElementRef).nativeElement;
  protected readonly colors = ORBIT_COLORS;

  protected readonly clockLeft = signal(this.readClock());
  /** The next songs (Play next picks, then the queue): they orbit the disc. */
  protected readonly next = computed(() => {
    this.ui.nowSong();
    this.queue.changes();
    return this.radio.upcoming(ORBITERS);
  });

  private renderer: VizRenderer | null = null;
  private canvas!: HTMLCanvasElement;
  private disc!: HTMLElement;
  private cover!: HTMLImageElement;
  private timeEl!: HTMLElement;
  private tip!: HTMLElement;
  private readonly bands = new Float32Array(BANDS);
  private orbiters: Orbiter[] = [];
  private duration = 0;
  private raf = 0;
  private lastNow = 0;
  private settle = 0;
  private onScreen = false;
  private size = { w: 0, h: 0 };
  private shownSecond = -1;
  private shownScale = 1;
  private hovered: Orbiter | null = null;
  private mood = '';
  private readonly reducedQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  private cleanup: (() => void)[] = [];

  /** Read by the tests (test/visualizer.mjs): no DOM writes for them. */
  readonly stats = {
    frames: 0,
    prerenders: 0,
    prerenderMs: 0,
    source: 'none',
    running: false,
    drawMs: [] as number[],
    intervals: [] as number[],
    analysis: this.analysis.stats,
    /** the orbiting next songs right now (CSS px inside the canvas) */
    orbiters: () => this.orbiters.map((o) => ({ id: o.id, x: o.x, y: o.y })),
    /** the shared analysis' beat list / tempo for the current song (AudioAnalysisService API check) */
    beats: () => this.handle?.beats().length ?? 0,
    tempo: () => this.handle?.tempo() ?? null,
  };

  constructor() {
    (this.host as any).__viz = this.stats;
    afterNextRender(() => this.setup());
    // The playing song: its cover in the disc
    effect(() => {
      const s = this.ui.nowSong();
      untracked(() => {
        if (this.cover) this.setCover(s?.songImage || '');
        this.shownSecond = -1;
        this.kick();
      });
    });
    // The next songs → orbiters (kept by id, so they don't jump when the list changes)
    effect(() => {
      const list = this.next();
      untracked(() => {
        const old = new Map(this.orbiters.map((o) => [String(o.id), o]));
        this.orbiters = list.map((s, i) => {
          const o = old.get(String(s.id));
          const color = ORBIT_COLORS[i % ORBIT_COLORS.length];
          if (o) return Object.assign(o, { color, name: s.name, singer: s.singer, image: s.image });
          return { id: s.id, name: s.name, singer: s.singer, image: s.image, color, x: -99, y: -99, angle: (i * 2.4) % (Math.PI * 2), radius: 0, speed: 0, tail: new Float32Array(20) };
        });
        this.placeOrbiters();
        this.kick();
      });
    });
    // Hero on / off changes where the disc sits
    let firstSize = true;
    effect(() => {
      this.ui.vizHero();
      this.ui.nowPlayingSize();
      // not on the first run (setup's ResizeObserver measures); later: the hero / panel size changed
      untracked(() => (firstSize ? (firstSize = false) : queueMicrotask(() => this.measure())));
    });
  }

  private setup(): void {
    const q = <T extends HTMLElement>(s: string) => this.host.querySelector<T>(s)!;
    this.canvas = q<HTMLCanvasElement>('.App__viz-canvas:not(.App__viz-bg)');
    this.disc = q('.App__viz-disc');
    this.cover = q<HTMLImageElement>('.App__viz-cover');
    this.timeEl = q('.App__viz-time');
    this.tip = q('.App__viz-tip');
    this.renderer = new VizRenderer(q<HTMLCanvasElement>('.App__viz-bg'), this.canvas);
    this.renderer.reduced = this.reducedQuery.matches;
    const s = this.ui.nowSong();
    this.setCover(s?.songImage || '');

    this.zone.runOutsideAngular(() => {
      const ro = new ResizeObserver(() => this.measure());
      ro.observe(this.host);
      const io = new IntersectionObserver((entries) => {
        this.onScreen = entries[entries.length - 1].isIntersecting;
        this.visibilityChanged();
      });
      io.observe(this.host);
      const onVis = () => this.visibilityChanged();
      document.addEventListener('visibilitychange', onVis);
      const onMotion = () => {
        if (this.renderer) this.renderer.reduced = this.reducedQuery.matches;
        this.kick();
      };
      this.reducedQuery.addEventListener('change', onMotion);
      const move = (e: PointerEvent) => this.hover(e);
      const leave = () => this.hover(null);
      const click = (e: MouseEvent) => {
        const hit = this.hitAt(e);
        if (hit) this.zone.run(() => this.jump(hit.id));
      };
      this.canvas.addEventListener('pointermove', move);
      this.canvas.addEventListener('pointerleave', leave);
      this.canvas.addEventListener('click', click);
      this.cleanup.push(() => {
        ro.disconnect();
        io.disconnect();
        document.removeEventListener('visibilitychange', onVis);
        this.reducedQuery.removeEventListener('change', onMotion);
      });
    });
    this.player.onPlayStateChange(() => this.kick());
    this.player.onTimeUpdate(({ duration }) => {
      this.duration = duration || 0;
      if (!this.raf) this.kick(); // a seek while paused: redraw the clock
    });
    // (no measure() here: the ResizeObserver above reports right after the next layout; measuring now forced a
    // synchronous layout of the whole app in the middle of its first render, 2026-12-02 startup perf)
  }

  ngOnDestroy(): void {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.cleanup.forEach((f) => f());
    this.handle?.release();
    this.handle = null;
  }

  // ---------- size / visibility ----------
  private hero(): boolean {
    return this.ui.vizHero() && this.ui.nowPlayingSize() === 'full' && !window.matchMedia('(max-width: 768px)').matches;
  }

  private measure(): void {
    if (!this.renderer) return;
    const w = Math.round(this.host.clientWidth);
    const h = Math.round(this.host.clientHeight);
    this.size = { w, h };
    if (!w || !h) return this.visibilityChanged();
    const hero = this.hero();
    // Song page hero: the disc sits right of the centre, above the title in the bottom-left
    const cx = hero && w > 900 ? 0.63 : 0.5;
    const cy = hero ? 0.46 : 0.5;
    const t0 = performance.now();
    if (this.renderer.resize(w, h, window.devicePixelRatio || 1, cx, cy)) {
      this.stats.prerenders++;
      this.stats.prerenderMs = Math.round(performance.now() - t0);
    }
    const r = this.renderer.discR;
    Object.assign(this.disc.style, { left: `${this.renderer.cx}px`, top: `${this.renderer.cy}px`, width: `${r * 2}px`, height: `${r * 2}px` });
    this.disc.style.setProperty('--disc-r', `${r}px`);
    this.placeOrbiters();
    this.shownSecond = -1;
    this.mood = ''; // re-read the colours
    this.visibilityChanged();
    this.kick(true);
  }

  private placeOrbiters(): void {
    const r = this.renderer?.discR || 60;
    this.orbiters.forEach((o, i) => {
      o.radius = r * (1.16 + i * 0.13);
      o.speed = (0.5 - i * 0.06) * (i % 2 ? -1 : 1);
    });
  }

  private visible(): boolean {
    return this.onScreen && this.size.w > 0 && this.size.h > 0 && document.visibilityState === 'visible';
  }

  private visibilityChanged(): void {
    if (this.visible()) {
      this.handle ??= this.analysis.acquire(); // on screen: the analysis may work (and fetch) for us
      return this.kick(true);
    }
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.stats.running = false;
    this.handle?.release(); // off screen: nothing analysed or downloaded for the visualizer
    this.handle = null;
    this.hover(null);
  }

  // Shaping for the eye: bars rise fast and fall slowly, loudness eases, a beat flashes and decays
  private readonly smooth = new Float32Array(BANDS);
  private energy = 0;
  private beat = 0;
  private readonly view: VizFrame = { source: 'none', energy: 0, beat: 0, onset: false };
  private shape(dt: number): VizFrame {
    const f = (this.handle ??= this.analysis.acquire()).frame();
    const rise = 1 - Math.exp(-dt * 30);
    const fall = 1 - Math.exp(-dt * 7);
    let sum = 0;
    for (let i = 0; i < BANDS; i++) {
      const v = f.bands[i];
      const s = this.smooth[i];
      sum += this.bands[i] = this.smooth[i] = s + (v - s) * (v > s ? rise : fall);
    }
    const level = f.source === 'none' ? 0 : Math.min(1, (sum / BANDS) * 1.6);
    this.energy += (level - this.energy) * (1 - Math.exp(-dt * 6));
    this.beat = f.beat ? 1 : this.beat * Math.exp(-dt * 5.5);
    this.view.source = f.source;
    this.view.energy = this.energy;
    this.view.beat = this.beat;
    this.view.onset = f.beat;
    return this.view;
  }

  /** Make sure a frame is coming (force: draw even when nothing plays, e.g. after a resize). */
  private kick(force = false): void {
    if (force || this.player.getPlaybackTime().playing) this.settle = Math.max(this.settle, 2);
    if (this.raf || !this.renderer || !this.visible()) return;
    this.zone.runOutsideAngular(() => (this.raf = requestAnimationFrame(this.frame)));
  }

  // ---------- the frame ----------
  private readonly frame = (now: number): void => {
    this.raf = 0;
    if (!this.renderer || !this.visible()) return;
    const reduced = this.renderer.reduced;
    if (reduced && now - this.lastNow < 66) {
      this.raf = requestAnimationFrame(this.frame); // reduced motion: ~15 fps is plenty for a slow pulse
      return;
    }
    const t0 = performance.now();
    const dt = this.lastNow ? Math.min(0.1, (now - this.lastNow) / 1000) : 1 / 60;
    if (this.lastNow && this.stats.running) this.push(this.stats.intervals, now - this.lastNow);
    this.lastNow = now;
    this.readMood();
    const { time, playing } = this.player.getPlaybackTime();
    const f = this.shape(dt);
    this.renderer.draw(this.bands, f, this.orbiters, dt, playing, now);
    this.drawClock(time);
    const scale = reduced ? 1 : 1 + 0.035 * f.beat;
    if (Math.abs(scale - this.shownScale) > 0.002) {
      this.shownScale = scale;
      this.disc.style.transform = `translate(-50%, -50%) scale(${scale.toFixed(3)})`;
    }
    if (this.hovered) this.placeTip(this.hovered);
    this.stats.frames++;
    this.stats.source = f.source;
    this.push(this.stats.drawMs, performance.now() - t0);
    // keep going while playing; after a pause, let the bars fall and the glow fade, then stop
    if (playing) this.settle = 2;
    else if (f.energy < 0.01 && f.beat < 0.01) this.settle--;
    this.stats.running = this.settle > 0;
    if (this.settle > 0) this.raf = requestAnimationFrame(this.frame);
    else this.lastNow = 0;
  };

  private push(list: number[], v: number): void {
    list.push(Math.round(v * 100) / 100);
    if (list.length > 900) list.splice(0, list.length - 900);
  }

  private readMood(): void {
    const mood = document.body.dataset['mood'] || '';
    if (mood === this.mood) return;
    this.mood = mood;
    const cs = getComputedStyle(document.body);
    this.renderer!.setColors(cs.getPropertyValue('--mood-accent').trim() || '#b07cff', cs.getPropertyValue('--mood-glow').trim() || 'rgba(176, 124, 255, 0.9)');
  }

  private drawClock(time: number): void {
    const left = this.clockLeft();
    const total = this.duration;
    const value = left && total ? Math.max(0, total - time) : time;
    const second = Math.floor(value) * (left ? -1 : 1);
    if (second === this.shownSecond) return;
    this.shownSecond = second;
    const v = Math.floor(value);
    const text = `${Math.floor(v / 60)}:${String(v % 60).padStart(2, '0')}`;
    this.timeEl.textContent = text;
  }

  private setCover(src: string): void {
    if (!this.cover) return;
    if (src) this.cover.src = bigCover(src); // same URL as the Now Playing cover: from the cache
    else this.cover.src = '/theme/pins/vinyl-skull.webp';
    this.cover.classList.toggle('is-skull', !src);
  }

  protected toggleClock(): void {
    const left = !this.clockLeft();
    this.clockLeft.set(left);
    try {
      localStorage.setItem(CLOCK_KEY, left ? 'left' : 'in');
    } catch {}
    this.shownSecond = NaN;
    this.drawClock(this.player.getPlaybackTime().time);
  }

  private readClock(): boolean {
    try {
      return localStorage.getItem(CLOCK_KEY) !== 'in';
    } catch {
      return true;
    }
  }

  // ---------- orbiting next songs: hover label, tap to jump ----------
  private hitAt(e: MouseEvent | PointerEvent): Orbiter | null {
    if (!this.renderer) return null;
    const rect = this.canvas.getBoundingClientRect();
    return this.renderer.hit(this.orbiters, e.clientX - rect.left, e.clientY - rect.top);
  }

  private hover(e: PointerEvent | null): void {
    const hit = e ? this.hitAt(e) : null;
    if (hit === this.hovered) return;
    this.hovered = hit;
    this.canvas.style.cursor = hit ? 'pointer' : '';
    this.tip.classList.toggle('is-on', !!hit);
    if (!hit) return;
    this.tip.style.setProperty('--orbit-color', hit.color);
    this.tip.querySelector('img')!.src = hit.image;
    this.tip.querySelector('b')!.textContent = hit.name;
    this.tip.querySelector('small')!.textContent = `Up next · ${hit.singer}`;
    this.placeTip(hit);
  }

  private placeTip(o: Orbiter): void {
    const flip = o.x > this.size.w - 200;
    this.tip.style.transform = `translate(${Math.round(flip ? o.x - 14 : o.x + 14)}px, ${Math.round(o.y - 20)}px) translateX(${flip ? '-100%' : '0'})`;
  }

  protected jump(id: string | number): void {
    this.hover(null);
    this.queue.jumpTo(id);
    this.songs.playSong(id);
  }
}
