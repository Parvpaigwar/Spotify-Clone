// Drag to reorder a vertical list (Now Playing queue, playlist pages). One engine for every list (2026-12-05, user:
// "make reordering easy and like the reference": a ≡ handle on the right, the row follows the finger, the others
// slide out of the way).
//
// How it feels:
//  - Press the ≡ handle = the row lifts at once (no long-press; the handle has `touch-action: none`, so the page does
//    not scroll while the finger drags it). A mouse may also grab the row itself (after 6px of movement).
//  - The lifted row follows the pointer (transform + a slight scale; the list's CSS adds the shadow via
//    `.is-lifted`); the rows it passes slide up / down by one row (transform transitions). Near the top / bottom edge of
//    the scrolling container (the queue box on desktop, the whole Now Playing page / main view on phones) the
//    container scrolls by itself, faster the closer the pointer is to the edge.
//  - Let go → the row glides into its new slot, then the list's real order changes (`drop`, inside Angular's zone)
//    and the inline transforms are cleared in the same task, so nothing flashes.
// Smooth animations rule: pointer events only store the position; every write happens in requestAnimationFrame,
// outside Angular's zone, and only touches transform / transition.
import { NgZone } from '@angular/core';

const MOUSE_SLOP = 6; // px before a mouse press on the row becomes a drag
const EDGE = 72; // px from the scroller's edge where auto-scroll starts
const MAX_SPEED = 16; // px per frame at the very edge
const SLIDE = 'transform 200ms cubic-bezier(0.2, 0.8, 0.2, 1)';
const SETTLE_MS = 190;
const LIFT_SCALE = 1.025;

export interface DragReorderOptions {
  zone: NgZone;
  /** The rows of the list, in their current order (re-read at every drag start). */
  rows: () => HTMLElement[];
  /** The move is final: apply it to the data (runs inside Angular's zone; must update the DOM order synchronously
   *  or on the next change detection, which runs right after). */
  drop: (from: number, to: number) => void;
  /** Called when a row lifts (e.g. close menus). Inside the zone. */
  lifted?: (index: number) => void;
}

interface Drag {
  pointerId: number;
  from: number;
  to: number;
  startY: number;
  y: number;
  active: boolean;
  settling: boolean;
  els: HTMLElement[];
  tops: number[];
  mids: number[];
  heights: number[];
  pitch: number;
  scroller: HTMLElement | null;
  scrollStart: number;
  /** The scroller's visible band (viewport y): minus whatever covers it (phone player bar, floating top bar). */
  edgeTop: number;
  edgeBottom: number;
}

const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** The nearest ancestor that actually scrolls vertically (else the page itself). */
export function scrollParent(el: HTMLElement): HTMLElement {
  for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
    const oy = getComputedStyle(p).overflowY;
    if ((oy === 'auto' || oy === 'scroll' || oy === 'overlay') && p.scrollHeight > p.clientHeight + 1) return p;
  }
  return (document.scrollingElement as HTMLElement) || document.documentElement;
}

export class DragReorder {
  private d: Drag | null = null;
  private raf = 0;
  /** True for one task after a drag ended (the click that follows must not play the row). */
  justDragged = false;

  constructor(private readonly o: DragReorderOptions) {}

  get dragging(): boolean {
    return !!this.d?.active;
  }

  /** pointerdown on the handle (`immediate`) or on the row (mouse only, starts after a few px). */
  begin(event: PointerEvent, index: number, immediate: boolean): void {
    if (this.d || (event.pointerType === 'mouse' && event.button !== 0)) return;
    if (!immediate && event.pointerType !== 'mouse') return; // touch on the row = the page's own scroll
    this.d = {
      pointerId: event.pointerId,
      from: index,
      to: index,
      startY: event.clientY,
      y: event.clientY,
      active: false,
      settling: false,
      els: [],
      tops: [],
      mids: [],
      heights: [],
      pitch: 0,
      scroller: null,
      scrollStart: 0,
      edgeTop: 0,
      edgeBottom: 0,
    };
    if (immediate) {
      event.preventDefault(); // no text selection / focus scroll / emulated mouse
      event.stopPropagation(); // the row's own pointerdown, sheet / song swipes
      this.lift();
    }
    this.o.zone.runOutsideAngular(() => {
      window.addEventListener('pointermove', this.onMove, { passive: false });
      window.addEventListener('pointerup', this.onUp);
      window.addEventListener('pointercancel', this.onUp);
      window.addEventListener('keydown', this.onKey);
    });
  }

