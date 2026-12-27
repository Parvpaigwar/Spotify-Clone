// Same-origin playback of a cross-origin audio URL through a MediaSource (native app: every catalog song, and any
// song while the equalizer is on).
//
// Why: googlevideo answers CORS only for YouTube's own origins (core/audio-route.ts has the evidence), so a direct
// URL on <audio> can't go through Web Audio in the app (it would play as silence). Here the bytes are fetched
// apart from the element (CapacitorHttp in the app: the phone's own network, no CORS; fetch() in a browser for
// tests) and appended to a MediaSource; the element plays its blob: URL, which is same-origin and may be routed.
// Pure web code: reaches phones with an OTA bundle, no new APK.
//
// Why catalog songs go through here even with the equalizer off (start stutter, measured 2026-12-14, see Claude.md):
// a plain <audio> can only ask googlevideo for the whole file (`Range: bytes=0-`), and googlevideo paces such
// requests for many songs to ~2× playback speed, delivered in 16 KB lumps (12 MB file: 32 KB/s every time; bounded
// ranges of the same URL: 1–3 MB/s), and sometimes sends nothing for 15 s at the start of a fresh song. Bounded
// ranges are never paced, so the song is here in seconds and can't run dry.
//
// How:
//  - Ranges appended strictly in order (MSE accepts chunks cut anywhere): the first one small (128 KB ≈ 8 s of
//    audio, alone: it also tells the size) so the song starts fast, then 256 KB, 512 KB, then 1 MB; 2 in flight
//    while less than START_AHEAD_S is buffered (the next-needed range gets the bandwidth), then PREFETCH.
//  - The whole song is fetched as fast as possible (songs are 3–8 MB), so it keeps playing with the screen off even
//    if JavaScript is throttled; long episodes stop AHEAD_S seconds ahead and old parts are removed (quota).
//  - A song fetched completely is kept in memory (byteCache: a few songs, LRU), so playing it again (Back, repeat,
//    the visualizer's analysis of the same song) needs no network; prefetch() loads the next song into it once the
//    current one is complete (never while the current song is still loading).
//  - fMP4 (itag 139/140/141): the sidx box maps time → byte, so a seek outside the buffered part restarts the
//    download at the fragment that holds it. WebM (opus): sequential only (a far seek waits for the bytes).
//  - Any fetch failure (403 expired link, offline) → endOfStream('network') → the element fires 'error', so the
//    player's usual recovery (fresh link at the same second / skip) runs exactly as for a direct URL.
import { Capacitor, CapacitorHttp } from '@capacitor/core';
import { recordFailure } from '../../core/device/health';
import { carefulWithData, countBytes, dataSaverOn } from '../../core/data-use';
import { describeUrl, playLog } from '../playback-log';

const CHUNK = 1024 * 1024; // steady range size
const SIZES = [128 * 1024, 256 * 1024, 512 * 1024]; // the first ranges of a song (fast start)
const PREFETCH = 3; // ranges in flight once START_AHEAD_S is buffered (2 when careful with data: a skip wastes less)
const START_AHEAD_S = 20;
const HEDGE_MS = 2500; // a needed range that hasn't come by then is asked for twice (see hedged())
const HEDGE_BELOW_S = 4; // …only while less than this is buffered // below this much buffered: only 2 ranges in flight
const AHEAD_S = 420; // a whole song; long episodes stop this far ahead
const BEHIND_S = 30;
const CACHE_SONGS = 6;
const CACHE_BYTES = 48 * 1024 * 1024;
const CACHE_MAX_SONG = 16 * 1024 * 1024; // longer content (episodes) isn't kept
// Data use (2026-12-14, "the app eats too much internet"; the sound is never touched: same link, same bytes):
//  - read-ahead while the app is on screen and not on Wi-Fi: the song is fetched up to READ_AHEAD_S ahead of the
//    playhead (Data saver: SAVER_AHEAD_S), the rest follows while it plays (a song skipped after 30 s no longer
//    downloads its last 3 minutes); steady ranges 512 KB instead of 1 MB. Hidden app (screen off / another app) or Wi-Fi: the whole song, as before, so it
//    keeps playing even if JavaScript is throttled. Paused on screen (the song shown at launch): START_AHEAD_S only.
//  - the next song: not on Wi-Fi only its first NEXT_HEAD bytes (≈ 32 s at 128 kbps; Data saver ≈ 16 s), kept in
//    byteCache.heads; the stream starts from them at once and fetches the rest. Wi-Fi: the whole next song.
const READ_AHEAD_S = 90;
const SAVER_AHEAD_S = 45;
const CAREFUL_CHUNK = 512 * 1024; // steady range size then (less fetched past the window / wasted by a skip)
const NEXT_HEAD = 512 * 1024;
const SAVER_NEXT_HEAD = 256 * 1024;
const HEADS = 3;
// Phone fixes (2026-12-15, "the song keeps restarting in the first 30 s" on an Android 14 phone, see Claude.md):
const RANGE_RETRIES = 3; // a range that fails for a network reason (timeout, reset, 5xx, 429) is asked for again
const MAX_AHEAD_BYTES = 6 * 1024 * 1024; // never more than this ahead of the playhead (SourceBuffer quota ≈ 12 MB)
const STALL_MS = 12_000; // playing, nothing buffered and no byte arrived for this long → the stream gave up
// Next song on a phone (2026-12-27, "the next song takes 10–18 s", see Claude.md): CapacitorHttp can't be cancelled,
// so every range already asked for downloads to its end even after a skip, and the new song's first range shares
// the network with them (2–4 MB of leftovers on weak 1–2 Mbps Wi-Fi = 10–20 s). On that transport:
//  - ranges are sized to ~RANGE_TARGET_MS of the measured throughput (min MIN_RANGE, max the usual size), and only
//    ONE is in flight once START_AHEAD_S is buffered (2 below that, and while the app is hidden), so a skip leaves
//    at most a couple of seconds of download behind; the first range is SLOW_FIRST on a slow network;
//  - the next song's prefetch gives way while the playing song has little buffered, and a hedge (second copy of a
//    slow range) isn't sent while other ranges are still downloading (it would only split the network);
//  - the next song's first NEXT_HEAD bytes come early (once HEAD_AFTER_S is buffered), not after the whole read-ahead.
const RANGE_TARGET_MS = 2500;
const MIN_RANGE = 128 * 1024;
const HEAD_AFTER_S = 30;
const SLOW_BPS = 200 * 1024;
const SLOW_FIRST = 64 * 1024;

