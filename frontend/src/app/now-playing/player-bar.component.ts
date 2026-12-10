import { EqualizerService } from '../playback/equalizer/equalizer.service';
import { AfterViewInit, Component, DOCUMENT, ElementRef, NgZone, OnDestroy, ViewEncapsulation, computed, inject, signal } from '@angular/core';
import { UiStateService } from '../core/ui-state.service';
import { NavigationService } from '../playback/navigation.service';
import { PlayerService } from '../playback/player.service';
import { LikeService } from './like.service';
import { MarqueeDirective } from './marquee.directive';
import { RideLaneComponent } from './ride-lane.component';
import { DevicePickerComponent } from './device-picker.component';
import { NowViewService, NowTab } from './now-view.service';
import { PlaybackModeService } from '../playback/playback-mode.service';
import { PlayQueueService } from '../core/play-queue.service';
import { NavStackService } from '../core/nav-stack.service';
import { SleepTimerService } from '../playback/sleep-timer/sleep-timer.service';
import { LibraryActionsService } from '../browse/library-actions.service';

// ===== Bottom: player bar ===== (old index.html player bar + progressBar.js + volume.js + its main.js wiring)
@Component({
  selector: 'footer[app-player-bar]',
  imports: [RideLaneComponent, MarqueeDirective, DevicePickerComponent],
  encapsulation: ViewEncapsulation.None,
  host: { id: 'playingBar', class: 'App__now-playing-bar', '(document:pointerdown)': 'outside($event)', '(document:keydown.escape)': 'closeMenu()' },
  template: `<!-- Road lane between the page and the player: the vehicle drives along it with the song (ride-lane) -->
<div app-ride-lane id="rideLane" class="App__ride-lane"></div>
<div class="function">
  <!-- The playing song: opens the song details page (phones: the sheet); icons inside keep their own action -->
  <div class="music" role="button" tabindex="0" [attr.aria-label]="'Open the song page' + (ui.barSong()?.name ? ' for ' + ui.barSong().name : '')" [attr.aria-pressed]="songPageOn()" title="Open the song page"
       (click)="musicClick($event)" (keydown.enter)="musicKey($event)" (keydown.space)="musicKey($event)">
    <img id="playingBarImage" [attr.src]="ui.barSong()?.image ?? ''" alt="" />
    <div class="details">
      <div id="playingBarName" class="name" [appMarquee]="ui.barSong()?.name"></div>
      <div id="playingBarSinger" class="artist" [appMarquee]="ui.barSong()?.singer"></div>
    </div>
    <!-- The equalizer bars open the Now Playing menu: Lyrics / Song / Queue / Visualizer (the panel has no tab row) -->
    <button type="button" class="boneBars App__now-menu-toggle" [class.is-open]="menuOpen()" aria-haspopup="menu" [attr.aria-expanded]="menuOpen()"
      aria-label="Now Playing: lyrics, song, queue, visualizer" title="Lyrics · Song · Queue · Visualizer · Sleep timer" (click)="toggleMenu($event)"><i></i><i></i><i></i><i></i></button>
    <div class="love">
      <!-- "Save to playlist" for the playing song: the same picker as the song page's + (pop-over / phone sheet) -->
      <button type="button" class="App__bar-add" aria-label="Save to a playlist" title="Save to a playlist" (click)="actions.addCurrentToPlaylist($event)"><i class="fa-solid fa-plus" aria-hidden="true"></i></button>
      <!-- A toggle: filled = in Liked Songs (same state as the song page's heart and the Liked Songs list) -->
      <button class="likeButton" [class.is-liked]="like.liked()" [attr.aria-pressed]="like.liked()" [attr.aria-label]="like.liked() ? 'Remove from Liked Songs' : 'Add to Liked Songs'" [title]="like.liked() ? 'Remove from Liked Songs' : 'Add to Liked Songs'" (click)="like.likeButton()">
        <i id="likeButton" [attr.class]="like.liked() ? 'fa-solid fa-heart' : 'fa-regular fa-heart'"></i>
      </button>
    </div>
  </div>

  <div class="playback">
    <div class="upper">
      <button class="shuffleButton" [class.is-on]="ui.shuffle()" [attr.aria-pressed]="ui.shuffle()" [attr.aria-label]="ui.shuffle() ? 'Shuffle: on' : 'Shuffle: off'" [title]="ui.shuffle() ? 'Shuffle: on' : 'Shuffle'" (click)="modes.toggleShuffle()"><i class="fa-solid fa-shuffle"></i></button>
      <button class="backwardButton" aria-label="Previous" title="Previous" (click)="navigation.backwardButton()"><i class="fa-solid fa-backward-step"></i></button>
      <button class="pauseButton" [class.is-loading]="ui.isLoading()" [attr.aria-busy]="ui.isLoading()" aria-label="Play / pause" title="Play / pause" (click)="navigation.pauseButton()"><i id="runPauseButton" [attr.class]="ui.isPlaying() || ui.isLoading() ? 'fa-solid fa-pause' : 'fa-solid fa-play'"></i></button>
      <button class="forwardButton" aria-label="Next" title="Next" (click)="navigation.nextFromUser()"><i class="fa-solid fa-forward-step"></i></button>
      <button class="repeatButton" [class.is-on]="ui.repeat() !== 'off'" [attr.data-repeat]="ui.repeat()" [attr.aria-label]="repeatLabel()" [title]="repeatLabel()" (click)="modes.cycleRepeat()"><i class="fa-solid fa-repeat"></i>@if (ui.repeat() === 'one') {<span class="repeatOne" aria-hidden="true">1</span>}</button>
    </div>
    <div id="player">
      <audio id="audioPlayer"></audio>
      <div id="song-info">
        <span id="current-time">0:00</span>
        <div id="progress-container" role="slider" tabindex="0" aria-label="Song position" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0">
          <div id="progress-bar"></div>
          <div id="progress-dot"></div>
        </div>
        <span id="song-duration">0:00</span>
      </div>
    </div>
  </div>

  <div class="control">
    <div class="images">
      <!-- Sleep timer running: moon + countdown (click = the picker: extend / turn off) -->
      @if (sleep.active()) {<button type="button" class="App__sleep-badge" [class.is-fading]="sleep.fading()" [attr.aria-label]="'Sleep timer: ' + sleep.label()" title="Sleep timer" (click)="sleep.openPicker()"><i class="fa-solid fa-moon" aria-hidden="true"></i><span>{{ sleep.label() }}</span></button>}
      <button class="extra" id="nowPanelToggle" [class.is-on]="!ui.panelHidden()" aria-label="Now playing view" title="Now playing view" (click)="player.toggleNowPanel()"><i class="fa-regular fa-square-caret-right"></i></button>
      <button class="extra App__lyrics-button" [class.is-on]="fullOn('lyrics')" [attr.aria-pressed]="fullOn('lyrics')" aria-label="Lyrics" title="Lyrics" (click)="view.toggleTab('lyrics')"><i class="fa-solid fa-microphone"></i></button>
      <button class="extra App__queue-button" [class.is-on]="fullOn('queue')" [attr.aria-pressed]="fullOn('queue')" aria-label="Queue" title="Queue" (click)="view.toggleTab('queue')"><i class="fa-solid fa-list"></i></button>
      <button class="extra App__device-button" [class.is-on]="devicesOpen()" [attr.aria-expanded]="devicesOpen()" aria-label="Connect to a device" title="Connect to a device" (click)="devicesOpen.set(!devicesOpen())"><i class="fa-solid fa-display"></i></button>
      @if (devicesOpen()) {<div app-device-picker (closed)="devicesOpen.set(false)"></div>}
      <button class="volumeToggle" aria-label="Mute" title="Mute"><i id="volumeButton" class="fa-solid fa-volume-high"></i></button>
      <input type="range" id="volumeSlider" min="0" max="1" step="0.01" value="1" aria-label="Volume" />
    </div>
  </div>
</div>
@if (menuOpen()) {
  <div class="App__now-menu" role="menu" aria-label="Now Playing views" [style.left.px]="menuAt().x" [style.bottom.px]="menuAt().y">
    @for (item of menuItems; track item.tab) {
      <button type="button" role="menuitemradio" class="App__now-menu-item" [attr.data-tab]="item.tab" [class.is-active]="view.current() === item.tab" [attr.aria-checked]="view.current() === item.tab" (click)="pickTab(item.tab)">
        <i [class]="item.icon" aria-hidden="true"></i><span>{{ item.label }}</span>
        @if (item.tab === 'queue' && queueCount()) {<small>{{ queueCount() }}</small>}
      </button>
    }
    <button type="button" role="menuitem" class="App__now-menu-item App__now-menu-sleep" [class.is-active]="sleep.active()" (click)="openSleep()">
      <i class="fa-solid fa-moon" aria-hidden="true"></i><span>Sleep timer</span>@if (sleep.active()) {<small>{{ sleep.label() }}</small>}
    </button>
    <button type="button" role="menuitem" class="App__now-menu-item" data-tab="equalizer" (click)="openEqualizer()">
      <i class="fa-solid fa-sliders" aria-hidden="true"></i><span>Equalizer</span>@if (eq.settings().on) {<small>On</small>}
    </button>
  </div>
}`,
})
export class PlayerBarComponent implements AfterViewInit, OnDestroy {
  protected readonly ui = inject(UiStateService);
  protected readonly navigation = inject(NavigationService);
  protected readonly player = inject(PlayerService);
  protected readonly like = inject(LikeService);
  protected readonly modes = inject(PlaybackModeService);
  protected readonly view = inject(NowViewService);
  protected readonly sleep = inject(SleepTimerService);
  protected readonly actions = inject(LibraryActionsService);
  /** "Connect to a device" pop-over */
  protected readonly devicesOpen = signal(false);
  private readonly navDevices = inject(NavStackService).overlay('menu', () => this.devicesOpen(), () => this.devicesOpen.set(false)); // Back closes it
  private readonly queue = inject(PlayQueueService);

