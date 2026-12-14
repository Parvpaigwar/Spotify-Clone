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
export async function fetchRange(url: string, from: number, to: number, signal?: AbortSignal): Promise<{ bytes: Uint8Array<ArrayBuffer>; total: number }> {
  const range = `bytes=${from}-${to}`;
  if (isNative && new URL(url, location.href).origin !== location.origin) {
    const res = await CapacitorHttp.request({ url, method: 'GET', headers: { Range: range }, responseType: 'arraybuffer', connectTimeout: 15000, readTimeout: 30000 });
    if (res.status >= 400) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
    const cr = Object.entries(res.headers || {}).find(([k]) => k.toLowerCase() === 'content-range')?.[1] as string | undefined;
    const bytes = res.data instanceof ArrayBuffer ? new Uint8Array(res.data) : b64ToBytes(String(res.data || ''));
    countBytes('audio', bytes.byteLength); // (CapacitorHttp isn't in the WebView's resource timing)
    return { bytes, total: Number(/\/(\d+)/.exec(cr || '')?.[1] || 0) };
  }
  const res = await fetch(url, { credentials: 'omit', headers: { Range: range }, signal });
  if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
  const total = Number(/\/(\d+)/.exec(res.headers.get('content-range') || '')?.[1] || 0);
  return { bytes: new Uint8Array(await res.arrayBuffer()), total };
}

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
  private readonly ms: MediaSource;
  private sb: SourceBuffer | null = null;
  private stopped = false;
  private total = 0;
  private next = 0; // next byte to fetch
  private ranges = 0; // ranges asked for so far (the first ones are small)
  private generation = 0; // bumps on a jump (seek): answers for an older position are dropped
  private segments: Segment[] | null = null;
  private needReset = false; // after a jump: reset the SourceBuffer's parser before appending the new position
  private queue: { gen: number; from: number; to: number; ctrl: AbortController; p: Promise<{ bytes: Uint8Array<ArrayBuffer>; total: number }> }[] = [];
  private pumping = false;
  private readonly key: string;
  private parts: Uint8Array<ArrayBuffer>[] | null = []; // the song in order, for byteCache (null after a jump)
  private readonly onSeeking = () => this.seeking();
  private readonly onTime = () => this.pump();

  private relinks = 0;
  private headAppending = false;

  constructor(private readonly el: HTMLMediaElement, private url: string, private readonly type: string, private readonly duration = 0) {
    const MS: any = (window as any).MediaSource || (window as any).ManagedMediaSource;
    this.ms = new MS();
    this.objectUrl = URL.createObjectURL(this.ms);
    this.key = songKey(url);
    this.info = { url: url.slice(0, 80), id: /[?&]id=([^&]+)/.exec(url)?.[1] || '', mime: type, bytes: 0, appended: 0, fetchMs: [], state: 'opening', seeksJumped: 0 };
    this.done = new Promise<boolean>((resolve) => (this.settle = resolve));
    this.settledAhead = new Promise<boolean>((resolve) => (this.settleAhead = resolve));
    this.done.then((ok) => this.settleAhead(ok));
    if (!byteCache.songs.has(this.key)) {
      const whole = this.done.then((ok) => (ok && this.complete) || null);
      byteCache.loading.set(this.key, whole);
      whole.then(() => byteCache.loading.get(this.key) === whole && byteCache.loading.delete(this.key));
    }
    this.ms.addEventListener('sourceopen', () => this.open(), { once: true });
    this.ms.addEventListener('sourceclose', () => this.stop());
    el.addEventListener('seeking', this.onSeeking);
    el.addEventListener('timeupdate', this.onTime);
    document.addEventListener('visibilitychange', this.onTime); // hidden: fetch the rest of the song now
  }
  private complete: Uint8Array<ArrayBuffer> | null = null;

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.info.state = this.info.state === 'error' ? 'error' : this.info.state === 'complete' ? 'complete' : 'stopped';
    this.el.removeEventListener('seeking', this.onSeeking);
    this.el.removeEventListener('timeupdate', this.onTime);
    document.removeEventListener('visibilitychange', this.onTime);
    this.dropQueue();
    this.parts = null;
    this.settle(false);
    setTimeout(() => URL.revokeObjectURL(this.objectUrl), 1000);
  }

  private open(): void {
    if (this.stopped) return;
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

  /** How far ahead of the playhead to fetch (seconds). */
  private aheadLimit(): number {
    if (document.visibilityState === 'hidden') return AHEAD_S; // screen off: everything, JS may be throttled
    // paused (e.g. the song shown at launch, ready to resume): enough to start at once; the rest when it plays
    // (measured 2026-12-14: every launch fetched the whole resume song, ~3.7 MB, played or not)
    if (this.el.paused && !this.el.autoplay) return START_AHEAD_S;
    if (!carefulWithData()) return AHEAD_S;
    return dataSaverOn() ? SAVER_AHEAD_S : READ_AHEAD_S;
  }

  /** A cached song: everything appended in 1 MB pieces, then the end. */
  private async appendAll(bytes: Uint8Array<ArrayBuffer>): Promise<void> {
    for (let at = 0; at < bytes.byteLength && !this.stopped; at += CHUNK) {
      await this.append(bytes.subarray(at, Math.min(bytes.byteLength, at + CHUNK)));
      this.info.appended = Math.min(bytes.byteLength, at + CHUNK);
    }
    this.finish();
  }

  private fail(why: string, status?: number): void {
    if (this.stopped) return;
    console.warn(`[eq] byte stream failed: ${why}`);
    // googlevideo refused a range of a link it served moments ago: some links (seen 2026-12-14 with VISIONOS, ~1 in
    // 8 songs) stop after the first ~900 KB. Blame the player client that made it, so the fresh link the player asks
    // for next comes from the next client (core/device/health.ts) instead of the same refusal again and again.
    const client = /[?&]c=([A-Z_]+)/.exec(this.url)?.[1];
    if (status === 403 && client) recordFailure(client, 'HTTP_403', 'play', 'range refused');
    this.info.state = 'error';
    this.info.error = why;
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
      while (!this.stopped) {
        const done = this.total > 0 && this.next >= this.total;
        // long content: don't run too far ahead (memory / quota)
        const ahead = this.bufferedAhead();
        const far = this.total > 0 && ahead > this.aheadLimit();
        if (far) this.settleAhead(true); // read-ahead full: the next song's first bytes may come now
        // paused on screen (the launch song): one range at a time, so it stops right after ~20 s instead of with
        // two more ranges in flight
        const idle = this.el.paused && document.visibilityState !== 'hidden';
        const limit = idle ? 1 : ahead < START_AHEAD_S || carefulWithData() ? 2 : PREFETCH;
        while (!done && !far && this.queue.length < limit && (this.total === 0 ? this.queue.length === 0 : this.next < this.total)) {
          const from = this.next;
          const size = SIZES[this.ranges] ?? (this.aheadLimit() < AHEAD_S ? CAREFUL_CHUNK : CHUNK);
          this.ranges++;
          const to = this.total ? Math.min(this.total, from + size) - 1 : from + size - 1;
          const t0 = performance.now();
          const ctrl = new AbortController(); // (a browser fetch can be cancelled; CapacitorHttp can't)
          const p = fetchRange(this.url, from, to, ctrl.signal).then((r) => {
            this.info.fetchMs.push(Math.round(performance.now() - t0));
            if (this.info.fetchMs.length > 40) this.info.fetchMs.shift();
            return r;
          });
          p.catch(() => {}); // handled when its turn comes
          this.queue.push({ gen: this.generation, from, to, ctrl, p });
          this.next = to + 1;
          if (this.total === 0) break; // the first answer tells the size
        }
        const head = this.queue[0];
        if (!head) {
          if (done) this.finish();
          break;
        }
        let res: { bytes: Uint8Array<ArrayBuffer>; total: number };
        try {
          res = await this.hedged(head);
        } catch (e: any) {
          if (this.queue[0] === head) this.queue.shift();
          if (head.gen !== this.generation || this.stopped) continue;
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
          this.total = res.total || (res.bytes.length < (SIZES[0] ?? CHUNK) ? res.bytes.length : 0);
          this.info.bytes = this.total;
          if (!this.total) return this.fail('size unknown');
          if (this.type.startsWith('audio/mp4')) this.segments = parseSidx(res.bytes);
        }
        await this.append(res.bytes);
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
    if (this.stopped || this.ms.readyState !== 'open' || this.sb?.updating) return;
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

  private async append(bytes: Uint8Array<ArrayBuffer>): Promise<void> {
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
        return;
      } catch (e: any) {
        if (e?.name !== 'QuotaExceededError') return this.fail(`append: ${e?.message || e}`);
        // full: drop what was played long ago, then try again
        const cut = this.el.currentTime - BEHIND_S;
        if (cut <= 1) return this.fail('quota');
        try {
          sb.remove(0, cut);
          await this.waitIdle();
        } catch {
          return this.fail('quota');
        }
      }
    }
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
      const timer = setTimeout(() => {
        if (settled || this.stopped || head.gen !== this.generation) return;
        twin = new AbortController();
        this.info.hedged = (this.info.hedged || 0) + 1;
        fetchRange(this.url, head.from, head.to, twin.signal).then((r) => win(r, head.ctrl), () => {});
      }, HEDGE_MS);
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
    this.pump();
  }
}

