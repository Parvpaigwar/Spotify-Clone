import { EqualizerService } from '../playback/equalizer/equalizer.service';
import { DownloadButtonComponent } from '../playback/downloads/download-button.component';
import { Component, DestroyRef, ElementRef, Injector, NgZone, ViewEncapsulation, afterNextRender, afterRenderEffect, computed, effect, inject, signal, untracked, viewChild } from '@angular/core';
import { attachSheetDrag } from '../ui/sheet-drag';
import { UiStateService } from '../core/ui-state.service';
import { PreferencesService } from '../core/preferences.service';
import { PlayerService } from '../playback/player.service';
import { LyricsService } from './lyrics.service';
import { MoodsService } from './moods.service';

import { isWeb } from '../core/mode';
import { RadioService } from '../playback/radio.service';
import { PlaySongService } from '../playback/play-song.service';
import { PlayQueueService } from '../core/play-queue.service';
import { View, ViewService } from '../browse/view.service';
import { LibraryActionsService } from '../browse/library-actions.service';
import { NowViewService } from './now-view.service';
import { QueueComponent } from './queue.component';
import { NavigationService } from '../playback/navigation.service';
import { SongDetailsComponent } from './song-details.component';
import { VisualizerComponent } from './visualizer/visualizer.component';
import { SongDetailsService } from './song-details.service';
import { SongData } from '../core/models';
import { ShareService } from '../browse/share/share.service';
import { JamService } from '../jam/jam.service';
import { PlaybackModeService } from '../playback/playback-mode.service';
import { SeekBarComponent } from './seek-bar.component';
import { coverColor } from '../core/cover-color';
import { bigCover } from '../core/media';
import { dataSaverOn } from '../core/data-use';
import { NavStackService } from '../core/nav-stack.service';
import { installSongSwipe } from './song-swipe';
import { SleepTimerService } from '../playback/sleep-timer/sleep-timer.service';

