// Phone song page (Now Playing sheet, ≤768px): swipe sideways = change song, like every music app.
// Left = Next (NavigationService.nextFromUser), right = Previous (backwardButton: session history, > 3 s in = restart),
// the same actions as the player's buttons.
//
// How it feels: the cover + title row follow the finger (transform / opacity only, written in rAF outside Angular's
// zone). Let go past ~30% of the width (or a fast fling) → they slide out, the song changes, the new one slides in;
// otherwise they spring back. prefers-reduced-motion: no sliding, the song just changes.
//
// Not a hijack: the sheet has `touch-action: pan-y` (src/now-playing.css), so a vertical drag is still the browser's
// own scroll (the browser then sends pointercancel and we let go). The direction is decided after the first ~10px.
// Swipes that start on the seek bar (or any slider / input), the queue's drag handles, the visualizer canvas, open
// menus or anything that scrolls sideways (song rows, chips) are left alone.
import { NgZone } from '@angular/core';

const LOCK_PX = 10; // movement before the direction is decided
const COMMIT_FRACTION = 0.3; // of the page width
const FLING_PX_PER_MS = 0.5; // a quick flick counts even when short
const FLING_MIN_PX = 40;
const SKIP = [
  '[role="slider"]',
  'input',
  'textarea',
  'select',
  '.App__seek',
  '.App__queue-grip',
  '.App__viz',
  '.App__song-menu',
  '.App__song-menu-backdrop',
  '.App__now-menu',
].join(',');
// What moves with the finger: the cover (or video) and the title row under it
const MOVERS = '.App__now-stage, .App__np-title';

export interface SongSwipeOptions {
  /** True while the phone song page is open (sheet expanded, phone width). */
  active: () => boolean;
  next: () => void;
  previous: () => void;
}

