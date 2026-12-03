// App icon choice (Profile page → Settings → "App icon"), like Telegram's / Snapchat's alternate icons.
// - Android app: the launcher icon, through Marrow's local Capacitor plugin MarrowIcon
//   (android/app/src/main/java/com/parvpaigwar/marrow/icons/MarrowIconPlugin.java: one <activity-alias> per icon).
//   The switch happens when Marrow is in the background with nothing in the player (switching while open would
//   close the app); the launcher can take a few more seconds. The real icon is per device.
// - Website (and iOS until it has a native project): the same picker changes the browser tab icon (favicon),
//   kept in localStorage `marrowAppIconLS`.
// The choice is also saved in the account's preferences (key `appIcon`), so a new browser starts with it.
// Nothing changes until Save in the picker (browse/app-icon-picker.component.ts). Android Save = switch NOW: the
// position is saved, the music paused, and Marrow restarts from the new icon (setIcon now:true); back in the app
// the toast "New icon set" (localStorage `marrowIconSwitchLS` = the icon asked for).
// "Your picture" (id 'custom'): the listener's own picture, uploaded with POST me/app-icon (Cloudinary
// marrow/app-icons/<user id>, URL in the server-only preference `appIconCustom`). Website: it becomes the tab icon.
// Android: a real launcher icon can only be one compiled into the APK, so the picture becomes a PINNED HOME-SCREEN
// SHORTCUT instead (MarrowIcon.pinShortcut, launchers that support pinning); the launcher icon itself is unchanged.
// Images: public/icons/app/<id>-192.png (picker) + <id>-64.png (tab), made by scripts/app-icons/make-icons.swift.
// Adding an icon: Claude.md "Alternate app icons".
import { DOCUMENT, Injectable, Injector, NgZone, computed, effect, inject, signal, untracked } from '@angular/core';
import { afterStartup } from './idle';
import { Capacitor, registerPlugin } from '@capacitor/core';
import { PreferencesService } from './preferences.service';
import { AccountService } from './account.service';
import { YtMusicApi } from './ytmusic';
import { ToastService } from '../ui/toast.service';
import { UiStateService } from './ui-state.service';
import { PlayerService } from '../playback/player.service';
import { ResumeService } from '../playback/resume.service';

export interface AppIcon {
  id: string;
  label: string;
}

/** Same ids, same order as MarrowIconPlugin.ICONS and the manifest's aliases. The first one is the default. */
export const APP_ICONS: AppIcon[] = [
  { id: 'default', label: 'Purple bones' },
  { id: 'pink', label: 'Pink skull' },
  { id: 'shades', label: 'Shades' },
  { id: 'boombox', label: 'Boombox' },
  { id: 'vinyl', label: 'Vinyl' },
  { id: 'walkman', label: 'Walkman' },
];

export const appIconImage = (id: string): string => `/icons/app/${id}-192.png`;

export interface MarrowIconPlugin {
  listIcons(): Promise<{ icons: { name: string; alias: string; isDefault: boolean }[] }>;
  getIcon(): Promise<{ name: string; pending: string | null }>;
  /** now = switch at once (the app may close); default = when Marrow is in the background with nothing playing */
  setIcon(o: { name: string; now?: boolean }): Promise<{ name: string; pending: string | null; applied: boolean }>;
  // iOS (not built yet): the same three methods map to UIApplication.setAlternateIconName (see Claude.md).
  /** "Your picture" as a pinned home-screen shortcut (id marrow-custom): url (https) or data (data URL). */
  pinShortcut(o: { url?: string; data?: string; label?: string }): Promise<{ supported: boolean; requested: boolean; updated: boolean }>;
  /** The picture was removed: the pinned shortcut is disabled (stays on the home screen, can't be opened). */
  disableShortcut(): Promise<{ disabled: boolean }>;
}

/** What happened after "Your picture" was saved in the Android app. */
export type PinResult = 'requested' | 'updated' | 'unsupported' | 'failed';
export const CUSTOM = 'custom';

/** Proxy only: nothing is called on the website. */
export const MarrowIcon = registerPlugin<MarrowIconPlugin>('MarrowIcon');