// Now Playing panel: the video (web mode) or cover + spinning record, song info (artist / album link to their pages), where it plays from,
// the ride pill, Up next (radio / album / playlist queue) and the lyrics.
// Open/close and .is-expanded are written by PlayerService into UiStateService.
// Two sizes (NowViewService): the side panel (lyrics by default; Song / Queue / Visualizer picked from the player
// bar's equalizer-bars menu), and .is-full = the song details page
// over the main view (desktop): header (cover / video, "Song", title, meta line), actions (play, save, like, ⋯),
// the lyrics as a collapsible section, then artist / recommended / popular tracks / releases / albums
// (song-details.component.ts). A sticky compact bar shows once the header scrolled away. The stage and the lyrics
// are the same elements in both sizes (only CSS moves them, src/now-playing.css), so the video iframe and the one
// lyrics renderer are never re-created; while scrolled, a playing video floats bottom-right so it stays visible.
// Phones: the expanded sheet is the full view.
@Component({
  selector: 'aside[app-now-panel]',
  imports: [QueueComponent, SongDetailsComponent, VisualizerComponent, SeekBarComponent, DownloadButtonComponent],
  encapsulation: ViewEncapsulation.None,
  host: {
    id: 'youtubeBox',
    class: 'App__now-panel',
    '[attr.data-mode]': 'ui.panelMode()',
    '[attr.hidden]': "ui.panelHidden() ? '' : null",
    '[class.is-expanded]': 'ui.panelExpanded()',
    '[class.is-at-lyrics]': 'ui.panelAtLyrics()',
    '[class.is-full]': "ui.nowPlayingSize() === 'full'",
    '[attr.data-tab]': 'ui.nowTab()',
    '[class.is-scrolled]': 'full() && scrolled()',
    '[class.is-moved]': 'full() && moved()',
    '[class.is-video-float]': "full() && moved() && ui.panelMode() === 'youtube'",
    '[class.is-lyrics-open]': 'lyricsOpen()',
    '[class.is-viz-hero]': 'ui.vizHero()',
    '(scroll)': 'markLyricsReached()',
    '(document:pointerdown)': 'closeMenu($event)',
  },
  template: `<div class="App__now-panel-header">
    <!-- ">" hides the panel (the player bar's Now playing button brings it back) -->
    <button type="button" class="App__now-collapse" aria-label="Hide Now Playing" title="Hide Now Playing" (click)="player.closeNowPanel()">
      <i class="fa-solid fa-chevron-right" aria-hidden="true"></i>
    </button>
    <span class="App__now-panel-title" (click)="titleClick()"><img src="/theme/pins/sunglasses-headphones.webp" alt="" aria-hidden="true" />Now playing</span>
    <!-- Phone page: where the music comes from (radio / album / playlist), centred like every music app -->
    <span class="App__np-from">@if (radio.label(); as from) {<small>Playing from</small><b>{{ from }}</b>}</span>
    <!-- Song page, scrolled past the top: compact play button + title -->
    <div class="App__now-mini" [attr.aria-hidden]="!scrolled()">
      <button type="button" class="App__now-mini-play" [class.is-loading]="ui.isLoading()" [attr.aria-label]="ui.isPlaying() ? 'Pause' : 'Play'" [tabindex]="scrolled() ? 0 : -1" (click)="navigation.pauseButton()"><i [class]="ui.isPlaying() || ui.isLoading() ? 'fa-solid fa-pause' : 'fa-solid fa-play'" aria-hidden="true"></i></button>
      <b>{{ ui.nowSong()?.songName }}</b>
    </div>
    <div class="App__now-head-tools">
      <!-- Phones: the visualizer as a hero at the top of the sheet (no tabs on the phone sheet) -->
      <button type="button" class="App__now-viz-btn" [class.is-on]="ui.vizHero()" [attr.aria-pressed]="ui.vizHero()" aria-label="Visualizer" title="Visualizer" (click)="toggleViz()"><i class="fa-solid fa-circle-dot" aria-hidden="true"></i></button>
      <!-- Size: side panel | song page (NowViewService, saved in preferences) -->
      <div class="App__now-sizes" role="group" aria-label="Now Playing size">
        <button type="button" class="App__now-size" data-size="half" [class.is-active]="!full()" [attr.aria-pressed]="!full()" aria-label="Side panel" title="Side panel" (click)="view.setSize('half')">
          <i class="fa-solid fa-table-columns" aria-hidden="true"></i>
        </button>
        <button type="button" class="App__now-size" data-size="full" [class.is-active]="full()" [attr.aria-pressed]="full()" aria-label="Song page" title="Song page" (click)="view.setSize('full')">
          <i class="fa-solid fa-expand" aria-hidden="true"></i>
        </button>
      </div>
      <button type="button" class="App__np-more" (click)="menuOpen.set(!menuOpen())" [attr.aria-expanded]="menuOpen()" aria-label="More options" title="More options"><i class="fa-solid fa-ellipsis-vertical" aria-hidden="true"></i></button>
      <button id="youtubeClose" class="App__now-panel-close" aria-label="Close Now Playing" title="Close" (click)="player.closeNowPanel()">
        <i class="fa-solid fa-xmark" aria-hidden="true"></i>
      </button>
    </div>
  </div>

  <!-- Song page header (cover + title + meta); in the side panel the wrapper is display: contents -->
  <div class="App__now-side">
  <!-- Stage: the video (web mode, IFrame player) or cover + spinning record (everything else) -->
  <div class="App__now-stage">
    <img class="App__now-stage-skeleton" src="/theme/pins/headphones-rock.webp" alt="" aria-hidden="true" />
    <div class="App__now-panel-video"><div id="ytPlayer"></div></div>
    <div class="App__now-art">
      <div class="App__now-vinyl" aria-hidden="true"><img src="/theme/pins/vinyl-skull.webp" alt="" /></div>
      <img id="nowCover" class="App__now-cover" src="" alt="" loading="lazy" />
      <!-- Song page: the visualizer as the full-bleed hero instead of the cover (src/visualizer.css) -->
      <button type="button" class="App__viz-toggle" (click)="ui.vizHero.set(true)" aria-label="Show the visualizer" title="Visualizer"><i class="fa-solid fa-circle-dot" aria-hidden="true"></i></button>
    </div>
  </div>

  <div class="App__now-panel-info">
    <span class="App__song-label">Song</span>
    <h2 id="nowPanelName"></h2>
    <p id="nowPanelSinger"></p>
    <!-- Song page meta line: artist · album · year · length · plays (SongDetailsService) -->
    <p class="App__song-meta">
      @if (meta().artist; as a) {
        <img class="App__song-meta-avatar" [src]="a.image || '/theme/pins/sunglasses-headphones.webp'" alt="" />
        @if (a.view) {<button type="button" class="App__song-meta-artist" (click)="openPage(a.view)">{{ a.name }}</button>} @else {<b class="App__song-meta-artist">{{ a.name }}</b>}
      }
      @for (part of meta().parts; track $index) {<span class="App__song-meta-dot" aria-hidden="true">•</span>@if (part.view) {<button type="button" class="App__song-meta-link" (click)="openPage(part.view)">{{ part.text }}</button>} @else {<span>{{ part.text }}</span>}}
    </p>
    @if (links().artists.length || links().album) {
      <p class="ytm-now-links">
        @for (a of links().artists; track $index) {<button class="ytm-link" (click)="openPage({ kind: 'artist', id: a.browseId })">{{ a.name }}</button>}
        @if (links().album) {<span aria-hidden="true">·</span><button class="ytm-link" (click)="openPage({ kind: 'album', id: links().album.browseId })">{{ links().album.name }}</button>}
      </p>
    }
    <div class="App__now-pills">
      <!-- (no "Full song / 30s preview" source pill: user decision 2026-11-29; the ride pill only while the style is
           Automatic: a listener who picked their own style in Settings doesn't need it here) -->
      @if (!prefs.value().style) {<button id="nowVibe" class="App__now-vibe" (click)="moods.cycleVibe()"></button>}
      @if (ui.nowSong()) {<button class="App__now-vibe ytm-save" (click)="actions.addCurrentToPlaylist($event)" title="Save to a playlist"><i class="fa-solid fa-plus" aria-hidden="true"></i> Save</button>}
    </div>
  </div>

  </div>

  <!-- Song page: play / save / like / more -->
  <div class="App__song-actions">
    <button type="button" class="App__song-play" [class.is-loading]="ui.isLoading()" [attr.aria-label]="ui.isPlaying() ? 'Pause' : 'Play'" [title]="ui.isPlaying() ? 'Pause' : 'Play'" (click)="navigation.pauseButton()"><i [class]="ui.isPlaying() || ui.isLoading() ? 'fa-solid fa-pause' : 'fa-solid fa-play'" aria-hidden="true"></i></button>
    <button type="button" class="App__song-action App__song-save" (click)="actions.addCurrentToPlaylist($event)" aria-label="Save to a playlist" title="Save to a playlist"><i class="fa-solid fa-plus" aria-hidden="true"></i></button>
    <button type="button" class="App__song-action" [class.is-liked]="liked()" (click)="likeClick()" [attr.aria-pressed]="liked()" [attr.aria-label]="liked() ? 'Remove from Liked Songs' : 'Add to Liked Songs'" [title]="liked() ? 'In Liked Songs' : 'Add to Liked Songs'"><i [class]="liked() ? 'fa-solid fa-heart' : 'fa-regular fa-heart'" aria-hidden="true"></i></button>
    @if (ui.nowSong(); as cur) {<button app-download-button class="App__song-action App__song-dl" [song]="cur"></button>}
    <button type="button" class="App__song-action App__song-viz" [class.is-on]="ui.vizHero()" (click)="ui.vizHero.set(!ui.vizHero())" [attr.aria-pressed]="ui.vizHero()" aria-label="Visualizer" title="Visualizer"><i class="fa-solid fa-circle-dot" aria-hidden="true"></i></button>
    <div class="App__song-menu-wrap">
      <button type="button" class="App__song-action App__song-dots" (click)="menuOpen.set(!menuOpen())" [attr.aria-expanded]="menuOpen()" aria-label="More options" title="More options"><i class="fa-solid fa-ellipsis" aria-hidden="true"></i></button>
      @if (menuOpen()) {
        <div #songMenuBackdrop class="App__song-menu-backdrop" aria-hidden="true" (click)="menuOpen.set(false)"></div>
        <div #songMenu class="App__song-menu" role="menu">
          <span class="cp-grip App__song-menu-grip" aria-hidden="true"></span>
          <button type="button" role="menuitem" (click)="menuPlayNext()"><i class="fa-solid fa-list" aria-hidden="true"></i> Play next</button>
          @if (meta().artist?.view) {<button type="button" role="menuitem" (click)="openPage(meta().artist.view)"><i class="fa-solid fa-user" aria-hidden="true"></i> Go to artist</button>}
          @if (meta().albumView) {<button type="button" role="menuitem" (click)="openPage(meta().albumView)"><i class="fa-solid fa-compact-disc" aria-hidden="true"></i> Go to album</button>}
          <button type="button" role="menuitem" class="App__song-menu-jam" (click)="openJam()"><i class="fa-solid fa-headphones" aria-hidden="true"></i> {{ jam.inJam() ? 'Your Jam' : 'Start a Jam' }}</button>
          <button type="button" role="menuitem" class="App__song-menu-eq" (click)="openEqualizer()"><i class="fa-solid fa-sliders" aria-hidden="true"></i> Equalizer</button>
          <button type="button" role="menuitem" class="App__song-menu-share" (click)="share()"><i class="fa-solid fa-share-nodes" aria-hidden="true"></i> Share</button>
          <button type="button" role="menuitem" class="App__song-menu-sleep" (click)="openSleep()"><i class="fa-solid fa-moon" aria-hidden="true"></i> Sleep timer@if (sleep.active()) {<small class="App__song-menu-note">{{ sleep.label() }}</small>}</button>
        </div>
      }
    </div>
  </div>

  <!-- Phone page: the player itself (the player bar is hidden while this page is open): title + save / like,
       drag-to-seek progress, the big controls, then small tools. Hidden everywhere else (src/now-playing.css). -->
  <div class="App__np-player">
    <div class="App__np-title">
      <div><b>{{ ui.nowSong()?.songName }}</b><span>{{ ui.nowSong()?.songSinger }}</span></div>
      <button type="button" class="App__np-icon" (click)="actions.addCurrentToPlaylist($event)" aria-label="Save to a playlist" title="Save to a playlist"><i class="fa-solid fa-circle-plus" aria-hidden="true"></i></button>
      @if (ui.nowSong(); as cur) {<button app-download-button class="App__np-icon App__np-dl" [song]="cur"></button>}
      <button type="button" class="App__np-icon" [class.is-on]="liked()" (click)="likeClick()" [attr.aria-pressed]="liked()" [attr.aria-label]="liked() ? 'Remove from Liked Songs' : 'Add to Liked Songs'"><i [class]="liked() ? 'fa-solid fa-heart' : 'fa-regular fa-heart'" aria-hidden="true"></i></button>
    </div>
    <div app-seek-bar></div>
    <div class="App__np-controls">
      <button type="button" class="App__np-ctl" [class.is-on]="ui.shuffle()" [attr.aria-pressed]="ui.shuffle()" aria-label="Shuffle" (click)="modes.toggleShuffle()"><i class="fa-solid fa-shuffle" aria-hidden="true"></i></button>
      <button type="button" class="App__np-ctl App__np-skip" aria-label="Previous" (click)="navigation.backwardButton()"><i class="fa-solid fa-backward-step" aria-hidden="true"></i></button>
      <button type="button" class="App__np-play" [class.is-loading]="ui.isLoading()" [attr.aria-label]="ui.isPlaying() ? 'Pause' : 'Play'" (click)="navigation.pauseButton()"><i [class]="ui.isPlaying() || ui.isLoading() ? 'fa-solid fa-pause' : 'fa-solid fa-play'" aria-hidden="true"></i></button>
      <button type="button" class="App__np-ctl App__np-skip" aria-label="Next" (click)="navigation.nextFromUser()"><i class="fa-solid fa-forward-step" aria-hidden="true"></i></button>
      <button type="button" class="App__np-ctl" [class.is-on]="ui.repeat() !== 'off'" [attr.data-repeat]="ui.repeat()" [attr.aria-label]="ui.repeat() === 'off' ? 'Repeat off' : ui.repeat() === 'all' ? 'Repeat all' : 'Repeat one'" [title]="ui.repeat() === 'off' ? 'Repeat off' : ui.repeat() === 'all' ? 'Repeat all' : 'Repeat one'" (click)="modes.cycleRepeat()"><i class="fa-solid fa-repeat" aria-hidden="true"></i>@if (ui.repeat() === 'one') {<span class="App__np-one" aria-hidden="true">1</span>}</button>
    </div>
    <div class="App__np-tools">
      <!-- (the visualizer button was removed from the phone page, user 2026-12-05: "remove this") -->
      <!-- Sleep timer: moon (off) / moon + countdown (running) → the picker -->
      <button type="button" class="App__np-icon App__np-sleep" [class.is-on]="sleep.active()" [class.is-fading]="sleep.fading()" [attr.aria-label]="sleep.active() ? 'Sleep timer: ' + sleep.label() : 'Sleep timer'" title="Sleep timer" (click)="sleep.openPicker()"><i class="fa-solid fa-moon" aria-hidden="true"></i>@if (sleep.active()) {<span>{{ sleep.label() }}</span>}</button>
      <span class="App__np-gap"></span>
      <button type="button" class="App__np-icon App__np-share" aria-label="Share" title="Share" [attr.aria-busy]="sharing.preparing()" (click)="share()"><i [class]="sharing.preparing() ? 'fa-solid fa-spinner fa-spin' : 'fa-solid fa-share-nodes'" aria-hidden="true"></i></button>
      <button type="button" class="App__np-icon" aria-label="Queue" (click)="scrollToQueue()"><i class="fa-solid fa-list" aria-hidden="true"></i></button>
    </div>
  </div>

  <!-- Up next: radio / album / playlist queue ("next", endless; app / server mode) -->
  @if (upNext().length) {
    <section class="ytm-upnext" aria-label="Up next">
      <div class="ytm-upnext-head"><span>Up next</span>@if (radio.label()) {<small>{{ radio.label() }}</small>}<button class="ytm-upnext-toggle" (click)="upNextOpen.set(!upNextOpen())" [attr.aria-expanded]="upNextOpen()" [attr.aria-label]="upNextOpen() ? 'Show less of Up next' : 'Show more of Up next'"><i [class]="upNextOpen() ? 'fa-solid fa-chevron-up' : 'fa-solid fa-chevron-down'" aria-hidden="true"></i></button></div>
      <ol>
        @for (s of upNextOpen() ? upNext() : upNext().slice(0, 1); track s.id) {
          <li><button class="ytm-upnext-item" (click)="jump(s.id)"><img [src]="s.image" alt="" loading="lazy" /><span><b>{{ s.name }}</b><small>{{ s.singer }}</small></span></button></li>
        }
      </ol>
    </section>
  }

  <!-- No Song | Lyrics | Queue | Visualizer row any more (user decision 2026-11-29). Desktop side panel: lyrics by
       default, the other panes from the player bar's equalizer-bars menu. Phone sheet: ONE scrolling page, header →
       lyrics → more songs → artist → queue (src/now-playing.css), visualizer = the header's button. -->

  <!-- Lyrics (SimpMusic chain: SimpMusic → LRCLIB → BetterLyrics on the backend, YouTube Music on the device), synced when timed -->
  <section class="App__lyrics" aria-label="Lyrics">
    <div class="App__lyrics-head">
      <img src="/theme/pins/red-headphones.webp" alt="" aria-hidden="true" />
      <span>Lyrics</span>
      <!-- A skeleton dangling from a rope by its hands: it drops, the rope pulls, then the lyrics move up (lyrics.js) -->
      <span id="lyricsPuller" class="App__puller" aria-hidden="true">
        <svg viewBox="0 0 60 120" overflow="visible">
          <g fill="none" stroke-linecap="round" stroke-linejoin="round">
            <!-- rope: outlined, with twist marks and a knot above the hands -->
            <path d="M30 -34 V22" stroke="#0d0714" stroke-width="7"/>
            <path d="M30 -34 V22" stroke="#d9b77a" stroke-width="4.4"/>
            <path d="M28 -28 l4 -3 M28 -21 l4 -3 M28 -14 l4 -3 M28 -7 l4 -3 M28 0 l4 -3 M28 7 l4 -3" stroke="#0d0714" stroke-width="1.3"/>
            <ellipse cx="30" cy="14" rx="5.4" ry="4.2" fill="#d9b77a" stroke="#0d0714" stroke-width="1.8"/>
            <path d="M26 13 q4 3 8 0" stroke="#0d0714" stroke-width="1.3"/>
            <g class="puller-body">
              <!-- arms up to the rope, spine, hips -->
              <path d="M30 22 L21 38 L23 53 M30 22 L39 38 L37 53 M30 52 V80 M22 82 H38" stroke="#0d0714" stroke-width="6"/>
              <path d="M30 22 L21 38 L23 53 M30 22 L39 38 L37 53 M30 52 V80 M22 82 H38" stroke="#ebe5f2" stroke-width="3.4"/>
              <g class="puller-legs">
                <path d="M25 82 L23 98 L25 112 M35 82 L37 98 L35 112" stroke="#0d0714" stroke-width="6"/>
                <path d="M25 82 L23 98 L25 112 M35 82 L37 98 L35 112" stroke="#ebe5f2" stroke-width="3.4"/>
                <path d="M25 112 h-4 M35 112 h4" stroke="#0d0714" stroke-width="6"/><path d="M25 112 h-4 M35 112 h4" stroke="#ebe5f2" stroke-width="3.4"/>
              </g>
              <!-- ribs -->
              <path d="M21 59 H39 M22 65 H38 M23 71 H37 M24 77 H36" stroke="#0d0714" stroke-width="5"/>
              <path d="M21 59 H39 M22 65 H38 M23 71 H37 M24 77 H36" stroke="#ebe5f2" stroke-width="2.6"/>
              <!-- hands gripping the rope -->
              <circle cx="30" cy="22" r="4.2" fill="#ebe5f2" stroke="#0d0714" stroke-width="1.8"/>
              <path d="M27 21 h6 M27 23.5 h6" stroke="#0d0714" stroke-width="1"/>
              <!-- skull -->
              <path d="M19 41 Q19 30 30 30 Q41 30 41 41 Q41 47 37 48 L37 52 H23 L23 48 Q19 47 19 41 Z" fill="#ebe5f2" stroke="#0d0714" stroke-width="1.8"/>
              <ellipse cx="25.6" cy="41" rx="2.8" ry="3.2" fill="#0d0714"/><ellipse cx="34.4" cy="41" rx="2.8" ry="3.2" fill="#0d0714"/>
              <path d="M30 45 L28.5 47.6 H31.5 Z" fill="#0d0714"/>
              <path d="M26.5 49.5 V52 M30 49.5 V52 M33.5 49.5 V52" stroke="#0d0714" stroke-width="1.1"/>
            </g>
          </g>
        </svg>
      </span>
    </div>
    <div id="lyricsBody" class="App__lyrics-body"></div>
    <!-- Song page: the lyrics are a section of the page, collapsed until "Show more" -->
    <button type="button" class="App__lyrics-more" (click)="lyricsOpen.set(!lyricsOpen())" [attr.aria-expanded]="lyricsOpen()">{{ lyricsOpen() ? 'Show less' : '…Show more' }}</button>
  </section>

  <!-- Visualizer: the "Visualizer" tab (side panel / phone sheet) and the song page's hero; one element, CSS places it -->
  <section app-visualizer></section>

  <!-- Song page: artist, recommended, popular tracks, releases, albums -->
  <div app-song-details></div>

  <!-- Queue: Now playing, Play next, the context queue (jump / remove / drag to reorder) -->
  <section app-queue></section>`,
})
export class NowPanelComponent {
  protected readonly ui = inject(UiStateService);
  protected readonly player = inject(PlayerService);
  protected readonly moods = inject(MoodsService);
  protected readonly prefs = inject(PreferencesService);
  private readonly lyrics = inject(LyricsService);
  protected readonly radio = inject(RadioService);
  protected readonly views = inject(ViewService);
  protected readonly actions = inject(LibraryActionsService);
  private readonly songs = inject(PlaySongService);
  private readonly queue = inject(PlayQueueService);
  private readonly injector = inject(Injector);

