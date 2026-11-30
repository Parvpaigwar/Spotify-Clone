// App update checker (native builds only; the website is always the latest). At most every 6 hours it asks GitHub's
// free Releases API for the latest release (unauthenticated: 60 requests / hour / IP) and compares its tag with the
// app's own version (package.json → scripts/env.mjs → environment.appVersion). Every newer release is a HARD update
// (non-dismissible popup, installed in-app by core/updater.ts) unless its notes contain "[optional]".
// Framework-free: tested in Node by test/resilience.mjs; ui/update-popup.component.ts shows the result.
import { deviceStore, logEvent, now } from './device/health';
import { getTransport } from './device/http';

export const CHECK_EVERY_MS = 6 * 3600 * 1000;
/** a newer release without its APK yet (CI still uploading) is asked again soon instead of after 6 h */
const RECHECK_NO_APK_MS = 10 * 60 * 1000;
export const OPTIONAL_MARK = /\[optional\]/i;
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
  /** release notes (plain text, trimmed, without the [optional] mark) */
  notes: string;
  /** the *.apk asset itself (null = release has no APK: never shown) */
  apkUrl?: string | null;
  /** asset SHA-256 hex from GitHub's asset.digest ("sha256:…"), null when GitHub gave none */
  sha256?: string | null;
  /** asset size in bytes */
  size?: number | null;
  /** notes contained "[optional]": the old dismissible popup instead of a hard update */
  optional?: boolean;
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
  const body = typeof r.body === 'string' ? r.body.replace(/\r/g, '') : '';
  const notes = body.replace(OPTIONAL_MARK, '').replace(/[ \t]+\n/g, '\n').trim().slice(0, 1200);
  const digest = typeof apk?.digest === 'string' ? /^sha256:([0-9a-f]{64})$/i.exec(apk.digest.trim()) : null;
  return {
    tag: r.tag_name,
    name: r.name || r.tag_name,
    url: apk?.browser_download_url || page,
    pageUrl: page,
    notes,
    apkUrl: apk?.browser_download_url || null,
    sha256: digest ? digest[1].toLowerCase() : null,
    size: typeof apk?.size === 'number' && apk.size > 0 ? apk.size : null,
    optional: OPTIONAL_MARK.test(body),
  };
}

interface State {
  checkedAt: number;
  latest: ReleaseInfo | null;
}

/**
 * The newer release, or null (up to date / no release yet / error). Asks GitHub at most once per CHECK_EVERY_MS
 * (every 10 min while the newer release has no APK yet); in between, the last answer is reused. force: ignore that.
 */
export async function checkForUpdate(appVersion: string, releasesUrl: string, fetcher: JsonFetcher = defaultFetcher, force = false): Promise<ReleaseInfo | null> {
  let state: State | null = null;
  try {
    state = JSON.parse(deviceStore.get(STATE_KEY) || 'null');
  } catch {
    state = null;
  }
  const every = state?.latest && !state.latest.apkUrl && isNewer(state.latest.tag, appVersion) ? RECHECK_NO_APK_MS : CHECK_EVERY_MS;
  if (force || !state || now() - state.checkedAt >= every) {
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
  /** optional release ("[optional]" in its notes): dismissible, Later = snooze 24 h */
  | { kind: 'available'; release: ReleaseInfo }
  /**
   * hard update, cannot be dismissed. reason 'release' = a newer release with an APK; 'recipe' = below the recipe's
   * minAppVersion. release = the newer release to install in-app (null → only "Download in browser" with url).
   */
  | { kind: 'required'; reason?: 'release' | 'recipe'; minVersion: string; url: string; message: string | null; release: ReleaseInfo | null };

/** The APK link of a release (older cached answers have only url). */
export const apkOf = (r: ReleaseInfo | null | undefined): string | null => (r ? r.apkUrl ?? (/\.apk$/i.test(r.url) ? r.url : null) : null);

/**
 * Which popup to show. Sources of truth: the latest GitHub release (tag + *.apk asset + notes) and marrow-recipe.json's
 * minAppVersion (+ message). Every newer release WITH an APK is a hard update unless its notes say "[optional]"; a
 * newer release without an APK (CI still uploading it) shows nothing yet; below minAppVersion is always hard.
 */
export function popupState(appVersion: string, latest: ReleaseInfo | null, minAppVersion: string | null, message: string | null, fallbackUrl: string): UpdatePopup {
  const installable = latest && isNewer(latest.tag, appVersion) && apkOf(latest) ? latest : null;
  if (minAppVersion && compareVersions(minAppVersion, appVersion) === 1) {
    return { kind: 'required', reason: 'recipe', minVersion: minAppVersion, url: installable?.url || latest?.url || fallbackUrl, message, release: installable };
  }
  if (!installable) return { kind: 'none' };
  if (installable.optional) return isSnoozed(installable.tag) ? { kind: 'none' } : { kind: 'available', release: installable };
  return { kind: 'required', reason: 'release', minVersion: installable.tag.replace(/^v/i, ''), url: installable.url, message: null, release: installable };
}
