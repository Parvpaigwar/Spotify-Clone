// Network situation + Data saver flag + session data counter, for code without DI (no imports: media.ts,
// byte-stream.ts and the device engine read it without pulling in Angular services). The switch itself:
// DataSaverService (core/data-saver.ts).
const LS = 'marrowDataSaverLS';

const readLocal = (): boolean => {
  try {
    return localStorage.getItem(LS) === '1';
  } catch {
    return false;
  }
};

let saverOn = readLocal();
/** DataSaverService only. */
export function setDataSaverFlag(on: boolean): void {
  saverOn = on;
  try {
    if (on) localStorage.setItem(LS, '1');
    else localStorage.removeItem(LS);
  } catch {}
  for (const fn of listeners) fn(on);
}
const listeners = new Set<(on: boolean) => void>();

/** Data saver switched on (module-level copy for code without DI). */
export const dataSaverOn = (): boolean => saverOn;
export const onDataSaverChange = (fn: (on: boolean) => void): (() => void) => (listeners.add(fn), () => listeners.delete(fn));

const conn = (): any => (typeof navigator !== 'undefined' ? (navigator as any).connection : null);

/** On Wi-Fi / a cable for sure (navigator.connection.type; the phone's WebView knows it). */
export function onWifi(): boolean {
  const c = conn();
  if (!c || c.saveData) return false;
  return c.type === 'wifi' || c.type === 'ethernet';
}

/** The system asks apps to save data (Android "Data Saver" / Chrome Lite mode) or the phone is on mobile data. */
export function systemWantsSaving(): boolean {
  const c = conn();
  return !!c && (!!c.saveData || c.type === 'cellular');
}

/** Be careful with data right now: Data saver on, or not on Wi-Fi. */
export const carefulWithData = (): boolean => saverOn || !onWifi();

// ---------- data used this session (approximate) ----------
// Requests the WebView makes itself (images, fetch() in a browser) are counted from Resource Timing (transferSize:
// 0 for cross-origin hosts that don't allow timing and for cache hits); CapacitorHttp requests (the app's catalog +
// audio on a phone) are invisible there and are counted where they are made (countBytes).
const used = { audio: 0, covers: 0, catalog: 0, other: 0 };
type UseKind = keyof typeof used;
export function countBytes(kind: UseKind, n: number): void {
  if (n > 0) used[kind] += n;
}
let observing = false;
export function observeDataUse(): void {
  if (observing || typeof PerformanceObserver === 'undefined') return;
  observing = true;
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries() as PerformanceResourceTiming[]) {
        const n = e.transferSize || 0;
        if (!n) continue;
        let u: URL;
        try {
          u = new URL(e.name);
        } catch {
          continue;
        }
        if (u.origin === location.origin && !u.pathname.startsWith('/__yt/')) continue; // the app's own files
        if (u.pathname.startsWith('/__yt/gv/') || /googlevideo\.com$/.test(u.hostname) || e.initiatorType === 'audio') countBytes('audio', n);
        else if (e.initiatorType === 'img' || e.initiatorType === 'css' && /\.(webp|png|jpe?g)/.test(u.pathname)) countBytes('covers', n);
        else if (u.pathname.startsWith('/__yt/') || /youtube\.com$/.test(u.hostname)) countBytes('catalog', n);
        else countBytes('other', n);
      }
    }).observe({ type: 'resource', buffered: true });
  } catch {}
}
export const dataUsed = (): { total: number } & typeof used => ({ ...used, total: used.audio + used.covers + used.catalog + used.other });

export function formatData(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(0, Math.round(bytes / 1024))} KB`;
  return `${(bytes / 1024 / 1024).toFixed(bytes < 100 * 1024 * 1024 ? 1 : 0)} MB`;
}

