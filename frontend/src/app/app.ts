import { DataSaverService } from './core/data-saver';
import { afterStartup } from './core/idle';
import { ApplicationRef, Component, Injector, NgZone, afterNextRender, computed, inject, effect, untracked } from '@angular/core';
import { AppIconService } from './core/app-icons';
import { IonApp } from '@ionic/angular/standalone';
import songs from './data/songs.json';
import songs2 from './data/songs2.json';
import songs3 from './data/songs3.json';
import songs4 from './data/songs4.json';
import songs5 from './data/songs5.json';
import { SongData } from './core/models';
import { StorageService } from './core/storage.service';
import { PlaySongService } from './playback/play-song.service';
import { ResumeService } from './playback/resume.service';
import { installImageFallback, retryFallenCovers } from './core/image-fallback';
import { installTouchFeel } from './core/touch-feel';
import { startLiveUpdates } from './core/live-update';
import { NavigationService } from './playback/navigation.service';
import { TopBarComponent } from './shell/top-bar.component';
import { LibraryComponent } from './shell/library.component';
import { MainViewComponent } from './browse/main-view.component';
import { HomeSongsService } from './browse/home-songs.service';
import { SearchService } from './browse/search.service';
import { SearchPageComponent } from './browse/search-page.component';
import { OnlineRowsService } from './browse/online-rows.service';
import { NowPanelComponent } from './now-playing/now-panel.component';
import { PlayerBarComponent } from './now-playing/player-bar.component';
import { PlaylistPickerComponent } from './browse/playlist-picker.component';
import { CreatePlaylistComponent } from './browse/create-playlist.component';
import { VerifyEmailService } from './core/verify-email.service';
import { UpdatePopupComponent } from './ui/update-popup.component';
import { JamBannerComponent } from './jam/jam-banner.component';
import { JamAppChoiceComponent } from './jam/jam-app-choice.component';
import { SleepPickerComponent } from './playback/sleep-timer/sleep-picker.component';
import { ShareSheetComponent } from './ui/share-sheet.component';
import { FeaturesHubComponent } from './browse/features/features-hub.component';
import { EqualizerSheetComponent } from './playback/equalizer/equalizer-sheet.component';
import { EqualizerService } from './playback/equalizer/equalizer.service';
import { DownloadSheetComponent } from './playback/downloads/download-sheet.component';
import { BottomNavComponent } from './shell/bottom-nav/bottom-nav.component';
import { FeatureDrawerComponent } from './shell/bottom-nav/feature-drawer.component';
import { PushPrimerComponent } from './ui/push-primer.component';
import { PushService } from './core/push.service';

// App shell: old index.html structure + the startup part of main.js.
// (Button wiring lives in the components that own the buttons; onEnded / onPlayStateChange / media session
// wiring is NavigationService.init().)
import { AuthScreenComponent } from './shell/auth-screen.component';
import { AccountService } from './core/account.service';
import { PlayerService } from './playback/player.service';
import { NavStackService } from './core/nav-stack.service';
import { UiStateService } from './core/ui-state.service';
import { NowViewService } from './now-playing/now-view.service';
import { LibraryActionsService } from './browse/library-actions.service';
import { ViewService } from './browse/view.service';
import { ToastService } from './ui/toast.service';
@Component({
  selector: 'app-root',
  imports: [IonApp, AuthScreenComponent, TopBarComponent, LibraryComponent, MainViewComponent, NowPanelComponent, PlayerBarComponent, PlaylistPickerComponent, CreatePlaylistComponent, UpdatePopupComponent, SearchPageComponent, JamBannerComponent, JamAppChoiceComponent, SleepPickerComponent, FeaturesHubComponent, EqualizerSheetComponent, DownloadSheetComponent, ShareSheetComponent, BottomNavComponent, FeatureDrawerComponent, PushPrimerComponent],
  templateUrl: './app.html',
})
export class App {
  protected readonly account = inject(AccountService);
  private readonly gatePlayer = inject(PlayerService);
  private readonly toast = inject(ToastService);
  private readonly storage = inject(StorageService);
  private readonly homeSongs = inject(HomeSongsService);
  private readonly search = inject(SearchService);
  private readonly onlineRows = inject(OnlineRowsService);
  private readonly playSongService = inject(PlaySongService);
  private readonly resume = inject(ResumeService);
  private readonly navigation = inject(NavigationService);
  // the equalizer's saved settings apply before the first song (it decides how songs reach the player)
  private readonly equalizer = inject(EqualizerService);
  private readonly views = inject(ViewService);
  /** Profile / Edit profile / admin pages: the player bar slides away (playback goes on); the search page over
   *  them keeps it. */
  protected readonly barHidden = computed(() => this.views.hidesPlayerBar() && !this.search.visible());
  private readonly injector = inject(Injector);

  /** Browser Back / Android back close what's open, top first (NavStackService; pages push their own entries). */
  private installBackStack(): void {
    const nav = inject(NavStackService);
    const ui = inject(UiStateService);
    const nowView = inject(NowViewService);
    const actions = inject(LibraryActionsService);
    const phone = () => window.matchMedia('(max-width: 768px)').matches;
    // the search page (Back / its ← close it and empty the box; history stays)
    nav.overlay('search', () => this.search.isOpen(), () => this.search.closePage());
    // phones: the Your Library drawer
    nav.overlay('drawer', () => ui.libraryDrawerOpen(), () => ui.libraryDrawerOpen.set(false));
    // phones: the Now Playing sheet (Back collapses it; the music keeps playing)
    nav.overlay('sheet', () => phone() && !ui.panelHidden() && ui.panelExpanded(), () => ui.panelExpanded() && this.gatePlayer.closeNowPanel());
    // desktop: the big song page (Back = the side panel again; never closes / pauses the video player)
    nav.overlay('song-page', () => !phone() && !ui.panelHidden() && ui.nowPlayingSize() === 'full', () => nowView.setSize('half'));
    // the "Save to playlist" pop-over
    nav.overlay('menu', () => !!actions.picker(), () => actions.picker.set(null));
  }