  // ---------- equalizer-bars menu: Lyrics / Song / Queue / Visualizer ----------
  protected readonly menuItems: { tab: NowTab; label: string; icon: string }[] = [
    { tab: 'lyrics', label: 'Lyrics', icon: 'fa-solid fa-microphone' },
    { tab: 'song', label: 'Song', icon: 'fa-solid fa-compact-disc' },
    { tab: 'queue', label: 'Queue', icon: 'fa-solid fa-list' },
    { tab: 'viz', label: 'Visualizer', icon: 'fa-solid fa-circle-dot' },
  ];
  protected readonly menuOpen = signal(false);
  private readonly navMenu = inject(NavStackService).overlay('menu', () => this.menuOpen(), () => this.menuOpen.set(false)); // Back closes it
  /** Fixed position: above the bars (left edge, distance from the bottom), kept inside the screen. */
  protected readonly menuAt = signal({ x: 0, y: 0 });
  protected readonly queueCount = computed(() => {
    this.queue.changes();
    return this.queue.peekUpNext().length + this.queue.upcoming().length;
  });

  protected toggleMenu(event: Event): void {
    event.stopPropagation(); // not the song page
    if (matchMedia('(max-width: 768px)').matches) return this.openSheet(); // phones: no menu, the sheet has it all
    if (this.menuOpen()) return this.closeMenu();
    const r = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const width = 208;
    this.menuAt.set({ x: Math.round(Math.max(8, Math.min(innerWidth - width - 8, r.left + r.width / 2 - width / 2))), y: Math.round(innerHeight - r.top + 10) });
    this.menuOpen.set(true);
  }