const LS_KEY = 'marrowAppIconLS';
const CUSTOM_LS = 'marrowAppIconCustomLS'; // website: the custom picture's URL, for the tab icon at startup
const SWITCH_LS = 'marrowIconSwitchLS'; // Android: the icon asked for right before the restart
const known = (id: unknown): id is string => typeof id === 'string' && APP_ICONS.some((i) => i.id === id);
const readLS = (k: string): string | null => {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
};
const writeLS = (k: string, v: string | null) => {
  try {
    if (v === null) localStorage.removeItem(k);
    else localStorage.setItem(k, v);
  } catch {}
};

@Injectable({ providedIn: 'root' })
export class AppIconService {
  private readonly prefs = inject(PreferencesService);
  private readonly doc = inject(DOCUMENT);
  private readonly api = inject(YtMusicApi);
  private readonly account = inject(AccountService);
  private readonly injector = inject(Injector);

  /** true = the launcher icon (Android app); false = the tab icon (website). */
  readonly native = Capacitor.getPlatform() === 'android' && Capacitor.isPluginAvailable('MarrowIcon');
  /** The icon in use now (launcher / tab). */
  readonly current = signal<string>('default');
  /** Android: chosen, switched when the app is in the background. */
  readonly pending = signal<string | null>(null);
  readonly error = signal<string | null>(null);
  /** The listener's own picture (Cloudinary URL / data URL), from the account's preferences. */
  readonly custom = computed(() => {
    const v = this.prefs.value()['appIconCustom'];
    return typeof v === 'string' && v ? v : null;
  });
  /** Remembered original tab icons (the default icon's files). */
  private readonly originals = new Map<Element, string>();

  constructor() {
    if (this.native) {
      // the native icon state is only shown in the icon picker: read it after the first screen, not during launch
      // (startup = true: still shows the "New icon set" toast after an icon switch restarted the app)
      const zone = inject(NgZone);
      afterStartup(() => zone.run(() => void this.refresh(true)), 2000);
      // Back in the app after leaving it: the switch may have happened meanwhile
      this.doc.addEventListener('visibilitychange', () => this.doc.visibilityState === 'visible' && void this.refresh());
    } else {
      const local = readLS(LS_KEY);
      if (known(local)) this.applyFavicon(local);
      else if (local === CUSTOM && readLS(CUSTOM_LS)) this.applyFavicon(CUSTOM, readLS(CUSTOM_LS));
      // A new browser (nothing saved here yet): take the account's choice once the preferences arrive
      effect(() => {
        const fromAccount = this.prefs.value()['appIcon'];
        const custom = this.custom();
        untracked(() => {
          const saved = readLS(LS_KEY);
          if (saved === CUSTOM) {
            // the picture changed on another device: follow it
            if (custom && custom !== readLS(CUSTOM_LS)) this.useCustomFavicon(custom);
            return;
          }
          if (known(saved)) return;
          if (known(fromAccount) && fromAccount !== this.current()) this.applyFavicon(fromAccount);
          else if (fromAccount === CUSTOM && custom) this.useCustomFavicon(custom);
        });
      });
    }
  }

  /** The ticked icon in the picker: the waiting choice first. */
  chosen(): string {
    return this.pending() ?? this.current();
  }

  /** Website: the tab icon now. Android: the launcher icon once Marrow is in the background (the picker uses
   *  switchNow instead). 'custom' = the uploaded picture (website only). */
  async choose(id: string): Promise<void> {
    if (id === CUSTOM && !this.native) {
      const url = this.custom();
      if (!url) return;
      this.error.set(null);
      this.prefs.set('appIcon', CUSTOM);
      this.useCustomFavicon(url);
      return;
    }
    if (!known(id)) return;
    this.error.set(null);
    this.prefs.set('appIcon', id);
    if (!this.native) {
      writeLS(LS_KEY, id === 'default' ? null : id);
      writeLS(CUSTOM_LS, null);
      this.applyFavicon(id);
      return;
    }
    const before = this.pending();
    this.pending.set(id === this.current() ? null : id); // tick it at once
    try {
      const r = await MarrowIcon.setIcon({ name: id });
      this.current.set(known(r.name) ? r.name : 'default');
      this.pending.set(known(r.pending) ? r.pending : null);
    } catch {
      this.pending.set(before);
      this.error.set("The icon couldn't be changed. Try again.");
    }
  }

