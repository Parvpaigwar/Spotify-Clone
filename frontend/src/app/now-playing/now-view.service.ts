// Now Playing size + which pane the full view shows.
//  - The panel always shows the LYRICS by default (user decision 2026-11-29): every new song and every reopen goes
//    back to them. Desktop: Song / Queue / Visualizer are picked from the player bar's equalizer-bars menu (pick()).
//  - Phones: the sheet is ONE scrolling page (header, lyrics, more songs, artist, queue; nowTab stays 'lyrics'); the
//    bars just open it at the top, the visualizer is a hero toggled in the sheet header.
//  - 'half': the side panel (Lyrics | Queue); 'full': the song details page covering the main view (desktop).
//    Phones always use the expanded sheet as the full view.
//  - Player bar: Lyrics opens the song page at its lyrics, Queue the side panel's queue (pressed again = back).
// The size is stored in PreferencesService `nowPlayingSize` and mirrored in UiStateService.nowPlayingSize.
import { DOCUMENT, Injectable, Injector, afterNextRender, computed, effect, inject, untracked } from '@angular/core';
import { smoothly } from '../core/view-transition';
import { PreferencesService } from '../core/preferences.service';
import { UiStateService } from '../core/ui-state.service';
import { PlayerService } from '../playback/player.service';
import { ViewService } from '../browse/view.service';

export type NowSize = 'half' | 'full';
export type NowTab = 'lyrics' | 'queue' | 'song' | 'viz';

@Injectable({ providedIn: 'root' })
export class NowViewService {
  private readonly prefs = inject(PreferencesService);
  private readonly ui = inject(UiStateService);
  private readonly player = inject(PlayerService);
  private readonly document = inject(DOCUMENT);
  private readonly injector = inject(Injector);
  private readonly views = inject(ViewService);

  constructor() {
    effect(() => {
      const size: NowSize = this.prefs.value().nowPlayingSize === 'full' ? 'full' : 'half';
      untracked(() => this.ui.nowPlayingSize.set(size));
    });
    // The song page covers the main view: opening a page (album, artist, Home…) or searching brings the main view
    // back by switching to the side panel.
    let first = true;
    effect(() => {
      this.views.current();
      if (first) return void (first = false);
      untracked(() => this.ui.nowPlayingSize() === 'full' && this.setSize('half'));
    });
    // Back to the lyrics when a new song starts and whenever the panel / sheet closes (so it reopens on them)
    const songId = computed(() => String(this.ui.nowSong()?.id ?? ''));
    effect(() => {
      songId();
      untracked(() => this.ui.nowTab.set('lyrics'));
    });
    const open = computed(() => !this.ui.panelHidden() && (!this.isPhone() || this.ui.panelExpanded()));
    effect(() => {
      if (!open()) untracked(() => this.ui.nowTab.set('lyrics'));
    });
    this.document.addEventListener('input', (e) => {
      const t = e.target as HTMLElement;
      // Checked when the change is applied (in order after a song-page open that is still animating in)
      if (t?.matches?.('.App__top-bar input, #searchInput, input[type=search]'))
        smoothly(this.injector, () => this.ui.nowPlayingSize() === 'full' && this.setSizeNow('half'));
    });
  }

  private isPhone = () => window.matchMedia('(max-width: 768px)').matches;

  /** Is the full view on screen right now (desktop full size, or the phone's expanded sheet)? */
  isFullOpen(): boolean {
    if (this.ui.panelHidden()) return false;
    return this.isPhone() ? this.ui.panelExpanded() : this.ui.nowPlayingSize() === 'full';
  }

  setSize(size: NowSize): void {
    smoothly(this.injector, () => this.setSizeNow(size));
  }
  private setSizeNow(size: NowSize): void {
    this.ui.nowPlayingSize.set(size);
    this.prefs.set('nowPlayingSize', size);
    if (this.ui.panelHidden()) this.player.openNowPanel();
  }

  /** Player bar buttons light up while their view is on screen. */
  isOn(tab: NowTab): boolean {
    if (this.ui.panelHidden()) return false;
    if (this.isPhone()) return this.ui.panelExpanded();
    return tab === 'lyrics' ? this.ui.nowPlayingSize() === 'full' : this.ui.nowPlayingSize() === 'half' && this.ui.nowTab() === 'queue';
  }

