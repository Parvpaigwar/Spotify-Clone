// Smooth layout changes (Now Playing panel ↔ song page, the phone sheet opening / closing) with the browser's View
// Transitions API: the browser snapshots the old screen, we apply the change and wait for Angular's next render
// (afterNextRender; never a forced tick, which throws when a render is already running), then it morphs the panel (`view-transition-name: now-panel`, src/now-playing.css) and cross-fades the rest.
// Everything runs on the compositor (snapshots = images), so it stays smooth even while the page is busy.
// No API (older Safari / WebViews), reduced motion, or a hidden page → the change just happens, as before.
import { Injector, afterNextRender } from '@angular/core';

// Changes waiting for the transition that is about to snapshot (applied in the order they came, so a quick
// second change can never be overtaken by the first), and whether we're inside the update callback right now.
let pending: (() => void)[] | null = null;
let inside = false;

const flush = () => {
  const list = pending;
  pending = null;
  if (!list) return;
  inside = true;
  try {
    for (const fn of list) fn();
  } finally {
    inside = false;
  }
};

export function smoothly(injector: Injector, change: () => void): void {
  if (inside) return change(); // nested (e.g. setSize → openNowPanel): part of the same change
  if (pending) {
    pending.push(change); // a transition is starting: join it, after what came first
    return;
  }
  const doc = document as Document & { startViewTransition?: (cb: () => Promise<void> | void) => { finished: Promise<void> } };
  if (
    typeof doc.startViewTransition !== 'function' ||
    document.visibilityState === 'hidden' ||
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  ) {
    change();
    return;
  }
  pending = [change];
  setTimeout(flush, 300); // the browser never called back (shouldn't happen): apply anyway
  try {
    const transition = doc.startViewTransition(() => {
      flush();
      // The browser keeps showing the old snapshot until this resolves: once the new state is rendered
      return new Promise<void>((resolve) => {
        afterNextRender(() => resolve(), { injector });
        setTimeout(resolve, 250); // never hold the screen longer than that
      });
    });
    transition.finished.catch(() => {});
  } catch {
    flush();
  }
}
