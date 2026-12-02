// Phone bottom sheets (≤768px): drag to dismiss + no scroll bleed. Used by "Save to playlist"
// (browse/playlist-picker.component.ts), "New playlist" (browse/create-playlist.component.ts) and the song page's
// ⋮ menu (now-playing/now-panel.component.ts). Bug 2026-12-02 (Android, 1.1.0-rc1): the grip was only a picture,
// so a swipe down on the sheet did nothing and the swipe scrolled the song page behind it instead.
//
// How it works (touch events, not pointer events: a scroll that has started can't be taken back with pointer
// events, while the FIRST touchmove of a gesture can still be cancelled):
//  - The first move of a touch decides what it is: on the grip / header (`handle`) → drag the sheet; finger going
//    down while every scroller under the finger (inside the sheet) is at its top → drag the sheet; a scroller inside
//    the sheet that can scroll that way → the browser's own scroll (the sheet's lists have overscroll-behavior:
//    contain, so it never chains to the page); anything else → preventDefault (nothing behind can scroll).
//  - Touches on the backdrop never scroll anything (preventDefault; a tap still clicks it → close).
//  - While dragging, the sheet follows the finger (transform only, written in rAF outside Angular's zone; the
//    backdrop fades). Let go past 30% of the sheet's height or with a fast downward fling → it slides out and
//    `close()` runs (inside the zone: the SAME close as ✕ / Escape / Back, so the NavStack entry is dropped
//    properly); otherwise it springs back. prefers-reduced-motion: no slide, it just closes / snaps back.
// Nothing behind the sheet is moved, so the page keeps its exact scroll position.
import { NgZone } from '@angular/core';

const LOCK_PX = 6; // movement before a touch is decided
const CLOSE_FRACTION = 0.3; // of the sheet's height
const FLING_PX_PER_MS = 0.5;
const FLING_MIN_PX = 24;
const EASE = 'cubic-bezier(0.2, 0.8, 0.2, 1)';

export interface SheetDragOptions {
  /** The element that moves (the sheet itself). */
  sheet: HTMLElement;
  /** The dimmed backdrop behind it (fades while dragging; touches on it never scroll). */
  backdrop?: HTMLElement | null;
  /** Grip / header selector: a drag that starts there always moves the sheet. */
  handle?: string;
  /** Close it the normal way (same path as ✕ / Escape / Back). Runs inside Angular's zone. */
  close: () => void;
  /** Only while this is true (default: phone width, ≤768px, where the pop-overs are sheets). */
  enabled?: () => boolean;
}

const phone = () => matchMedia('(max-width: 768px)').matches;