/** CapacitorHttp (the app), or a test's stand-in for it: requests can't be cancelled. */
const uncancellable = (): boolean => isNative || !!(window as any).__marrowNativeHttp;
/** Audio ranges downloading over the uncancellable transport right now (stream = any song's own stream). */
export const inflight = { stream: 0, prefetch: 0 };
/** Measured audio throughput (bytes/s, smoothed) over the uncancellable transport, bridge cost included. */
export const netRate = {
  bps: 0,
  add(bytes: number, ms: number): void {
    if (bytes < 64 * 1024 || ms <= 0) return;
    const v = (bytes * 1000) / ms;
    this.bps = this.bps ? this.bps * 0.6 + v * 0.4 : v;
  },
};
/** The playing song's stream (Prefetch gives way to it while it has little buffered). */
let playing: ByteStream | null = null;
/** A range size that downloads in ~RANGE_TARGET_MS on this network (uncancellable transport only). */
function fitSize(cap: number): number {
  if (!uncancellable() || !netRate.bps) return cap;
  const want = Math.round((netRate.bps * RANGE_TARGET_MS) / 1000 / 16384) * 16384;
  return Math.max(MIN_RANGE, Math.min(cap, want));
}

/** Native-path fallback (play-song / player recovery, see EqualizerService.streamFailed): songs whose byte stream
 *  failed in this session play from their direct link; after FALLBACK_ALL failures every song does. */
export const byteFallback = {
  songs: new Set<string>(),
  failures: 0,
  all: false,
  mark(key: string, why: string): void {
    this.songs.add(key);
    this.failures++;
    if (this.failures >= FALLBACK_ALL) this.all = true;
    playLog('path', `direct link from now on for ${this.all ? 'every song' : 'this song'} (${why})`, true);
  },
  skips(url: string): boolean {
    return this.all || this.songs.has(songKey(url));
  },
};
const FALLBACK_ALL = 2;

/** Same file, whatever link it came from (links, and their id=, change on every lookup; itag + size + the file's
 *  last-modified time don't). */
export function songKey(url: string): string {
  const q = (k: string) => new RegExp(`[?&]${k}=([^&]+)`).exec(url)?.[1] || '';
  return q('clen') && q('lmt') ? `${q('itag')}:${q('clen')}:${q('lmt')}` : url;
}

/** How to get a fresh link for the song that is starting (PlaySongService sets it): a stream whose link is refused
 *  mid-song continues from the same byte with the fresh one, without the element noticing. */
let relinker: { key: string; fresh: () => Promise<string> } | null = null;
export function setRelink(url: string, fresh: () => Promise<string>): void {
  relinker = { key: songKey(url), fresh };
}

/** Complete songs in memory (LRU) + songs being fetched right now (resolve when complete, null if not). */
export const byteCache = {
  songs: new Map<string, Uint8Array<ArrayBuffer>>(),
  loading: new Map<string, Promise<Uint8Array<ArrayBuffer> | null>>(),
  get(key: string): Uint8Array<ArrayBuffer> | null {
    const b = this.songs.get(key);
    if (!b) return null;
    this.songs.delete(key);
    this.songs.set(key, b); // most recent last
    return b;
  },
  put(key: string, bytes: Uint8Array<ArrayBuffer>): void {
    if (bytes.byteLength > CACHE_MAX_SONG) return;
    this.songs.delete(key);
    this.songs.set(key, bytes);
    let size = 0;
    for (const b of this.songs.values()) size += b.byteLength;
    for (const [k, b] of this.songs) {
      if (this.songs.size <= CACHE_SONGS && size <= CACHE_BYTES) break;
      this.songs.delete(k);
      size -= b.byteLength;
    }
  },
  /** The first bytes of songs fetched ahead (the next song, not on Wi-Fi): { bytes from 0, total size }. */
  heads: new Map<string, { bytes: Uint8Array<ArrayBuffer>; total: number }>(),
  putHead(key: string, bytes: Uint8Array<ArrayBuffer>, total: number): void {
    if (this.songs.has(key) || !total) return;
    const old = this.heads.get(key);
    if (old && old.bytes.byteLength >= bytes.byteLength) return;
    this.heads.delete(key);
    this.heads.set(key, { bytes, total });
    while (this.heads.size > HEADS) this.heads.delete(this.heads.keys().next().value!);
  },
  /** The bytes of this URL's song: cached, or the playing stream's once it completes (null = not available). */
  async whenComplete(url: string): Promise<Uint8Array<ArrayBuffer> | null> {
    const key = songKey(url);
    return this.get(key) || (await (this.loading.get(key) ?? Promise.resolve(null)));
  },
};

export interface ByteStreamInfo {
  url: string;
  /** googlevideo's id= (tests match requests to the song) */
  id: string;
  mime: string;
  bytes: number;
  appended: number;
  fetchMs: number[];
  state: string;
  seeksJumped: number;
  /** how many ranges were asked for twice (hedged()) */
  hedged?: number;
  /** the song came from byteCache (no network) */
  cached?: boolean;
  /** bytes that were fetched ahead (byteCache.heads) */
  head?: number;
  error?: string;
}

