// InnerTube client identities for the on-device engine (port of backend/providers/youtube/clients.py).
// One JSON-serializable "recipe" that marrow-recipe.json (remote-recipe.ts, fetched from GitHub) overrides via
// setRecipe without an app release.
// Versions go stale: when requests start failing, refresh them first.

export interface ClientRecipe {
  /** Fields of context.client (clientName, clientVersion, device fields ...). hl/gl/visitorData are added per request. */
  context: Record<string, string>;
  /** X-YouTube-Client-Name */
  xClientName: number;
  userAgent: string;
  /** youtubei/v1 base URL the client talks to */
  base: string;
  origin: string | null;
  referer: string | null;
  /** send gl in context.client */
  withGl: boolean;
}

export interface Recipe {
  /** WEB_REMIX: search, browse, next, suggestions */
  catalog: ClientRecipe;
  /** VISIONOS: the primary /player client (direct audio URLs, no JS player needed); captions use it too */
  player: ClientRecipe;
  /** /player clients tried in this order (AudioResolver, with a per-client circuit breaker in health.ts). Only
   * clients whose audio URLs need no signature / n solving belong here. Empty → [player]. */
  playerClients: ClientRecipe[];
  /** Remote kill switch (marrow-recipe.json "killSwitch"): when set, no audio is resolved and this is the message. */
  playbackDisabled: string | null;
  hl: string;
  gl: string;
  /** sw.js_data: where the anonymous visitorData id comes from */
  visitorUrl: string;
  /** seconds a visitorData id is reused */
  visitorTtlS: number;
  requestTimeoutMs: number;
}

export const CHROME_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
const VISIONOS_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15';
const IOS_PRODUCER_UA = 'com.google.ios.youtubeproducer/0.147.945 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)';

const VISIONOS: ClientRecipe = {
  context: {
    clientName: 'VISIONOS',
    clientVersion: '1.02',
    deviceMake: 'Apple',
    deviceModel: 'RealityDevice17,1',
    userAgent: VISIONOS_UA,
    osName: 'visionOS',
    osVersion: '26.5.23O471',
  },
  xClientName: 101,
  userAgent: VISIONOS_UA,
  base: 'https://www.youtube.com/youtubei/v1/',
  origin: null,
  referer: null,
  withGl: false,
};

// Second choice (verified 2026-11-29 from a home connection: direct URLs, full-range 206 at start / middle / end;
// AAC only). ANDROID / IOS gave no direct URLs, ANDROID_VR URLs 403 after the first bytes: not included.
const IOS_PRODUCER: ClientRecipe = {
  context: {
    clientName: 'IOS_PRODUCER',
    clientVersion: '0.147.945',
    deviceMake: 'Apple',
    deviceModel: 'iPhone16,2',
    userAgent: IOS_PRODUCER_UA,
    osName: 'iPhone',
    osVersion: '18.3.2.22D82',
  },
  xClientName: 92,
  userAgent: IOS_PRODUCER_UA,
  base: 'https://www.youtube.com/youtubei/v1/',
  origin: null,
  referer: null,
  withGl: false,
};

export const DEFAULT_RECIPE: Recipe = {
  catalog: {
    context: { clientName: 'WEB_REMIX', clientVersion: '1.20260304.03.00' },
    xClientName: 67,
    userAgent: CHROME_UA,
    base: 'https://music.youtube.com/youtubei/v1/',
    origin: 'https://music.youtube.com',
    referer: 'https://music.youtube.com/',
    withGl: true,
  },
  player: VISIONOS,
  playerClients: [VISIONOS, IOS_PRODUCER],
  playbackDisabled: null,
  hl: 'en',
  gl: 'IN',
  visitorUrl: 'https://music.youtube.com/sw.js_data',
  visitorTtlS: 6 * 3600,
  requestTimeoutMs: 15000,
};

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));
let current: Recipe = clone(DEFAULT_RECIPE);
const listeners = new Set<(r: Recipe) => void>();

export const recipe = (): Recipe => current;

export type RecipePatch = Partial<Omit<Recipe, 'catalog' | 'player'>> & {
  catalog?: Partial<ClientRecipe>;
  player?: Partial<ClientRecipe>;
};

/** Merge an override (e.g. from the server) into the recipe. Client `context` objects are merged key by key. */
export function setRecipe(patch: RecipePatch): Recipe {
  const next = clone(current);
  for (const [key, value] of Object.entries(patch || {})) {
    if (value === undefined) continue;
    if ((key === 'catalog' || key === 'player') && value && typeof value === 'object') {
      const c = value as Partial<ClientRecipe>;
      next[key] = { ...next[key], ...c, context: { ...next[key].context, ...(c.context || {}) } };
    } else {
      (next as any)[key] = value;
    }
  }
  current = next;
  listeners.forEach((fn) => fn(current));
  return current;
}

export function resetRecipe(): Recipe {
  current = clone(DEFAULT_RECIPE);
  listeners.forEach((fn) => fn(current));
  return current;
}

/** Called after every setRecipe / resetRecipe (InnerTube drops its visitorData when the catalog client changes). */
export function onRecipeChange(fn: (r: Recipe) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
