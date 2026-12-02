import { Capacitor } from '@capacitor/core';

// Finger magnify ("dock" effect) of a bubble cloud (bubble-cloud.component.ts; styles: src/bubbles.css).
// While a finger drags over the cloud (or the mouse hovers it on a desktop) the bubble under it and its neighbours
// grow (Gaussian falloff, max MAX_SCALE at the finger, ~RADIUS px reach) and the neighbours are nudged outwards;
// the biggest one's title floats next to the finger; everything eases back when the finger lifts / the mouse leaves.
//  - Runs outside Angular's zone (the component creates it in runOutsideAngular), one rAF loop only while something
//    moves, writes `transform` only. Bubble centres come from the layout (no layout reads per frame); the sky's
//    rect is read once per gesture (again only after a page scroll).
//  - Touch: the sky has `touch-action: pan-y`, so a vertical flick scrolls the page as usual. Magnify starts on a
//    press-and-hold (HOLD_MS) or a horizontal-ish move; from then on the page doesn't scroll (touchmove cancelled)
//    and the click at the end of a drag is swallowed. A tap is still a tap (plays the song); a still hold of LONG_MS
//    on a bubble opens the song menu (handled here, not by VizBase.pressStart, so no touch move runs inside Angular).
//  - Light haptic tick when the focused bubble changes: the Capacitor Haptics plugin if the app has it, else
//    navigator.vibrate(5) (Android browsers), else nothing.
//  - Reduced motion: no growing / nudging, only a highlight ring (.is-focus) + the title.

export interface MagnifyBubble {
  id: string;
  /** centre + radius in the sky's own coordinates (from the layout) */
  cx: number;
  cy: number;
  r: number;
  title: string;
}

const MAX_SCALE = 1.6;
const RADIUS = 120; // px: reach of the effect (Gaussian sigma = RADIUS / 2)
const PUSH = 26; // px: how far a neighbour at sigma distance is nudged outwards
const HOLD_MS = 150;
const SLOP = 8; // px before a touch move counts as a direction
const EASE_MS = 70; // time constant of the easing (in and out)
const LONG_MS = 480; // a still press this long = the song menu (as VizBase.pressStart elsewhere)

interface Live {
  el: HTMLElement;
  b: MagnifyBubble;
  s: number;
  tx: number;
  ty: number;
}

export class BubbleMagnifier {
  private live: Live[] = [];
  private rect: DOMRect | null = null;
  private fx = 0;
  private fy = 0;
  private active = false;
  private raf = 0;
  private last = 0;
  private focus: Live | null = null;
  /** touch gesture: 'pending' (pressed, direction unknown), 'magnify', 'scroll' (left to the browser) */
  private touch: { id: number; x0: number; y0: number; moved: boolean; state: 'pending' | 'magnify' | 'scroll'; timer: number; long: number } | null = null;
  private swallowUntil = 0;
  private readonly reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
  private readonly off: (() => void)[] = [];

  constructor(
    private readonly sky: HTMLElement,
    private readonly label: HTMLElement,
    /** the bubbles as laid out now (read at the start of each gesture) */
    private readonly bubbles: () => MagnifyBubble[],
    /** a touch held still on a bubble for LONG_MS: the song menu (called outside Angular's zone) */
    private readonly longPress: (id: string, el: HTMLElement) => void,
  ) {
    const on = <K extends keyof HTMLElementEventMap>(type: K, fn: (e: HTMLElementEventMap[K]) => void, opts?: AddEventListenerOptions) => {
      sky.addEventListener(type, fn as EventListener, opts);
      this.off.push(() => sky.removeEventListener(type, fn as EventListener, opts));
    };
    on('pointerdown', (e) => this.down(e), { passive: true });
    on('pointermove', (e) => this.move(e), { passive: true });
    on('pointerup', (e) => this.up(e), { passive: true });
    on('pointercancel', (e) => this.up(e, true), { passive: true });
    on('pointerleave', (e) => e.pointerType === 'mouse' && this.release(), { passive: true });
    // once magnifying, the finger owns the cloud: no page scroll
    on('touchmove', (e) => this.active && e.cancelable && e.preventDefault(), { passive: false });
    // the click at the end of a drag is not a tap
    on('click', (e) => {
      if (performance.now() < this.swallowUntil) {
        e.preventDefault();
        e.stopPropagation();
        this.swallowUntil = 0;
      }
    }, { capture: true });
    const scrolled = () => (this.rect = null);
    window.addEventListener('scroll', scrolled, { capture: true, passive: true });
    this.off.push(() => window.removeEventListener('scroll', scrolled, { capture: true }));
  }

