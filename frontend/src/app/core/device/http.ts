// HTTP for the on-device YouTube Music engine. Three transports:
// - native (Capacitor app): CapacitorHttp, i.e. the phone's own network stack (no CORS, the user's own IP);
// - browser (local development): same-origin /__yt/... paths that the Angular dev server proxies (proxy.conf.mjs);
// - node (tests): plain fetch to the real URL.
// The transport is picked automatically (selectTransport) and can be replaced with setTransport().
import { countBytes } from '../data-use';
import { Capacitor, CapacitorHttp } from '@capacitor/core';

export interface DeviceRequest {
  method?: 'GET' | 'POST';
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface DeviceResponse {
  status: number;
  /** lower-case header names */
  headers: Record<string, string>;
  json<T = any>(): Promise<T>;
  text(): Promise<string>;
}

export interface Transport {
  name: 'native' | 'browser' | 'node';
  request(url: string, init: DeviceRequest): Promise<DeviceResponse>;
  /** URL the <audio> element should load for a googlevideo URL (browser: the dev proxy path). */
  mediaUrl(url: string): string;
}

/** Errors of the device engine. code: BLOCKED | NOT_FOUND | UNAVAILABLE | LIVE | UPSTREAM | OFFLINE | BAD_REQUEST */
export class DeviceError extends Error {
  constructor(public code: string, message: string, public status = 502) {
    super(message);
    this.name = 'DeviceError';
  }
}

// ---------- helpers ----------
const lowerKeys = (h: Record<string, any> = {}): Record<string, string> =>
  Object.fromEntries(Object.entries(h).map(([k, v]) => [k.toLowerCase(), Array.isArray(v) ? v.join(', ') : String(v)]));

const fetchHeaders = (h: Headers): Record<string, string> => {
  const out: Record<string, string> = {};
  h.forEach((v, k) => (out[k.toLowerCase()] = v));
  return out;
};

const fromFetch = (res: Response): DeviceResponse => {
  let body: Promise<string> | null = null;
  const text = () => (body ??= res.text());
  return { status: res.status, headers: fetchHeaders(res.headers), text, json: async () => JSON.parse(await text()) };
};

/** One signal that aborts on the caller's signal or after timeoutMs. */
function withTimeout(signal: AbortSignal | undefined, timeoutMs: number): { signal: AbortSignal; done: () => void; timedOut: () => boolean } {
  const ctrl = new AbortController();
  let expired = false;
  const timer = setTimeout(() => {
    expired = true;
    ctrl.abort();
  }, timeoutMs);
  const onAbort = () => ctrl.abort();
  if (signal?.aborted) ctrl.abort();
  else signal?.addEventListener('abort', onAbort, { once: true });
  return {
    signal: ctrl.signal,
    timedOut: () => expired,
    done: () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    },
  };
}

const abortError = () => Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' });

async function viaFetch(url: string, init: DeviceRequest, headers: Record<string, string>): Promise<DeviceResponse> {
  const t = withTimeout(init.signal, init.timeoutMs ?? 15000);
  try {
    const res = await fetch(url, { method: init.method || 'GET', headers, body: init.body, signal: t.signal, redirect: 'follow' });
    const out = fromFetch(res);
    await out.text(); // read inside the timeout window
    return out;
  } catch (e) {
    if (init.signal?.aborted) throw abortError();
    if (t.timedOut()) throw new DeviceError('UPSTREAM', 'YouTube did not answer in time', 504);
    throw new DeviceError('OFFLINE', `Network request failed (${(e as Error)?.message || 'fetch'})`, 0);
  } finally {
    t.done();
  }
}

// ---------- transports ----------
export const nodeTransport: Transport = {
  name: 'node',
  request: (url, init) => viaFetch(url, init, init.headers || {}),
  mediaUrl: (url) => url,
};

/** Where the browser transport sends /__yt/… requests: '' = the dev server itself (proxy.conf.mjs), or the
 *  Marrow bridge on this computer ('http://127.0.0.1:47171', frontend/bridge). Set by YtMusicApi's probe. */
let proxyBase = '';
export const setProxyBase = (base: string): void => {
  proxyBase = base;
};

