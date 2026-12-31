import { Component, DestroyRef, ElementRef, NgZone, computed, inject, input, output, signal } from '@angular/core';
import { SongData } from '../core/models';
import { FALLBACK_IMAGE } from '../core/media';
import { StorageService } from '../core/storage.service';
import { UiStateService } from '../core/ui-state.service';
import { LibraryActionsService } from './library-actions.service';
import { ViewService } from './view.service';
import { NavStackService } from '../core/nav-stack.service';
import { ShareService } from './share/share.service';
import { DragReorder } from '../ui/drag-reorder';
import { DownloadsService, dlMenuIcon, dlMenuLabel } from '../playback/downloads/downloads.service';
import { PersonFaceComponent } from '../ui/person-face.component';

const time = (s?: number) => (s ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}` : '');

/** A finished drag (or Move up / down): the song at `from` now sits at `to`. */
export interface TrackMove {
  from: number;
  to: number;
}


// Numbered song rows for album / playlist / artist / library pages (≈ SimpMusic's song rows).
// Click a row = play the list from there (album order, then continues). Artist and album names open their pages.
// Playlist pages (`[menu]`) get a ⋯ menu per song instead of the inline icons, and `[reorderable]` lists can be
// dragged into a new order by the ≡ handle on the right (mouse also anywhere on the row; ui/drag-reorder.ts); keyboard: Alt+↑/↓ or Move up / down in
// the menu. The list only reports the move (`reorder`); the page applies and saves it.
@Component({
  selector: 'ol[app-track-list]',
  imports: [PersonFaceComponent],
  host: {
    class: 'ytm-tracks',
    '[class.pl-tracks]': 'menu()',
    '[class.is-reorderable]': 'reorderable()',
    '(document:click)': 'menuAt.set(null)',
    '(document:keydown.escape)': 'menuAt.set(null)',
  },
  template: `@for (s of songs(); track s.id; let i = $index) {
    <li class="ytm-track" [class.is-current]="isCurrent(s)"
        [attr.data-song-id]="s.id" [attr.tabindex]="menu() ? 0 : null"
        (click)="rowClick(i)" (keydown)="rowKey($event, i)" (pointerdown)="down($event, i, false)">
      <span class="ytm-track-index">
        <span class="pl-num">@if (isCurrent(s)) {<i class="fa-solid fa-volume-high" aria-hidden="true"></i>} @else {{{ numbers()?.[i] ?? i + 1 }}}</span>
      </span>
      @if (showCovers()) {<img class="ytm-track-cover" [src]="s.image || fallback" alt="" loading="lazy" draggable="false" (error)="$any($event.target).src = fallback" />}
      <span class="ytm-track-main">
        <b>{{ s.name }}</b>
        <small>
          @if (s['addedBy']; as by) {<span class="pl-by" app-face [person]="by" [label]="'Added by ' + (by.displayName || by.username)"></span>}
          @if (dl.isDownloaded(s)) {<i class="fa-solid fa-circle-arrow-down dl-badge" aria-label="Downloaded" title="Downloaded"></i> }
          @if (s.artists?.length) {
            @for (a of s.artists; track $index; let last = $last) {
              @if (a.browseId) {<button class="ytm-link" (click)="$event.stopPropagation(); views.open({ kind: 'artist', id: a.browseId })">{{ a.name }}</button>} @else {<span>{{ a.name }}</span>}@if (!last) {<span>, </span>}
            }
          } @else {{{ s.singer }}}
          @if (menu() && s.duration) {<span class="pl-sub-time"> • {{ time(s.duration) }}</span>}
        </small>
      </span>
      @if (showAlbum()) {
        <span class="ytm-track-album">@if (s.album?.browseId) {<button class="ytm-link" (click)="$event.stopPropagation(); views.open({ kind: 'album', id: s.album.browseId })">{{ s.album.name }}</button>} @else if (s.album?.name) {<span>{{ s.album.name }}</span>}</span>
      }
      <span class="ytm-track-actions" (click)="$event.stopPropagation()" (pointerdown)="$event.stopPropagation()">
        <button class="ytm-icon" [class.is-on]="actions.isLiked(s.id)" (click)="actions.toggleLike(s)" [attr.aria-label]="(actions.isLiked(s.id) ? 'Unlike ' : 'Like ') + s.name" title="Like"><i [class]="actions.isLiked(s.id) ? 'fa-solid fa-heart' : 'fa-regular fa-heart'" aria-hidden="true"></i></button>
        @if (menu()) {
          <button class="ytm-icon pl-more" (click)="openMenu($event, i)" [attr.aria-label]="'More for ' + s.name" aria-haspopup="menu" [attr.aria-expanded]="menuAt()?.index === i" title="More"><i class="fa-solid fa-ellipsis" aria-hidden="true"></i></button>
        } @else {
          <button class="ytm-icon" (click)="actions.playNext(s)" [attr.aria-label]="'Play ' + s.name + ' next'" title="Play next"><i class="fa-solid fa-list" aria-hidden="true"></i></button>
          <button class="ytm-icon" (click)="actions.openPicker($event, [s])" [attr.aria-label]="'Save ' + s.name + ' to a playlist'" title="Save to playlist"><i class="fa-solid fa-plus" aria-hidden="true"></i></button>
          @if (removable()) {<button class="ytm-icon" (click)="remove.emit(s)" [attr.aria-label]="'Remove ' + s.name" title="Remove"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>}
        }
      </span>
      <span class="ytm-track-time">{{ time(s.duration) }}</span>
      @if (reorderable()) {
        <!-- ≡ handle (far right, like every music app): press = drag at once, also on touch (touch-action: none) -->
        <span class="pl-grip" (pointerdown)="down($event, i, true)" (click)="$event.stopPropagation()" aria-hidden="true" title="Drag to reorder"><i class="fa-solid fa-grip-lines"></i></span>
      }
    </li>
  }
  @if (menuAt(); as m) {
    @if (songs()[m.index]; as s) {
      <li class="pl-menu" role="menu" [attr.aria-label]="'Actions for ' + s.name" [style.left.px]="m.x" [style.top.px]="m.y" (click)="$event.stopPropagation()">
        <button role="menuitem" (click)="menuAt.set(null); actions.playNext(s)"><i class="fa-solid fa-list" aria-hidden="true"></i> Play next</button>
        <button role="menuitem" (click)="savePicker($event, s)"><i class="fa-solid fa-plus" aria-hidden="true"></i> Save to playlist</button>
        @if (dl.canDownload(s)) {
          <button role="menuitem" class="dl-menuitem" [attr.data-dl]="dl.state(s)?.status || 'none'" (click)="menuAt.set(null); dl.toggle(s)"><i [class]="dlIcon(s)" aria-hidden="true"></i> {{ dlLabel(s) }}</button>
        }
        @if (!s['episode'] && !isPod(s)) {
          <button role="menuitem" class="pl-menu-share" (click)="menuAt.set(null); share.shareSong(s)"><i class="fa-solid fa-share-nodes" aria-hidden="true"></i> Share</button>
        }
        @if (s['episode']) {
          <button role="menuitem" (click)="menuAt.set(null); actions.toggleSaved(actions.episodeItem(s))"><i [class]="actions.isSaved('episode', key(s)) ? 'fa-solid fa-bookmark' : 'fa-regular fa-bookmark'" aria-hidden="true"></i> {{ actions.isSaved('episode', key(s)) ? 'Remove from Your Episodes' : 'Save to Your Episodes' }}</button>
        }
        @if (reorderable()) {
          <button role="menuitem" [disabled]="m.index === 0" (click)="move(m.index, -1)"><i class="fa-solid fa-arrow-up" aria-hidden="true"></i> Move up</button>
          <button role="menuitem" [disabled]="m.index === songs().length - 1" (click)="move(m.index, 1)"><i class="fa-solid fa-arrow-down" aria-hidden="true"></i> Move down</button>
        }
        @if (removable()) {
          <button role="menuitem" class="pl-menu-danger" (click)="menuAt.set(null); remove.emit(s)"><i class="fa-solid fa-xmark" aria-hidden="true"></i> {{ removeLabel() }}</button>
        }
      </li>
    }
  }`,
})
export class TrackListComponent {
  protected readonly views = inject(ViewService);
  protected readonly actions = inject(LibraryActionsService);
  protected readonly dl = inject(DownloadsService);
  protected readonly share = inject(ShareService);
  protected readonly isPod = (s: SongData) => String(s.id).startsWith('pod:');
  protected readonly dlIcon = (s: SongData) => dlMenuIcon(this.dl.state(s)?.status);
  protected readonly dlLabel = (s: SongData) => dlMenuLabel(this.dl.state(s));
  private readonly storage = inject(StorageService);
  private readonly ui = inject(UiStateService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  readonly songs = input.required<SongData[]>();
  readonly showCovers = input(true);
  readonly showAlbum = input(true);
  readonly removable = input(false);
  /** ⋯ menu per song (playlist pages) instead of the inline Play next / Save / Remove icons. */
  readonly menu = input(false);
  readonly reorderable = input(false);
  /** Numbers shown next to the songs (a filtered list keeps each song's place in the whole list). */
  readonly numbers = input<number[] | null>(null);
  readonly removeLabel = input('Remove from this playlist');
  readonly play = output<number>();
  readonly remove = output<SongData>();
  readonly reorder = output<TrackMove>();

  protected readonly fallback = FALLBACK_IMAGE;
  protected readonly time = time;
  protected readonly key = (s: SongData) => this.actions.episodeItem(s).id;

  private readonly currentId = computed(() => {
    this.ui.nowSong();
    const h = this.storage.getPlaysongData();
    return String(h[h.length - 1] ?? '');
  });
  protected isCurrent = (s: SongData) => String(s.id) === this.currentId();

  // ---------- ⋯ menu ----------
  protected readonly menuAt = signal<{ index: number; x: number; y: number } | null>(null);
  private readonly navMenu = inject(NavStackService).overlay('menu', () => !!this.menuAt(), () => this.menuAt.set(null)); // Back closes it

  protected openMenu(event: MouseEvent, index: number): void {
    event.stopPropagation();
    if (this.menuAt()?.index === index) return this.menuAt.set(null);
    const r = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const x = Math.max(8, Math.min(r.right - 220, window.innerWidth - 228));
    this.menuAt.set({ index, x, y: r.bottom + 4 });
    // Measure the real menu once drawn and keep it ABOVE the player bar (+ phone tab bar), flipping up if needed
    // (user 2026-12-14: the menu went under the player bar on phones).
    setTimeout(() => {
      const el = this.host.nativeElement.querySelector<HTMLElement>('.pl-menu');
      if (!el) return;
      const bar = document.getElementById('playingBar')?.getBoundingClientRect();
      const limit = (bar && bar.top > 0 ? bar.top : window.innerHeight) - 8;
      const h = el.offsetHeight;
      let y = r.bottom + 4;
      if (y + h > limit) y = r.top - 4 - h >= 8 ? r.top - 4 - h : Math.max(8, limit - h);
      el.style.maxHeight = `${Math.max(120, limit - 8)}px`;
      if (y !== r.bottom + 4) this.menuAt.set({ index, x, y });
      el.querySelector<HTMLElement>('button')?.focus(); // keyboard: the first item
    });
  }

  protected savePicker(event: Event, s: SongData): void {
    this.menuAt.set(null);
    this.actions.openPicker(event, [s]);
  }

  protected move(index: number, by: -1 | 1): void {
    const to = index + by;
    if (to < 0 || to >= this.songs().length) return;
    this.reorder.emit({ from: index, to });
    if (this.menuAt()) this.menuAt.set({ ...this.menuAt()!, index: to });
    // keep keyboard focus on the moved song
    setTimeout(() => this.rowEl(to)?.focus());
  }

  protected rowKey(event: KeyboardEvent, index: number): void {
    if (event.target !== event.currentTarget) return;
    if (event.key === 'Enter') this.play.emit(index);
    else if (this.reorderable() && event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      event.preventDefault();
      this.move(index, event.key === 'ArrowUp' ? -1 : 1);
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      this.rowEl(index + (event.key === 'ArrowUp' ? -1 : 1))?.focus();
    }
  }

  private rowEl(index: number): HTMLElement | null {
    return this.host.nativeElement.querySelectorAll<HTMLElement>(':scope > .ytm-track')[index] ?? null;
  }

  // ---------- drag to reorder (pointer events: mouse, pen and touch; engine in ui/drag-reorder.ts) ----------
  private readonly dragger = new DragReorder({
    zone: inject(NgZone),
    rows: () => [...this.host.nativeElement.querySelectorAll<HTMLElement>(':scope > .ytm-track')],
    lifted: () => this.menuAt.set(null),
    drop: (from, to) => {
      this.reorder.emit({ from, to });
      setTimeout(() => this.rowEl(to)?.focus({ preventScroll: true }));
    },
  });

  constructor() {
    inject(DestroyRef).onDestroy(() => this.dragger.destroy());
  }

  protected rowClick(index: number): void {
    if (this.dragger.justDragged) return;
    this.play.emit(index);
  }

  /** Mouse: anywhere on the row (after a few px). Touch / pen: only the ≡ handle (the row scrolls the page). */
  protected down(event: PointerEvent, index: number, grip: boolean): void {
    if (!this.reorderable()) return;
    if (!grip && (event.target as HTMLElement).closest('button, a, input, .pl-grip')) return;
    this.dragger.begin(event, index, grip);
  }
}
