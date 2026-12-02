import { Component, DestroyRef, afterNextRender, computed, inject, input, signal, untracked } from '@angular/core';
import { SongData } from '../../core/models';
import { StorageService } from '../../core/storage.service';
import { TasteService } from '../../core/taste.service';
import { LibraryActionsService } from '../library-actions.service';
import type { CloudEntry } from './home-viz.service';
import { VizBase } from './viz-base';
import { stage } from '../../core/idle';

/** Covers drawn in the cloud (each one is a composited layer while it drifts); the rest stay hidden markers. */
const MAX_ORBS = 28;

interface Orb {
  song: SongData;
  weight: number;
  size: number;
  x: number;
  y: number;
}

// Song cloud "Your top bones" (home; phone + desktop): Marrow's five own rows merged into one cloud
// (home-viz.service.ts cloudSongs). The top MAX_ORBS by how much each song is "yours" (taste score of the artist +
// genre, how recently it was played, liked, its rank in its row) float as round covers, bigger = more yours.
// Laid out once per size (biggest in the middle, along a golden-angle spiral over the whole box, no overlaps), then
// they only drift a few pixels on slow transform loops (paused off screen / with reduced motion).
// Tap = play (and show it in the caption); long-press, right-click or the caption's ⋮ = song menu.
// Every merged song is an autoplay marker (.App__section-grid-item[data-song-id]): the covers in score order, then
// the ones without a cover as hidden markers, so "next song" still reaches all of Marrow's own songs.
@Component({
  selector: 'div[app-song-cloud]',
  host: { class: 'songRow hv-cloud' },
  template: `
    <div class="hv-cloud-sky">
      @for (o of orbs(); track o.song.id; let i = $index) {
        <div class="App__section-grid-item hv-orb" [attr.data-song-id]="o.song.id" [class.is-pick]="pick() === o.song.id" [class.is-now]="nowId() === '' + o.song.id"
          [class.is-big]="o.weight > 0.72"
          [style.left.px]="o.x" [style.top.px]="o.y" [style.width.px]="o.size" [style.height.px]="o.size" [style.--i]="i" [style.--w]="o.weight"
          role="button" tabindex="0" [attr.aria-label]="'Play ' + o.song.name + ' by ' + o.song.singer" [title]="o.song.name + ' · ' + o.song.singer"
          (click)="tap(o.song, $event)" (keydown.enter)="tap(o.song)" (contextmenu)="openMenu($event, o.song)" (pointerdown)="pressStart($event, o.song)">
          <img [src]="imgAt(o.song.image, 240)" alt="" loading="lazy" decoding="async" [width]="o.size" [height]="o.size" draggable="false" />
        </div>
      }
    </div>
    @for (s of rest(); track s.id) {<span class="App__section-grid-item hv-marker" [attr.data-song-id]="s.id" aria-hidden="true"></span>}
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

  readonly songs = input.required<CloudEntry[]>();
  private readonly box = signal({ w: 0, h: 0 });
  protected readonly pick = signal<SongData['id'] | null>(null);

  /** Every merged song with how much it is "yours" (0..1), most yours first.
   *  Only the song list is tracked: likes, taste and plays are read as they are when the list arrives. A heart used to
   *  re-rank the cloud and run the whole spiral layout again in the click's task (2026-12-02: a like froze the page
   *  for ~1 s on desktop); the cloud now keeps its look for the visit and picks up likes on the next load. */
  readonly ranked = computed(() => {
    const songs = this.songs();
    return untracked(() => this.rank(songs));
  });
  private rank(songs: CloudEntry[]) {
    const history = this.store.getPlaysongData().map(String);
    const raw = songs.map(({ song, rank }) => {
      const at = history.lastIndexOf(String(song.id));
      const recency = at < 0 ? 0 : 1 + at / Math.max(1, history.length); // 1..2, newer = more
      const liked = this.actions.isLiked(song.id) ? 2 : 0;
      return { song, raw: this.taste.tasteScore({ songSinger: song.singer, genre: song.genre }) + recency * 1.5 + liked + rank * 0.6 };
    });
    const max = Math.max(...raw.map((r) => r.raw), 0);
    const min = Math.min(...raw.map((r) => r.raw), 0);
    return raw
      .map((r) => ({ song: r.song, weight: max > min ? (r.raw - min) / (max - min) : 0.5 }))
      .sort((a, b) => b.weight - a.weight);
  }

  /** Not measured yet: lay out for a phone-sized box; the real size re-lays it out.
   *  Startup (2026-12-02): the cloud sits at the end of the home, so its layout + covers are prepared in the
   *  background after the first screen (core/idle.ts stage), not in the first render; until then every song is a
   *  hidden marker (autoplay still reaches them) and the sky keeps its fixed height (no jump). */
  private readonly ready = signal(false);
  private lastLayout: { key: string; orbs: Orb[] } | null = null;
  protected readonly orbs = computed<Orb[]>(() => {
    if (!this.ready()) return [];
    const box = this.box();
    const size = box.w && box.h ? box : { w: 360, h: 380 };
    const items = this.ranked().slice(0, MAX_ORBS);
    // same songs, same weights, same box → the same layout (the spiral search is the expensive part)
    const key = `${size.w}x${size.h}|` + items.map((i) => `${i.song.id}:${i.weight.toFixed(3)}`).join(',');
    if (this.lastLayout?.key === key) return this.lastLayout.orbs;
    const orbs = layout(items, size);
    this.lastLayout = { key, orbs };
    return orbs;
  });
  /** Merged songs without a cover in the cloud: hidden markers (autoplay). */
  protected readonly rest = computed(() => {
    const shown = new Set(this.orbs().map((o) => String(o.song.id)));
    return this.ranked().filter((r) => !shown.has(String(r.song.id))).map((r) => r.song);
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
      // the observer reports the size itself (its first report comes right after the next layout): no forced
      // synchronous layout of the whole page in the middle of the first render
      const ro = new ResizeObserver((entries) => {
        const box = entries[entries.length - 1].contentRect;
        const w = Math.round(box.width);
        const h = Math.round(box.height);
        if (w !== this.box().w || h !== this.box().h) this.box.set({ w, h });
      });
      ro.observe(sky);
      destroyRef.onDestroy(() => ro.disconnect());
      stage(40, () => this.ready.set(true));
    });
  }

  protected tap(song: SongData, event?: Event): void {
    if (this.wasLongPress(event)) return;
    this.pick.set(song.id);
    this.play(song);
  }
}

/** Spots along the golden-angle spiral, as unit offsets (computed once; the layout scales them to the box). */
const SPOTS = 2400;
let spiralTable: { ux: Float64Array; uy: Float64Array } | null = null;
function spiral(): { ux: Float64Array; uy: Float64Array } {
  if (spiralTable) return spiralTable;
  const ux = new Float64Array(SPOTS);
  const uy = new Float64Array(SPOTS);
  for (let k = 0; k < SPOTS; k++) {
    const a = k * 2.39996; // golden angle
    const d = Math.sqrt(k / SPOTS);
    ux[k] = Math.cos(a) * d;
    uy[k] = Math.sin(a) * d;
  }
  return (spiralTable = { ux, uy });
}

/** Covers sized by weight so together they fill about half of the box, biggest first from the middle outwards
 *  along a golden-angle spiral that covers the whole (elliptical) box; each takes the first free spot. Too tight
 *  → everything a bit smaller and again. */
function layout(items: { song: SongData; weight: number }[], { w, h }: { w: number; h: number }): Orb[] {
  if (!w || !h || !items.length) return [];
  const gap = w < 500 ? 10 : 14; // > twice the drift, so drifting covers never touch
  const f = items.map(({ weight }) => 0.42 + 0.58 * Math.pow(weight, 0.9));
  const sumSq = f.reduce((a, v) => a + v * v, 0);
  let big = Math.min(w < 500 ? 120 : 170, h * 0.46, Math.sqrt((0.5 * w * h) / ((Math.PI / 4) * sumSq)));
  const { ux, uy } = spiral();
  for (let tries = 0; tries < 14; tries++, big *= 0.94) {
    const placed: Orb[] = [];
    let ok = true;
    for (let n = 0; n < items.length; n++) {
      const size = Math.round(big * f[n]);
      const r = size / 2;
      let spot: { x: number; y: number } | null = null;
      for (let k = 0; k < SPOTS && !spot; k++) {
        const cx = w / 2 + ux[k] * (w / 2 - r);
        const cy = h / 2 + uy[k] * (h / 2 - r);
        if (cx - r < 0 || cx + r > w || cy - r < 0 || cy + r > h) continue;
        let free = true;
        for (const p of placed) {
          const pr = p.size / 2;
          const dx = p.x + pr - cx;
          const dy = p.y + pr - cy;
          const min = pr + r + gap;
          if (dx * dx + dy * dy < min * min) {
            free = false;
            break;
          }
        }
        if (free) spot = { x: cx - r, y: cy - r };
      }
      if (!spot) {
        ok = false;
        break;
      }
      placed.push({ song: items[n].song, weight: items[n].weight, size, x: Math.round(spot.x), y: Math.round(spot.y) });
    }
    if (ok) return placed;
  }
  // never fits (a very small box): a plain grid of small covers, so every song is still there
  const size = Math.round(Math.max(28, big * 0.5));
  const cols = Math.max(1, Math.floor(w / (size + gap)));
  return items.map(({ song, weight }, i) => ({ song, weight, size, x: (i % cols) * (size + gap), y: Math.floor(i / cols) * (size + gap) }));
}
