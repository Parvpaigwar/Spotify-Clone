import { DOCUMENT, Injectable, WritableSignal, inject, signal } from '@angular/core';
import { SongData } from '../core/models';
import { OnlineSongsService } from '../core/online-songs.service';
import { YtCollection, YtMusicApi } from '../core/ytmusic';
import { isWeb } from '../core/mode';

// Port of search.js.
// Search: your own songs + YouTube Music (through Marrow's backend: InnerTube search, like SimpMusic):
// songs (filter=songs), then the artists / albums / playlists of the general search as cards that open their pages.
// The input (#searchInput) lives in the top bar, which calls onInput / onSubmit; the groups render in #searchResults
// (main view) from the signals below.

const LIMIT = 12;

const SEARCHING = ['Digging through the graveyard…', 'Rattling the crates…', 'Asking the bones…', 'Dusting off old records…'];
const EMPTY = ['Nothing here but bones 🦴', 'Dug deep, found nothing. Try another name.', 'Not even a rattle. Try a different spelling.'];

/** One labelled row of results (old createGroup), filled in when its source answers. */
export interface SearchGroup {
  title: string;
  note: string;
  songs: WritableSignal<SongData[]>;
  collections: WritableSignal<YtCollection[]>;
  status: WritableSignal<string>;
  statusEmpty: WritableSignal<boolean>; // .is-empty: shows the sleeping skull
  statusHidden: WritableSignal<boolean>;
  show(songs: SongData[]): void;
  showCollections(items: YtCollection[]): void;
  fail(message?: string): void;
}

const createGroup = (title: string, note: string): SearchGroup => {
  const group: SearchGroup = {
    title,
    note,
    songs: signal([]),
    collections: signal([]),
    status: signal(SEARCHING[Math.floor(Math.random() * SEARCHING.length)]),
    statusEmpty: signal(false),
    statusHidden: signal(false),
    show(songs) {
      group.songs.set([...group.songs(), ...songs]);
      group.status.set(songs.length ? '' : EMPTY[Math.floor(Math.random() * EMPTY.length)]);
      group.statusEmpty.set(!songs.length); // shows the sleeping skull
      group.statusHidden.set(songs.length > 0);
    },
    showCollections(items) {
      group.collections.set(items);
      group.status.set(items.length ? '' : EMPTY[Math.floor(Math.random() * EMPTY.length)]);
      group.statusEmpty.set(!items.length);
      group.statusHidden.set(items.length > 0);
    },
    fail(message) {
      group.status.set(message || "The crypt didn't answer. Try again in a few seconds.");
      group.statusEmpty.set(true);
    },
  };
  return group;
};

@Injectable({ providedIn: 'root' })
export class SearchService {
  private readonly document = inject(DOCUMENT);
  private readonly onlineSongs = inject(OnlineSongsService);
  private readonly api = inject(YtMusicApi);

  /** Type-ahead suggestions for #searchInput (<datalist id="searchSuggestions">). */
  readonly suggestions = signal<string[]>([]);
  private suggestController: AbortController | null = null;

  /** #searchResults [hidden] */
  readonly resultsHidden = signal(true);
  /** Groups inside #searchResults (empty = textContent ""). */
  readonly groups = signal<SearchGroup[]>([]);

  private allSongs: SongData[] = [];
  private controller: AbortController | null = null;
  private timer: any = null;

  // Remember results for this visit, so retyping a query doesn't call the server again
  private readonly cache = new Map<string, any[]>();

  private searchLocal(query: string): SongData[] {
    const q = query.toLowerCase();
    return this.allSongs.filter((s) => s.name.toLowerCase().includes(q) || s.singer.toLowerCase().includes(q));
  }

  private searchSongs = (query: string, signal: AbortSignal) => this.onlineSongs.searchSongs(query, LIMIT, signal, true);
  private searchAll = async (query: string, signal: AbortSignal) => (await this.api.search(query, undefined, signal)).collections as any[];

