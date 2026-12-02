import { Component, ElementRef, ViewEncapsulation, computed, inject, signal } from '@angular/core';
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
}
type Section = 'next' | 'context';

const SHOWN = 100; // a radio can hold hundreds of songs; the rest are counted, not drawn

// Queue view (full Now Playing view, "Queue" pane): Now playing, the Play next picks, then the context queue
// (album / playlist / radio / Liked Songs). Click a song to jump to it, ✕ to remove it, drag the grip to reorder
// (pointer events, so it works with a mouse and on touch screens). Data: PlayQueueService.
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
      <!-- same columns as the rows below: the equalizer sits in the drag-grip slot, so the covers line up -->
      <div class="App__queue-row is-now">
        <span class="App__queue-bars boneBars" aria-hidden="true"><i></i><i></i><i></i><i></i></span>
        <span class="App__queue-play">
          <img [src]="n.image" alt="" />
          <span class="App__queue-text"><b>{{ n.name }}</b><small>{{ n.singer }}</small></span>
        </span>
      </div>
    }
    @for (sec of sections(); track sec.key) {
      <h4 class="App__queue-label">{{ sec.title }}@if (sec.more) {<small> · {{ sec.total }} songs</small>}</h4>
      <ol class="App__queue-list" [attr.data-section]="sec.key">
        @for (s of sec.rows; track s.id; let i = $index) {
          <li class="App__queue-row" [attr.data-song-id]="s.id" [class.is-dragging]="drag()?.section === sec.key && drag()?.from === i"
              [class.is-drop-before]="dropLine(sec.key, i, sec.rows.length) === 'before'" [class.is-drop-after]="dropLine(sec.key, i, sec.rows.length) === 'after'">
            <button type="button" class="App__queue-grip" [attr.aria-label]="'Drag to move ' + s.name" title="Drag to reorder"
                    (pointerdown)="dragStart($event, sec.key, i)" (pointermove)="dragMove($event)" (pointerup)="dragEnd($event)" (pointercancel)="dragCancel()"
                    (keydown.arrowup)="nudge($event, sec.key, i, -1)" (keydown.arrowdown)="nudge($event, sec.key, i, 1)">
              <i class="fa-solid fa-grip-vertical" aria-hidden="true"></i>
            </button>
            <button type="button" class="App__queue-play" (click)="jump(s.id)" [title]="'Play ' + s.name">
              <img [src]="s.image" alt="" loading="lazy" />
              <span class="App__queue-text"><b>{{ s.name }}</b><small>{{ s.singer }}</small></span>
            </button>
            <button type="button" class="App__queue-remove" [attr.aria-label]="'Remove ' + s.name + ' from the queue'" title="Remove" (click)="remove(s.id)">
              <i class="fa-solid fa-xmark" aria-hidden="true"></i>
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
    return s ? { name: s.songName, singer: s.songSinger, image: s.songImage } : null;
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
        .map((s) => ({ id: s.id, name: s.songName, singer: s.songSinger, image: s.songImage }));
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
    this.queue.jumpTo(id);
    this.songs.playSong(id);
  }

  protected remove(id: SongId): void {
    this.queue.removeUpcoming(id);
  }

  // ---------- drag to reorder ----------
  protected readonly drag = signal<{ section: Section; from: number; to: number; startY: number } | null>(null);

  protected dragStart(event: PointerEvent, section: Section, from: number): void {
    if (event.button !== 0) return;
    event.preventDefault();
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    this.drag.set({ section, from, to: from, startY: event.clientY });
    this.rowOf(section, from)?.style.setProperty('--drag-y', '0px');
  }

  protected dragMove(event: PointerEvent): void {
    const d = this.drag();
    if (!d) return;
    const items = this.itemsOf(d.section);
    // Target = the dragged song's new index: how many of the other rows have their middle above the pointer
    let to = 0;
    items.forEach((el, i) => {
      if (i === d.from) return;
      const r = el.getBoundingClientRect();
      if (r.top + r.height / 2 < event.clientY) to++;
    });
    items[d.from]?.style.setProperty('--drag-y', `${event.clientY - d.startY}px`);
    // Keep the list scrolling while dragging near its edges
    const body = this.host.querySelector<HTMLElement>('.App__queue-body');
    const box = body.getBoundingClientRect();
    if (event.clientY < box.top + 30) body.scrollTop -= 8;
    if (event.clientY > box.bottom - 30) body.scrollTop += 8;
    if (to !== d.to) this.drag.set({ ...d, to });
  }

  /** Where the drop line shows: before row i, or after the last row. */
  protected dropLine(section: Section, i: number, count: number): 'before' | 'after' | null {
    const d = this.drag();
    if (!d || d.section !== section || d.to === d.from) return null;
    // index among the other rows → the row it lands before (skipping the dragged one)
    const others = [...Array(count).keys()].filter((k) => k !== d.from);
    if (d.to >= others.length) return i === others[others.length - 1] ? 'after' : null;
    return i === others[d.to] ? 'before' : null;
  }

  protected dragEnd(event: PointerEvent): void {
    const d = this.drag();
    if (!d) return;
    this.rowOf(d.section, d.from)?.style.removeProperty('--drag-y');
    this.drag.set(null);
    if (d.to !== d.from) this.move(d.section, d.from, d.to);
  }

  protected dragCancel(): void {
    const d = this.drag();
    if (d) this.rowOf(d.section, d.from)?.style.removeProperty('--drag-y');
    this.drag.set(null);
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

  private rowOf(section: Section, i: number): HTMLElement | undefined {
    return this.itemsOf(section)[i];
  }
}
