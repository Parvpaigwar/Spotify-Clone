// Web mode only (core/mode.ts): iTunes Search, called straight from the browser (no key). Gives the song list
// (name, artist, cover, 30 s preview); PlaySongService plays the full song through the YouTube Data API.
// Port of the old onlineSongs.js; returns songs in the api/*.json shape { id: "itunes:<n>", name, singer, ... }.
import { FALLBACK_IMAGE } from './media';
import { SongData } from './models';

const ITUNES_COUNTRY = 'IN'; // Indian store, so Bollywood songs show up

const itunesToSong = (r: any, fullSongs: boolean): SongData => ({
  id: `itunes:${r.trackId}`,
  name: r.trackName,
  singer: r.artistName,
  image: r.artworkUrl100 ? r.artworkUrl100.replace('100x100bb', '400x400bb') : FALLBACK_IMAGE,
  song: r.previewUrl, // 30 s; used when the full song can't be found
  badge: fullSongs ? 'Full song' : '30s preview',
  youtubeQuery: `${r.trackName} ${r.artistName}`,
  genre: r.primaryGenreName,
  duration: r.trackTimeMillis ? Math.round(r.trackTimeMillis / 1000) : undefined, // official track length, seconds
});

// Two things to cope with:
//  - Apple sometimes answers with a redirect to its Music app ("musics://…"), which a web page can't follow.
//    `redirect: "manual"` notices that, and we ask again with differently-worded parameters.
//  - Apple allows only ~20 requests a minute per visitor: results are kept in localStorage for 6 hours.
const CACHE_KEY = 'itunesCacheLS2';
const CACHE_HOURS = 6;
const CACHE_MAX = 40; // queries kept

const readCache = (): Record<string, { at: number; songs: any[] }> => {
  try {
    return JSON.parse(localStorage.getItem(CACHE_KEY)) || {};
  } catch {
    return {};
  }
};
const writeCache = (cache: Record<string, { at: number; songs: any[] }>) => {
  const newest = Object.entries(cache).sort((a, b) => b[1].at - a[1].at).slice(0, CACHE_MAX);
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(Object.fromEntries(newest)));
  } catch {
    localStorage.removeItem(CACHE_KEY); // storage full: start over
  }
};

const itunesUrls = (query: string, limit: number) => {
  const base = { term: query, limit: String(limit), country: ITUNES_COUNTRY };
  return [
    { ...base, media: 'music', entity: 'song' },
    { ...base, entity: 'song' },
    { ...base, entity: 'musicTrack', lang: 'en_us' },
  ].map((params) => `https://itunes.apple.com/search?${new URLSearchParams(params)}`);
};

export const searchItunes = async (query: string, limit: number, fullSongs: boolean, signal?: AbortSignal): Promise<SongData[]> => {
  const key = `${query.trim().toLowerCase()}|${limit}`;
  const hit = readCache()[key];
  const toSongs = (rows: any[]) => rows.map((r) => itunesToSong(r, fullSongs));
  if (hit && Date.now() - hit.at < CACHE_HOURS * 3600 * 1000) return toSongs(hit.songs);

  let lastError = new Error('iTunes search failed');
  for (const url of itunesUrls(query, limit)) {
    try {
      const res = await fetch(url, { signal, redirect: 'manual' });
      if (res.type === 'opaqueredirect') throw new Error('iTunes redirected to the Music app');
      if (!res.ok) throw new Error(`iTunes error ${res.status}`);
      const { results = [] } = await res.json();
      const slim = results
        .filter((r: any) => r.previewUrl && r.trackId)
        .map(({ trackId, trackName, artistName, artworkUrl100, previewUrl, primaryGenreName, trackTimeMillis }: any) => ({
          trackId, trackName, artistName, artworkUrl100, previewUrl, primaryGenreName, trackTimeMillis,
        }));
      const latest = readCache();
      latest[key] = { at: Date.now(), songs: slim };
      writeCache(latest);
      return toSongs(slim);
    } catch (error) {
      if (error.name === 'AbortError') throw error;
      lastError = error; // try the next wording
    }
  }
  if (hit) return toSongs(hit.songs); // out of date is better than nothing
  throw lastError;
};

// ---------- podcasts, new releases, album tracks (home Podcasts chip, "What's new") ----------
// Same cache + redirect handling as the song search; rows are kept slim.
const cachedRows = async (key: string, params: Record<string, string>, pick: (r: any) => any, path = 'search', signal?: AbortSignal): Promise<any[]> => {
  const hit = readCache()[key];
  if (hit && Date.now() - hit.at < CACHE_HOURS * 3600 * 1000) return hit.songs;
  try {
    const res = await fetch(`https://itunes.apple.com/${path}?${new URLSearchParams({ country: ITUNES_COUNTRY, ...params })}`, { signal, redirect: 'manual' });
    if (res.type === 'opaqueredirect') throw new Error('iTunes redirected to the Music app');
    if (!res.ok) throw new Error(`iTunes error ${res.status}`);
    const { results = [] } = await res.json();
    const rows = results.map(pick).filter(Boolean);
    const latest = readCache();
    latest[key] = { at: Date.now(), songs: rows };
    writeCache(latest);
    return rows;
  } catch (error) {
    if (hit && error.name !== 'AbortError') return hit.songs; // out of date is better than nothing
    throw error;
  }
};

