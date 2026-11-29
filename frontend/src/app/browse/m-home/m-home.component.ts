import { Component, ElementRef, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { SongData, StoredSong } from '../../core/models';
import { FALLBACK_IMAGE, imageUrl } from '../../core/media';
import { isApp } from '../../core/mode';
import { StorageService } from '../../core/storage.service';
import { UiStateService } from '../../core/ui-state.service';
import { PlayQueueService } from '../../core/play-queue.service';
import { AccountService } from '../../core/account.service';
import { YtCollection, YtMusicApi, bestThumb, trackToSong } from '../../core/ytmusic';
import { PlaySongService } from '../../playback/play-song.service';
import { ToastService } from '../../ui/toast.service';
import { OnlineRow, OnlineRowsService } from '../online-rows.service';
import { HomeSongsService } from '../home-songs.service';
import { LibraryActionsService } from '../library-actions.service';
import { MixesService } from '../mixes.service';
import { ViewService } from '../view.service';
import { BoneLoungeComponent } from '../bone-lounge.component';
import { CollectionCardComponent } from '../collection-card.component';
import { EpisodeCardComponent } from '../episode-card.component';
import { MSongRowComponent } from './m-song-row.component';
import type { MainViewComponent, QuickLink } from '../main-view.component';

// Phones (≤768px) only: the dense, "zoomed-out" home (2026-11-29, user: "on a phone I see only two songs per row").
// YouTube Music / Spotify phone layouts in Marrow's bone look (styles: src/mobile-home.css):
//  - Speed dial: Liked Songs + own playlists (+ the latest plays to fill the grid) as a 3×3 grid of square covers,
//    paged sideways (dots) when there are more than 9;
//  - song rows (taste, catalog shelves with songs, genre rows, Marrow's own rows): a list carousel, columns of
//    4 compact rows (cover, title, artist • length, ⋮), "Play all" on the header;
//  - collection rows (albums / playlists / podcast shows) and episodes: medium square cards;
//  - "From the community": one big card (a catalog playlist; else the listener's own; else one of Marrow's rows)
//    with a 2×2 cover mosaic, ▶ and its first 3 songs; a banner to Browse; the Bone Lounge, compact.
// Every song still shows once on the page (same rows / signals as the desktop home), so autoplay order is unchanged.
// The desktop home (main-view.component.html) is untouched; the main view picks one or the other.

interface DialTile {
  key: string;
  kind: QuickLink['kind'] | 'recent';
  name: string;
  sub: string;
  img: string;
  cover: string;
  link?: QuickLink;
  song?: SongData;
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
  imports: [NgTemplateOutlet, BoneLoungeComponent, CollectionCardComponent, EpisodeCardComponent, MSongRowComponent],
  host: { class: 'm-home', '(document:click)': 'menuAt.set(null)', '(document:keydown.escape)': 'menuAt.set(null)' },
  templateUrl: './m-home.component.html',
})
export class MHomeComponent {
  /** The main view: chips, quick links and their actions live there (shared with the desktop home). */
  readonly host = input.required<MainViewComponent>();

  protected readonly online = inject(OnlineRowsService);
  protected readonly home = inject(HomeSongsService);
  protected readonly actions = inject(LibraryActionsService);
  protected readonly views = inject(ViewService);
  private readonly storage = inject(StorageService);
  private readonly ui = inject(UiStateService);
  private readonly queue = inject(PlayQueueService);
  private readonly account = inject(AccountService);
  private readonly api = inject(YtMusicApi);
  private readonly mixes = inject(MixesService);
  private readonly songs = inject(PlaySongService);
  private readonly toast = inject(ToastService);
  private readonly el = inject<ElementRef<HTMLElement>>(ElementRef);

  protected readonly isApp = isApp;
  protected readonly initial = computed(() => (this.account.user()?.username || 'P').charAt(0).toUpperCase());
  protected readonly userName = computed(() => this.account.user()?.username || '');

  // ---------- Speed dial ----------
  protected readonly dial = computed<DialTile[]>(() => {
    const links = this.host().phoneQuickLinks();
    const tiles: DialTile[] = links.map((q) => ({
      key: q.key,
      kind: q.kind,
      name: q.name,
      sub: q.kind === 'liked' ? 'Playlist' : q.kind === 'playlist' ? (q.starter ? 'Starter playlist' : 'Your playlist') : 'Get started',
      img: q.img,
      cover: q.cover,
      link: q,
    }));
    // fill the grid with the latest plays (newest first), so the dial is never half empty
    this.ui.nowSong();
    const room = tiles.length < DIAL_PAGE ? DIAL_PAGE - tiles.length : (DIAL_PAGE - (tiles.length % DIAL_PAGE)) % DIAL_PAGE;
    if (room) {
      const byId = new Map(this.storage.getSongsFromLS().map((s) => [String(s.id), s]));
      const seen = new Set<string>();
      for (const id of [...this.storage.getPlaysongData()].reverse()) {
        const s = byId.get(String(id));
        if (!s || seen.has(String(id)) || s.episode) continue;
        seen.add(String(id));
        tiles.push({ key: `recent:${id}`, kind: 'recent', name: s.songName, sub: s.songSinger, img: imageUrl(s.songImage), cover: '', song: stored(s) });
        if (seen.size >= room) break;
      }
    }
    return tiles;
  });
  protected readonly dialPages = computed(() => {
    const tiles = this.dial();
    const pages: DialTile[][] = [];
    for (let i = 0; i < tiles.length; i += DIAL_PAGE) pages.push(tiles.slice(i, i + DIAL_PAGE));
    return pages;
  });
  protected readonly dialPage = signal(0);

