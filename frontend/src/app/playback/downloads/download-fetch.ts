// Offline downloads, fetching (2026-12-05): the song's audio comes straight from the catalog's media servers to
// this device, never through Marrow's server.
//  - native app: CapacitorHttp (the phone's own network stack, no CORS, the same IP that resolved the link: the
//    links are bound to that IP and address family), same as the visualizer's analysis fetch;
//  - browser (App mode on a computer, development / admins): the same-origin /__yt/gv dev proxy or the Marrow
//    bridge on 127.0.0.1 (core/device/http.ts proxyPath), i.e. still this computer, never Django.
// Ranges of 1 MB (2 at a time): the media servers send an un-ranged download at about playback speed.
import { Capacitor, CapacitorHttp } from '@capacitor/core';

export const CHUNK = 1024 * 1024;
const PARALLEL = 2;

export interface RangeResult {
  status: number;
  total: number;
  bytes: ArrayBuffer;
}

export type RangeGetter = (url: string, from: number, to: number, signal: AbortSignal) => Promise<RangeResult>;

/** HTTP error of a range request (403 = the link expired / was refused: resolve a fresh one). */
export class DownloadHttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
    this.name = 'DownloadHttpError';
  }
}

const aborted = () => Object.assign(new Error('aborted'), { name: 'AbortError' });

const isNative = () => {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
};

/** base64 → bytes (CapacitorHttp hands binary bodies over as base64 on Android). */
export async function fromBase64(b64: string): Promise<ArrayBuffer> {
  try {
    const res = await fetch(`data:application/octet-stream;base64,${b64}`);
    return await res.arrayBuffer();
  } catch {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out.buffer;
  }
}

const totalOf = (header: string | null | undefined) => Number(/\/(\d+)/.exec(header || '')?.[1] || 0);

/** One range on the native app (CapacitorHttp). `http` can be replaced in tests. */
export const nativeRange = (http: Pick<typeof CapacitorHttp, 'request'> = CapacitorHttp): RangeGetter => async (url, from, to, signal) => {
  if (signal.aborted) throw aborted();
  const res = await http.request({ url, method: 'GET', headers: { Range: `bytes=${from}-${to}` }, responseType: 'arraybuffer', connectTimeout: 15000, readTimeout: 30000 });
  if (signal.aborted) throw aborted();
  if (res.status >= 400) throw new DownloadHttpError(res.status, `download failed (${res.status})`);
  const header = Object.entries(res.headers || {}).find(([k]) => k.toLowerCase() === 'content-range')?.[1] as string | undefined;
  const raw = res.data as unknown;
  const bytes = raw instanceof ArrayBuffer ? raw : ArrayBuffer.isView(raw) ? (raw.buffer as ArrayBuffer).slice(raw.byteOffset, raw.byteOffset + raw.byteLength) : await fromBase64(String(raw ?? ''));
  return { status: res.status, total: totalOf(header), bytes };
};

/** One range in a browser (fetch, same-origin proxy). */
export const browserRange: RangeGetter = async (url, from, to, signal) => {
  const res = await fetch(url, { signal, credentials: 'omit', cache: 'no-store', headers: { Range: `bytes=${from}-${to}` } });
  if (!res.ok) throw new DownloadHttpError(res.status, `download failed (${res.status})`);
  const total = totalOf(res.headers.get('content-range')) || (res.status === 200 ? Number(res.headers.get('content-length') || 0) : 0);
  return { status: res.status, total, bytes: await res.arrayBuffer() };
};

/** The range getter for a URL on this platform. */
export const rangeFor = (url: string): RangeGetter => {
  const native = isNative() && /^https?:/i.test(url) && new URL(url, location.href).origin !== location.origin;
  return native ? nativeRange() : browserRange;
};

/**
 * Download bytes [from, total) of a URL into `parts` (index = chunk number), reporting progress.
 * `parts` survives a failure, so the caller can continue with a fresh link from where it stopped.
 * Returns the total size.
 */
