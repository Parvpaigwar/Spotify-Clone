// Catalog answers kept across app launches (2026-12-14 data use): reopening Marrow within PERSIST times reuses the
// home feed, genre-row searches, artist / album pages instead of asking the catalog again. Cache Storage (async, not
// localStorage: answers are 10–100 KB each), one entry per key + listener scope; entries carry their save time.
// No Cache Storage (Node tests, the YouTube watch, old WebViews) → nothing is kept, everything works as before.
const NAME = 'marrow-catalog-v1';
const MAX = 160; // entries; the oldest go first
const url = (key: string) => `https://catalog.marrow.invalid/${encodeURIComponent(key)}`;
const store = (): Promise<Cache> | null => {
  try {
    return typeof caches !== 'undefined' && (globalThis as any).isSecureContext !== false ? caches.open(NAME) : null;
  } catch {
    return null;
  }
};

/** The saved answer for `key` if younger than maxAgeS, else undefined. Never throws. */
export async function readPersisted<T>(key: string, maxAgeS: number): Promise<T | undefined> {
  try {
    const c = await store();
    const res = c && (await c.match(url(key)));
    if (!res) return undefined;
    const at = Number(res.headers.get('x-saved-at') || 0);
    if (!at || Date.now() - at > maxAgeS * 1000 || Date.now() < at) return undefined;
    return (await res.json()) as T;
  } catch {
    return undefined;
  }
}

let writes = 0;
/** Save an answer (fire and forget). */
export function writePersisted(key: string, value: unknown): void {
  void (async () => {
    try {
      const c = await store();
      if (!c) return;
      await c.put(url(key), new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json', 'x-saved-at': String(Date.now()) } }));
      if (++writes % 20 === 0) {
        const keys = await c.keys();
        for (const k of keys.slice(0, Math.max(0, keys.length - MAX))) await c.delete(k); // insertion order ≈ oldest first
      }
    } catch {}
  })();
}

/** Forget everything (tests). */
export async function clearPersisted(): Promise<void> {
  try {
    if (typeof caches !== 'undefined') await caches.delete(NAME);
  } catch {}
}
