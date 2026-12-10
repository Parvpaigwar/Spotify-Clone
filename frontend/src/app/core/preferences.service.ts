// The listener's preferences, kept on Marrow's server per user (GET/PATCH /api/v1/me/preferences) with a
// localStorage copy (marrowPrefsLS) so they apply instantly at startup and also work offline / logged out.
// Keys (each owned by one feature; values are plain JSON):
//   style          { vehicle: string, mood: string } | null   — fixed ride + colours (null = change with each song)
//   playback       { shuffle: boolean, repeat: 'off' | 'all' | 'one' }
//   playlistOrders { [playlistKey: string]: string[] }         — custom song order of built-in mixes / Liked Songs
//   home           { ... }                                      — home page options
//   whatsNewSeenAt number (ms)                                  — last time the bell's page was opened
//   nowPlayingSize 'half' | 'full'
//   appIcon        string                                      — chosen app / tab icon id (core/app-icons.ts; 'custom' = appIconCustom)
//   appIconCustom  string (server-only, POST me/app-icon)      — the listener's own icon picture URL (never PATCHed)
//   homeStyle      'classic' | 'bubbles'                        — home look (browse/bubbles/home-style.service.ts)
//   eq             EqSettings                                  — equalizer + the listener's presets (playback/equalizer/eq-model.ts)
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
  appIcon?: string;
  homeStyle?: 'classic' | 'bubbles';
  [key: string]: unknown;
}

const KEY = 'marrowPrefsLS';
// Keys changed on this device but not yet confirmed by the server (survives a reload: a change made just before a
// refresh must not be overwritten by the server's older copy when the page loads again).
const UNSYNCED_KEY = 'marrowPrefsUnsyncedLS';
const SAVE_DELAY = 600; // ms: several quick changes → one PATCH
// Keys of removed features: dropped from every copy (the server refuses unknown keys, so an unsent old key would
// block every later save). boneBeats = the Bone Beats game, removed 2026-12-02.
const REMOVED_KEYS = ['boneBeats'];
// The removed game's own device keys, deleted once at startup.
const REMOVED_LS = ['boneBeatsLS', 'boneBeatsOffsetLS', 'boneBeatsDiffLS'];

const withoutRemoved = (p: Preferences): Preferences => {
  if (!p || typeof p !== 'object') return {};
  for (const k of REMOVED_KEYS) delete p[k];
  return p;
};

const readLocal = (): Preferences => {
  try {
    return withoutRemoved(JSON.parse(localStorage.getItem(KEY)) || {});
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
  private pending: Preferences = this.readUnsynced();
  /** Keys changed here that the server hasn't confirmed yet (e.g. the equalizer's "Saved ✓"). */
  readonly unsynced = signal<string[]>(Object.keys(this.pending));
  private timer: any = null;

  constructor() {
    try {
      for (const k of REMOVED_LS) localStorage.removeItem(k);
    } catch {}
    // Leaving the page: send what's still waiting (keepalive survives the unload)
    const away = () => this.flush(true);
    window.addEventListener('pagehide', away);
    document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && away());
    // Load from the server at startup, after every login / logout and when the server is reachable again (keys
    // changed offline are sent then: load() flushes them)
    effect(() => {
      this.account.changes();
      this.account.reconnects();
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
    this.saveUnsynced();
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), SAVE_DELAY);
  }

  /** A key only the server writes (appIconCustom): taken into the copy here, never sent back with PATCH. */
  adopt(key: string, v: unknown): void {
    const next = { ...this.value() };
    if (v === null || v === undefined) delete next[key];
    else next[key] = v;
    this.value.set(next);
    this.saveLocal(next);
  }

  private async load(): Promise<void> {
    try {
      const { preferences } = await this.api.preferences();
      // Keys changed locally but not yet sent win over the server's copy
      const merged = withoutRemoved({ ...readLocal(), ...preferences, ...this.pending });
      if (!('appIconCustom' in preferences)) delete merged['appIconCustom']; // server-only: the server's copy decides
      this.value.set(merged);
      this.saveLocal(merged);
      if (Object.keys(this.pending).length) this.flush(); // changes from before the reload: send them now
    } catch {
      // server down / not logged in on a server without guests: keep the local copy
    }
  }

  private async flush(leaving = false): Promise<void> {
    clearTimeout(this.timer);
    const patch = this.pending;
    if (!Object.keys(patch).length) return;
    if (leaving) {
      // The page is going away: a keepalive request finishes even after unload. Keys stay "unsynced" until a
      // later load confirms them, so nothing is lost if it doesn't arrive.
      this.api.savePreferencesOnExit(patch);
      return;
    }
    this.pending = {};
    try {
      await this.api.savePreferences(patch);
      // confirmed: forget the keys that weren't changed again meanwhile
      for (const k of Object.keys(patch)) if (!(k in this.pending)) delete this.pending[k];
    } catch {
      // kept; sent again with the next change / load
      this.pending = { ...patch, ...this.pending };
    }
    this.saveUnsynced();
  }

  private readUnsynced(): Preferences {
    try {
      return withoutRemoved(JSON.parse(localStorage.getItem(UNSYNCED_KEY)) || {});
    } catch {
      return {};
    }
  }

  /** Send waiting changes now (a "Save" button); normally they go 600 ms after the last change. */
  flushNow(): void {
    this.flush();
  }

  private saveUnsynced() {
    const keys = Object.keys(this.pending);
    if (keys.join() !== this.unsynced().join()) this.unsynced.set(keys);
    try {
      if (Object.keys(this.pending).length) localStorage.setItem(UNSYNCED_KEY, JSON.stringify(this.pending));
      else localStorage.removeItem(UNSYNCED_KEY);
    } catch {}
  }

  private saveLocal(p: Preferences) {
    try {
      localStorage.setItem(KEY, JSON.stringify(p));
    } catch {}
  }
}
