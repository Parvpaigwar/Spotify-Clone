// Marrow's built-in playlists ("mixes"): Liked Songs, Daily Mix, Discover Weekly, For You, Bollywood Trending,
// Lofi songs, Graveyard Shift and Your Episodes. Each opens the same playlist page (views.open({ kind: 'mix', id })).
//
// What each one holds (built on this device from what already exists; online songs come from the mode's own
// source through OnlineSongsService: iTunes on the website, the catalog in the app):
//   liked               the songs you hearted (likedsongDataLS), newest first
//   daily-mix           your recent plays + more by your top artists (taste.service scores), refreshed daily
//   discover-weekly     songs by artists close to your taste that you have never played, refreshed weekly
//                       (app: "fans might also like" artists of your top artists; web: your top genres)
//   for-you             the taste picks ("Picked for your bones"), refreshed daily
//   bollywood-trending  the local "Top Bollywood Songs" row topped up with a trending search, refreshed daily
//   lofi                the local flips / mash-ups row topped up with lo-fi searches, refreshed daily
//   graveyard-shift     the local after-dark row topped up with late-night searches, refreshed daily
//   episodes            podcast episodes you saved (server, library/saved?kind=episode)
// Generated lists are cached per day / week (localStorage marrowMixesLS) so they stay put while you listen and
// reorder them. A custom order is kept in PreferencesService playlistOrders[<id>] (song ids).
import { Injectable, inject } from '@angular/core';
import { SongData, StoredSong } from '../core/models';
import { StorageService } from '../core/storage.service';
import { TasteService } from '../core/taste.service';
import { OnlineSongsService } from '../core/online-songs.service';
import { PreferencesService } from '../core/preferences.service';
import { YtMusicApi, YtTrack, trackToSong } from '../core/ytmusic';
import { isApp } from '../core/mode';
import songs1 from '../data/songs.json';
import songs2 from '../data/songs2.json';
import songs3 from '../data/songs3.json';
import songs4 from '../data/songs4.json';
import songs5 from '../data/songs5.json';

export type MixId = 'liked' | 'daily-mix' | 'discover-weekly' | 'for-you' | 'bollywood-trending' | 'lofi' | 'graveyard-shift' | 'episodes';

export interface MixInfo {
  id: MixId;
  title: string;
  description: string;
  image: string;
  coverClass: string; // cover--pin / cover--boombox / …
  refresh: 'never' | 'daily' | 'weekly';
  removeLabel: string | null; // what "Remove" means on this mix (null = no remove)
  empty: string;
}

export const MIXES: MixInfo[] = [
  { id: 'liked', title: 'Liked Songs', description: 'Every song you gave a heart to', image: '/theme/pins/red-headphones.webp', coverClass: 'cover--pin', refresh: 'never', removeLabel: 'Remove from Liked Songs', empty: 'No liked songs yet. Tap a heart on any song.' },
  { id: 'daily-mix', title: 'Daily Mix', description: 'What you played lately, mixed with more from the artists you keep coming back to', image: '/theme/pins/vinyl-hands.webp', coverClass: 'cover--pin', refresh: 'daily', removeLabel: 'Hide from this mix', empty: 'Play a few songs and your Daily Mix fills itself.' },
  { id: 'discover-weekly', title: 'Discover Weekly', description: "Songs by artists close to your taste that you haven't played yet. New every week", image: '/theme/pins/flower-headphones.webp', coverClass: 'cover--pin', refresh: 'weekly', removeLabel: 'Hide from this mix', empty: 'Nothing new dug up this week. Try again in a bit.' },
  { id: 'for-you', title: 'For You', description: 'Picked for your bones from what you play, finish and like', image: '/theme/pins/orange-headphones.webp', coverClass: 'cover--pin', refresh: 'daily', removeLabel: 'Hide from this mix', empty: 'Listen a little more and this fills with picks for you.' },
  { id: 'bollywood-trending', title: 'Bollywood Trending', description: 'Top Bollywood songs, plus what is trending right now', image: '/theme/boombox.png', coverClass: 'cover--boombox', refresh: 'daily', removeLabel: 'Hide from this mix', empty: 'The boombox is quiet. Try again in a bit.' },
  { id: 'lofi', title: 'Lofi songs', description: 'Slow flips, mash-ups and lo-fi beats for the walkman', image: '/theme/walkman.png', coverClass: 'cover--walkman', refresh: 'daily', removeLabel: 'Hide from this mix', empty: 'The tape ran out. Try again in a bit.' },
  { id: 'graveyard-shift', title: 'Graveyard Shift', description: 'After-dark songs for the night owls and the restless dead', image: '/theme/pinkskull.png', coverClass: 'cover--pinkskull', refresh: 'daily', removeLabel: 'Hide from this mix', empty: 'The graveyard is silent tonight.' },
  { id: 'episodes', title: 'Your Episodes', description: 'Podcast episodes you saved', image: '/theme/pins/headphones-rock.webp', coverClass: 'cover--pin', refresh: 'never', removeLabel: 'Remove from Your Episodes', empty: 'No episodes saved yet. Open a podcast and use the ⋯ menu on an episode to save it.' },
];
export const mixInfo = (id: unknown): MixInfo | undefined => MIXES.find((m) => m.id === id);