/** Real YouTube URL -> proxy path (null when the host isn't proxied). */
export function proxyPath(url: string): string | null {
  const m = /^https:\/\/([^/]+)(\/.*)?$/.exec(url);
  if (!m) return null;
  const [, host, rest = '/'] = m;
  if (host === 'music.youtube.com') return `${proxyBase}/__yt/music${rest}`;
  if (host === 'www.youtube.com') return `${proxyBase}/__yt/www${rest}`;
  if (/^[a-z0-9.-]+\.googlevideo\.com$/i.test(host)) return `${proxyBase}/__yt/gv/${host}${rest}`;
  return null;
}

// Browsers silently drop User-Agent / Referer / Origin set on fetch: the dev proxy applies X-Yt-User-Agent instead.
const FORBIDDEN = new Set(['user-agent', 'referer', 'origin', 'cookie']);

export const browserTransport: Transport = {
  name: 'browser',
  request: (url, init) => {
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(init.headers || {})) {
      if (k.toLowerCase() === 'user-agent') headers['X-Yt-User-Agent'] = v;
      else if (!FORBIDDEN.has(k.toLowerCase())) headers[k] = v;
    }
    // Local development only: every call shares the dev server's few browser connections (Chrome: 6 per host) with
    // the audio stream, so queueing counts against the timeout. Give it twice the phone's 15 s.
    return viaFetch(proxyPath(url) ?? url, { ...init, timeoutMs: Math.max(init.timeoutMs ?? 0, 30000) }, headers);
  },
  mediaUrl: (url) => proxyPath(url) ?? url,
};

export const nativeTransport: Transport = {
  name: 'native',
  async request(url, init) {
    if (init.signal?.aborted) throw abortError();
    const headers = init.headers || {};
    const isJson = Object.entries(headers).some(([k, v]) => k.toLowerCase() === 'content-type' && v.includes('json'));
    // CapacitorHttp serializes JSON bodies itself (iOS rejects a pre-serialized string for application/json)
    const data = init.body === undefined ? undefined : isJson ? JSON.parse(init.body) : init.body;
    const timeout = init.timeoutMs ?? 15000;
    const call = CapacitorHttp.request({
      url,
      method: init.method || 'GET',
      headers,
      data,
      responseType: 'text',
      connectTimeout: timeout,
      readTimeout: timeout,
      shouldEncodeUrlParams: false,
    });
    // CapacitorHttp can't be cancelled: stop waiting for it instead
    const aborted = new Promise<never>((_, reject) => init.signal?.addEventListener('abort', () => reject(abortError()), { once: true }));
    let res: Awaited<typeof call>;
    try {
      res = await Promise.race([call, aborted]);
    } catch (e) {
      if ((e as Error)?.name === 'AbortError') throw e;
      throw new DeviceError('OFFLINE', `Network request failed (${(e as Error)?.message || 'native'})`, 0);
    }
    const raw = res.data;
    const text = typeof raw === 'string' ? raw : raw == null ? '' : JSON.stringify(raw);
    // data used (Settings): the network sends these JSON answers gzipped, ~10 % of the text (measured 2026-12-14)
    countBytes('catalog', Math.round(text.length * 0.1) + 600);
    return {
      status: res.status,
      headers: lowerKeys(res.headers),
      text: async () => text,
      json: async () => (typeof raw === 'string' ? JSON.parse(raw) : raw),
    };
  },
  mediaUrl: (url) => url,
};

export function selectTransport(): Transport {
  try {
    if (Capacitor.isNativePlatform()) return nativeTransport;
  } catch {
    /* not in a Capacitor shell */
  }
  if (typeof window !== 'undefined' && typeof document !== 'undefined') return browserTransport;
  return nodeTransport;
}

let transport: Transport | null = null;
export const getTransport = (): Transport => (transport ??= selectTransport());
export const setTransport = (t: Transport | null): void => {
  transport = t;
};

export const deviceFetch = (url: string, init: DeviceRequest = {}): Promise<DeviceResponse> => getTransport().request(url, init);
export const mediaUrl = (url: string): string => getTransport().mediaUrl(url);
