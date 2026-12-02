import { Component, computed, inject, input, signal, untracked } from '@angular/core';
import { SongData } from '../../core/models';
import { StorageService } from '../../core/storage.service';
import { TasteService } from '../../core/taste.service';
import { LibraryActionsService } from '../library-actions.service';
import { BubbleCloudComponent, scoreSongs } from '../bubbles/bubble-cloud.component';
import type { CloudEntry } from './home-viz.service';
import { VizBase } from './viz-base';

/** Covers drawn in the cloud (each one is a composited layer while it drifts); the rest stay hidden markers. */
const MAX_ORBS = 28;

// Song cloud "Your top bones" (home; phone + desktop): Marrow's five own rows merged into one cloud
// (home-viz.service.ts cloudSongs). The top MAX_ORBS by how much each song is "yours" (taste score of the artist +
// genre, how recently it was played, liked, its rank in its row) float as round covers, bigger = more yours.
// Drawn by the shared bubble cloud (bubbles/bubble-cloud.component.ts, 2026-12-02): packed once per size (biggest
// in the middle, golden-angle spiral, no overlaps), slow drift on screen, finger magnify ("dock" effect).
// Tap = play (and show it in the caption); long-press, right-click or the caption's ⋮ = song menu.
// Every merged song is an autoplay marker (.App__section-grid-item[data-song-id]): the covers in score order, then
// the ones without a cover as hidden markers, so "next song" still reaches all of Marrow's own songs.
// Startup perf (2026-12-02): ranked from the song list only (likes / taste / plays read untracked, so a heart doesn't
// re-rank and re-pack the cloud in the click's task; it keeps its look for the visit) and packed in the background
// after the first screen ([staged], core/idle.ts): until then every song is a hidden marker, the sky keeps its height.
@Component({
  selector: 'div[app-song-cloud]',
  imports: [BubbleCloudComponent],
  host: { class: 'songRow hv-cloud' },
  template: `
    <div app-bubble-cloud fit="box" [songs]="rankedSongs()" [weights]="weightMap()" [max]="maxOrbs" [expandable]="false" [staged]="40"
      (picked)="pick.set($event.id)" (menu)="menu.emit($event)"></div>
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
  protected readonly maxOrbs = MAX_ORBS;
  protected readonly pick = signal<SongData['id'] | null>(null);

  /** Every merged song with how much it is "yours" (0..1), most yours first. Only the song list is tracked. */
  readonly ranked = computed(() => {
    const songs = this.songs();
    return untracked(() => scoreSongs(songs, { taste: this.taste, store: this.store, actions: this.actions })).sort((a, b) => b.weight - a.weight);
  });
  protected readonly rankedSongs = computed(() => this.ranked().map((r) => r.song));
  protected readonly weightMap = computed(() => new Map(this.ranked().map((r) => [String(r.song.id), r.weight])));

  protected readonly current = computed(() => {
    const id = this.pick();
    const list = this.ranked();
    return list.find((r) => r.song.id === id)?.song || list[0]?.song || null;
  });
}
