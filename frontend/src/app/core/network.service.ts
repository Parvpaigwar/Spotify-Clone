// Is Marrow's server reachable? (2026-12-10, user report: "offline logs me out and it stays logged out until I
// restart the app"). One place that knows, so everything that loads online data can recover by itself when the
// network comes back, without an app restart.
//  - `netStatus` (plain module, no DI): YtMusicApi.request() reports every call: a fetch that throws (no network,
//    DNS, connection refused) = down; any HTTP answer (even 4xx / 5xx: the server answered) = up. The window's
//    'offline' event = down at once.
//  - NetworkService: while down, a cheap probe (GET config, public) with backoff 3 s → 60 s; immediately on the
//    window's 'online' event, on app resume (@capacitor/app) and when the page becomes visible. The first answer
//    after being down bumps `back` → AccountService re-validates the login, then `AccountService.reconnects`
//    tells the rest (preferences, taste deltas, likes outbox, library, search history, home rows, covers).
// Only a real 401 from the server logs anybody out (AccountService); being offline never does.
import { Injectable, NgZone, inject, signal } from '@angular/core';
import { Capacitor } from '@capacitor/core';

type Listener = (up: boolean) => void;
let down = typeof navigator !== 'undefined' && navigator.onLine === false;
const listeners = new Set<Listener>();
const emit = (up: boolean) => listeners.forEach((fn) => {
  try {
    fn(up);
  } catch {}
});

export const netStatus = {
  isDown: () => down,
  /** A request couldn't reach the server (or the device went offline). */
  fail(): void {
    if (down) return;
    down = true;
    emit(false);
  },
  /** The server answered. */
  ok(): void {
    if (!down) return;
    down = false;
    emit(true);
  },
  subscribe(fn: Listener): () => void {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
};

/** A failure that says nothing about the account (no network, timeout, server down): never a reason to log out. */
export const isNetworkError = (e: any): boolean =>
  !e || e.code === 'OFFLINE' || e instanceof TypeError || e.name === 'TimeoutError' || !e.status || e.status >= 500;

const BACKOFF = [3000, 6000, 12000, 24000, 48000, 60000];

@Injectable({ providedIn: 'root' })
export class NetworkService {
  private readonly zone = inject(NgZone);
  /** The server is reachable (as far as we know). */
  readonly online = signal(!down);
  /** Bumped every time the server is reachable again after being down. */
  readonly back = signal(0);
  /** Set by AccountService: the probe (a cheap GET that goes through YtMusicApi.request). */
  probe: (() => Promise<unknown>) | null = null;

  private attempt = 0;
  private timer: any = null;

  constructor() {
    if (typeof window === 'undefined') return;
    netStatus.subscribe((up) =>
      this.zone.run(() => {
        this.online.set(up);
        if (up) {
          clearTimeout(this.timer);
          this.attempt = 0;
          this.back.update((n) => n + 1);
        } else this.schedule();
      }),
    );
    if (down) this.schedule();
    this.zone.runOutsideAngular(() => {
      window.addEventListener('offline', () => netStatus.fail());
      window.addEventListener('online', () => this.now());
      document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && this.now());
    });
    if (Capacitor.isNativePlatform())
      import('@capacitor/app')
        .then(({ App }) => App.addListener('resume', () => this.now()))
        .catch(() => {});
  }

  /** Try the server now (network back / app resumed), if it was down. */
  now(): void {
    if (!down) return;
    this.attempt = 0;
    clearTimeout(this.timer);
    this.run();
  }

  private schedule(): void {
    clearTimeout(this.timer);
    const wait = BACKOFF[Math.min(this.attempt, BACKOFF.length - 1)];
    this.zone.runOutsideAngular(() => (this.timer = setTimeout(() => this.run(), wait)));
  }

  private run(): void {
    if (!down) return;
    this.attempt++;
    const p = this.probe?.();
    if (!p) return this.schedule();
    p.catch(() => {}).finally(() => down && this.schedule());
  }
}
