// One back stack for the whole app (2026-11-30). Every page open (ViewService) and every overlay open (song ⋮
// menus, the phone Now Playing sheet, the desktop song page, the phone Library drawer, search results, pickers)
// pushes an entry here AND a browser history entry (history.pushState), so the browser Back button, a phone's
// swipe back and Android's hardware / gesture back (@capacitor/app `backButton` → history.back()) all walk back
// through exactly what the listener opened, top first. Home is the root (depth 0). Android back at the root with
// nothing open minimizes the app (music keeps playing).
//
// How it stays in step with the browser:
//  - Each history entry we create carries `marrowNav: {s: session, d: depth}`; depth = stack length after the push.
//  - popstate → pop (undo) entries until the stack is as deep as the entry we landed on; a forward step re-does
//    page entries (they have `redo`), anything else re-syncs by going back again.
//  - An overlay that closes by itself (✕, a tap outside, Escape, a song starting) drops its entry: on top → a
//    silent history.go(-n); under something else → marked dead and skipped the next time Back reaches it.
//  - While such a silent go is in flight, new pushState calls wait for its popstate (history traversal is async).
//  - A reload starts a new session: old entries (other session or no state) count as the root, so nothing crashes
//    and the app shows Home.
// Nothing here ever pauses playback: undo callbacks only close UI.
import { DOCUMENT, DestroyRef, Injectable, NgZone, effect, inject, untracked } from '@angular/core';
import { Capacitor } from '@capacitor/core';
import { App as CapApp } from '@capacitor/app';

export interface NavEntry {
  /** 'view' for pages, else the overlay's name ('menu', 'sheet', 'song-page', 'drawer', 'search', …). */
  kind: string;
  /** Close / step back (called when Back pops this entry). Must never pause playback. */
  undo: () => void;
  /** Step forward again (browser Forward / the top bar's ›). Pages only. */
  redo?: () => void;
  dead?: boolean;
}

const KEY = 'marrowNav';
type NavState = { s: string; d: number };

@Injectable({ providedIn: 'root' })
export class NavStackService {
  private readonly document = inject(DOCUMENT);
  private readonly zone = inject(NgZone);
  private readonly win = this.document.defaultView as Window;
  private readonly session = Math.random().toString(36).slice(2, 10);

  private readonly stack: NavEntry[] = [];
  /** Entries popped by Back, in browser-forward order (redo-able pages only stay useful). */
  private forwardList: NavEntry[] = [];
  /** Depth of the history entry the browser is on (as far as we know). */
  private histDepth = 0;
  /** A silent history.go() of ours is in flight: pushState waits for its popstate. */
  private pending = false;
  private pendingTimer: any = null;
  private started = false;

  constructor() {
    this.start();
  }

  /** Current depth (0 = Home with nothing open). */
  get depth(): number {
    return this.stack.length;
  }

  /** For tests / debugging: the kinds on the stack, bottom first. */
  kinds(): string[] {
    return this.stack.map((e) => (e.dead ? `(${e.kind})` : e.kind));
  }

  private start(): void {
    if (this.started || !this.win?.history) return;
    this.started = true;
    // This entry is the root of the session (also after a reload on a deep entry: old state is replaced)
    this.win.history.replaceState({ ...(this.win.history.state || {}), [KEY]: { s: this.session, d: 0 } }, '');
    this.win.addEventListener('popstate', (e) => this.onPop(e.state));
    (this.win as any).__marrowNav = this; // tests
    if (Capacitor.isNativePlatform()) {
      // Android back: pop the stack like the browser's Back; at the root, minimize (never exit: music keeps going)
      CapApp.addListener('backButton', () =>
        this.zone.run(() => {
          if (this.stack.length) this.win.history.back();
          else CapApp.minimizeApp().catch(() => CapApp.exitApp());
        }),
      ).catch(() => {});
    }
  }

  /** Something opened: one Back step closes it. */
  push(entry: NavEntry): NavEntry {
    this.forwardList = [];
    this.stack.push(entry);
    this.sync();
    return entry;
  }

  /** An entry closed by itself (not through Back): drop it from the stack and from the browser history. */
  remove(entry: NavEntry): void {
    const i = this.stack.indexOf(entry);
    if (i < 0 || entry.dead) return;
    if (i < this.stack.length - 1) {
      entry.dead = true; // skipped when Back gets there
      return;
    }
    this.stack.pop();
    this.stripDead();
    this.forwardList = [];
    this.sync();
  }

