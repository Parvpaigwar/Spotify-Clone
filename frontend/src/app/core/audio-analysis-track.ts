// Offline analysis track (used by core/audio-analysis.service.ts) for songs whose playing <audio> must not be touched (app-mode catalog songs; every song
// in the native app, see core/audio-route.ts). The SAME audio bytes are fetched separately (the playing element
// is never paused, re-loaded or routed), decoded with decodeAudioData in an OfflineAudioContext (resampled to
// 22.05 kHz), and a Web Worker turns them into a compact track: BANDS log-spaced spectrum bands × FPS frames
// (bytes, scaled like AnalyserNode.getByteFrequencyData), loudness (RMS) and onset/beat flags. The visualizer
// then reads the frame for PlayerService.getPlaybackTime() on every animation frame.
//  - fetch: native app → CapacitorHttp (the phone's own network stack; googlevideo URLs are bound to the IP that
//    resolved them, which is this device); browser → fetch() (same-origin /__yt/gv dev proxy, Django's stream,
//    Marrow's own files / Cloudinary with CORS).
//  - ~0.5 MB per 4-minute song; the service keeps a few (LRU).
import { Capacitor, CapacitorHttp } from '@capacitor/core';
import { byteCache } from '../playback/equalizer/byte-stream';
import { carefulWithData } from './data-use';

export const BANDS = 56;
export const FPS = 30;
/** Same dB window as the live AnalyserNode (audio-analysis.service.ts), so both kinds of source look alike. */
export const MIN_DB = -92;
export const MAX_DB = -22;
const SAMPLE_RATE = 22050;
const MAX_BYTES = 40 * 1024 * 1024;
const MAX_SECONDS = 15 * 60;

export interface VizTrack {
  key: string;
  fps: number;
  bands: number;
  frames: number;
  duration: number;
  /** frames × bands, 0..255 */
  spectrum: Uint8Array;
  /** per frame, 0..255 */
  rms: Uint8Array;
  /** per frame, 1 = onset / beat */
  beats: Uint8Array;
  /** per frame, onset strength 0..255 (low-band spectral flux, normalised to the song's loudest onset) */
  onset: Uint8Array;
  /** ms spent: fetch, decode, analyse (research numbers, printed in the console) */
  timing: { fetchMs: number; decodeMs: number; analyseMs: number; bytes: number };
}

const isNative = () => {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
};