  private cached = <T,>
    (source: string, search: (query: string, signal: AbortSignal) => Promise<T[]>) =>
    async (query: string, signal: AbortSignal) => {
      const key = `${source}:${query.toLowerCase()}`;
      if (this.cache.has(key)) return this.cache.get(key);
      const results = await search(query, signal);
      this.cache.set(key, results);
      return results;
    };
  private searchSongsCached = this.cached('songs', this.searchSongs);
  private searchAllCached = this.cached('all', this.searchAll);

  setupSearch(allSongs: SongData[]): void {
    this.allSongs = allSongs;
  }

  private run(rawQuery: string): void {
    const query = rawQuery.trim();
    this.controller?.abort(); // drop results of the previous (older) search
    this.groups.set([]);

    if (query.length < 2) {
      this.resultsHidden.set(true);
      return;
    }
    this.resultsHidden.set(false);
    this.document.querySelector('.App__main-view')?.scrollTo({ top: 0, behavior: 'smooth' }); // results sit at the top
    this.controller = new AbortController();
    const { signal } = this.controller;

    const local = createGroup('Your songs', '');
    const songs = createGroup('Songs', '');
    const artists = createGroup('Artists', '');
    const albums = createGroup('Albums & singles', '');
    const playlists = createGroup('Playlists', '');
    this.groups.set(isWeb ? [local, songs] : [local, songs, artists, albums, playlists]);

    local.show(this.searchLocal(query));

    const failed = (group: SearchGroup) => (err: any) => {
      if (err.name === 'AbortError') return;
      console.error(err);
      group.fail(err.code === 'OFFLINE' ? err.message : undefined);
    };
    this.searchSongsCached(query, signal).then((list) => !signal.aborted && songs.show(list)).catch(failed(songs));
    if (isWeb) return; // the website searches songs only (iTunes)
    this.searchAllCached(query, signal)
      .then((items: YtCollection[]) => {
        if (signal.aborted) return;
        artists.showCollections(items.filter((c) => c.kind === 'artist').slice(0, 8));
        albums.showCollections(items.filter((c) => c.kind === 'album').slice(0, 12));
        playlists.showCollections(items.filter((c) => c.kind === 'playlist').slice(0, 12));
        // hide empty collection groups instead of showing "nothing here" three times
        this.groups.update((gs) => gs.filter((g) => g === local || g === songs || g.collections().length));
      })
      .catch((err) => {
        failed(artists)(err);
        this.groups.update((gs) => gs.filter((g) => g !== albums && g !== playlists));
      });
  }

  // Type-ahead (get_search_suggestions; app / server mode), shown by the browser under the search box
  suggest(value: string): void {
    this.suggestController?.abort();
    const q = value.trim();
    if (isWeb || q.length < 2) return this.suggestions.set([]);
    this.suggestController = new AbortController();
    this.api
      .suggestions(q, this.suggestController.signal)
      .then(({ suggestions }) => this.suggestions.set(suggestions))
      .catch(() => {});
  }

  // Search as you type (after a short pause) and on Enter
  // (`readValue` is read when the timer fires, like the old `run(input.value)`)
  onInput(readValue: () => string): void {
    clearTimeout(this.timer);
    this.suggest(readValue());
    this.timer = setTimeout(() => this.run(readValue()), 600); // wait until typing pauses
  }

  onSubmit(value: string): void {
    clearTimeout(this.timer);
    this.run(value);
  }

  /** Back from the results (NavStackService): hide them and empty the box. */
  clear(): void {
    clearTimeout(this.timer);
    this.controller?.abort();
    this.resultsHidden.set(true);
    this.groups.set([]);
    this.suggestions.set([]);
    const input = this.document.getElementById('searchInput') as HTMLInputElement | null;
    if (input) input.value = '';
  }

  /** A search started from a page (Browse tiles, a friend's song): the top bar puts the words in the box. */
  readonly external = signal<{ query: string } | null>(null);
  searchFor(query: string): void {
    this.external.set({ query });
    this.onSubmit(query);
  }
}
