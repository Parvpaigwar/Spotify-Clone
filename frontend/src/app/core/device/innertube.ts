// InnerTube client on the device (port of backend/providers/youtube/innertube.py).
// Every request is a POST to <base>/youtubei/v1/<endpoint> with a context.client block naming the official app we
// claim to be. No developer key. Anonymous requests carry a visitorData id from music.youtube.com/sw.js_data,
// fetched once (single-flight): continuation tokens are bound to it. Signed-in requests (SAPISIDHASH) are not ported.
import { ClientRecipe, onRecipeChange, recipe } from './clients';
import { DeviceError, deviceFetch } from './http';

/** Depth-first search for the first string that looks like visitorData (sw.js_data's layout is undocumented). */
export function findVisitorData(node: unknown): string | null {
  if (typeof node === 'string') return node.startsWith('Cg') && node.length > 15 && !node.includes(' ') ? node : null;
  if (Array.isArray(node)) {
    for (const x of node) {
      const v = findVisitorData(x);
      if (v) return v;
    }
  } else if (node && typeof node === 'object') {
    for (const x of Object.values(node)) {
      const v = findVisitorData(x);
      if (v) return v;
    }
  }
  return null;
}

export function visitorFromSwJs(text: string): string | null {
  const body = text.startsWith(")]}'") ? text.slice(4) : text;
  try {
    return findVisitorData(JSON.parse(body));
  } catch {
    return /"(Cg[A-Za-z0-9_\-%]{10,})"/.exec(body)?.[1] ?? null;
  }
}

/** Stored anonymous ids, one per Marrow account on this device (localStorage `marrowVisitorLS`):
 *  {scope: {value, at}}. Scope = 'u<id>' (logged in) / 'guest'. */
const VISITOR_LS = 'marrowVisitorLS';
/** How long one listener keeps the same visitor id. SimpMusic stores its id for good (DataStore); a long-lived id is
 *  what lets YouTube Music's Home feed learn what this listener plays (the /player and /next calls carry it). */
const PERSONAL_VISITOR_MS = 30 * 24 * 3600 * 1000;
const MAX_SCOPES = 12;

type StoredVisitors = Record<string, { value: string; at: number }>;
const readVisitors = (): StoredVisitors => {
  try {
    return JSON.parse(globalThis.localStorage?.getItem(VISITOR_LS) || '{}') || {};
  } catch {
    return {};
  }
};
const writeVisitors = (all: StoredVisitors) => {
  try {
    const kept = Object.entries(all).sort((a, b) => b[1].at - a[1].at).slice(0, MAX_SCOPES);
    globalThis.localStorage?.setItem(VISITOR_LS, JSON.stringify(Object.fromEntries(kept)));
  } catch {
    // no storage (Node tests, private mode): the id lives in memory only
  }
};

export class InnerTube {
  private visitor: { value: string; until: number } | null = null;
  private visitorPending: Promise<string | null> | null = null;
  /** Whose visitor id requests carry (setScope). null = not personal: the old behaviour, an in-memory id refreshed
   *  every recipe.visitorTtlS (Node tests, the YouTube watch). */
  private scope: string | null = null;

  constructor() {
    onRecipeChange(() => this.resetVisitor());
  }

  // ---------- anonymous visitor id ----------
  visitorData(): Promise<string | null> {
    if (this.visitor && this.visitor.until > Date.now()) return Promise.resolve(this.visitor.value);
    if (this.scope) {
      const stored = readVisitors()[this.scope];
      if (stored && stored.at + PERSONAL_VISITOR_MS > Date.now()) {
        this.visitor = { value: stored.value, until: stored.at + PERSONAL_VISITOR_MS };
        return Promise.resolve(stored.value);
      }
    }
    // parallel first requests must share one id, not each fetch their own
    return (this.visitorPending ??= this.fetchVisitorData().finally(() => (this.visitorPending = null)));
  }

  /** Switch to another listener's id (a login / logout on this device). Returns true when it changed, so callers
   *  drop cached answers (continuation tokens are bound to the id). Nothing about the account is sent anywhere:
   *  the scope only picks which stored anonymous id to use. */
  setScope(scope: string): boolean {
    if (scope === this.scope) return false;
    this.scope = scope;
    this.visitor = null;
    this.visitorPending = null;
    return true;
  }

  /** The scope requests run under (tests / diagnostics). */
  get visitorScope(): string | null {
    return this.scope;
  }

  resetVisitor(): void {
    this.visitor = null; // a stored per-listener id is read again on the next request (kept across recipe updates)
  }

