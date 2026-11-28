import { Component, computed, inject, input, signal } from '@angular/core';
import { FALLBACK_IMAGE } from '../core/media';
import { YtCollection, bestThumb } from '../core/ytmusic';
import { ViewService } from './view.service';

// An album / playlist / artist from YouTube Music, as a card in the same grid as the song cards
// (.App__section-grid-item). Artists get a round picture. Click = open its page.
@Component({
  selector: 'div[app-collection-card]',
  host: {
    class: 'App__section-grid-item ytm-collection',
    '[class.ytm-collection--artist]': "item().kind === 'artist'",
    '[attr.data-browse-id]': 'item().browseId',
    role: 'link',
    tabindex: '0',
    '(click)': 'open()',
    '(keydown.enter)': 'open()',
  },
  template: `<div class="featured-image"><img class="songImage" [src]="image()" [alt]="item().title" loading="lazy" (error)="broken.set(true)" /><span class="cardPlay" aria-hidden="true"><i class="fa-solid fa-arrow-right"></i></span></div><h3 class="songName">{{ item().title }}</h3><span class="songSinger">{{ item().subtitle || kindLabel() }}</span>`,
})
export class CollectionCardComponent {
  private readonly views = inject(ViewService);
  readonly item = input.required<YtCollection>();
  readonly broken = signal(false);
  readonly image = computed(() => (this.broken() ? FALLBACK_IMAGE : bestThumb(this.item().thumbnails, 400) || FALLBACK_IMAGE));
  readonly kindLabel = computed(() => ({ album: 'Album', playlist: 'Playlist', artist: 'Artist' })[this.item().kind]);

  open(): void {
    const c = this.item();
    this.views.open({ kind: c.kind, id: c.browseId, title: c.title });
  }
}
