import { Injectable, WritableSignal, computed, inject, signal } from '@angular/core';
import { SongData } from '../core/models';
import { OnlineSongsService } from '../core/online-songs.service';
import { YtCollection, YtMusicApi } from '../core/ytmusic';
import { isWeb } from '../core/mode';
import { View, ViewService } from './view.service';
import { SearchHistoryService } from './search-history.service';

// Port of search.js.
// Search: your own songs + YouTube Music (through Marrow's backend: InnerTube search, like SimpMusic):
// songs (filter=songs), then the artists / albums / playlists of the general search as cards that open their pages.
// Since 2026-11-30 everything shows on the SEARCH PAGE (search-page.component.ts, SimpMusic's search screen): the top
// bar's #searchInput (desktop) or the page's own box (phones) call onInput / onSubmit; empty box = recent searches,
// typing = suggestions + top results, Enter = the groups below in #searchResults.

const LIMIT = 25; // (was 12: the website showed too few songs, user 2026-12-05)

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

/** What the search page shows: recent searches (empty box), suggestions + top results (typing), results (submitted). */
export type SearchPhase = 'recent' | 'typing' | 'results';

@Injectable({ providedIn: 'root' })
export class SearchService {
  private readonly onlineSongs = inject(OnlineSongsService);
  private readonly api = inject(YtMusicApi);
  private readonly views = inject(ViewService);
  readonly history = inject(SearchHistoryService);

  // ---------- the search page (search-page.component.ts) ----------
  /** The page is open (one back-stack entry: Back / ← closes it). */
  readonly isOpen = signal(false);
  /** The words in the box (the top bar's #searchInput and the page's own input show the same text). */
  readonly query = signal('');
  /** Enter / a suggestion / a history row was picked: the full results show. Typing again goes back to suggestions. */
  readonly submitted = signal(false);
  /** The page that was on screen when search opened. A page opened FROM search (album, artist…) covers it; Back
   *  from that page shows the search page again (SimpMusic does the same). */
  private viewAtOpen: View | null = null;
  readonly visible = computed(() => this.isOpen() && this.views.current() === this.viewAtOpen);
  readonly phase = computed<SearchPhase>(() => (this.submitted() ? 'results' : this.query().trim() ? 'typing' : 'recent'));
  /** Bumped when the page's input should take the focus (phones: the top bar box hands over to the page). */
  readonly focusRequest = signal(0);

  /** Type-ahead suggestions from the catalog (app mode). */
  readonly suggestions = signal<string[]>([]);
  private suggestController: AbortController | null = null;
  /** Suggestion rows: matching recent queries first (clock icon), then the catalog's (search icon). */
  readonly suggestionRows = computed(() => {
    const q = this.query().trim().toLowerCase();
    if (!q) return [];
    const mine = this.history.queries().filter((h) => h.toLowerCase().includes(q) && h.toLowerCase() !== q).slice(0, 3);
    const seen = new Set(mine.map((m) => m.toLowerCase()));
    const theirs = this.suggestions().filter((s) => !seen.has(s.toLowerCase())).slice(0, 8);
    return [...mine.map((text) => ({ text, recent: true })), ...theirs.map((text) => ({ text, recent: false }))];
  });

  /** #searchResults [hidden]: only the results phase shows the groups. */
  // (the website has no type-ahead: typing shows the full results right away, user 2026-12-05)
  readonly resultsHidden = computed(() => !this.isOpen() || !(this.submitted() || (isWeb && !!this.query().trim())));
  /** Groups of the latest search (also feed the "Top results" while typing). */
  readonly groups = signal<SearchGroup[]>([]);

  private allSongs: SongData[] = [];
  private controller: AbortController | null = null;
  private timer: any = null;
  private lastRun = '';

  // Remember results for this visit, so retyping a query doesn't call the server again
  private readonly cache = new Map<string, any[]>();

  private searchLocal(query: string): SongData[] {
    const q = query.toLowerCase();
    return this.allSongs.filter((s) => s.name.toLowerCase().includes(q) || s.singer.toLowerCase().includes(q));
  }

  // (history is recorded by SearchHistoryService on submit, never per keystroke)
  private searchSongs = (query: string, signal: AbortSignal) => this.onlineSongs.searchSongs(query, LIMIT, signal, false);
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

  private run(rawQuery: string, min = 2): void {
    const query = rawQuery.trim();
    if (query && query === this.lastRun && this.groups().length) return; // already showing (typing → Enter)
    this.controller?.abort(); // drop results of the previous (older) search
    this.groups.set([]);
    this.lastRun = '';
    if (query.length < min) return;
    this.lastRun = query;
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

  // Type-ahead (get_search_suggestions; app mode). The website has none: its rows are the recent queries that match.
  suggest(value: string): void {
    this.suggestController?.abort();
    const q = value.trim();
    if (isWeb || q.length < 1) return this.suggestions.set([]);
    this.suggestController = new AbortController();
    this.api
      .suggestions(q, this.suggestController.signal)
      .then(({ suggestions }) => this.query().trim() === q && this.suggestions.set(suggestions))
      .catch(() => {});
  }

  /** Opens the page (from the top bar box, the Library / footer "dig up" buttons, a page's search). */
  openPage(focus = true): void {
    if (!this.isOpen()) {
      this.viewAtOpen = this.views.current();
      this.isOpen.set(true);
      this.history.refresh();
    } else if (!this.visible()) {
      this.viewAtOpen = this.views.current(); // reopened on top of a page opened from search
    }
    if (focus) this.focusRequest.update((n) => n + 1);
  }

  /** ← / Back / Home: the page closes and forgets the words (history stays). */
  closePage(): void {
    this.isOpen.set(false);
    this.clear();
  }

  // Typing: suggestions at once, the quick top results after a short pause
  // (`readValue` is read when the timer fires, like the old `run(input.value)`)
  onInput(readValue: () => string): void {
    const value = readValue();
    this.query.set(value);
    this.submitted.set(false);
    this.openPage(false);
    clearTimeout(this.timer);
    this.suggest(value);
    this.timer = setTimeout(() => this.run(readValue()), 450); // wait until typing pauses
  }

  /** Enter, a suggestion or a recent query: the full results, and the query joins the history. */
  onSubmit(value: string, { record = true } = {}): void {
    const q = value.trim();
    clearTimeout(this.timer);
    this.suggestController?.abort();
    this.query.set(value);
    if (!q) return;
    this.openPage(false);
    this.submitted.set(true);
    if (record) this.history.addQuery(q);
    this.run(q, 1);
  }

  /** Back to an empty box (the page stays open). */
  clear(): void {
    clearTimeout(this.timer);
    this.controller?.abort();
    this.suggestController?.abort();
    this.lastRun = '';
    this.query.set('');
    this.submitted.set(false);
    this.groups.set([]);
    this.suggestions.set([]);
  }

  /** A search started from a page (Browse tiles, mood chips, a friend's song): the page opens with its results. */
  searchFor(query: string): void {
    this.openPage(false);
    this.onSubmit(query, { record: false });
  }
}