/** Can this URL be played through a MediaSource here? (type known + supported) */
export function mseTypeFor(url: string): string | null {
  const MS: any = (window as any).MediaSource || (window as any).ManagedMediaSource;
  if (!MS) return null;
  const mime = decodeURIComponent(/[?&]mime=([^&]+)/.exec(url)?.[1] || '');
  const itag = Number(/[?&]itag=(\d+)/.exec(url)?.[1] || 0);
  let type = '';
  if (mime === 'audio/mp4') type = `audio/mp4; codecs="${itag === 139 ? 'mp4a.40.5' : 'mp4a.40.2'}"`;
  else if (mime === 'audio/webm') type = 'audio/webm; codecs="opus"';
  else return null;
  return MS.isTypeSupported(type) ? type : null;
}

const isNative = (() => {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
})();

function b64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** One byte range (inclusive). Resolves { bytes, total }. */
export async function fetchRange(url: string, from: number, to: number, signal?: AbortSignal, kind: 'stream' | 'prefetch' | null = null): Promise<{ bytes: Uint8Array<ArrayBuffer>; total: number }> {
  const range = `bytes=${from}-${to}`;
  let status: number;
  let cr: string;
  let bytes: Uint8Array<ArrayBuffer>;
  // tests (test/native-playback.mjs) replace the native transport to simulate CapacitorHttp in a browser
  const sim = (window as any).__marrowNativeHttp as ((o: any) => Promise<any>) | undefined;
  if (sim || (isNative && new URL(url, location.href).origin !== location.origin)) {
    const req = { url, method: 'GET', headers: { Range: range }, responseType: 'arraybuffer' as const, connectTimeout: 15000, readTimeout: 30000 };
    const t0 = performance.now();
    if (kind) inflight[kind]++;
    let res: any;
    try {
      res = sim ? await sim(req) : await CapacitorHttp.request(req);
    } finally {
      if (kind) inflight[kind]--;
    }
    status = Number(res.status) || 0;
    if (status >= 400 || status === 0) throw Object.assign(new Error(`HTTP ${status}`), { status });
    const h = Object.entries(res.headers || {}).find(([k]) => k.toLowerCase() === 'content-range')?.[1] as any;
    cr = String(Array.isArray(h) ? h[0] : h || '');
    bytes = res.data instanceof ArrayBuffer ? new Uint8Array(res.data) : b64ToBytes(String(res.data || ''));
    countBytes('audio', bytes.byteLength); // (CapacitorHttp isn't in the WebView's resource timing)
    netRate.add(bytes.byteLength, performance.now() - t0);
  } else {
    const res = await fetch(url, { credentials: 'omit', headers: { Range: range }, signal });
    if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
    status = res.status;
    cr = res.headers.get('content-range') || '';
    bytes = new Uint8Array(await res.arrayBuffer());
  }
  let total = Number(/\/(\d+)/.exec(cr)?.[1] || 0);
  // a server / stack that ignored the Range header answers 200 with the whole file: cut out the asked part (never
  // append the whole file at the wrong place)
  if (status === 200 && !cr) {
    total = bytes.byteLength;
    if (from > 0 || bytes.byteLength > to - from + 1) bytes = bytes.slice(from, Math.min(bytes.byteLength, to + 1));
  }
  return { bytes, total };
}

/** Retry only what a second try can fix (network / server trouble), never a refusal (403 → relink) or a 404. */
const retryable = (e: any): boolean => {
  const s = Number(e?.status || 0);
  if (e?.name === 'AbortError') return false;
  return !s || s === 408 || s === 429 || s >= 500;
};

interface Segment {
  start: number; // byte offset
  end: number; // exclusive
  t0: number; // seconds
  t1: number;
}

/** Fragments listed in an fMP4 sidx box (null if none in these first bytes). */
function parseSidx(buf: Uint8Array): Segment[] | null {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let i = 0;
  while (i + 8 <= buf.length) {
    let size = dv.getUint32(i);
    const type = String.fromCharCode(buf[i + 4], buf[i + 5], buf[i + 6], buf[i + 7]);
    if (size === 1 && i + 16 <= buf.length) size = Number(dv.getBigUint64(i + 8));
    if (size < 8) return null;
    if (type === 'sidx') {
      if (i + size > buf.length) return null;
      let p = i + 8;
      const version = buf[p];
      p += 4 + 4; // version/flags + reference_ID
      const timescale = dv.getUint32(p);
      p += 4;
      let pts: number, first: number;
      if (version === 0) {
        pts = dv.getUint32(p);
        first = dv.getUint32(p + 4);
        p += 8;
      } else {
        pts = Number(dv.getBigUint64(p));
        first = Number(dv.getBigUint64(p + 8));
        p += 16;
      }
      p += 2; // reserved
      const count = dv.getUint16(p);
      p += 2;
      let offset = i + size + first;
      let t = pts / timescale;
      const out: Segment[] = [];
      for (let k = 0; k < count && p + 12 <= buf.length; k++) {
        const ref = dv.getUint32(p) & 0x7fffffff;
        const dur = dv.getUint32(p + 4) / timescale;
        out.push({ start: offset, end: offset + ref, t0: t, t1: t + dur });
        offset += ref;
        t += dur;
        p += 12;
      }
      return out.length ? out : null;
    }
    i += size;
  }
  return null;
}