  /** Phones: the bars open the Now Playing sheet at its top (again = close it). */
  private openSheet(): void {
    if (this.view.isFullOpen()) return this.player.closeNowPanel();
    this.player.openNowPanel();
    requestAnimationFrame(() => this.document.getElementById('youtubeBox')?.scrollTo({ top: 0 }));
  }

  protected closeMenu(): void {
    this.menuOpen.set(false);
  }

  protected openSleep(): void {
    this.menuOpen.set(false);
    this.sleep.openPicker();
  }
  protected readonly eq = inject(EqualizerService);
  protected openEqualizer(): void {
    this.menuOpen.set(false);
    this.eq.open();
  }

  protected pickTab(tab: NowTab): void {
    this.menuOpen.set(false);
    this.view.pick(tab);
  }

  protected outside(event: Event): void {
    if (this.menuOpen() && !(event.target as Element).closest?.('.App__now-menu, .App__now-menu-toggle')) this.menuOpen.set(false);
  }
  protected readonly repeatLabel = computed(() =>
    ({ off: 'Repeat off', all: 'Repeat all', one: 'Repeat one' })[this.ui.repeat()],
  );
  private readonly document = inject(DOCUMENT);
  private readonly host: HTMLElement = inject(ElementRef).nativeElement;
  private readonly zone = inject(NgZone);
  private resizeObserver: ResizeObserver | null = null;