const CACHE_KEY = 'marrowMixesLS';
const DURATIONS_KEY = 'marrowDurationsLS';
const LOCAL: SongData[][] = [songs1, songs2, songs3, songs4, songs5] as SongData[][];

const norm = (s = '') => s.trim().toLowerCase();
const today = () => new Date().toISOString().slice(0, 10);
const thisWeek = () => {
  const d = new Date();
  const monday = new Date(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() + 6) % 7));
  return `w${monday.toISOString().slice(0, 10)}`;
};
const readJson = <T>(key: string, fallback: T): T => {
  try {
    return JSON.parse(localStorage.getItem(key)) ?? fallback;
  } catch {
    return fallback;
  }
};
const writeJson = (key: string, value: unknown) => {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {}
};
/** Take turns between lists (a mix, not blocks), skipping duplicates. */
const interleave = (lists: SongData[][], max: number, skip: (s: SongData) => boolean = () => false): SongData[] => {
  const out: SongData[] = [];
  const seen = new Set<string>();
  for (let i = 0; out.length < max && lists.some((l) => l[i]); i++) {
    for (const list of lists) {
      const s = list[i];
      if (!s || out.length >= max) continue;
      const key = `${norm(s.name)}|${norm(s.singer).split(',')[0]}`;
      if (seen.has(String(s.id)) || seen.has(key) || skip(s)) continue;
      seen.add(String(s.id));
      seen.add(key);
      out.push(s);
    }
  }
  return out;
};

@Injectable({ providedIn: 'root' })
export class MixesService {
  private readonly storage = inject(StorageService);
  private readonly taste = inject(TasteService);
  private readonly online = inject(OnlineSongsService);
  private readonly prefs = inject(PreferencesService);
  private readonly api = inject(YtMusicApi);

  /** A stored song (songsLS) back in card shape. */
  readonly stored = (s: StoredSong): SongData => ({
    id: s.id, name: s.songName, singer: s.songSinger, image: s.songImage, song: s.songAudio, duration: s.duration,
    videoId: s.videoId, artists: s.artists, album: s.album, genre: s.genre, mood: s.mood, youtubeQuery: s.youtubeQuery,
  });

  /** A track from Marrow's server (playlists, likes, saved episodes) as a playable song: Marrow's own songs
   *  ("local:<n>") and older iTunes cards ("it:<n>") come back as themselves, everything else is a catalog song. */
  readonly serverTrackToSong = (t: YtTrack, extra: Partial<SongData> = {}): SongData => {
    const key = String(t.videoId || '');
    const localId = key.startsWith('local:') ? Number(key.slice(6)) : null;
    const itunesId = key.startsWith('it:') ? `itunes:${key.slice(3)}` : null;
    if (localId !== null || itunesId) {
      const id = localId ?? itunesId;
      const s = this.storage.getSongsFromLS().find((x) => String(x.id) === String(id));
      if (s) return { ...this.stored(s), ...extra };
      const local = LOCAL.flat().find((x) => String(x.id) === String(id));
      if (local) return { ...local, ...extra };
    }
    return trackToSong(t, extra);
  };

  // ---------- order ----------
  savedOrder(id: string): string[] | null {
    return this.prefs.get('playlistOrders')?.[id] ?? null;
  }

  saveOrder(id: string, songIds: string[] | null): void {
    const all = { ...(this.prefs.get('playlistOrders') || {}) };
    if (songIds) all[id] = songIds;
    else delete all[id];
    this.prefs.set('playlistOrders', all);
  }

  /** Songs in the listener's saved order; songs that are new since then go at the end. */
  applyOrder(id: string, songs: SongData[]): SongData[] {
    const order = this.savedOrder(id);
    if (!order?.length) return songs;
    const pos = new Map(order.map((sid, i) => [String(sid), i]));
    const known = songs.filter((s) => pos.has(String(s.id))).sort((a, b) => pos.get(String(a.id)) - pos.get(String(b.id)));
    return [...known, ...songs.filter((s) => !pos.has(String(s.id)))];
  }

