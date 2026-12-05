// Sleep timer (2026-12-05, user: "if I set 1 hour, after exactly one hour the music stops by itself").
//  - Presets 5 / 10 / 15 / 30 / 45 min, 1 h, 2 h, a custom hours + minutes time, or "End of this song".
//  - Wall-clock deadline (Date.now()), never a count of timer ticks: a phone with the screen off / a background tab
//    throttles or freezes timers, so the deadline is checked on every tick, on every player time update, and when
//    the page comes back (visibilitychange / pageshow / focus). A deadline that passed while the app was frozen
//    pauses as soon as JS runs again (no fade then). On Android the MarrowMedia foreground service keeps the app
//    running while music plays, so the timers keep firing there.
//  - The last FADE_MS (≤ half the timer) fade the volume out (PlayerService.setFade: on top of the listener's
//    volume, the slider never moves), then PAUSE through PlayerService.pause() (the song and its position stay;
//    Play continues it) and the volume comes back for the next Play. A song still being looked up is cancelled the
//    way the Pause button does it. Works for both engines (the website's video player too).
//  - "End of this song": NavigationService's sleep gate runs first when a song ends, so no next song, no
//    repeat-one replay and no Jam follow-up starts; the finished song stays in the bar.
//  - Saved in localStorage `marrowSleepLS` ({mode:'timer', deadline, total} | {mode:'end'}), so a reload keeps it.
//    Logging out cancels it.
//  - Dev builds: window.__marrowSleep(seconds | 'end' | 0) starts a timer in seconds (tests), 0 = off.
import { DOCUMENT, Injectable, NgZone, computed, effect, inject, isDevMode, signal, untracked } from '@angular/core';
import { PlayerService } from '../player.service';
import { PlaySongService } from '../play-song.service';
import { NavigationService } from '../navigation.service';
import { UiStateService } from '../../core/ui-state.service';
import { AccountService } from '../../core/account.service';
import { ToastService } from '../../ui/toast.service';

export type SleepMode = 'timer' | 'end-of-song';
const KEY = 'marrowSleepLS';
const FADE_MS = 30_000;
/** A deadline missed by more than this (the page was frozen / asleep): pause at once, no fade. */
const LATE_MS = 2_500;

type Stored = { mode: 'timer'; deadline: number; total: number } | { mode: 'end' };

const isDev = () =>
  isDevMode() || (['localhost', '127.0.0.1'].includes(location.hostname) && location.port !== '');

/** "1:05:09" / "12:34" / "0:09" */
export const formatSleep = (ms: number): string => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h ? `${h}:${pad(m)}:${pad(sec)}` : `${m}:${pad(sec)}`;
};

/** "1 h 30 min" / "45 min" / "20 s" (for the toast / sub lines) */
export const describeSleep = (ms: number): string => {
  const totalMin = Math.round(ms / 60000);
  if (ms < 60000) return `${Math.max(1, Math.round(ms / 1000))} s`;
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return [h ? `${h} h` : '', m ? `${m} min` : ''].filter(Boolean).join(' ') || '0 min';
};

@Injectable({ providedIn: 'root' })
export class SleepTimerService {
  private readonly document = inject(DOCUMENT);
  private readonly zone = inject(NgZone);
  private readonly player = inject(PlayerService);
  private readonly songs = inject(PlaySongService);
  private readonly navigation = inject(NavigationService);
  private readonly ui = inject(UiStateService);
  private readonly account = inject(AccountService);
  private readonly toast = inject(ToastService);

  /** null = off */
  readonly mode = signal<SleepMode | null>(null);
  readonly active = computed(() => this.mode() !== null);
  /** Time left (whole seconds, so it changes once a second); 0 in end-of-song mode. */
  readonly remainingMs = signal(0);
  /** Wall-clock deadline (ms since epoch); 0 in end-of-song mode / off. */
  readonly deadline = signal(0);
  /** The timer's full length (for the progress ring). */
  readonly totalMs = signal(0);
  /** Short text for badges / menus: "12:34", "End of song", or '' when off. */
  readonly label = computed(() => {
    const mode = this.mode();
    if (mode === 'end-of-song') return 'End of song';
    return mode === 'timer' ? formatSleep(this.remainingMs()) : '';
  });
  /** The picker sheet / dialog (sleep-picker.component.ts). */
  readonly pickerOpen = signal(false);
  /** true while the last seconds fade out (badge glow). */
  readonly fading = signal(false);