// ---------------------------------------------------------------- worker
// Runs inside a Worker built from this function's source (a Blob URL: no build configuration needed). It must not
// reference anything outside its own body.
function workerMain(this: any) {
  const self: any = this;
  const N = 1024;
  const fftTables = () => {
    const rev = new Uint32Array(N);
    const bits = Math.log2(N);
    for (let i = 0; i < N; i++) {
      let r = 0;
      for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
      rev[i] = r;
    }
    const cos = new Float32Array(N / 2);
    const sin = new Float32Array(N / 2);
    for (let i = 0; i < N / 2; i++) {
      cos[i] = Math.cos((2 * Math.PI * i) / N);
      sin[i] = -Math.sin((2 * Math.PI * i) / N);
    }
    // Blackman window: the one AnalyserNode uses
    const win = new Float32Array(N);
    for (let i = 0; i < N; i++) win[i] = 0.42 - 0.5 * Math.cos((2 * Math.PI * i) / N) + 0.08 * Math.cos((4 * Math.PI * i) / N);
    return { rev, cos, sin, win };
  };
  let tables: any = null;

  const decodeBase64 = (b64: string): ArrayBuffer => {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out.buffer;
  };

  self.onmessage = (e: MessageEvent) => {
    const msg = e.data;
    if (msg.type === 'base64') {
      const buf = decodeBase64(msg.data);
      self.postMessage({ id: msg.id, buffer: buf }, [buf]);
      return;
    }
    const t0 = performance.now();
    tables ??= fftTables();
    const { rev, cos, sin, win } = tables;
    const { id, channels, sampleRate, fps, bands, minDb, maxDb } = msg;
    const len = channels[0].length;
    const mono = channels.length > 1 ? new Float32Array(len) : channels[0];
    if (channels.length > 1) {
      const k = 1 / channels.length;
      for (const ch of channels) for (let i = 0; i < len; i++) mono[i] += ch[i] * k;
    }
    const hop = sampleRate / fps;
    const frames = Math.max(1, Math.floor(len / hop));
    // log-spaced band edges, 40 Hz … 9 kHz, at least one FFT bin each
    const binHz = sampleRate / N;
    const lo = 40, hi = Math.min(9000, sampleRate / 2 - binHz);
    const edges = new Uint16Array(bands + 1);
    for (let b = 0; b <= bands; b++) edges[b] = Math.round((lo * Math.pow(hi / lo, b / bands)) / binHz);
    for (let b = 1; b <= bands; b++) if (edges[b] <= edges[b - 1]) edges[b] = edges[b - 1] + 1;

    const spectrum = new Uint8Array(frames * bands);
    const rms = new Uint8Array(frames);
    const flux = new Float32Array(frames);
    const re = new Float32Array(N);
    const im = new Float32Array(N);
    const smooth = new Float32Array(N / 2);
    const prevLow = new Float32Array(bands);
    const range = maxDb - minDb;
    for (let f = 0; f < frames; f++) {
      const start = Math.floor(f * hop + hop / 2 - N / 2);
      let energy = 0;
      for (let i = 0; i < N; i++) {
        const j = start + i;
        const v = j >= 0 && j < len ? mono[j] : 0;
        energy += v * v;
        re[rev[i]] = v * win[i];
        im[rev[i]] = 0;
      }
      for (let size = 2; size <= N; size <<= 1) {
        const half = size >> 1, step = N / size;
        for (let i = 0; i < N; i += size) {
          for (let j = 0; j < half; j++) {
            const k = j * step;
            const a = i + j, b = a + half;
            const tr = re[b] * cos[k] - im[b] * sin[k];
            const ti = re[b] * sin[k] + im[b] * cos[k];
            re[b] = re[a] - tr; im[b] = im[a] - ti;
            re[a] += tr; im[a] += ti;
          }
        }
      }
      // AnalyserNode-style: magnitude / N, smoothed over time (0.55), then dB
      for (let k = 0; k < N / 2; k++) {
        const m = Math.sqrt(re[k] * re[k] + im[k] * im[k]) / N;
        smooth[k] = 0.55 * smooth[k] + 0.45 * m;
      }
      let fl = 0;
      for (let b = 0; b < bands; b++) {
        let peak = 0;
        for (let k = edges[b]; k < edges[b + 1]; k++) if (smooth[k] > peak) peak = smooth[k];
        const db = 20 * Math.log10(peak + 1e-12);
        const v = Math.max(0, Math.min(1, (db - minDb) / range));
        spectrum[f * bands + b] = Math.round(v * 255);
        if (b < bands * 0.35) {
          const d = v - prevLow[b];
          if (d > 0) fl += d;
          prevLow[b] = v;
        }
      }
      flux[f] = fl;
      rms[f] = Math.min(255, Math.round(Math.sqrt(energy / N) * 4 * 255));
    }
    // Onsets: spectral flux of the low bands over an adaptive threshold (local mean + 1.4 × local deviation),
    // local maxima only, at least 0.22 s apart.
    const beats = new Uint8Array(frames);
    const w = Math.round(fps * 0.6);
    const gap = Math.round(fps * 0.22);
    let last = -gap;
    for (let f = 1; f < frames - 1; f++) {
      let sum = 0, sq = 0, n = 0;
      for (let j = Math.max(0, f - w); j <= Math.min(frames - 1, f + w); j++) {
        sum += flux[j]; sq += flux[j] * flux[j]; n++;
      }
      const mean = sum / n;
      const dev = Math.sqrt(Math.max(0, sq / n - mean * mean));
      if (flux[f] > mean + 1.4 * dev && flux[f] > 0.35 && flux[f] >= flux[f - 1] && flux[f] >= flux[f + 1] && f - last >= gap) {
        beats[f] = 1;
        last = f;
      }
    }
    let maxFlux = 1e-6;
    for (let f = 0; f < frames; f++) if (flux[f] > maxFlux) maxFlux = flux[f];
    const onset = new Uint8Array(frames);
    for (let f = 0; f < frames; f++) onset[f] = Math.round(Math.min(1, flux[f] / maxFlux) * 255);
    self.postMessage(
      { id, frames, spectrum, rms, beats, onset, analyseMs: performance.now() - t0 },
      [spectrum.buffer, rms.buffer, beats.buffer, onset.buffer],
    );
  };
}

