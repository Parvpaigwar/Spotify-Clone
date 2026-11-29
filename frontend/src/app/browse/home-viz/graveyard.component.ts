import { Component, input } from '@angular/core';
import { SongData } from '../../core/models';
import { VizBase } from './viz-base';

// The graveyard (home; phone + desktop; only when there is listening history): songs played before but not lately
// (home-viz.service.ts graveSongs), each a headstone in a quiet night scene: moon, two slow mist bands, ground line.
// All drawn in CSS (gradients + border-radius, no images but the covers), the mist is two transform loops that run
// only on screen. Tap a stone = play it ("raise it"); ⋮ / long press = song menu. Stones are NOT autoplay markers
// (no .App__section-grid-item): these songs come from history, autoplay keeps following the rows.
@Component({
  selector: 'section[app-graveyard]',
  host: { class: 'App__section hv-grave', 'aria-label': 'Gone quiet' },
  template: `
    <div class="App__section-header hv-grave-head">
      <img class="hv-grave-avatar" src="/theme/pins/candle-turntable.webp" alt="" aria-hidden="true" />
      <span class="hv-grave-titles"><span class="hv-overline">Gone quiet</span><h2>Back from the grave</h2></span>
    </div>
    <div class="hv-grave-scene">
      <span class="hv-grave-moon" aria-hidden="true"></span>
      <p class="hv-grave-note">Songs you stopped playing. Tap one to raise it.</p>
      <span class="hv-grave-mist hv-grave-mist--back" aria-hidden="true"></span>
      <div class="hv-grave-row" role="list">
        @for (s of songs(); track s.id; let i = $index) {
          <div class="hv-stone" role="listitem" [class.is-now]="nowId() === '' + s.id" [style.--i]="i">
            <button type="button" class="hv-stone-face" [attr.aria-label]="'Play ' + s.name + ' by ' + s.singer" (click)="play(s)" (contextmenu)="openMenu($event, s)">
              <span class="hv-stone-photo"><img [src]="img(s.image)" alt="" loading="lazy" decoding="async" width="56" height="56" /></span>
              <span class="hv-stone-title">{{ s.name }}</span>
              <span class="hv-stone-sub">{{ s.singer }}</span>
            </button>
            <button type="button" class="m-more hv-stone-more" [attr.aria-label]="'More for ' + s.name" aria-haspopup="menu" (click)="openMenu($event, s)"><i class="fa-solid fa-ellipsis" aria-hidden="true"></i></button>
          </div>
        }
      </div>
      <span class="hv-grave-mist hv-grave-mist--front" aria-hidden="true"></span>
      <span class="hv-grave-ground" aria-hidden="true"></span>
    </div>
  `,
})
export class GraveyardComponent extends VizBase {
  readonly songs = input.required<SongData[]>();
}
