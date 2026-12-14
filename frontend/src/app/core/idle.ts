// Startup staging helpers (2026-12-02, "the home lags right after launch"): the first screen renders first, the rest
// is prepared in the background WITHOUT getting in the way of a finger that scrolls.
//  - every timer / listener here runs in the root zone (outside Angular), so waiting never runs change detection;
//    the callback itself decides whether to touch signals (a signal write schedules one render, as usual);
//  - `userBusy()` = the listener is touching / scrolling right now (input in the last QUIET_MS);
//  - `whenQuiet(fn, maxWait)` = run when nobody scrolls (checked every frame-ish), but never later than maxWait;
//  - `idle(fn, timeout)` = requestIdleCallback (setTimeout fallback: Safari / old WebViews);
//  - `afterStartup(fn, delay)` = after the first screen was painted + delay ms, in an idle moment, when quiet:
//    for work nobody waits for (update / recipe / live-update checks, what's new).
// A home section that is prepared in the background goes through `stage()`: one at a time, in page order.

import { dataSaverOn, onWifi } from './data-use';

const QUIET_MS = 220;
let lastInput = -1e9;
let touching = false;
let installed = false;

const root = <T>(fn: () => T): T => {
  const zone = (globalThis as any).Zone;
  return zone?.root ? zone.root.run(fn) : fn();
};

function install(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  root(() => {
    const mark = () => (lastInput = performance.now());
    const opts = { passive: true, capture: true } as const;
    for (const type of ['scroll', 'wheel', 'touchmove', 'pointermove'] as const) window.addEventListener(type, mark, opts);
    window.addEventListener('touchstart', () => ((touching = true), mark()), opts);
    for (const type of ['touchend', 'touchcancel'] as const) window.addEventListener(type, () => ((touching = false), mark()), opts);
  });
}

/** The listener is touching or scrolling right now. */
export function userBusy(): boolean {
  install();
  return touching || performance.now() - lastInput < QUIET_MS;
}

/** Run `fn` outside Angular's zone after `ms` (a plain timer that never runs change detection by itself). */
export function later(fn: () => void, ms: number): void {
  root(() => setTimeout(fn, ms));
}

/** requestIdleCallback, outside Angular's zone (fallback: a short timer). */
export function idle(fn: () => void, timeout = 1000): void {
  root(() => {
    const ric = (window as any).requestIdleCallback as ((cb: () => void, o?: { timeout: number }) => number) | undefined;
    if (ric) ric(fn, { timeout });
    else setTimeout(fn, 1);
  });
}

/** Run `fn` when the listener isn't scrolling (rechecked every 120 ms), at the latest after `maxWait` ms. */
export function whenQuiet(fn: () => void, maxWait = 1200): void {
  install();
  const until = performance.now() + maxWait;
  const check = () => (!userBusy() || performance.now() >= until ? fn() : later(check, 120));
  check();
}

let painted: Promise<void> | null = null;
/** Resolves after the first frame with the app on screen was painted (two animation frames after the call). */
export function firstPaint(): Promise<void> {
  return (painted ??= new Promise<void>((done) =>
    root(() => {
      if (typeof requestAnimationFrame === 'undefined') return done();
      requestAnimationFrame(() => requestAnimationFrame(() => done()));
    }),
  ));
}

/** Work nobody waits for: after the first paint + `delay` ms, in an idle moment, when nobody scrolls. */
export function afterStartup(fn: () => void, delay = 4000): void {
  install();
  firstPaint().then(() => later(() => idle(() => whenQuiet(fn, 3000), 2000), delay));
}

// ---------- staged home sections ----------
type Job = { order: number; run: () => void };
const jobs: Job[] = [];
let pumping = false;

/** Prepare one heavy home section in the background: after the first paint, one job per idle moment, lowest
 *  `order` first (page order), never while the listener scrolls (at the latest after 1.5 s of waiting). */
export function stage(order: number, run: () => void): void {
  install();
  jobs.push({ order, run });
  jobs.sort((a, b) => a.order - b.order);
  if (pumping) return;
  pumping = true;
  const next = () => {
    const job = jobs.shift();
    if (!job) return void (pumping = false);
    idle(() => whenQuiet(() => {
      try {
        job.run();
      } finally {
        later(next, 16); // let the browser draw the frame the job produced before the next one
        warmImages(); // the section's covers, in the background
      }
    }, 1500), 600);
  };
  firstPaint().then(() => later(next, 50));
}

// ---------- covers below the screen, fetched in the background ----------
// The home's <img loading="lazy"> covers further down would only start loading when the listener scrolls near them
// (and pop in). After startup, in idle moments and never mid-scroll, they are switched to eager a few at a time
// (low fetch priority, 4 at once: image hosts refuse bursts), so they are there before the listener is.
let warming = false;
let warmAgain = false;
let warmQueued = false;

/** Fetch the home's remaining lazy covers in the background (call after new sections appeared; repeated calls merge). */
export function warmImages(delay = 2500): void {
  if (typeof document === 'undefined') return;
  if (warming) return void (warmAgain = true);
  if (warmQueued) return;
  warmQueued = true;
  afterStartup(() => {
    warmQueued = false;
    runWarm();
  }, delay);
}

function runWarm(): void {
  // Data saver: covers load only when the listener scrolls near them (the browser's own lazy loading, which starts
  // ~1–2 screens ahead). Not on Wi-Fi: only the covers within ~2 screens of what's visible are warmed, not the whole
  // home (2026-12-14 data usage: warming fetched every cover of a long home, scrolled to or not).
  if (dataSaverOn()) return;
  warming = true;
  const wifi = onWifi();
  const near = (img: HTMLImageElement): boolean => {
    if (wifi) return true;
    const r = img.getBoundingClientRect();
    return r.top < innerHeight * 2.5 && r.bottom > -innerHeight && r.left < innerWidth * 2;
  };
  const pending = [...document.querySelectorAll<HTMLImageElement>('main img[loading="lazy"]')].filter((img) => !img.complete && near(img));
  let active = 0;
  let i = 0;
  const pump = (): void => {
    if (userBusy()) return later(pump, 250);
    while (active < 4 && i < pending.length) {
      const img = pending[i++];
      if (img.complete || !img.isConnected || img.loading !== 'lazy') continue;
      active++;
      const done = () => {
        active--;
        later(pump, 40);
      };
      img.addEventListener('load', done, { once: true });
      img.addEventListener('error', done, { once: true });
      (img as any).fetchPriority = 'low';
      img.decoding = 'async';
      img.loading = 'eager';
    }
    if (i >= pending.length && active === 0) {
      warming = false;
      if (warmAgain) {
        warmAgain = false;
        warmImages(1000);
      }
    }
  };
  root(pump);
}