  private timer: any = null;
  private restoreTimer: any = null;

  constructor() {
    this.restore();
    this.navigation.setSleepGate((info) => this.songEnded(info));
    this.zone.runOutsideAngular(() => {
      const wake = () => this.check();
      this.document.addEventListener('visibilitychange', wake);
      window.addEventListener('pageshow', wake);
      window.addEventListener('focus', wake);
      // also fires ~4×/s while audio plays (also in a background tab / with the screen off), and every 0.5 s for the
      // website's video player
      this.player.onTimeUpdate(wake);
      this.player.onPlayStateChange(wake);
    });
    // Logging out (a signed-in listener → nobody / someone else) cancels the timer
    let lastUser: number | string | null | undefined;
    effect(() => {
      const id = this.account.user()?.id ?? null;
      untracked(() => {
        if (lastUser != null && id !== lastUser) this.cancel(false);
        lastUser = id;
      });
    });
    effect(() => {
      if (this.account.locked()) untracked(() => this.active() && this.cancel(false));
    });
    if (isDev()) {
      (window as any).__marrowSleep = (secs: number | 'end') =>
        this.zone.run(() => (secs === 'end' ? this.start('end-of-song') : secs > 0 ? this.startMs(secs * 1000) : this.cancel(false)));
    }
  }

  // ---------- public API (features hub tile, menus, picker) ----------

  openPicker(): void {
    this.check();
    this.pickerOpen.set(true);
  }

  closePicker(): void {
    this.pickerOpen.set(false);
  }

  /** minutes > 0, or 'end-of-song'. Replaces a running timer. */
  start(what: number | 'end-of-song'): void {
    if (what === 'end-of-song') {
      this.clearRun();
      this.mode.set('end-of-song');
      this.deadline.set(0);
      this.totalMs.set(0);
      this.remainingMs.set(0);
      this.save();
      this.toast.showToast('sleepSet', 'Music pauses when this song ends.');
      return;
    }
    const minutes = Number(what);
    if (!Number.isFinite(minutes) || minutes <= 0) return;
    this.startMs(minutes * 60_000);
    this.toast.showToast('sleepSet', `Music pauses in ${describeSleep(minutes * 60_000)}.`);
  }

  /** Add minutes to a running timer (end-of-song mode: a timer of that length from now). */
  extend(minutes: number): void {
    const add = Math.max(0, Number(minutes) || 0) * 60_000;
    if (!add) return;
    if (this.mode() !== 'timer') return this.startMs(add);
    const now = Date.now();
    const left = Math.max(0, this.deadline() - now);
    this.deadline.set(now + left + add);
    this.totalMs.set(Math.max(this.totalMs(), left) + add);
    this.endFade();
    this.save();
    this.check();
  }

  /** Turn it off. */
  cancel(_byUser = true): void {
    this.clearRun();
    this.mode.set(null);
    this.deadline.set(0);
    this.totalMs.set(0);
    this.remainingMs.set(0);
    this.endFade();
    try {
      localStorage.removeItem(KEY);
    } catch {}
  }

  // ---------- internals ----------

  private startMs(ms: number): void {
    this.clearRun();
    this.endFade();
    this.mode.set('timer');
    this.deadline.set(Date.now() + ms);
    this.totalMs.set(ms);
    this.save();
    this.check();
  }

  /** Fade length: 30 s, or half the timer when it is shorter than a minute (dev / tests). */
  private fadeMs = () => Math.min(FADE_MS, this.totalMs() / 2);

