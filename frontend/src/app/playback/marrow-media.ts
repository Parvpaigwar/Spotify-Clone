// JS side of Marrow's own Android media plugin "MarrowMedia" (android/app/src/main/java/com/parvpaigwar/marrow/media/):
// lock screen / notification / headset buttons. Used by media-session.service.ts and background-play.service.ts.
import { registerPlugin } from '@capacitor/core';
import type { PluginListenerHandle } from '@capacitor/core';
import { MODE_SWITCH } from '../core/mode';

// playpause = the earbuds / headset play-pause key (APKs after 1.2.0): decided in JS from what really plays
export type NativeAction = 'play' | 'pause' | 'playpause' | 'stop' | 'nexttrack' | 'previoustrack' | 'seekto';
export interface MarrowMediaPlugin {
  setMetadata(options: { title: string; artist: string; album: string; artwork?: string }): Promise<void>;
  setPlaybackState(options: { state: 'playing' | 'paused' | 'none'; position?: number; duration?: number }): Promise<void>;
  setPositionState(options: { position: number; duration: number; playbackRate?: number }): Promise<void>;
  addListener(event: 'action', cb: (e: { action: NativeAction; seekTime?: number; at?: number }) => void): Promise<PluginListenerHandle>;
  addListener(event: 'becomingNoisy', cb: () => void): Promise<PluginListenerHandle>;
  /** APKs after 1.3.1 only (missing → the call rejects): may Marrow run in the background without battery limits? */
  batteryStatus?(): Promise<{ ignoring: boolean }>;
  /** APKs after 1.3.1 only: Android's own "Let Marrow always run in the background?" dialog (answer = new status). */
  requestBatteryExemption?(): Promise<{ ignoring: boolean }>;
}
// Only a proxy; nothing is called on the website (isPluginAvailable is false there). Dev builds: a test can stand in
// for the Android plugin with window.__marrowMediaMock (set before the app starts; test/resume-remote.mjs).
export const MOCK: MarrowMediaPlugin | null = MODE_SWITCH ? (window as any).__marrowMediaMock || null : null;
export const MarrowMedia: MarrowMediaPlugin = MOCK ?? registerPlugin<MarrowMediaPlugin>('MarrowMedia');
