// Data saver + "how much internet does Marrow use" (user report 2026-12-14, Android app: "the app eats too much
// internet; use as little as possible, add a Data saver; audio quality must NOT get worse").
//
// Two things live here:
//  1. The network situation for code without DI (byte-stream.ts, media.ts, the visualizer's analysis):
//     `dataSaverOn()`, `onWifi()` (navigator.connection.type wifi / ethernet and no saveData). Unknown type (desktop
//     browsers, iOS) counts as NOT Wi-Fi: the careful choice (only costs read-ahead / prefetch size, never sound).
//  2. DataSaverService: the switch (Profile → Settings, `div[app-data-saver-setting]`), kept in localStorage
//     `marrowDataSaverLS` (applies before the first request) and in the account's preferences (key `home`
//     {dataSaver}: an existing key, because the server refuses unknown keys and an unsent unknown key would block
//     every later preference save on an older backend). And the session counter shown under the switch.
// What Data saver changes (never the audio quality: same stream / bitrate as without it):
//   smaller covers (media.ts), next song: only its first ~16 s are fetched ahead (byte-stream.ts), read-ahead of the
//   playing song 90 s instead of 150 s on mobile data, no visualizer analysis download, no cover-colour fetch, no
//   background warming of covers further down the home, no Bone Lounge pictures, downloads wait for Wi-Fi.
import { Injectable, effect, inject, signal, untracked } from '@angular/core';
import { PreferencesService } from './preferences.service';
import { dataSaverOn, dataUsed, observeDataUse, setDataSaverFlag } from './data-use';
export { carefulWithData, dataSaverOn, formatData, onWifi } from './data-use';

const SUGGESTED_LS = 'marrowDataSaverHintLS';


@Injectable({ providedIn: 'root' })
export class DataSaverService {
  private readonly prefs = inject(PreferencesService);
  readonly on = signal(dataSaverOn());
  /** Bytes used this session, refreshed while the settings row is on screen (tick()). */
  readonly usage = signal(dataUsed());

  constructor() {
    observeDataUse();
    (window as any).__marrowDataUsed = dataUsed;
    // the account's copy (another device switched it) wins once it arrives, unless this device has an unsent change
    effect(() => {
      const home = this.prefs.value()['home'] as { dataSaver?: unknown } | undefined;
      const v = home?.dataSaver;
      if (typeof v === 'boolean') untracked(() => v !== this.on() && this.apply(v));
    });
  }

  set(on: boolean): void {
    this.apply(on);
    const home = (this.prefs.get('home') as Record<string, unknown> | undefined) || {};
    this.prefs.set('home', { ...home, dataSaver: on });
  }

  tick(): void {
    this.usage.set(dataUsed());
  }

  /** The system says "save data" (Android Data Saver / mobile data) and the switch is off: suggest it once, never
   *  switch it on by itself. Returns true when the suggestion should be shown now. */
  shouldSuggest(): boolean {
    if (this.on() || !(navigator as any).connection?.saveData) return false;
    try {
      if (localStorage.getItem(SUGGESTED_LS)) return false;
      localStorage.setItem(SUGGESTED_LS, String(Date.now()));
    } catch {
      return false;
    }
    return true;
  }

  private apply(on: boolean): void {
    this.on.set(on);
    setDataSaverFlag(on);
  }
}
