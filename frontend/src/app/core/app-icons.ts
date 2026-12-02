// App icon choice (Profile page → Settings → "App icon"), like Telegram's / Snapchat's alternate icons.
// - Android app: the launcher icon, through Marrow's local Capacitor plugin MarrowIcon
//   (android/app/src/main/java/com/parvpaigwar/marrow/icons/MarrowIconPlugin.java: one <activity-alias> per icon).
//   The switch happens when Marrow is in the background with nothing in the player (switching while open would
//   close the app); the launcher can take a few more seconds. The real icon is per device.
// - Website (and iOS until it has a native project): the same picker changes the browser tab icon (favicon),
//   kept in localStorage `marrowAppIconLS`.
// The choice is also saved in the account's preferences (key `appIcon`), so a new browser starts with it.
// Images: public/icons/app/<id>-192.png (picker) + <id>-64.png (tab), made by scripts/app-icons/make-icons.swift.
// Adding an icon: Claude.md "Alternate app icons".
import { DOCUMENT, Injectable, NgZone, effect, inject, signal, untracked } from '@angular/core';
import { afterStartup } from './idle';
import { Capacitor, registerPlugin } from '@capacitor/core';
import { PreferencesService } from './preferences.service';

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
}

/** Proxy only: nothing is called on the website. */
export const MarrowIcon = registerPlugin<MarrowIconPlugin>('MarrowIcon');

const LS_KEY = 'marrowAppIconLS';
const known = (id: unknown): id is string => typeof id === 'string' && APP_ICONS.some((i) => i.id === id);

@Injectable({ providedIn: 'root' })
export class AppIconService {
  private readonly prefs = inject(PreferencesService);
  private readonly doc = inject(DOCUMENT);

  /** true = the launcher icon (Android app); false = the tab icon (website). */
  readonly native = Capacitor.getPlatform() === 'android' && Capacitor.isPluginAvailable('MarrowIcon');
  /** The icon in use now (launcher / tab). */
  readonly current = signal<string>('default');
  /** Android: chosen, switched when the app is in the background. */
  readonly pending = signal<string | null>(null);
  readonly error = signal<string | null>(null);
  /** Remembered original tab icons (the default icon's files). */
  private readonly originals = new Map<Element, string>();

  constructor() {
    if (this.native) {
      // the native icon state is only shown in the icon picker: read it after the first screen, not during launch
      const zone = inject(NgZone);
      afterStartup(() => zone.run(() => void this.refresh()), 2000);
      // Back in the app after leaving it: the switch may have happened meanwhile
      this.doc.addEventListener('visibilitychange', () => this.doc.visibilityState === 'visible' && void this.refresh());
    } else {
      let local: string | null = null;
      try {
        local = localStorage.getItem(LS_KEY);
      } catch {}
      if (known(local)) this.applyFavicon(local);
      // A new browser (nothing saved here yet): take the account's choice once the preferences arrive
      effect(() => {
        const fromAccount = this.prefs.value()['appIcon'];
        untracked(() => {
          let saved: string | null = null;
          try {
            saved = localStorage.getItem(LS_KEY);
          } catch {}
          if (!known(saved) && known(fromAccount) && fromAccount !== this.current()) this.applyFavicon(fromAccount);
        });
      });
    }
  }

  /** The ticked icon in the picker: the waiting choice first. */
  chosen(): string {
    return this.pending() ?? this.current();
  }

  async choose(id: string): Promise<void> {
    if (!known(id)) return;
    this.error.set(null);
    this.prefs.set('appIcon', id);
    if (!this.native) {
      try {
        if (id === 'default') localStorage.removeItem(LS_KEY);
        else localStorage.setItem(LS_KEY, id);
      } catch {}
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

  private async refresh(): Promise<void> {
    try {
      const r = await MarrowIcon.getIcon();
      this.current.set(known(r.name) ? r.name : 'default');
      this.pending.set(known(r.pending) ? r.pending : null);
    } catch {}
  }

  /** Website: point the tab icons (and the home-screen bookmark icon) at the chosen icon's files. */
  private applyFavicon(id: string): void {
    this.current.set(id);
    const links = Array.from(this.doc.querySelectorAll('link[rel="icon"], link[rel="apple-touch-icon"]'));
    for (const link of links) {
      if (!this.originals.has(link)) this.originals.set(link, link.getAttribute('href') || '');
      const original = this.originals.get(link)!;
      const big = link.getAttribute('rel') === 'apple-touch-icon';
      link.setAttribute('href', id === 'default' ? original : `/icons/app/${id}-${big ? 192 : 64}.png`);
    }
  }
}
