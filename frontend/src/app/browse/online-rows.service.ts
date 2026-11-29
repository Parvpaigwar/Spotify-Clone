import { Injectable, WritableSignal, inject, signal } from '@angular/core';
import { SongData } from '../core/models';
import { OnlineSongsService } from '../core/online-songs.service';
import { StorageService } from '../core/storage.service';
import { TasteService } from '../core/taste.service';
import { YtCollection, YtMusicApi, YtTrack, trackToSong } from '../core/ytmusic';
import { isWeb } from '../core/mode';
import { searchAlbums, searchPodcastEpisodes } from '../core/itunes';

// Port of onlineRows.js.
// Extra home-page rows (same sections in both modes, see loadOnlineRows), ABOVE the local songs
// (2026-11-28: personal + online rows first, Marrow's own rows after, in a random order):
//  - YouTube Music's own Home feed (FEmusic_home: mixes, charts, new releases, community playlists…;
//    personal when a YouTube account is signed in on the Settings page);
//  - Marrow's genre rows, each a YouTube Music song search.
// Each row appears as soon as its source answers; a row whose source fails is removed.
// Cards are saved to songsLS like local ones, so play / like / forward / history work the same.
// The rows render in the main view (#tasteRow / #onlineRows) from the signals below.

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
}

type RowResult = SongData[] | { songs: SongData[]; collections: YtCollection[]; podcast?: boolean };

interface RowSource {
  title: string;
  note: string;
  load: () => Promise<RowResult>;
  mood?: string;
  skull?: string;
}

@Injectable({ providedIn: 'root' })
export class OnlineRowsService {
  private readonly onlineSongs = inject(OnlineSongsService);
  private readonly storage = inject(StorageService);
  private readonly taste = inject(TasteService);
  private readonly api = inject(YtMusicApi);

  /** Sections inside #tasteRow (0 or 1) and #onlineRows, in page order. A removed section leaves the list. */
  readonly tasteRows = signal<OnlineRow[]>([]);
  readonly rows = signal<OnlineRow[]>([]);

  private skullIndex = 0;

  private readonly ROWS: RowSource[] = [
    { title: 'Bollywood hits', mood: 'moonlit', query: 'bollywood hits' },
    { title: 'Punjabi hits', mood: 'party', query: 'punjabi hits' },
    { title: 'Arijit Singh', mood: 'moonlit', query: 'arijit singh' },
    { title: 'Hip-Hop & Rap', mood: 'drive', query: 'hip hop hits' },
    { title: 'Lo-fi flips', mood: 'rain', query: 'lofi flip' },
    { title: 'EDM & Dance', mood: 'party', query: 'edm hits' },
    { title: 'Pop hits', mood: 'drive', query: 'pop hits' },
  ].map((row) => ({ ...row, note: '', load: () => this.onlineSongs.searchSongs(row.query, 20) }));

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
  private addRow(list: WritableSignal<OnlineRow[]>, { title, note, load, mood, skull }: RowSource, seenIds: Set<string>) {
    const section = this.createSection(title, note);
    if (skull) section.skull = `/theme/pins/${skull}.webp`;
    section.hidden.set(true); // shown when its songs arrive
    list.update((rows) => [...rows, section]); // appended now so the row order stays fixed
    const remove = () => list.update((rows) => rows.filter((row) => row !== section));

    load()
      .then((result) => {
        const songs = Array.isArray(result) ? result : result.songs;
        const collections = Array.isArray(result) ? [] : result.collections;
        if (!Array.isArray(result) && result.podcast) section.kind.set('podcast');
        const fresh = songs
          .filter((song) => !seenIds.has(String(song.id)))
          .map((song) => (mood ? { ...song, mood } : song));
        fresh.forEach((song) => {
          seenIds.add(String(song.id));
          this.storage.saveSong(song);
        });
        section.songs.set(fresh);
        section.collections.set(collections);
        if (fresh.length || collections.length) section.hidden.set(false);
        else remove();
      })
      .catch((error) => {
        console.warn(`Couldn't load "${title}":`, error.message);
        remove();
      });
  }

  // `seenIds`: IDs already on the page. A song shows only once, so "next song" (page order) never loops.
  // `withTaste`: add the personal "Picked for your bones" row (#tasteRow, above the other rows).
  // ONE home for both modes (user rule 2026-11-29: "one UI, app or web; only the functionality differs"):
  // the same sections, titles and order in Web and App mode; only where each section's songs / albums come from
  // differs (app: the catalog's Home feed + catalog searches on the device; web: iTunes Search):
  //   Quick picks · Dig into these (playlists / albums) · Bollywood · Punjabi · Arijit · Hip-Hop · New releases
  //   · Lo-fi · EDM · Pop.
  loadOnlineRows(seenIds = new Set<string>(), withTaste = false): void {
    const personal = this.taste.tasteRow();
    // a taste search that finds nothing in this mode's catalog must not drop the row in one mode only
    if (personal && withTaste)
      this.addRow(this.tasteRows, { ...personal, load: async () => {
        const picks = await personal.load().catch(() => [] as SongData[]);
        return picks.length >= 5 ? picks : this.onlineSongs.searchSongs('trending songs', 20);
      } }, seenIds);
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
        if (isWeb) return this.onlineSongs.searchSongs('top hits 2026', 20);
        const shelf = (await shelves().catch(() => [])).find((s) => s.tracks.filter((t) => !t.isLive && !isEpisode(t)).length >= 5);
        if (shelf) return shelf.tracks.filter((t) => !t.isLive && !isEpisode(t)).map((t) => trackToSong(t));
        return this.onlineSongs.searchSongs('top hits 2026', 20);
      },
    };
    const digInto: RowSource = {
      title: 'Dig into these',
      note: '',
      load: async () => {
        if (isWeb) return { songs: [], collections: await searchAlbums('bollywood hits', 12) };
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
    const sources = [quickPicks, digInto, ...this.ROWS.slice(0, 4), newReleases, ...this.ROWS.slice(4)];
    for (const row of sources) this.addRow(this.rows, row, seenIds);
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
      this.addRow(this.podcastRows, { title: row.title, note: '', load, skull: 'headphones-rock' }, seen);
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