let worker: Worker | null = null;
let workerUrl = '';
let nextId = 1;
const waiting = new Map<number, (data: any) => void>();

function getWorker(): Worker {
  if (worker) return worker;
  workerUrl = URL.createObjectURL(new Blob([`(${workerMain.toString()}).call(self);`], { type: 'text/javascript' }));
  worker = new Worker(workerUrl);
  worker.onmessage = (e) => {
    const cb = waiting.get(e.data.id);
    waiting.delete(e.data.id);
    cb?.(e.data);
  };
  return worker;
}

function ask(message: any, transfer: Transferable[] = []): Promise<any> {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    const w = getWorker();
    const onError = (e: ErrorEvent) => {
      if (!waiting.has(id)) return;
      waiting.delete(id);
      w.removeEventListener('error', onError);
      reject(new Error(e.message || 'analysis worker failed'));
    };
    w.addEventListener('error', onError);
    waiting.set(id, (data) => {
      w.removeEventListener('error', onError);
      resolve(data);
    });
    w.postMessage({ ...message, id }, transfer);
  });
}

/** The bytes of an audio URL, fetched apart from the playing element. */
const CHUNK = 1024 * 1024;
const PARALLEL = 3;
const aborted = () => Object.assign(new Error('aborted'), { name: 'AbortError' });

/** One byte range of a URL: { status, total (from Content-Range), bytes }. */
async function getRange(url: string, from: number, to: number, signal: AbortSignal): Promise<{ status: number; total: number; bytes: ArrayBuffer }> {
  const range = `bytes=${from}-${to}`;
  const native = isNative() && new URL(url).origin !== location.origin;
  if (native) {
    // CapacitorHttp: the device's own network (no CORS). Binary comes back as base64; decoded in the worker.
    const res = await CapacitorHttp.request({ url, method: 'GET', headers: { Range: range }, responseType: 'arraybuffer', connectTimeout: 15000, readTimeout: 30000 });
    if (signal.aborted) throw aborted();
    if (res.status >= 400) throw new Error(`audio fetch failed (${res.status})`);
    const header = Object.entries(res.headers || {}).find(([k]) => k.toLowerCase() === 'content-range')?.[1] as string | undefined;
    const bytes = res.data instanceof ArrayBuffer ? res.data : (await ask({ type: 'base64', data: String(res.data) })).buffer;
    return { status: res.status, total: Number(/\/(\d+)/.exec(header || '')?.[1] || 0), bytes };
  }
  const res = await fetch(url, { signal, mode: 'cors', credentials: 'omit', headers: { Range: range } });
  if (!res.ok) throw new Error(`audio fetch failed (${res.status})`);
  // (cross-origin, Content-Range is readable only when the server exposes it; Content-Length always is)
  const total = Number(/\/(\d+)/.exec(res.headers.get('content-range') || '')?.[1] || (res.status === 200 && res.headers.get('content-length')) || 0);
  if (res.status === 200 && total > MAX_BYTES) throw new Error('audio too large to analyse');
  return { status: res.status, total, bytes: await res.arrayBuffer() };
}

/** The bytes of an audio URL, fetched apart from the playing element, in 1 MB ranges (3 at a time).
 *  Ranges matter: googlevideo sends an un-ranged download at about playback speed (measured 2026-11-29 through
 *  the dev proxy: 32 KB/s un-ranged vs 1 MB in 0.27 s per range), like the player's own requests. */
