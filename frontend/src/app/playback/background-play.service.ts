// "Play from earbuds after a long pause" (2026-12-27, live report on a Realme / Android 14 phone, APK 1.3.1): paused for
// 5–10 minutes, then the earbuds' Play or the notification's Play did nothing until Marrow was opened by hand.
// The press reaches Android, but the phone's battery manager has put Marrow (its WebView, where the music and this
// code live) to sleep while nothing played; the press only reaches the web app once it wakes up again. The JS side
// (media-session.service.ts) now acts on such a late press when it does wake up, and this service helps the listener
// stop the phone from doing it: Profile → Settings → "Play after a long pause" (browse/background-play-setting.component.ts)
// and, on an APK that can ask, ONE automatic Android battery prompt at the first play (no message, no setting).
//  - APKs after 1.3.1: MarrowMedia.batteryStatus() / requestBatteryExemption() (Android's own one-tap dialog).
//  - APK 1.3.0 / 1.3.1: no such call; "Open settings" opens Marrow's App info page (MarrowLocalMusic.openSettings),
//    where Battery → "Allow background activity" / "Unrestricted" lives.
//  - Older APKs: the explanation only. Website / iOS: nothing (Android only).
import { Injectable, NgZone, inject, signal } from '@angular/core';
import { Capacitor } from '@capacitor/core';
import { MODE_SWITCH } from '../core/mode';
import { localMusicPlugin } from '../browse/local-music/local-music.plugin';
import { MarrowMedia, MOCK } from './marrow-media';
import { playLog } from './playback-log';

const ASKED_LS = 'marrowBgAskedLS'; // the one automatic Android ask happened
const HINT_LS = 'marrowBgHintLS'; // {n: hints shown, at: last one (unix ms), late: late presses seen}
const HINT_EVERY_MS = 3 * 24 * 3600_000;
const HINT_MAX = 3;

export type BackgroundStatus = 'unknown' | 'allowed' | 'limited';

@Injectable({ providedIn: 'root' })
export class BackgroundPlayService {
  private readonly zone = inject(NgZone);

  /** The Android app (or a test's plugin mock): the only place where this matters. */
  readonly available = !!MOCK || (Capacitor.getPlatform() === 'android' && Capacitor.isPluginAvailable('MarrowMedia'));
  /** allowed = Android lets Marrow run without battery limits; unknown = this APK can't tell (≤ 1.3.1). */
  readonly status = signal<BackgroundStatus>('unknown');
  /** This APK has the one-tap system dialog (after 1.3.1). */
  readonly canRequest = signal(false);
  /** A press arrived late at least once on this phone (the phone did put Marrow to sleep). */
  readonly sleepSeen = signal(this.readHint().late > 0);

  constructor() {
    if (!this.available) return;
    void this.refresh();
    // Back from the system settings: read the status again
    document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && void this.refresh());
    if (MODE_SWITCH) (window as any).__marrowBackgroundPlay = this;
  }

  /** The App info page can be opened (APK 1.3.0+). */
  canOpenSettings(): boolean {
    return !!localMusicPlugin();
  }

  async refresh(): Promise<void> {
    try {
      if (!MarrowMedia.batteryStatus) throw new Error('missing');
      const { ignoring } = await MarrowMedia.batteryStatus();
      this.canRequest.set(true);
      this.status.set(ignoring ? 'allowed' : 'limited');
    } catch {
      this.canRequest.set(false); // APK ≤ 1.3.1: UNIMPLEMENTED
      this.status.set('unknown');
    }
  }

  /** "Allow" / "Open settings": the system dialog on new APKs, else Marrow's App info page. */
  async fix(): Promise<void> {
    if (this.canRequest() && MarrowMedia.requestBatteryExemption) {
      try {
        const { ignoring } = await MarrowMedia.requestBatteryExemption();
        this.status.set(ignoring ? 'allowed' : 'limited');
        playLog('media', `background: system dialog → ${ignoring ? 'allowed' : 'still limited'}`);
        if (ignoring) return;
      } catch {
        // fall through to the App info page
      }
    }
    playLog('media', 'background: App info page opened');
    await localMusicPlugin()?.openSettings().catch(() => {});
  }

  /** media-session.service.ts: a system-control press reached the web app late because the phone had it asleep. */
  sleptThroughPress(minutes: number): void {
    const h = this.readHint();
    h.late += 1;
    this.sleepSeen.set(true);
    const now = Date.now();
    const show = this.status() !== 'allowed' && h.n < HINT_MAX && now - h.at > HINT_EVERY_MS && (this.canRequest() || this.canOpenSettings());
    if (show) {
      h.n += 1;
      h.at = now;
    }
    this.writeHint(h);
    // (user decision 2026-12-27: Marrow handles it by itself — no message, no setting; see autoAsk)
  }

  /** Once ever, at the first play: on an APK with the battery call, ask Android to let Marrow run in the background
   *  (Android shows its own one-tap Allow; an app can't grant this to itself silently). Older APKs: nothing. */
  autoAsk(): void {
    if (!this.available || this.asked) return;
    this.asked = true;
    let done = false;
    try {
      done = localStorage.getItem(ASKED_LS) === '1';
    } catch {}
    if (done || !this.canRequest() || this.status() === 'allowed' || !MarrowMedia.requestBatteryExemption) return;
    try {
      localStorage.setItem(ASKED_LS, '1');
    } catch {}
    setTimeout(() => {
      MarrowMedia.requestBatteryExemption!()
        .then(({ ignoring }) => {
          this.status.set(ignoring ? 'allowed' : 'limited');
          playLog('media', `background: asked once at first play → ${ignoring ? 'allowed' : 'still limited'}`);
        })
        .catch(() => {});
    }, 4000);
  }
  private asked = false;

  private readHint(): { n: number; at: number; late: number } {
    try {
      const v = JSON.parse(localStorage.getItem(HINT_LS) || '{}');
      return { n: Number(v.n) || 0, at: Number(v.at) || 0, late: Number(v.late) || 0 };
    } catch {
      return { n: 0, at: 0, late: 0 };
    }
  }

  private writeHint(h: { n: number; at: number; late: number }): void {
    try {
      localStorage.setItem(HINT_LS, JSON.stringify(h));
    } catch {}
  }
}