  /** Back one step (the same as the browser's Back while anything is open). */
  back(): boolean {
    if (!this.stack.length) return false;
    this.win.history.back();
    return true;
  }

  /** Back until the top entry matching `match` is closed too (in-app ‹ / Back buttons for pages). */
  backPast(match: (e: NavEntry) => boolean): boolean {
    for (let i = this.stack.length - 1; i >= 0; i--) {
      if (!this.stack[i].dead && match(this.stack[i])) {
        this.win.history.go(i - this.stack.length);
        return true;
      }
    }
    return false;
  }

  forward(): boolean {
    if (!this.forwardList.length) return false;
    this.win.history.forward();
    return true;
  }

  /** Close everything above depth `depth` right now (Home), then bring the browser history in step. */
  unwindTo(depth: number): void {
    if (this.stack.length <= depth) return;
    this.popTo(depth);
    this.stripDead();
    this.sync();
  }

  /** Index of the lowest entry matching `match`, or -1. */
  indexOf(match: (e: NavEntry) => boolean): number {
    return this.stack.findIndex((e) => !e.dead && match(e));
  }

  /**
   * Ties an overlay to the stack: while `isOpen()` is true it has one entry (Back closes it with `close()`);
   * closing it any other way drops the entry. Call in an injection context (a constructor).
   */
  overlay(kind: string, isOpen: () => boolean, close: () => void): void {
    let entry: NavEntry | null = null;
    effect(() => {
      const open = !!isOpen();
      untracked(() => {
        if (open && !entry) {
          const e: NavEntry = {
            kind,
            undo: () => {
              if (entry === e) entry = null;
              close();
            },
          };
          entry = this.push(e);
        } else if (!open && entry) {
          const e = entry;
          entry = null;
          this.remove(e);
        }
      });
    });
    inject(DestroyRef).onDestroy(() => {
      if (entry) this.remove(entry);
      entry = null;
    });
  }

  // ---------- internals ----------

  private popTo(depth: number): void {
    while (this.stack.length > depth) {
      const e = this.stack.pop()!;
      this.forwardList.unshift(e);
      if (!e.dead) this.safe(e.undo);
    }
  }

  private stripDead(): void {
    let stripped = false;
    while (this.stack.length && this.stack[this.stack.length - 1].dead) {
      this.stack.pop();
      stripped = true;
    }
    if (stripped) this.forwardList = []; // the browser's forward now starts with a dead entry
  }

  /** Make the browser history as deep as the stack: pushState up, or one silent go() down. */
  private sync(): void {
    if (this.pending) return; // finished when its popstate arrives
    const target = this.stack.length;
    if (this.histDepth > target) {
      this.pending = true;
      clearTimeout(this.pendingTimer);
      // history.go() at a boundary (or in a frozen tab) may never answer: re-read where we are
      this.pendingTimer = setTimeout(() => {
        if (!this.pending) return;
        this.pending = false;
        this.histDepth = this.depthOf(this.win.history.state);
        this.sync();
      }, 1500);
      this.win.history.go(target - this.histDepth);
      return;
    }
    while (this.histDepth < target) {
      this.histDepth++;
      this.win.history.pushState({ ...(this.win.history.state || {}), [KEY]: { s: this.session, d: this.histDepth } }, '');
    }
  }

  private depthOf(state: any): number {
    const st: NavState | undefined = state?.[KEY];
    return st && st.s === this.session && Number.isFinite(st.d) ? st.d : 0; // older session / foreign entry = root
  }

  private onPop(state: any): void {
    const ours = this.pending; // the answer to our own silent go(): the stack is already where it should be
    this.pending = false;
    clearTimeout(this.pendingTimer);
    const d = this.depthOf(state);
    this.histDepth = d;
    if (ours) {
      // nothing to undo / redo; just catch up (pushes made meanwhile, or more removals)
    } else if (this.stack.length > d) {
      this.popTo(d); // Back: close the top things
    } else {
      // Forward: re-open pages; anything else can't be re-done → go back to where we are
      while (this.stack.length < d) {
        const f = this.forwardList.shift();
        if (!f || f.dead || !f.redo) {
          this.forwardList = [];
          break;
        }
        this.stack.push(f);
        this.safe(f.redo);
      }
    }
    this.stripDead();
    this.sync();
  }

  private safe(fn: () => void): void {
    try {
      fn();
    } catch (err) {
      console.error(err);
    }
  }
}
