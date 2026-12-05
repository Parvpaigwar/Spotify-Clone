// Same-origin playback of a cross-origin audio URL through a MediaSource (native app + equalizer).
//
// Why: googlevideo answers CORS only for YouTube's own origins (core/audio-route.ts has the evidence), so a direct
// URL on <audio> can't go through Web Audio in the app (it would play as silence). Here the bytes are fetched
// apart from the element (CapacitorHttp in the app: the phone's own network, no CORS; fetch() in a browser for
// tests) and appended to a MediaSource; the element plays its blob: URL, which is same-origin and may be routed.
// Pure web code: reaches phones with an OTA bundle, no new APK.
//
// How:
//  - Ranges of CHUNK bytes, PREFETCH in flight, appended strictly in order (MSE accepts chunks cut anywhere).
//  - The whole song is fetched as fast as possible (songs are 3–8 MB), so it keeps playing with the screen off even
//    if JavaScript is throttled; long episodes stop AHEAD_S seconds ahead and old parts are removed (quota).
//  - fMP4 (itag 139/140/141): the sidx box maps time → byte, so a seek outside the buffered part restarts the
//    download at the fragment that holds it. WebM (opus): sequential only (a far seek waits for the bytes).
//  - Any fetch failure (403 expired link, offline) → endOfStream('network') → the element fires 'error', so the
//    player's usual recovery (fresh link at the same second / skip) runs exactly as for a direct URL.
import { Capacitor, CapacitorHttp } from '@capacitor/core';

const CHUNK = 512 * 1024;
const PREFETCH = 3;
const AHEAD_S = 420; // a whole song; long episodes stop this far ahead
const BEHIND_S = 30;

export interface ByteStreamInfo {
  url: string;
  mime: string;
  bytes: number;
  appended: number;
  fetchMs: number[];
  state: string;
  seeksJumped: number;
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
export async function fetchRange(url: string, from: number, to: number): Promise<{ bytes: Uint8Array<ArrayBuffer>; total: number }> {
  const range = `bytes=${from}-${to}`;
  if (isNative && new URL(url, location.href).origin !== location.origin) {
    const res = await CapacitorHttp.request({ url, method: 'GET', headers: { Range: range }, responseType: 'arraybuffer', connectTimeout: 15000, readTimeout: 30000 });
    if (res.status >= 400) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
    const cr = Object.entries(res.headers || {}).find(([k]) => k.toLowerCase() === 'content-range')?.[1] as string | undefined;
    const bytes = res.data instanceof ArrayBuffer ? new Uint8Array(res.data) : b64ToBytes(String(res.data || ''));
    return { bytes, total: Number(/\/(\d+)/.exec(cr || '')?.[1] || 0) };
  }
  const res = await fetch(url, { credentials: 'omit', headers: { Range: range } });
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
  private readonly ms: MediaSource;
  private sb: SourceBuffer | null = null;
  private stopped = false;
  private total = 0;
  private next = 0; // next byte to fetch
  private generation = 0; // bumps on a jump (seek): answers for an older position are dropped
  private segments: Segment[] | null = null;
  private needReset = false; // after a jump: reset the SourceBuffer's parser before appending the new position
  private queue: { gen: number; from: number; p: Promise<{ bytes: Uint8Array<ArrayBuffer>; total: number }> }[] = [];
  private pumping = false;
  private readonly onSeeking = () => this.seeking();
  private readonly onTime = () => this.pump();

  constructor(private readonly el: HTMLMediaElement, private readonly url: string, private readonly type: string, private readonly duration = 0) {
    const MS: any = (window as any).MediaSource || (window as any).ManagedMediaSource;
    this.ms = new MS();
    this.objectUrl = URL.createObjectURL(this.ms);
    this.info = { url: url.slice(0, 80), mime: type, bytes: 0, appended: 0, fetchMs: [], state: 'opening', seeksJumped: 0 };
    this.ms.addEventListener('sourceopen', () => this.open(), { once: true });
    this.ms.addEventListener('sourceclose', () => this.stop());
    el.addEventListener('seeking', this.onSeeking);
    el.addEventListener('timeupdate', this.onTime);
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.info.state = this.info.state === 'error' ? 'error' : 'stopped';
    this.el.removeEventListener('seeking', this.onSeeking);
    this.el.removeEventListener('timeupdate', this.onTime);
    this.queue = [];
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
    this.info.state = 'loading';
    this.pump();
  }

  private fail(why: string): void {
    if (this.stopped) return;
    console.warn(`[eq] byte stream failed: ${why}`);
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

  /** Keep up to PREFETCH ranges in flight and append them in order. */
  private async pump(): Promise<void> {
    if (this.stopped || !this.sb || this.pumping) return;
    this.pumping = true;
    try {
      while (!this.stopped) {
        const done = this.total > 0 && this.next >= this.total;
        // long content: don't run too far ahead (memory / quota)
        const far = this.total > 0 && this.bufferedAhead() > AHEAD_S;
        while (!done && !far && this.queue.length < PREFETCH && (this.total === 0 ? this.queue.length === 0 : this.next < this.total)) {
          const from = this.next;
          const to = this.total ? Math.min(this.total, from + CHUNK) - 1 : from + CHUNK - 1;
          const t0 = performance.now();
          const p = fetchRange(this.url, from, to).then((r) => {
            this.info.fetchMs.push(Math.round(performance.now() - t0));
            if (this.info.fetchMs.length > 40) this.info.fetchMs.shift();
            return r;
          });
          p.catch(() => {}); // handled when its turn comes
          this.queue.push({ gen: this.generation, from, p });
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
          res = await head.p;
        } catch (e: any) {
          if (this.queue[0] === head) this.queue.shift();
          if (head.gen !== this.generation || this.stopped) continue;
          return this.fail(e?.message || String(e));
        }
        if (this.stopped) return;
        if (this.queue[0] === head) this.queue.shift();
        if (head.gen !== this.generation) continue; // a seek jumped elsewhere meanwhile
        if (!this.total) {
          this.total = res.total || (res.bytes.length < CHUNK ? res.bytes.length : 0);
          this.info.bytes = this.total;
          if (!this.total) return this.fail('size unknown');
          if (this.type.startsWith('audio/mp4')) this.segments = parseSidx(res.bytes);
        }
        await this.append(res.bytes);
        this.info.appended += res.bytes.length;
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

  /** A seek outside what's buffered: restart the download at the fragment holding that time (fMP4 only). */
  private seeking(): void {
    if (this.stopped || !this.segments || !this.sb) return;
    const t = this.el.currentTime;
    const b = this.el.buffered;
    for (let i = 0; i < b.length; i++) if (b.start(i) <= t && b.end(i) > t + 0.5) return;
    const seg = this.segments.find((s) => s.t1 > t) || this.segments[this.segments.length - 1];
    // already downloading from just before there? keep going
    if (this.next > seg.start && this.next - seg.start < CHUNK * PREFETCH && this.queue.length) return;
    this.generation++;
    this.needReset = true;
    this.queue = [];
    this.next = seg.start;
    this.info.seeksJumped++;
    this.pump();
  }
}
