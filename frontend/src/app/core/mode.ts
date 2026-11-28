// Which music pipeline this copy of Marrow runs (a research project: the two are compared side by side).
//  - 'web':    the website. Song list from iTunes Search, full songs from the YouTube Data API + IFrame player
//              (the original Marrow). Browsers can't call YouTube Music's internal API (CORS), and a server
//              calling it gets blocked from cloud IPs, so the website keeps the official API.
//  - 'app':    the Android / iOS / desktop app. YouTube Music's internal API (InnerTube) is called from the
//              device itself (core/device/), so every request comes from the listener's own IP, like SimpMusic.
//              The Django server (Fly.io) only keeps accounts, likes, playlists, stats and non-YouTube lyrics.
// (Until 2026-11-28 there was a third, 'server': Django fetched YouTube Music. Removed from the app at the user's
// request; the backend code is still there for research, off on Fly with YOUTUBE_PIPELINE=false.)
// Chosen once at startup: native app → 'app', browser → 'web'. Local development can override it with the
// Mode switch (Settings menu / Settings page), stored in localStorage marrowModeLS; switching reloads the page.
import { isDevMode } from '@angular/core';
import { Capacitor } from '@capacitor/core';

export type MarrowMode = 'web' | 'app';
export const MODES: { id: MarrowMode; label: string; hint: string }[] = [
  { id: 'web', label: 'Web', hint: 'the website: iTunes + the official video API' },
  { id: 'app', label: 'App', hint: 'the app: music fetched on this device' },
];

const KEY = 'marrowModeLS';
const isLocalHost = () => ['localhost', '127.0.0.1'].includes(location.hostname) && location.port !== '';

/** The mode chosen by platform alone. */
export const detectedMode = (): MarrowMode => (Capacitor.isNativePlatform() ? 'app' : 'web');

/** The Mode switch is a development tool: shown in dev builds and on a local dev server, never on the live site. */
export const MODE_SWITCH = isDevMode() || isLocalHost();

const read = (): MarrowMode => {
  if (!MODE_SWITCH) return detectedMode();
  try {
    const saved = localStorage.getItem(KEY) as MarrowMode;
    return MODES.some((m) => m.id === saved) ? saved : detectedMode();
  } catch {
    return detectedMode();
  }
};

export const MODE: MarrowMode = read();
export const isWeb = MODE === 'web';
export const isApp = MODE === 'app';

export const setMode = (mode: MarrowMode): void => {
  if (mode === MODE) return;
  localStorage.setItem(KEY, mode);
  location.reload();
};