/** Feeds one URL into a MediaSource for `el`. stop() detaches everything (called when the song changes). */
export class ByteStream {
  readonly objectUrl: string;
  readonly info: ByteStreamInfo;
  /** Resolves when every byte is appended (true) or the stream stopped / failed first (false). */
  readonly done: Promise<boolean>;
  private settle!: (ok: boolean) => void;
  /** Resolves when the next song may be fetched: this one is complete, or its read-ahead is full (never while the
   *  current song still needs the bandwidth). false = stopped / failed first. */
  readonly settledAhead: Promise<boolean>;
  private settleAhead!: (ok: boolean) => void;
  /** Resolves when the next song's first bytes may be fetched: HEAD_AFTER_S buffered ahead (or settledAhead). */
  readonly headReady: Promise<boolean>;
  private settleHead!: (ok: boolean) => void;
  private readonly ms: MediaSource;
  private sb: SourceBuffer | null = null;
  private stopped = false;
  private total = 0;
  private next = 0; // next byte to fetch
  private ranges = 0; // ranges asked for so far (the first ones are small)
  private generation = 0; // bumps on a jump (seek): answers for an older position are dropped
  private segments: Segment[] | null = null;
  private needReset = false; // after a jump: reset the SourceBuffer's parser before appending the new position
  private queue: { gen: number; from: number; to: number; ctrl: AbortController; p: Promise<{ bytes: Uint8Array<ArrayBuffer>; total: number }>; tries?: number; t0?: number }[] = [];
  /** wakes a pump that waits for a range a seek made useless (CapacitorHttp can't be cancelled) */
  private wake: (() => void) | null = null;
  /** bytes that didn't fit (SourceBuffer full): appended first once the playhead has moved on */
  private pending: Uint8Array<ArrayBuffer> | null = null;
  private lastProgress = performance.now();
  private stallTimer: any = null;
  /** called instead of the element error when the stream fails (EqualizerService: fall back to the direct link);
   *  true = handled */
  onFail: ((why: string, status?: number) => boolean) | null = null;
  private pumping = false;
  private readonly key: string;
  private parts: Uint8Array<ArrayBuffer>[] | null = []; // the song in order, for byteCache (null after a jump)
  private readonly onSeeking = () => this.seeking();
  private readonly onTime = () => {
    if (!this.stopped && this.bufferedAhead() >= HEAD_AFTER_S) this.settleHead(true);
    this.pump();
  };

  private relinks = 0;
  private headAppending = false;
  private firstSize = SIZES[0];

  constructor(private readonly el: HTMLMediaElement, private url: string, private readonly type: string, private readonly duration = 0) {
    const MS: any = (window as any).MediaSource || (window as any).ManagedMediaSource;
    this.ms = new MS();
    this.objectUrl = URL.createObjectURL(this.ms);
    this.key = songKey(url);
    this.info = { url: url.slice(0, 80), id: /[?&]id=([^&]+)/.exec(url)?.[1] || '', mime: type, bytes: 0, appended: 0, fetchMs: [], state: 'opening', seeksJumped: 0 };
    this.done = new Promise<boolean>((resolve) => (this.settle = resolve));
    this.settledAhead = new Promise<boolean>((resolve) => (this.settleAhead = resolve));
    this.headReady = new Promise<boolean>((resolve) => (this.settleHead = resolve));
    this.done.then((ok) => this.settleAhead(ok));
    this.settledAhead.then((ok) => this.settleHead(ok));
    if (!byteCache.songs.has(this.key)) {
      const whole = this.done.then((ok) => (ok && this.complete) || null);
      byteCache.loading.set(this.key, whole);
      whole.then(() => byteCache.loading.get(this.key) === whole && byteCache.loading.delete(this.key));
    }
    this.ms.addEventListener('sourceopen', () => this.open(), { once: true });
    this.ms.addEventListener('sourceclose', () => this.stop());
    el.addEventListener('seeking', this.onSeeking);
    el.addEventListener('timeupdate', this.onTime);
    el.addEventListener('waiting', this.onTime);
    document.addEventListener('visibilitychange', this.onTime); // hidden: fetch the rest of the song now
    this.stallTimer = setInterval(() => this.checkStall(), 2000);
    playLog('stream', `start ${describeUrl(url)} ${type.split(';')[0]}${duration ? ` ${Math.round(duration)} s` : ''}`);
  }

  /** Playing, nothing left to play and no byte for STALL_MS: the stream is stuck (recovery: the direct link). */
  private checkStall(): void {
    if (this.stopped || this.info.cached) return;
    const el = this.el;
    if (el.paused || el.ended || el.readyState >= 3 || this.bufferedAhead() > 0.5) return;
    if (!this.queue.length && !this.pumping) this.pump(); // nothing asked for (e.g. after a seek back): ask now
    if (performance.now() - this.lastProgress > STALL_MS) this.fail(`stalled: no data for ${STALL_MS / 1000} s at ${el.currentTime.toFixed(1)} s`);
  }

