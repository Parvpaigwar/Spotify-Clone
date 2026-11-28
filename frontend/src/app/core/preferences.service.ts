// The listener's preferences, kept on Marrow's server per user (GET/PATCH /api/v1/me/preferences) with a
// localStorage copy (marrowPrefsLS) so they apply instantly at startup and also work offline / logged out.
// Keys (each owned by one feature; values are plain JSON):
//   style          { vehicle: string, mood: string } | null   — fixed ride + colours (null = change with each song)
//   playback       { shuffle: boolean, repeat: 'off' | 'all' | 'one' }
//   playlistOrders { [playlistKey: string]: string[] }         — custom song order of built-in mixes / Liked Songs
//   home           { ... }                                      — home page options
//   whatsNewSeenAt number (ms)                                  — last time the bell's page was opened
//   nowPlayingSize 'half' | 'full'
import { Injectable, effect, inject, signal, untracked } from '@angular/core';
import { AccountService } from './account.service';
import { YtMusicApi } from './ytmusic';

export interface Preferences {
  style?: { vehicle: string; mood: string } | null;
  playback?: { shuffle: boolean; repeat: 'off' | 'all' | 'one' };
  playlistOrders?: Record<string, string[]>;
  home?: Record<string, unknown>;
  whatsNewSeenAt?: number;
  nowPlayingSize?: 'half' | 'full';
  [key: string]: unknown;
}

const KEY = 'marrowPrefsLS';
const SAVE_DELAY = 600; // ms: several quick changes → one PATCH

const readLocal = (): Preferences => {
  try {
    return JSON.parse(localStorage.getItem(KEY)) || {};
  } catch {
    return {};
  }
};

@Injectable({ providedIn: 'root' })
export class PreferencesService {
  private readonly api = inject(YtMusicApi);
  private readonly account = inject(AccountService);

  /** Current preferences (local copy first, then the server's once it answered). */
  readonly value = signal<Preferences>(readLocal());
  private pending: Preferences = {};
  private timer: any = null;

  constructor() {
    // Load from the server at startup and after every login / logout
    effect(() => {
      this.account.changes();
      untracked(() => this.load());
    });
  }

  get<K extends keyof Preferences>(key: K): Preferences[K] {
    return this.value()[key];
  }

  /** Change one key: applied at once, saved locally, sent to the server shortly after. */
  set<K extends keyof Preferences>(key: K, v: Preferences[K]): void {
    const next = { ...this.value(), [key]: v };
    this.value.set(next);
    this.saveLocal(next);
    this.pending[key] = v;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), SAVE_DELAY);
  }

  private async load(): Promise<void> {
    try {
      const { preferences } = await this.api.preferences();
      // Keys changed locally but not yet sent win over the server's copy
      const merged = { ...readLocal(), ...preferences, ...this.pending };
      this.value.set(merged);
      this.saveLocal(merged);
    } catch {
      // server down / not logged in on a server without guests: keep the local copy
    }
  }

  private async flush(): Promise<void> {
    const patch = this.pending;
    this.pending = {};
    if (!Object.keys(patch).length) return;
    try {
      await this.api.savePreferences(patch);
    } catch {
      // kept locally; sent again with the next change
      this.pending = { ...patch, ...this.pending };
    }
  }

  private saveLocal(p: Preferences) {
    try {
      localStorage.setItem(KEY, JSON.stringify(p));
    } catch {}
  }
}
