import { Injectable, WritableSignal, effect, inject, signal, untracked } from '@angular/core';
import { SongData } from '../core/models';
import { OnlineSongsService } from '../core/online-songs.service';
import { StorageService } from '../core/storage.service';
import { TasteService } from '../core/taste.service';
import { AccountService } from '../core/account.service';
import { YtCollection, YtMusicApi, YtTrack, trackToSong } from '../core/ytmusic';
import { isWeb } from '../core/mode';
import { searchAlbums, searchPodcastEpisodes } from '../core/itunes';
import { later, warmImages, whenQuiet } from '../core/idle';

// Port of onlineRows.js.
// Extra home-page rows (same sections in both modes, see loadOnlineRows), ABOVE the local songs
// (2026-11-28: personal + online rows first, Marrow's own rows after, in a random order):
//  - YouTube Music's own Home feed (FEmusic_home: mixes, charts, new releases, community playlists…), personal to
//    the listener through their own anonymous visitor id on this device (TasteService → setPersonalScope);
//  - Marrow's genre rows, each a song search, ORDERED BY THE LISTENER'S TASTE (2026-11-30);
//  - the personal rows (#tasteRow): Picked for your bones · Listen again · Because you played <song>.
// Each row appears as soon as its source answers; a row whose source fails is removed.
// Cards are saved to songsLS like local ones, so play / like / forward / history work the same.
// The rows render in the main view (#tasteRow / #onlineRows) from the signals below.
// The whole home is rebuilt when the listener changes (log in / out): TasteService.scope.

// Each online row gets one of the skeleton pictures next to its title (public/theme/pins)
const SKULLS = ['red-headphones', 'headphones-rock', 'flower-headphones', 'real-headphones', 'red-earphones', 'gold-headphones', 'hooded-headphones', 'candle-turntable'];

/** One section created by the old createSection / addRow. */
export interface OnlineRow {
  title: string;
  note: string;
  skull: string; // full src of .App__section-skull
  songs: WritableSignal<SongData[]>;
  collections: WritableSignal<YtCollection[]>;
  hidden: WritableSignal<boolean>;
  expanded: WritableSignal<boolean>;
  /** Home chips (All / Music / Podcasts): a podcast shelf shows under Podcasts, everything else under Music. */
  kind: WritableSignal<'music' | 'podcast'>;
  /** Merged into the graveyard "Back from the grave" instead of drawn as a row (home-viz.service.ts): the three
   *  genre rows this listener cares least about. */
  grave?: boolean;
}

type RowResult = SongData[] | { songs: SongData[]; collections: YtCollection[]; podcast?: boolean };

interface RowSource {
  title: string;
  note: string;
  load: () => Promise<RowResult>;
  mood?: string;
  /** Stamped on songs that have none (catalog songs carry no genre), so playing them teaches the genre taste. */
  genre?: string;
  skull?: string;
  grave?: boolean;
}

/** Marrow's genre rows. Cold start (a new listener) = this order; then ranked by the listener's genre scores
 *  (names matching `match`), artist rows also by the artist's score. The last three go into the graveyard. */
interface GenreRow {
  title: string;
  mood: string;
  query: string;
  genre: string;
  match: RegExp;
  artist?: boolean;
}
export const GENRE_ROWS: GenreRow[] = [
  { title: 'Bollywood hits', mood: 'moonlit', query: 'bollywood hits', genre: 'Bollywood', match: /bollywood|hindi|filmi|indian/i },
  { title: 'Punjabi hits', mood: 'party', query: 'punjabi hits', genre: 'Punjabi', match: /punjabi|bhangra/i },
  { title: 'Arijit Singh', mood: 'moonlit', query: 'arijit singh', genre: 'Bollywood', match: /arijit/i, artist: true },
  { title: 'Hip-Hop & Rap', mood: 'drive', query: 'hip hop hits', genre: 'Hip-Hop/Rap', match: /hip.?hop|\brap\b/i },
  { title: 'Lo-fi flips', mood: 'rain', query: 'lofi flip', genre: 'Lo-fi', match: /lo.?fi|chill|ambient/i },
  { title: 'EDM & Dance', mood: 'party', query: 'edm hits', genre: 'Dance', match: /edm|dance|electronic|house|techno/i },
  { title: 'Pop hits', mood: 'drive', query: 'pop hits', genre: 'Pop', match: /\bpop\b/i },
];
/** How many of the lowest-ranked genre rows the graveyard takes. */
const GRAVE_COUNT = 3;

