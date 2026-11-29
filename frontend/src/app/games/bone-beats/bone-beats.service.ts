// Bone Beats around the game itself: opening it (from Home, the gear menu, Now Playing), the player events it needs
// (subscribed once here: PlayerService has no unsubscribe), the settings (difficulty, audio-latency offset) and the
// best score per song: localStorage `boneBeatsLS` on this device + the user's preference key `boneBeats`
// (PreferencesService → /api/v1/me/preferences), merged: the higher score wins.
import { Injectable, inject, signal } from '@angular/core';
import { PreferencesService } from '../../core/preferences.service';
import { UiStateService } from '../../core/ui-state.service';
import { PlayerService } from '../../playback/player.service';
import { ViewService } from '../../browse/view.service';
import { Difficulty } from './bone-beats-engine';

export interface BestScore {
  best: number;
  acc: number;
  at: number;
}

const BEST_KEY = 'boneBeatsLS';
const DIFF_KEY = 'boneBeatsDiffLS';
const OFFSET_KEY = 'boneBeatsOffsetLS';
const MAX_SONGS = 150; // the preferences object is limited to 64 KB on the server

const read = <T>(key: string, fallback: T): T => {
  try {
    const v = localStorage.getItem(key);
    return v === null ? fallback : (JSON.parse(v) as T);
  } catch {
    return fallback;
  }
};
const write = (key: string, v: unknown) => {
  try {
    localStorage.setItem(key, JSON.stringify(v));
  } catch {}
};

@Injectable({ providedIn: 'root' })
export class BoneBeatsService {
  private readonly prefs = inject(PreferencesService);
  private readonly ui = inject(UiStateService);
  private readonly player = inject(PlayerService);
  private readonly views = inject(ViewService);

  readonly difficulty = signal<Difficulty>(read<Difficulty>(DIFF_KEY, 'normal'));
  /** Audio latency (ms): how much later the sound reaches the ears than the player's clock says (−150 … +150). */
  readonly offsetMs = signal<number>(Math.max(-150, Math.min(150, Math.round(read<number>(OFFSET_KEY, 0)) || 0)));
  /** performance.now() of the last "song ended" event, and the song it was. */
  ended = { at: 0, id: '' };
  /** Last known song length (s), from the player's time updates. */
  duration = 0;

  constructor() {
    this.player.onEnded(() => (this.ended = { at: performance.now(), id: this.songKey() }));
    this.player.onTimeUpdate(({ duration }) => (this.duration = duration || 0));
  }

  /** Open the game page (main view). The song page / phone sheet makes room for it. */
  open(): void {
    if (window.matchMedia('(max-width: 768px)').matches && this.ui.panelExpanded()) this.player.closeNowPanel(); // collapses the phone sheet, never pauses
    this.views.open({ kind: 'bone-beats', title: 'Bone Beats' });
  }

  setDifficulty(d: Difficulty): void {
    this.difficulty.set(d);
    write(DIFF_KEY, d);
  }

  setOffset(ms: number): void {
    const v = Math.max(-150, Math.min(150, Math.round(ms)));
    this.offsetMs.set(v);
    write(OFFSET_KEY, v);
  }

  /** The key a song's best score is kept under. */
  songKey(): string {
    const s = this.ui.nowSong();
    return s ? String(s.id) : '';
  }

  best(key: string): BestScore | null {
    if (!key) return null;
    const local = read<Record<string, BestScore>>(BEST_KEY, {})[key];
    const remote = this.prefs.value().boneBeats?.[key];
    if (!local) return remote || null;
    if (!remote) return local;
    return remote.best > local.best ? remote : local;
  }

  /** Keep the score if it beats the best for this song. Returns true for a new best. */
  save(key: string, score: number, acc: number): boolean {
    if (!key) return false;
    const old = this.best(key);
    const device = read<Record<string, BestScore>>(BEST_KEY, {});
    const entry0: BestScore = { best: score, acc, at: Date.now() };
    // this device's own best (also when the account holds a higher one from another device)
    if (!device[key] || device[key].best < score) write(BEST_KEY, { ...device, [key]: entry0 });
    if (old && old.best >= score) return false;
    const entry: BestScore = { best: score, acc, at: Date.now() };
    const trim = (map: Record<string, BestScore>) => {
      const next = { ...map, [key]: entry };
      const keys = Object.keys(next);
      if (keys.length > MAX_SONGS) keys.sort((a, b) => next[a].at - next[b].at).slice(0, keys.length - MAX_SONGS).forEach((k) => delete next[k]);
      return next;
    };
    write(BEST_KEY, trim(read<Record<string, BestScore>>(BEST_KEY, {})));
    this.prefs.set('boneBeats', trim(this.prefs.value().boneBeats || {}));
    return true;
  }
}
