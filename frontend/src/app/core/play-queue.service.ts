// Two queues, like Spotify:
//  - "Play next" (upNext): songs you picked with the card's Play next button. They always come first
//    (newest pick first) and survive clicking another card or starting Liked Songs.
//  - the context queue: a playlist being played in order (e.g. Liked Songs).
// When both are empty, "next" falls back to the up-next picker (up-next.service.ts).
//
// Shuffle (PlaybackModeService → setShuffle): the songs still to come in the context queue are shuffled in place
// (so the queue view always shows the real order); turning it off puts them back in their original order.
// Repeat all: nextInQueue({ loop: true }) starts the context queue again from the top when it runs out.
// Play next picks are never shuffled: they are explicit "play this next" choices.
import { Injectable, signal } from '@angular/core';
import { SongId } from './models';

const shuffleInPlace = <T>(list: T[]): T[] => {
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
};

const move = <T>(list: T[], from: number, to: number) => {
  if (from === to || from < 0 || from >= list.length) return false;
  const [item] = list.splice(from, 1);
  list.splice(Math.max(0, Math.min(to, list.length)), 0, item);
  return true;
};

@Injectable({ providedIn: 'root' })
export class PlayQueueService {
  private upNext: string[] = [];
  private queue: SongId[] = [];
  private original: SongId[] = []; // the context queue in its unshuffled order
  private position = -1;
  private shuffled = false;
  private upNextListeners = new Set<(ids: string[]) => void>();

  /** Bumped on every change to either queue (the queue view and Up next list re-render on it). */
  readonly changes = signal(0);
  private changed(): void {
    this.changes.update((n) => n + 1);
  }

  // Subscribe to "Play next" changes (add, remove, or a song leaving it because it's about to play)
  onUpNextChange(cb: (ids: string[]) => void) {
    return this.upNextListeners.add(cb);
  }

  private upNextChanged(): void {
    this.changed();
    this.upNextListeners.forEach((cb) => cb([...this.upNext]));
  }

  /** The "Play next" picks, in the order they'll play. */
  peekUpNext(): string[] {
    return [...this.upNext];
  }

  isInUpNext(id: SongId): boolean {
    return this.upNext.includes(String(id));
  }

  setQueue(ids: SongId[]): void {
    this.queue = [...ids];
    this.original = [...ids];
    this.position = 0;
    if (this.shuffled) this.shuffleUpcoming();
    this.changed();
  }

  /** A context queue (Liked Songs, an album, a radio) is active. */
  hasContext(): boolean {
    return this.position >= 0 && this.queue.length > 0;
  }

  /** Songs left in the context queue after the current one (radio loads more when this gets low). */
  remaining(): number {
    return this.position >= 0 ? Math.max(0, this.queue.length - 1 - this.position) : 0;
  }

  /** The context queue (for the Up next list in the Now Playing panel). */
  upcoming(): SongId[] {
    return this.position >= 0 ? this.queue.slice(this.position + 1) : [];
  }

  /** Add songs at the end of the context queue (endless radio). Songs already queued are skipped.
   *  While shuffled, each new song lands at a random place among the songs still to come. */
  appendToQueue(ids: SongId[]): void {
    if (this.position < 0) return;
    const known = new Set(this.queue.map(String));
    const fresh = ids.filter((id) => !known.has(String(id)));
    this.original.push(...fresh);
    for (const id of fresh) {
      if (!this.shuffled) this.queue.push(id);
      else this.queue.splice(this.position + 1 + Math.floor(Math.random() * (this.queue.length - this.position)), 0, id);
    }
    this.changed();
  }

  /** Jump to a song further down (Up next list): it becomes the current song, the songs before it are dropped. */
  jumpTo(id: SongId): void {
    if (this.isInUpNext(id)) return this.removeFromUpNext(id);
    const i = this.queue.findIndex((queued, index) => index > this.position && String(queued) === String(id));
    if (i > this.position) {
      const dropped = new Set(this.queue.splice(this.position + 1, i - this.position - 1).map(String));
      this.original = this.original.filter((o) => !dropped.has(String(o)));
      this.position += 1;
    }
    this.changed();
  }

  clearQueue(): void {
    this.queue = [];
    this.original = [];
    this.position = -1;
    this.changed();
  }