/** The genre rows in this listener's order (+ one row for a favourite genre none of them covers). Exported for tests. */
export function rankGenreRows(genres: Record<string, number>, artists: Record<string, number>): GenreRow[] {
  const sum = (map: Record<string, number>, re: RegExp) => Object.entries(map).reduce((n, [name, v]) => (re.test(name) ? n + v : n), 0);
  const scored = GENRE_ROWS.map((row, i) => ({ row, i, score: sum(genres, row.match) + (row.artist ? sum(artists, row.match) : 0) }));
  scored.sort((a, b) => b.score - a.score || a.i - b.i); // ties keep the cold-start order
  const ranked = scored.map((s) => s.row);
  const [fav, favScore] = Object.entries(genres).sort((a, b) => b[1] - a[1])[0] || ['', 0];
  if (fav && favScore >= 3 && !GENRE_ROWS.some((r) => r.match.test(fav)) && !/podcast|audiobook/i.test(fav))
    ranked.unshift({ title: `More ${fav}`, mood: '', query: `${fav} hits`, genre: fav, match: /$^/ });
  return ranked;
}

const playable = (t: YtTrack) => !t.isLive && t.videoType !== 'MUSIC_VIDEO_TYPE_PODCAST_EPISODE';
/** Take turns between lists (a mix, not list after list), each song once. */
const interleave = (lists: SongData[][], max: number): SongData[] => {
  const out: SongData[] = [];
  const seen = new Set<string>();
  for (let i = 0; out.length < max && lists.some((l) => l[i]); i++)
    for (const l of lists) if (l[i] && !seen.has(String(l[i].id)) && out.length < max) seen.add(String(l[i].id)) && out.push(l[i]);
  return out;
};

@Injectable({ providedIn: 'root' })
export class OnlineRowsService {
  private readonly onlineSongs = inject(OnlineSongsService);
  private readonly storage = inject(StorageService);
  private readonly taste = inject(TasteService);
  private readonly api = inject(YtMusicApi);
  private readonly account = inject(AccountService);

  /** Sections inside #tasteRow (the personal rows) and #onlineRows, in page order. A removed section leaves the list. */
  readonly tasteRows = signal<OnlineRow[]>([]);
  readonly rows = signal<OnlineRow[]>([]);

  private skullIndex = 0;
  /** loadOnlineRows' arguments, kept for the rebuild after a login / logout. */
  private base: { seenIds: Set<string>; withTaste: boolean } | null = null;
  /** Bumped by every build: answers for an older build (the previous listener's) are dropped. */
  private generation = 0;
  /** Whose home is on the page (TasteService.scope when it was built). */
  private builtFor: string | null | undefined = undefined;
  /** Rows of the current build / of the podcast rows whose source failed (offline): rebuilt when the server is
   *  reachable again (AccountService.reconnects), without an app restart. */
  private failed = 0;
  private podcastsFailed = 0;

  constructor() {
    // Another listener (log in / out / switch account): their own home, at once
    effect(() => {
      const scope = this.taste.scope();
      untracked(() => {
        if (this.base && scope && this.builtFor !== undefined && scope !== this.builtFor) this.build();
      });
    });
    // Back online: the rows that failed come back (the whole home is rebuilt only when some failed)
    let seen = this.account.reconnects();
    effect(() => {
      const n = this.account.reconnects();
      if (n === seen) return;
      seen = n;
      untracked(() => this.recover());
    });
  }

  /** Rebuild what failed to load (offline). Public for tests / pull to refresh. */
  recover(): void {
    if (this.base && this.failed > 0) this.build();
    if (this.podcastsLoaded && this.podcastsFailed > 0) {
      this.podcastsLoaded = false;
      this.podcastRows.set([]);
      this.loadPodcasts();
    }
  }

  private createSection(title: string, note: string): OnlineRow {
    return {
      title,
      note,
      skull: `/theme/pins/${SKULLS[this.skullIndex++ % SKULLS.length]}.webp`,
      songs: signal([]),
      collections: signal([]),
      hidden: signal(false),
      expanded: signal(false),
      kind: signal('music'),
    };
  }

