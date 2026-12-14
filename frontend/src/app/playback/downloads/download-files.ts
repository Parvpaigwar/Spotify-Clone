// Downloads as real files on the phone (2026-12-14): the JS side of the local Capacitor plugin MarrowFiles
// (android/app/src/main/java/com/parvpaigwar/marrow/files/MarrowFilesPlugin.java, method list there).
// APK 1.3.0+ only. Without the plugin (older APKs running a new live bundle, the website, a dev browser) everything
// stays in IndexedDB exactly as before (download-store.ts).
//  - default folder Music/Marrow Music (MediaStore), or a folder the listener picks (Storage Access Framework)
//  - the phone downloads the audio ITSELF into a private part file (1 MB ranges, the same network / IP that
//    resolved the link), then `commit` moves it into the folder as "Artist - Title.ext" and records it in the
//    folder's "Marrow Music.m3u" (a playlist other players see; its #MARROW lines rebuild the list after a reinstall)
//  - playback: the file is read back in chunks into a Blob → blob: URL. Why not Capacitor.convertFileSrc: its local
//    server answers Range requests with the file from byte 0 (seeking breaks), it has no path for MediaStore / SAF
//    files on Android 10, and a blob: URL keeps every other player path (visualizer / equalizer fetches, warmNext)
//    exactly as it was for IndexedDB downloads.
// Tests (dev builds): window.__marrowFilesMock (set before the app starts) replaces the plugin (test/downloads-folder.mjs).
import { Capacitor, registerPlugin } from '@capacitor/core';
import type { PluginListenerHandle } from '@capacitor/core';
import { MODE_SWITCH } from '../../core/mode';

export interface FolderInfo {
  kind: 'default' | 'custom';
  /** 'default' or the picked folder's tree URI */
  id: string;
  /** for people: "Music/Marrow Music", "SD card/Songs" */
  label: string;
}

export interface FileEntry {
  key: string;
  uri: string;
  name: string;
  size: number;
  folder: string;
  meta?: Record<string, unknown>;
}

export interface MarrowFilesPlugin {
  folder(): Promise<FolderInfo>;
  chooseFolder(): Promise<FolderInfo>;
  useDefaultFolder(): Promise<FolderInfo>;
  ensureAccess(): Promise<{ granted: boolean }>;
  fetch(o: { key: string; url: string; total?: number; restart?: boolean; headers?: Record<string, string> }): Promise<{ size: number; total: number }>;
  appendPart(o: { key: string; data: string; reset?: boolean }): Promise<{ size: number }>;
  discardPart(o: { key: string }): Promise<void>;
  cancel(o: { key: string }): Promise<void>;
  commit(o: { key: string; fileName: string; mime: string; meta: Record<string, unknown> }): Promise<FileEntry>;
  list(): Promise<{ entries: FileEntry[]; scanned: string[]; folder: FolderInfo }>;
  read(o: { uri: string; offset: number; length: number }): Promise<{ data: string; read: number }>;
  remove(o: { key: string; uri?: string; folder?: string }): Promise<{ deleted: boolean }>;
  addListener(event: 'progress', cb: (p: { key: string; received: number; total: number }) => void): Promise<PluginListenerHandle>;
}

const MarrowFiles = registerPlugin<MarrowFilesPlugin>('MarrowFiles');

/** The plugin when this build has it (APK 1.3.0+), else null (IndexedDB downloads, as before). */
export function filesPlugin(): MarrowFilesPlugin | null {
  try {
    const mock = MODE_SWITCH && typeof window !== 'undefined' ? (window as any).__marrowFilesMock : null;
    if (mock) return mock as MarrowFilesPlugin;
    return Capacitor.getPlatform() === 'android' && Capacitor.isPluginAvailable('MarrowFiles') ? MarrowFiles : null;
  } catch {
    return null;
  }
}

/** File extension for the container the catalog / CDN served. */
export function extFor(mime: string, url = ''): string {
  const m = (mime || '').split(';')[0].trim().toLowerCase();
  const known: Record<string, string> = {
    'audio/mp4': 'm4a', 'audio/m4a': 'm4a', 'audio/x-m4a': 'm4a', 'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/aac': 'aac',
    'audio/webm': 'webm', 'audio/ogg': 'ogg', 'audio/opus': 'opus', 'audio/flac': 'flac', 'audio/wav': 'wav', 'audio/x-wav': 'wav',
  };
  if (known[m]) return known[m];
  const fromUrl = (/\.([a-z0-9]{2,4})(?:[?#]|$)/i.exec(url)?.[1] || '').toLowerCase();
  return fromUrl || 'm4a';
}

/** "Artist - Title.ext", safe on every file system (FAT on SD cards too), at most ~150 characters. */
export function safeFileName(singer: string, title: string, ext: string): string {
  const clean = (s: string) =>
    (s || '')
      .replace(/[\\/]/g, '-')
      .replace(/[:*?"<>|\u0000-\u001f\u007f]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  const t = clean(title) || 'Song';
  const a = clean(singer);
  let base = (a ? `${a} - ${t}` : t).replace(/^[.\s]+|[.\s]+$/g, '') || 'Song';
  if (base.length > 140) base = base.slice(0, 140).trim();
  return `${base}.${ext}`;
}

/** Blob → base64 (no data: prefix). */
export function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ''));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

const fromB64 = (b64: string): Uint8Array => {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};

export const READ_CHUNK = 1024 * 1024;

/** A stored file as a Blob (read in 1 MB chunks through the bridge). */
export async function readFile(p: MarrowFilesPlugin, uri: string, size: number, mime: string): Promise<Blob> {
  const parts: BlobPart[] = [];
  let offset = 0;
  for (;;) {
    const { data, read } = await p.read({ uri, offset, length: READ_CHUNK });
    if (!read) break;
    parts.push(fromB64(data) as BlobPart);
    offset += read;
    if (read < READ_CHUNK || (size && offset >= size)) break;
  }
  return new Blob(parts, { type: mime || 'audio/mp4' });
}
