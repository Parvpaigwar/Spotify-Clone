// Search, home, browse pages, radio queue on the device (port of backend/services/catalog_service.py).
// Answers have EXACTLY the JSON shapes of Marrow's /api/v1 (domain/models.py *_json), so the app can swap
// backend <-> device without other changes. Short in-memory TTL cache like the backend's Django cache.
import { DeviceError } from './http';
import { readPersisted, writePersisted } from './persist';
import { InnerTube } from './innertube';
import * as parsers from './parsers';
import { Collection, Header, Shelf, Track } from './parsers';

// Search filter params (opaque protobuf, same values the YouTube Music web app sends)
export const FILTERS: Record<string, string> = {
  songs: 'EgWKAQIIAWoMEAMQBBAJEA4QChAF',
  videos: 'EgWKAQIQAWoMEAMQBBAJEA4QChAF',
  albums: 'EgWKAQIYAWoMEAMQBBAJEA4QChAF',
  artists: 'EgWKAQIgAWoMEAMQBBAJEA4QChAF',
  playlists: decodeURIComponent('EgeKAQQoAEABagwQAxAEEAkQDhAKEAU%3D'),
  // podcast shows (results are playlists "MPSPPL…") and single episodes (tracks, videoType …PODCAST_EPISODE)
  podcasts: 'EgWKAQJQAWoKEAoQAxAEEAkQBQ==',
  episodes: 'EgWKAQJIAWoKEAoQAxAEEAkQBQ==',
};
const SEARCH_TTL = 600;
const HOME_TTL = 1800;
const PAGE_TTL = 3600;
const HOME_MIN_SHELVES = 8;
const HOME_MAX_PAGES = 4;
const CACHE_MAX = 300;
/** Kept across launches (persist.ts), seconds: a reopened app shows the same home without asking again. */
const KEEP_HOME = 1800;
const KEEP_PAGE = 3600;
const KEEP_MOODS = 86400;
const copy = <T>(v: T): T => (v === null || typeof v !== 'object' ? v : structuredClone(v));

export interface SearchJson { tracks: Track[]; collections: Collection[]; shelves: Shelf[]; continuation: string | null }
export interface SectionsJson { sections: Shelf[]; continuation: string | null }
export interface CollectionJson { header: Header; tracks: Track[]; more: Shelf[]; continuation: string | null }
export interface ArtistJson { header: Header; sections: Shelf[]; radioPlaylistId: string | null; shufflePlaylistId: string | null }
/** One tile of the Moods & genres page (FEmusic_moods_and_genres): opens browse(MOODS_CATEGORY, params). */
export interface MoodTile { title: string; params: string; color: string | null }
export interface MoodGroup { title: string; tiles: MoodTile[] }
export const MOODS_CATEGORY = 'FEmusic_moods_and_genres_category';
export interface QueueJson {
  tracks: Track[];
  continuation: string | null;
  playlistId: string;
  isRadio: boolean;
  lyricsBrowseId: string | null;
  relatedBrowseId: string | null;
}

export class Catalog {
  private cache = new Map<string, { until: number; value: Promise<any> }>();

  constructor(readonly it: InnerTube) {}

  /** Cached by key for ttl seconds; concurrent calls share one request; failures are not cached. keep > 0: the
   *  answer is also kept across launches for `keep` seconds (per listener scope: the visitor id differs). */
  private cached<T>(key: string, ttl: number, load: () => Promise<T>, keep = 0): Promise<T> {
    const hit = this.cache.get(key);
    if (hit && hit.until > Date.now()) return hit.value.then(copy);
    const stored = `${this.it.visitorScope || '-'}|${key}`;
    const value = keep
      ? readPersisted<T>(stored, keep).then((v) => v ?? load().then((fresh) => (writePersisted(stored, fresh), fresh)))
      : load();
    this.cache.set(key, { until: Date.now() + ttl * 1000, value });
    value.catch(() => this.cache.get(key)?.value === value && this.cache.delete(key));
    while (this.cache.size > CACHE_MAX) this.cache.delete(this.cache.keys().next().value);
    return value.then(copy); // callers get their own copy, like a fresh JSON answer
  }

  clearCache(): void {
    this.cache.clear();
  }