  // Add one row: { title, note, load, mood?, skull? }. Shown when its songs arrive, removed if none.
  private addRow(list: WritableSignal<OnlineRow[]>, { title, note, load, mood, genre, skull, grave }: RowSource, seenIds: Set<string>, gen: number | null = null, onFail = () => void this.failed++) {
    const section = this.createSection(title, note);
    if (skull) section.skull = `/theme/pins/${skull}.webp`;
    if (grave) section.grave = true;
    section.hidden.set(true); // shown when its songs arrive
    list.update((rows) => [...rows, section]); // appended now so the row order stays fixed
    const remove = () => list.update((rows) => rows.filter((row) => row !== section));

    load()
      .then((result) => {
        if (gen !== null && gen !== this.generation) return; // the home was rebuilt for another listener meanwhile
        const songs = Array.isArray(result) ? result : result.songs;
        const collections = Array.isArray(result) ? [] : result.collections;
        const fresh = songs
          .filter((song) => !seenIds.has(String(song.id)))
          .map((song) => (mood || (genre && !song.genre) ? { ...song, ...(mood ? { mood } : {}), ...(genre && !song.genre ? { genre } : {}) } : song));
        fresh.forEach((song) => seenIds.add(String(song.id)));
        // shown together with the other rows that answered meanwhile (one render, see arrive)
        this.arrive(() => {
          if (gen !== null && gen !== this.generation) return;
          this.storage.saveSongs(fresh);
          if (!Array.isArray(result) && result.podcast) section.kind.set('podcast');
          section.songs.set(fresh);
          section.collections.set(collections);
          if (fresh.length || collections.length) section.hidden.set(false);
          else remove();
        });
      })
      .catch((error) => {
        if (gen !== null && gen !== this.generation) return;
        onFail();
        console.warn(`Couldn't load "${title}":`, error.message);
        this.arrive(remove);
      });
  }

  // Rows answer one by one over several seconds right after launch; each answer used to re-render the home on its
  // own while the listener scrolled (2026-12-02 startup perf). Now answers that come in together are applied
  // together (≈ 1 render per burst), and not in the middle of a scroll gesture (at the latest 0.8 s later).
  private arrivals: (() => void)[] = [];
  private arriveScheduled = false;
  private arrive(apply: () => void): void {
    this.arrivals.push(apply);
    if (this.arriveScheduled) return;
    this.arriveScheduled = true;
    later(() => whenQuiet(() => {
      this.arriveScheduled = false;
      const batch = this.arrivals.splice(0);
      for (const fn of batch) fn();
      warmImages(); // their covers further down: fetched in the background before the listener scrolls there
    }, 800), 60);
  }

  // `seenIds`: IDs already on the page. A song shows only once, so "next song" (page order) never loops.
  // `withTaste`: add the personal rows (#tasteRow, above the other rows).
  // ONE home for both modes (user rule 2026-11-29: "one UI, app or web; only the functionality differs"):
  // the same sections, titles and order in Web and App mode; only where each section's songs / albums come from
  // differs (app: the catalog's Home feed + catalog searches / radio on the device; web: iTunes Search):
  //   [personal: Picked for your bones · Listen again · Because you played X]
  //   Quick picks · Dig into these (playlists / albums) · genre rows 1–4 · New releases · genre rows 5–7 (graveyard).
  // Personal (2026-11-30, SimpMusic-style, per listener): the personal rows come from the account's own history
  // (TasteService seeds), Quick picks mixes in a radio of their liked / recent songs, the genre rows are ordered by
  // their genre taste. A new listener gets the fixed cold-start home (no personal rows, the fixed genre order).
  loadOnlineRows(seenIds = new Set<string>(), withTaste = false): void {
    this.base = { seenIds: new Set(seenIds), withTaste };
    this.build();
  }

