import { Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { UiStateService } from '../core/ui-state.service';
import { LikedSongsService } from './liked-songs.service';
import { HomeSongsService } from './home-songs.service';
import { SearchService } from './search.service';
import { OnlineRowsService } from './online-rows.service';
import { SongCardComponent } from './song-card.component';
import { EpisodeCardComponent } from './episode-card.component';
import { BoneLoungeComponent } from './bone-lounge.component';
import { CollectionCardComponent } from './collection-card.component';
import { YtmViewComponent } from './ytm-view.component';
import { ViewService } from './view.service';
import { MixesService } from './mixes.service';
import { AccountService } from '../core/account.service';
import { playlistCover } from '../core/skulls';
import { YtMusicApi } from '../core/ytmusic';
import { LibraryActionsService } from './library-actions.service';
import { CreatePlaylistService } from './create-playlist.service';
import { MHomeComponent } from './m-home/m-home.component';
import { isApp } from '../core/mode';
import { DeviceMusic } from '../core/device/device-music.service';
import { SongData } from '../core/models';
import { HomeVizService } from './home-viz/home-viz.service';
import { CoverFlowComponent } from './home-viz/cover-flow.component';
import { BoneChartComponent } from './home-viz/bone-chart.component';
import { SongCloudComponent } from './home-viz/song-cloud.component';
import { GraveyardComponent } from './home-viz/graveyard.component';
import { TimeDialComponent } from './home-viz/time-dial.component';
import { SongMenuComponent } from './home-viz/song-menu.component';
import { BoneBeatsTileComponent } from '../games/bone-beats/bone-beats-tile.component';

export type HomeChip = 'all' | 'music' | 'podcasts';

// The "Good night" grid: Liked Songs + the listener's own playlists (user decision 2026-11-29: no built-in mixes here;
// the 3 bone-style starter playlists arrive when the email is verified). Up to 8 tiles.
export interface QuickLink {
  key: string;
  kind: 'liked' | 'playlist' | 'hint';
  name: string;
  img: string;
  cover: string;
  id?: number;
  starter?: string | null;
}
const MAX_QUICK = 8;
/** Phones: the Speed dial pages 9 tiles at a time, so it can hold more of the listener's playlists. */
const MAX_QUICK_PHONE = 18;
const PHONE = '(max-width: 768px)';

/** Phone home: mood chips after All / Music / Podcasts (same vibes and searches as the Browse page's curated tiles).
 *  App mode opens the catalog's own mood page when one matches the title; otherwise the chip runs its search. */
export const MOOD_CHIPS: { title: string; query: string; color: string; match: RegExp }[] = [
  { title: 'Feel good', query: 'feel good songs', color: '#ffc200', match: /feel good|happy/i },
  { title: 'Relax', query: 'chill songs', color: '#a4c5ff', match: /relax|chill/i },
  { title: 'Romance', query: 'romantic songs', color: '#ff4fa3', match: /romanc|love/i },
  { title: 'Party', query: 'party hits', color: '#c6ff3d', match: /party/i },
  { title: 'Workout', query: 'workout songs', color: '#ff5a1f', match: /workout|energ/i },
  { title: 'Focus', query: 'focus music', color: '#3ee0d0', match: /focus/i },
  { title: 'Sleep', query: 'sleep music', color: '#6b3fb0', match: /sleep/i },
  { title: 'Sad', query: 'sad songs', color: '#7d8bff', match: /sad/i },
  { title: 'Night drive', query: 'night drive songs', color: '#ff7ad9', match: /commute|drive/i },
];
const LIKED_TILE: QuickLink = { key: 'liked', kind: 'liked', name: 'Liked Songs', img: '/theme/pins/red-headphones.webp', cover: 'cover--pin' };

// Center: main view (old index.html lines 172-311). Host = <main class="App__main-view">.
// Old <template id="songTemplate"> is not rendered: cards are SongCardComponent (div[app-song-card]).
@Component({
  selector: 'main[app-main-view]',
  imports: [
    SongCardComponent, EpisodeCardComponent, BoneLoungeComponent, CollectionCardComponent, YtmViewComponent, NgTemplateOutlet, MHomeComponent,
    CoverFlowComponent, BoneChartComponent, SongCloudComponent, GraveyardComponent, SongMenuComponent, TimeDialComponent, BoneBeatsTileComponent,
  ],
  host: { class: 'App__main-view', '[class.is-detail]': '!!views.current()', '[class.is-phone]': 'phone()', '[attr.data-chip]': 'chip()' },
  templateUrl: './main-view.component.html',
})
export class MainViewComponent {
  private readonly ui = inject(UiStateService);
  private readonly likedSongs = inject(LikedSongsService);
  private readonly mixes = inject(MixesService);
  private readonly actions = inject(LibraryActionsService);
  private readonly createSheet = inject(CreatePlaylistService);
  private readonly account = inject(AccountService);
  private readonly api = inject(YtMusicApi);
  readonly home = inject(HomeSongsService);
  readonly search = inject(SearchService);
  readonly online = inject(OnlineRowsService);
  readonly views = inject(ViewService);
  /** Which rows get a visual (cover flow, bone chart, song cloud) and the graveyard's songs (home-viz/). */
  readonly viz = inject(HomeVizService);

  private readonly device = isApp ? inject(DeviceMusic) : null;

  /** Phones (≤768px) get their own dense home (m-home/), desktop keeps the page below exactly as it was. */
  private readonly phoneQuery = window.matchMedia(PHONE);
  readonly phone = signal(this.phoneQuery.matches);

  constructor() {
    const onChange = (e: MediaQueryListEvent) => this.phone.set(e.matches);
    this.phoneQuery.addEventListener('change', onChange);
    inject(DestroyRef).onDestroy(() => this.phoneQuery.removeEventListener('change', onChange));
  }

  readonly quickLinks = computed<QuickLink[]>(() => this.buildQuickLinks(MAX_QUICK));
  readonly phoneQuickLinks = computed<QuickLink[]>(() => this.buildQuickLinks(MAX_QUICK_PHONE));
  /** Bone Beats tile: after the 5th visible online row, like the phone home's Browse banner + tile (user decision
   *  2026-11-30: not right under the Bone Lounge); fewer rows → after the online rows. */
  readonly beatsAfter = computed(() => this.viz.pageRows().filter((r) => !r.hidden() && this.shows(r.kind()))[4] || null);

  private buildQuickLinks(max: number): QuickLink[] {
    const mine = [...this.actions.playlists()].sort(
      (a, b) => Number(!!b.starter) - Number(!!a.starter) || String(b.createdAt || '').localeCompare(String(a.createdAt || '')) || b.id - a.id,
    );
    const tiles: QuickLink[] = [LIKED_TILE];
    for (const p of mine.slice(0, max - 1)) {
      const { image, coverClass } = playlistCover(p);
      tiles.push({ key: `pl:${p.id}`, kind: 'playlist', id: p.id, name: p.title, img: image, cover: coverClass, starter: p.starter });
    }
    if (!mine.length) {
      const user = this.account.user();
      tiles.push(
        user?.emailVerified
          ? { key: 'make', kind: 'hint', name: 'Make a playlist', img: '/theme/pins/vinyl-hands.webp', cover: 'cover--pin' }
          : { key: 'verify', kind: 'hint', name: 'Verify your email to get 3 starter playlists', img: '/theme/pinkskull.png', cover: 'cover--pinkskull' },
      );
    }
    return tiles;
  }

  // ---------- chips ----------
  readonly chips: { id: HomeChip; label: string }[] = [
    { id: 'all', label: 'All' },
    { id: 'music', label: 'Music' },
    { id: 'podcasts', label: 'Podcasts' },
  ];
  readonly chip = signal<HomeChip>('all');

  /** Does a row of this kind show under the current chip? */
  shows(kind: 'music' | 'podcast'): boolean {
    const chip = this.chip();
    return chip === 'all' || (chip === 'music' ? kind === 'music' : kind === 'podcast');
  }

  /** Any podcast row on screen (home shelves of podcasts count too)? */
  readonly podcastsVisible = computed(() =>
    [...this.online.podcastRows(), ...this.online.rows()].some((r) => r.kind() === 'podcast' && !r.hidden()),
  );
  /** While the podcast rows load: "Digging…"; once every source answered with nothing: a friendly empty line. */
  readonly podcastStatus = computed(() =>
    this.online.podcastRows().length ? 'Digging up podcasts…' : 'No podcasts dug up this time. Try again in a bit.',
  );

  /** The online rows are still on their way and none is on screen yet (they go above Marrow's own rows). */
  readonly onlineLoading = computed(() => {
    const rows = this.online.rows();
    return rows.some((r) => r.hidden()) && !rows.some((r) => !r.hidden());
  });

  pick(chip: HomeChip): void {
    this.chip.set(chip);
    if (chip === 'podcasts') this.online.loadPodcasts();
  }

  // ---------- phone: mood chips + the Your Library chip ----------
  readonly moodChips = MOOD_CHIPS;

  openLibrary(): void {
    this.ui.libraryDrawerOpen.set(true);
  }

  /** A mood chip: the catalog's mood page (app mode, when the device reaches the catalog), else its search. */
  async openMood(mood: (typeof MOOD_CHIPS)[number]): Promise<void> {
    if (this.device) {
      try {
        const groups = await this.device.catalog.moodsAndGenres();
        const tile = groups.flatMap((g) => g.tiles).find((t) => mood.match.test(t.title));
        if (tile?.params) return this.views.open({ kind: 'browse', id: tile.params, title: tile.title });
      } catch {
        // no device engine here (a dev server without the proxy): search instead
      }
    }
    this.views.home();
    this.search.searchFor(mood.query);
  }

  // ---------- quick links ----------
  openQuick(q: QuickLink): void {
    if (q.kind === 'liked') return this.views.open({ kind: 'mix', id: 'liked' });
    if (q.kind === 'playlist') return this.views.open({ kind: 'local-playlist', id: q.id });
    if (q.key === 'make') return void this.makePlaylist();
    this.views.open({ kind: 'settings' }); // "verify your email": the account section is on the Settings page
  }

  /** "Make a playlist" tile: the shared create sheet (opens the new playlist's page). */
  private makePlaylist(): void {
    this.createSheet.open({ from: 'home' });
  }

  // The small play button plays it from the first song; an empty one opens its page, which says why it's empty.
  async playQuick(q: QuickLink, event: Event): Promise<void> {
    event.stopPropagation();
    if (q.kind === 'liked') return this.likedSongs.likedSongsPlaylist();
    if (q.kind !== 'playlist') return;
    const pl = await this.api.localPlaylist(q.id).catch(() => null);
    const songs = this.mixes.withDurations((pl?.tracks || []).map((t) => this.mixes.serverTrackToSong(t)));
    if (!songs.length) return this.openQuick(q);
    this.actions.playAll(songs, 0, `Playlist · ${pl.title}`);
  }

  /** "Play all" on the song cloud: every merged song, most "yours" first. */
  playCloud(cloud: SongCloudComponent): void {
    const list = cloud.ranked().map((r) => r.song);
    if (list.length) this.actions.playAll(list, 0, 'Your top bones');
  }

  /** "Play all" on a visual's header: the row's songs as a queue (episodes never join). */
  playRow(songs: SongData[], title: string): void {
    const list = this.viz.listSongs(songs);
    if (list.length) this.actions.playAll(list, 0, title);
  }

  // Footer "Dig up more songs" → search box (focused by the top bar)
  digUpMore(): void {
    this.ui.focusSearch.update((n) => n + 1);
  }
}
