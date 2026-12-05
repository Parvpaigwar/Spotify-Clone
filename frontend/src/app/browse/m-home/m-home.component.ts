import { Component, DestroyRef, ElementRef, NgZone, afterNextRender, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { GreetingService } from '../../core/greeting';
import { NgTemplateOutlet } from '@angular/common';
import { SongData, StoredSong } from '../../core/models';
import { FALLBACK_IMAGE, imageUrl } from '../../core/media';
import { isApp } from '../../core/mode';
import { StorageService } from '../../core/storage.service';
import { UiStateService } from '../../core/ui-state.service';
import { PlayQueueService } from '../../core/play-queue.service';
import { AccountService } from '../../core/account.service';
import { YtMusicApi, bestThumb, trackToSong } from '../../core/ytmusic';
import { PlaySongService } from '../../playback/play-song.service';
import { OnlineRow, OnlineRowsService } from '../online-rows.service';
import { HomeSongsService } from '../home-songs.service';
import { LibraryActionsService } from '../library-actions.service';
import { MixesService } from '../mixes.service';
import { ViewService } from '../view.service';
import { BoneLoungeComponent } from '../bone-lounge.component';
import { CollectionCardComponent } from '../collection-card.component';
import { EpisodeCardComponent } from '../episode-card.component';
import { MSongRowComponent } from './m-song-row.component';
import { HomeVizService } from '../home-viz/home-viz.service';
import { CoverFlowComponent } from '../home-viz/cover-flow.component';
import { BoneChartComponent } from '../home-viz/bone-chart.component';
import { SongCloudComponent } from '../home-viz/song-cloud.component';
import { GraveyardComponent } from '../home-viz/graveyard.component';
import { TimeDialComponent } from '../home-viz/time-dial.component';
import { SongMenuComponent } from '../home-viz/song-menu.component';
import { AvatarComponent } from '../../ui/avatar.component';
import { BubbleCloudComponent } from '../bubbles/bubble-cloud.component';
import type { MainViewComponent } from '../main-view.component';

// Phones (≤768px) only: the dense, "zoomed-out" home (2026-11-29, user: "on a phone I see only two songs per row").
// YouTube Music / Spotify phone layouts in Marrow's bone look (styles: src/mobile-home.css):
//  - (v4: three online rows are merged into the graveyard and Marrow's five own rows into the song cloud, see
//    home-viz.service.ts; those rows are not drawn as rows any more)
//  - Speed dial: songs only (latest plays, then liked / the home's songs to fill it) as a 3×3 grid of square covers;
//  - song rows (taste, catalog shelves with songs, genre rows, Marrow's own rows): a list carousel, columns of
//    4 compact rows (cover, title, artist • length, ⋮), "Play all" on the header;
//  - collection rows (albums / playlists / podcast shows) and episodes: medium square cards;
//  - "From the community": one big card (a catalog playlist; else the listener's own; else one of Marrow's rows)
//    with a 2×2 cover mosaic, ▶ and its first 3 songs; a banner to Browse; the Bone Lounge, compact.
// Every song still shows once on the page (same rows / signals as the desktop home), so autoplay order is unchanged.
// 2026-11-29 (v3): a few sections get their own visual (home-viz/, which ones: home-viz.service.ts): cover flow,
// bone chart, song cloud, graveyard; the rest stays as above. The ⋮ menu is home-viz/song-menu.component.ts.
// The desktop home (main-view.component.html) is untouched; the main view picks one or the other.

interface DialTile {
  key: string;
  kind: 'recent';
  name: string;
  sub: string;
  img: string;
  cover: string;
  song: SongData;
}
interface Community {
  key: string;
  overline: string;
  title: string;
  sub: string;
  mosaic: string[];
  songs: SongData[];
  label: string;
  open?: () => void;
}

const DIAL_PAGE = 9;
const stored = (s: StoredSong): SongData => ({ ...s, id: s.id, name: s.songName, singer: s.songSinger, image: s.songImage, song: s.songAudio });

@Component({
  selector: 'div[app-m-home]',
  imports: [
    NgTemplateOutlet, BoneLoungeComponent, CollectionCardComponent, EpisodeCardComponent, MSongRowComponent,
    CoverFlowComponent, BoneChartComponent, SongCloudComponent, GraveyardComponent, SongMenuComponent, TimeDialComponent, AvatarComponent, BubbleCloudComponent,
  ],
  host: { class: 'm-home' },
  templateUrl: './m-home.component.html',
})
export class MHomeComponent {
  /** The main view: chips, quick links and their actions live there (shared with the desktop home). */
  readonly host = input.required<MainViewComponent>();

  protected readonly online = inject(OnlineRowsService);
  protected readonly home = inject(HomeSongsService);
  protected readonly actions = inject(LibraryActionsService);
  protected readonly views = inject(ViewService);
  protected readonly greet = inject(GreetingService); // "Good evening, Parv" by the device clock (core/greeting.ts)
  protected readonly viz = inject(HomeVizService);
  private readonly storage = inject(StorageService);
  private readonly ui = inject(UiStateService);
  private readonly queue = inject(PlayQueueService);
  private readonly account = inject(AccountService);
  private readonly api = inject(YtMusicApi);
  private readonly mixes = inject(MixesService);
  private readonly songs = inject(PlaySongService);

  protected readonly userName = computed(() => this.account.user()?.username || '');

  // ---------- Speed dial ----------
  // ONLY songs (developer 2026-12-02: no playlists / mixes / albums; those are in the Library drawer and on the
  // desktop quick links): the latest plays first, then the slots that are left filled with liked songs, then the
  // home's own rows (always there at once, so the grid doesn't reshuffle when the online rows arrive), then the
  // online rows. One page of 9; stableRecent keeps every tile in its slot while the page is used.
  protected readonly dial = computed<DialTile[]>(() => {
    this.ui.nowSong();
    const byId = new Map<string, SongData>(this.storage.getSongsFromLS().filter((s) => !s.episode).map((s) => [String(s.id), stored(s)]));
    const fresh: string[] = [];
    const add = (id: string, song?: SongData) => {
      if (fresh.length >= DIAL_PAGE || fresh.includes(id)) return;
      if (song && !byId.has(id)) byId.set(id, song);
      if (byId.has(id) && !byId.get(id).episode) fresh.push(id);
    };
    for (const raw of [...this.storage.getPlaysongData()].reverse()) add(String(raw));
    for (const raw of [...this.storage.getLikedsongData()].reverse()) add(String(raw));
    for (const row of this.home.rows()) for (const song of row.songs) add(String(song.id), song);
    for (const row of this.online.rows()) for (const song of row.songs()) add(String(song.id), song);
    return this.stableRecent(fresh, DIAL_PAGE).map((id) => {
      const song = byId.get(id);
      return { key: `recent:${id}`, kind: 'recent' as const, name: song.name, sub: song.singer, img: imageUrl(song.image), cover: '', song };
    });
  });

  // The recent-play tiles keep their places while the listener uses the page (user decision 2026-11-30): playing a
  // song that is already on the dial moves nothing; a newly played song takes the slot of the one that dropped out
  // (the oldest), instead of the whole grid re-sorting newest-first on every song. A fresh load starts newest-first.
  private dialRecent: string[] | null = null;
  private stableRecent(fresh: string[], room: number): string[] {
    const prev = this.dialRecent;
    if (!prev) return (this.dialRecent = fresh);
    const slots: (string | null)[] = prev.slice(0, room).map((id) => (fresh.includes(id) ? id : null));
    const newcomers = fresh.filter((id) => !slots.includes(id));
    for (let i = 0; i < slots.length && newcomers.length; i++) if (slots[i] === null) slots[i] = newcomers.shift();
    const next = [...slots.filter((id): id is string => id !== null), ...newcomers].slice(0, room);
    return (this.dialRecent = next);
  }
  protected readonly dialPages = computed(() => {
    const tiles = this.dial();
    const pages: DialTile[][] = [];
    for (let i = 0; i < tiles.length; i += DIAL_PAGE) pages.push(tiles.slice(i, i + DIAL_PAGE));
    return pages;
  });
  protected readonly dialPage = signal(0);

  private readonly dialEl = viewChild<ElementRef<HTMLElement>>('dialEl');
  /** Speed dial swipes: a passive listener outside Angular's zone, set up in the constructor (a template (scroll)
   *  binding ran change detection for the whole app on every scroll event); the dots change only with the page. */
  private readonly destroyRef = inject(DestroyRef);
  protected goDialPage(el: HTMLElement, i: number): void {
    el.scrollTo({ left: i * el.clientWidth, behavior: 'smooth' });
  }

  protected openTile(t: DialTile): void {
    if (t.song) {
      this.queue.clearQueue();
      this.storage.saveSong(t.song);
      this.songs.playSong(t.song.id);
    }
  }
  protected playTile(t: DialTile, event: Event): void {
    event.stopPropagation();
    this.openTile(t);
  }

  // ---------- rows ----------
  /** Song rows show as the list carousel; episodes stay cards (they never autoplay into songs). */
  protected readonly listSongs = (songs: SongData[]) => songs.filter((s) => !s.episode);
  protected readonly episodes = (songs: SongData[]) => songs.filter((s) => s.episode);
  /** Small line above a row title, like the reference's "SIMILAR TO" / user name. */
  protected overline(row: OnlineRow, taste = false): string {
    if (taste) return this.userName() ? `Made for ${this.userName()}` : 'Made from your plays';
    if (row.kind() === 'podcast') return 'Podcasts';
    const kinds = new Set(row.collections().map((c) => c.kind));
    if (kinds.size && !row.songs().length) {
      if (kinds.size > 1) return 'Albums & playlists';
      return { album: 'Albums', playlist: 'Playlists', artist: 'Artists' }[[...kinds][0]];
    }
    return row.note || '';
  }

  protected readonly visibleOnline = computed(() => this.viz.pageRows().filter((r) => !r.hidden() && this.host().shows(r.kind())));
  /** The community card and the Browse banner sit between the online rows (after the 2nd and the 5th one). */
  protected readonly communityAfter = computed(() => this.visibleOnline()[1] || this.visibleOnline()[0] || null);
  protected readonly bannerAfter = computed(() => this.visibleOnline()[4] || null);

  protected playAll(songs: SongData[], title: string, event: Event): void {
    event.stopPropagation();
    const list = this.listSongs(songs);
    if (list.length) this.actions.playAll(list, 0, title);
  }

  // ---------- "From the community" ----------
  /** Which collection the big card shows: a catalog playlist from the Home shelves (app), else the listener's own
   *  first playlist with songs, else the first of Marrow's own rows. */
  private readonly communitySource = computed(() => {
    if (isApp) {
      for (const row of this.online.rows()) {
        if (row.hidden()) continue;
        const pl = row.collections().find((c) => c.kind === 'playlist' && !c.browseId?.startsWith('MPSP'));
        if (pl) return { key: `yt:${pl.browseId}`, type: 'catalog' as const, id: pl.browseId, title: pl.title, sub: pl.subtitle, thumb: bestThumb(pl.thumbnails, 400) };
      }
    }
    const own = this.actions.playlists().find((p) => p.count > 0);
    if (own) return { key: `pl:${own.id}`, type: 'local' as const, id: own.id, title: own.title, sub: `${own.count} songs`, thumb: '' };
    const local = this.home.rows()[0];
    return local ? { key: `row:${local.title}`, type: 'row' as const, id: local.title, title: local.title, sub: `${local.songs.length} songs`, thumb: '' } : null;
  });
  protected readonly community = signal<Community | null>(null);

  constructor() {
    const zone = inject(NgZone);
    afterNextRender(() => {
      const el = this.dialEl()?.nativeElement;
      if (!el) return;
      let frame = 0;
      const onScroll = () =>
        (frame ||= requestAnimationFrame(() => {
          frame = 0;
          const page = Math.round(el.scrollLeft / Math.max(1, el.clientWidth));
          if (page !== this.dialPage()) zone.run(() => this.dialPage.set(page));
        }));
      zone.runOutsideAngular(() => el.addEventListener('scroll', onScroll, { passive: true }));
      this.destroyRef.onDestroy(() => (el.removeEventListener('scroll', onScroll), cancelAnimationFrame(frame)));
    });
    effect(() => {
      const src = this.communitySource();
      untracked(() => {
        if (!src) return this.community.set(null);
        if (this.community()?.key === src.key) return;
        this.loadCommunity(src).catch(() => {});
      });
    });
  }

  private async loadCommunity(src: NonNullable<ReturnType<typeof this.communitySource>>): Promise<void> {
    let songs: SongData[] = [];
    let overline = 'From the community';
    let open: (() => void) | undefined;
    if (src.type === 'catalog') {
      const pl = await this.api.playlist(String(src.id));
      songs = (pl.tracks || []).filter((t) => !t.isLive).map((t) => trackToSong(t));
      open = () => this.views.open({ kind: 'playlist', id: String(src.id), title: src.title });
    } else if (src.type === 'local') {
      const pl = await this.api.localPlaylist(Number(src.id));
      songs = this.mixes.withDurations((pl?.tracks || []).map((t) => this.mixes.serverTrackToSong(t)));
      overline = 'From your crypt';
      open = () => this.views.open({ kind: 'local-playlist', id: Number(src.id) });
    } else {
      songs = this.home.rows().find((r) => r.title === src.id)?.songs || [];
      overline = "From Marrow's crypt";
    }
    if (this.communitySource()?.key !== src.key) return; // a newer source won meanwhile
    if (!songs.length) return;
    const covers = [...new Set(songs.map((s) => imageUrl(s.image)).filter(Boolean))].slice(0, 4);
    const mosaic = covers.length >= 4 ? covers : [src.thumb || covers[0] || FALLBACK_IMAGE];
    this.community.set({ key: src.key, overline, title: src.title, sub: src.sub || `${songs.length} songs`, mosaic, songs, label: `Playlist · ${src.title}`, open });
  }

  protected playCommunity(c: Community, index: number, event?: Event): void {
    event?.stopPropagation();
    this.actions.playAll(c.songs, index, c.label);
  }

  // ---------- banner + footer ----------
  protected openBrowse(): void {
    this.views.open({ kind: 'browse' });
  }
  protected readonly img = (src: string) => imageUrl(src);
}
