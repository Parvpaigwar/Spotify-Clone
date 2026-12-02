import { Component, DestroyRef, NgZone, afterNextRender, computed, inject, input, output, signal, untracked } from '@angular/core';
import { SongData } from '../../core/models';
import { StorageService } from '../../core/storage.service';
import { TasteService } from '../../core/taste.service';
import { LibraryActionsService } from '../library-actions.service';
import { VizBase } from '../home-viz/viz-base';
import { BubbleSpot, packBubbles } from './bubble-layout';
import { BubbleMagnifier, MagnifyBubble } from './bubble-magnifier';
import { stage } from '../../core/idle';

/** Bubbles drawn per cloud until "Show all" (the rest are hidden autoplay markers). */
const MAX_BUBBLES = 24;
/** Before the sky was measured (e.g. a hidden row): lay out for a phone-sized box, the real size re-lays it out. */
const FALLBACK = { w: 360, h: 330 };

/** How much each song is "yours" (0..1): taste score of its artist + genre, how recently it was played, liked, and
 *  its place in its row (`rank` 1 = first … 0 = last). Shared by the song cloud and the bubble home style. */
export function scoreSongs(
  entries: { song: SongData; rank: number }[],
  deps: { taste: TasteService; store: StorageService; actions: LibraryActionsService },
): { song: SongData; weight: number }[] {
  const history = deps.store.getPlaysongData().map(String);
  const raw = entries.map(({ song, rank }) => {
    const at = history.lastIndexOf(String(song.id));
    const recency = at < 0 ? 0 : 1 + at / Math.max(1, history.length); // 1..2, newer = more
    const liked = deps.actions.isLiked(song.id) ? 2 : 0;
    return { song, raw: deps.taste.tasteScore({ songSinger: song.singer, genre: song.genre }) + recency * 1.5 + liked + rank * 0.6 };
  });
  const max = Math.max(...raw.map((r) => r.raw), 0);
  const min = Math.min(...raw.map((r) => r.raw), 0);
  return raw.map((r) => ({ song: r.song, weight: max > min ? (r.raw - min) / (max - min) : 0.5 }));
}

const sameSongs = (a: SongData[], b: SongData[]) => a.length === b.length && a.every((s, i) => String(s.id) === String(b[i].id));

// One bubble cloud (2026-12-02): songs as round covers of different sizes (bigger = more yours), packed once per
// data / size change (bubble-layout.ts, cached), drifting slowly while on screen (.is-live, src/bubbles.css), and the
// finger magnify "dock" effect (bubble-magnifier.ts). Used by the song cloud "Your top bones" (home-viz/song-cloud)
// and by every song section of the home in the Bubbles home style (home-style.service.ts).
// Every song is an autoplay marker (.App__section-grid-item[data-song-id]) in the order it was given (the row's
// order), so "next song" / Up next walk the page as before: the top `max` by weight as bubbles, the rest as hidden
// markers until "Show all". Tap = play; long-press / right-click = the song menu (VizBase).
// Perf (merged from the startup perf work, 2026-12-02): the weights are read from the song list only (likes, taste
// and plays untracked): a heart used to re-rank + re-pack the cloud in the click's task (~1 s freeze on desktop);
// the cloud keeps its look for the visit and picks likes up on the next load. Size from a ResizeObserver's report
// (no forced layout in the render). `staged` (song cloud at the end of the home) = packed in the background
// (core/idle.ts stage) after the first screen; until then every song is a hidden marker and the sky keeps its height.
@Component({
  selector: 'div[app-bubble-cloud]',
  host: { class: 'hv-bubbles', '[class.is-auto]': "fit() === 'auto'", '[class.is-expanded]': 'expanded()' },
  template: `
    <div class="hv-cloud-sky hv-bubble-sky" [style.--bk]="heightK()">
      @for (v of view(); track v.id; let i = $index) {
        @if (v.spot; as o) {
          <div class="App__section-grid-item hv-orb" [attr.data-song-id]="v.song.id" [class.is-pick]="pick() === v.id" [class.is-now]="nowId() === v.id"
            [class.is-big]="o.weight > 0.72"
            [style.left.px]="o.x" [style.top.px]="o.y" [style.width.px]="o.size" [style.height.px]="o.size" [style.--i]="i" [style.--w]="o.weight"
            role="button" tabindex="0" [attr.aria-label]="'Play ' + v.song.name + ' by ' + v.song.singer" [title]="v.song.name + ' · ' + v.song.singer"
            (click)="tap(v.song)" (keydown.enter)="tap(v.song)" (contextmenu)="openMenu($event, v.song)">
            <img [src]="imgAt(v.song.image, 240)" alt="" loading="lazy" decoding="async" [width]="o.size" [height]="o.size" draggable="false" />
          </div>
        } @else {
          <span class="App__section-grid-item hv-marker" [attr.data-song-id]="v.song.id" aria-hidden="true"></span>
        }
      }
      <div class="hv-bubble-label" aria-hidden="true"></div>
    </div>
    @if (expandable() && songs().length > max()) {
      <button type="button" class="seeall hv-bubble-more" [attr.aria-expanded]="expanded()" (click)="expanded.set(!expanded())">
        {{ expanded() ? 'Show less' : 'Show all ' + songs().length }}
      </button>
    }
  `,
})
export class BubbleCloudComponent extends VizBase {
  private readonly taste = inject(TasteService);
  private readonly store = inject(StorageService);
  private readonly actions = inject(LibraryActionsService);