  /** Next songs (Play next picks, then the queue), refreshed when the queue changes or a song starts.
   *  Collapsed (default) = only the next song, so the lyrics keep their room. */
  protected readonly upNext = computed(() => {
    this.ui.nowSong();
    return this.radio.upcoming(6);
  });
  protected readonly upNextOpen = signal(false);
  /** Artist / album pages of the playing YouTube Music song (no such pages on the website). */
  protected readonly links = computed(() => {
    const song: any = isWeb ? null : this.ui.nowSong();
    return {
      artists: ((song?.artists || []) as { name: string; browseId: string | null }[]).filter((a) => a.browseId),
      album: song?.album?.browseId ? song.album : null,
    };
  });

  protected readonly view = inject(NowViewService);
  protected readonly navigation = inject(NavigationService);
  protected readonly modes = inject(PlaybackModeService);

  /** Phone page: the queue button scrolls down to the queue section. */
  protected scrollToQueue(): void {
    this.host.querySelector<HTMLElement>('.App__queue')?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }
  private readonly songDetails = inject(SongDetailsService);

  /** Song page (desktop); phones use the expanded sheet instead. */
  protected readonly full = computed(() => this.ui.nowPlayingSize() === 'full');
  /** Song page scrolled past its header → compact bar (play + title) in the sticky header. */
  protected readonly scrolled = signal(false);
  /** Song page scrolled at all → the sticky header gets its background. */
  protected readonly moved = signal(false);
  protected readonly lyricsOpen = signal(false);
  protected readonly menuOpen = signal(false);
  protected readonly sleep = inject(SleepTimerService);
  private readonly navMenu = inject(NavStackService).overlay('menu', () => this.menuOpen(), () => this.menuOpen.set(false)); // Back closes it
  /** Length the player reports (for songs whose data has none, e.g. Marrow's own files). */
  private readonly playerDuration = signal(0);
  protected readonly sharing = inject(ShareService);
  protected readonly queueCount = computed(() => {
    this.queue.changes();
    return this.queue.peekUpNext().length + this.queue.upcoming().length;
  });

