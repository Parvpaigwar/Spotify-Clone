import { Component } from '@angular/core';

// Port of boneLounge.js.
// "The Bone Lounge": every skeleton-listening-to-music picture (public/theme/pins) drifting past in a loop.
// Pure decoration; the list is drawn twice so the CSS loop has no gap.
const PINS = [
  'sunglasses-headphones', 'vinyl-hands', 'dancing', 'coffee-headphones', 'moon-guitar', 'orange-headphones',
  'headphones-rock', 'candle-turntable', 'flower-headphones', 'red-earphones', 'vinyl-skull',
  'real-headphones', 'dancing-earbuds', 'hooded-headphones', 'red-headphones', 'ribcage-guitar', 'headache-headphones',
  'flower-guitar', 'gold-headphones', 'vinyl-painting', 'hoodie-coffee',
];

// Host = <div id="loungeTrack" class="App__lounge-track">
@Component({
  selector: 'div[app-bone-lounge]',
  host: { id: 'loungeTrack', class: 'App__lounge-track' },
  template: `@for (copy of copies; track copy) {@for (name of pins; track name) {<img [src]="'/theme/pins/' + name + '.webp'" alt="" decoding="async" [attr.aria-hidden]="copy ? 'true' : null" />}}`,
})
export class BoneLoungeComponent {
  readonly copies = [0, 1];
  readonly pins = PINS;
}