  destroy(): void {
    this.off.forEach((f) => f());
    cancelAnimationFrame(this.raf);
    if (this.touch) this.clearTimers(this.touch);
  }

  // ---------- gesture ----------
  private down(e: PointerEvent): void {
    if (e.pointerType === 'mouse' || !e.isPrimary) return;
    if (this.touch) this.clearTimers(this.touch);
    const t = { id: e.pointerId, x0: e.clientX, y0: e.clientY, moved: false, state: 'pending' as 'pending' | 'magnify' | 'scroll', timer: 0, long: 0 };
    this.touch = t;
    this.point(e);
    t.timer = window.setTimeout(() => this.touch === t && t.state === 'pending' && this.begin(t), HOLD_MS);
    const orb = (e.target as HTMLElement).closest<HTMLElement>('.hv-orb');
    if (orb)
      t.long = window.setTimeout(() => {
        if (this.touch !== t || t.moved) return;
        this.swallowUntil = performance.now() + 1500; // the click that ends this press is not a tap
        this.release();
        navigator.vibrate?.(12);
        this.longPress(orb.dataset['songId'] || '', orb);
      }, LONG_MS);
  }

  private move(e: PointerEvent): void {
    if (e.pointerType === 'mouse') {
      if (e.buttons) return; // a mouse drag (text selection etc.): leave it alone
      this.point(e);
      if (!this.active) this.start();
      this.kick();
      return;
    }
    const t = this.touch;
    if (!t || e.pointerId !== t.id) return;
    const dx = e.clientX - t.x0;
    const dy = e.clientY - t.y0;
    if (!t.moved && Math.hypot(dx, dy) > 10) {
      t.moved = true;
      clearTimeout(t.long); // moving = not a long-press
    }
    this.point(e);
    if (t.state === 'pending' && (Math.abs(dx) > SLOP || Math.abs(dy) > SLOP)) {
      if (Math.abs(dx) >= Math.abs(dy)) this.begin(t);
      else {
        t.state = 'scroll'; // a vertical flick: the page scrolls
        this.clearTimers(t);
      }
    }
    if (t.state === 'magnify') this.kick();
  }

  private up(e: PointerEvent, cancelled = false): void {
    if (e.pointerType === 'mouse') return;
    const t = this.touch;
    if (!t || e.pointerId !== t.id) return;
    this.clearTimers(t);
    if (t.state === 'magnify' && t.moved && !cancelled) this.swallowUntil = performance.now() + 500;
    this.touch = null;
    this.release();
  }

  private clearTimers(t: NonNullable<typeof this.touch>): void {
    clearTimeout(t.timer);
    clearTimeout(t.long);
  }

  private begin(t: NonNullable<typeof this.touch>): void {
    t.state = 'magnify';
    clearTimeout(t.timer);
    this.start();
    this.kick();
  }

  private point(e: PointerEvent): void {
    if (!this.rect) this.rect = this.sky.getBoundingClientRect();
    this.fx = e.clientX - this.rect.left;
    this.fy = e.clientY - this.rect.top;
  }

  private start(): void {
    const byId = new Map<string, HTMLElement>();
    for (const el of this.sky.querySelectorAll<HTMLElement>('.hv-orb')) byId.set(el.dataset['songId'] || '', el);
    const prev = new Map(this.live.map((l) => [l.b.id, l]));
    this.live = this.bubbles()
      .map((b) => {
        const el = byId.get(b.id);
        if (!el) return null;
        const old = prev.get(b.id); // a new gesture while the last one still eases back: continue from there
        return { el, b, s: old?.s ?? 1, tx: old?.tx ?? 0, ty: old?.ty ?? 0 };
      })
      .filter((l): l is Live => !!l);
    this.active = true;
    this.sky.classList.add('is-magnifying');
    this.label.classList.add('is-on');
  }

  /** Finger lifted / mouse left / the song menu opened: everything eases back to 1. */
  release(): void {
    if (this.touch) {
      this.clearTimers(this.touch);
      this.touch = null;
    }
    if (!this.active) return;
    this.active = false;
    this.sky.classList.remove('is-magnifying');
    this.label.classList.remove('is-on');
    this.kick();
  }

