// Playback log (2026-12-15, phone bug "the song keeps restarting in the first 30 s"; the release WebView can't be
// debugged): the last LOG_MAX player / byte-stream / recovery events with timestamps, kept on this device
// (localStorage `marrowPlayLogLS`, survives a restart) and shown to admins under Profile → Settings
// (browse/playback-log.component.ts, "Copy log"). Failures and path switches are also mirrored into the device diag
// log (core/device/health.ts logEvent, "Playback health"). No song ids or full links: only host + itag.
import { logEvent } from '../core/device/health';

export interface PlayLogEntry {
  /** unix ms */
  t: number;
  /** stream | range | media | src | recover | path */
  k: string;
  m: string;
}

const LS = 'marrowPlayLogLS';
const LOG_MAX = 120;
let list: PlayLogEntry[] | null = null;
let saveTimer: any = null;
const listeners = new Set<() => void>();

function load(): PlayLogEntry[] {
  if (list) return list;
  try {
    list = JSON.parse(localStorage.getItem(LS) || '[]');
    if (!Array.isArray(list)) list = [];
  } catch {
    list = [];
  }
  return list!;
}

function save(): void {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      localStorage.setItem(LS, JSON.stringify(load()));
    } catch {}
  }, 1000);
}

/** "rr3---sn-x.googlevideo.com itag 251" (no id, no signature). */
export function describeUrl(url: string): string {
  if (!url) return '(none)';
  try {
    const u = new URL(url, location.href);
    if (u.protocol === 'blob:') return 'blob (MediaSource)';
    const itag = u.searchParams.get('itag');
    const c = u.searchParams.get('c');
    return `${u.host}${itag ? ` itag ${itag}` : ''}${c ? ` ${c}` : ''}`;
  } catch {
    return url.slice(0, 40);
  }
}

/** Add an event. diag = also into the device diag log (failures, path switches). */
export function playLog(k: string, m: string, diag = false): void {
  const l = load();
  l.push({ t: Date.now(), k, m: m.replace(/https?:\/\/\S+/g, (u) => describeUrl(u)).slice(0, 200) });
  if (l.length > LOG_MAX) l.splice(0, l.length - LOG_MAX);
  save();
  if (diag) logEvent({ kind: 'play', code: k.toUpperCase(), note: m });
  listeners.forEach((fn) => fn());
}

export const playLogEntries = (): PlayLogEntry[] => load().slice();

export function clearPlayLog(): void {
  list = [];
  try {
    localStorage.removeItem(LS);
  } catch {}
  listeners.forEach((fn) => fn());
}

export function onPlayLog(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function playLogText(): string {
  const pad = (n: number, w = 2) => String(n).padStart(w, '0');
  const fmt = (t: number) => {
    const d = new Date(t);
    return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
  };
  const head = `Marrow playback log · ${new Date().toISOString()} · ${navigator.userAgent}`;
  return [head, ...load().map((e) => `${fmt(e.t)} [${e.k}] ${e.m}`)].join('\n');
}

if (typeof window !== 'undefined') (window as any).__marrowPlayLog = () => playLogText();