  /** The songs in page (autoplay) order. */
  readonly songs = input.required<SongData[]>();
  /** Weights 0..1 by song id; none = scored here (scoreSongs, rank = place in `songs`). */
  readonly weights = input<Map<string, number> | null>(null);
  readonly max = input(MAX_BUBBLES);
  /** "Show all" button under the cloud when there are more songs than `max`. */
  readonly expandable = input(true);
  /** 'box' = the sky's height comes from CSS (song cloud), 'auto' = from how many bubbles it shows (home rows). */
  readonly fit = input<'box' | 'auto'>('auto');
  /** Page order for core/idle.ts `stage`: pack in the background after the first screen (null = at once). */
  readonly staged = input<number | null>(null);
  /** A bubble was tapped (the song cloud shows it in its caption). */
  readonly picked = output<SongData>();

  protected readonly expanded = signal(false);
  protected readonly pick = signal<string | null>(null);
  private readonly box = signal({ w: 0, h: 0 });
  /** A `staged` cloud's background turn came. */
  private readonly stagedDone = signal(false);
  /** false while a `staged` cloud waits for its turn: no bubbles yet, every song a hidden marker. */
  private readonly ready = computed(() => this.staged() == null || this.stagedDone());

  /** The input array is rebuilt on every change detection by the templates: only a real change counts. */
  private readonly list = computed(() => this.songs(), { equal: sameSongs });

  /** Every song with its weight, most "yours" first. */
  readonly ranked = computed(() => {
    const list = this.list();
    const given = this.weights();
    // likes / taste / plays untracked: only a new song list (or new weights) re-ranks and re-packs
    const scored = given
      ? list.map((song) => ({ song, weight: given.get(String(song.id)) ?? 0 }))
      : untracked(() => scoreSongs(list.map((song, i) => ({ song, rank: list.length > 1 ? 1 - i / (list.length - 1) : 1 })), { taste: this.taste, store: this.store, actions: this.actions }));
    return scored.sort((a, b) => b.weight - a.weight);
  });

  private readonly shown = computed(() => (this.expanded() ? this.ranked() : this.ranked().slice(0, this.max())));

  /** Height factor of an 'auto' sky: about one sky per 24 bubbles (fewer → smaller, Show all → taller). */
  protected readonly heightK = computed(() => {
    if (this.fit() !== 'auto') return null;
    const n = this.shown().length;
    return Math.round(Math.max(0.55, Math.min(5, n / MAX_BUBBLES)) * 100) / 100;
  });

  private readonly spots = computed<Map<string, BubbleSpot>>(() => {
    if (!this.ready()) return new Map();
    const box = this.box();
    const k = this.heightK() ?? 1;
    const size = box.w && box.h ? box : { w: FALLBACK.w, h: Math.round(FALLBACK.h * k) };
    const placed = packBubbles(this.shown().map((r) => ({ id: String(r.song.id), weight: r.weight })), size);
    return new Map(placed.map((p) => [p.id, p]));
  });

  protected readonly view = computed(() => {
    const spots = this.spots();
    return this.list().map((song) => {
      const id = String(song.id);
      return { id, song, spot: spots.get(id) || null };
    });
  });

  constructor() {
    super();
    const destroyRef = inject(DestroyRef);
    const zone = inject(NgZone);
    afterNextRender(() => {
      const order = this.staged();
      if (order != null) stage(order, () => zone.run(() => this.stagedDone.set(true)));
      const sky = this.host.nativeElement.querySelector<HTMLElement>('.hv-bubble-sky')!;
      const label = sky.querySelector<HTMLElement>('.hv-bubble-label')!;
      // the observer reports the size itself (first report right after the next layout): no forced synchronous
      // layout of the whole page in the middle of the first render (the sky has no padding: contentRect = client box)
      zone.runOutsideAngular(() => {
        const ro = new ResizeObserver((entries) => {
          const box = entries[entries.length - 1].contentRect;
          const w = Math.round(box.width);
          const h = Math.round(box.height);
          if (w !== this.box().w || h !== this.box().h) zone.run(() => this.box.set({ w, h }));
        });
        ro.observe(sky);
        const magnifier = new BubbleMagnifier(sky, label, () => this.magnifyBubbles(), (id, el) =>
          zone.run(() => {
            const song = this.list().find((s) => String(s.id) === id);
            if (!song) return;
            this.bubblePressedAt = performance.now();
            this.menu.emit({ song, anchor: el });
          }),
        );
        destroyRef.onDestroy(() => {
          ro.disconnect();
          magnifier.destroy();
        });
      });
    });
  }

  /** The bubbles as laid out now, for the magnifier (centres from the layout: no layout reads). */
  private magnifyBubbles(): MagnifyBubble[] {
    return this.view()
      .filter((v) => v.spot)
      .map((v) => {
        const r = v.spot!.size / 2;
        return { id: v.id, cx: v.spot!.x + r, cy: v.spot!.y + r, r, title: v.song.name };
      });
  }

  /** The last long-press (the magnifier's): Android also sends contextmenu for the same press. */
  private bubblePressedAt = -1e9;

  protected override openMenu(event: Event, song: SongData, anchor?: HTMLElement): void {
    if (event.type === 'contextmenu' && performance.now() - this.bubblePressedAt < 1200) {
      event.preventDefault();
      return;
    }
    super.openMenu(event, song, anchor);
  }

  protected tap(song: SongData): void {
    this.pick.set(String(song.id));
    this.picked.emit(song);
    this.play(song);
  }
}
