import { Component, computed, input, signal } from '@angular/core';
import { SongData } from '../../core/models';
import { VizBase } from './viz-base';

const BARS = 10;

// Bone chart (home, one song row; phone + desktop): the row's top 10 as an equalizer, one bar per song, the bar's
// height = its place in the row (the catalog's / search's own ranking, #1 tallest). Each bar is a stack of bone
// segments with the cover riding on top; the bars rise once when the chart first comes on screen (transform only)
// and the playing song's bar keeps bouncing like a level meter (only while on screen). Tap a bar = play it;
// hover / focus (desktop) or a tap picks it for the caption (▶ + ⋮). Bars are song cards for autoplay.
@Component({
  selector: 'div[app-bone-chart]',
  host: { class: 'songRow hv-chart' },
  template: `
    <ol class="hv-chart-bars" [attr.aria-label]="'Top ' + top().length">
      @for (s of top(); track s.id; let i = $index) {
        <li class="App__section-grid-item hv-bar" [attr.data-song-id]="s.id" [class.is-pick]="pick() === i" [class.is-now]="nowId() === '' + s.id"
          [style.--h]="height(i)" [style.--i]="i" role="button" tabindex="0" [attr.aria-label]="'#' + (i + 1) + ' ' + s.name + ' by ' + s.singer"
          (click)="tap(i, s)" (keydown.enter)="tap(i, s)" (mouseenter)="pick.set(i)" (focus)="pick.set(i)" (contextmenu)="openMenu($event, s)">
          <span class="hv-bar-stage">
            <span class="hv-bar-fill"></span>
            <span class="hv-bar-cap"><img [src]="imgAt(s.image, 144)" alt="" loading="lazy" decoding="async" width="48" height="48" /></span>
          </span>
          <span class="hv-bar-rank">{{ i + 1 }}</span>
        </li>
      }
    </ol>
    @if (current(); as c) {
      <div class="hv-caption">
        <span class="hv-caption-rank" aria-hidden="true">#{{ pick() + 1 }}</span>
        <span class="hv-caption-text"><span class="hv-caption-title">{{ c.name }}</span><span class="hv-caption-sub">{{ c.singer }}</span></span>
        <button type="button" class="hv-caption-play" [attr.aria-label]="'Play ' + c.name" (click)="play(c)"><i class="fa-solid fa-play" aria-hidden="true"></i></button>
        <button type="button" class="m-more hv-more" [attr.aria-label]="'More for ' + c.name" aria-haspopup="menu" (click)="openMenu($event, c)"><i class="fa-solid fa-ellipsis-vertical" aria-hidden="true"></i></button>
      </div>
    }
  `,
})
export class BoneChartComponent extends VizBase {
  readonly songs = input.required<SongData[]>();
  protected readonly top = computed(() => this.songs().slice(0, BARS));
  protected readonly pick = signal(0);
  protected readonly current = computed(() => this.top()[this.pick()] || this.top()[0] || null);

  /** #1 = full height, the last one about a third, evenly in between. */
  protected height(i: number): number {
    const n = Math.max(2, this.top().length);
    return +(1 - (i / (n - 1)) * 0.62).toFixed(3);
  }

  protected tap(i: number, song: SongData): void {
    this.pick.set(i);
    this.play(song);
  }
}