/** The next song, fetched ahead in 1 MB ranges one after another (low priority: it starts only after the current
 *  song is complete or its read-ahead is full, and stop() drops it when another song starts). Wi-Fi: the whole song
 *  into byteCache (each finished range also kept as a head, so a song that starts mid-prefetch uses what came).
 *  Not on Wi-Fi: only its first NEXT_HEAD bytes (Data saver: SAVER_NEXT_HEAD), enough to start at once. */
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
  async run(): Promise<void> {
    this.started = true;
    if (byteCache.songs.has(this.key) || byteCache.loading.has(this.key)) return;
    const headOnly = carefulWithData();
    const want = headOnly ? (dataSaverOn() ? SAVER_NEXT_HEAD : NEXT_HEAD) : CHUNK;
    if (headOnly && (byteCache.heads.get(this.key)?.bytes.byteLength ?? 0) >= want) return;
    try {
      const first = await fetchRange(this.url, 0, want - 1);
      const total = first.total || first.bytes.byteLength;
      if (this.stopped) return;
      if (headOnly || total > CACHE_MAX_SONG) {
        if (first.bytes.byteLength >= total) byteCache.put(this.key, first.bytes.subarray(0, total).slice());
        else byteCache.putHead(this.key, first.bytes, total);
        return;
      }
      const all = new Uint8Array(total);
      all.set(first.bytes.subarray(0, total), 0);
      let have = first.bytes.byteLength;
      byteCache.putHead(this.key, all.subarray(0, have), total);
      for (let at = have; at < total; at += CHUNK) {
        if (this.stopped) return void byteCache.putHead(this.key, all.subarray(0, have), total);
        const part = await fetchRange(this.url, at, Math.min(total, at + CHUNK) - 1);
        all.set(part.bytes.subarray(0, total - at), at);
        have = Math.min(total, at + part.bytes.byteLength);
      }
      if (!this.stopped) {
        byteCache.put(this.key, all);
        byteCache.heads.delete(this.key);
      } else byteCache.putHead(this.key, all.subarray(0, have), total);
    } catch {} // a broken / expired link: the song loads normally when it plays
  }
}