  search(query: string, filter?: string | null, cont?: string | null, signal?: AbortSignal): Promise<SearchJson> {
    filter = filter || null;
    if (filter && !(filter in FILTERS)) return Promise.reject(new DeviceError('BAD_REQUEST', `filter must be one of ${Object.keys(FILTERS).join(', ')}`, 400));
    if (!(query || '').trim() && !cont) return Promise.reject(new DeviceError('BAD_REQUEST', 'q is required', 400));
    // the request is shared through the cache, so the caller's signal only stops the wait, not the request
    const load = async (): Promise<SearchJson> => {
      const data = cont ? await this.it.searchContinuation(cont) : await this.it.search(query.trim(), filter ? FILTERS[filter] : null);
      const res = parsers.parseSearch(data);
      return { tracks: res.tracks, collections: res.collections, shelves: !filter && !cont ? res.shelves : [], continuation: res.continuation };
    };
    return abortable(this.cached(`search:${filter}:${cont || query.trim().toLowerCase()}`, SEARCH_TTL, load, cont ? 0 : KEEP_HOME), signal);
  }

  suggestions(text: string, signal?: AbortSignal): Promise<string[]> {
    const q = (text || '').trim();
    if (!q) return Promise.resolve([]);
    return abortable(this.cached(`sugg:${q.toLowerCase()}`, SEARCH_TTL, async () => parsers.parseSuggestions(await this.it.suggestions(q))), signal);
  }

  /** FEmusic_home answers ~2 shelves per page; follow continuations until there are enough to fill a page. */
  home(cont?: string | null): Promise<SectionsJson> {
    return this.cached(`home:${cont || null}`, HOME_TTL, async () => {
      const res = parsers.parseBrowseSections(cont ? await this.it.browseContinuation(cont) : await this.it.browse('FEmusic_home'));
      const shelves = [...res.shelves];
      let token = res.continuation;
      let pages = 1;
      while (token && shelves.length < HOME_MIN_SHELVES && pages < HOME_MAX_PAGES) {
        const more = parsers.parseBrowseSections(await this.it.browseContinuation(token));
        shelves.push(...more.shelves);
        token = more.continuation;
        pages++;
      }
      return { sections: shelves, continuation: token };
    }, cont ? 0 : KEEP_HOME);
  }

  browse(browseId: string, params?: string | null): Promise<SectionsJson> {
    return this.cached(`browse:${browseId}:${params || null}`, HOME_TTL, async () => {
      const res = parsers.parseBrowseSections(await this.it.browse(browseId, params));
      return { sections: res.shelves, continuation: res.continuation };
    }, KEEP_HOME);
  }

  /** The Moods & genres page: groups ("Moods & moments", "Genres") of navigation tiles. The tile pages
   * themselves are ordinary shelves: browse(MOODS_CATEGORY, tile.params). (Not in parsers.ts: the Python
   * backend has no such endpoint, so there is nothing to keep in parity with.) */
  moodsAndGenres(): Promise<MoodGroup[]> {
    return this.cached('moods', HOME_TTL, async () => {
      const data = await this.it.browse('FEmusic_moods_and_genres');
      const sections: any[] = data?.contents?.singleColumnBrowseResultsRenderer?.tabs?.[0]?.tabRenderer?.content?.sectionListRenderer?.contents || [];
      return sections
        .map((s) => s.gridRenderer)
        .filter(Boolean)
        .map((grid) => ({
          title: grid.header?.gridHeaderRenderer?.title?.runs?.map((r: any) => r.text).join('') || '',
          tiles: (grid.items || [])
            .map((i: any) => i.musicNavigationButtonRenderer)
            .filter((b: any) => b?.clickCommand?.browseEndpoint?.params)
            .map((b: any) => ({
              title: (b.buttonText?.runs || []).map((r: any) => r.text).join(''),
              params: b.clickCommand.browseEndpoint.params,
              color: argb(b.solid?.leftStripeColor),
            })),
        }))
        .filter((g: MoodGroup) => g.tiles.length);
    }, KEEP_MOODS);
  }

  private async collection(browseId: string, cont?: string | null): Promise<CollectionJson> {
    const res = parsers.parseCollectionPage(cont ? await this.it.browseContinuation(cont) : await this.it.browse(browseId));
    return { header: res.header, tracks: res.tracks, more: res.more, continuation: res.continuation };
  }