  /** Is music playing now (the Android confirm sheet says it will pause)? */
  musicPlaying(): boolean {
    return this.injector.get(UiStateService).isPlaying();
  }

  /** Android, after the listener confirmed: save the position, pause, and switch the launcher icon at once.
   *  Marrow closes and opens again from the new icon (MarrowIconPlugin.switchNowAndRestart). */
  async switchNow(id: string): Promise<void> {
    if (!known(id) || !this.native) return;
    this.error.set(null);
    const player = this.injector.get(PlayerService);
    const resume = this.injector.get(ResumeService);
    try {
      if (this.musicPlaying()) player.toggle(); // pause (ResumeService also saves on pause)
    } catch {}
    try {
      resume.saveNow();
    } catch {}
    this.prefs.set('appIcon', id);
    writeLS(SWITCH_LS, id);
    await new Promise((r) => setTimeout(r, 250)); // let the pause + saves land before the WebView goes away
    try {
      const r = await MarrowIcon.setIcon({ name: id, now: true });
      this.pending.set(known(r.pending) ? r.pending : null);
    } catch {
      writeLS(SWITCH_LS, null);
      this.error.set("The icon couldn't be changed. Try again.");
    }
  }

  /** Upload (or remove with null) the listener's own picture. Login needed. Returns the stored URL. */
  async uploadCustom(image: string | null): Promise<string | null> {
    if (!this.account.user()) throw new Error('Log in to use your own picture.');
    const r = await this.api.setAppIcon(image);
    this.prefs.adopt('appIconCustom', r.appIconCustom);
    if (r.preferences && typeof r.preferences['appIcon'] === 'string') this.prefs.adopt('appIcon', r.preferences['appIcon']);
    return r.appIconCustom;
  }

  /** Android: put the custom picture on the home screen as a pinned shortcut. */
  async pinCustom(url: string): Promise<PinResult> {
    try {
      const o = url.startsWith('data:') ? { data: url, label: 'Marrow Music' } : { url, label: 'Marrow Music' };
      const r = await MarrowIcon.pinShortcut(o);
      if (r.updated) return 'updated';
      if (r.requested) return 'requested';
      return r.supported ? 'failed' : 'unsupported';
    } catch {
      return 'failed';
    }
  }

  /** Remove the custom picture: from the account (Cloudinary too), the tab icon (website) / the pinned shortcut (app). */
  async removeCustom(): Promise<void> {
    await this.uploadCustom(null);
    if (this.native) {
      await MarrowIcon.disableShortcut().catch(() => null);
    } else if (this.current() === CUSTOM) {
      writeLS(LS_KEY, null);
      writeLS(CUSTOM_LS, null);
      this.prefs.set('appIcon', 'default');
      this.applyFavicon('default');
    }
  }

  private async refresh(startup = false): Promise<void> {
    try {
      const r = await MarrowIcon.getIcon();
      this.current.set(known(r.name) ? r.name : 'default');
      this.pending.set(known(r.pending) ? r.pending : null);
      const asked = readLS(SWITCH_LS);
      if (asked) {
        writeLS(SWITCH_LS, null);
        if (startup && asked === this.current()) this.injector.get(ToastService).showToast('iconSet');
      }
    } catch {}
  }

  private useCustomFavicon(url: string): void {
    writeLS(LS_KEY, CUSTOM);
    writeLS(CUSTOM_LS, url);
    this.applyFavicon(CUSTOM, url);
  }

  /** Website: point the tab icons (and the home-screen bookmark icon) at the chosen icon's files. */
  private applyFavicon(id: string, customUrl?: string | null): void {
    this.current.set(id);
    const links = Array.from(this.doc.querySelectorAll('link[rel="icon"], link[rel="apple-touch-icon"]'));
    for (const link of links) {
      if (!this.originals.has(link)) this.originals.set(link, link.getAttribute('href') || '');
      const original = this.originals.get(link)!;
      const big = link.getAttribute('rel') === 'apple-touch-icon';
      if (id === CUSTOM && customUrl) link.setAttribute('href', customUrl);
      else link.setAttribute('href', id === 'default' ? original : `/icons/app/${id}-${big ? 192 : 64}.png`);
    }
  }
}
