// Remote recipe: the free equivalent of SimpMusic's remote registries. marrow-recipe.json in the repo root is served
// by raw.githubusercontent.com (free static hosting, CORS *, ETags); the app fetches it at launch and every 6 h,
// validates it, applies it with setRecipe(), and caches the last good copy in localStorage. Any error → keep the
// cached copy, or the built-in DEFAULT_RECIPE. The Fly backend is never involved.
// Framework-free (tested in Node by test/resilience.mjs).
import { ClientRecipe, DEFAULT_RECIPE, RecipePatch, resetRecipe, setRecipe } from './clients';
import { deviceStore, logEvent, now } from './health';
import { getTransport, nativeTransport } from './http';

export const REFRESH_MS = 6 * 3600 * 1000;
/** A launch within this long of the last fetch skips the launch fetch (data use, 2026-12-14). */
const FRESH_MS = 3600 * 1000;
const CACHE_KEY = 'marrowRecipeLS';

/** What marrow-recipe.json may hold (schema 1). Everything except "schema" is optional. */
export interface RemoteRecipeFile {
  schema: 1;
  updated?: string;
  /** apps older than this show a persistent "please update" banner */
  minAppVersion?: string;
  /** true: stop resolving audio on every phone (with "message") until it is turned off again */
  killSwitch?: boolean;
  message?: string;
  catalog?: ClientRecipe;
  /** player clients, tried in this order; the first is also used for captions */
  playerClients?: ClientRecipe[];
  hl?: string;
  gl?: string;
  visitorUrl?: string;
  visitorTtlS?: number;
  requestTimeoutMs?: number;
}

export interface RemoteMeta {
  /** where the recipe in use came from */
  source: 'default' | 'cache' | 'remote';
  updated: string | null;
  minAppVersion: string | null;
  message: string | null;
  killSwitch: boolean;
  fetchedAt: number | null;
  lastError: string | null;
}

// ---------- validation ----------
const YT_BASE = /^https:\/\/(music|www)\.youtube\.com\/youtubei\/v1\/$/;
const YT_PAGE = /^https:\/\/(music|www)\.youtube\.com(\/.*)?$/;
const SEMVER = /^v?\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;
const isStr = (v: unknown, max = 400): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;

function checkClient(c: any, where: string, errors: string[]): void {
  if (!c || typeof c !== 'object' || Array.isArray(c)) return void errors.push(`${where}: not an object`);
  const ctx = c.context;
  if (!ctx || typeof ctx !== 'object' || Array.isArray(ctx)) errors.push(`${where}.context: not an object`);
  else {
    if (!isStr(ctx.clientName, 40) || !/^[A-Z0-9_]+$/.test(ctx.clientName)) errors.push(`${where}.context.clientName: bad`);
    if (!isStr(ctx.clientVersion, 40) || !/^[0-9][0-9.]*$/.test(ctx.clientVersion)) errors.push(`${where}.context.clientVersion: bad`);
    for (const [k, v] of Object.entries(ctx)) if (!isStr(v)) errors.push(`${where}.context.${k}: must be a non-empty string`);
  }
  if (!Number.isInteger(c.xClientName) || c.xClientName < 1 || c.xClientName > 1000) errors.push(`${where}.xClientName: bad`);
  if (!isStr(c.userAgent)) errors.push(`${where}.userAgent: bad`);
  // the recipe decides where requests go: only YouTube's own API hosts (the dev proxy only knows these two)
  if (!isStr(c.base) || !YT_BASE.test(c.base)) errors.push(`${where}.base: must be https://(music|www).youtube.com/youtubei/v1/`);
  for (const k of ['origin', 'referer']) if (c[k] !== null && !(isStr(c[k]) && YT_PAGE.test(c[k]))) errors.push(`${where}.${k}: null or a youtube.com URL`);
  if (typeof c.withGl !== 'boolean') errors.push(`${where}.withGl: boolean`);
}

