import { Injectable, signal } from '@angular/core';
import { NowSource, PanelMode, StoredSong } from './models';

/**
 * Cross-component UI state. In the old app, modules wrote straight into elements owned by other parts of the
 * page (player.js → #youtubeBox, playSong.js → #playingBarName, nowPanel.js → #nowPanelName …).
 * In Angular the writer sets a signal here and the component that owns the element binds to it.
 */
@Injectable({ providedIn: 'root' })
export class UiStateService {
  /** Real play state (audio or YouTube). Drives the play/pause icon and body.is-playing. */
  readonly isPlaying = signal(false);
  /** A song was asked to play and its sound hasn't started yet (link being resolved, buffering): the play
   *  button shows the pause icon with a spinning ring, so a tap gets feedback at once. */
  readonly isLoading = signal(false);

  /** Player bar song info (#playingBarName / #playingBarSinger with marquee, #playingBarImage). Set by playSong. */
  readonly barSong = signal<{ name: string; singer: string; image: string } | null>(null);

  /** Now Playing panel <aside id="youtubeBox">: [hidden], data-mode, .is-expanded (phone sheet), .is-at-lyrics. */
  /** Phones: the Your Library sidebar shown as a drawer (opened by the → button in the top bar). */
  readonly libraryDrawerOpen = signal(false);
  readonly panelHidden = signal(true);
  readonly panelMode = signal<PanelMode>('audio');
  readonly panelExpanded = signal(false);
  readonly panelAtLyrics = signal(false);

  /** Now Playing content (old nowPanel.js setNowSong / setNowSource). */
  readonly nowSong = signal<StoredSong | null>(null);
  readonly nowSource = signal<NowSource | null>(null);

  /** Now Playing size: 'half' = the side panel, 'full' = the song screen over the main view (desktop; phones use the
   *  expanded sheet). Persisted in PreferencesService `nowPlayingSize` by NowViewService. */
  readonly nowPlayingSize = signal<'half' | 'full'>('half');
  /** Which pane the full view shows where lyrics and queue share one slot (narrow screens, phone sheet). */
  readonly nowTab = signal<'lyrics' | 'queue' | 'song' | 'viz'>('lyrics'); // 'song' = song details (phone sheet), 'viz' = the visualizer
  /** Song page (desktop full size): the visualizer as the full-bleed hero instead of the cover (toggle on the cover). */
  readonly vizHero = signal(false);

  /** Playback modes (PreferencesService `playback`, kept in sync by PlaybackModeService). */
  readonly shuffle = signal(false);
  readonly repeat = signal<'off' | 'all' | 'one'>('off');

  /** Search box focus requests (sidebar/browse button, footer "Dig up more songs"). Incremented to request focus. */
  readonly focusSearch = signal(0);
}
