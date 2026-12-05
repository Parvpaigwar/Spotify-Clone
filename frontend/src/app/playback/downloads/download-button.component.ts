import { Component, computed, inject, input, signal } from '@angular/core';
import { SongData, StoredSong } from '../../core/models';
import { DownloadsService } from './downloads.service';

// The Download button of one song (Now Playing song page / phone page, anywhere a single icon fits):
// not downloaded (arrow) → queued (dashed ring) → downloading (progress ring) → downloaded (check). A tap on a
// downloaded song asks inline first ("Remove?", 3 s), the second tap removes it; a tap while queued /
// downloading cancels. The website opens the "Downloads live in the app" sheet (DownloadsService.download).
@Component({
  selector: 'button[app-download-button]',
  host: {
    type: 'button',
    class: 'dl-btn',
    '[class.is-done]': "st()?.status === 'done'",
    '[class.is-busy]': "st()?.status === 'queued' || st()?.status === 'downloading'",
    '[class.is-confirm]': 'confirming()',
    '[class.is-error]': "st()?.status === 'error'",
    '[class.is-na]': '!dl.canDownload(song())',
    '[attr.data-dl]': "st()?.status || 'none'",
    '[attr.aria-label]': 'label()',
    '[attr.title]': 'label()',
    '(click)': 'tap($event)',
  },
  template: `@switch (st()?.status) {
      @case ('done') {
        @if (confirming()) {<span class="dl-confirm">Remove?</span>} @else {<i class="fa-solid fa-circle-check" aria-hidden="true"></i>}
      }
      @case ('queued') {<svg class="dl-ring dl-ring--wait" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9.5" /></svg><i class="fa-solid fa-arrow-down dl-ring-icon" aria-hidden="true"></i>}
      @case ('downloading') {
        <svg class="dl-ring" viewBox="0 0 24 24" aria-hidden="true"><circle class="dl-ring-track" cx="12" cy="12" r="9.5" /><circle class="dl-ring-fill" cx="12" cy="12" r="9.5" [style.stroke-dashoffset]="dash()" /></svg>
        <i class="fa-solid fa-stop dl-ring-icon dl-ring-stop" aria-hidden="true"></i>
      }
      @default {<i class="fa-regular fa-circle-down" aria-hidden="true"></i>}
    }`,
})
export class DownloadButtonComponent {
  protected readonly dl = inject(DownloadsService);
  readonly song = input.required<SongData | StoredSong | null | undefined>();

  protected readonly st = computed(() => this.dl.state(this.song()));
  protected readonly confirming = signal(false);
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** stroke-dashoffset of the progress ring (circumference 2π·9.5 ≈ 59.7) */
  protected readonly dash = computed(() => 59.7 * (1 - Math.max(0.03, this.st()?.progress || 0)));
  protected readonly label = computed(() => {
    const st = this.st();
    switch (st?.status) {
      case 'done': return this.confirming() ? 'Tap again to remove the download' : 'Downloaded · tap to remove';
      case 'queued': return 'Waiting to download · tap to cancel';
      case 'downloading': return `Downloading ${Math.round((st.progress || 0) * 100)}% · tap to cancel`;
      case 'error': return 'Download failed · tap to try again';
      default: return 'Download';
    }
  });

  protected tap(event: Event): void {
    event.stopPropagation();
    const song = this.song();
    if (!song) return;
    if (this.st()?.status === 'done' && !this.confirming()) {
      this.confirming.set(true);
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.confirming.set(false), 3000);
      return;
    }
    clearTimeout(this.timer);
    this.confirming.set(false);
    if (this.st()?.status === 'error') return this.dl.download(song);
    this.dl.toggle(song);
  }
}