  // ---------- contents ----------
  /** The songs of a mix (in the listener's order). `fresh`: ignore the cached list and build it again. */
  async load(id: MixId, fresh = false): Promise<SongData[]> {
    const info = mixInfo(id);
    if (!info) return [];
    let songs: SongData[];
    if (id === 'liked') songs = this.liked();
    else if (id === 'episodes') songs = await this.episodes();
    else {
      // per listener too (2026-11-30): another account on this device gets its own mixes, not the last one's
      const stamp = `${info.refresh === 'weekly' ? thisWeek() : today()}|${this.taste.scope() || 'guest'}`;
      const cache = readJson<Record<string, { stamp: string; songs: SongData[] }>>(CACHE_KEY, {});
      if (!fresh && cache[id]?.stamp === stamp && cache[id].songs.length) songs = cache[id].songs;
      else {
        this.searches = { ok: 0, failed: 0 };
        songs = await this.build(id);
        // keep it for the day / week, unless every online search failed (then try again next time)
        const offline = this.searches.failed > 0 && this.searches.ok === 0;
        if (songs.length && !offline) writeJson(CACHE_KEY, { ...readJson(CACHE_KEY, {}), [id]: { stamp, songs } });
      }
      songs.forEach((s) => this.storage.saveSong(s)); // play / like / history find them by id
    }
    return this.applyOrder(id, this.withDurations(songs));
  }

  /** "Hide from this mix" on a generated mix: drops it from today's (this week's) list. */
  hide(id: MixId, songId: string): void {
    const cache = readJson<Record<string, { stamp: string; songs: SongData[] }>>(CACHE_KEY, {});
    if (!cache[id]) return;
    cache[id].songs = cache[id].songs.filter((s) => String(s.id) !== songId);
    writeJson(CACHE_KEY, cache);
  }

  private liked(): SongData[] {
    const all = this.storage.getSongsFromLS();
    return [...this.storage.getLikedsongData()]
      .reverse()
      .map((id) => all.find((s) => String(s.id) === String(id)))
      .filter(Boolean)
      .map(this.stored);
  }

  private async episodes(): Promise<SongData[]> {
    const { items } = await this.api.saved('episode');
    return items.map((it) => {
      // Saved with the card itself (home episode cards, this page's menu): use it as-is. Website episodes
      // ("pod:<n>") have no catalog video, so rebuilding them from `track` would break them.
      const card: SongData | undefined = it.data?.song;
      if (card?.id && card.song) {
        const song = { ...card, episode: true };
        this.storage.saveSong(song);
        return song;
      }
      // older saves: only the catalog track
      const track: YtTrack = it.data?.track || it.data || { videoId: it.id, title: it.title, artists: [{ name: it.subtitle || '', browseId: null }], album: null, durationS: null, thumbnails: it.thumbnails || [], videoType: 'MUSIC_VIDEO_TYPE_PODCAST_EPISODE' };
      return this.serverTrackToSong({ ...track, videoId: track.videoId || it.id, title: track.title || it.title }, { episode: true });
    });
  }

  private searches = { ok: 0, failed: 0 };
  private search(query: string, limit: number): Promise<SongData[]> {
    return this.online.searchSongs(query, limit).then(
      (songs) => (this.searches.ok++, songs),
      () => (this.searches.failed++, [] as SongData[]),
    );
  }

