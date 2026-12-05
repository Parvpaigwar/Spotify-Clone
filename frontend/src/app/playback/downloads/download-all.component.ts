import { Component, computed, inject, input } from '@angular/core';
import { SongData } from '../../core/models';
import { DownloadsService, dlKey } from './downloads.service';

// "Download" for a whole list (playlist / album / Liked Songs pages): queues every song not downloaded yet,
// then shows how far it got ("12 of 30") and finally "Downloaded". The website opens the "in the app" sheet.
@Component({
  selector: 'button[app-download-all]',
  host: {
    type: 'button',
    class: 'ytm-pill dl-all',
    '[class.is-on]': 'allDone()',
    '[attr.data-dl-all]': "allDone() ? 'done' : busy() ? 'busy' : 'none'",
    '[attr.aria-label]': 'label()',
    '[attr.title]': 'label()',
    '(click)': 'tap($event)',
  },
  template: `@if (allDone()) {<i class="fa-solid fa-circle-check" aria-hidden="true"></i> Downloaded}
    @else if (busy()) {<i class="fa-solid fa-circle-notch fa-spin" aria-hidden="true"></i> {{ done() }} of {{ keys().length }}}
    @else {<i class="fa-regular fa-circle-down" aria-hidden="true"></i> Download}`,
})
export class DownloadAllComponent {
  private readonly dl = inject(DownloadsService);
  readonly songs = input.required<SongData[]>();

  protected readonly keys = computed(() => [...new Set(this.songs().map(dlKey).filter(Boolean) as string[])]);
  protected readonly done = computed(() => {
    const ids = this.dl.doneIds();
    return this.keys().filter((k) => ids.has(k)).length;
  });
  protected readonly allDone = computed(() => this.dl.available && this.keys().length > 0 && this.done() === this.keys().length);
  protected readonly busy = computed(() => {
    const q = new Set(this.dl.queue().map((s) => s.id));
    return this.keys().some((k) => q.has(k));
  });
  protected readonly label = computed(() =>
    this.allDone() ? 'Every song here is downloaded' : this.busy() ? `Downloading: ${this.done()} of ${this.keys().length}` : 'Download every song for offline',
  );

  protected tap(event: Event): void {
    event.stopPropagation();
    if (this.allDone()) return void this.dl.open();
    this.dl.downloadMany(this.songs());
  }
}