async function fetchBytes(url: string, signal: AbortSignal): Promise<ArrayBuffer> {
  const href = new URL(url, location.href).href;
  // the playing song comes through the MediaSource (catalog songs): its bytes, once complete, instead of a second
  // download that would compete with the song's own start
  const mine = await byteCache.whenComplete(href);
  if (signal.aborted) throw aborted();
  if (mine) return mine.slice().buffer;
  // Never a second download of a catalog song (its bytes come only from the stream above), and nothing extra while
  // Data saver is on or off Wi-Fi (2026-12-14 data use): the visualizer stays on its synthetic reaction then.
  if (/googlevideo\.com|\/__yt\/gv\//.test(href) || carefulWithData()) throw new Error('analysis: not downloading the song a second time');
  const first = await getRange(href, 0, CHUNK - 1, signal);
  if (first.status === 200 || (first.total && first.total <= first.bytes.byteLength)) return first.bytes; // whole file
  if (!first.total) {
    // 206 without a readable total (cross-origin servers that don't expose Content-Range): range after range
    // until one comes back short
    const parts = [new Uint8Array(first.bytes)];
    let at = first.bytes.byteLength;
    while (parts[parts.length - 1].byteLength === CHUNK) {
      if (at > MAX_BYTES) throw new Error('audio too large to analyse');
      const part = await getRange(href, at, at + CHUNK - 1, signal).catch((e) => {
        if (e?.name === 'AbortError') throw e;
        return { bytes: new ArrayBuffer(0) }; // 416 past the end
      });
      parts.push(new Uint8Array(part.bytes));
      at += part.bytes.byteLength;
    }
    const out = new Uint8Array(at);
    let o = 0;
    for (const p of parts) out.set(p, o), (o += p.byteLength);
    return out.buffer;
  }
  const total = first.total;
  if (total > MAX_BYTES) throw new Error('audio too large to analyse');
  const out = new Uint8Array(total);
  out.set(new Uint8Array(first.bytes), 0);
  const starts: number[] = [];
  for (let at = first.bytes.byteLength; at < total; at += CHUNK) starts.push(at);
  const worker = async () => {
    for (let at = starts.shift(); at !== undefined; at = starts.shift()) {
      if (signal.aborted) throw aborted();
      const part = await getRange(href, at, Math.min(total, at + CHUNK) - 1, signal);
      out.set(new Uint8Array(part.bytes).subarray(0, total - at), at);
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, worker));
  return out.buffer;
}

/** Fetch + decode + analyse one song. Rejects on any failure (the visualizer then stays synthetic). */
export async function analyse(key: string, url: string, signal: AbortSignal): Promise<VizTrack> {
  const t0 = performance.now();
  const bytes = await fetchBytes(url, signal);
  if (bytes.byteLength > MAX_BYTES) throw new Error('audio too large to analyse');
  const t1 = performance.now();
  if (signal.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
  const size = bytes.byteLength;
  const ctx = new OfflineAudioContext(1, 1, SAMPLE_RATE); // decodeAudioData resamples to the context's rate
  const audio = await ctx.decodeAudioData(bytes);
  const t2 = performance.now();
  if (signal.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
  if (audio.duration > MAX_SECONDS) throw new Error('song too long to analyse');
  // Copies (the AudioBuffer keeps its own memory), handed over to the worker without another copy
  const channels: Float32Array[] = [];
  for (let c = 0; c < Math.min(2, audio.numberOfChannels); c++) channels.push(audio.getChannelData(c).slice());
  const out = await ask(
    { type: 'analyse', channels, sampleRate: audio.sampleRate, fps: FPS, bands: BANDS, minDb: MIN_DB, maxDb: MAX_DB },
    channels.map((c) => c.buffer),
  );
  return {
    key,
    fps: FPS,
    bands: BANDS,
    frames: out.frames,
    duration: audio.duration,
    spectrum: out.spectrum,
    rms: out.rms,
    beats: out.beats,
    onset: out.onset,
    timing: { fetchMs: Math.round(t1 - t0), decodeMs: Math.round(t2 - t1), analyseMs: Math.round(out.analyseMs), bytes: size },
  };
}