export async function downloadRanges(
  url: string,
  parts: (ArrayBuffer | undefined)[],
  knownTotal: number,
  signal: AbortSignal,
  onProgress: (received: number, total: number) => void,
  get: RangeGetter = rangeFor(url),
): Promise<number> {
  let total = knownTotal;
  const received = () => parts.reduce((n, p) => n + (p?.byteLength || 0), 0);
  if (!total || !parts[0]) {
    const first = await get(url, 0, CHUNK - 1, signal);
    // an empty answer is never a song (seen once from the media servers): treat it like a dead link
    if (!first.bytes.byteLength) throw new DownloadHttpError(410, 'empty answer');
    if (first.status === 200) {
      // the server ignored the range: that was the whole file
      parts.length = 0;
      parts[0] = first.bytes;
      onProgress(first.bytes.byteLength, first.bytes.byteLength);
      return first.bytes.byteLength;
    }
    total = first.total || total;
    parts[0] = first.bytes;
    if (!total) {
      // no size anywhere: range after range until one comes back short
      let i = 1;
      while (parts[i - 1]!.byteLength === CHUNK) {
        if (signal.aborted) throw aborted();
        const part = await get(url, i * CHUNK, (i + 1) * CHUNK - 1, signal).catch((e) => {
          if (e?.name === 'AbortError' || (e?.status && e.status !== 416)) throw e;
          return { bytes: new ArrayBuffer(0), status: 416, total: 0 }; // past the end
        });
        parts[i++] = part.bytes;
        onProgress(received(), 0);
      }
      return received();
    }
  }
  const count = Math.ceil(total / CHUNK);
  const todo: number[] = [];
  for (let i = 0; i < count; i++) if (!parts[i]) todo.push(i);
  onProgress(received(), total);
  let failed = false; // one range failed: the other worker stops too (no late writes into `parts`)
  const worker = async () => {
    for (let i = todo.shift(); i !== undefined && !failed; i = todo.shift()) {
      if (signal.aborted) throw aborted();
      const from = i * CHUNK;
      const to = Math.min(total, from + CHUNK) - 1;
      const part = await get(url, from, to, signal).catch((e) => {
        failed = true;
        throw e;
      });
      if (failed) return;
      if (part.bytes.byteLength < to - from + 1) {
        failed = true;
        throw new DownloadHttpError(410, 'short answer');
      }
      parts[i] = part.bytes.byteLength > to - from + 1 ? part.bytes.slice(0, to - from + 1) : part.bytes;
      onProgress(received(), total);
    }
  };
  await Promise.all(Array.from({ length: Math.min(PARALLEL, todo.length || 1) }, worker));
  if (received() < total) throw new DownloadHttpError(0, 'download came back short');
  return total;
}

/** A small cover picture for offline use (null when it can't be fetched: the page then shows the skeleton). */
export async function fetchCover(url: string, signal: AbortSignal): Promise<Blob | null> {
  if (!url || !/^https?:|^\//.test(url)) return null;
  try {
    const href = new URL(url, location.href).href;
    if (isNative() && new URL(href).origin !== location.origin) {
      const res = await CapacitorHttp.request({ url: href, method: 'GET', responseType: 'arraybuffer', connectTimeout: 10000, readTimeout: 15000 });
      if (res.status >= 400) return null;
      const type = (Object.entries(res.headers || {}).find(([k]) => k.toLowerCase() === 'content-type')?.[1] as string) || 'image/jpeg';
      const raw = res.data as unknown;
      const bytes = raw instanceof ArrayBuffer ? raw : await fromBase64(String(raw ?? ''));
      return bytes.byteLength && bytes.byteLength < 400_000 ? new Blob([bytes], { type }) : null;
    }
    const res = await fetch(href, { signal, mode: 'cors', credentials: 'omit', cache: 'force-cache' });
    if (!res.ok) throw new Error(`cover ${res.status}`);
    const blob = await res.blob();
    return blob.size && blob.size < 400_000 ? blob : null;
  } catch (e: any) {
    if (signal.aborted) return null;
    console.info('[downloads] cover not stored:', e?.message || e);
    return null;
  }
}

/** The cover: the small size first, then the size already shown on screen (often in the HTTP cache), once more
 *  after a pause (image hosts answer 429 to bursts). */
export async function fetchCoverAny(urls: string[], signal: AbortSignal): Promise<Blob | null> {
  const list = [...new Set(urls.filter(Boolean))];
  for (let round = 0; round < 2; round++) {
    for (const url of list) {
      const blob = await fetchCover(url, signal);
      if (blob || signal.aborted) return blob;
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
  return null;
}