  // Put a song at the front of "Play next" (a song already waiting moves to the front)
  playNext(id: SongId): void {
    this.upNext = [String(id), ...this.upNext.filter((queued) => queued !== String(id))];
    this.upNextChanged();
  }

  removeFromUpNext(id: SongId): void {
    if (!this.isInUpNext(id)) return;
    this.upNext = this.upNext.filter((queued) => queued !== String(id));
    this.upNextChanged();
  }

  /** Remove a waiting song (queue view): from Play next, or from the songs still to come in the context queue. */
  removeUpcoming(id: SongId): void {
    if (this.isInUpNext(id)) return this.removeFromUpNext(id);
    const i = this.queue.findIndex((queued, index) => index > this.position && String(queued) === String(id));
    if (i < 0) return;
    this.queue.splice(i, 1);
    this.original = this.original.filter((o) => String(o) !== String(id));
    this.changed();
  }

  /** Drag to reorder inside "Play next" (indexes into peekUpNext()). */
  moveUpNext(from: number, to: number): void {
    if (move(this.upNext, from, to)) this.upNextChanged();
  }

  /** Drag to reorder the songs still to come in the context queue (indexes into upcoming()).
   *  The new order becomes the "original" one too, so turning shuffle off keeps the listener's choice. */
  moveUpcoming(from: number, to: number): void {
    const upcoming = this.upcoming();
    if (!move(upcoming, from, to)) return;
    this.queue.splice(this.position + 1, upcoming.length, ...upcoming);
    this.original = [...this.queue];
    this.changed();
  }

  // ---------- shuffle ----------
  isShuffled(): boolean {
    return this.shuffled;
  }

  setShuffle(on: boolean): void {
    if (on === this.shuffled) return;
    this.shuffled = on;
    if (this.position < 0) return this.changed();
    if (on) this.shuffleUpcoming();
    else {
      // Back to the original order for the songs still to come
      const rest = new Set(this.upcoming().map(String));
      const ordered = this.original.filter((id) => rest.has(String(id)));
      this.queue.splice(this.position + 1, ordered.length, ...ordered);
    }
    this.changed();
  }

  private shuffleUpcoming(): void {
    const rest = shuffleInPlace(this.upcoming());
    this.queue.splice(this.position + 1, rest.length, ...rest);
  }

  // The song after the current one, without taking it (used to warm the cache), or undefined
  peekQueue(): SongId | undefined {
    return this.upNext[0] ?? (this.position >= 0 ? this.queue[this.position + 1] : undefined);
  }

  // canPlay(id): false = can't play it right now (e.g. a YouTube song while the page is hidden).
  // Such songs are skipped over but stay queued, in order, for later.
  // loop (repeat all): when the context queue has run out, it starts again from the top (reshuffled when shuffling).
  nextInQueue(canPlay: (id: SongId) => boolean = () => true, { loop = false }: { loop?: boolean } = {}): SongId | undefined {
    const i = this.upNext.findIndex((id) => canPlay(id));
    if (i >= 0) {
      const [id] = this.upNext.splice(i, 1);
      this.upNextChanged();
      return id;
    }
    if (this.position >= 0 && this.position < this.queue.length - 1) {
      const p = this.queue.findIndex((id, index) => index > this.position && canPlay(id));
      if (p < 0) return undefined; // only songs that have to wait: keep them
      // Move the playable song right after the current one, so the skipped ones still come after it
      const [id] = this.queue.splice(p, 1);
      this.position += 1;
      this.queue.splice(this.position, 0, id);
      this.changed();
      return id;
    }
    if (loop && this.position >= 0 && this.queue.length) {
      // Repeat all: next lap of the same context queue
      const last = this.queue[this.position];
      this.queue = this.shuffled ? shuffleInPlace([...this.queue]) : [...this.original];
      if (this.shuffled && this.queue.length > 1 && String(this.queue[0]) === String(last)) this.queue.push(this.queue.shift());
      const p = this.queue.findIndex((id) => canPlay(id));
      if (p >= 0) {
        const [id] = this.queue.splice(p, 1);
        this.queue.unshift(id);
        this.position = 0;
        this.changed();
        return id;
      }
      this.position = this.queue.length - 1;
      return undefined;
    }
    this.clearQueue();
    return undefined;
  }
}