  album(browseId: string): Promise<CollectionJson> {
    // albums (MPRE…) and podcast shows (MPSP…, same page layout)
    if (!browseId.startsWith('MPRE') && !browseId.startsWith('MPSP')) return Promise.reject(new DeviceError('NOT_FOUND', 'Album ids start with MPRE (or MPSP for a podcast)', 404));
    return this.cached(`album:${browseId}`, PAGE_TTL, () => this.collection(browseId), KEEP_PAGE);
  }

  playlist(playlistId: string, cont?: string | null): Promise<CollectionJson> {
    // podcast shows (MPSP…) are browsed as they are
    const browseId = playlistId.startsWith('VL') || playlistId.startsWith('MPSP') ? playlistId : `VL${playlistId}`;
    return this.cached(`playlist:${browseId}:${cont || null}`, PAGE_TTL, () => this.collection(browseId, cont));
  }

  artist(browseId: string): Promise<ArtistJson> {
    return this.cached(`artist:${browseId}`, PAGE_TTL, async () => {
      const res = parsers.parseArtistPage(await this.it.browse(browseId));
      return { header: res.header, sections: res.shelves, radioPlaylistId: res.radioPlaylistId, shufflePlaylistId: res.shufflePlaylistId };
    }, KEEP_PAGE);
  }

  /** `next` -> up-next / radio. Song radio = RDAMVM<videoId>. Not cached: continuation tokens are per session. */
  async queue(videoId: string, playlistId?: string | null, cont?: string | null): Promise<QueueJson> {
    const pid = playlistId || `RDAMVM${videoId}`;
    const res = parsers.parseNext(await this.it.next(cont ? null : videoId, pid, cont));
    return {
      tracks: res.tracks.filter((t) => !t.isLive),
      continuation: res.continuation,
      playlistId: res.playlistId || pid,
      isRadio: pid.startsWith('RD') && !pid.startsWith('RDCLAK'),
      lyricsBrowseId: res.lyricsBrowseId ?? null,
      relatedBrowseId: res.relatedBrowseId ?? null,
    };
  }

  /** One track's metadata: first row of its own `next` answer. */
  song(videoId: string): Promise<Track> {
    return this.cached(`song:${videoId}`, PAGE_TTL, async () => {
      const res = parsers.parseNext(await this.it.next(videoId));
      const match = res.tracks.find((t) => t.videoId === videoId);
      if (!match) throw new DeviceError('NOT_FOUND', `No song ${videoId}`, 404);
      return match;
    });
  }

  /** Title/artist (+ duration) -> the YouTube Music song. Same rules as lyrics: duration ±3 s, version words,
   * title Dice >= 0.6, one artist in common; falls back to the top song result. */
  async match(title: string, artist: string, duration?: number | null): Promise<Track> {
    title = (title || '').trim();
    if (!title) throw new DeviceError('BAD_REQUEST', 'title is required', 400);
    artist = artist || '';
    const dur = duration ? Math.trunc(Number(duration)) : null;
    const res = await this.search(`${title} ${artist}`.trim(), 'songs');
    let best: Track | null = null;
    let bestScore = 0;
    for (const t of res.tracks) {
      const score = parsers.matchScore(title, [artist], dur, t.title, t.artists.map((a) => a.name), t.durationS);
      if (score > bestScore) [best, bestScore] = [t, score];
    }
    if (!best && res.tracks.length) {
      const loose = res.tracks.filter((t) => parsers.matchScore(title, [artist], null, t.title, t.artists.map((a) => a.name), null) > 0);
      best = (loose.length ? loose : res.tracks)[0];
    }
    if (!best) throw new DeviceError('NOT_FOUND', 'No YouTube Music song matches', 404);
    return best;
  }
}

/** 4288988671 (ARGB as an unsigned int) -> "#a5c8ff" */
function argb(n: unknown): string | null {
  if (typeof n !== 'number' || !Number.isFinite(n)) return null;
  return `#${(n & 0xffffff).toString(16).padStart(6, '0')}`;
}

/** Stop waiting when the caller aborts (AbortError like fetch), without cancelling a shared request. */
export function abortable<T>(p: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return p;
  if (signal.aborted) return Promise.reject(Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' }));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' }));
    signal.addEventListener('abort', onAbort, { once: true });
    p.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}