/** A podcast episode as a card song. id "pod:<trackId>"; `song` = the episode's own audio file (full episode),
 *  so it plays straight through <audio> (no video lookup: PlaySongService only does that for "itunes:" ids). */
export const searchPodcastEpisodes = async (query: string, limit: number, signal?: AbortSignal): Promise<SongData[]> => {
  const rows = await cachedRows(
    `pod|${query.trim().toLowerCase()}|${limit}`,
    { term: query, media: 'podcast', entity: 'podcastEpisode', limit: String(limit) },
    (r) => {
      const audio = r.episodeUrl || r.previewUrl;
      if (!audio || !r.trackId) return null;
      return { trackId: r.trackId, trackName: r.trackName, collectionName: r.collectionName, art: r.artworkUrl600 || r.artworkUrl160, audio, ms: r.trackTimeMillis, date: r.releaseDate, genre: r.genres?.[0]?.name };
    },
    'search',
    signal,
  );
  return rows.map((r) => ({
    id: `pod:${r.trackId}`,
    name: r.trackName,
    singer: r.collectionName || 'Podcast',
    image: r.art || FALLBACK_IMAGE,
    song: r.audio,
    badge: 'Episode',
    duration: r.ms ? Math.round(r.ms / 1000) : undefined,
    releasedAt: r.date,
    episode: true,
  }));
};

export interface ItunesRelease { collectionId: number; title: string; artist: string; image: string; releasedAt: string; kind: string; tracks: number }

/** An artist's newest albums / singles (newest first). Only releases where the artist really is credited. */
export const recentReleases = async (artist: string, limit = 6, signal?: AbortSignal): Promise<ItunesRelease[]> => {
  const rows: ItunesRelease[] = await cachedRows(
    `rel|${artist.trim().toLowerCase()}|${limit}`,
    { term: artist, entity: 'album', attribute: 'artistTerm', sort: 'recent', limit: String(limit * 2) },
    (r) =>
      r.collectionId && {
        collectionId: r.collectionId,
        title: r.collectionName,
        artist: r.artistName,
        image: r.artworkUrl100 ? r.artworkUrl100.replace('100x100bb', '400x400bb') : FALLBACK_IMAGE,
        releasedAt: r.releaseDate,
        kind: r.collectionType || 'Album',
        tracks: r.trackCount || 0,
      },
    'search',
    signal,
  );
  const who = artist.toLowerCase();
  return rows
    .filter((r) => r.artist?.toLowerCase().includes(who))
    .sort((a, b) => Date.parse(b.releasedAt) - Date.parse(a.releasedAt))
    .slice(0, limit);
};

/** The songs of one iTunes album (lookup), as cards. */
export const albumSongs = async (collectionId: number, fullSongs: boolean, signal?: AbortSignal): Promise<SongData[]> => {
  const rows = await cachedRows(
    `alb|${collectionId}`,
    { id: String(collectionId), entity: 'song' },
    (r) =>
      r.wrapperType === 'track' && r.previewUrl && r.trackId
        ? { trackId: r.trackId, trackName: r.trackName, artistName: r.artistName, artworkUrl100: r.artworkUrl100, previewUrl: r.previewUrl, primaryGenreName: r.primaryGenreName, trackTimeMillis: r.trackTimeMillis }
        : null,
    'lookup',
    signal,
  );
  return rows.map((r) => itunesToSong(r, fullSongs));
};

/** Albums for a search, as catalog collection cards (home "Dig into these" / "New releases" rows in web mode).
 *  browseId `itunes-album:<collectionId>`: the website has no album pages, so a card plays the album's songs
 *  (collection-card.component.ts → albumSongs). `recent`: newest releases first. */
export const searchAlbums = async (term: string, limit = 12, recent = false, signal?: AbortSignal) => {
  const rows = await cachedRows(
    `albs|${term.trim().toLowerCase()}|${limit}|${recent ? 1 : 0}`,
    { term, entity: 'album', limit: String(limit * 2), ...(recent ? { sort: 'recent' } : {}) },
    (r) =>
      r.collectionId && r.trackCount > 1
        ? { collectionId: r.collectionId, title: r.collectionName, artist: r.artistName, image: r.artworkUrl100 ? r.artworkUrl100.replace('100x100bb', '400x400bb') : FALLBACK_IMAGE, releasedAt: r.releaseDate }
        : null,
    'search',
    signal,
  );
  const seen = new Set<string>();
  return rows
    .filter((r) => !seen.has(r.title.toLowerCase()) && seen.add(r.title.toLowerCase()))
    .sort((a, b) => (recent ? Date.parse(b.releasedAt) - Date.parse(a.releasedAt) : 0))
    .slice(0, limit)
    .map((r) => ({ kind: 'album' as const, browseId: `itunes-album:${r.collectionId}`, title: r.title, subtitle: `Album • ${r.artist}`, thumbnails: [r.image] }));
};
