import { Component, DestroyRef, ElementRef, afterNextRender, computed, inject, input, signal } from '@angular/core';
import { SongData } from '../../core/models';
import { StorageService } from '../../core/storage.service';
import { TasteService } from '../../core/taste.service';
import { LibraryActionsService } from '../library-actions.service';
import { VizBase } from './viz-base';

/** Cap on floating covers (each one is a composited layer while it drifts). */
const MAX_ORBS = 24;

interface Orb {
  song: SongData;
  weight: number;
  size: number;
  x: number;
  y: number;
}

// Song cloud (home, one of Marrow's own rows; phone + desktop): the row's covers float as round "souls", bigger =
// more yours (taste score of the artist + genre, played before, liked). Laid out once per width (a golden-angle
// spiral from the middle, biggest first, no overlaps) and then only drift a few pixels on their own slow loops
// (transform only, ≤ 24 covers, paused off screen, still with reduced motion). Tap = play and pick for the
// caption (▶ + ⋮); the biggest is picked first. Each soul is a song card for autoplay.
@Component({
  selector: 'div[app-song-cloud]',
  host: { class: 'songRow hv-cloud' },
  template: `
    <div class="hv-cloud-sky">
      <span class="hv-cloud-note" aria-hidden="true">Bigger = more yours</span>
      @for (o of orbs(); track o.song.id; let i = $index) {
        <div class="App__section-grid-item hv-orb" [attr.data-song-id]="o.song.id" [class.is-pick]="pick() === o.song.id" [class.is-now]="nowId() === '' + o.song.id"
          [style.left.px]="o.x" [style.top.px]="o.y" [style.width.px]="o.size" [style.height.px]="o.size" [style.--i]="i" [style.--w]="o.weight"
          role="button" tabindex="0" [attr.aria-label]="'Play ' + o.song.name + ' by ' + o.song.singer" [title]="o.song.name + ' · ' + o.song.singer"
          (click)="tap(o.song)" (keydown.enter)="tap(o.song)" (contextmenu)="openMenu($event, o.song)">
          <img [src]="img(o.song.image)" alt="" loading="lazy" decoding="async" [width]="o.size" [height]="o.size" />
        </div>
      }
    </div>
    @if (current(); as c) {
      <div class="hv-caption">
        <button type="button" class="hv-caption-play" [attr.aria-label]="'Play ' + c.name" (click)="play(c)"><i class="fa-solid fa-play" aria-hidden="true"></i></button>
        <span class="hv-caption-text"><span class="hv-caption-title">{{ c.name }}</span><span class="hv-caption-sub">{{ c.singer }}</span></span>
        <button type="button" class="m-more hv-more" [attr.aria-label]="'More for ' + c.name" aria-haspopup="menu" (click)="openMenu($event, c)"><i class="fa-solid fa-ellipsis-vertical" aria-hidden="true"></i></button>
      </div>
    }
  `,
})
export class SongCloudComponent extends VizBase {
  private readonly taste = inject(TasteService);
  private readonly store = inject(StorageService);
  private readonly actions = inject(LibraryActionsService);

  readonly songs = input.required<SongData[]>();
  private readonly box = signal({ w: 0, h: 0 });
  protected readonly pick = signal<SongData['id'] | null>(null);

  /** How much each song is "yours": taste (artist + genre), how recently it was played, liked. Scaled to 0..1. */
  private readonly weighted = computed(() => {
    const history = this.store.getPlaysongData().map(String);
    const raw = this.songs()
      .slice(0, MAX_ORBS)
      .map((song) => {
        const at = history.lastIndexOf(String(song.id));
        const recency = at < 0 ? 0 : 1 + at / Math.max(1, history.length); // 1..2, newer = more
        const liked = this.actions.isLiked(song.id) ? 2 : 0;
        return { song, raw: this.taste.tasteScore({ songSinger: song.singer, genre: song.genre }) + recency * 1.5 + liked };
      });
    const max = Math.max(...raw.map((r) => r.raw), 0);
    const min = Math.min(...raw.map((r) => r.raw), 0);
    return raw
      .map((r) => ({ song: r.song, weight: max > min ? (r.raw - min) / (max - min) : 0.5 }))
      .sort((a, b) => b.weight - a.weight);
  });

  /** Not measured yet (e.g. a row the browser skips while far off screen, content-visibility): lay out for a
   *  phone-sized box, so the songs (autoplay markers) are there from the start; the real size re-lays it out. */
  protected readonly orbs = computed<Orb[]>(() => {
    const box = this.box();
    return layout(this.weighted(), box.w && box.h ? box : { w: 360, h: 270 });
  });
  protected readonly current = computed(() => {
    const id = this.pick();
    const list = this.orbs();
    return list.find((o) => o.song.id === id)?.song || list[0]?.song || null;
  });

  constructor() {
    super();
    const destroyRef = inject(DestroyRef);
    afterNextRender(() => {
      const sky = this.host.nativeElement.querySelector<HTMLElement>('.hv-cloud-sky')!;
      const measure = () => {
        const w = Math.round(sky.clientWidth);
        const h = Math.round(sky.clientHeight);
        if (w !== this.box().w || h !== this.box().h) this.box.set({ w, h });
      };
      measure();
      const ro = new ResizeObserver(measure);
      ro.observe(sky);
      destroyRef.onDestroy(() => ro.disconnect());
    });
  }

  protected tap(song: SongData): void {
    this.pick.set(song.id);
    this.play(song);
  }
}

/** Biggest first from the middle outwards along a golden-angle spiral; each cover takes the first free spot. */
function layout(items: { song: SongData; weight: number }[], { w, h }: { w: number; h: number }): Orb[] {
  if (!w || !h || !items.length) return [];
  const maxSize = Math.max(84, Math.min(150, w * 0.27, h * 0.5));
  const minSize = maxSize * 0.46;
  const gap = 8;
  for (let shrink = 1; shrink > 0.5; shrink -= 0.08) {
    const placed: Orb[] = [];
    let ok = true;
    for (const { song, weight } of items) {
      const size = Math.round((minSize + (maxSize - minSize) * Math.pow(weight, 0.8)) * shrink);
      const r = size / 2;
      let spot: { x: number; y: number } | null = null;
      for (let k = 0; k < 900 && !spot; k++) {
        const angle = k * 2.39996; // golden angle
        const dist = 3.2 * Math.sqrt(k) * 6;
        const cx = w / 2 + Math.cos(angle) * dist * (w / h > 1.4 ? 1.6 : 1.1);
        const cy = h / 2 + Math.sin(angle) * dist * 0.8;
        if (cx - r < 0 || cx + r > w || cy - r < 0 || cy + r > h) continue;
        if (placed.every((p) => Math.hypot(p.x + p.size / 2 - cx, p.y + p.size / 2 - cy) >= p.size / 2 + r + gap)) spot = { x: cx - r, y: cy - r };
      }
      if (!spot) {
        ok = false;
        break;
      }
      placed.push({ song, weight, size, x: Math.round(spot.x), y: Math.round(spot.y) });
    }
    if (ok) return placed;
  }
  // never fits (a very small box): a plain grid of small covers, so every song is still there
  const size = Math.round(minSize * 0.6);
  const cols = Math.max(1, Math.floor(w / (size + gap)));
  return items.map(({ song, weight }, i) => ({ song, weight, size, x: (i % cols) * (size + gap), y: Math.floor(i / cols) * (size + gap) }));
}
