// Now Playing size + which pane the full view shows.
//  - 'half': the side panel (Lyrics | Queue); 'full': the song details page covering the main view (desktop).
//    Phones always use the expanded sheet as the full view.
//  - Player bar: Lyrics opens the song page at its lyrics, Queue the side panel's queue (pressed again = back).
// The size is stored in PreferencesService `nowPlayingSize` and mirrored in UiStateService.nowPlayingSize.
import { DOCUMENT, Injectable, Injector, afterNextRender, effect, inject, untracked } from '@angular/core';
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
    this.document.addEventListener('input', (e) => {
      const t = e.target as HTMLElement;
      if (this.ui.nowPlayingSize() === 'full' && t?.matches?.('.App__top-bar input, #searchInput, input[type=search]')) this.setSize('half');
    });
  }

  private isPhone = () => window.matchMedia('(max-width: 768px)').matches;

  /** Is the full view on screen right now (desktop full size, or the phone's expanded sheet)? */
  isFullOpen(): boolean {
    if (this.ui.panelHidden()) return false;
    return this.isPhone() ? this.ui.panelExpanded() : this.ui.nowPlayingSize() === 'full';
  }

  setSize(size: NowSize): void {
    this.ui.nowPlayingSize.set(size);
    this.prefs.set('nowPlayingSize', size);
    if (this.ui.panelHidden()) this.player.openNowPanel();
  }

  /** Player bar buttons light up while their view is on screen. */
  isOn(tab: NowTab): boolean {
    if (this.ui.panelHidden()) return false;
    if (this.isPhone()) return this.ui.panelExpanded() && this.ui.nowTab() === tab;
    return tab === 'lyrics' ? this.ui.nowPlayingSize() === 'full' : this.ui.nowPlayingSize() === 'half' && this.ui.nowTab() === 'queue';
  }

  /** Player bar microphone / list buttons.
   *  Lyrics: the song page scrolled to its lyrics (again = back to the side panel).
   *  Queue: the side panel showing the queue (again = back to the lyrics there). Phones: the sheet on that pane. */
  toggleTab(tab: NowTab): void {
    const on = this.isOn(tab);
    if (this.isPhone()) {
      if (on) return this.player.closeNowPanel();
      this.ui.nowTab.set(tab);
      if (!this.isFullOpen()) this.player.openNowPanel();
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
    if (this.isPhone()) {
      if (this.isFullOpen()) return this.player.closeNowPanel();
      this.ui.nowTab.set('song');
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
}