  /** The stream is receiving bytes right now (the player's start watchdog waits for it). */
  get progressing(): boolean {
    return !this.stopped && performance.now() - this.lastProgress < 5000;
  }
  private complete: Uint8Array<ArrayBuffer> | null = null;

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.info.state = this.info.state === 'error' ? 'error' : this.info.state === 'complete' ? 'complete' : 'stopped';
    this.el.removeEventListener('seeking', this.onSeeking);
    this.el.removeEventListener('timeupdate', this.onTime);
    this.el.removeEventListener('waiting', this.onTime);
    document.removeEventListener('visibilitychange', this.onTime);
    clearInterval(this.stallTimer);
    this.wake?.();
    this.dropQueue();
    this.parts = null;
    this.settle(false);
    setTimeout(() => URL.revokeObjectURL(this.objectUrl), 1000);
  }

  private open(): void {
    if (this.stopped) return;
    playing = this;
    try {
      this.sb = this.ms.addSourceBuffer(this.type);
      if (this.duration > 0) this.ms.duration = this.duration;
    } catch (e: any) {
      return this.fail(`addSourceBuffer: ${e?.message || e}`);
    }
    const cached = byteCache.get(this.key);
    if (cached) {
      this.info.cached = true;
      this.info.bytes = this.total = cached.byteLength;
      this.next = this.total;
      this.parts = null; // already cached
      if (this.type.startsWith('audio/mp4')) this.segments = parseSidx(cached.subarray(0, Math.min(cached.byteLength, 64 * 1024)));
      this.info.state = 'loading';
      void this.appendAll(cached);
      return;
    }
    // the first bytes were fetched ahead while the previous song played (Prefetch, not on Wi-Fi): start from them
    const head = byteCache.heads.get(this.key);
    if (head) {
      byteCache.heads.delete(this.key);
      this.info.head = head.bytes.byteLength;
      this.info.state = 'loading';
      this.info.bytes = this.total = head.total;
      this.next = head.bytes.byteLength;
      this.ranges = SIZES.length; // ~30 s are here already: full-size ranges from now on
      if (this.type.startsWith('audio/mp4')) this.segments = parseSidx(head.bytes);
      this.parts?.push(head.bytes);
      this.headAppending = true;
      void this.append(head.bytes).then(() => {
        this.headAppending = false;
        if (this.stopped) return;
        this.info.appended += head.bytes.byteLength;
        if (this.next >= this.total) this.finish();
        else this.pump();
      });
      return;
    }
    this.info.state = 'loading';
    this.pump();
  }

  /** The playing song still needs the network first (Prefetch waits): little buffered ahead and not complete. */
  get needy(): boolean {
    return !this.stopped && this.info.state !== 'complete' && !this.info.cached && this.bufferedAhead() < HEAD_AFTER_S;
  }

  /** How far ahead of the playhead to fetch (seconds). */
  private aheadLimit(): number {
    return Math.min(this.aheadSeconds(), this.byteCapSeconds());
  }
  /** MAX_AHEAD_BYTES as seconds of this song (a 10-minute song is ~10 MB: fetched whole, it filled the SourceBuffer) */
  private byteCapSeconds(): number {
    const d = this.duration > 0 ? this.duration : this.el.duration;
    if (!this.total || !Number.isFinite(d) || d <= 0) return AHEAD_S;
    return Math.max(START_AHEAD_S * 2, MAX_AHEAD_BYTES / (this.total / d));
  }
  private aheadSeconds(): number {
    if (document.visibilityState === 'hidden') return AHEAD_S; // screen off: everything, JS may be throttled
    // paused (e.g. the song shown at launch, ready to resume): enough to start at once; the rest when it plays
    // (measured 2026-12-14: every launch fetched the whole resume song, ~3.7 MB, played or not)
    if (this.el.paused && !this.el.autoplay) return START_AHEAD_S;
    if (!carefulWithData()) return AHEAD_S;
    return dataSaverOn() ? SAVER_AHEAD_S : READ_AHEAD_S;
  }

  /** A cached song: everything appended in 1 MB pieces, then the end. */
  private async appendAll(bytes: Uint8Array<ArrayBuffer>): Promise<void> {
    // (no longer everything at once: a 10-minute song is ~10 MB, about the SourceBuffer's whole quota)
    for (let at = 0; at < bytes.byteLength && !this.stopped; ) {
      if (this.bufferedAhead() > this.aheadLimit()) {
        await this.nextTick();
        continue;
      }
      if ((await this.append(bytes.subarray(at, Math.min(bytes.byteLength, at + CHUNK)))) === 'full') {
        await this.nextTick();
        continue;
      }
      at += CHUNK;
      this.info.appended = Math.min(bytes.byteLength, at);
    }
    this.finish();
  }

  /** the next timeupdate (or 1 s) */
  private nextTick(): Promise<void> {
    return new Promise((resolve) => {
      const done = () => (clearTimeout(timer), this.el.removeEventListener('timeupdate', done), resolve());
      const timer = setTimeout(done, 1000);
      this.el.addEventListener('timeupdate', done);
    });
  }

  private fail(why: string, status?: number): void {
    if (this.stopped) return;
    console.warn(`[eq] byte stream failed: ${why}`);
    playLog('stream', `failed at ${this.el.currentTime.toFixed(1)} s, ${this.info.appended} of ${this.total} bytes: ${why}`, true);
    // googlevideo refused a range of a link it served moments ago: some links (seen 2026-12-14 with VISIONOS, ~1 in
    // 8 songs) stop after the first ~900 KB. Blame the player client that made it, so the fresh link the player asks
    // for next comes from the next client (core/device/health.ts) instead of the same refusal again and again.
    const client = /[?&]c=([A-Z_]+)/.exec(this.url)?.[1];
    if (status === 403 && client) recordFailure(client, 'HTTP_403', 'play', 'range refused');
    this.info.state = 'error';
    this.info.error = why;
    const handler = this.onFail;
    this.onFail = null;
    // the safety net (EqualizerService.streamFailed): this song again from its direct link at the same second;
    // the element must not see an error first (its recovery would reload the song through here again)
    if (handler?.(why, status)) return this.stop();
    try {
      if (this.ms.readyState === 'open') this.ms.endOfStream('network');
    } catch {}
    this.stop();
  }

  private bufferedAhead(): number {
    const t = this.el.currentTime;
    const b = this.el.buffered;
    for (let i = 0; i < b.length; i++) if (b.start(i) <= t + 0.3 && b.end(i) > t) return b.end(i) - t;
    return 0;
  }

  /** Keep ranges in flight (2 while little is buffered, then PREFETCH) and append them in order. */
  private async pump(): Promise<void> {
    if (this.stopped || !this.sb || this.pumping || this.info.cached || this.headAppending) return;
    this.pumping = true;
    try {
      // bytes that didn't fit last time: first (in order)
      if (this.pending) {
        const p = this.pending;
        if ((await this.append(p)) === 'full') return;
        if (this.pending === p) this.pending = null;
        this.parts?.push(p);
        this.info.appended += p.byteLength;
      }
      while (!this.stopped) {
        this.retarget();
        const done = this.total > 0 && this.next >= this.total;
        // long content: don't run too far ahead (memory / quota)
        const ahead = this.bufferedAhead();
        const far = this.total > 0 && ahead > this.aheadLimit();
        if (far) this.settleAhead(true); // read-ahead full: the next song's first bytes may come now
        // paused on screen (the launch song): one range at a time, so it stops right after ~20 s instead of with
        // two more ranges in flight
        const idle = this.el.paused && document.visibilityState !== 'hidden';
        let limit = idle ? 1 : ahead < START_AHEAD_S || carefulWithData() ? 2 : PREFETCH;
        // uncancellable transport: little in flight, so a skip leaves little behind (see RANGE_TARGET_MS)
        if (uncancellable()) limit = Math.min(limit, ahead < START_AHEAD_S || document.visibilityState === 'hidden' ? 2 : 1);
        if (ahead >= HEAD_AFTER_S) this.settleHead(true);
        while (!done && !far && this.queue.length < limit && (this.total === 0 ? this.queue.length === 0 : this.next < this.total)) {
          const from = this.next;
          const base = SIZES[this.ranges] ?? (this.aheadLimit() < AHEAD_S ? CAREFUL_CHUNK : CHUNK);
          // first range: SIZES[0] (≈ 8 s of audio), half that on a slow phone network (≈ 4 s, sound sooner)
          const slow = this.ranges === 0 && uncancellable() && netRate.bps > 0 && netRate.bps < SLOW_BPS;
          const size = this.ranges === 0 ? (slow ? SLOW_FIRST : base) : fitSize(base);
          if (this.ranges === 0) this.firstSize = size;
          this.ranges++;
          const to = this.total ? Math.min(this.total, from + size) - 1 : from + size - 1;
          const t0 = performance.now();
          const ctrl = new AbortController(); // (a browser fetch can be cancelled; CapacitorHttp can't)
          if (!this.queue.length) this.lastProgress = t0; // (idle → asking again: the stall clock starts now)
          const p = this.timedFetch(from, to, ctrl, t0);
          this.queue.push({ gen: this.generation, from, to, ctrl, p, t0 });
          this.next = to + 1;
          if (this.total === 0) break; // the first answer tells the size
        }
        const head = this.queue[0];
        if (!head) {
          if (done) this.finish();
          break;
        }
        let res: { bytes: Uint8Array<ArrayBuffer>; total: number } | null;
        try {
          // a seek may make this range useless while it downloads: wake up then instead of waiting for it
          res = await Promise.race([this.hedged(head), new Promise<null>((r) => (this.wake = () => r(null)))]);
          this.wake = null;
          if (!res) continue; // seek / stop: the queue was dropped
        } catch (e: any) {
          this.wake = null;
          if (head.gen !== this.generation || this.stopped) {
            if (this.queue[0] === head) this.queue.shift();
            continue;
          }
          playLog('range', `${head.from}-${head.to} failed after ${Math.round(performance.now() - (head.t0 || 0))} ms: ${e?.message || e}${head.tries ? ` (retry ${head.tries})` : ''}`);
          // network trouble (timeout, reset, 5xx): the same range again, after a short pause (it used to end the
          // stream → element error → the whole song reloaded at the same second)
          if (retryable(e) && (head.tries || 0) < RANGE_RETRIES && this.queue[0] === head) {
            head.tries = (head.tries || 0) + 1;
            const wait = 600 * 2 ** (head.tries - 1);
            head.t0 = performance.now() + wait;
            head.ctrl = new AbortController();
            const ctrl = head.ctrl;
            head.p = new Promise<void>((r) => setTimeout(r, wait)).then(() => {
              if (ctrl.signal.aborted || this.stopped) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
              return this.timedFetch(head.from, head.to, ctrl, performance.now());
            });
            head.p.catch(() => {});
            continue;
          }
          if (this.queue[0] === head) this.queue.shift();
          // refused (see fail()): a fresh link (its client is blamed by the relinker) and the same bytes from there
          const r = relinker;
          if (e?.status === 403 && this.relinks < 2 && r?.key === this.key) {
            this.relinks++;
            const fresh = await r.fresh().catch(() => '');
            if (this.stopped) return;
            const href = fresh ? new URL(fresh, location.href).href : '';
            if (href && songKey(href) === this.key) {
              console.info(`[eq] link refused at ${head.from} bytes: continuing with a fresh one`);
              this.url = href;
              this.generation++;
              this.dropQueue();
              this.next = head.from;
              continue;
            }
          }
          return this.fail(e?.message || String(e), e?.status);
        }
        if (this.stopped) return;
        if (this.queue[0] === head) this.queue.shift();
        if (head.gen !== this.generation) continue; // a seek jumped elsewhere meanwhile
        if (!this.total) {
          this.total = res.total || (res.bytes.length < this.firstSize ? res.bytes.length : 0);
          this.info.bytes = this.total;
          if (!this.total) return this.fail('size unknown');
          if (this.type.startsWith('audio/mp4')) this.segments = parseSidx(res.bytes);
        }
        if ((await this.append(res.bytes)) === 'full') {
          this.pending = res.bytes; // SourceBuffer full: kept, appended once the playhead moves on (timeupdate)
          playLog('stream', `buffer full at ${this.el.currentTime.toFixed(1)} s (${this.info.appended} bytes in): waiting`);
          return;
        }
        if (this.stopped) return;
        this.parts?.push(res.bytes);
        this.info.appended += res.bytes.length;
        // a seek that came before the fragment map did (e.g. a skipped intro in the first second): jump now
        if (this.seekLater && this.segments) {
          this.seekLater = false;
          this.seeking();
        }
      }
    } finally {
      this.pumping = false;
    }
  }

  private finish(): void {
    if (this.stopped || this.ms.readyState !== 'open' || this.sb?.updating || this.pending) return;
    try {
      this.ms.endOfStream();
      this.info.state = 'complete';
    } catch {}
    // the whole song, in order and without gaps: keep it for a replay / the visualizer's analysis
    if (this.parts && !this.info.cached) {
      let n = 0;
      for (const p of this.parts) n += p.byteLength;
      if (n === this.total) {
        const all = new Uint8Array(n);
        let o = 0;
        for (const p of this.parts) all.set(p, o), (o += p.byteLength);
        this.complete = all;
        byteCache.put(this.key, all);
      }
    }
    this.parts = null;
    this.settle(true);
  }

  private waitIdle(): Promise<void> {
    const sb = this.sb!;
    if (!sb.updating) return Promise.resolve();
    return new Promise((resolve) => sb.addEventListener('updateend', () => resolve(), { once: true }));
  }

  private async append(bytes: Uint8Array<ArrayBuffer>): Promise<void | 'full'> {
    const sb = this.sb!;
    for (let attempt = 0; attempt < 3 && !this.stopped; attempt++) {
      await this.waitIdle();
      if (this.stopped || this.ms.readyState === 'closed') return;
      try {
        if (this.needReset) {
          this.needReset = false;
          if (this.ms.readyState === 'open') sb.abort(); // the previous chunk may have ended mid-box
        }
        sb.appendBuffer(bytes);
        await this.waitIdle();
        this.lastProgress = performance.now();
        return;
      } catch (e: any) {
        if (e?.name !== 'QuotaExceededError') return this.fail(`append: ${e?.message || e}`);
        // full: drop what was played long ago and other parts away from the playhead (an earlier seek), then try
        // again; nothing to drop = wait for the playhead (never an error: that reloaded the song in its first 30 s)
        if (!(await this.makeRoom())) return 'full';
      }
    }
    return this.stopped ? undefined : 'full';
  }

  /** Remove buffered audio far from the playhead. false = nothing could be removed. */
  private async makeRoom(): Promise<boolean> {
    const sb = this.sb!;
    const t = this.el.currentTime;
    const b = sb.buffered;
    const cuts: [number, number][] = [];
    for (let i = 0; i < b.length; i++) {
      const s = b.start(i), e = b.end(i);
      if (e < t - BEHIND_S) cuts.push([s, e]); // long played
      else if (s < t - BEHIND_S) cuts.push([s, t - BEHIND_S]);
      else if (s > t + 1 && i > 0 && !(b.start(i - 1) <= t && b.end(i - 1) >= s - 1)) cuts.push([s, e]); // a far-away region (seek)
    }
    let removed = false;
    for (const [s, e] of cuts) {
      if (e - s < 1) continue;
      try {
        await this.waitIdle();
        sb.remove(s, e);
        await this.waitIdle();
        removed = true;
      } catch {}
    }
    if (removed) playLog('stream', `buffer full: removed ${cuts.map(([s, e]) => `${s.toFixed(0)}-${e.toFixed(0)} s`).join(', ')}`);
    return removed;
  }

  private timedFetch(from: number, to: number, ctrl: AbortController, t0: number): Promise<{ bytes: Uint8Array<ArrayBuffer>; total: number }> {
    const gen = this.generation;
    const p = fetchRange(this.url, from, to, ctrl.signal, 'stream').then((r) => {
      const ms = Math.round(performance.now() - t0);
      this.info.fetchMs.push(ms);
      if (this.info.fetchMs.length > 40) this.info.fetchMs.shift();
      if (!this.stopped) this.lastProgress = performance.now();
      playLog('range', `${from}-${to} ok ${ms} ms ${r.bytes.byteLength} B${gen !== this.generation ? ' (stale: a seek moved on)' : ''}`);
      return r;
    });
    p.catch(() => {}); // handled when its turn comes
    return p;
  }

  /** fMP4: the download position isn't where the playhead's buffered part ends (a seek back into audio that was
   *  already there, after a far seek moved the download elsewhere): continue right after the playhead's part. */
  private retarget(): void {
    if (!this.segments || !this.sb || !this.total || this.pending) return;
    const t = this.el.currentTime;
    const b = this.el.buffered;
    let end = -1;
    for (let i = 0; i < b.length; i++) if (b.start(i) <= t + 0.3 && b.end(i) > t) end = b.end(i);
    if (end < 0) return; // nothing at the playhead: seeking() handles a jump there
    const d = this.duration > 0 ? this.duration : this.el.duration;
    if (Number.isFinite(d) && end >= d - 0.5) return; // the playhead's part runs to the end
    if (end - t > this.aheadLimit()) return; // enough ahead anyway
    // the first byte not appended yet (ranges in flight are ahead of the buffer by design)
    const pos = this.queue.find((q) => q.gen === this.generation)?.from ?? this.next;
    if (pos >= this.total) return;
    const i = this.segments.findIndex((s) => s.t1 > end);
    const at = this.segments.findIndex((s) => s.start <= pos && pos < s.end);
    if (i < 0 || at < 0) return;
    // downloading the segment that continues the playhead's part (or the one before / after it): fine
    if (Math.abs(at - i) <= 1) return;
    const seg = this.segments[i];
    const atT = this.segments[at].t0;
    playLog('stream', `download moved to ${seg.t0.toFixed(0)} s (was at ${Number.isFinite(atT) ? atT.toFixed(0) + ' s' : 'the end'}; playhead ${t.toFixed(0)} s)`);
    this.generation++;
    this.needReset = true;
    this.dropQueue();
    this.wake?.();
    this.next = seg.start;
    this.parts = null;
  }

  /** The range the song needs next, while almost nothing is buffered: if it hasn't come after HEDGE_MS, the same
   *  range is asked for a second time and the first answer wins (a mobile network / a cold googlevideo node
   *  sometimes takes 5–15 s for the first bytes of one request while a second one answers in a second). */
  private hedged(head: ByteStream['queue'][number]): Promise<{ bytes: Uint8Array<ArrayBuffer>; total: number }> {
    if (this.bufferedAhead() >= HEDGE_BELOW_S) return head.p;
    return new Promise((resolve, reject) => {
      let settled = false;
      let twin: AbortController | null = null;
      const win = (r: { bytes: Uint8Array<ArrayBuffer>; total: number }, loser: AbortController | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        loser?.abort();
        resolve(r);
      };
      let timer: any;
      const hedge = () => {
        if (settled || this.stopped || head.gen !== this.generation) return;
        // CapacitorHttp: other ranges (an earlier song's leftovers, the prefetch) still downloading = the network is
        // busy, not this request stuck; a twin would only split it further. Look again a bit later.
        if (uncancellable() && inflight.stream + inflight.prefetch > this.queue.length) return void (timer = setTimeout(hedge, 1000));
        twin = new AbortController();
        this.info.hedged = (this.info.hedged || 0) + 1;
        fetchRange(this.url, head.from, head.to, twin.signal, 'stream').then((r) => win(r, head.ctrl), () => {});
      };
      timer = setTimeout(hedge, HEDGE_MS);
      head.p.then(
        (r) => win(r, twin),
        (e) => {
          if (settled) return;
          if (!twin) return (settled = true), clearTimeout(timer), reject(e);
          // the twin may still answer: give it its own time, else the first error
          setTimeout(() => !settled && ((settled = true), reject(e)), HEDGE_MS * 4);
        },
      );
    });
  }

  private dropQueue(): void {
    for (const q of this.queue) q.ctrl.abort();
    this.queue = [];
  }

  /** A seek outside what's buffered: restart the download at the fragment holding that time (fMP4 only). */
  private seekLater = false;
  private seeking(): void {
    if (this.stopped || !this.sb || this.info.cached) return;
    if (!this.segments) {
      this.seekLater = !this.total && this.type.startsWith('audio/mp4'); // the map comes with the first range
      return;
    }
    const t = this.el.currentTime;
    const b = this.el.buffered;
    for (let i = 0; i < b.length; i++) if (b.start(i) <= t && b.end(i) > t + 0.5) return;
    const seg = this.segments.find((s) => s.t1 > t) || this.segments[this.segments.length - 1];
    // already downloading from just before there? keep going
    if (this.next > seg.start && this.next - seg.start < CHUNK * PREFETCH && this.queue.length) return;
    this.generation++;
    this.needReset = true;
    this.dropQueue(); // the old position's ranges would only take bandwidth from the new one
    this.next = seg.start;
    this.ranges = 0; // small ranges first again: sound at the new position sooner
    this.parts = null; // not one piece any more: not cached
    this.info.seeksJumped++;
    this.pending = null;
    this.lastProgress = performance.now();
    playLog('stream', `seek to ${t.toFixed(1)} s outside the buffer: download from ${seg.t0.toFixed(0)} s`);
    this.wake?.(); // a pump waiting for an old range (CapacitorHttp can't be cancelled) moves on now
    queueMicrotask(() => this.pump());
  }
}

