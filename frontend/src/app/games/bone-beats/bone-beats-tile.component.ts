import { Component, inject } from '@angular/core';
import { BoneBeatsService } from './bone-beats.service';

/** The one Home entry to Bone Beats (desktop home + phone home), in the Browse banner's style. */
@Component({
  selector: 'section[app-bone-beats-tile]',
  host: { class: 'App__section bb-tile-wrap' },
  template: `<button type="button" class="bb-tile" (click)="game.open()">
    <span class="bb-tile-ring" aria-hidden="true"><i></i><i></i><i></i></span>
    <span class="bb-tile-text">
      <span class="bb-tile-over">Rhythm game</span>
      <span class="bb-tile-title">Bone Beats</span>
      <span class="bb-tile-sub">Catch the comets on the beat of what's playing</span>
    </span>
    <img class="bb-tile-art" src="/theme/browse/party.webp" alt="" aria-hidden="true" loading="lazy" />
    <span class="bb-tile-go" aria-hidden="true"><i class="fa-solid fa-play"></i></span>
  </button>`,
})
export class BoneBeatsTileComponent {
  protected readonly game = inject(BoneBeatsService);
}
