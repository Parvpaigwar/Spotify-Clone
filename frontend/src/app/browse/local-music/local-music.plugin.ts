// JS side of the local Capacitor plugin MarrowLocalMusic (Android, APK 1.3.0+):
// android/app/src/main/java/com/parvpaigwar/marrow/localmusic/ (MarrowLocalMusicPlugin.java: permission + MediaStore
// query; LocalMusicRoutes.java: serves {base}/audio/<id> with real Range answers and {base}/art/<id>?s=<px> covers at
// the page's own origin). Older APKs (they get this JS by OTA) and the website have no plugin → the page offers
// "Pick audio files" instead (local-music.service.ts).
// Dev builds / tests: window.__marrowLocalMusicMock (set before the app starts) replaces the plugin
// (test/local-music.mjs).
import { Capacitor, registerPlugin } from '@capacitor/core';
import { MODE_SWITCH } from '../../core/mode';

export type LocalPermission = 'granted' | 'denied' | 'prompt' | 'prompt-with-rationale';

/** One audio file as MediaStore describes it (duration in ms, dateAdded in s since 1970). */
export interface NativeLocalSong {
  id: string;
  title: string;
  artist: string;
  album: string;
  albumId: string;
  duration: number;
  size: number;
  dateAdded: number;
  folder: string;
  mime: string;
  name: string;
}

export interface MarrowLocalMusicPlugin {
  checkPermission(): Promise<{ state: LocalPermission; sdk?: number }>;
  requestPermission(): Promise<{ state: LocalPermission; sdk?: number }>;
  openSettings(): Promise<void>;
  /** base = where the files are served, e.g. "https://localhost/_marrow_local_" (+ "/audio/<id>", "/art/<id>?s=160"). */
  list(o: { includeAll?: boolean }): Promise<{ base: string; songs: NativeLocalSong[] }>;
}

const proxy = registerPlugin<MarrowLocalMusicPlugin>('MarrowLocalMusic');

/** The plugin, or null (website, or an APK built before it existed). */
export function localMusicPlugin(): MarrowLocalMusicPlugin | null {
  const mock = MODE_SWITCH ? ((globalThis as any).__marrowLocalMusicMock as MarrowLocalMusicPlugin | undefined) : undefined;
  if (mock) return mock;
  try {
    return Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('MarrowLocalMusic') ? proxy : null;
  } catch {
    return null;
  }
}
