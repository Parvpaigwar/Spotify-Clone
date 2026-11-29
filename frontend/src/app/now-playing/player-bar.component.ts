import { AfterViewInit, Component, DOCUMENT, ElementRef, OnDestroy, ViewEncapsulation, computed, inject, signal } from '@angular/core';
import { UiStateService } from '../core/ui-state.service';
import { NavigationService } from '../playback/navigation.service';
import { PlayerService } from '../playback/player.service';
import { LikeService } from './like.service';
import { MarqueeDirective } from './marquee.directive';
import { RideLaneComponent } from './ride-lane.component';
import { DevicePickerComponent } from './device-picker.component';
import { NowViewService, NowTab } from './now-view.service';
import { PlaybackModeService } from '../playback/playback-mode.service';

// ===== Bottom: player bar ===== (old index.html player bar + progressBar.js + volume.js + its main.js wiring)
@Component({
  selector: 'footer[app-player-bar]',
  imports: [RideLaneComponent, MarqueeDirective, DevicePickerComponent],
  encapsulation: ViewEncapsulation.None,
  host: { id: 'playingBar', class: 'App__now-playing-bar' },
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
    <span class="boneBars" aria-hidden="true"><i></i><i></i><i></i><i></i></span>
    <div class="love">
      <button class="likeButton" aria-label="Add to Liked Songs" title="Add to Liked Songs" (click)="like.likeButton()">
        <i id="likeButton" class="fa-solid fa-heart"></i>
      </button>
    </div>
  </div>

  <div class="playback">
    <div class="upper">
      <button class="shuffleButton" [class.is-on]="ui.shuffle()" [attr.aria-pressed]="ui.shuffle()" [attr.aria-label]="ui.shuffle() ? 'Shuffle: on' : 'Shuffle: off'" [title]="ui.shuffle() ? 'Shuffle: on' : 'Shuffle'" (click)="modes.toggleShuffle()"><i class="fa-solid fa-shuffle"></i></button>
      <button class="backwardButton" aria-label="Previous" title="Previous" (click)="navigation.backwardButton()"><i class="fa-solid fa-backward-step"></i></button>
      <button class="pauseButton" aria-label="Play / pause" title="Play / pause" (click)="navigation.pauseButton()"><i id="runPauseButton" [attr.class]="ui.isPlaying() ? 'fa-solid fa-pause' : 'fa-solid fa-play'"></i></button>
      <button class="forwardButton" aria-label="Next" title="Next" (click)="navigation.nextFromUser()"><i class="fa-solid fa-forward-step"></i></button>
      <button class="repeatButton" [class.is-on]="ui.repeat() !== 'off'" [attr.data-repeat]="ui.repeat()" [attr.aria-label]="repeatLabel()" [title]="repeatLabel()" (click)="modes.cycleRepeat()"><i class="fa-solid fa-repeat"></i>@if (ui.repeat() === 'one') {<span class="repeatOne" aria-hidden="true">1</span>}</button>
    </div>
    <div id="player">
      <audio id="audioPlayer"></audio>
      <div id="song-info">
        <span id="current-time">0:00</span>
        <div id="progress-container">
          <div id="progress-bar"></div>
          <div id="progress-dot"></div>
        </div>
        <span id="song-duration">0:00</span>
      </div>
    </div>
  </div>

  <div class="control">
    <div class="images">
      <button class="extra" id="nowPanelToggle" [class.is-on]="!ui.panelHidden()" aria-label="Now playing view" title="Now playing view" (click)="player.toggleNowPanel()"><i class="fa-regular fa-square-caret-right"></i></button>
      <button class="extra App__lyrics-button" [class.is-on]="fullOn('lyrics')" [attr.aria-pressed]="fullOn('lyrics')" aria-label="Lyrics" title="Lyrics" (click)="view.toggleTab('lyrics')"><i class="fa-solid fa-microphone"></i></button>
      <button class="extra App__queue-button" [class.is-on]="fullOn('queue')" [attr.aria-pressed]="fullOn('queue')" aria-label="Queue" title="Queue" (click)="view.toggleTab('queue')"><i class="fa-solid fa-list"></i></button>
      <button class="extra App__device-button" [class.is-on]="devicesOpen()" [attr.aria-expanded]="devicesOpen()" aria-label="Connect to a device" title="Connect to a device" (click)="devicesOpen.set(!devicesOpen())"><i class="fa-solid fa-display"></i></button>
      @if (devicesOpen()) {<div app-device-picker (closed)="devicesOpen.set(false)"></div>}
      <button class="volumeToggle" aria-label="Mute" title="Mute"><i id="volumeButton" class="fa-solid fa-volume-high"></i></button>
      <input type="range" id="volumeSlider" min="0" max="1" step="0.01" value="1" aria-label="Volume" />
    </div>
  </div>
</div>`,
})
export class PlayerBarComponent implements AfterViewInit, OnDestroy {
  protected readonly ui = inject(UiStateService);
  protected readonly navigation = inject(NavigationService);
  protected readonly player = inject(PlayerService);
  protected readonly like = inject(LikeService);
  protected readonly modes = inject(PlaybackModeService);
  protected readonly view = inject(NowViewService);
  /** "Connect to a device" pop-over */
  protected readonly devicesOpen = signal(false);
  protected readonly repeatLabel = computed(() =>
    ({ off: 'Repeat: off', all: 'Repeat: all', one: 'Repeat: this song' })[this.ui.repeat()],
  );
  private readonly document = inject(DOCUMENT);
  private readonly host: HTMLElement = inject(ElementRef).nativeElement;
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
  // The heart and the equalizer bars are not part of it.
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

    this.player.onTimeUpdate(({ current, duration }) => {
      currentTimeLabel.textContent = formatTime(current);
      durationLabel.textContent = formatTime(duration);
      const progressPercent = duration ? (current / duration) * 100 : 0;
      progressBar.style.width = `${progressPercent}%`;
      progressDot.style.left = `${progressPercent}%`;
    });

    // Seek: jump to where the user clicked on the bar
    progressContainer.addEventListener('click', (e) => {
      const rect = progressContainer.getBoundingClientRect();
      this.player.seek((e.clientX - rect.left) / rect.width);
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
