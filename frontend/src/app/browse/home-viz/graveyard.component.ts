import { Component, DestroyRef, NgZone, afterNextRender, computed, inject, input, signal } from '@angular/core';
import { SongData } from '../../core/models';
import { LibraryActionsService } from '../library-actions.service';
import type { Graveyard, GraveStone } from './home-viz.service';
import { VizBase } from './viz-base';
import { stage } from '../../core/idle';

/** Headstone shapes, in the order they come along the yard (one per stone, repeating). */
const SHAPES = ['round', 'obelisk', 'cross', 'arch', 'broken', 'slab', 'round', 'cross', 'arch', 'obelisk', 'slab', 'broken'] as const;
/** Parallax: how fast each scenery layer moves with the yard's sideways scroll (1 = with the stones). */
const DEPTH: Record<string, number> = { trees: 0.18, 'fog-back': 0.32, fence: 0.5, 'fog-front': 0.7 };
const SHORT: Record<string, string> = { 'Lo-fi flips': 'Lo-fi flips', 'EDM & Dance': 'EDM & dance', 'Pop hits': 'Pop hits' };

// The graveyard "Back from the grave" (home; phone + desktop; home-viz.service.ts graveyard): old plays (songs played
// before but not lately) + the songs of three merged online rows, each a headstone in a night graveyard:
// moon with a halo, bare trees with crows, an iron fence, fog, grass and earth in two depths (the back row of stones
// is smaller and darker), scrolled sideways. Scenery = original SVGs in public/theme/graveyard (CREDITS.md) + CSS;
// covers are medallions set into weathered stone, title / artist carved (src/home-viz.css).
// Performance: the yard is a native horizontal scroller; the scenery layers outside it move slower (parallax) from
// one passive scroll listener outside Angular (rAF, transform only); fog / crow loops run only under .is-live.
// Tap a stone = play it ("raise it"); long-press / right-click / ⋮ (on hover or focus only) = song menu.
// Stones of the merged rows are autoplay markers (.App__section-grid-item[data-song-id]) and so are the hidden
// markers of the songs beyond the stone cap; old plays are not (autoplay keeps following the rows).
@Component({
  selector: 'section[app-graveyard]',
  host: { class: 'App__section hv-grave', 'aria-label': 'Back from the grave' },
  template: `
    <div class="App__section-header hv-grave-head">
      <img class="hv-grave-avatar" src="/theme/pins/candle-turntable.webp" alt="" aria-hidden="true" />
      <span class="hv-grave-titles"><span class="hv-overline">Gone quiet · Lo-fi · EDM · Pop</span><h2>Back from the grave</h2></span>
      <button type="button" class="hv-grave-playall" (click)="playAll()" [disabled]="actions.isStarting('Back from the grave')" [class.is-busy]="actions.isStarting('Back from the grave')" [attr.aria-busy]="actions.isStarting('Back from the grave')"><i [class]="actions.isStarting('Back from the grave') ? 'fa-solid fa-circle-notch fa-spin' : 'fa-solid fa-play'" aria-hidden="true"></i> Play all</button>
    </div>
    <div class="hv-grave-scene songRow">
      <span class="hv-g-moon" aria-hidden="true"></span>
      <div class="hv-g-layer hv-g-trees" data-layer="trees" aria-hidden="true"></div>
      <div class="hv-g-layer hv-g-fogwrap hv-g-fogwrap--back" data-layer="fog-back" aria-hidden="true"><span class="hv-g-fog"></span></div>
      <div class="hv-g-layer hv-g-fence" data-layer="fence" aria-hidden="true"></div>
      <div class="hv-g-crows" aria-hidden="true"><img src="/theme/graveyard/crow.svg" alt="" /><img src="/theme/graveyard/crow.svg" alt="" /></div>
      <div class="hv-g-yard" tabindex="-1">
        <div class="hv-g-plot" role="list" [style.--cols]="cols()">
          <span class="hv-g-earth hv-g-earth--back" aria-hidden="true"></span>
          <span class="hv-g-grass hv-g-grass--back" aria-hidden="true"></span>
          <span class="hv-g-mist" aria-hidden="true"></span>
          <span class="hv-g-earth hv-g-earth--front" aria-hidden="true"></span>
          @if (ready()) {
          @for (g of yard().stones; track g.song.id; let i = $index) {
            <div role="listitem" [class]="'hv-stone hv-stone--' + shape(i)" [class.is-back]="i % 2 === 1" [class.App__section-grid-item]="!!g.row"
              [attr.data-song-id]="g.row ? g.song.id : null" [class.is-now]="nowId() === '' + g.song.id" [style.--col]="col(i)">
              <button type="button" class="hv-stone-face" [attr.aria-label]="'Play ' + g.song.name + ' by ' + g.song.singer" (click)="tap(g.song, $event)"
                (contextmenu)="openMenu($event, g.song)" (pointerdown)="pressStart($event, g.song)">
                <span class="hv-stone-rock" aria-hidden="true"></span>
                <span class="hv-stone-medal"><img [src]="imgAt(g.song.image, 226)" alt="" loading="lazy" decoding="async" draggable="false" /></span>
                <span class="hv-stone-text">
                  <span class="hv-stone-title">{{ g.song.name }}</span>
                  <span class="hv-stone-sub">{{ g.song.singer }}</span>
                  <span class="hv-stone-epitaph">{{ epitaph(g) }}</span>
                </span>
              </button>
              <button type="button" class="hv-stone-more" [attr.aria-label]="'More for ' + g.song.name" aria-haspopup="menu" (click)="openMenu($event, g.song)"><i class="fa-solid fa-ellipsis-vertical" aria-hidden="true"></i></button>
            </div>
          }
          } @else {
            <!-- until the stones are prepared in the background (core/idle.ts stage): the merged rows' songs as
                 hidden autoplay markers, in stone order -->
            @for (g of yard().stones; track g.song.id) {@if (g.row) {<span class="App__section-grid-item hv-marker" [attr.data-song-id]="g.song.id" aria-hidden="true"></span>}}
          }
          <span class="hv-g-grass hv-g-grass--front" aria-hidden="true"></span>
        </div>
      </div>
      @for (s of yard().markers; track s.id) {<span class="App__section-grid-item hv-marker" [attr.data-song-id]="s.id" aria-hidden="true"></span>}
      <div class="hv-g-layer hv-g-fogwrap hv-g-fogwrap--front" data-layer="fog-front" aria-hidden="true"><span class="hv-g-fog"></span></div>
      <button type="button" class="hv-g-nav hv-g-nav--prev" aria-label="Back along the graveyard" (click)="page(-1)"><i class="fa-solid fa-chevron-left" aria-hidden="true"></i></button>
      <button type="button" class="hv-g-nav hv-g-nav--next" aria-label="Further into the graveyard" (click)="page(1)"><i class="fa-solid fa-chevron-right" aria-hidden="true"></i></button>
    </div>
    <p class="hv-grave-note">Songs you stopped playing, and some that never got their night. Tap a stone to raise it.</p>
  `,
})
export class GraveyardComponent extends VizBase {
  protected readonly actions = inject(LibraryActionsService);
  readonly yard = input.required<Graveyard>();
  protected readonly ready = signal(false);
  /** Stone columns: front and back stones take turns, a back one between two front ones. */
  protected readonly cols = computed(() => Math.ceil(this.yard().stones.length / 2));

