// Phone bottom tab bar (≤768px, 2026-12-14, reference = Spotify's Android app): Home · Search · Your Library ·
// Friends · +. This service holds what the tabs do and which one is lit; the bar + its two sheets are
// bottom-nav.component.ts, the phone Your Library page is phone-library.component.ts, styles in src/bottom-nav.css.
// Desktop never shows any of it (the bar is display:none above 768px).
//
// Back stack: tabs that show a page go through ViewService (one 'view' entry each, like every page); the Friends and
// + sheets are NavStack overlays ('tab-friends' / 'tab-create', bound in the component), so Back closes them.
import { Injectable, Injector, computed, inject, signal } from '@angular/core';
import { ViewKind, ViewService } from '../../browse/view.service';
import { SearchService } from '../../browse/search.service';
import { UiStateService } from '../../core/ui-state.service';
import { PlayerService } from '../../playback/player.service';
import { LocalMusicService } from '../../browse/local-music/local-music.service';
import { DownloadsService } from '../../playback/downloads/downloads.service';
import { ToastService } from '../../ui/toast.service';
import { FEATURE_TILES } from '../../browse/features/features';

export type BottomTab = 'home' | 'search' | 'jam' | 'library' | 'friends' | 'create';
export type BottomSheet = 'friends' | 'create' | null;

/** Pages that light the Friends tab. */
const FRIEND_VIEWS = new Set<ViewKind>(['friends', 'friend', 'jam', 'blend', 'blend-invite']);

@Injectable({ providedIn: 'root' })
export class BottomNavService {
  private readonly injector = inject(Injector);
  private readonly views = inject(ViewService);
  private readonly search = inject(SearchService);
  private readonly ui = inject(UiStateService);

  /** The Friends / + sheet that is open (one at a time). */
  readonly sheet = signal<BottomSheet>(null);
  /** Phones: the → drawer with every feature (feature-drawer.component.ts). */
  readonly drawerOpen = signal(false);
  /** The tab tapped last: stays lit on pages a tab doesn't own (an album opened from Home keeps Home lit). */
  private readonly lastTab = signal<BottomTab>('home');

  readonly active = computed<BottomTab>(() => {
    const sheet = this.sheet();
    if (sheet) return sheet;
    const kind = this.views.current()?.kind;
    if (kind === 'jam') return 'jam';
    if (this.search.visible()) return this.lastTab() === 'create' ? 'home' : this.lastTab(); // search = the header box now
    if (!kind) return 'home';
    if (kind === 'library' || kind === 'downloads') return 'library';
    if (FRIEND_VIEWS.has(kind)) return 'friends';
    const last = this.lastTab();
    return last === 'create' ? 'home' : last;
  });

  /** Optional: what the "Your songs" tile opens (the phone's own music). See openLocalMusic(). */
  private localMusic: (() => void) | null = null;

  // ---------- tabs ----------

  home(): void {
    this.lastTab.set('home');
    this.sheet.set(null);
    this.leaveOverlays();
    if (!this.views.current()) document.querySelector('.App__main-view')?.scrollTo({ top: 0, behavior: 'smooth' });
    this.views.home();
  }

  openSearch(): void {
    this.lastTab.set('search');
    this.sheet.set(null);
    this.collapseNowPlaying();
    // no keyboard yet (like Spotify): the page shows recent searches, a tap in its box types
    this.search.openPage(false);
  }

  library(): void {
    this.lastTab.set('library');
    this.sheet.set(null);
    this.leaveOverlays();
    this.views.open({ kind: 'library' });
  }

  toggleSheet(which: Exclude<BottomSheet, null>): void {
    if (this.sheet() === which) return this.sheet.set(null);
    this.collapseNowPlaying();
    this.ui.libraryDrawerOpen.set(false);
    this.sheet.set(which);
  }

  closeSheet(): void {
    this.sheet.set(null);
  }

  /** A row in a sheet: the sheet closes, then the feature opens (its own screen / sheet). */
  run(action: () => void): void {
    this.sheet.set(null);
    if (this.search.isOpen()) this.search.closePage();
    action();
  }

  /** Same handlers as the features hub (browse/features/features.ts FEATURE_TILES). */
  /** Jam tab (2026-12-14, replaced the Search tab; search lives in the header box): listen together in real time. */
  jam(): void {
    this.lastTab.set('jam');
    this.feature('jam');
  }

  feature(id: string): void {
    const tile = FEATURE_TILES.find((t) => t.id === id);
    if (tile && !tile.busy?.(this.injector)) this.run(() => tile.action(this.injector));
  }

  // ---------- Your Library page tiles ----------

  openDownloads(): void {
    this.injector.get(DownloadsService).open();
  }

  /** "Your songs" = the music files already on the phone ("On this phone", browse/local-music/). */
  openLocalMusic(): void {
    if (this.localMusic) return this.localMusic();
    this.injector.get(LocalMusicService).open();
  }

  registerLocalMusic(open: () => void): void {
    this.localMusic = open;
  }

  // ---------- helpers ----------

  /** Tabs leave the search page and the Now Playing page (music keeps playing). */
  private leaveOverlays(): void {
    if (this.search.isOpen()) this.search.closePage();
    this.collapseNowPlaying();
  }

  private collapseNowPlaying(): void {
    if (this.ui.panelExpanded() && !this.ui.panelHidden()) this.injector.get(PlayerService).closeNowPanel();
  }
}