  ngAfterViewInit(): void {
    // Phone layout places the video just above the player bar, so keep its height in a CSS variable
    // (was in player.js)
    this.resizeObserver = new ResizeObserver(() => {
      this.document.documentElement.style.setProperty('--player-bar-height', `${this.host.offsetHeight}px`);
    });
    this.resizeObserver.observe(this.host);

    this.progressBar();
    this.volume();
  }

  ngOnDestroy(): void {
    this.resizeObserver?.disconnect();
  }

  /** Lyrics / Queue buttons light up while their view is on screen (NowViewService.isOn). */
  protected fullOn(tab: NowTab): boolean {
    return this.view.isOn(tab);
  }

  /** The song page (desktop) or the expanded sheet (phones) is on screen. */
  protected songPageOn(): boolean {
    return this.view.isFullOpen();
  }

  // Clicking the song (cover / title / artist) opens the song details page, again = back (NowViewService).
  // The heart and the equalizer bars (the Now Playing menu) are not part of it.
  musicClick(event: MouseEvent): void {
    if ((event.target as Element).closest('.likeButton, .love, .boneBars')) return;
    this.view.toggleSongPage();
  }

  musicKey(event: Event): void {
    if (event.target !== event.currentTarget) return; // Enter / Space on the heart is the heart's
    event.preventDefault();
    this.view.toggleSongPage();
  }