  /** The playing song in card shape (for likes, Play next). */
  private current(): SongData | null {
    const s = this.ui.nowSong();
    return s ? { ...s, id: s.id, name: s.songName, singer: s.songSinger, image: s.songImage, song: s.songAudio } : null;
  }
  protected readonly liked = computed(() => {
    const s = this.ui.nowSong();
    return !!s && this.actions.isLiked(s.id);
  });
  protected likeClick(): void {
    const song = this.current();
    if (song) this.actions.toggleLike(song);
  }

  /** Meta line of the song page: artist (avatar), album, year, length, plays — whatever is known. */
  protected readonly meta = computed(() => {
    const song = this.ui.nowSong();
    const d = this.songDetails.details();
    const mine = d && song && d.key === String(song.id) ? d : null;
    const artist = mine?.artist || (song ? { name: song.artists?.[0]?.name || song.songSinger, image: null as string | null, view: null as View | null } : null);
    const albumView: View | null = mine?.album?.view || (song?.album?.browseId ? { kind: 'album', id: song.album.browseId } : null);
    const parts: { text: string; view?: View | null }[] = [];
    const album = mine?.album?.name || song?.album?.name;
    if (album && album !== song?.songName) parts.push({ text: album, view: albumView });
    if (mine?.year) parts.push({ text: mine.year });
    const duration = mine?.duration || song?.duration || this.playerDuration();
    if (duration) parts.push({ text: `${Math.floor(duration / 60)}:${String(Math.floor(duration % 60)).padStart(2, '0')}` });
    if (mine?.plays) parts.push({ text: mine.plays });
    return { artist, parts, albumView };
  });