  destroy(): void {
    this.unlisten();
    cancelAnimationFrame(this.raf);
    if (this.d) this.clear(this.d);
    this.d = null;
  }

  private lift(): void {
    const d = this.d!;
    d.els = this.o.rows();
    const rects = d.els.map((el) => el.getBoundingClientRect());
    if (!rects[d.from]) {
      this.d = null;
      return;
    }
    d.tops = rects.map((r) => r.top);
    d.heights = rects.map((r) => r.height);
    d.mids = rects.map((r) => r.top + r.height / 2);
    // one row's step: its height + the gap to its neighbour
    const next = rects[d.from + 1] ?? null;
    const prev = rects[d.from - 1] ?? null;
    const gap = next ? next.top - rects[d.from].bottom : prev ? rects[d.from].top - prev.bottom : 0;
    d.pitch = rects[d.from].height + Math.max(0, gap);
    d.scroller = scrollParent(d.els[d.from]);
    d.scrollStart = d.scroller.scrollTop;
    this.measureEdges(d, rects[d.from]);
    d.active = true;
    const el = d.els[d.from];
    el.classList.add('is-lifted');
    el.parentElement?.classList.add('is-reordering');
    document.body.classList.add('pl-dragging');
    el.style.transition = 'none';
    el.style.zIndex = '5';
    el.style.transform = `translate3d(0, 0, 0) scale(${LIFT_SCALE})`;
    const slide = reduced() ? 'none' : SLIDE;
    d.els.forEach((other, i) => {
      if (i !== d.from) other.style.transition = slide;
    });
    navigator.vibrate?.(8);
    if (this.o.lifted) this.o.zone.run(() => this.o.lifted!(d.from));
    this.o.zone.runOutsideAngular(() => (this.raf = requestAnimationFrame(this.frame)));
  }

  private readonly onMove = (event: PointerEvent) => {
    const d = this.d;
    if (!d || event.pointerId !== d.pointerId || d.settling) return;
    d.y = event.clientY;
    if (!d.active) {
      if (Math.abs(d.y - d.startY) < MOUSE_SLOP) return;
      this.lift();
    }
    event.preventDefault();
  };