  private topTaste(): { artists: string[]; genres: string[] } {
    const t = readJson<{ artists?: Record<string, number>; genres?: Record<string, number> }>('tasteLS', {});
    const top = (m: Record<string, number> = {}, n: number) =>
      Object.entries(m).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).slice(0, n).map(([k]) => k);
    return { artists: top(t.artists, 4), genres: top(t.genres, 2) };
  }

  private history(): SongData[] {
    const all = this.storage.getSongsFromLS();
    return [...this.storage.getPlaysongData()]
      .reverse()
      .map((id) => all.find((s) => String(s.id) === String(id)))
      .filter(Boolean)
      .map(this.stored);
  }

  private local(row: number, mood?: string): SongData[] {
    return LOCAL[row].map((s) => ({ ...s, name: s.name.trim(), singer: s.singer.trim(), ...(mood ? { mood } : {}) }));
  }

  private byArtist(songs: SongData[], artist: string): SongData[] {
    return songs.filter((s) => norm(s.singer).includes(norm(artist)));
  }

  private async build(id: MixId): Promise<SongData[]> {
    const { artists, genres } = this.topTaste();
    switch (id) {
      case 'daily-mix': {
        const recent = this.history().slice(0, 15);
        const library = LOCAL.flat();
        const more = await Promise.all(
          artists.slice(0, 3).map(async (a) => [
            ...this.byArtist(library, a),
            ...this.byArtist(await this.search(a, 12), a), // same query as the taste row (cached in web mode)
          ]),
        );
        const fallback = recent.length + more.flat().length < 8 ? [this.local(1, 'party'), this.local(0, 'drive')] : [];
        return interleave([recent, ...more, ...fallback], 40);
      }
      case 'discover-weekly': {
        const heard = this.history();
        const heardIds = new Set(heard.map((s) => String(s.id)));
        const heardNames = new Set(heard.map((s) => norm(s.name)));
        const known = new Set([...artists, ...heard.map((s) => this.taste.firstArtist(s.singer))].map(norm));
        const unheard = (s: SongData) => heardIds.has(String(s.id)) || heardNames.has(norm(s.name)) || known.has(norm(this.taste.firstArtist(s.singer)));
        const lists: SongData[][] = [];
        if (isApp && artists.length) lists.push(...(await this.relatedArtistSongs(artists.slice(0, 2))));
        // (web mode: few queries, iTunes allows ~20 a minute)
        const queries = genres.length ? genres.slice(0, 2).map((g, i) => (i ? `${g} hidden gems` : `new ${g}`)) : ['new music this week', 'fresh finds'];
        if (genres.length === 1) queries.push(`${genres[0]} hidden gems`);
        lists.push(...(await Promise.all(queries.map((q) => this.search(q, 15)))));
        return interleave(lists, 30, unheard);
      }
      case 'for-you': {
        const row = this.taste.tasteRow();
        const picks = row ? await row.load().catch(() => [] as SongData[]) : [];
        const extra = picks.length < 10 ? await this.search(genres[0] ? `${genres[0]} hits` : 'top hits', 20) : [];
        return interleave([picks, extra], 30);
      }
      case 'bollywood-trending': {
        const [a, b] = await Promise.all([this.search('bollywood trending', 15), this.search('new hindi songs', 10)]);
        return interleave([this.local(2, 'moonlit'), a, b], 35);
      }
      case 'lofi': {
        const [a, b] = await Promise.all([this.search('lofi flip', 15), this.search('hindi lofi songs', 10)]);
        return interleave([this.local(3, 'rain'), a, b], 35);
      }
      case 'graveyard-shift': {
        const [a, b] = await Promise.all([this.search('late night songs', 15), this.search('dark pop', 10)]);
        return interleave([this.local(4, 'moonlit'), a, b], 35);
      }
    }
    return [];
  }

  /** App mode: songs by the "fans might also like" artists of your top artists (catalog artist pages). */
  private async relatedArtistSongs(artists: string[]): Promise<SongData[][]> {
    const related = new Map<string, string>(); // browseId → name
    await Promise.all(
      artists.map(async (name) => {
        try {
          const found = (await this.api.search(name, 'artists')).collections.find((c) => c.kind === 'artist');
          if (!found) return;
          const page = await this.api.artist(found.browseId);
          page.sections
            .flatMap((s) => s.collections)
            .filter((c) => c.kind === 'artist' && c.browseId !== found.browseId)
            .slice(0, 3)
            .forEach((c) => related.set(c.browseId, c.title));
        } catch {}
      }),
    );
    return Promise.all([...related.values()].slice(0, 5).map(async (a) => this.byArtist(await this.search(a, 8), a)));
  }

  // ---------- song lengths ----------
  // Marrow's own songs (src/app/data) have no length in their JSON. The playlist page reads it once from the
  // file's metadata (preload="metadata" on a detached Audio object, never the player's <audio>) and keeps it here.
  private readonly durations = readJson<Record<string, number>>(DURATIONS_KEY, {});

  withDurations(songs: SongData[]): SongData[] {
    return songs.map((s) => (s.duration || !this.durations[String(s.id)] ? s : { ...s, duration: this.durations[String(s.id)] }));
  }

  /** Reads the lengths that are still missing (3 at a time); calls back with each one. */
  async probeDurations(songs: SongData[], found: (id: string, seconds: number) => void): Promise<void> {
    const todo = songs.filter((s) => !s.duration && typeof s.id === 'number' && s.song).slice(0, 40);
    const one = (s: SongData) =>
      new Promise<void>((done) => {
        const a = new Audio();
        const end = () => {
          clearTimeout(timer);
          a.removeAttribute('src');
          a.load();
          done();
        };
        const timer = setTimeout(end, 8000);
        a.preload = 'metadata';
        a.muted = true;
        a.onloadedmetadata = () => {
          if (isFinite(a.duration) && a.duration > 0) {
            this.durations[String(s.id)] = Math.round(a.duration);
            writeJson(DURATIONS_KEY, this.durations);
            found(String(s.id), Math.round(a.duration));
          }
          end();
        };
        a.onerror = end;
        a.src = this.storage.getSongsFromLS().find((x) => String(x.id) === String(s.id))?.songAudio || s.song;
      });
    for (let i = 0; i < todo.length; i += 3) await Promise.all(todo.slice(i, i + 3).map(one));
  }
}
