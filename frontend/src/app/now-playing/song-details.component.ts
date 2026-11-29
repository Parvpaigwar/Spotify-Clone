import { NgTemplateOutlet } from '@angular/common';
import { Component, ViewEncapsulation, computed, inject, signal } from '@angular/core';
import { SongData } from '../core/models';
import { UiStateService } from '../core/ui-state.service';
import { LibraryActionsService } from '../browse/library-actions.service';
import { View, ViewService } from '../browse/view.service';
import { DetailCard, DetailTrack, SongDetailsService } from './song-details.service';
import { NowViewService } from './now-view.service';
import { PlayerService } from '../playback/player.service';

// Lower part of the song details page (full Now Playing view): artist card, Recommended, the artist's popular
// tracks, releases and albums. Tracks play as a queue; cards open the album / artist pages in the main view
// (the page switches back to the side panel so they're visible). Sections without data are left out.
@Component({
  selector: 'div[app-song-details]',
  encapsulation: ViewEncapsulation.None,
  host: { class: 'App__song-more' },
  template: `@if (d(); as d) {
    @if (d.artist?.view) {
      <section class="App__song-section">
        <button type="button" class="App__song-artist" (click)="open(d.artist.view)">
          <img [src]="d.artist.image || '/theme/pins/headphones-rock.webp'" alt="" />
          <span><small>Artist</small><b>{{ d.artist.name }}</b></span>
          <i class="fa-solid fa-chevron-right" aria-hidden="true"></i>
        </button>
      </section>
    }

    @if (d.recommended.length) {
      <section class="App__song-section" aria-label="Recommended">
        <h3>Recommended</h3>
        <p class="App__song-sub">Based on this song</p>
        <ol class="App__song-tracks">
          @for (t of d.recommended; track t.song.id; let i = $index) {
            <li><ng-container *ngTemplateOutlet="row; context: { $implicit: t, i, list: d.recommended, label: 'Recommended', num: false }" /></li>
          }
        </ol>
      </section>
    }

    @if (d.popular.length) {
      <section class="App__song-section" aria-label="Popular tracks">
        <h3>Popular tracks by {{ d.artist?.name }}</h3>
        <ol class="App__song-tracks">
          @for (t of d.popular.slice(0, morePopular() ? 10 : 5); track t.song.id; let i = $index) {
            <li><ng-container *ngTemplateOutlet="row; context: { $implicit: t, i, list: d.popular, label: 'Popular · ' + d.artist?.name, num: true }" /></li>
          }
        </ol>
        @if (d.popular.length > 5) {<button type="button" class="App__song-more-btn" (click)="morePopular.set(!morePopular())">{{ morePopular() ? 'See less' : 'See more' }}</button>}
      </section>
    }

    @for (row of cardRows(); track row.title) {
      <section class="App__song-section" [attr.aria-label]="row.title">
        <div class="App__song-row-head"><h3>{{ row.title }}</h3>@if (d.artistView) {<button type="button" class="App__song-more-btn" (click)="open(d.artistView)">Show all</button>}</div>
        <div class="App__song-cards">
          @for (c of row.cards; track c.title + c.sub) {
            <button type="button" class="App__song-card" (click)="open(c.view)" [title]="c.title">
              <img [src]="c.image" [attr.data-raw]="c.raw" alt="" loading="lazy" (error)="fallback($event)" />
              <b>{{ c.title }}</b><small>{{ c.sub }}</small>
            </button>
          }
        </div>
      </section>
    }

    @if (d.loading) {
      <p class="App__song-loading"><img src="/theme/pins/candle-turntable.webp" alt="" aria-hidden="true" />Digging up more from this artist…</p>
    }
  }

  <ng-template #row let-t let-i="i" let-list="list" let-label="label" let-num="num">
    <button type="button" class="App__song-track" [class.is-current]="isCurrent(t.song)" (click)="play(list, i, label)" [title]="'Play ' + t.song.name">
      <span class="App__song-track-num">@if (num) {<span>{{ i + 1 }}</span>}<i class="fa-solid fa-play" aria-hidden="true"></i></span>
      <img [src]="t.song.image" alt="" loading="lazy" (error)="fallback($event)" />
      <span class="App__song-track-text"><b>{{ t.song.name }}</b><small>{{ t.song.singer }}</small></span>
      <span class="App__song-track-plays">{{ t.plays || '' }}</span>
      <span class="App__song-track-time">{{ fmt(t.song.duration) }}</span>
    </button>
  </ng-template>`,
  imports: [NgTemplateOutlet],
})
export class SongDetailsComponent {
  private readonly ui = inject(UiStateService);
  private readonly details = inject(SongDetailsService);
  private readonly actions = inject(LibraryActionsService);
  private readonly views = inject(ViewService);
  private readonly view = inject(NowViewService);
  private readonly player = inject(PlayerService);

  protected readonly d = this.details.details;
  protected readonly morePopular = signal(false);
  protected readonly cardRows = computed(() => {
    const d = this.d();
    if (!d) return [];
    const name = d.artist?.name || 'this artist';
    const rows: { title: string; cards: DetailCard[] }[] = [];
    if (d.releases.length) rows.push({ title: `Popular releases by ${name}`, cards: d.releases });
    if (d.albums.length) rows.push({ title: `Popular albums by ${name}`, cards: d.albums });
    return rows;
  });

  protected isCurrent(song: SongData): boolean {
    return String(this.ui.nowSong()?.id) === String(song.id);
  }

  protected play(list: DetailTrack[], i: number, label: string): void {
    this.actions.playAll(list.map((t) => t.song), i, label);
  }

  /** Album / artist pages live in the main view: back to the side panel so the page shows. */
  protected open(view: View | null): void {
    if (!view) return;
    if (window.matchMedia('(max-width: 768px)').matches) this.player.closeNowPanel(); // phone: collapse the sheet
    else this.view.setSize('half');
    this.views.open(view);
  }

  /** A cover that doesn't load: the original thumbnail, else a skeleton spinning a record. */
  protected fallback(event: Event): void {
    const img = event.target as HTMLImageElement;
    const raw = img.dataset['raw'];
    if (raw && img.src !== raw) {
      img.dataset['raw'] = '';
      img.src = raw; // first the catalog's own size
    } else if (!img.src.endsWith('/theme/pins/vinyl-skull.webp')) img.src = '/theme/pins/vinyl-skull.webp';
  }

  protected fmt(t?: number): string {
    if (!t || !Number.isFinite(t)) return '';
    return `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
  }
}