  private async fetchVisitorData(): Promise<string | null> {
    const r = recipe();
    const scope = this.scope;
    let vd: string | null = null;
    try {
      const res = await deviceFetch(r.visitorUrl, { headers: { 'User-Agent': r.catalog.userAgent }, timeoutMs: r.requestTimeoutMs });
      if (res.status < 400) vd = visitorFromSwJs(await res.text());
    } catch {
      vd = null; // requests still work without it, just less reliably
    }
    if (scope !== this.scope) return vd; // the listener changed meanwhile: this id is nobody's to keep
    if (vd && scope) {
      const at = Date.now();
      writeVisitors({ ...readVisitors(), [scope]: { value: vd, at } });
      this.visitor = { value: vd, until: at + PERSONAL_VISITOR_MS };
    } else if (vd) this.visitor = { value: vd, until: Date.now() + r.visitorTtlS * 1000 };
    return vd;
  }

  // ---------- request building ----------
  headers(client: ClientRecipe, visitor: string | null): Record<string, string> {
    const h: Record<string, string> = {
      'Content-Type': 'application/json',
      'User-Agent': client.userAgent,
      'X-YouTube-Client-Name': String(client.xClientName),
      'X-YouTube-Client-Version': client.context['clientVersion'],
    };
    if (client.origin) {
      h['X-Goog-Api-Format-Version'] = '1';
      h['X-Goog-Authuser'] = '0';
      h['X-Origin'] = client.origin;
    }
    if (client.referer) h['Referer'] = client.referer;
    if (visitor) h['X-Goog-Visitor-Id'] = visitor;
    return h;
  }

  context(client: ClientRecipe, visitor: string | null): { client: Record<string, string> } {
    const r = recipe();
    const c: Record<string, string> = { ...client.context, hl: r.hl };
    if (client.withGl) c['gl'] = r.gl;
    if (visitor) c['visitorData'] = visitor;
    return { client: c };
  }

  async post(endpoint: string, body: Record<string, unknown>, params: Record<string, string> = {}, client = recipe().catalog, signal?: AbortSignal): Promise<any> {
    const visitor = await this.visitorData();
    const payload = { context: this.context(client, visitor), ...body };
    const q = new URLSearchParams({ prettyPrint: 'false', ...params });
    const res = await deviceFetch(`${client.base}${endpoint}?${q}`, {
      method: 'POST',
      headers: this.headers(client, visitor),
      body: JSON.stringify(payload),
      signal,
      timeoutMs: recipe().requestTimeoutMs,
    });
    if (res.status === 403 || res.status === 429) throw new DeviceError('BLOCKED', `YouTube answered ${res.status}`, 503);
    if (res.status === 404) throw new DeviceError('NOT_FOUND', 'YouTube Music has no such page', 404);
    if (res.status >= 400) throw new DeviceError('UPSTREAM', `YouTube answered ${res.status} (${endpoint})`, 502);
    try {
      return await res.json();
    } catch {
      throw new DeviceError('UPSTREAM', 'YouTube sent something that is not JSON', 502);
    }
  }

  // ---------- endpoint helpers ----------
  search(query: string, params?: string | null, signal?: AbortSignal) {
    return this.post('search', { query, ...(params ? { params } : {}) }, {}, undefined, signal);
  }

  searchContinuation(token: string, signal?: AbortSignal) {
    return this.post('search', {}, { continuation: token, ctoken: token, type: 'next' }, undefined, signal);
  }

  browse(browseId: string, params?: string | null) {
    return this.post('browse', { browseId, ...(params ? { params } : {}) });
  }

  browseContinuation(token: string) {
    return this.post('browse', {}, { continuation: token, ctoken: token, type: 'next' });
  }

  next(videoId?: string | null, playlistId?: string | null, continuation?: string | null) {
    const body: Record<string, unknown> = { enablePersistentPlaylistPanel: true, isAudioOnly: true, tunerSettingValue: 'AUTOMIX_SETTING_NORMAL' };
    if (videoId) body['videoId'] = videoId;
    if (playlistId) body['playlistId'] = playlistId;
    if (continuation) body['continuation'] = continuation;
    return this.post('next', body);
  }

  suggestions(text: string, signal?: AbortSignal) {
    return this.post('music/get_search_suggestions', { input: text }, {}, undefined, signal);
  }

  /** /player with a player client (default: the recipe's primary, VISIONOS): direct audio URLs, captions. */
  player(videoId: string, client: ClientRecipe = recipe().player) {
    return this.post('player', { videoId, contentCheckOk: true, racyCheckOk: true }, {}, client);
  }
}