  private async build(): Promise<void> {
    const gen = ++this.generation;
    this.failed = 0;
    this.tasteRows.set([]);
    this.rows.set([]);
    this.skullIndex = 0;
    this.builtFor = this.taste.scope();
    await this.taste.ready(); // the listener's scores + seeds (their local copy is instant; a new device waits ≤ 2.5 s)
    if (gen !== this.generation) return;
    this.builtFor = this.taste.scope();
    const seenIds = new Set(this.base!.seenIds);
    const add = (list: WritableSignal<OnlineRow[]>, row: RowSource) => this.addRow(list, row, seenIds, gen);
    const mine = this.taste.personalSongs();
    // a seed for radio-style rows: a real artist's song (Marrow's own songs have made-up artists), not an episode
    const seedable = (s: SongData) => typeof s.id !== 'number' && !String(s.id).startsWith('pod:') && !s.episode && !!s.singer;
    const becauseSeed = mine.recent.find(seedable) || null;
    // Quick picks' seed: a liked / recent song by ANOTHER artist when there is one, so the two radios differ
    const others = [...mine.liked, ...mine.recent].filter((s) => seedable(s) && s.id !== becauseSeed?.id);
    const artistOf = (s: SongData | null) => (s ? this.taste.firstArtist(s.singer).toLowerCase() : '');
    const quickSeed = others.find((s) => artistOf(s) !== artistOf(becauseSeed)) || others[0] || null;

    if (this.base!.withTaste) {
      const personal = this.taste.tasteRow();
      // a taste search that finds nothing in this mode's catalog must not drop the row in one mode only
      if (personal)
        add(this.tasteRows, { ...personal, load: async () => {
          const picks = await personal.load().catch(() => [] as SongData[]);
          return picks.length >= 5 ? picks : this.onlineSongs.searchSongs('trending songs', 20);
        } });
      // Listen again (≈ SimpMusic's "most played" from its play counts): the account's most played, then recent plays
      const again = interleave([mine.listenAgain], 20);
      for (const s of mine.recent) if (again.length < 20 && !again.some((a) => String(a.id) === String(s.id))) again.push(s);
      if (again.length >= 4) add(this.tasteRows, { title: 'Listen again', note: 'your most played', load: async () => again, skull: 'vinyl-skull' });
      // Because you played <song>: app = the catalog's radio of that song (the "related" list); web = more by its artist
      if (becauseSeed)
        add(this.tasteRows, { title: `Because you played ${becauseSeed.name}`, note: becauseSeed.singer, load: () => this.relatedTo(becauseSeed), skull: 'dancing-earbuds' });
    }

    const home = isWeb ? null : this.api.home();
    home?.catch(() => {}); // each row handles its own failure
    const shelves = async () => (await home!).sections;
    const fromShelves = async (kind: 'album' | 'playlist') => {
      const seen = new Set<string>();
      return (await shelves())
        .flatMap((s) => s.collections)
        .filter((c) => c.kind === kind && !c.browseId?.startsWith('MPSP') && !seen.has(c.browseId) && seen.add(c.browseId));
    };
    const catalogSearch = async (q: string, filter: string) => (await this.api.search(q, filter)).collections;

    const quickPicks: RowSource = {
      title: 'Quick picks',
      note: '',
      load: async () => {
        // personal half: a radio of one of their liked / recent songs (cold start: none)
        const personal = quickSeed ? this.relatedTo(quickSeed).catch(() => [] as SongData[]) : Promise.resolve([] as SongData[]);
        let general: SongData[];
        if (isWeb) general = await this.onlineSongs.searchSongs('top hits 2026', 20);
        else {
          const shelf = (await shelves().catch(() => [])).find((s) => s.tracks.filter(playable).length >= 5);
          general = shelf ? shelf.tracks.filter(playable).map((t) => trackToSong(t)) : await this.onlineSongs.searchSongs('top hits 2026', 20);
        }
        return interleave([await personal, general], 20);
      },
    };
    const digInto: RowSource = {
      title: 'Dig into these',
      note: '',
      load: async () => {
        if (isWeb) return { songs: [], collections: await searchAlbums(this.taste.topArtists(1)[0] || 'bollywood hits', 12) };
        const lists = await fromShelves('playlist').catch(() => []);
        return { songs: [], collections: (lists.length >= 3 ? lists : await catalogSearch('top hits playlist', 'playlists')).slice(0, 12) };
      },
    };
    const newReleases: RowSource = {
      title: 'New releases',
      note: '',
      load: async () => {
        if (isWeb) return { songs: [], collections: await searchAlbums('new hindi songs', 12, true) };
        const albums = await fromShelves('album').catch(() => []);
        return { songs: [], collections: (albums.length >= 3 ? albums : await catalogSearch('new releases 2026', 'albums')).slice(0, 12) };
      },
    };
    const ranked = rankGenreRows(this.taste.genreScores(), this.taste.artistScores());
    const genreRows: RowSource[] = ranked.map((row, i) => ({
      title: row.title,
      note: '',
      mood: row.mood || undefined,
      genre: row.genre,
      grave: i >= ranked.length - GRAVE_COUNT,
      load: () => this.onlineSongs.searchSongs(row.query, 20),
    }));
    const sources = [quickPicks, digInto, ...genreRows.slice(0, genreRows.length - GRAVE_COUNT), newReleases, ...genreRows.slice(-GRAVE_COUNT)];
    for (const row of sources) add(this.rows, row);
  }

