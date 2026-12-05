import { Component, ElementRef, computed, inject, input, output, signal } from '@angular/core';
import { SongData } from '../core/models';
import { FALLBACK_IMAGE } from '../core/media';
import { StorageService } from '../core/storage.service';
import { UiStateService } from '../core/ui-state.service';
import { LibraryActionsService } from './library-actions.service';
import { ViewService } from './view.service';
import { NavStackService } from '../core/nav-stack.service';
import { DownloadsService, dlMenuIcon, dlMenuLabel } from '../playback/downloads/downloads.service';

const time = (s?: number) => (s ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}` : '');

/** A finished drag (or Move up / down): the song at `from` now sits at `to`. */
export interface TrackMove {
  from: number;
  to: number;
}

interface Drag {
  pointerId: number;
  from: number;
  startY: number;
  active: boolean;
  rows: DOMRect[];
  to: number;
  offset: number;
  scroller: HTMLElement | null;
  scrollStart: number;
}

// Numbered song rows for album / playlist / artist / library pages (≈ SimpMusic's song rows).
// Click a row = play the list from there (album order, then continues). Artist and album names open their pages.
// Playlist pages (`[menu]`) get a ⋯ menu per song instead of the inline icons, and `[reorderable]` lists can be
// dragged into a new order: mouse anywhere on the row, touch on the grip; keyboard: Alt+↑/↓ or Move up / down in
// the menu. The list only reports the move (`reorder`); the page applies and saves it.
@Component({
  selector: 'ol[app-track-list]',
  host: {
    class: 'ytm-tracks',
    '[class.pl-tracks]': 'menu()',
    '[class.is-dragging]': 'dragFrom() !== null',
    '(document:click)': 'menuAt.set(null)',
    '(document:keydown.escape)': 'menuAt.set(null)',
  },
  template: `@for (s of songs(); track s.id; let i = $index) {
    <li class="ytm-track" [class.is-current]="isCurrent(s)" [class.is-dragged]="dragFrom() === i"
        [class.is-drop-before]="dropAt() === i && dragFrom() !== null && i < dragFrom()!"
        [class.is-drop-after]="dropAt() === i && dragFrom() !== null && i > dragFrom()!"
        [style.transform]="dragFrom() === i ? 'translateY(' + dragY() + 'px)' : null"
        [attr.data-song-id]="s.id" [attr.tabindex]="menu() ? 0 : null"
        (click)="rowClick(i)" (keydown)="rowKey($event, i)" (pointerdown)="down($event, i, false)">
      <span class="ytm-track-index">
        @if (reorderable()) {<span class="pl-grip" (pointerdown)="down($event, i, true)" aria-hidden="true" title="Drag to reorder"><i class="fa-solid fa-grip-vertical"></i></span>}
        <span class="pl-num">@if (isCurrent(s)) {<i class="fa-solid fa-volume-high" aria-hidden="true"></i>} @else {{{ numbers()?.[i] ?? i + 1 }}}</span>
      </span>
      @if (showCovers()) {<img class="ytm-track-cover" [src]="s.image || fallback" alt="" loading="lazy" draggable="false" (error)="$any($event.target).src = fallback" />}
      <span class="ytm-track-main">
        <b>{{ s.name }}</b>
        <small>
          @if (dl.isDownloaded(s)) {<i class="fa-solid fa-circle-arrow-down dl-badge" aria-label="Downloaded" title="Downloaded"></i> }
          @if (s.artists?.length) {
            @for (a of s.artists; track $index; let last = $last) {
              @if (a.browseId) {<button class="ytm-link" (click)="$event.stopPropagation(); views.open({ kind: 'artist', id: a.browseId })">{{ a.name }}</button>} @else {<span>{{ a.name }}</span>}@if (!last) {<span>, </span>}
            }
          } @else {{{ s.singer }}}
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
    const height = 44 * (3 + (this.reorderable() ? 2 : 0) + (this.removable() ? 1 : 0));
    const y = r.bottom + 4 + height > window.innerHeight ? Math.max(8, r.top - 4 - height) : r.bottom + 4;
    this.menuAt.set({ index, x: Math.max(8, Math.min(r.right - 220, window.innerWidth - 228)), y });
    // keyboard: focus the first item
    setTimeout(() => this.host.nativeElement.querySelector<HTMLElement>('.pl-menu button')?.focus());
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

  // ---------- drag to reorder (pointer events: mouse, pen and touch) ----------
  protected readonly dragFrom = signal<number | null>(null);
  protected readonly dropAt = signal<number | null>(null);
  protected readonly dragY = signal(0);
  private drag: Drag | null = null;
  private justDragged = false;
  private raf = 0;

  protected rowClick(index: number): void {
    if (this.justDragged) return;
    this.play.emit(index);
  }

  protected down(event: PointerEvent, index: number, grip: boolean): void {
    if (!this.reorderable() || event.button !== 0 || this.drag) return;
    // touch / pen drag only from the grip (the rest of the row scrolls the page); a mouse can grab the whole row
    if (!grip && event.pointerType !== 'mouse') return;
    if ((event.target as HTMLElement).closest('button, a, input')) return;
    if (grip) event.stopPropagation();
    const rows = [...this.host.nativeElement.querySelectorAll<HTMLElement>(':scope > .ytm-track')].map((r) => r.getBoundingClientRect());
    const scroller = this.host.nativeElement.closest<HTMLElement>('.App__main-view');
    this.drag = { pointerId: event.pointerId, from: index, startY: event.clientY, active: false, rows, to: index, offset: 0, scroller, scrollStart: scroller?.scrollTop ?? 0 };
    if (grip) {
      event.preventDefault();
      this.start();
    }
    window.addEventListener('pointermove', this.moveHandler, { passive: false });
    window.addEventListener('pointerup', this.upHandler);
    window.addEventListener('pointercancel', this.upHandler);
  }

  private start(): void {
    const d = this.drag!;
    d.active = true;
    this.menuAt.set(null);
    this.dragFrom.set(d.from);
    this.dropAt.set(d.from);
    this.dragY.set(0);
    document.body.classList.add('pl-dragging');
    this.autoScroll();
  }

  private lastY = 0;
  private readonly moveHandler = (event: PointerEvent) => {
    const d = this.drag;
    if (!d || event.pointerId !== d.pointerId) return;
    this.lastY = event.clientY;
    if (!d.active) {
      if (Math.abs(event.clientY - d.startY) < 6) return;
      this.start();
    }
    event.preventDefault();
    this.update();
  };

  private update(): void {
    const d = this.drag!;
    const scrolled = (d.scroller?.scrollTop ?? 0) - d.scrollStart;
    const y = this.lastY + scrolled; // pointer in the list's coordinates at drag start
    this.dragY.set(y - d.startY);
    let to = 0;
    d.rows.forEach((r, i) => {
      if (y > r.top + r.height / 2) to = i;
    });
    // moving up: the drop target is the first row whose middle is below the pointer
    if (y < d.startY) to = Math.min(d.from, d.rows.findIndex((r) => y < r.top + r.height / 2));
    if (to < 0) to = d.rows.length - 1;
    d.to = to;
    this.dropAt.set(to);
  }

  /** Scroll the page while dragging near its top / bottom edge. */
  private autoScroll(): void {
    cancelAnimationFrame(this.raf);
    const tick = () => {
      const d = this.drag;
      if (!d?.active) return;
      const s = d.scroller;
      if (s) {
        const box = s.getBoundingClientRect();
        const edge = 70;
        const speed = this.lastY < box.top + edge ? -12 : this.lastY > box.bottom - edge ? 12 : 0;
        if (speed && this.lastY) {
          s.scrollTop += speed;
          this.update();
        }
      }
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }

  private readonly upHandler = (event: PointerEvent) => {
    const d = this.drag;
    if (!d || event.pointerId !== d.pointerId) return;
    window.removeEventListener('pointermove', this.moveHandler);
    window.removeEventListener('pointerup', this.upHandler);
    window.removeEventListener('pointercancel', this.upHandler);
    cancelAnimationFrame(this.raf);
    this.drag = null;
    this.lastY = 0;
    document.body.classList.remove('pl-dragging');
    this.dragFrom.set(null);
    this.dropAt.set(null);
    this.dragY.set(0);
    if (!d.active) return;
    // the click that follows a drag must not play the row
    this.justDragged = true;
    setTimeout(() => (this.justDragged = false));
    if (event.type === 'pointerup' && d.to !== d.from) {
      this.reorder.emit({ from: d.from, to: d.to });
      setTimeout(() => this.rowEl(d.to)?.focus({ preventScroll: true }));
    }
  };
}