  private readonly onKey = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || !this.d?.active) return;
    event.preventDefault();
    event.stopPropagation();
    this.d.to = this.d.from;
    this.finish(false);
  };

  private readonly onUp = (event: PointerEvent) => {
    const d = this.d;
    if (!d || event.pointerId !== d.pointerId || d.settling) return;
    if (!d.active) {
      this.unlisten();
      this.d = null;
      return;
    }
    this.justDragged = true;
    setTimeout(() => (this.justDragged = false));
    if (event.type === 'pointercancel') d.to = d.from;
    this.finish(true);
  };

  /** The pointer's offset from where the row was picked up, in the list's own coordinates (scrolling counts). */
  private offset(d: Drag): number {
    const scrolled = (d.scroller?.scrollTop ?? 0) - d.scrollStart;
    const raw = d.y - d.startY + scrolled;
    // keep the row inside the list (a little overshoot at both ends)
    const min = d.tops[0] - d.tops[d.from] - 12;
    const max = d.tops[d.tops.length - 1] - d.tops[d.from] + 12;
    return Math.max(min, Math.min(max, raw));
  }

  private readonly frame = () => {
    const d = this.d;
    if (!d?.active || d.settling) return;
    this.autoScroll(d);
    const dy = this.offset(d);
    d.els[d.from].style.transform = `translate3d(0, ${dy}px, 0) scale(${LIFT_SCALE})`;
    // target slot: the last row below whose middle the lifted row's middle has passed (or the first above)
    const centre = d.mids[d.from] + dy;
    let to = d.from;
    for (let i = d.from + 1; i < d.mids.length; i++) if (centre > d.mids[i]) to = i;
    if (to === d.from) for (let i = d.from - 1; i >= 0; i--) if (centre < d.mids[i]) to = i;
    if (to !== d.to) {
      d.to = to;
      d.els.forEach((el, i) => {
        if (i === d.from) return;
        const shift = d.from < i && i <= to ? -d.pitch : to <= i && i < d.from ? d.pitch : 0;
        el.style.transform = shift ? `translate3d(0, ${shift}px, 0)` : '';
      });
    }
    this.raf = requestAnimationFrame(this.frame);
  };

  /** Where the scroller is really visible: things on top of its edges (the phone's player bar over the main view,
   *  the floating top bar) don't count, so dragging onto them already scrolls. Measured once per drag. */
  private measureEdges(d: Drag, row: DOMRect): void {
    const s = d.scroller!;
    const page = s === document.scrollingElement || s === document.documentElement;
    const box = page ? { top: 0, bottom: innerHeight } : s.getBoundingClientRect();
    let top = Math.max(0, box.top);
    let bottom = Math.min(innerHeight, box.bottom);
    const x = row.left + row.width / 2;
    const mine = (y: number) => {
      const el = document.elementFromPoint(x, y);
      return !el || page || s.contains(el);
    };
    for (let i = 0; i < 30 && bottom - top > 160 && !mine(bottom - 2); i++) bottom -= 8;
    for (let i = 0; i < 20 && bottom - top > 160 && !mine(top + 2); i++) top += 8;
    d.edgeTop = top;
    d.edgeBottom = bottom;
  }

  private autoScroll(d: Drag): void {
    const s = d.scroller;
    if (!s) return;
    const top = d.edgeTop;
    const bottom = d.edgeBottom;
    let speed = 0;
    if (d.y < top + EDGE) speed = -MAX_SPEED * Math.min(1, (top + EDGE - d.y) / EDGE);
    else if (d.y > bottom - EDGE) speed = MAX_SPEED * Math.min(1, (d.y - (bottom - EDGE)) / EDGE);
    if (!speed) return;
    const max = s.scrollHeight - s.clientHeight;
    s.scrollTop = Math.max(0, Math.min(max, s.scrollTop + speed));
  }

  /** Glide the row into its slot, then apply the move. */
  private finish(animate: boolean): void {
    const d = this.d!;
    d.settling = true;
    this.unlisten();
    cancelAnimationFrame(this.raf);
    const el = d.els[d.from];
    const target =
      d.to > d.from ? d.tops[d.to] + d.heights[d.to] - d.heights[d.from] - d.tops[d.from] : d.to < d.from ? d.tops[d.to] - d.tops[d.from] : 0;
    const glide = animate && !reduced();
    el.style.transition = glide ? SLIDE : 'none';
    el.style.transform = `translate3d(0, ${target}px, 0)`;
    const done = () => {
      this.clear(d);
      this.d = null;
      if (d.to !== d.from) this.o.zone.run(() => this.o.drop(d.from, d.to));
    };
    if (glide) setTimeout(done, SETTLE_MS);
    else done();
  }

  private clear(d: Drag): void {
    d.els.forEach((el) => {
      el.style.transition = 'none';
      el.style.transform = '';
      el.style.zIndex = '';
      el.classList.remove('is-lifted');
    });
    d.els[d.from]?.parentElement?.classList.remove('is-reordering');
    document.body.classList.remove('pl-dragging');
    // give the transitions back after this frame (rows re-ordered by Angular must not animate from the old place)
    requestAnimationFrame(() => d.els.forEach((el) => (el.style.transition = '')));
  }

  private unlisten(): void {
    window.removeEventListener('pointermove', this.onMove);
    window.removeEventListener('pointerup', this.onUp);
    window.removeEventListener('pointercancel', this.onUp);
    window.removeEventListener('keydown', this.onKey);
  }
}