/** Attaches the drag + scroll guard; returns the detach function. */
export function attachSheetDrag(zone: NgZone, opts: SheetDragOptions): () => void {
  const { sheet, backdrop } = opts;
  const enabled = opts.enabled || phone;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let id: number | null = null;
  let startX = 0;
  let startY = 0;
  let dy = 0;
  let mode: 'drag' | 'native' | 'block' | null = null;
  let inSheet = false;
  let onHandle = false;
  let samples: { y: number; t: number }[] = [];
  let frame = 0;
  let timer = 0;
  let closing = false;
  let noClickUntil = 0;

  /** Does a scroller between `el` and the sheet scroll in that direction (finger down = content up)? */
  const canScroll = (el: Element | null, fingerDown: boolean): boolean => {
    for (let n = el as HTMLElement | null; n; n = n.parentElement) {
      if (n.scrollHeight > n.clientHeight + 1) {
        const o = getComputedStyle(n).overflowY;
        if (o === 'auto' || o === 'scroll') {
          if (fingerDown ? n.scrollTop > 0 : n.scrollTop + n.clientHeight < n.scrollHeight - 1) return true;
        }
      }
      if (n === sheet) break;
    }
    return false;
  };

  const paint = (y: number, transition = '') => {
    const h = sheet.offsetHeight || 1;
    sheet.style.transition = transition;
    sheet.style.transform = y ? `translate3d(0, ${y}px, 0)` : '';
    if (backdrop) {
      backdrop.style.transition = transition ? transition.replace('transform', 'opacity') : '';
      backdrop.style.opacity = y ? String(Math.max(0, 1 - y / h)) : '';
    }
  };
  const schedule = () => {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (mode === 'drag') paint(Math.max(0, dy));
    });
  };

  /** `now` = the touchend's own timestamp (when the finger left, not when a busy main thread got to it). */
  const release = (now: number) => {
    const h = sheet.offsetHeight || 1;
    // speed over the last ~100 ms (at least the last two samples: the browser may coalesce fast moves into one
    // event); 0 if the finger stood still before letting go
    const last = samples[samples.length - 1];
    let i = samples.findIndex((s) => now - s.t < 100);
    if (i < 0 || i > samples.length - 2) i = samples.length - 2;
    const first = samples[i];
    const v = first && last && now - last.t < 100 && last.t > first.t ? (last.y - first.y) / (last.t - first.t) : 0;
    const shut = dy > h * CLOSE_FRACTION || (v > FLING_PX_PER_MS && dy > FLING_MIN_PX);
    (window as any).__marrowSheetDrag = { dy: Math.round(dy), h, v: Math.round(v * 100) / 100, shut }; // tests
    cancelAnimationFrame(frame);
    frame = 0;
    if (shut) {
      closing = true;
      if (reduced.matches) return zone.run(() => opts.close());
      const ms = Math.round(Math.min(260, Math.max(120, (h - dy) / Math.max(v, 1.5))));
      paint(h + 24, `transform ${ms}ms ${EASE}`);
      if (backdrop) backdrop.style.opacity = '0';
      timer = window.setTimeout(() => zone.run(() => opts.close()), ms);
    } else if (reduced.matches) paint(0);
    else {
      paint(0, `transform 0.22s ${EASE}`); // springs back
      timer = window.setTimeout(() => paint(0), 240);
    }
  };

  const onStart = (e: TouchEvent) => {
    if (closing || !enabled() || id !== null || e.touches.length !== 1) return;
    const t = e.touches[0];
    const target = e.target as Element | null;
    inSheet = !!target && sheet.contains(target);
    if (!inSheet && !(backdrop && target && backdrop.contains(target))) return;
    clearTimeout(timer);
    paint(0);
    id = t.identifier;
    startX = t.clientX;
    startY = t.clientY;
    dy = 0;
    mode = null;
    onHandle = inSheet && !!opts.handle && !!target?.closest(opts.handle);
    samples = [{ y: t.clientY, t: e.timeStamp }];
  };

  const onMove = (e: TouchEvent) => {
    if (id === null) return;
    const t = [...e.changedTouches].find((x) => x.identifier === id);
    if (!t) return;
    const ddx = t.clientX - startX;
    dy = t.clientY - startY;
    if (!mode) {
      if (Math.abs(ddx) < LOCK_PX && Math.abs(dy) < LOCK_PX) {
        if (e.cancelable && (onHandle || !inSheet)) e.preventDefault();
        return;
      }
      if (!inSheet) mode = 'block';
      else if (onHandle) mode = 'drag';
      else if (Math.abs(ddx) > Math.abs(dy)) mode = 'native'; // sideways: nothing vertical can bleed
      else if (dy > 0 && !canScroll(e.target as Element, true)) mode = 'drag';
      else mode = canScroll(e.target as Element, dy > 0) ? 'native' : 'block';
    }
    if (mode === 'native') return;
    if (e.cancelable) e.preventDefault();
    if (mode !== 'drag') return;
    samples.push({ y: t.clientY, t: e.timeStamp });
    if (samples.length > 8) samples.shift();
    schedule();
  };

  const onEnd = (e: TouchEvent) => {
    if (id === null || ![...e.changedTouches].some((x) => x.identifier === id)) return;
    id = null;
    if (mode === 'drag') {
      noClickUntil = performance.now() + 400; // the finger was on a row / button: a drag is not a tap
      if (e.type === 'touchcancel') {
        dy = 0;
        samples = [];
      }
      release(e.timeStamp);
    }
    mode = null;
  };

  const onClick = (e: MouseEvent) => {
    if (performance.now() < noClickUntil) {
      e.stopPropagation();
      e.preventDefault();
    }
  };

  const doc = sheet.ownerDocument;
  const active = { passive: false, capture: true } as const;
  zone.runOutsideAngular(() => {
    doc.addEventListener('touchstart', onStart, { passive: true, capture: true });
    doc.addEventListener('touchmove', onMove, active);
    doc.addEventListener('touchend', onEnd, { passive: true, capture: true });
    doc.addEventListener('touchcancel', onEnd, { passive: true, capture: true });
    doc.addEventListener('click', onClick, true);
  });
  return () => {
    cancelAnimationFrame(frame);
    clearTimeout(timer);
    doc.removeEventListener('touchstart', onStart, { capture: true });
    doc.removeEventListener('touchmove', onMove, { capture: true });
    doc.removeEventListener('touchend', onEnd, { capture: true });
    doc.removeEventListener('touchcancel', onEnd, { capture: true });
    doc.removeEventListener('click', onClick, true);
  };
}
