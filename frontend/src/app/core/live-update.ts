// Live (over-the-air) updates of the Android app's web code (user decision 2026-11-30: "listeners shouldn't have to
// update by hand; whatever we merge should reach them by itself").
//  - Every push to main builds the web app (.github/workflows/web-bundle.yml) and publishes it as a zip + bundle.json
//    on the GitHub pre-release `web-bundle` (free; a pre-release never becomes "latest", so the APK update check in
//    update-check.ts and the landing page's download button are not affected).
//  - The app (native only) checks bundle.json at launch and on return to the foreground (at most every 30 min),
//    downloads a newer bundle in the background with @capgo/capacitor-updater (sha256-checked) and switches to it on
//    the next launch, or when the listener comes back to the app while nothing is playing. Never mid-song.
//  - A bundle is only used by the APK it was built for (bundle.json `nativeVersion` = the APK's version): native
//    changes (Java plugins, permissions, icons) still ship as a new APK through the in-app update popup, and the
//    plugin drops downloaded bundles when a new APK is installed (resetWhenUpdate, capacitor.config.ts).
//  - notifyAppReady() at every launch: a bundle that can't even start is rolled back to the previous one by the plugin.
//  - No data leaves the phone except the two GitHub downloads (the plugin's stats are switched off in the config).
import { Capacitor, CapacitorHttp } from '@capacitor/core';
import { App } from '@capacitor/app';
import { CapacitorUpdater } from '@capgo/capacitor-updater';
import { environment } from '../../environments/environment';
import { afterStartup } from './idle';

const MANIFEST_URL = 'https://github.com/Parvpaigwar/Spotify-Clone/releases/download/web-bundle/bundle.json';
const PENDING_KEY = 'marrowWebBundlePendingLS'; // id of a downloaded bundle waiting to be switched to
const LAST_CHECK_KEY = 'marrowWebBundleCheckLS';
const CHECK_EVERY_MS = 30 * 60 * 1000;

export interface BundleManifest {
  version: string;
  url: string;
  checksum?: string;
  nativeVersion: string;
}

const clean = (v: string | undefined | null) => String(v || '').trim().replace(/^v/i, '');

/** Should this phone take the bundle? (pure, for tests) */
export function wantsBundle(manifest: BundleManifest | null, nativeVersion: string, currentBundleVersion: string): boolean {
  if (!manifest?.version || !manifest.url || !/^https:\/\//.test(manifest.url)) return false;
  if (clean(manifest.nativeVersion) !== clean(nativeVersion)) return false; // built for another APK
  return manifest.version !== currentBundleVersion;
}

let started = false;

/** Start live updates (call once at startup). isPlaying: never switch bundles while music plays. */
export function startLiveUpdates(isPlaying: () => boolean): void {
  if (started || !Capacitor.isNativePlatform() || !Capacitor.isPluginAvailable('CapacitorUpdater')) return;
  started = true;
  // This bundle started fine (else the plugin rolls back to the previous one)
  CapacitorUpdater.notifyAppReady().catch(() => {});
  // A bundle downloaded last time: switch now, before anything plays (the app is just starting)
  void applyPending(() => false);
  afterStartup(() => void check(), 8000); // let the app settle first (outside Angular, never mid-scroll: core/idle.ts)
  App.addListener('resume', () => {
    void applyPending(isPlaying);
    void check();
  }).catch(() => {});
}

async function applyPending(isPlaying: () => boolean): Promise<void> {
  const id = read(PENDING_KEY);
  if (!id || isPlaying()) return;
  try {
    const { bundle } = await CapacitorUpdater.current();
    if (bundle?.id === id) return void localStorage.removeItem(PENDING_KEY);
    localStorage.removeItem(PENDING_KEY); // tried once: a bundle that fails to switch isn't retried forever
    await CapacitorUpdater.set({ id }); // reloads the web view with the new code
  } catch {}
}

async function check(force = false): Promise<void> {
  const last = Number(read(LAST_CHECK_KEY) || 0);
  if (!force && Date.now() - last < CHECK_EVERY_MS) return;
  write(LAST_CHECK_KEY, String(Date.now()));
  try {
    const [{ bundle }, info] = await Promise.all([CapacitorUpdater.current(), App.getInfo()]);
    const nativeVersion = info.version || environment.appVersion;
    // native request: no CORS, and it follows GitHub's redirect to the download host. First this APK's own manifest
    // (manifest-<apk version>.json: web-bundle.yml publishes one per supported APK), else the shared bundle.json
    // (what older code reads).
    const get = async (url: string) => {
      const res = await CapacitorHttp.get({ url: `${url}?t=${Date.now()}`, responseType: 'json' });
      if (res.status !== 200) return null;
      return (typeof res.data === 'string' ? JSON.parse(res.data) : res.data) as BundleManifest;
    };
    const manifest = (await get(MANIFEST_URL.replace(/bundle\.json$/, `manifest-${nativeVersion}.json`)).catch(() => null)) || (await get(MANIFEST_URL));
    if (!manifest) return;
    if (!wantsBundle(manifest, nativeVersion, bundle?.version || 'builtin')) return;
    // Already downloaded earlier (e.g. the switch was postponed)?
    const { bundles } = await CapacitorUpdater.list();
    const have = bundles.find((b) => b.version === manifest.version && b.status !== 'error');
    const next = have || (await CapacitorUpdater.download({ url: manifest.url, version: manifest.version, checksum: manifest.checksum }));
    write(PENDING_KEY, next.id);
  } catch {
    // offline / GitHub down / bad zip: try again later; the current code keeps working
  }
}

const read = (k: string) => {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
};
const write = (k: string, v: string) => {
  try {
    localStorage.setItem(k, v);
  } catch {}
};
