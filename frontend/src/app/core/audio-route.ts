// Shared rules for reading the sound of the <audio id="audioPlayer"> element (the Now Playing visualizer).
//
// Browser rules this file exists for:
//  - A MediaElementAudioSourceNode can be created only ONCE per element, and from then on the element's sound
//    goes ONLY through that AudioContext (the element no longer plays by itself).
//  - Audio from another origin that was loaded WITHOUT CORS is "tainted": once routed through Web Audio it
//    plays as SILENCE. With crossOrigin='anonymous' the browser does a CORS fetch instead, and a host without
//    CORS headers makes the element fail with an error (→ the player skips / falls back), never silence.
//  - A suspended AudioContext (no user gesture yet) also silences a routed element, so we only route into a
//    context that is 'running'.
//
// Who may be routed: only browsers (website + local development). Every source a browser plays is CORS-capable
// (checked 2026-11-29: Marrow's own files are same-origin; Cloudinary and iTunes previews send
// Access-Control-Allow-Origin: *; app-mode catalog audio in the browser is the same-origin /__yt/gv dev proxy
// or the local Django /api/v1/stream, which allows localhost origins). The native app is NEVER routed: there
// the catalog audio is a direct googlevideo URL without CORS, which would go silent (the visualizer analyses a
// separate copy of the bytes instead, viz-analysis.ts).
import { Capacitor } from '@capacitor/core';
import { environment } from '../../environments/environment';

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

export const audioRoute = {
  /** true once #audioPlayer has been connected to the visualizer's AudioContext (permanent for the page). */
  routed: false,
  /** The AudioContext the element is routed through (its sink must follow the element's output device). */
  context: null as AudioContext | null,
  /** May this platform route the element through Web Audio at all? */
  canRoute: !isNative,
};

/** Is this URL served with CORS headers (or same-origin), so routed playback stays audible? */
export function corsSafe(url: string): boolean {
  if (!url) return false;
  try {
    const u = new URL(url, location.href);
    if (u.protocol === 'blob:' || u.protocol === 'data:') return true;
    if (u.origin === location.origin) return true;
    if (apiOrigin && u.origin === apiOrigin) return true;
    return CORS_HOSTS.some((re) => re.test(u.hostname));
  } catch {
    return false;
  }
}

/** The crossOrigin value to load a URL with on #audioPlayer (and the preload warmer, so they share the cache).
 *  Native: never (keeps native playback exactly as before). Browser: 'anonymous' for CORS-capable sources, and for
 *  EVERY source once the element is routed (an unexpected non-CORS host then errors instead of playing silence). */
export function crossOriginFor(url: string): 'anonymous' | null {
  if (!audioRoute.canRoute) return null;
  if (audioRoute.routed) return 'anonymous';
  return corsSafe(url) ? 'anonymous' : null;
}

/** Apply crossOriginFor to an element before its src is set. */
export function prepareCrossOrigin(el: HTMLMediaElement, url: string): void {
  const mode = crossOriginFor(url);
  if (mode) el.crossOrigin = mode;
  else el.removeAttribute('crossorigin');
}