  /** Player bar microphone / list buttons.
   *  Lyrics: the song page scrolled to its lyrics (again = back to the side panel).
   *  Queue: the side panel showing the queue (again = back to the lyrics there). Phones: the sheet on that pane. */
  toggleTab(tab: NowTab): void {
    smoothly(this.injector, () => this.toggleTabNow(tab));
  }
  private toggleTabNow(tab: NowTab): void {
    const on = this.isOn(tab);
    if (this.isPhone()) {
      if (on) return this.player.closeNowPanel();
      if (!this.isFullOpen()) this.player.openNowPanel(); // one scrolling sheet: just scroll to that section
    } else if (tab === 'lyrics') {
      if (on) return this.setSize('half');
      this.ui.nowTab.set('lyrics');
      this.setSize('full');
    } else {
      if (on) return this.ui.nowTab.set('lyrics');
      this.ui.nowTab.set('queue');
      if (this.ui.nowPlayingSize() !== 'half') this.setSize('half');
      else if (this.ui.panelHidden()) this.player.openNowPanel();
    }
    // Bring the pane into view with a short glow
    afterNextRender(
      () => {
        const pane = this.document.querySelector<HTMLElement>(tab === 'lyrics' ? '#youtubeBox .App__lyrics' : '#youtubeBox .App__queue');
        if (!pane) return;
        pane.classList.remove('is-flash');
        void pane.offsetWidth;
        pane.classList.add('is-flash');
        if (this.isPhone() || tab === 'lyrics') pane.scrollIntoView({ block: 'start', behavior: this.isPhone() ? 'auto' : 'smooth' });
      },
      { injector: this.injector },
    );
  }

  /** Before the song page was opened from the player bar: what to go back to. */
  private before: 'hidden' | 'half' = 'half';

  /** Player bar song (cover / title / artist): open the song details page, or go back to what was there before.
   *  Phones: the expanded sheet on its Song pane (tap again collapses it). */
  toggleSongPage(): void {
    smoothly(this.injector, () => this.toggleSongPageNow());
  }
  private toggleSongPageNow(): void {
    if (this.isPhone()) {
      if (this.isFullOpen()) return this.player.closeNowPanel();
      this.ui.nowTab.set('lyrics'); // the sheet opens on the lyrics; Song is in the equalizer-bars menu
      this.player.openNowPanel();
      return;
    }
    if (this.isFullOpen()) {
      this.setSize('half');
      if (this.before === 'hidden') this.player.closeNowPanel();
      return;
    }
    this.before = this.ui.panelHidden() ? 'hidden' : 'half';
    this.setSize('full');
  }

  showTab(tab: NowTab): void {
    this.ui.nowTab.set(tab);
  }

  /** The pane on screen right now (for the equalizer-bars menu): null while the panel / sheet is closed;
   *  desktop song page = 'song'. */
  current(): NowTab | null {
    if (this.ui.panelHidden()) return null;
    if (this.isPhone()) return null; // the phone sheet has no panes
    if (this.isPhone()) return this.ui.panelExpanded() ? this.ui.nowTab() : null;
    return this.ui.nowPlayingSize() === 'full' ? 'song' : this.ui.nowTab();
  }

  /** Equalizer-bars menu: switch the panel to that pane, opening it if it's closed.
   *  Phones: the sheet on that pane. Desktop: Song = the song page; the others = the side panel on that pane. */
  pick(tab: NowTab): void {
    smoothly(this.injector, () => this.pickNow(tab));
  }
  private pickNow(tab: NowTab): void {
    if (this.isPhone()) {
      // one scrolling sheet (no panes): open it and scroll to that section; Visualizer = the hero at the top
      if (tab === 'viz') this.ui.vizHero.set(true);
      if (!this.isFullOpen()) this.player.openNowPanel();
      const pane = { lyrics: '.App__lyrics', queue: '.App__queue', viz: '', song: '.App__song-more' }[tab];
      afterNextRender(
        () => {
          const box = this.document.getElementById('youtubeBox');
          const el = pane && box?.querySelector<HTMLElement>(pane);
          if (el) el.scrollIntoView({ block: 'start' });
          else box?.scrollTo({ top: 0 });
        },
        { injector: this.injector },
      );
      return;
    }
    if (tab === 'song') {
      this.ui.nowTab.set('lyrics');
      if (this.ui.nowPlayingSize() !== 'full' || this.ui.panelHidden()) this.setSize('full');
      return;
    }
    this.ui.nowTab.set(tab);
    if (this.ui.nowPlayingSize() !== 'half') this.setSize('half');
    else if (this.ui.panelHidden()) this.player.openNowPanel();
  }
}