  // Progress bar, time labels and seeking, for both the audio and YouTube players. (progressBar.js)
  private progressBar(): void {
    const q = <T extends HTMLElement>(id: string) => this.host.querySelector<T>(`#${id}`);
    const progressContainer = q('progress-container');
    const progressBar = q('progress-bar');
    const progressDot = q('progress-dot');
    const currentTimeLabel = q('current-time');
    const durationLabel = q('song-duration');

    let duration = 0;
    let dragging: number | null = null; // pointer id while the listener drags the dot
    let dragFraction = 0;
    const draw = (fraction: number, current: number) => {
      const percent = Math.max(0, Math.min(1, fraction)) * 100;
      // transform-free width/left on two tiny absolutely positioned boxes: cheap (no layout outside the bar)
      progressBar.style.width = `${percent}%`;
      progressDot.style.left = `${percent}%`;
      currentTimeLabel.textContent = formatTime(current);
      progressContainer.setAttribute('aria-valuenow', String(Math.round(percent)));
      progressContainer.setAttribute('aria-valuetext', `${formatTime(current)} of ${formatTime(duration)}`);
    };

    this.player.onTimeUpdate(({ current, duration: d }) => {
      duration = d || 0;
      durationLabel.textContent = formatTime(duration);
      if (dragging !== null) return; // the dot follows the finger, not the song, until it is let go
      draw(duration ? current / duration : 0, current);
    });

    // Seek by clicking or DRAGGING (mouse, touch, pen): the dot and the time follow the pointer, the song jumps
    // once on release (seeking on every move would make the audio stutter and refetch).
    const fractionAt = (clientX: number) => {
      const rect = progressContainer.getBoundingClientRect();
      return rect.width ? Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)) : 0;
    };
    const move = (e: PointerEvent) => {
      if (e.pointerId !== dragging) return;
      dragFraction = fractionAt(e.clientX);
      draw(dragFraction, dragFraction * duration);
    };
    const end = (e: PointerEvent, commit: boolean) => {
      if (e.pointerId !== dragging) return;
      dragging = null;
      progressContainer.classList.remove('is-dragging');
      if (commit && duration) this.player.seek(dragFraction);
    };
    this.zone.runOutsideAngular(() => {
      progressContainer.addEventListener('pointerdown', (e) => {
        if (e.button !== 0 || !duration) return;
        e.preventDefault(); // no text selection / page scroll while dragging
        dragging = e.pointerId;
        progressContainer.setPointerCapture(e.pointerId); // keeps the drag even when the pointer leaves the bar
        progressContainer.classList.add('is-dragging');
        move(e);
      });
      progressContainer.addEventListener('pointermove', move);
      progressContainer.addEventListener('pointerup', (e) => end(e, true));
      progressContainer.addEventListener('pointercancel', (e) => end(e, false));
      progressContainer.addEventListener('lostpointercapture', (e) => end(e, true));
      // Keyboard: ← / → 5 s, Home / End
      progressContainer.addEventListener('keydown', (e) => {
        if (!duration) return;
        const now = this.player.getPlaybackTime().time;
        const to = { ArrowLeft: now - 5, ArrowRight: now + 5, ArrowDown: now - 5, ArrowUp: now + 5, Home: 0, End: duration - 1 }[e.key];
        if (to === undefined) return;
        e.preventDefault();
        this.player.seekTo(Math.max(0, Math.min(duration - 0.5, to)));
      });
    });
  }

  // Volume slider + speaker icon. Clicking the icon mutes / restores the previous volume. (volume.js)
  private volume(): void {
    const volumeButton = this.host.querySelector<HTMLElement>('#volumeButton');
    const volumeToggle = volumeButton.closest('button');
    const volumeSlider = this.host.querySelector<HTMLInputElement>('#volumeSlider');
    let lastVolume = 1;

    const apply = (value: number) => {
      this.player.setVolume(value);
      volumeSlider.value = String(value);
      volumeSlider.style.setProperty('--fill', `${value * 100}%`);
      const icon = value === 0 ? 'fa-volume-xmark' : value < 0.5 ? 'fa-volume-low' : 'fa-volume-high';
      volumeButton.className = `fa-solid ${icon}`;
      volumeToggle.setAttribute('aria-label', value === 0 ? 'Unmute' : 'Mute');
      volumeToggle.title = value === 0 ? 'Unmute' : 'Mute';
    };

    apply(1);

    volumeToggle.addEventListener('click', () => {
      const current = Number(volumeSlider.value);
      if (current > 0) {
        lastVolume = current;
        apply(0);
      } else {
        apply(lastVolume || 1);
      }
    });

    volumeSlider.addEventListener('input', (event) => {
      apply(Number((event.target as HTMLInputElement).value));
    });
  }
}

// Format seconds as M:SS
const formatTime = (time: number) => {
  if (!Number.isFinite(time)) time = 0;
  const minutes = Math.floor(time / 60);
  const seconds = Math.floor(time % 60);
  return `${minutes}:${seconds < 10 ? '0' : ''}${seconds}`;
};