/** The next song, fetched ahead (low priority: stop() drops it when another song starts). First its head (NEXT_HEAD,
 *  Data saver SAVER_NEXT_HEAD) into byteCache.heads, as soon as the playing song is HEAD_AFTER_S ahead, so Next starts
 *  at once even while the current song is still loading. Not on Wi-Fi that's all. Wi-Fi: the rest of the song too,
 *  once `rest` resolves (the current song is complete / its read-ahead is full), into byteCache (each finished range
 *  also kept as a head, so a song that starts mid-prefetch uses what came). CapacitorHttp: pieces sized to the
 *  network, and it gives way while the playing song has little buffered. */
export class Prefetch {
  private stopped = false;
  started = false;
  readonly key: string;
  constructor(readonly url: string) {
    this.key = songKey(url);
  }
  stop(): void {
    this.stopped = true;
  }
  /** CapacitorHttp: wait while the playing song has little buffered and a range downloading (it goes first). */
  private async yieldToStream(): Promise<void> {
    while (!this.stopped && uncancellable() && inflight.stream > 0 && playing?.needy) await new Promise((r) => setTimeout(r, 250));
  }
  async run(rest?: Promise<boolean>): Promise<void> {
    this.started = true;
    if (byteCache.songs.has(this.key) || byteCache.loading.has(this.key)) return;
    const want = carefulWithData() && dataSaverOn() ? SAVER_NEXT_HEAD : NEXT_HEAD;
    try {
      const old = byteCache.heads.get(this.key);
      let total = old?.total || 0;
      let all: Uint8Array<ArrayBuffer> | null = null;
      let have = 0;
      if (old) {
        all = new Uint8Array(total);
        have = Math.min(total, old.bytes.byteLength);
        all.set(old.bytes.subarray(0, have), 0);
      }
      // the head first, then (Wi-Fi only) the rest once the playing song is complete / its read-ahead full
      let waited = false;
      while (!this.stopped && (!total || have < total)) {
        const target = have < want ? want : total;
        if (target === total && !waited) {
          if (carefulWithData() || total > CACHE_MAX_SONG) return;
          waited = true;
          if (rest && !(await rest)) return;
          if (this.stopped || byteCache.songs.has(this.key)) return;
        }
        await this.yieldToStream();
        if (this.stopped) break;
        const size = Math.min(target - have, fitSize(have < want ? want : CHUNK));
        const part = await fetchRange(this.url, have, have + size - 1, undefined, 'prefetch');
        if (!part.bytes.byteLength) throw new Error('empty range');
        if (this.stopped) break; // (the song may be playing from its head already: no stale head)
        if (!all) {
          total = part.total || part.bytes.byteLength;
          all = new Uint8Array(total);
        }
        all.set(part.bytes.subarray(0, total - have), have);
        have = Math.min(total, have + part.bytes.byteLength);
        if (have < total) byteCache.putHead(this.key, all.subarray(0, have), total);
      }
      if (all && have >= total) {
        byteCache.put(this.key, all);
        byteCache.heads.delete(this.key);
      }
    } catch {} // a broken / expired link: the song loads normally when it plays
  }
}
