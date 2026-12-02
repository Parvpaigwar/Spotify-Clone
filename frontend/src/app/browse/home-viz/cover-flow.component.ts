import { Component, DestroyRef, ElementRef, NgZone, afterNextRender, computed, inject, input, signal, viewChild } from '@angular/core';
import { SongData } from '../../core/models';
import { VizBase } from './viz-base';

// Cover flow (home, first song row; phone + desktop): the covers stand in a row and turn in depth as they pass the
// middle, like a record shelf seen from the front. Pure CSS: a scroll-snap row where each cover's 3D turn is a
// scroll-driven animation (`animation-timeline: view(inline)`, home-viz.css), so the browser runs it on the
// compositor while scrolling, no JS per frame. Browsers without scroll-driven animations get flat covers and the
// middle one lifted (.is-focus). The caption under the row names the middle song: ▶ plays it, ⋮ = song menu.
// Each cover is a song card for autoplay (.App__section-grid-item[data-song-id]); tap = play it and bring it to
// the middle. Host = the row's .songRow (up-next reads the row title from its parent section).
@Component({
  selector: 'div[app-cover-flow]',
  host: { class: 'songRow hv-flow' },
  template: `
    <div class="hv-flow-track" #track>
      @for (s of songs(); track s.id; let i = $index) {
        <div class="App__section-grid-item hv-flow-item" [attr.data-song-id]="s.id" [class.is-focus]="focus() === i" [class.is-now]="nowId() === '' + s.id"
          role="button" tabindex="0" [attr.aria-label]="'Play ' + s.name + ' by ' + s.singer" (click)="tap(i, s)" (keydown.enter)="tap(i, s)" (contextmenu)="openMenu($event, s)">
          <span class="hv-flow-card"><img [src]="img(s.image)" alt="" loading="lazy" decoding="async" width="240" height="240" /></span>
        </div>
      }
    </div>
    @if (current(); as c) {
      <div class="hv-caption hv-flow-caption">
        <button type="button" class="hv-caption-play" [attr.aria-label]="'Play ' + c.name" (click)="play(c)"><i class="fa-solid fa-play" aria-hidden="true"></i></button>
        <span class="hv-caption-text"><span class="hv-caption-title">{{ c.name }}</span><span class="hv-caption-sub">{{ c.singer }}</span></span>
        <span class="hv-caption-count" aria-hidden="true">{{ focus() + 1 }} / {{ songs().length }}</span>
        <button type="button" class="m-more hv-more" [attr.aria-label]="'More for ' + c.name" aria-haspopup="menu" (click)="openMenu($event, c)"><i class="fa-solid fa-ellipsis-vertical" aria-hidden="true"></i></button>
      </div>
    }
  `,
})
export class CoverFlowComponent extends VizBase {
  readonly songs = input.required<SongData[]>();
  private readonly track = viewChild.required<ElementRef<HTMLElement>>('track');

  protected readonly focus = signal(0);
  protected readonly current = computed(() => this.songs()[Math.min(this.focus(), this.songs().length - 1)] || null);
  private step = 0;
  private frame = 0;

  constructor() {
    super();
    const destroyRef = inject(DestroyRef);
    const zone = inject(NgZone);
    afterNextRender(() => {
      const el = this.track().nativeElement;
      const measure = () => (this.step = (el.querySelector<HTMLElement>('.hv-flow-item')?.offsetWidth || 1));
      // measured in the ResizeObserver's first report (right after the next layout, the page is laid out already)
      // instead of here: reading offsetWidth in the middle of a render forced a layout of the whole home
      let first = true;
      const ro = new ResizeObserver(() => {
        measure();
        if (!first) return;
        first = false;
        // start with a couple of covers on the left too, so the row reads as a shelf from the first look
        const start = Math.min(2, this.songs().length - 1);
        el.scrollLeft = start * this.step;
        this.focus.set(start);
      });
      ro.observe(el);
      // outside Angular's zone: a scroll event must not run change detection for the whole app
      const onScroll = () => this.onScroll();
      zone.runOutsideAngular(() => el.addEventListener('scroll', onScroll, { passive: true }));
      destroyRef.onDestroy(() => {
        el.removeEventListener('scroll', onScroll);
        ro.disconnect();
        cancelAnimationFrame(this.frame);
      });
    });
  }

  /** Passive scroll → at most one focus update per frame (reads scrollLeft only). */
  private onScroll(): void {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      const i = Math.round(this.track().nativeElement.scrollLeft / (this.step || 1));
      if (i !== this.focus()) this.focus.set(Math.max(0, Math.min(this.songs().length - 1, i)));
    });
  }

  protected tap(i: number, song: SongData): void {
    this.play(song);
    this.track().nativeElement.scrollTo({ left: i * this.step, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }
}