  protected onDialScroll(el: HTMLElement): void {
    this.dialPage.set(Math.round(el.scrollLeft / Math.max(1, el.clientWidth)));
  }
  protected goDialPage(el: HTMLElement, i: number): void {
    el.scrollTo({ left: i * el.clientWidth, behavior: 'smooth' });
  }

  protected openTile(t: DialTile): void {
    if (t.link) return this.host().openQuick(t.link);
    if (t.song) {
      this.queue.clearQueue();
      this.storage.saveSong(t.song);
      this.songs.playSong(t.song.id);
    }
  }
  protected playTile(t: DialTile, event: Event): void {
    if (t.link) return void this.host().playQuick(t.link, event);
    event.stopPropagation();
    this.openTile(t);
  }

  // ---------- rows ----------
  /** Song rows show as the list carousel; episodes stay cards (they never autoplay into songs). */
  protected readonly listSongs = (songs: SongData[]) => songs.filter((s) => !s.episode);
  protected readonly episodes = (songs: SongData[]) => songs.filter((s) => s.episode);
  protected readonly allArtists = (items: YtCollection[]) => items.length > 0 && items.every((c) => c.kind === 'artist');
  /** The ribcage shows this many songs; "Dig deeper" opens the rest (they stay on the page for autoplay). */
  protected readonly RIB_SHOWN = 6;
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

  protected readonly visibleOnline = computed(() => this.online.rows().filter((r) => !r.hidden() && this.host().shows(r.kind())));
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
    effect(() => {
      const src = this.communitySource();
      untracked(() => {
        if (!src) return this.community.set(null);
        if (this.community()?.key === src.key) return;
        this.loadCommunity(src).catch(() => {});
      });
    });
    // a scroll of the page closes the ⋮ menu (it's fixed to where the button was)
    effect((onCleanup) => {
      const main = this.el.nativeElement.closest('main');
      const close = () => this.menuAt() && this.menuAt.set(null);
      main?.addEventListener('scroll', close, { passive: true });
      onCleanup(() => main?.removeEventListener('scroll', close));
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

  // ---------- ⋮ menu ----------
  protected readonly menuAt = signal<{ song: SongData; x: number; y: number; up: boolean } | null>(null);

  protected openMenu({ song, anchor }: { song: SongData; anchor: HTMLElement }): void {
    if (this.menuAt()?.song === song) return this.menuAt.set(null);
    const r = anchor.getBoundingClientRect();
    const height = 4 * 44 + 56;
    const up = r.bottom + 4 + height > window.innerHeight - 150; // keep it above the player bar
    this.menuAt.set({ song, x: Math.max(8, Math.min(r.right - 232, window.innerWidth - 240)), y: up ? Math.max(8, r.top - 4 - height) : r.bottom + 4, up });
  }
  protected isQueued = (song: SongData) => this.queue.isInUpNext(song.id);
  protected menuPlayNext(song: SongData): void {
    this.menuAt.set(null);
    if (this.queue.isInUpNext(song.id)) {
      this.queue.removeFromUpNext(song.id);
      this.toast.showToast('removedFromNext', song.name);
    } else this.actions.playNext(song);
  }
  protected menuSave(event: Event, song: SongData): void {
    this.menuAt.set(null);
    this.actions.openPicker(event, [song]);
  }
  protected menuLike(song: SongData): void {
    this.menuAt.set(null);
    this.actions.toggleLike(song);
  }
  protected artistOf = (song: SongData): { name: string; browseId: string } | null =>
    (song['artists'] as { name: string; browseId: string | null }[] | undefined)?.find((a) => a.browseId) as any || null;
  protected menuArtist(song: SongData): void {
    this.menuAt.set(null);
    const a = this.artistOf(song);
    if (a) this.views.open({ kind: 'artist', id: a.browseId, title: a.name });
  }

  // ---------- banner + footer ----------
  protected openBrowse(): void {
    this.views.open({ kind: 'browse' });
  }
  protected readonly img = (src: string) => imageUrl(src);
}