/** Validate a parsed marrow-recipe.json. Returns the setRecipe patch + meta, or throws Error("invalid recipe: …"). */
export function validateRecipe(raw: unknown): { patch: RecipePatch; meta: Pick<RemoteMeta, 'updated' | 'minAppVersion' | 'message' | 'killSwitch'> } {
  const errors: string[] = [];
  const r = raw as any;
  if (!r || typeof r !== 'object' || Array.isArray(r)) throw new Error('invalid recipe: not a JSON object');
  if (r.schema !== 1) throw new Error(`invalid recipe: unknown schema ${JSON.stringify(r.schema)}`);
  const patch: RecipePatch = {};
  if (r.catalog !== undefined) {
    checkClient(r.catalog, 'catalog', errors);
    patch.catalog = r.catalog;
  }
  if (r.playerClients !== undefined) {
    if (!Array.isArray(r.playerClients) || r.playerClients.length < 1 || r.playerClients.length > 8) errors.push('playerClients: 1 to 8 clients');
    else {
      r.playerClients.forEach((c: any, i: number) => checkClient(c, `playerClients[${i}]`, errors));
      const names = r.playerClients.map((c: any) => c?.context?.clientName);
      if (new Set(names).size !== names.length) errors.push('playerClients: duplicate clientName');
      patch.playerClients = r.playerClients;
      patch.player = r.playerClients[0];
    }
  }
  if (r.hl !== undefined) (isStr(r.hl, 10) && /^[a-zA-Z-]+$/.test(r.hl) ? (patch.hl = r.hl) : errors.push('hl: bad'));
  if (r.gl !== undefined) (isStr(r.gl, 3) && /^[A-Z]{2}$/.test(r.gl) ? (patch.gl = r.gl) : errors.push('gl: two capital letters'));
  if (r.visitorUrl !== undefined) (isStr(r.visitorUrl) && YT_PAGE.test(r.visitorUrl) ? (patch.visitorUrl = r.visitorUrl) : errors.push('visitorUrl: a youtube.com URL'));
  if (r.visitorTtlS !== undefined) (Number.isInteger(r.visitorTtlS) && r.visitorTtlS >= 60 && r.visitorTtlS <= 86400 ? (patch.visitorTtlS = r.visitorTtlS) : errors.push('visitorTtlS: 60..86400'));
  if (r.requestTimeoutMs !== undefined) (Number.isInteger(r.requestTimeoutMs) && r.requestTimeoutMs >= 3000 && r.requestTimeoutMs <= 60000 ? (patch.requestTimeoutMs = r.requestTimeoutMs) : errors.push('requestTimeoutMs: 3000..60000'));
  if (r.minAppVersion !== undefined && r.minAppVersion !== null && !(isStr(r.minAppVersion, 40) && SEMVER.test(r.minAppVersion))) errors.push('minAppVersion: semver like 1.4.0');
  if (r.killSwitch !== undefined && typeof r.killSwitch !== 'boolean') errors.push('killSwitch: boolean');
  if (r.message !== undefined && r.message !== null && typeof r.message !== 'string') errors.push('message: string');
  if (errors.length) throw new Error(`invalid recipe: ${errors.slice(0, 5).join('; ')}`);
  const message = typeof r.message === 'string' && r.message.trim() ? r.message.trim().slice(0, 300) : null;
  const killSwitch = r.killSwitch === true;
  patch.playbackDisabled = killSwitch ? message || 'Playback is paused for a moment. Check back soon.' : null;
  return { patch, meta: { updated: isStr(r.updated, 40) ? r.updated : null, minAppVersion: r.minAppVersion || null, message, killSwitch } };
}

// ---------- fetching ----------
export interface RecipeFetchResult {
  status: number;
  etag: string | null;
  text: string;
}
export type RecipeFetcher = (url: string, etag: string | null) => Promise<RecipeFetchResult>;

/**
 * Native app (CapacitorHttp) and Node: a conditional GET with If-None-Match (raw.githubusercontent answers 304).
 * Browser: raw.githubusercontent refuses the CORS preflight a custom If-None-Match would need, so the browser's own
 * HTTP cache revalidates with the ETag instead (cache: 'no-cache').
 */
export const defaultFetcher: RecipeFetcher = async (url, etag) => {
  const t = getTransport();
  if (t.name === 'browser') {
    const res = await fetch(url, { cache: 'no-cache' });
    return { status: res.status, etag: res.headers.get('etag'), text: await res.text() };
  }
  const res = await (t.name === 'native' ? nativeTransport : t).request(url, {
    headers: etag ? { 'If-None-Match': etag, Accept: 'application/json' } : { Accept: 'application/json' },
    timeoutMs: 15000,
  });
  return { status: res.status, etag: res.headers['etag'] ?? null, text: res.status === 304 ? '' : await res.text() };
};

interface Cached {
  text: string;
  etag: string | null;
  fetchedAt: number;
}