  /** Songs like this one. App: the catalog's radio of the song (the device's /next, as SimpMusic's related /
   *  radio); a website iTunes card is matched first. Web: more by its artist + its genre (iTunes has no "related"). */
  private async relatedTo(seed: SongData): Promise<SongData[]> {
    const artist = this.taste.firstArtist(seed.singer);
    if (!isWeb) {
      let videoId: string | undefined = seed.videoId;
      if (!videoId) videoId = (await this.api.match(seed.name, seed.singer, seed.duration).catch(() => null))?.videoId;
      if (videoId) {
        const tracks = (await this.api.queue(videoId).catch(() => null))?.tracks || [];
        const list = tracks.filter((t) => playable(t) && t.videoId !== videoId).map((t) => trackToSong(t));
        if (list.length >= 5) return list.slice(0, 20);
      }
    }
    // generous lists: other rows (Picked for your bones, an artist row) may already show the artist's top songs,
    // and a song shows only once per page, so this row lives off the rest
    const [byArtist, byGenre] = await Promise.all([
      this.onlineSongs.searchSongs(artist, 40).catch(() => [] as SongData[]),
      this.onlineSongs.searchSongs(seed.genre ? `${seed.genre} hits` : `${artist} mix`, 20).catch(() => [] as SongData[]),
    ]);
    const same = (s: SongData) => s.name.trim().toLowerCase() === seed.name.trim().toLowerCase();
    return interleave([byArtist.filter((s) => !same(s)), byGenre.filter((s) => !same(s))], 40);
  }

  // ---------- Podcasts chip ----------
  /** Podcast rows (home "Podcasts" chip), loaded the first time the chip is picked. */
  readonly podcastRows = signal<OnlineRow[]>([]);
  private podcastsLoaded = false;

  // app: the catalog's podcast shows + episodes (search filters `podcasts` / `episodes`);
  // web: iTunes podcast episodes (each plays its own audio file through <audio>).
  private readonly PODCASTS: { title: string; query: string; shows?: boolean }[] = [
    { title: 'Episodes for the night shift', query: 'true crime' },
    { title: 'Shows that talk music', query: 'music podcast', shows: true },
    { title: 'Laugh till your jaw drops', query: 'comedy' },
    { title: 'Stories from the crypt', query: 'horror stories', shows: true },
    { title: 'Bollywood gossip, bone dry', query: 'bollywood podcast' },
    { title: 'Talk with your skull', query: 'self improvement' },
  ];

  loadPodcasts(): void {
    if (this.podcastsLoaded) return;
    this.podcastsLoaded = true;
    this.podcastsFailed = 0;
    const seen = new Set<string>();
    for (const row of this.PODCASTS) {
      // same rows in both modes; the website has no show pages, so its "shows" rows hold episodes
      const load = async (): Promise<RowResult> => {
        if (isWeb) return { songs: await searchPodcastEpisodes(row.query, 16), collections: [], podcast: true };
        if (row.shows) {
          const { collections } = await this.api.search(row.query, 'podcasts');
          return { songs: [], collections: collections.map(podcastShow), podcast: true };
        }
        const { tracks } = await this.api.search(row.query, 'episodes');
        return { songs: tracks.filter((t) => !t.isLive).map(episodeSong), collections: [], podcast: true };
      };
      this.addRow(this.podcastRows, { title: row.title, note: '', load, skull: 'headphones-rock' }, seen, null, () => void this.podcastsFailed++);
    }
  }
}

// ---------- podcast helpers (catalog) ----------
const isEpisode = (t: YtTrack) => t.videoType === 'MUSIC_VIDEO_TYPE_PODCAST_EPISODE';

/** A catalog episode as a card song: plays like any song (its audio through <audio>). Its "artist" is the show. */
export const episodeSong = (t: YtTrack): SongData =>
  trackToSong(t, { singer: t.artists?.map((a) => a.name).join(', ') || t.album?.name || 'Podcast episode', badge: 'Episode', episode: true });

/** Podcast shows ("MPSP…") open on the playlist page (the catalog browses MPSP ids as they are). */
export const podcastShow = (c: YtCollection): YtCollection =>
  c.browseId?.startsWith('MPSP') ? { ...c, kind: 'playlist', subtitle: c.subtitle || 'Podcast' } : c;
