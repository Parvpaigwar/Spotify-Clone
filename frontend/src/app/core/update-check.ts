// App update checker (native builds only; the website is always the latest). At most once a day it asks GitHub's
// free Releases API for the latest release (unauthenticated: 60 requests / hour / IP) and compares its tag with the
// app's own version (package.json → scripts/env.mjs → environment.appVersion). Framework-free: tested in Node by
// test/resilience.mjs; UpdateBannerComponent shows the result.
import { deviceStore, logEvent, now } from './device/health';
import { getTransport } from './device/http';

export const CHECK_EVERY_MS = 24 * 3600 * 1000;
const STATE_KEY = 'marrowUpdateCheckLS';
const SNOOZE_KEY = 'marrowUpdateSnoozeLS';

/** semver compare: 1 if a > b, -1 if a < b, 0 if equal; a leading "v" is ignored, a pre-release sorts before its
 * release (1.4.0-beta.1 < 1.4.0). Unparseable → null. */
export function compareVersions(a: string, b: string): number | null {
  const parse = (v: string) => /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+.*)?$/.exec(String(v || '').trim());
  const x = parse(a);
  const y = parse(b);
  if (!x || !y) return null;
  for (let i = 1; i <= 3; i++) {
    const d = Number(x[i]) - Number(y[i]);
    if (d) return d > 0 ? 1 : -1;
  }
  const [pa, pb] = [x[4], y[4]];
  if (!pa && !pb) return 0;
  if (!pa) return 1;
  if (!pb) return -1;
  const sa = pa.split('.');
  const sb = pb.split('.');
  for (let i = 0; i < Math.max(sa.length, sb.length); i++) {
    if (sa[i] === undefined) return -1;
    if (sb[i] === undefined) return 1;
    const na = /^\d+$/.test(sa[i]);
    const nb = /^\d+$/.test(sb[i]);
    if (na && nb && Number(sa[i]) !== Number(sb[i])) return Number(sa[i]) > Number(sb[i]) ? 1 : -1;
    if (na !== nb) return na ? -1 : 1;
    if (!na && sa[i] !== sb[i]) return sa[i] > sb[i] ? 1 : -1;
  }
  return 0;
}

export const isNewer = (candidate: string, current: string): boolean => compareVersions(candidate, current) === 1;

export interface ReleaseInfo {
  tag: string;
  name: string;
  /** the APK asset when the release has one, else the release page */
  url: string;
  pageUrl: string;
  /** release notes (plain text, trimmed) */
  notes: string;
}

export type JsonFetcher = (url: string) => Promise<{ status: number; json: () => Promise<any> }>;

const defaultFetcher: JsonFetcher = async (url) => {
  const res = await getTransport().request(url, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'marrow-app' },
    timeoutMs: 15000,
  });
  return { status: res.status, json: () => res.json() };
};

export function releaseFromApi(r: any): ReleaseInfo | null {
  if (!r || typeof r.tag_name !== 'string' || r.draft || r.prerelease) return null;
  const apk = (r.assets || []).find((a: any) => /\.apk$/i.test(a?.name || '') && typeof a.browser_download_url === 'string');
  const page = typeof r.html_url === 'string' ? r.html_url : '';
  const notes = typeof r.body === 'string' ? r.body.replace(/\r/g, '').trim().slice(0, 600) : '';
  return { tag: r.tag_name, name: r.name || r.tag_name, url: apk?.browser_download_url || page, pageUrl: page, notes };
}

interface State {
  checkedAt: number;
  latest: ReleaseInfo | null;
}

/**
 * The newer release, or null (up to date / no release yet / error). Asks GitHub at most once per CHECK_EVERY_MS;
 * in between, the last answer is reused. force: ignore the daily limit (tests).
 */
export async function checkForUpdate(appVersion: string, releasesUrl: string, fetcher: JsonFetcher = defaultFetcher, force = false): Promise<ReleaseInfo | null> {
  let state: State | null = null;
  try {
    state = JSON.parse(deviceStore.get(STATE_KEY) || 'null');
  } catch {
    state = null;
  }
  if (force || !state || now() - state.checkedAt >= CHECK_EVERY_MS) {
    try {
      const res = await fetcher(releasesUrl);
      // 404 = the repo has no release yet: a normal answer
      const latest = res.status === 200 ? releaseFromApi(await res.json()) : null;
      if (res.status !== 200 && res.status !== 404) throw new Error(`HTTP ${res.status}`);
      state = { checkedAt: now(), latest };
      deviceStore.set(STATE_KEY, JSON.stringify(state));
    } catch (e: any) {
      logEvent({ kind: 'update', code: 'CHECK_FAILED', note: String(e?.message || e) });
      // try again next launch, keep the last known answer
      state = { checkedAt: state?.checkedAt ?? 0, latest: state?.latest ?? null };
    }
  }
  const latest = state?.latest;
  return latest && isNewer(latest.tag, appVersion) ? latest : null;
}

// "Later" snoozes the popup for 24 h (any release); a newer tag than the snoozed one shows it again at once.
const SNOOZE_MS = 24 * 3600 * 1000;
export function snoozeUpdate(tag: string): void {
  deviceStore.set(SNOOZE_KEY, JSON.stringify({ tag, until: now() + SNOOZE_MS }));
}
export function isSnoozed(tag: string): boolean {
  try {
    const s = JSON.parse(deviceStore.get(SNOOZE_KEY) || 'null');
    return !!s && s.until > now() && compareVersions(tag, s.tag) !== 1;
  } catch {
    return false;
  }
}

export type UpdatePopup =
  | { kind: 'none' }
  | { kind: 'available'; release: ReleaseInfo }
  | { kind: 'required'; minVersion: string; url: string; message: string | null; release: ReleaseInfo | null };

/**
 * Which popup to show. Single source of truth: the latest GitHub release (its tag + *.apk asset) for "a new Marrow is
 * out", and marrow-recipe.json's minAppVersion (+ message) for "please update" (not dismissible).
 */
export function popupState(appVersion: string, latest: ReleaseInfo | null, minAppVersion: string | null, message: string | null, fallbackUrl: string): UpdatePopup {
  if (minAppVersion && compareVersions(minAppVersion, appVersion) === 1) {
    return { kind: 'required', minVersion: minAppVersion, url: latest?.url || fallbackUrl, message, release: latest };
  }
  if (latest && isNewer(latest.tag, appVersion) && !isSnoozed(latest.tag)) return { kind: 'available', release: latest };
  return { kind: 'none' };
}