const readCache = (): Cached | null => {
  try {
    const c = JSON.parse(deviceStore.get(CACHE_KEY) || 'null');
    return c && typeof c.text === 'string' ? c : null;
  } catch {
    return null;
  }
};

export class RemoteRecipe {
  private meta: RemoteMeta = { source: 'default', updated: null, minAppVersion: null, message: null, killSwitch: false, fetchedAt: null, lastError: null };
  private appliedText: string | null = null;
  private timer: any = null;
  private readonly listeners = new Set<(m: RemoteMeta) => void>();

  constructor(readonly url: string, private readonly fetcher: RecipeFetcher = defaultFetcher) {}

  status = (): RemoteMeta => ({ ...this.meta });
  onChange(fn: (m: RemoteMeta) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  private emit() {
    this.listeners.forEach((fn) => fn(this.status()));
  }

  /** Apply a recipe text (validated). Unchanged text is not re-applied (that would drop the visitorData id). */
  private apply(text: string, source: 'cache' | 'remote'): void {
    const { patch, meta } = validateRecipe(JSON.parse(text));
    if (text !== this.appliedText) {
      resetRecipe();
      setRecipe(patch);
      this.appliedText = text;
    }
    this.meta = { ...this.meta, ...meta, source };
  }

  /** Launch: the cached copy first (works offline), then a fetch; then every 6 h. */
  async start(): Promise<RemoteMeta> {
    const cached = readCache();
    if (cached) {
      try {
        this.apply(cached.text, 'cache');
        this.meta.fetchedAt = cached.fetchedAt;
      } catch (e: any) {
        this.fallBack(`cache: ${e.message}`);
      }
    }
    this.emit();
    if (!this.url) return this.status();
    // fetched less than an hour ago (an app reopened soon): the cached copy is fresh enough, the timer checks later
    if (!(cached && Date.now() - (cached.fetchedAt || 0) < FRESH_MS && Date.now() >= (cached.fetchedAt || 0))) await this.refresh();
    this.timer ??= setInterval(() => this.refresh(), REFRESH_MS);
    return this.status();
  }

  stop(): void {
    clearInterval(this.timer);
    this.timer = null;
  }

  /** Fetch now. Errors never throw: they keep the recipe in use and are logged on the device. */
  async refresh(): Promise<RemoteMeta> {
    if (!this.url) return this.status();
    const cached = readCache();
    try {
      const res = await this.fetcher(this.url, cached?.etag ?? null);
      if (res.status === 304 && cached) {
        deviceStore.set(CACHE_KEY, JSON.stringify({ ...cached, fetchedAt: now() }));
        this.meta = { ...this.meta, fetchedAt: now(), lastError: null };
      } else if (res.status === 200) {
        this.apply(res.text, 'remote'); // throws on invalid JSON / schema: the cache keeps the last good copy
        deviceStore.set(CACHE_KEY, JSON.stringify({ text: res.text, etag: res.etag, fetchedAt: now() } satisfies Cached));
        this.meta = { ...this.meta, fetchedAt: now(), lastError: null };
      } else {
        throw new Error(`HTTP ${res.status}`);
      }
    } catch (e: any) {
      const msg = String(e?.message || e).slice(0, 160);
      this.meta = { ...this.meta, lastError: msg };
      logEvent({ kind: 'recipe', code: msg.startsWith('invalid recipe') ? 'INVALID' : /^HTTP/.test(msg) ? 'HTTP' : 'FETCH', note: msg });
      if (!this.appliedText) this.fallBack(msg);
    }
    this.emit();
    return this.status();
  }

  private fallBack(reason: string) {
    resetRecipe(); // DEFAULT_RECIPE
    this.appliedText = null;
    this.meta = { ...this.meta, source: 'default', updated: null, minAppVersion: null, message: null, killSwitch: false, lastError: reason };
  }
}

/** The built-in recipe as a marrow-recipe.json body (keeps the repo file and clients.ts easy to compare). */
export const defaultRecipeFile = (): RemoteRecipeFile => ({
  schema: 1,
  catalog: DEFAULT_RECIPE.catalog,
  playerClients: DEFAULT_RECIPE.playerClients,
  hl: DEFAULT_RECIPE.hl,
  gl: DEFAULT_RECIPE.gl,
  visitorUrl: DEFAULT_RECIPE.visitorUrl,
  visitorTtlS: DEFAULT_RECIPE.visitorTtlS,
  requestTimeoutMs: DEFAULT_RECIPE.requestTimeoutMs,
});