  /** Album / artist pages open in the main view, so the song page makes room (side panel). */
  protected openPage(view: View | null): void {
    this.menuOpen.set(false);
    if (!view) return;
    this.view.setSize('half');
    this.leavePhoneSheet();
    this.views.open(view);
  }

  /** Phones: the full-screen Now Playing page covers the main view, so a page opened from it (Go to album / artist,
   *  Jam) was opened underneath and nothing seemed to happen (user 2026-12-27). Drop to the small player first. */
  private leavePhoneSheet(): void {
    if (matchMedia('(max-width: 768px)').matches && this.ui.panelExpanded()) this.ui.panelExpanded.set(false);
  }

  protected readonly jam = inject(JamService);
  /** Listen together: start a Jam with this song (or open the one I'm in); the page opens in the main view. */
  protected openJam(): void {
    this.menuOpen.set(false);
    this.view.setSize('half');
    this.leavePhoneSheet();
    this.jam.start();
  }

  /** ⋯ → Sleep timer: the menu closes, the picker opens (bottom sheet on phones). */
  protected openSleep(): void {
    this.menuOpen.set(false);
    this.sleep.openPicker();
  }
  private readonly equalizer = inject(EqualizerService);
  /** The Equalizer sheet opens above everything (the song page / phone page stay as they are). */
  protected openEqualizer(): void {
    this.menuOpen.set(false);
    this.equalizer.open();
  }

