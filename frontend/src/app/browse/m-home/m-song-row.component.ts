import { Component, computed, inject, input, output, signal } from '@angular/core';
import { SongData } from '../../core/models';
import { FALLBACK_IMAGE, coverAt } from '../../core/media';
import { PlayQueueService } from '../../core/play-queue.service';
import { StorageService } from '../../core/storage.service';
import { PlaySongService } from '../../playback/play-song.service';
import { SongCardsState } from '../song-card.component';

// Phones (≤768px) only: one compact song row of the home "list carousel" (columns of 4 rows, swiped sideways),
// the phone twin of SongCardComponent. Same host class + data-song-id as a card, so "next song" (up-next.service:
// cards on the page, the row's header for the scene) treats it exactly like one. Tap = play (like a card);
// ⋮ = the row menu (Play next / Save to playlist / Like), opened by the phone home (m-home.component.ts).
@Component({
  selector: 'div[app-m-song]',
  host: {
    class: 'App__section-grid-item m-song',
    '[class.is-queued]': 'queued()',
    '[attr.data-song-id]': 'songId()',
    role: 'button',
    tabindex: '0',
    '(click)': 'play()',
    '(keydown.enter)': 'play()',
    '(contextmenu)': 'openMenu($event)',
  },
  template: `<img class="m-song-cover" [src]="imageSrc()" alt="" loading="lazy" decoding="async" width="56" height="56" (error)="broken.set(true)" /><span class="m-song-text"><span class="m-song-title">{{ song().name }}</span><span class="m-song-sub">@if (queued()) {<i class="fa-solid fa-list m-queued" title="In Play next" aria-label="In Play next"></i>}@if (song().badge && song().badge !== 'Full song') {<span class="m-song-badge">{{ song().badge }}</span>}{{ song().singer }}@if (length()) {<span class="m-dot" aria-hidden="true"> • </span>{{ length() }}}</span></span><button type="button" class="m-more" [attr.aria-label]="'More for ' + song().name" aria-haspopup="menu" (click)="openMenu($event)"><i class="fa-solid fa-ellipsis-vertical" aria-hidden="true"></i></button>`,
})
export class MSongRowComponent {
  private readonly state = inject(SongCardsState);
  private readonly queue = inject(PlayQueueService);
  private readonly storage = inject(StorageService);
  private readonly playSongService = inject(PlaySongService);

  readonly song = input.required<SongData>();
  /** ⋮ (or a long press / right-click): the phone home opens its menu at the button. */
  readonly menu = output<{ song: SongData; anchor: HTMLElement }>();

  readonly songId = computed(() => String(this.song().id));
  protected readonly broken = signal(false);
  protected readonly imageSrc = computed(() => (this.broken() ? FALLBACK_IMAGE : coverAt(this.song().image, 160)));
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