  protected shape = (i: number) => SHAPES[i % SHAPES.length];
  protected col = (i: number) => Math.floor(i / 2);
  protected epitaph = (g: GraveStone) => (g.row ? SHORT[g.row] || g.row : 'Once yours');

  constructor() {
    super();
    const zone = inject(NgZone);
    const destroyRef = inject(DestroyRef);
    afterNextRender(() => {
      zone.runOutsideAngular(() => this.parallax(destroyRef));
      // Startup (2026-12-02): the graveyard sits far down the home; its stones (clip-path shapes, medals, carved
      // text) are built in the background after the first screen, one idle moment, never mid-scroll — ready long
      // before the listener scrolls there (the scene keeps its height meanwhile, so nothing jumps)
      stage(30, () => this.ready.set(true));
    });
  }

  protected tap(song: SongData, event?: Event): void {
    if (this.wasLongPress(event)) return;
    this.play(song);
  }

  /** Every stone + the hidden markers, in yard order. */
  protected playAll(): void {
    const songs = [...this.yard().stones.map((g) => g.song), ...this.yard().markers];
    if (songs.length) this.actions.playAll(songs, 0, 'Back from the grave');
  }

  /** ‹ › (desktop, mouse): most of a screen along the yard. */
  protected page(dir: number): void {
    const yard = this.host.nativeElement.querySelector<HTMLElement>('.hv-g-yard')!;
    yard.scrollBy({ left: dir * yard.clientWidth * 0.8, behavior: 'smooth' });
  }

  /** Scenery layers follow the yard's scroll slower than the stones; each is just wide enough for the whole trip. */
  private parallax(destroyRef: DestroyRef): void {
    const host = this.host.nativeElement;
    const scene = host.querySelector<HTMLElement>('.hv-grave-scene')!;
    const yard = host.querySelector<HTMLElement>('.hv-g-yard')!;
    const layers = [...host.querySelectorAll<HTMLElement>('[data-layer]')].map((el) => ({ el, k: DEPTH[el.dataset['layer']!] ?? 0.5 }));
    let frame = 0;
    const apply = () => {
      frame = 0;
      const x = yard.scrollLeft;
      for (const { el, k } of layers) el.style.transform = `translate3d(${(-x * k).toFixed(1)}px, 0, 0)`;
      const max = yard.scrollWidth - yard.clientWidth;
      scene.classList.toggle('is-at-start', x < 8);
      scene.classList.toggle('is-at-end', x > max - 8);
    };
    const size = () => {
      const range = Math.max(0, yard.scrollWidth - yard.clientWidth);
      for (const { el, k } of layers) el.style.width = `${Math.ceil(scene.clientWidth + range * k + 2)}px`;
      apply();
    };
    const onScroll = () => (frame ||= requestAnimationFrame(apply));
    yard.addEventListener('scroll', onScroll, { passive: true });
    const ro = new ResizeObserver(size);
    ro.observe(yard);
    ro.observe(host.querySelector('.hv-g-plot')!);
    // (no size() here: the observer's first report comes right after the next layout, without forcing one)
    destroyRef.onDestroy(() => {
      yard.removeEventListener('scroll', onScroll);
      ro.disconnect();
      cancelAnimationFrame(frame);
    });
  }
}