  protected menuPlayNext(): void {
    this.menuOpen.set(false);
    const song = this.current();
    if (song) this.actions.playNext(song);
  }

  /** Share the playing song: Android's share sheet / the system one / Marrow's (browse/share/share.service.ts). */
  protected share(): void {
    this.menuOpen.set(false);
    void this.sharing.shareSong(this.current());
  }

  protected closeMenu(event: Event): void {
    if (this.menuOpen() && !(event.target as Element).closest?.('.App__song-menu-wrap')) this.menuOpen.set(false);
  }

  protected jump(id: string | number): void {
    this.queue.jumpTo(id);
    this.songs.playSong(id);
  }
  private readonly host: HTMLElement = inject(ElementRef).nativeElement;
  private readonly zone = inject(NgZone);
  private readonly destroyRef = inject(DestroyRef);
  private readonly songMenu = viewChild<ElementRef<HTMLElement>>('songMenu');
  private readonly songMenuBackdrop = viewChild<ElementRef<HTMLElement>>('songMenuBackdrop');

  constructor() {
    // Phone song page: the ⋮ menu is a bottom sheet → drag it down / tap the backdrop to close (ui/sheet-drag.ts)
    effect((onCleanup) => {
      const sheet = this.songMenu()?.nativeElement;
      if (!sheet) return;
      onCleanup(
        attachSheetDrag(this.zone, {
          sheet,
          backdrop: this.songMenuBackdrop()?.nativeElement,
          handle: '.App__song-menu-grip',
          close: () => this.menuOpen.set(false),
          enabled: () => window.matchMedia('(max-width: 768px)').matches && this.ui.panelExpanded(),
        }),
      );
    });
    afterNextRender(() => {
      this.lyrics.attach(this.q('#lyricsBody'), this.q('#lyricsPuller'));
      this.player.onTimeUpdate(({ duration }) => this.playerDuration.set(Math.round(duration || 0)));
      // Phone song page: swipe left = next song, right = previous (song-swipe.ts)
      const phone = window.matchMedia('(max-width: 768px)');
      const stop = installSongSwipe(this.host, this.zone, {
        active: () => phone.matches && this.ui.panelExpanded() && !this.ui.panelHidden(),
        next: () => this.navigation.nextFromUser(),
        previous: () => this.navigation.backwardButton(),
      });
      this.destroyRef.onDestroy(stop);
      this.destroyRef.onDestroy(this.watchHeader(phone));
    });
    // Phone page background: the cover's own colour (core/cover-color.ts), cross-faded in CSS (@property --np-color)
    // Only while the phone page is open (nothing else uses the colour): no extra cover requests otherwise.
    effect(() => {
      const src = this.ui.nowSong()?.songImage;
      const pageOpen = this.ui.panelExpanded() && !this.ui.panelHidden() && window.matchMedia('(max-width: 768px)').matches;
      if (!pageOpen || dataSaverOn()) return; // Data saver: no extra cover request for a background tint
      untracked(() =>
        coverColor(src).then((color) => {
          if (this.ui.nowSong()?.songImage !== src) return; // another song meanwhile
          if (color) this.host.style.setProperty('--np-color', color);
          else this.host.style.removeProperty('--np-color');
        }),
      );
    });
    // A new song: its lyrics start collapsed again, the menu closes
    effect(() => {
      this.ui.nowSong();
      untracked(() => (this.lyricsOpen.set(false), this.menuOpen.set(false)));
    });

    // setNowSong (nowPanel.js). song: an entry from songsLS ({ songName, songSinger, songImage })
    afterRenderEffect(() => {
      const song = this.ui.nowSong();
      if (!song) return;
      const cover = this.q<HTMLImageElement>('#nowCover');
      const big = bigCover(song.songImage); // the big size of the cover (core/media.ts), one URL for all three
      cover.src = big;
      cover.alt = song.songName;
      this.q('.App__now-stage').style.setProperty('--now-cover', `url(${JSON.stringify(big)})`);
      this.host.style.setProperty('--now-cover', `url(${JSON.stringify(big)})`); // full view backdrop
      this.q('#nowPanelName').textContent = song.songName;
      this.q('#nowPanelSinger').textContent = song.songSinger;
    });

    // Ride pill (moods.js show())
    afterRenderEffect(() => {
      const pill = this.moods.pill();
      this.prefs.value(); // the pill comes back when the style is set to Automatic again
      if (!pill) return;
      const el = this.q('#nowVibe');
      if (!el) return; // hidden: the listener set their own style
      el.innerHTML = `<i class="${pill.icon}" aria-hidden="true"></i> `;
      el.append(pill.text);
      el.title = pill.title;
    });
    // "is-at-lyrics" is measured on scroll (host listener) and when the panel opens (PlayerService.openNowPanel),
    // exactly when the old player.js measured it — not on every show/hide.
  }

