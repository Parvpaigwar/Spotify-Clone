// Phones: swipe right on the Home page pulls the Your Library drawer in from the left; swipe left on the open drawer
// (or the dimmed page beside it) pushes it out (developer 2026-12-02). The drawer follows the finger: transform only,
// written in requestAnimationFrame, all listeners outside Angular's zone. The open / closed state itself stays
// `ui.libraryDrawerOpen` (so the Back stack entry, Escape and the dimming work exactly as with the → button).
//
// Never steals other gestures: an opening swipe starts only on Home (no page / search / Now Playing open), and only
// when the finger lands within 24px of the left edge, or on something that does not scroll sideways itself (song
// rows, cover flow, graveyard, speed dial, the time dial and every form field are left alone). The direction is
// locked after 10px: mostly vertical = the page scrolls as usual and the swipe is ignored until the finger lifts.

const EDGE = 24;
const LOCK = 10;
/** Things with their own horizontal drag that don't overflow (or not always). */
const OWN_DRAG = 'input, textarea, select, [contenteditable], canvas, .hv-time, .m-dial-pages, [data-no-swipe]';

export interface DrawerSwipeOptions {
  drawer: HTMLElement;
  /** May an opening swipe start now (phone, Home on screen, nothing over it, drawer closed)? */
  canOpen: () => boolean;
  isOpen: () => boolean;
  /** Commit the state (runs inside Angular's zone). */
  setOpen: (open: boolean) => void;
}

function scrollsSideways(el: Element | null, stop: Element | null): boolean {
  for (let e = el; e && e !== stop && e !== document.body; e = e.parentElement) {
    if (e.matches(OWN_DRAG)) return true;
    if (e.scrollWidth > e.clientWidth + 2) {
      const ox = getComputedStyle(e).overflowX;
      if (ox === 'auto' || ox === 'scroll') return true;
    }
  }
  return false;
}

export function installDrawerSwipe(o: DrawerSwipeOptions): () => void {
  let mode: 'open' | 'close' | null = null;
  let locked: 'h' | 'v' | null = null;
  let x0 = 0, y0 = 0, dx = 0, lastX = 0, lastT = 0, vx = 0, width = 300;
  let raf = 0;

  const paint = () => {
    raf = 0;
    const x = mode === 'open' ? Math.min(0, -width + Math.max(0, dx)) : Math.min(0, dx);
    o.drawer.style.transform = `translate3d(${x}px, 0, 0)`;
  };
  const schedule = () => { if (!raf) raf = requestAnimationFrame(paint); };
  const reset = () => {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    mode = null;
    locked = null;
  };

  const start = (e: TouchEvent) => {
    reset();
    if (e.touches.length !== 1) return;
    const t = e.touches[0];
    const target = e.target as Element;
    if (o.isOpen()) {
      if (scrollsSideways(target, o.drawer.parentElement)) return;
      mode = 'close';
    } else {
      if (!o.canOpen() || !target.closest?.('.App__main-view')) return;
      if (t.clientX > EDGE && scrollsSideways(target, target.closest('.App__main-view'))) return;
      if (target.closest('.m-chips, .App__main-chips') && t.clientX > EDGE) return; // the chips row scrolls too
      mode = 'open';
    }
    x0 = lastX = t.clientX;
    y0 = t.clientY;
    lastT = e.timeStamp;
    dx = 0;
    vx = 0;
    width = o.drawer.getBoundingClientRect().width || 300;
  };

  const move = (e: TouchEvent) => {
    if (!mode || locked === 'v') return;
    const t = e.touches[0];
    const mx = t.clientX - x0;
    const my = t.clientY - y0;
    if (!locked) {
      if (Math.abs(mx) < LOCK && Math.abs(my) < LOCK) return;
      const horizontal = Math.abs(mx) > Math.abs(my);
      const right = mode === 'open' ? mx > 0 : mx < 0;
      if (!horizontal || !right) {
        locked = 'v';
        return;
      }
      locked = 'h';
      o.drawer.classList.add('is-swiping');
    }
    e.preventDefault(); // the page doesn't scroll while the drawer follows the finger
    const dt = e.timeStamp - lastT;
    if (dt > 0) vx = 0.7 * ((t.clientX - lastX) / dt) + 0.3 * vx;
    lastX = t.clientX;
    lastT = e.timeStamp;
    dx = mx;
    schedule();
  };

  const end = () => {
    if (!mode) return;
    const was = mode;
    const swiped = locked === 'h';
    reset();
    if (!swiped) return;
    o.drawer.classList.remove('is-swiping');
    o.drawer.style.transform = ''; // the class transition animates from where the finger left it
    const open = was === 'open'
      ? dx > width * 0.35 || vx > 0.45
      : !(-dx > width * 0.3 || vx < -0.45);
    if (open !== o.isOpen()) o.setOpen(open);
    // a swipe never becomes a click on what's underneath
    const swallow = (ev: Event) => { ev.stopPropagation(); ev.preventDefault(); };
    document.addEventListener('click', swallow, { capture: true, once: true });
    setTimeout(() => document.removeEventListener('click', swallow, true), 400);
  };

  document.addEventListener('touchstart', start, { passive: true });
  document.addEventListener('touchmove', move, { passive: false });
  document.addEventListener('touchend', end, { passive: true });
  document.addEventListener('touchcancel', end, { passive: true });
  return () => {
    document.removeEventListener('touchstart', start);
    document.removeEventListener('touchmove', move);
    document.removeEventListener('touchend', end);
    document.removeEventListener('touchcancel', end);
  };
}