export function installSongSwipe(host: HTMLElement, zone: NgZone, opts: SongSwipeOptions): () => void {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let pointer: number | null = null;
  let startX = 0;
  let startY = 0;
  let dx = 0;
  let lock: 'x' | 'y' | null = null;
  let samples: { x: number; t: number }[] = [];
  let frame = 0;
  let movers: HTMLElement[] = [];
  let suppressClickUntil = 0;
  let settleTimer = 0;

  const scrollsSideways = (el: Element | null): boolean => {
    for (let n = el as HTMLElement | null; n && n !== host; n = n.parentElement) {
      if (n.scrollWidth > n.clientWidth + 1) {
        const o = getComputedStyle(n).overflowX;
        if (o === 'auto' || o === 'scroll') return true;
      }
    }
    return false;
  };

  const paint = (x: number, transition = '') => {
    const width = host.clientWidth || innerWidth;
    const fade = Math.max(0.35, 1 - (Math.abs(x) / width) * 0.9);
    for (const el of movers) {
      el.style.transition = transition;
      el.style.transform = x ? `translate3d(${x}px, 0, 0)` : '';
      el.style.opacity = x ? String(fade) : '';
    }
  };
  const schedule = () => {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (lock === 'x') paint(dx);
    });
  };
  const clear = () => {
    for (const el of movers) {
      el.style.transition = '';
      el.style.transform = '';
      el.style.opacity = '';
    }
    host.classList.remove('is-swiping');
  };
  const after = (ms: number, fn: () => void) => {
    clearTimeout(settleTimer);
    settleTimer = window.setTimeout(fn, ms);
  };

  const springBack = () => {
    if (reduced.matches) return clear();
    paint(0, 'transform 0.28s cubic-bezier(0.2, 0.9, 0.3, 1.15), opacity 0.28s ease');
    after(300, clear);
  };

  const commit = (dir: -1 | 1) => {
    // dir -1 = swiped left = next; +1 = swiped right = previous
    const run = () => zone.run(() => (dir < 0 ? opts.next() : opts.previous()));
    if (reduced.matches) {
      clear();
      run();
      return;
    }
    const width = host.clientWidth || innerWidth;
    paint(dir * width, 'transform 0.18s cubic-bezier(0.4, 0, 1, 1), opacity 0.18s linear');
    after(180, () => {
      run();
      // The new song comes in from the other side
      paint(-dir * width * 0.35);
      for (const el of movers) el.style.opacity = '0';
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          paint(0, 'transform 0.3s cubic-bezier(0.2, 0.8, 0.2, 1), opacity 0.25s ease-out');
          after(320, clear);
        }),
      );
    });
  };

  const down = (e: PointerEvent) => {
    if (pointer !== null || !e.isPrimary || e.pointerType === 'mouse' || !opts.active()) return;
    const target = e.target as Element;
    if (target.closest(SKIP) || scrollsSideways(target)) return;
    clearTimeout(settleTimer);
    cancelAnimationFrame(frame);
    frame = 0;
    pointer = e.pointerId;
    startX = e.clientX;
    startY = e.clientY;
    dx = 0;
    lock = null;
    samples = [{ x: e.clientX, t: e.timeStamp }];
    movers = [...host.querySelectorAll<HTMLElement>(MOVERS)].filter((el) => el.offsetParent !== null);
    clear();
  };

  const move = (e: PointerEvent) => {
    if (e.pointerId !== pointer) return;
    const mx = e.clientX - startX;
    const my = e.clientY - startY;
    if (!lock) {
      if (Math.hypot(mx, my) < LOCK_PX) return;
      lock = Math.abs(mx) > Math.abs(my) * 1.2 ? 'x' : 'y';
      if (lock === 'y') return release(); // the browser scrolls the page
      try {
        host.setPointerCapture(e.pointerId);
      } catch {
        /* pointer already gone */
      }
      host.classList.add('is-swiping');
      startX = e.clientX; // no jump: follow from here
    }
    if (lock !== 'x') return;
    dx = e.clientX - startX;
    samples.push({ x: e.clientX, t: e.timeStamp });
    if (samples.length > 6) samples.shift();
    schedule();
  };

  const release = () => {
    pointer = null;
    lock = null;
  };

  const up = (e: PointerEvent, cancelled: boolean) => {
    if (e.pointerId !== pointer) return;
    const wasX = lock === 'x';
    release();
    cancelAnimationFrame(frame);
    frame = 0;
    if (!wasX) return;
    suppressClickUntil = performance.now() + 400; // the lift after a swipe is not a tap on a button
    if (cancelled) return springBack();
    const first = samples[0];
    const last = samples[samples.length - 1];
    const velocity = last && first && last.t > first.t ? (last.x - first.x) / (last.t - first.t) : 0;
    const width = host.clientWidth || innerWidth;
    const far = Math.abs(dx) > width * COMMIT_FRACTION;
    const fling = Math.abs(velocity) > FLING_PX_PER_MS && Math.abs(dx) > FLING_MIN_PX && Math.sign(velocity) === Math.sign(dx);
    if (far || fling) commit(dx < 0 ? -1 : 1);
    else springBack();
  };

  const swallowClick = (e: MouseEvent) => {
    if (performance.now() < suppressClickUntil) {
      e.stopPropagation();
      e.preventDefault();
    }
  };

  const onUp = (e: PointerEvent) => up(e, false);
  const onCancel = (e: PointerEvent) => up(e, true);
  zone.runOutsideAngular(() => {
    host.addEventListener('pointerdown', down);
    host.addEventListener('pointermove', move);
    host.addEventListener('pointerup', onUp);
    host.addEventListener('pointercancel', onCancel);
    host.addEventListener('click', swallowClick, true);
  });
  return () => {
    host.removeEventListener('pointerdown', down);
    host.removeEventListener('pointermove', move);
    host.removeEventListener('pointerup', onUp);
    host.removeEventListener('pointercancel', onCancel);
    host.removeEventListener('click', swallowClick, true);
    clearTimeout(settleTimer);
    cancelAnimationFrame(frame);
  };
}