  /** The heart of it: compares the wall clock with the deadline. Safe to call any time, from anywhere. */
  private check = (): void => {
    if (this.mode() !== 'timer') return;
    const now = Date.now();
    const left = this.deadline() - now;
    if (left <= 0) return this.fire(-left > LATE_MS);
    const rounded = Math.ceil(left / 1000) * 1000;
    if (rounded !== this.remainingMs()) this.remainingMs.set(rounded);
    const fade = this.fadeMs();
    if (left <= fade) {
      // perceived loudness: a squared curve sounds like an even fade (linear drops off a cliff at the end)
      const f = left / fade;
      this.player.setFade(f * f);
      if (!this.fading()) this.fading.set(true);
    }
    this.schedule(left, fade);
  };

  private schedule(left: number, fade: number): void {
    clearTimeout(this.timer);
    // 1 s ticks for the countdown; 150 ms during the fade (smooth enough for volume); exactly at the deadline
    const delay = left <= fade ? Math.min(150, left) : Math.min(left % 1000 || 1000, left - fade) + 5;
    this.timer = this.zone.runOutsideAngular(() => setTimeout(this.check, Math.max(16, delay)));
  }

  /** The deadline: pause (never stop / clear the song), then the volume comes back for the next Play. */
  private fire(late: boolean): void {
    this.clearRun();
    const wasPlaying = this.ui.isPlaying() || this.ui.isLoading();
    this.mode.set(null);
    this.deadline.set(0);
    this.totalMs.set(0);
    this.remainingMs.set(0);
    try {
      localStorage.removeItem(KEY);
    } catch {}
    this.zone.run(() => {
      this.pauseNow();
      if (wasPlaying) this.toast.showToast('sleep');
    });
    console.info(`[sleep] timer ended${late ? ' (late: the page was asleep)' : ''}${wasPlaying ? ', music paused' : ''}`);
    // the video player pauses asynchronously: give it a moment before the volume comes back
    clearTimeout(this.restoreTimer);
    this.restoreTimer = setTimeout(() => this.endFade(), this.player.currentEngine() === 'youtube' ? 700 : 60);
  }

  /** Same as the Pause button, minus "Play" (a song being looked up is cancelled; anything else just pauses). */
  private pauseNow(): void {
    if (this.ui.isLoading()) {
      this.songs.cancelPending();
      this.player.stop();
      this.player.markLoading(false);
      return;
    }
    this.player.pause();
  }

  /** NavigationService: a song ended. true = the timer handled it (paused, nothing else starts). */
  private songEnded(info?: { error?: boolean }): boolean {
    if (this.mode() !== 'end-of-song' || info?.error) return false; // a broken song skips as usual
    this.mode.set(null);
    try {
      localStorage.removeItem(KEY);
    } catch {}
    this.player.pause();
    this.endFade();
    this.toast.showToast('sleep');
    console.info('[sleep] song ended: music paused (end-of-song timer)');
    return true;
  }

  private endFade(): void {
    this.player.setFade(1);
    if (this.fading()) this.fading.set(false);
  }

  private clearRun(): void {
    clearTimeout(this.timer);
    this.timer = null;
  }

  private save(): void {
    const mode = this.mode();
    const data: Stored | null =
      mode === 'timer' ? { mode: 'timer', deadline: this.deadline(), total: this.totalMs() } : mode === 'end-of-song' ? { mode: 'end' } : null;
    try {
      if (data) localStorage.setItem(KEY, JSON.stringify(data));
      else localStorage.removeItem(KEY);
    } catch {}
  }

  /** A reload keeps the timer. A deadline that passed meanwhile just ends (nothing plays right after a reload). */
  private restore(): void {
    let data: Stored | null = null;
    try {
      data = JSON.parse(localStorage.getItem(KEY) || 'null');
    } catch {}
    if (data?.mode === 'end') {
      this.mode.set('end-of-song');
      return;
    }
    if (data?.mode === 'timer' && Number.isFinite(data.deadline) && Number.isFinite(data.total)) {
      this.mode.set('timer');
      this.deadline.set(data.deadline);
      this.totalMs.set(Math.max(1000, data.total));
      // first check after the app has started (the player and the bar exist by then)
      setTimeout(() => this.check(), 0);
      return;
    }
    try {
      localStorage.removeItem(KEY);
    } catch {}
  }
}