  private kick(): void {
    if (this.raf) return;
    this.last = performance.now();
    this.raf = requestAnimationFrame((t) => this.frame(t));
  }

  // ---------- one frame ----------
  private frame(now: number): void {
    this.raf = 0;
    const t0 = performance.now();
    const dt = Math.min(64, Math.max(1, now - this.last));
    this.last = now;
    const k = 1 - Math.exp(-dt / EASE_MS);
    const reduce = this.reduce.matches;
    const sigma = RADIUS / 2;
    const two = 2 * sigma * sigma;
    let best: Live | null = null;
    let bestScore = -1;
    let moving = false;
    for (const l of this.live) {
      const { cx, cy, r } = l.b;
      let target = 1;
      let px = 0;
      let py = 0;
      if (this.active) {
        const dx = cx - this.fx;
        const dy = cy - this.fy;
        const d = Math.sqrt(dx * dx + dy * dy);
        const g = Math.exp(-(d * d) / two);
        // the focused bubble = the one the finger is closest to (relative to its size), only when it's near
        const score = d < r + 24 ? 1 - d / (r + 24) : -1;
        if (score > bestScore) {
          bestScore = score;
          best = l;
        }
        if (!reduce) {
          target = 1 + (MAX_SCALE - 1) * g;
          if (d > 0.5) {
            const push = (PUSH * (d / sigma) * g) / d;
            px = dx * push;
            py = dy * push;
          }
        }
      }
      const ns = l.s + (target - l.s) * k;
      const ntx = l.tx + (px - l.tx) * k;
      const nty = l.ty + (py - l.ty) * k;
      const changed = Math.abs(ns - l.s) > 0.0004 || Math.abs(ntx - l.tx) > 0.04 || Math.abs(nty - l.ty) > 0.04;
      l.s = ns;
      l.tx = ntx;
      l.ty = nty;
      if (!this.active && Math.abs(l.s - 1) < 0.003 && Math.abs(l.tx) < 0.15 && Math.abs(l.ty) < 0.15) {
        // back at rest: no transform at all (the drift loop and the layout own the bubble again)
        l.s = 1;
        l.tx = l.ty = 0;
        if (l.el.style.transform) l.el.style.transform = '';
      } else if (changed) {
        moving = true;
        l.el.style.transform = `translate3d(${l.tx.toFixed(1)}px, ${l.ty.toFixed(1)}px, 0) scale(${l.s.toFixed(3)})`;
      }
    }
    this.setFocus(this.active ? best : null);
    if (this.active && this.focus) {
      const ly = Math.max(14, this.fy - (reduce ? 54 : 74));
      this.label.style.transform = `translate3d(${Math.round(this.fx)}px, ${Math.round(ly)}px, 0) translateX(-50%)`;
    }
    (window as unknown as { __bubbleStats?: number[] }).__bubbleStats?.push(performance.now() - t0); // test/bubbles.mjs
    // once everything settled (finger resting, or all back at rest) the loop stops; the next move kicks it again
    if (moving) this.raf = requestAnimationFrame((t) => this.frame(t));
  }

  private setFocus(next: Live | null): void {
    if (next === this.focus) return;
    if (this.focus) {
      this.focus.el.classList.remove('is-focus');
      this.focus.el.style.zIndex = '';
    }
    this.focus = next;
    if (!next) {
      this.label.classList.remove('has-text');
      return;
    }
    next.el.classList.add('is-focus');
    next.el.style.zIndex = '3';
    this.label.textContent = next.b.title;
    this.label.classList.add('has-text');
    if (this.touch) tick();
  }
}

/** A light haptic tick (the app's Haptics plugin when it is installed, else the browser's vibrate on Android). */
let lastTick = 0;
function tick(): void {
  const now = performance.now();
  if (now - lastTick < 40) return;
  lastTick = now;
  try {
    if (Capacitor.isPluginAvailable('Haptics')) {
      const h = (Capacitor as unknown as { Plugins: Record<string, { impact?: (o: unknown) => Promise<void> }> }).Plugins['Haptics'];
      void h?.impact?.({ style: 'LIGHT' })?.catch?.(() => {});
      return;
    }
    navigator.vibrate?.(5);
  } catch {
    // no haptics here
  }
}
