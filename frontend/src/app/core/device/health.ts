// Player-client health + a small failure log, kept ON THE DEVICE only (no server reporting: the Fly backend must
// never see YouTube traffic and gets no extra requests). Framework-free so test/resilience.mjs can run it in Node.
//
// - Per /player client: success / failure counts, the current failure streak and timestamps. After 3 failures in
//   a row a client's circuit opens: it is skipped for 30 min (then tried again; one more failure re-opens it).
// - Diagnostics: the last 200 events {t, kind, client, code, v}. No video ids, no account data, no URLs.
// Shown only on a development build ("Playback health" box on the Settings page, MODE_SWITCH), with "Copy report".

export const BREAKER_FAILS = 3;
export const BREAKER_OPEN_MS = 30 * 60 * 1000;
export const MAX_EVENTS = 200;

const HEALTH_KEY = 'marrowPlayerHealthLS';
const DIAG_KEY = 'marrowDiagLS';

export interface ClientHealth {
  ok: number;
  fail: number;
  /** failures in a row (0 after a success) */
  streak: number;
  lastOk: number | null;
  lastFail: number | null;
  lastCode: string | null;
  /** circuit open (client skipped) until this unix ms */
  openUntil: number | null;
}

export interface DiagEvent {
  t: number;
  /** resolve | play | recipe | update | breaker */
  kind: string;
  client?: string;
  code: string;
  /** app version */
  v: string;
  /** short, non-personal detail (e.g. "LOGIN_REQUIRED", "schema", "HTTP 404") */
  note?: string;
}

// ---------- storage (localStorage, or memory in Node / when blocked) ----------
const memory = new Map<string, string>();
const store = {
  get(key: string): string | null {
    try {
      if (typeof localStorage !== 'undefined') return localStorage.getItem(key);
    } catch {
      /* blocked */
    }
    return memory.get(key) ?? null;
  },
  set(key: string, value: string): void {
    try {
      if (typeof localStorage !== 'undefined') return localStorage.setItem(key, value);
    } catch {
      /* blocked / full */
    }
    memory.set(key, value);
  },
};
export const deviceStore = store;

const readJson = <T>(key: string, fallback: T): T => {
  try {
    const raw = store.get(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
};

// ---------- app version + clock (replaceable in tests) ----------
let appVersion = '0.0.0';
export const setAppVersion = (v: string): void => {
  appVersion = v || '0.0.0';
};
export const getAppVersion = (): string => appVersion;
let clock = () => Date.now();
export const setClock = (fn: (() => number) | null): void => {
  clock = fn || (() => Date.now());
};
export const now = (): number => clock();

// ---------- diagnostics ----------
const listeners = new Set<() => void>();
export const onHealthChange = (fn: () => void): (() => void) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};
const changed = () => listeners.forEach((fn) => fn());

export function logEvent(e: Omit<DiagEvent, 't' | 'v'>): void {
  const list = readJson<DiagEvent[]>(DIAG_KEY, []);
  const note = e.note ? String(e.note).replace(/https?:\/\/\S+/g, '<url>').slice(0, 120) : undefined;
  list.push({ t: now(), v: appVersion, kind: e.kind, code: e.code, ...(e.client ? { client: e.client } : {}), ...(note ? { note } : {}) });
  store.set(DIAG_KEY, JSON.stringify(list.slice(-MAX_EVENTS)));
  changed();
}

export const events = (): DiagEvent[] => readJson<DiagEvent[]>(DIAG_KEY, []);

// ---------- client health + circuit breaker ----------
const blank = (): ClientHealth => ({ ok: 0, fail: 0, streak: 0, lastOk: null, lastFail: null, lastCode: null, openUntil: null });

export const allHealth = (): Record<string, ClientHealth> => readJson<Record<string, ClientHealth>>(HEALTH_KEY, {});
export const clientHealth = (name: string): ClientHealth => ({ ...blank(), ...(allHealth()[name] || {}) });

function save(name: string, h: ClientHealth): void {
  const all = allHealth();
  all[name] = h;
  store.set(HEALTH_KEY, JSON.stringify(all));
}

export function recordSuccess(name: string): void {
  const h = clientHealth(name);
  save(name, { ...h, ok: h.ok + 1, streak: 0, lastOk: now(), openUntil: null });
  changed();
}

/** kind: 'resolve' (the /player call) or 'play' (googlevideo refused the URL while playing). */
export function recordFailure(name: string, code: string, kind = 'resolve', note?: string): void {
  const h = clientHealth(name);
  const streak = h.streak + 1;
  const opens = streak >= BREAKER_FAILS;
  save(name, { ...h, fail: h.fail + 1, streak, lastFail: now(), lastCode: code, openUntil: opens ? now() + BREAKER_OPEN_MS : h.openUntil });
  logEvent({ kind, client: name, code, note });
  if (opens) logEvent({ kind: 'breaker', client: name, code: 'OPEN', note: `${streak} failures in a row, skipped for 30 min` });
}

export const isOpen = (name: string): boolean => {
  const until = clientHealth(name).openUntil;
  return until !== null && until > now();
};

/**
 * The order to try clients in: the recipe's order, but clients whose circuit is open go last (they are only tried
 * when everything else failed), and a client that failed in the last 30 min goes behind one that worked.
 */
export function orderClients<T>(clients: T[], nameOf: (c: T) => string): T[] {
  const rank = (c: T) => {
    const name = nameOf(c);
    if (isOpen(name)) return 2;
    // failed recently: behind the others; after the breaker window it gets its recipe place back (a fresh probe)
    const h = clientHealth(name);
    return h.streak > 0 && h.lastFail !== null && now() - h.lastFail < BREAKER_OPEN_MS ? 1 : 0;
  };
  return clients.map((c, i) => ({ c, i, r: rank(c) })).sort((a, b) => a.r - b.r || a.i - b.i).map((x) => x.c);
}

export function resetHealth(): void {
  store.set(HEALTH_KEY, '{}');
  store.set(DIAG_KEY, '[]');
  changed();
}

/** Plain-text report for "Copy report" (no personal data: client names, error codes, times, versions). */
export function healthReport(extra: Record<string, unknown> = {}): string {
  return JSON.stringify(
    { app: appVersion, at: new Date(now()).toISOString(), ...extra, clients: allHealth(), events: events().slice(-50) },
    null,
    1,
  );
}
