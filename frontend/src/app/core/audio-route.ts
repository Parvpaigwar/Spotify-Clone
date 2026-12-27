// Shared rules for reading / processing the sound of the <audio id="audioPlayer"> element (the Now Playing
// visualizer and the equalizer, playback/equalizer/).
//
// Browser rules this file exists for:
//  - A MediaElementAudioSourceNode can be created only ONCE per element, and from then on the element's sound
//    goes ONLY through that AudioContext (the element no longer plays by itself). So there is ONE graph, built here
//    (routeElement): element → source → input ─(equalizer chain, or straight)→ output → speakers. The visualizer
//    taps `output` with an AnalyserNode; the equalizer inserts its nodes between `input` and `output`.
//  - Audio from another origin that was loaded WITHOUT CORS is "tainted": once routed through Web Audio it
//    plays as SILENCE. With crossOrigin='anonymous' the browser does a CORS fetch instead, and a host without
//    CORS headers makes the element fail with an error (→ the player skips / falls back), never silence.
//  - A suspended AudioContext (no user gesture yet) also silences a routed element, so we only route into a
//    context that is 'running' (and resume it whenever the element plays, see keepRunning).
//
// Who may be routed:
//  - Browsers (website + local development): every source a browser plays is CORS-capable (checked 2026-11-29:
//    Marrow's own files are same-origin; Cloudinary and iTunes previews send Access-Control-Allow-Origin: *;
//    app-mode catalog audio in the browser is the same-origin /__yt/gv dev proxy, the Marrow bridge (CORS for
//    Marrow's sites) or the local Django /api/v1/stream, which allows localhost origins).
//  - The native app only when the element plays SAME-ORIGIN bytes: googlevideo answers CORS only for YouTube's
//    own origins (checked 2026-12-05 with curl: Origin https://music.youtube.com → Access-Control-Allow-Origin;
//    https://localhost, capacitor://localhost, http://localhost:4301, https://marrow.fly.dev, null → no CORS
//    header at all; OPTIONS → 400). So a direct googlevideo URL can never be routed in the app. When the equalizer
//    is on, the app feeds the element through a MediaSource instead (playback/equalizer/byte-stream.ts: the bytes
//    come over CapacitorHttp, the element plays a same-origin blob: URL), which can be routed. The visualizer by
//    itself still never routes in the app (it analyses a separate copy of the bytes, audio-analysis-track.ts).
import { Capacitor } from '@capacitor/core';
import { environment } from '../../environments/environment';
import { playLog } from '../playback/playback-log';

const isNative = (() => {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
})();

/** Hosts known to answer CORS requests for audio (see above). */
const CORS_HOSTS = [/^res\.cloudinary\.com$/i, /(^|\.)itunes\.apple\.com$/i, /(^|\.)mzstatic\.com$/i];
const apiOrigin = (() => {
  try {
    return new URL(environment.apiBase).origin;
  } catch {
    return '';
  }
})();

export interface RouteGraph {
  ctx: AudioContext;
  source: MediaElementAudioSourceNode;
  /** Everything the element plays arrives here (the equalizer's chain starts after it). */
  input: GainNode;
  /** The processed sound, connected to the speakers (the visualizer's analyser taps it). */
  output: GainNode;
}

export const audioRoute = {
  /** true once #audioPlayer has been connected to the AudioContext (permanent for the page). */
  routed: false,
  /** The AudioContext the element is routed through (its sink must follow the element's output device). */
  context: null as AudioContext | null,
  /** The one graph (null until routed). */
  graph: null as RouteGraph | null,
  /** May the VISUALIZER route the element by itself? (browsers only; the app uses a separate copy of the bytes) */
  canRoute: !isNative,
  /** Running in the native app (the equalizer routes there only with same-origin MediaSource bytes). */
  native: isNative,
  /** The equalizer wants the element routed (then the app loads CORS-capable sources in CORS mode too). */
  wanted: false,
};

/** The shared AudioContext (created on first use; 'playback' latency = fewer glitches on phones). The app asks for a
 *  bigger output buffer still (NATIVE_LATENCY_S): Android starves a backgrounded app's audio thread, and every late
 *  render quantum is a crackle when the buffer is small (2026-12-27: "the sound breaks up in the background",
 *  equalizer on). Music only, no video to keep in sync; the lyrics follow the element's clock (≈ 0.1 s early at most). */
const NATIVE_LATENCY_S = 0.15;
export function audioContext(): AudioContext | null {
  if (audioRoute.context) return audioRoute.context;
  const Ctx = window.AudioContext || (window as any).webkitAudioContext;
  if (!Ctx) return null;
  try {
    audioRoute.context = new Ctx({ latencyHint: isNative ? NATIVE_LATENCY_S : 'playback' });
  } catch {
    audioRoute.context = new Ctx({ latencyHint: 'playback' });
  }
  return audioRoute.context;
}

/** Is the element's CURRENT source safe to route (would it stay audible)? */
export function routeSafe(el: HTMLMediaElement): boolean {
  const src = el.currentSrc || el.src || '';
  if (!src) return false;
  try {
    const u = new URL(src, location.href);
    if (u.protocol === 'blob:' || u.protocol === 'data:' || u.origin === location.origin) return true;
  } catch {
    return false;
  }
  return el.crossOrigin === 'anonymous' && corsSafe(src);
}

let routing: Promise<RouteGraph | null> | null = null;