  constructor() {
    countChangeDetection(inject(ApplicationRef));
    // The gate closes (logged out / session expired): nothing keeps playing behind it
    effect(() => {
      if (this.account.locked()) untracked(() => this.gatePlayer.stop());
    });
    // The verification gate closed while still logged in (code + password done, or an admin verified the account):
    // into the app with a welcome (2026-12-03). Logging out from the gate closes it too, without the toast.
    let lastGate: string | null = null;
    effect(() => {
      const gate = this.account.gate();
      if (lastGate && !gate && this.account.hasSession()) untracked(() => this.toast.showToast('welcome'));
      lastGate = gate;
    });
    this.installBackStack();
    const lists = [songs, songs2, songs3, songs4, songs5] as SongData[][];

    // Old "audius:" song ids (Audius as a search source, removed 2026-11-12): drop them from saved songs, history and likes.
    this.storage.purgeOldAudiusIds();

    // Render cards first: that saves every song, so song 1 can be found and played
    this.homeSongs.homeSongsCards(lists[0], lists[1], lists[2], lists[3], lists[4]);
    const localSongs = lists.flat();
    this.search.setupSearch(localSongs);
    // (Bone Lounge: static, rendered by BoneLoungeComponent)

    // More rows below: YouTube Music (Home feed + genre rows) through Marrow's backend (+ the "Picked for your bones" row).
    // Not while the Log in screen shows (2026-12-02): a guest home built behind it was thrown away at login anyway
    // (the home is rebuilt for the listener), and its rows rendering behind the screen made typing lag.
    const seen = new Set(localSongs.map((song) => String(song.id)));
    let rowsStarted = false;
    let wasLocked = false;
    effect(() => {
      const locked = this.account.locked();
      untracked(() => {
        if (!locked && !rowsStarted) {
          rowsStarted = true;
          this.onlineRows.loadOnlineRows(seen, true);
        }
        // back from behind the Log in screen: things measured while hidden (marquees …) measure again
        if (!locked && wasLocked) afterNextRender(() => window.dispatchEvent(new Event('resize')), { injector: this.injector });
        wasLocked = locked;
      });
    });

    // broken / missing covers → retry once, then the skeleton cover. Outside Angular's zone: it only touches the
    // <img>, and inside the zone every cover that loads (dozens while scrolling the home) ran change detection
    // for the whole app (measured 2026-11-29: ~30 full checks per home scroll, long tasks on phones).
    const zone = inject(NgZone);
    zone.runOutsideAngular(() => installImageFallback());
    // back online (core/network.service.ts → AccountService.reconnects): skeleton covers from the offline time load
    // their real picture again
    let reconnects = this.account.reconnects();
    effect(() => {
      const n = this.account.reconnects();
      if (n === reconnects) return;
      reconnects = n;
      zone.runOutsideAngular(() => retryFallenCovers());
    });
    installTouchFeel(); // touch screens: no stuck :hover highlights (core/touch-feel.ts)
    // Android app: newer web code from GitHub arrives by itself, switched in only when nothing plays (core/live-update.ts)
    const liveUi = inject(UiStateService);
    startLiveUpdates(() => liveUi.isPlaying() || liveUi.isLoading());
    inject(AppIconService); // chosen tab icon (website) / launcher icon state (Android app), core/app-icons.ts
    inject(VerifyEmailService).start(); // the email link (/?verify=<token>) → verify + toast
    inject(PushService); // push notifications: register / deep links / primer (Android app 1.3.0+; no-op elsewhere)
    // Data saver (core/data-saver.ts): counts data from the start; when the phone itself asks apps to save data,
    // suggest the switch once (never turned on by itself)
    const saver = inject(DataSaverService);
    afterStartup(() => {
      if (saver.shouldSuggest())
        this.toast.showToast('push', '', { title: 'Saving mobile data?', text: 'Data saver keeps the music the same and uses less data for the rest.', action: 'Turn on', onClick: () => zone.run(() => saver.set(true)) });
    }, 12000);

    // After the first render, so #audioPlayer exists
    afterNextRender(() => {
      // The last song the listener played, paused where they stopped (ResumeService); first visit: song 1
      if (!this.resume.restore()) this.playSongService.playSong(1, { autoplay: false }); // ready in the player bar, starts on Play
      this.resume.track();
      this.navigation.init();
    });
  }
}

/** Measurement hook for test/startup-perf.mjs: when the page sets `window.__marrowPerf = {cd: 0, cdMs: 0}` before the
 *  app starts, every change-detection pass is counted and timed. Nothing happens otherwise. */
function countChangeDetection(appRef: ApplicationRef): void {
  const perf = (window as any).__marrowPerf as { cd: number; cdMs: number } | undefined;
  const ref = appRef as any;
  if (!perf || typeof ref._tick !== 'function') return;
  const tick = ref._tick.bind(ref);
  ref._tick = (...args: unknown[]) => {
    const t = performance.now();
    try { return tick(...args); } finally { perf.cd++; perf.cdMs += performance.now() - t; }
  };
}
