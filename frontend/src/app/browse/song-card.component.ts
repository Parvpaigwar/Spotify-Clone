import { Component, Injectable, computed, inject, input, output, signal } from '@angular/core';
import { SongData } from '../core/models';
import { FALLBACK_IMAGE, imageUrl } from '../core/media';
import { PlayQueueService } from '../core/play-queue.service';
import { StorageService } from '../core/storage.service';
import { PlaySongService } from '../playback/play-song.service';
import { ToastService } from '../ui/toast.service';
import { DownloadsService } from '../playback/downloads/downloads.service';
import { DownloadButtonComponent } from '../playback/downloads/download-button.component';
import { LibraryActionsService } from './library-actions.service';
import type { SongMenuRequest } from './home-viz/viz-base';

/**
 * Port of the module-level subscriptions in homeSongsCards.js: they ran once for the whole page.
 * Here they run once too and every card reads the resulting signals.
 */
@Injectable({ providedIn: 'root' })
export class SongCardsState {
  private readonly queue = inject(PlayQueueService);

  /** Bumped whenever the Play next list changes (old: onUpNextChange → update every card's .cardNext). */
  readonly upNextVersion = signal(0);

  constructor() {
    // Keep every card in sync (the same song can be in several rows / search results)
    this.queue.onUpNextChange(() => this.upNextVersion.update((n) => n + 1));
  }
}

// One song card, exactly what <template id="songTemplate"> + createSongCard (homeSongsCards.js) produced.
// The host element is the card itself: <div app-song-card class="App__section-grid-item" data-song-id="…">.
// `song` is { id, name, singer, image, song, badge?, videoId?, mood? }.
@Component({
  selector: 'div[app-song-card]',
  imports: [DownloadButtonComponent],
  host: {
    class: 'App__section-grid-item',
    '[attr.data-song-id]': 'songId()',
    '(click)': 'play()',
    '(contextmenu)': 'onContext($event)',
  },
  template: `<div class="featured-image"><img class="songImage" [src]="imageSrc()" [alt]="song().name" loading="lazy" decoding="async" (error)="onImageError()" /><span class="cardPlay" aria-hidden="true"><i class="fa-solid fa-play"></i></span><button type="button" class="cardNext" [class.is-queued]="queued()" [attr.aria-pressed]="queued() ? 'true' : 'false'" [title]="queued() ? 'Remove from Play next' : 'Play next'" [attr.aria-label]="queued() ? 'Remove ' + song().name + ' from Play next' : 'Play ' + song().name + ' next'" (click)="toggleNext($event)"><i class="fa-solid fa-list" aria-hidden="true"></i></button>@if (!download() && dl.isDownloaded(song())) {<span class="cardDlBadge" title="Downloaded" aria-label="Downloaded"><i class="fa-solid fa-circle-arrow-down" aria-hidden="true"></i></span>}</div><h3 class="songName">{{ song().name }}</h3><span class="songSinger">{{ song().singer }}</span>@if (song().badge) {<span class="songBadge">{{ song().badge }}</span>}@if (download() && dl.canDownload(song())) {<button app-download-button class="cardDl" [song]="song()"></button>}@if (actionsRow()) {<button type="button" class="cardAdd" [attr.aria-label]="'Save ' + song().name + ' to a playlist'" title="Save to playlist" (click)="addToPlaylist($event)"><i class="fa-solid fa-plus" aria-hidden="true"></i></button><button type="button" class="cardMore" aria-haspopup="menu" [attr.aria-label]="'More for ' + song().name" title="More" (click)="openMenu($event)"><i class="fa-solid fa-ellipsis-vertical" aria-hidden="true"></i></button>}`,
})
export class SongCardComponent {
  private readonly state = inject(SongCardsState);
  private readonly queue = inject(PlayQueueService);
  private readonly storage = inject(StorageService);
  private readonly playSongService = inject(PlaySongService);
  private readonly toast = inject(ToastService);

  readonly song = input.required<SongData>();
  /** a Download button on the cover (search results) */
  readonly download = input(false);
  protected readonly dl = inject(DownloadsService);
  /** list rows (search results): a "Save to playlist" (+) button + a ⋮ button (Play next, Like, Download…, via
   *  the page's SongMenuComponent → `menu` output). Long-press / right-click opens the ⋮ menu too. */
  readonly actionsRow = input(false);
  readonly menu = output<SongMenuRequest>();
  private readonly library = inject(LibraryActionsService);

  readonly songId = computed(() => String(this.song().id));
  private readonly brokenImage = signal(false);
  readonly imageSrc = computed(() => (this.brokenImage() ? FALLBACK_IMAGE : imageUrl(this.song().image)));

  // Play next button look: queued = accent icon, always visible, "Remove from Play next"
  readonly queued = computed(() => {
    this.state.upNextVersion();
    return this.queue.isInUpNext(this.song().id);
  });

  // Broken cover link (happens with some search results): show a placeholder instead (once)
  onImageError(): void {
    this.brokenImage.set(true);
  }

  // "Play next": the round button on the cover, or right-click on the card. Again = take it out.
  toggleNext(event: Event): void {
    event.preventDefault();
    event.stopPropagation(); // don't play the card now
    const song = this.song();
    if (this.queue.isInUpNext(song.id)) {
      this.queue.removeFromUpNext(song.id);
      this.toast.showToast('removedFromNext', song.name);
      return;
    }
    this.storage.saveSong(song); // so playSong can find it later
    this.queue.playNext(song.id);
    this.toast.showToast('playNext', song.name);
  }

  onContext(event: Event): void {
    if (!this.actionsRow()) return this.toggleNext(event);
    event.preventDefault();
    event.stopPropagation();
    const anchor = (event.currentTarget as HTMLElement)?.querySelector<HTMLElement>('.cardMore') ?? (event.currentTarget as HTMLElement);
    this.menu.emit({ song: this.song(), anchor });
  }

  addToPlaylist(event: Event): void {
    event.stopPropagation(); // don't play the card
    this.library.openPicker(event, [this.song()]);
  }

  openMenu(event: Event): void {
    event.stopPropagation();
    this.menu.emit({ song: this.song(), anchor: event.currentTarget as HTMLElement });
  }

  play(): void {
    const song = this.song();
    this.queue.clearQueue(); // picking a song by hand ends any playlist queue
    this.storage.saveSong(song);
    this.playSongService.playSong(song.id);
  }
}
