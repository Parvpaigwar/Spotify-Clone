import { Component, DestroyRef, ElementRef, NgZone, ViewEncapsulation, computed, inject } from '@angular/core';
import { DragReorder } from '../ui/drag-reorder';
import { SongId } from '../core/models';
import { PlayQueueService } from '../core/play-queue.service';
import { StorageService } from '../core/storage.service';
import { UiStateService } from '../core/ui-state.service';
import { PlaySongService } from '../playback/play-song.service';
import { RadioService } from '../playback/radio.service';

interface Row {
  id: SongId;
  name: string;
  singer: string;
  image: string;
  time: string;
}
const clock = (s?: number) => (s ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}` : '');
type Section = 'next' | 'context';

const SHOWN = 100; // a radio can hold hundreds of songs; the rest are counted, not drawn

// Queue view (full Now Playing view, "Queue" pane): Now playing, the Play next picks, then the context queue
// (album / playlist / radio / Liked Songs). Click a song to jump to it, ✕ to remove it, drag the ≡ handle on the right
// to reorder (pointer events: mouse, touch, pen; the other rows slide out of the way, ui/drag-reorder.ts). Data: PlayQueueService.
@Component({
  selector: 'section[app-queue]',
  encapsulation: ViewEncapsulation.None,
  host: { class: 'App__queue', 'aria-label': 'Queue' },
  template: `<div class="App__queue-head">
    <img src="/theme/pins/vinyl-hands.webp" alt="" aria-hidden="true" />
    <span>Queue</span>
    @if (ui.shuffle()) {<small class="App__queue-flag"><i class="fa-solid fa-shuffle" aria-hidden="true"></i> Shuffled</small>}
    @if (ui.repeat() !== 'off') {<small class="App__queue-flag"><i class="fa-solid fa-repeat" aria-hidden="true"></i> {{ ui.repeat() === 'one' ? 'This song' : 'On repeat' }}</small>}
  </div>
  <div class="App__queue-body">
    @if (now(); as n) {
      <h4 class="App__queue-label">Now playing</h4>
      <!-- same columns as the rows below: the equalizer sits in the ≡ handle's slot on the right -->
      <div class="App__queue-row is-now">
        <span class="App__queue-play">
          <img [src]="n.image" alt="" />
          <span class="App__queue-text"><b>{{ n.name }}</b><small>{{ n.singer }}@if (n.time) { • {{ n.time }}}</small></span>
        </span>
        <span class="App__queue-bars boneBars" aria-hidden="true"><i></i><i></i><i></i><i></i></span>
      </div>
    }
    @for (sec of sections(); track sec.key) {
      <h4 class="App__queue-label">{{ sec.title }}@if (sec.more) {<small> · {{ sec.total }} songs</small>}</h4>
      <ol class="App__queue-list" [attr.data-section]="sec.key">
        @for (s of sec.rows; track s.id; let i = $index) {
          <li class="App__queue-row" [attr.data-song-id]="s.id" (pointerdown)="dragStart($event, sec.key, i, false)">
            <button type="button" class="App__queue-play" (click)="jump(s.id)" [title]="'Play ' + s.name">
              <img [src]="s.image" alt="" loading="lazy" draggable="false" />
              <span class="App__queue-text"><b>{{ s.name }}</b><small>{{ s.singer }}@if (s.time) { • {{ s.time }}}</small></span>
            </button>
            <button type="button" class="App__queue-remove" [attr.aria-label]="'Remove ' + s.name + ' from the queue'" title="Remove" (click)="remove(s.id)">
              <i class="fa-solid fa-xmark" aria-hidden="true"></i>
            </button>
            <!-- ≡ handle on the right: press = drag at once (mouse, touch, pen); Alt+↑/↓ or ↑/↓ on it = one place -->
            <button type="button" class="App__queue-grip" [attr.aria-label]="'Drag to move ' + s.name" title="Drag to reorder"
                    (pointerdown)="dragStart($event, sec.key, i, true)" (click)="$event.stopPropagation()"
                    (keydown.arrowup)="nudge($event, sec.key, i, -1)" (keydown.arrowdown)="nudge($event, sec.key, i, 1)">
              <i class="fa-solid fa-grip-lines" aria-hidden="true"></i>
            </button>
          </li>
        }
      </ol>
      @if (sec.more) {<p class="App__queue-more">+ {{ sec.more }} more</p>}
    }
    @if (!sections().length) {
      <div class="App__queue-empty">
        <img src="/theme/pins/coffee-headphones.webp" alt="" aria-hidden="true" />
        <p><b>Nothing queued</b></p>
        <p>Use <i class="fa-solid fa-list" aria-hidden="true"></i> Play next on any song, or play an album or playlist. Until then the skeleton digs up the next song for you.</p>
      </div>
    }
  </div>`,
})
export class QueueComponent {
  protected readonly ui = inject(UiStateService);
  private readonly queue = inject(PlayQueueService);
  private readonly storage = inject(StorageService);
  private readonly songs = inject(PlaySongService);
  private readonly radio = inject(RadioService);
  private readonly host: HTMLElement = inject(ElementRef).nativeElement;

  protected readonly now = computed(() => {
    const s = this.ui.nowSong();
    return s ? { name: s.songName, singer: s.songSinger, image: s.songImage, time: clock(s.duration) } : null;
  });

  protected readonly sections = computed(() => {
    this.queue.changes();
    this.radio.version();
    this.ui.nowSong();
    const all = this.storage.getSongsFromLS();
    const byId = new Map(all.map((s) => [String(s.id), s]));
    const rows = (ids: SongId[]): Row[] =>
      ids
        .map((id) => byId.get(String(id)))
        .filter(Boolean)
        .map((s) => ({ id: s.id, name: s.songName, singer: s.songSinger, image: s.songImage, time: clock(s.duration) }));
    const out: { key: Section; title: string; rows: Row[]; total: number; more: number }[] = [];
    const next = rows(this.queue.peekUpNext());
    if (next.length) out.push({ key: 'next', title: 'Next in queue', rows: next, total: next.length, more: 0 });
    const context = rows(this.queue.upcoming());
    if (context.length) {
      const label = this.radio.label();
      out.push({
        key: 'context',
        title: label ? `Next from ${label}` : 'Next up',
        rows: context.slice(0, SHOWN),
        total: context.length,
        more: Math.max(0, context.length - SHOWN),
      });
    }
    return out;
  });

  protected jump(id: SongId): void {
    if (this.jumpOrNot()) return; // the click that ends a mouse drag on the row
    this.queue.jumpTo(id);
    this.songs.playSong(id);
  }

  protected remove(id: SongId): void {
    this.queue.removeUpcoming(id);
  }

  // ---------- drag to reorder (engine: ui/drag-reorder.ts; rows slide, transform only, outside Angular) ----------
  private readonly zone = inject(NgZone);
  private readonly draggers: Record<Section, DragReorder> = {
    next: this.dragger('next'),
    context: this.dragger('context'),
  };

  constructor() {
    inject(DestroyRef).onDestroy(() => Object.values(this.draggers).forEach((d) => d.destroy()));
  }

  private dragger(section: Section): DragReorder {
    return new DragReorder({ zone: this.zone, rows: () => this.itemsOf(section), drop: (from, to) => this.move(section, from, to) });
  }

  /** The ≡ handle (`grip`): drag at once. The row itself: a mouse may grab it too (touch on the row scrolls). */
  protected dragStart(event: PointerEvent, section: Section, from: number, grip: boolean): void {
    if (!grip && (event.target as HTMLElement).closest('.App__queue-remove, .App__queue-grip')) return;
    if (Object.values(this.draggers).some((d) => d.dragging)) return;
    this.draggers[section].begin(event, from, grip);
  }

  protected jumpOrNot(): boolean {
    return Object.values(this.draggers).some((d) => d.justDragged);
  }

  /** Keyboard: arrow up / down on the grip moves the song one place. */
  protected nudge(event: Event, section: Section, i: number, by: number): void {
    event.preventDefault();
    this.move(section, i, i + by);
    requestAnimationFrame(() => this.itemsOf(section)[i + by]?.querySelector<HTMLElement>('.App__queue-grip')?.focus());
  }

  private move(section: Section, from: number, to: number): void {
    if (to < 0) return;
    if (section === 'next') this.queue.moveUpNext(from, to);
    else this.queue.moveUpcoming(from, to);
  }

  private itemsOf(section: Section): HTMLElement[] {
    return [...this.host.querySelectorAll<HTMLElement>(`.App__queue-list[data-section="${section}"] > .App__queue-row`)];
  }
}
