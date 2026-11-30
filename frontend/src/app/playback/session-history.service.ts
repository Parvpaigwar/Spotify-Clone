// Previous / Next through what the listener actually played this session, like a browser's back / forward
// (user bug 2026-11-30: "previous, previous, previous just repeats two songs").
// The old Previous used playSongDataLS, which is DEDUPED (playing a song moves it to the end), so going back
// ping-ponged between the last two songs. Here:
//  - `list` = song ids in play order (duplicates allowed), `cursor` = the one playing now;
//  - a song started normally (card, search, autoplay, queue) is recorded after the cursor; anything that was ahead
//    of the cursor (songs we had gone back past) is dropped, like a new page after going back in a browser;
//  - Previous / Next step the cursor and play that song WITHOUT recording it again.
// Saved per account in localStorage (`marrowSessionLS:<user id | local>`), so it survives a reload.
import { Injectable, effect, inject, untracked } from '@angular/core';
import { AccountService } from '../core/account.service';
import { StorageService } from '../core/storage.service';

const MAX = 300;
type Saved = { list: string[]; cursor: number };

@Injectable({ providedIn: 'root' })
export class SessionHistoryService {
  private readonly account = inject(AccountService);
  private readonly storage = inject(StorageService);

  private list: string[] = [];
  private cursor = -1;
  private key = '';

  constructor() {
    // The list belongs to the account: load it at startup and after every login / logout
    effect(() => {
      const id = this.account.user()?.id;
      untracked(() => this.load(`marrowSessionLS:${id ?? 'local'}`));
    });
  }

  /** A song started normally: it becomes the newest entry (the forward part is dropped). */
  record(id: string): void {
    if (this.list[this.cursor] === id) return; // the same song again (restart, reload after a failed link …)
    this.list = this.list.slice(0, this.cursor + 1);
    this.list.push(id);
    if (this.list.length > MAX) this.list.splice(0, this.list.length - MAX);
    this.cursor = this.list.length - 1;
    this.save();
  }

  /** Step back to the previous playable song; undefined at the start of the session. */
  back(canPlay?: (id: string) => boolean): string | undefined {
    this.adopt();
    for (let i = this.cursor - 1; i >= 0; i--) {
      if (canPlay && !canPlay(this.list[i])) continue;
      this.cursor = i;
      this.save();
      return this.list[i];
    }
    return undefined;
  }

  /** After going back: step forward to the next playable song we had played; undefined = nothing ahead. */
  forward(canPlay?: (id: string) => boolean): string | undefined {
    this.adopt();
    for (let i = this.cursor + 1; i < this.list.length; i++) {
      if (canPlay && !canPlay(this.list[i])) continue;
      this.cursor = i;
      this.save();
      return this.list[i];
    }
    return undefined;
  }

  /** For tests / debugging. */
  snapshot(): Saved {
    return { list: [...this.list], cursor: this.cursor };
  }

  // The song in the player bar is the source of truth for "now": if it isn't the cursor's (first run, a song
  // started before this service existed), record it so Previous starts from the right place.
  private adopt(): void {
    const history = this.storage.getPlaysongData();
    const now = history[history.length - 1];
    if (now === undefined) return;
    const id = String(now);
    if (this.list[this.cursor] === id) return;
    const at = this.list.lastIndexOf(id);
    if (at >= 0) {
      this.cursor = at;
      this.save();
    } else this.record(id);
  }

  private load(key: string): void {
    this.key = key;
    try {
      const saved: Saved = JSON.parse(localStorage.getItem(key) || 'null');
      if (saved && Array.isArray(saved.list)) {
        this.list = saved.list.map(String).slice(-MAX);
        this.cursor = Math.min(Math.max(-1, saved.cursor | 0), this.list.length - 1);
        return;
      }
    } catch {}
    this.list = [];
    this.cursor = -1;
  }

  private save(): void {
    try {
      localStorage.setItem(this.key, JSON.stringify({ list: this.list, cursor: this.cursor }));
    } catch {}
  }
}
