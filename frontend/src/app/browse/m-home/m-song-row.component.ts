import { Component, computed, inject, input, output, signal } from '@angular/core';
import { SongData } from '../../core/models';
import { FALLBACK_IMAGE, imageUrl } from '../../core/media';
import { PlayQueueService } from '../../core/play-queue.service';
import { StorageService } from '../../core/storage.service';
import { PlaySongService } from '../../playback/play-song.service';
import { SongCardsState } from '../song-card.component';
import { UiStateService } from '../../core/ui-state.service';

// Phones (≤768px) only: one song of the phone home, drawn as a vertebra of the "ribcage" tracklist (look 'rib')
// or as a cassette on the tape shelf (look 'tape'). The phone twin of SongCardComponent. Same host class + data-song-id as a card, so "next song" (up-next.service:
// cards on the page, the row's header for the scene) treats it exactly like one. Tap = play (like a card);
// ⋮ = the row menu (Play next / Save to playlist / Like), opened by the phone home (m-home.component.ts).
@Component({
  selector: 'div[app-m-song]',
  host: {
    class: 'App__section-grid-item m-song',
    '[class.m-song--rib]': "look() === 'rib'",
    '[class.m-song--tape]': "look() === 'tape'",
    '[class.is-queued]': 'queued()',
    '[class.is-current]': 'current()',
    '[attr.data-song-id]': 'songId()',
    role: 'button',
    tabindex: '0',
    '(click)': 'play()',
    '(keydown.enter)': 'play()',
    '(contextmenu)': 'openMenu($event)',
  },
  template: `<span class="m-vertebra" aria-hidden="true">{{ number() }}</span><span class="m-song-art"><img class="m-song-cover" [src]="imageSrc()" alt="" loading="lazy" (error)="broken.set(true)" /><span class="m-reels" aria-hidden="true"><i></i><i></i></span></span><span class="m-song-text"><span class="m-song-title">{{ song().name }}</span><span class="m-song-sub">@if (queued()) {<i class="fa-solid fa-list m-queued" title="In Play next" aria-label="In Play next"></i>}@if (song().badge && song().badge !== 'Full song') {<span class="m-song-badge">{{ song().badge }}</span>}{{ song().singer }}@if (length()) {<span class="m-dot" aria-hidden="true"> • </span>{{ length() }}}</span></span><button type="button" class="m-more" [attr.aria-label]="'More for ' + song().name" aria-haspopup="menu" (click)="openMenu($event)"><i class="fa-solid fa-ellipsis-vertical" aria-hidden="true"></i></button>`,
})
export class MSongRowComponent {
  private readonly state = inject(SongCardsState);
  private readonly queue = inject(PlayQueueService);
  private readonly storage = inject(StorageService);
  private readonly playSongService = inject(PlaySongService);
  private readonly ui = inject(UiStateService);

  readonly song = input.required<SongData>();
  /** 'rib' = a numbered vertebra on the ribcage tracklist; 'tape' = a cassette on the tape shelf. */
  readonly look = input<'rib' | 'tape'>('rib');
  /** Position in its row (0-based), shown on the vertebra. */
  readonly index = input(0);
  protected readonly number = computed(() => String(this.index() + 1).padStart(2, '0'));
  /** The song in the player right now (its vertebra glows, its tape reels turn). */
  protected readonly current = computed(() => {
    const now = this.ui.nowSong();
    return !!now && String(now.id) === this.songId();
  });
  /** ⋮ (or a long press / right-click): the phone home opens its menu at the button. */
  readonly menu = output<{ song: SongData; anchor: HTMLElement }>();

  readonly songId = computed(() => String(this.song().id));
  protected readonly broken = signal(false);
  protected readonly imageSrc = computed(() => (this.broken() ? FALLBACK_IMAGE : imageUrl(this.song().image)));
  protected readonly queued = computed(() => {
    this.state.upNextVersion();
    return this.queue.isInUpNext(this.song().id);
  });
  protected readonly length = computed(() => {
    const s = Math.round(Number(this.song().duration) || 0);
    return s > 0 ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` : '';
  });

  protected openMenu(event: Event): void {
    event.preventDefault();
    event.stopPropagation(); // don't play the song
    const el = event.currentTarget as HTMLElement;
    this.menu.emit({ song: this.song(), anchor: el.classList.contains('m-more') ? el : el.querySelector<HTMLElement>('.m-more') || el });
  }

  // Same as a card: picking a song by hand ends any playlist queue
  play(): void {
    const song = this.song();
    this.queue.clearQueue();
    this.storage.saveSong(song);
    this.playSongService.playSong(song.id);
  }
}
