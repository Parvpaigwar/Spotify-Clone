// In-app installer for updates (Android only): the local Capacitor plugin MarrowUpdater
// (android/app/src/main/java/com/parvpaigwar/marrow/updates/MarrowUpdaterPlugin.java) downloads the release APK
// into app storage, checks its SHA-256 and opens the system installer. ui/update-popup.component.ts drives it.
import { Capacitor, registerPlugin } from '@capacitor/core';
import type { PluginListenerHandle } from '@capacitor/core';

export interface UpdateProgress {
  received: number;
  /** 0 when the server sent no length and the release had no size */
  total: number;
  phase: 'downloading' | 'verifying';
}

export interface MarrowUpdaterPlugin {
  download(o: { url: string; version: string; sha256?: string | null; size?: number | null }): Promise<{ path: string; size: number; sha256: string; cached: boolean }>;
  cancel(): Promise<void>;
  canInstall(): Promise<{ allowed: boolean }>;
  openInstallSettings(): Promise<void>;
  install(o: { version: string }): Promise<{ launched: boolean }>;
  info(): Promise<{ versionName: string; versionCode: number }>;
  addListener(event: 'progress', cb: (p: UpdateProgress) => void): Promise<PluginListenerHandle>;
}

/** Proxy only: nothing is called on the website. */
export const MarrowUpdater = registerPlugin<MarrowUpdaterPlugin>('MarrowUpdater');

/** Can this build install its own updates? (Android app with the plugin compiled in.) */
export const canSelfUpdate = (): boolean => Capacitor.getPlatform() === 'android' && Capacitor.isPluginAvailable('MarrowUpdater');

/** Plugin error code → a line for the popup. */
export function updateErrorText(code: string | undefined): string {
  switch (code) {
    case 'VERIFY_FAILED':
      return 'The download came out damaged. Try again.';
    case 'NO_SPACE':
      return 'Not enough space on your phone for the update.';
    case 'NO_INSTALLER':
      return 'Your phone has no installer for apps. Download it in the browser instead.';
    case 'NOT_DOWNLOADED':
      return 'The update file went missing. Download it again.';
    default:
      return code && /^HTTP_/.test(code) ? `The download server refused (${code.slice(5)}). Try again in a bit.` : 'The download stopped. Check your connection and try again.';
  }
}