  private q<T extends HTMLElement = HTMLElement>(selector: string): T {
    return this.host.querySelector<T>(selector);
  }

  // Phone sheet: "is-at-lyrics" once it's scrolled down to the lyrics card (then the card scrolls by hand)
  markLyricsReached(): void {
    const box = this.host;
    // Song page: compact bar once the header (cover + title) has scrolled away
    if (this.full()) {
      const hero = this.q('.App__now-side');
      this.scrolled.set(box.scrollTop > hero.offsetTop + hero.offsetHeight - 70);
      this.moved.set(box.scrollTop > 16); // also: a playing video floats as soon as it would slide under the header
    }
    this.ui.panelAtLyrics.set(box.scrollTop >= box.scrollHeight - box.clientHeight - 8);
  }

  /** Phone page: once the hero (cover) has scrolled under the see-through sticky header, `is-head-solid` fades in a
   *  blurred cover-coloured backdrop behind it (CSS ::before, opacity only), so headings scroll UNDER the header
   *  instead of colliding with "Playing from …". Passive scroll listener outside Angular, one read per frame. */
  private watchHeader(phone: MediaQueryList): () => void {
    let frame = 0;
    let solid = false;
    const measure = () => {
      frame = 0;
      let on = false;
      if (phone.matches && this.host.classList.contains('is-expanded') && this.host.scrollTop > 0) {
        const head = this.q('.App__now-panel-header')?.getBoundingClientRect();
        const hero = this.q('.App__now-stage')?.getBoundingClientRect();
        on = !head || !hero?.height ? this.host.scrollTop > 40 : hero.bottom < head.bottom;
      }
      if (on !== solid) this.host.classList.toggle('is-head-solid', (solid = on));
    };
    const onScroll = () => (frame ||= requestAnimationFrame(measure));
    this.zone.runOutsideAngular(() => this.host.addEventListener('scroll', onScroll, { passive: true }));
    return () => (this.host.removeEventListener('scroll', onScroll), cancelAnimationFrame(frame));
  }

  /** Phone sheet header: visualizer hero on / off (shown at the top of the sheet). */
  protected toggleViz(): void {
    const on = !this.ui.vizHero();
    this.ui.vizHero.set(on);
    if (on) this.host.scrollTo({ top: 0, behavior: 'smooth' });
  }

  // Phones: tapping the panel title opens / closes the full Now Playing view
  titleClick(): void {
    if (window.matchMedia('(max-width: 768px)').matches) this.player.toggleNowPanel();
  }
}