/** Connect the element to the shared graph once. Resolves null when it can't be done safely right now (source not
 *  route-safe, no Web Audio, context still suspended: no user gesture yet). Never routes into a suspended context. */
export function routeElement(el: HTMLMediaElement): Promise<RouteGraph | null> {
  if (audioRoute.graph) return Promise.resolve(audioRoute.graph);
  if (routing) return routing;
  if (!routeSafe(el)) return Promise.resolve(null);
  const ctx = audioContext();
  if (!ctx) return Promise.resolve(null);
  routing = ctx
    .resume()
    .catch(() => {})
    .then(() => {
      routing = null;
      if (audioRoute.graph) return audioRoute.graph;
      if (ctx.state !== 'running' || !routeSafe(el)) return null;
      const source = ctx.createMediaElementSource(el);
      const input = ctx.createGain();
      const output = ctx.createGain();
      source.connect(input);
      input.connect(output);
      output.connect(ctx.destination);
      audioRoute.routed = true;
      audioRoute.graph = { ctx, source, input, output };
      const sink = (el as any).sinkId;
      if (sink && (ctx as any).setSinkId) (ctx as any).setSinkId(sink).catch(() => {});
      keepRunning(el, ctx);
      console.info('[audio] player routed through Web Audio');
      return audioRoute.graph;
    });
  return routing;
}

/** A routed element plays only while the context runs: resume it whenever the element plays or the context gets
 *  suspended / interrupted by the system while music should be playing (phone calls, background, iOS). */
function keepRunning(el: HTMLMediaElement, ctx: AudioContext): void {
  const kick = () => {
    if (ctx.state !== 'running' && !el.paused) ctx.resume().catch(() => {});
  };
  el.addEventListener('play', () => ctx.state !== 'running' && ctx.resume().catch(() => {}));
  el.addEventListener('playing', kick);
  ctx.addEventListener('statechange', () => {
    if (ctx.state === 'running' || el.paused) return;
    console.info(`[audio] context ${ctx.state} while playing: resuming`);
    playLog('audio', `context ${ctx.state} while playing (${document.visibilityState}): resuming`);
    kick();
    setTimeout(kick, 400);
  });
  document.addEventListener('visibilitychange', () => {
    kick();
    glitches(ctx, el, document.visibilityState === 'hidden' ? 'went to the background' : 'back on screen');
  });
  window.addEventListener('pointerdown', kick, { capture: true, passive: true });
  // routed sound that breaks up (an audio thread too late for the output) shows in the playback log, where the
  // browser reports it (AudioContext.playoutStats; nothing elsewhere)
  setInterval(() => !el.paused && glitches(ctx, el, document.visibilityState), 30_000);
}

let lastFallback = -1;
/** Log the output's dropouts since the last look (fallback frames = silence the audio thread didn't deliver in time). */
function glitches(ctx: AudioContext, el: HTMLMediaElement, when: string): void {
  const st = (ctx as any).playoutStats;
  if (!st || typeof st.fallbackFramesEvents !== 'number') return;
  const n = st.fallbackFramesEvents;
  const first = lastFallback < 0;
  const more = first ? 0 : n - lastFallback;
  lastFallback = n;
  if (more > 0 || (first && when !== 'visible')) {
    const lat = typeof st.averageLatency === 'number' ? `, latency ${Math.round(st.averageLatency)} ms` : ''; // (ms)
    playLog('audio', `${more} dropouts (${Math.round(st.fallbackFramesDuration || 0)} ms in all)${lat}; ${when}, ${el.paused ? 'paused' : 'playing'}, base ${Math.round(ctx.baseLatency * 1000)} ms`, more > 5);
  }
}

/** Is this URL served with CORS headers (or same-origin), so routed playback stays audible? */
export function corsSafe(url: string): boolean {
  if (!url) return false;
  try {
    const u = new URL(url, location.href);
    if (u.protocol === 'blob:' || u.protocol === 'data:') return true;
    if (u.origin === location.origin) return true;
    if (apiOrigin && u.origin === apiOrigin) return true;
    // the Marrow bridge on this computer (frontend/bridge, 127.0.0.1:47171): CORS for Marrow's sites
    if (/^(127\.0\.0\.1|localhost)$/.test(u.hostname) && u.pathname.startsWith('/__yt/')) return true;
    return CORS_HOSTS.some((re) => re.test(u.hostname));
  } catch {
    return false;
  }
}

/** The crossOrigin value to load a URL with on #audioPlayer (and the preload warmer, so they share the cache).
 *  Native: never (keeps native playback exactly as before). Browser: 'anonymous' for CORS-capable sources, and for
 *  EVERY source once the element is routed (an unexpected non-CORS host then errors instead of playing silence). */
export function crossOriginFor(url: string): 'anonymous' | null {
  // native: nothing changes until the equalizer wants routing (then CORS hosts such as Cloudinary / iTunes previews
  // must load in CORS mode, or they would be silent once routed; googlevideo goes through the MediaSource instead)
  if (!audioRoute.canRoute && !audioRoute.routed && !audioRoute.wanted) return null;
  if (audioRoute.routed) return 'anonymous';
  return corsSafe(url) ? 'anonymous' : null;
}

/** Apply crossOriginFor to an element before its src is set. */
export function prepareCrossOrigin(el: HTMLMediaElement, url: string): void {
  const mode = crossOriginFor(url);
  if (mode) el.crossOrigin = mode;
  else el.removeAttribute('crossorigin');
}
