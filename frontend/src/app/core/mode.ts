// Which music pipeline this copy of Marrow runs (a research project: the two are compared side by side).
//  - 'web':    the website. Song list from iTunes Search, full songs from the YouTube Data API + IFrame player
//              (the original Marrow). Browsers can't call YouTube Music's internal API (CORS), and a server
//              calling it gets blocked from cloud IPs, so the website keeps the official API.
//  - 'app':    the Android / iOS / desktop app. YouTube Music's internal API (InnerTube) is called from the
//              device itself (core/device/), so every request comes from the listener's own IP, like SimpMusic.
//              The Django server (Fly.io) only keeps accounts, likes, playlists, stats and non-YouTube lyrics.
// (Until 2026-11-28 there was a third, 'server': Django fetched YouTube Music. Removed from the app at the user's
// request; the backend code is still there for research, off on Fly with YOUTUBE_PIPELINE=false.)
// Chosen once at startup: native app → 'app', browser → 'web'. The Mode switch (gear menu / Settings page) can
// override it, stored in localStorage marrowModeLS; switching reloads the page. The switch is shown on a local dev
// server and, on the live site, only to Marrow ADMINS (server `isAdmin` = Django is_staff; remembered in
// marrowAdminLS so the right mode applies at startup). An admin's App mode on the live website needs the Marrow
// bridge running on their own computer (frontend/bridge): YouTube is never called from Marrow's server.
import { isDevMode } from '@angular/core';
import { Capacitor } from '@capacitor/core';

export type MarrowMode = 'web' | 'app';
export const MODES: { id: MarrowMode; label: string; hint: string }[] = [
  { id: 'web', label: 'Web', hint: 'the website: iTunes + the official video API' },
  { id: 'app', label: 'App', hint: 'the app: music fetched on this device' },
];

const KEY = 'marrowModeLS';
const ADMIN_KEY = 'marrowAdminLS';
const readAdmin = (): boolean => {
  try {
    return localStorage.getItem(ADMIN_KEY) === '1';
  } catch {
    return false;
  }
};
const isLocalHost = () => ['localhost', '127.0.0.1'].includes(location.hostname) && location.port !== '';

/** The mode chosen by platform alone. */
export const detectedMode = (): MarrowMode => (Capacitor.isNativePlatform() ? 'app' : 'web');

const DEV = isDevMode() || isLocalHost();

/** The Mode switch: shown in dev builds / on a local dev server, and to admins on the live site. */
export const MODE_SWITCH = DEV || readAdmin();

/** Called with the server's answer (login, signup, /auth/me, logout). A change reloads the page on the live site,
 *  so the switch appears / disappears and a non-admin never keeps an admin's mode override. */
export const setAdmin = (admin: boolean): void => {
  if (admin === readAdmin()) return;
  try {
    if (admin) localStorage.setItem(ADMIN_KEY, '1');
    else {
      localStorage.removeItem(ADMIN_KEY);
      if (!DEV) localStorage.removeItem(KEY);
    }
  } catch {}
  if (!DEV) location.reload();
};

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
