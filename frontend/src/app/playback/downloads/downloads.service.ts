// Offline downloads (2026-12-05, user: "a Download button in the app; nothing may load our server, songs go onto
// the listener's phone; the website must stay proper too").
//  - WHERE: IndexedDB inside the WebView (download-store.ts). No native plugin, no new permission, no server
//    endpoint or table: ships as a live (OTA) web update. Files belong to the DEVICE: whoever is logged in sees
//    them, logging out keeps them.
//  - HOW: the device resolves the song's audio link itself (core/device/player.ts, the same link the player would
//    get, AAC/m4a first) and fetches it in 1 MB ranges straight from the media servers (download-fetch.ts;
//    CapacitorHttp on the phone, the dev proxy / Marrow bridge in a browser). A refused / expired link (403) is
//    reported like a failed playback (next player client) and resolved again; the bytes already fetched are kept
//    when the new link is the same format.
//  - QUEUE: 2 at a time, survives navigation (root service) and app restarts (localStorage marrowDlQueueLS),
//    waits while offline / on mobile data with "Wi-Fi only" on (marrowDlWifiLS), cancel per song.
//  - PLAYING: PlaySongService asks localUrl() first: a blob: URL of the stored file goes into <audio>, so
//    autoplay, queue, resume, Jam, the visualizer and the lock screen work unchanged, offline and screen off.
//    Offline, NavigationService only picks downloaded songs (playableOffline / nextOffline).
//  - FILES ON THE PHONE (APK 1.3.0+, 2026-12-14, download-files.ts / plugin MarrowFiles): the audio is a real file
//    in Music/Marrow Music (or a folder the listener picked); IndexedDB keeps only the index entry + cover. At
//    startup the folders' "Marrow Music.m3u" indexes are merged in (rebuilds the list after a reinstall / cleared
//    data, drops songs whose file was deleted elsewhere), then old IndexedDB downloads are moved into the folder
//    (the IndexedDB copy is deleted only once the file is confirmed). Without the plugin: IndexedDB as before.
//  - WEBSITE (Web mode): full songs play in a cross-origin video player that can't be saved, so every Download
//    button opens the "Downloads live in the Marrow app" sheet (sheetOpen) instead. Nothing is fetched.
import { DataSaverService } from '../../core/data-saver';
import { onDataSaverChange } from '../../core/data-use';
import { Injectable, NgZone, computed, inject, signal } from '@angular/core';
import { SongData, SongId, StoredSong } from '../../core/models';
import { MODE_SWITCH, isApp } from '../../core/mode';
import { StorageService } from '../../core/storage.service';
import { YtMusicApi, videoIdOf } from '../../core/ytmusic';
import { imageUrl, songUrl } from '../../core/media';
import { ToastService } from '../../ui/toast.service';
import { ViewService } from '../../browse/view.service';
import { DownloadMeta, store } from './download-store';
import { downloadRanges, fetchCoverAny } from './download-fetch';
import { FileEntry, FolderInfo, MarrowFilesPlugin, blobToBase64, extFor, filesPlugin, readFile, safeFileName } from './download-files';

/** What a download produced: a Blob for IndexedDB, or (blob null) a part file the plugin holds. */
interface Fetched {
  blob: Blob | null;
  size: number;
  mime: string;
  itag: number;
}

/** The metadata written into the folder's index (enough to list + play the song again after a reinstall). */
const indexMeta = (m: DownloadMeta): Record<string, unknown> => {
  const { file: _file, coverSize: _cover, ...rest } = m;
  return JSON.parse(JSON.stringify(rest));
};

/** Plugin errors → the shapes the queue already understands (status = HTTP, OFFLINE keeps it queued). */
const fileError = (e: any): never => {
  const code = String(e?.code || '');
  const err: any = new Error(e?.message || code || 'Download failed');
  err.code = code;
  if (/^HTTP_\d+$/.test(code)) err.status = Number(code.slice(5));
  if (code === 'NETWORK') err.code = 'OFFLINE';
  if (code === 'CANCELLED') err.name = 'AbortError';
  if (code === 'NO_SPACE') err.name = 'QuotaExceededError';
  if (code === 'SHORT' || code === 'EMPTY') err.status = 410;
  throw err;
};

export type DlStatus = 'queued' | 'downloading' | 'done' | 'error';
export interface DlState {
  status: DlStatus;
  progress: number; // 0..1
  received?: number;
  total?: number;
  error?: string;
}

/** What the queue keeps about a song (enough to download it and list it offline). */
export interface DlSong {
  id: string; // "yt:<videoId>" or "own:<n>"
  videoId: string; // '' for Marrow's own songs
  /** Marrow's own songs: the numeric id and the file (Cloudinary / /songs/…) to download */
  songId?: string | number;
  url?: string;
  name: string;
  singer: string;
  image: string;
  artists?: { name: string; browseId: string | null }[];
  album?: { name: string; browseId: string | null } | null;
  duration?: number;
}

export type DlSort = 'recent' | 'title' | 'artist' | 'size';
export const DL_SORTS: { id: DlSort; label: string }[] = [
  { id: 'recent', label: 'Recently downloaded' },
  { id: 'title', label: 'Title' },
  { id: 'artist', label: 'Artist' },
  { id: 'size', label: 'Size' },
];

const QUEUE_KEY = 'marrowDlQueueLS';
const WIFI_KEY = 'marrowDlWifiLS';
const SORT_KEY = 'marrowDlSortLS';
const PARALLEL = 2;
const MAX_URLS = 6; // blob: URLs kept alive (current + next + a few back)

const readJson = <T>(key: string, fallback: T): T => {
  try {
    return JSON.parse(localStorage.getItem(key) || 'null') ?? fallback;
  } catch {
    return fallback;
  }
};

/** Marrow's own songs have numeric ids (data/*.json; the files live on Cloudinary / public/songs). */
const isOwnId = (id: unknown) => /^\d+$/.test(String(id ?? ''));

/** The song any card / row / stored song points at, as a download key, or null (can't be downloaded):
 *  "yt:<videoId>" = a catalog song, "own:<n>" = one of Marrow's own songs (a plain file on a CORS CDN).
 *  iTunes cards ("itunes:<n>", 30 s previews) are never downloadable. */
export const dlKey = (song: unknown): string | null => {
  if (song == null) return null;
  if (typeof song !== 'object') {
    const v = videoIdOf(song);
    if (v) return `yt:${v}`;
    if (String(song).startsWith('own:')) return String(song);
    return isOwnId(song) ? `own:${song}` : null;
  }
  const s = song as any;
  const v = s.videoId || videoIdOf(s.id);
  if (v && /^[A-Za-z0-9_-]{11}$/.test(v)) return `yt:${v}`;
  if (isOwnId(s.id) && (s.songAudio || s.song || s.url)) return `own:${s.id}`;
  return null;
};

/** The audio file type from a file address (Marrow's own songs are MP3s). */
const mimeOf = (url: string) => {
  const ext = (/\.([a-z0-9]{2,4})(?:[?#]|$)/i.exec(url)?.[1] || '').toLowerCase();
  return ({ mp3: 'audio/mpeg', m4a: 'audio/mp4', mp4: 'audio/mp4', aac: 'audio/aac', ogg: 'audio/ogg', opus: 'audio/ogg', webm: 'audio/webm', wav: 'audio/wav', flac: 'audio/flac' } as Record<string, string>)[ext] || 'audio/mpeg';
};

/** Small cover address (catalog thumbnails carry their size in the URL). */
const smallCover = (url: string) => (url || '').replace(/=w\d+-h\d+/, '=w226-h226');

/** The ⋮ menu item for a song's download state (track lists, home song menu). Removing from a menu needs no
 *  extra confirm: the menu tap is already deliberate and the label says "Remove download". */
export const dlMenuIcon = (status?: DlStatus): string =>
  status === 'done' ? 'fa-solid fa-circle-check' : status === 'queued' || status === 'downloading' ? 'fa-solid fa-circle-stop' : 'fa-regular fa-circle-down';
export const dlMenuLabel = (st: DlState | null): string =>
  st?.status === 'done' ? 'Remove download' : st?.status === 'downloading' ? `Cancel download (${Math.round(st.progress * 100)}%)` : st?.status === 'queued' ? 'Cancel download' : 'Download';

export const formatBytes = (n: number): string => {
  if (!n) return '0 MB';
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)} GB`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(n >= 1e8 ? 0 : 1)} MB`;
  return `${Math.max(1, Math.round(n / 1e3))} KB`;
};

@Injectable({ providedIn: 'root' })
export class DownloadsService {
  private readonly api = inject(YtMusicApi);
  private readonly storage = inject(StorageService);
  private readonly toast = inject(ToastService);
  private readonly views = inject(ViewService);
  private readonly zone = inject(NgZone);

  /** Can this copy download at all? (App mode: the phone app, or a browser with the dev proxy / bridge.) */
  readonly available = isApp;
  /** Downloaded songs (the index), newest first. */
  readonly items = signal<DownloadMeta[]>([]);
  /** The index has been read from IndexedDB. */
  readonly ready = signal(false);
  /** Queued / downloading / failed songs. */
  private readonly active = signal<Record<string, DlState>>({});
  /** The queue in order (persisted). */
  readonly queue = signal<DlSong[]>(readJson<DlSong[]>(QUEUE_KEY, []));
  readonly online = signal(typeof navigator === 'undefined' ? true : navigator.onLine !== false);
  readonly wifiOnly = signal(readJson<boolean>(WIFI_KEY, false));
  private readonly dataSaver = inject(DataSaverService);
  /** Downloads wait for Wi-Fi: the setting, or Data saver (core/data-saver.ts). */
  readonly wifiOnlyNow = computed(() => this.wifiOnly() || this.dataSaver.on());
  /** On mobile data right now (navigator.connection.type, where the WebView tells; null = unknown). */
  readonly cellular = signal<boolean | null>(null);
  readonly sort = signal<DlSort>(readJson<DlSort>(SORT_KEY, 'recent'));
  /** Website: the "Downloads live in the Marrow app" sheet. */
  readonly sheetOpen = signal(false);
  /** MarrowFiles (APK 1.3.0+): downloads are files in a folder on the phone. null = IndexedDB only. */
  private readonly files: MarrowFilesPlugin | null = isApp ? filesPlugin() : null;
  readonly onDevice = !!this.files;
  /** Where new downloads go (null until the plugin answered / without it). */
  readonly folder = signal<FolderInfo | null>(null);
  /** "Find earlier downloads" / "Choose folder…" is running. */
  readonly folderBusy = signal(false);
  private readonly progressCbs = new Map<string, (received: number, total: number) => void>();
  private accessGranted = false;
  /** navigator.storage.estimate() (bytes) and whether the storage is persistent. */
  readonly storageInfo = signal<{ usage: number; quota: number; persisted: boolean | null } | null>(null);

  readonly doneIds = computed(() => new Set(this.items().map((m) => m.id)));
  readonly count = computed(() => this.items().length);
  readonly totalBytes = computed(() => this.items().reduce((n, m) => n + m.size + (m.coverSize || 0), 0));
  /** Waiting for Wi-Fi (switch on, phone on mobile data). */
  readonly waitingWifi = computed(() => this.wifiOnlyNow() && this.cellular() === true && this.queue().length > 0);
  /** Offline with something downloaded: autoplay sticks to downloads. */
  readonly offlineMode = computed(() => !this.online() && this.count() > 0);
  readonly sorted = computed(() => {
    const list = [...this.items()];
    const by = this.sort();
    const text = (s: string) => (s || '').toLocaleLowerCase();
    if (by === 'title') list.sort((a, b) => text(a.name).localeCompare(text(b.name)));
    else if (by === 'artist') list.sort((a, b) => text(a.singer).localeCompare(text(b.singer)) || text(a.name).localeCompare(text(b.name)));
    else if (by === 'size') list.sort((a, b) => b.size - a.size);
    else list.sort((a, b) => b.at - a.at);
    return list;
  });

  private readonly controllers = new Map<string, AbortController>();
  private running = 0;
  private readonly urls = new Map<string, string>(); // song key -> blob: URL (insertion order = age)
  private askedPersist = false;

  constructor() {
    if (typeof window === 'undefined') return;
    this.zone.runOutsideAngular(() => {
      window.addEventListener('online', () => this.zone.run(() => this.setOnline(true)));
      window.addEventListener('offline', () => this.zone.run(() => this.setOnline(false)));
      const conn = (navigator as any).connection;
      const readConn = () => this.cellular.set(conn?.type ? conn.type === 'cellular' : null);
      readConn();
      conn?.addEventListener?.('change', () => this.zone.run(() => {
        readConn();
        this.pump();
      }));
    });
    onDataSaverChange(() => this.zone.run(() => this.pump())); // Data saver off: waiting downloads may go
    if (MODE_SWITCH) (window as any).__marrowDownloads = this; // dev builds / tests (test/downloads.mjs)
    if (!this.available) {
      this.ready.set(true);
      return;
    }
    this.askPersist(); // old APKs keep everything in IndexedDB: ask the WebView not to evict it
    this.files?.addListener('progress', (p) => this.progressCbs.get(p.key)?.(p.received, p.total)).catch(() => {});
    store
      .all()
      .then((list) => this.items.set(list.sort((a, b) => b.at - a.at)))
      .catch((e) => console.warn('[downloads] storage unavailable:', e?.message || e))
      .then(() => this.syncFolder())
      .finally(() => {
        if (this.files) setTimeout(() => this.migrate(), 2500);
        this.ready.set(true);
        // anything already stored that is still in the queue (app closed after saving): drop it from the queue
        const done = this.doneIds();
        this.queue.update((q) => q.filter((s) => !done.has(s.id)));
        this.saveQueue();
        this.queue().forEach((s) => this.setState(s.id, { status: 'queued', progress: 0 }));
        this.pump();
      });
    this.refreshStorage();
  }

  // ---------- state for the UI ----------
  /** Download state of a song (id, card, row or stored song), or null = not downloaded. */
  state(song: unknown): DlState | null {
    const key = dlKey(song);
    if (!key) return null;
    if (this.doneIds().has(key)) return { status: 'done', progress: 1 };
    return this.active()[key] ?? null;
  }

  isDownloaded(song: unknown): boolean {
    const key = dlKey(song);
    return !!key && this.doneIds().has(key);
  }

  /** Can this song be downloaded? (catalog songs only; Marrow's own files and previews can't) */
  canDownload(song: unknown): boolean {
    return !this.available || !!dlKey(song); // (the website: every button opens the "in the app" sheet)
  }

  open(): void {
    this.views.open({ kind: 'downloads', id: 'all', title: 'Downloads' });
  }

  // ---------- actions ----------
  /** The Download button: not downloaded → download; queued / downloading → cancel; done → remove. */
  toggle(song: SongData | StoredSong): void {
    if (!this.available) return this.sheetOpen.set(true);
    const st = this.state(song);
    const key = dlKey(song);
    if (!key) return;
    if (st?.status === 'done') return void this.remove(key);
    if (st?.status === 'queued' || st?.status === 'downloading') return this.cancel(key);
    this.download(song);
  }

  download(song: SongData | StoredSong): void {
    if (!this.available) return this.sheetOpen.set(true);
    const item = this.toDl(song);
    if (!item) return this.toast.showToast('dlCant', this.nameOf(song));
    if (this.doneIds().has(item.id) || this.queue().some((s) => s.id === item.id)) return;
    this.enqueue([item]);
    this.toast.showToast(this.waitingNote() ? 'dlWaiting' : 'dlQueued', item.name);
  }

  downloadMany(songs: (SongData | StoredSong)[]): void {
    if (!this.available) return this.sheetOpen.set(true);
    const queued = new Set(this.queue().map((s) => s.id));
    const done = this.doneIds();
    const fresh: DlSong[] = [];
    let skipped = 0;
    for (const s of songs) {
      const item = this.toDl(s);
      if (!item) skipped++;
      else if (!done.has(item.id) && !queued.has(item.id)) {
        queued.add(item.id);
        fresh.push(item);
      }
    }
    if (!fresh.length) return this.toast.showToast(skipped && !songs.some((s) => this.isDownloaded(s)) ? 'dlCant' : 'dlAllDone');
    this.enqueue(fresh);
    this.toast.showToast(this.waitingNote() ? 'dlWaiting' : 'dlManyQueued', `${fresh.length} song${fresh.length === 1 ? '' : 's'}`);
  }

  /** Are all these (downloadable) songs downloaded or on their way? */
  allQueuedOrDone(songs: unknown[]): boolean {
    const keys = songs.map(dlKey).filter(Boolean) as string[];
    if (!keys.length) return false;
    const queued = new Set(this.queue().map((s) => s.id));
    const done = this.doneIds();
    return keys.every((k) => done.has(k) || queued.has(k));
  }

  /** How many of these songs are downloaded. */
  doneOf(songs: unknown[]): number {
    const done = this.doneIds();
    return songs.filter((s) => {
      const k = dlKey(s);
      return !!k && done.has(k);
    }).length;
  }

  cancel(id: SongId): void {
    const key = dlKey(id) ?? String(id);
    this.controllers.get(key)?.abort();
    this.controllers.delete(key);
    this.queue.update((q) => q.filter((s) => s.id !== key));
    this.saveQueue();
    this.clearState(key);
    this.dropFailed(key);
    this.pump();
  }

  cancelAll(): void {
    for (const s of this.queue()) this.controllers.get(s.id)?.abort();
    this.controllers.clear();
    this.queue.set([]);
    this.saveQueue();
    this.active.set({});
    this.failedSongs.set([]);
  }

  /** Songs whose download failed (shown on the Downloads page with Try again). */
  readonly failedSongs = signal<DlSong[]>([]);

  /** Retry a failed download. */
  retry(id: string): void {
    const song = this.failedSongs().find((s) => s.id === id);
    this.dropFailed(id);
    if (song) this.enqueue([song]);
  }

  private dropFailed(id: string): void {
    if (this.failedSongs().some((s) => s.id === id)) this.failedSongs.update((l) => l.filter((s) => s.id !== id));
  }

  async remove(id: SongId): Promise<void> {
    const key = dlKey(id) ?? String(id);
    const meta = this.items().find((m) => m.id === key);
    if (meta) await this.deleteStored([meta]);
    else await store.remove([key]).catch(() => {});
    this.items.update((list) => list.filter((m) => m.id !== key));
    this.dropUrl(key);
    this.refreshStorage();
    if (meta) this.toast.showToast('dlRemoved', meta.name);
  }

  async removeAll(): Promise<void> {
    const ids = this.items().map((m) => m.id);
    await this.deleteStored(this.items());
    this.items.set([]);
    ids.forEach((id) => this.dropUrl(id));
    this.refreshStorage();
    this.toast.showToast('dlRemovedAll');
  }

  setWifiOnly(on: boolean): void {
    this.wifiOnly.set(on);
    try {
      localStorage.setItem(WIFI_KEY, JSON.stringify(on));
    } catch {}
    this.pump();
  }

  setSort(sort: DlSort): void {
    this.sort.set(sort);
    try {
      localStorage.setItem(SORT_KEY, JSON.stringify(sort));
    } catch {}
  }

  // ---------- playback ----------
  /** A blob: URL of the stored audio (null when not downloaded / unreadable). Kept alive for the few most recent. */
  async localUrl(song: unknown): Promise<string | null> {
    const key = dlKey(song);
    if (!key || !this.doneIds().has(key)) return null;
    const hit = this.urls.get(key);
    if (hit) {
      this.urls.delete(key); // refresh its age
      this.urls.set(key, hit);
      return hit;
    }
    try {
      const meta = this.items().find((m) => m.id === key);
      const blob = meta?.file && this.files ? await readFile(this.files, meta.file.uri, meta.size, meta.mime) : await store.audio(key);
      if (!blob || !blob.size) return null;
      const url = URL.createObjectURL(blob);
      this.urls.set(key, url);
      this.trimUrls();
      return url;
    } catch {
      return null;
    }
  }

  /** A blob: URL of the stored cover (null without one). */
  private readonly coverUrls = new Map<string, string>();
  async coverUrl(id: string): Promise<string | null> {
    const hit = this.coverUrls.get(id);
    if (hit) return hit;
    try {
      const blob = await store.cover(id);
      if (!blob) return null;
      const url = URL.createObjectURL(blob);
      this.coverUrls.set(id, url);
      return url;
    } catch {
      return null;
    }
  }

  /** Covers that couldn't be fetched at download time (image hosts answer 429 to bursts): try again, one at a time,
   *  while online (the Downloads page calls this). */
  private backfilling = false;
  async backfillCovers(): Promise<void> {
    if (this.backfilling || !this.online()) return;
    this.backfilling = true;
    try {
      for (const m of this.items().filter((x) => !x.coverSize && x.image)) {
        if (!this.online()) break;
        const blob = await fetchCoverAny([smallCover(m.image), m.image], new AbortController().signal);
        if (!blob || !this.items().some((x) => x.id === m.id)) continue;
        const next = { ...m, coverSize: blob.size };
        await store.putCover(next, blob).catch(() => {});
        this.items.update((list) => list.map((x) => (x.id === m.id ? next : x)));
        await new Promise((r) => setTimeout(r, 800));
      }
    } finally {
      this.backfilling = false;
    }
  }

  /** Offline: may this queued song play? (only downloaded ones) */
  playableOffline = (id: SongId): boolean => {
    const song = this.storage.getSongsFromLS().find((s) => String(s.id) === String(id));
    return this.isDownloaded(song ?? id);
  };

  /** Offline with nothing queued that's downloaded: the next downloaded song after `currentId` (Downloads order). */
  nextOffline(currentId: SongId | undefined): SongId | undefined {
    const list = this.sorted();
    if (!list.length) return undefined;
    const cur = this.storage.getSongsFromLS().find((s) => String(s.id) === String(currentId));
    const key = dlKey(cur ?? currentId);
    const at = list.findIndex((m) => m.id === key);
    const next = list[(at + 1) % list.length];
    if (list.length === 1 && at === 0) return undefined; // only the song that just ended
    const song = this.toSong(next);
    this.storage.saveSong(song);
    return song.id;
  }

  /** A downloaded song as a Marrow card (songsLS shape via saveSong). */
  toSong(m: DownloadMeta): SongData {
    if (!m.videoId) {
      // Marrow's own song: its full songsLS record when it's there (mood / genre / album stay as they were)
      const id = Number(m.songId ?? m.id.slice(4));
      const s = this.storage.getSongsFromLS().find((x) => String(x.id) === String(id));
      if (s) return { id: s.id, name: s.songName, singer: s.songSinger, image: s.songImage, song: s.songAudio || m.url || '', genre: s.genre, mood: s.mood, duration: s.duration ?? m.duration, artists: s.artists, album: s.album ?? null };
    }
    return {
      // Marrow's own songs play back under their original numeric id (likes, history, the library copy all match)
      id: m.videoId ? m.id : Number(m.songId ?? m.id.slice(4)), name: m.name, singer: m.singer, image: m.image, song: m.url || '',
      duration: m.duration, ...(m.videoId ? { videoId: m.videoId } : {}), artists: m.artists, album: m.album ?? null,
    };
  }

  // ---------- files on the phone (MarrowFiles) ----------
  /** "Choose folder…": the system folder picker; new downloads go there. */
  async chooseFolder(): Promise<boolean> {
    if (!this.files || this.folderBusy()) return false;
    this.folderBusy.set(true);
    try {
      const info = await this.files.chooseFolder();
      this.folder.set(info);
      const found = await this.syncFolder();
      this.toast.showToast(found ? 'dlFound' : 'dlFolder', found ? `${found} ${found === 1 ? 'song' : 'songs'}` : info.label);
      return true;
    } catch (e: any) {
      if (e?.code !== 'CANCELLED') this.toast.showToast('dlFolderFail');
      return false;
    } finally {
      this.folderBusy.set(false);
    }
  }

  /** Back to Music/Marrow Music. */
  async useDefaultFolder(): Promise<void> {
    if (!this.files) return;
    try {
      const info = await this.files.useDefaultFolder();
      this.folder.set(info);
      this.toast.showToast('dlFolder', info.label);
    } catch {}
  }

  /** Merge the folders' indexes into the list: songs found there (reinstall / cleared data / a folder picked
   *  again) are added, songs whose file was deleted elsewhere are dropped. Returns how many were added. */
  async syncFolder(): Promise<number> {
    const files = this.files;
    if (!files) return 0;
    try {
      const res = await files.list();
      this.folder.set(res.folder);
      const scanned = new Set(res.scanned || []);
      const found = new Map<string, FileEntry>();
      for (const e of res.entries || []) if (e?.key && !found.has(e.key)) found.set(e.key, e);
      const keep: DownloadMeta[] = [];
      const changed: DownloadMeta[] = [];
      const gone: string[] = [];
      const adopted: string[] = [];
      for (const m of this.items()) {
        const e = found.get(m.id);
        found.delete(m.id);
        if (e) {
          const next = { ...m, size: e.size || m.size, file: { uri: e.uri, name: e.name, folder: e.folder } };
          if (!m.file) adopted.push(m.id); // its file was saved but the index entry here wasn't updated
          if (!m.file || m.file.uri !== e.uri || m.file.name !== e.name) changed.push(next);
          keep.push(next);
        } else if (m.file && scanned.has(m.file.folder)) gone.push(m.id); // deleted outside Marrow
        else keep.push(m);
      }
      let added = 0;
      for (const e of found.values()) {
        const meta = this.fromIndex(e);
        if (!meta) continue;
        keep.push(meta);
        changed.push(meta);
        added++;
      }
      await store.putMeta(changed).catch(() => {});
      for (const id of adopted) await store.removeAudio(id).catch(() => {});
      if (gone.length) {
        await store.remove(gone).catch(() => {});
        gone.forEach((id) => this.dropUrl(id));
      }
      if (added || gone.length || changed.length) this.zone.run(() => this.items.set(keep.sort((a, b) => b.at - a.at)));
      return added;
    } catch (e: any) {
      console.warn('[downloads] folder not readable:', e?.message || e);
      return 0;
    }
  }

  /** An index line from the folder → a Downloads entry (null when it isn't one of ours). */
  private fromIndex(e: FileEntry): DownloadMeta | null {
    const m = (e.meta || {}) as Partial<DownloadMeta>;
    if (!e.key || m.id !== e.key || !/^(yt|own):/.test(e.key)) return null;
    return {
      id: e.key, videoId: m.videoId || '', songId: m.songId, url: m.url, name: m.name || e.name.replace(/\.[a-z0-9]+$/i, ''),
      singer: m.singer || '', artists: m.artists, album: m.album ?? null, duration: m.duration, image: m.image || '', size: e.size || m.size || 0,
      coverSize: 0, mime: m.mime || 'audio/mp4', itag: m.itag || 0, at: m.at || Date.now(),
      file: { uri: e.uri, name: e.name, folder: e.folder },
    };
  }

  /** Old IndexedDB downloads → files in the folder, one at a time; the IndexedDB copy goes only after the file
   *  is confirmed (same size). Anything that fails stays in IndexedDB and is tried again at the next launch. */
  private migrating = false;
  async migrate(): Promise<number> {
    const files = this.files;
    if (!files || this.migrating) return 0;
    this.migrating = true;
    let moved = 0;
    try {
      for (const m of this.items().filter((x) => !x.file)) {
        if (!this.items().some((x) => x.id === m.id && !x.file)) continue;
        try {
          const blob = await store.audio(m.id);
          if (!blob?.size) continue;
          await this.ensureAccess();
          for (let off = 0; off < blob.size; off += 512 * 1024) {
            await files.appendPart({ key: m.id, data: await blobToBase64(blob.slice(off, off + 512 * 1024)), reset: off === 0 });
          }
          const entry = await files.commit({ key: m.id, fileName: safeFileName(m.singer, m.name, extFor(m.mime, m.url)), mime: m.mime, meta: indexMeta(m) });
          if (entry.size !== blob.size) throw new Error(`moved ${entry.size} of ${blob.size} bytes`);
          const next: DownloadMeta = { ...m, file: { uri: entry.uri, name: entry.name, folder: entry.folder } };
          await store.putMeta([next]);
          await store.removeAudio(m.id);
          this.zone.run(() => this.items.update((list) => list.map((x) => (x.id === m.id ? next : x))));
          moved++;
        } catch (e: any) {
          files.discardPart({ key: m.id }).catch(() => {});
          console.warn(`[downloads] ${m.id} stays in the app storage for now:`, e?.message || e);
          if (e?.code === 'NO_ACCESS') break; // Android 6-9 said no: don't ask again for every song
        }
      }
    } finally {
      this.migrating = false;
    }
    if (moved) this.refreshStorage();
    return moved;
  }

  /** Android 6-9: storage permission for the public Music folder (asked once). */
  private async ensureAccess(): Promise<void> {
    if (this.accessGranted || !this.files) return;
    const { granted } = await this.files.ensureAccess();
    if (!granted) throw Object.assign(new Error('Marrow needs storage access to save songs'), { code: 'NO_ACCESS' });
    this.accessGranted = true;
  }

  /** Delete downloads: the files on the phone (and their index lines) + the IndexedDB entries. */
  private async deleteStored(metas: DownloadMeta[]): Promise<void> {
    for (const m of metas) {
      if (m.file && this.files) await this.files.remove({ key: m.id, uri: m.file.uri, folder: m.file.folder }).catch(() => {});
    }
    await store.remove(metas.map((m) => m.id)).catch(() => {});
  }

  // ---------- the queue ----------
  private enqueue(items: DlSong[]): void {
    items.forEach((s) => this.dropFailed(s.id));
    this.queue.update((q) => [...q, ...items]);
    this.saveQueue();
    items.forEach((s) => this.setState(s.id, { status: 'queued', progress: 0 }));
    this.askPersist();
    this.pump();
  }

  private waitingNote(): boolean {
    return !this.online() || (this.wifiOnlyNow() && this.cellular() === true);
  }

  private canRun(): boolean {
    return this.ready() && this.online() && !(this.wifiOnlyNow() && this.cellular() === true);
  }

  private pump(): void {
    if (!this.available || !this.canRun()) return;
    while (this.running < PARALLEL) {
      const next = this.queue().find((s) => !this.controllers.has(s.id) && this.active()[s.id]?.status === 'queued');
      if (!next) return;
      this.running++;
      const ctrl = new AbortController();
      this.controllers.set(next.id, ctrl);
      this.run(next, ctrl).finally(() => {
        this.running--;
        if (this.controllers.get(next.id) === ctrl) this.controllers.delete(next.id);
        this.pump();
      });
    }
  }

  private async run(song: DlSong, ctrl: AbortController): Promise<void> {
    const { id } = song;
    this.setState(id, { status: 'downloading', progress: 0 });
    let lastPaint = 0;
    const progress = (received: number, total: number) => {
      const now = performance.now();
      if (now - lastPaint < 150 && received < total) return; // a few repaints per second are enough
      lastPaint = now;
      this.zone.run(() => this.setState(id, { status: 'downloading', progress: total ? received / total : 0, received, total }));
    };
    try {
      // the audio: a real file on the phone (APK 1.3.0+) or a Blob for IndexedDB (older APKs, dev browser)
      const got = this.files ? await this.fetchToFile(song, ctrl, progress) : await this.fetchToBlob(song, ctrl, progress);
      if (!got || ctrl.signal.aborted) return;
      const cover = await fetchCoverAny([smallCover(song.image), song.image], ctrl.signal);
      if (ctrl.signal.aborted) {
        if (this.files) this.files.discardPart({ key: id }).catch(() => {});
        return;
      }
      const meta: DownloadMeta = {
        id, videoId: song.videoId, songId: song.songId, url: song.url, name: song.name, singer: song.singer, artists: song.artists, album: song.album ?? null,
        duration: song.duration, image: song.image, size: got.size, coverSize: cover?.size || 0, mime: got.mime, itag: got.itag, at: Date.now(),
      };
      if (this.files) {
        // move the part into the folder as "Artist - Title.ext" (+ its line in the folder's index)
        await this.ensureAccess();
        const entry = await this.files.commit({ key: id, fileName: safeFileName(song.singer, song.name, extFor(got.mime, song.url)), mime: got.mime, meta: indexMeta(meta) });
        meta.file = { uri: entry.uri, name: entry.name, folder: entry.folder };
        meta.size = entry.size || meta.size;
      }
      await store.put(meta, got.blob, cover);
      if (ctrl.signal.aborted) {
        await this.deleteStored([meta]); // cancelled while saving
        return;
      }
      this.zone.run(() => {
        this.items.update((list) => [meta, ...list.filter((m) => m.id !== id)]);
        this.queue.update((q) => q.filter((s) => s.id !== id));
        this.saveQueue();
        this.clearState(id);
        this.batchDone++;
        if (!this.queue().length) {
          this.toast.showToast(this.batchDone > 1 ? 'dlManyDone' : 'dlDone', this.batchDone > 1 ? `${this.batchDone} songs` : song.name);
          this.batchDone = 0;
        }
        this.refreshStorage();
      });
    } catch (e: any) {
      if (this.files) this.files.discardPart({ key: id }).catch(() => {});
      if (e?.name === 'AbortError' || ctrl.signal.aborted) return;
      this.zone.run(() => this.failedRun(song, e));
    }
  }

  /** IndexedDB path (no plugin): the whole song in memory, 1 MB ranges, then one Blob. */
  private async fetchToBlob(song: DlSong, ctrl: AbortController, progress: (r: number, t: number) => void): Promise<Fetched | null> {
    const { videoId } = song;
    const parts: (ArrayBuffer | undefined)[] = [];
    let stream: { href: string; mimeType: string; itag: number; contentLength: number | null } | null = null;
    if (!videoId) {
      // Marrow's own song: its file straight from the CDN (Cloudinary sends CORS; the phone uses CapacitorHttp)
      if (!song.url) throw new Error('No file for this song');
      const href = new URL(song.url, location.href).href;
      await downloadRanges(href, parts, 0, ctrl.signal, progress);
      stream = { href, mimeType: mimeOf(href), itag: 0, contentLength: null };
    }
    let fetched = !!stream; // (own songs: done above)
    for (let attempt = 0; !fetched; attempt++) {
      const s = await this.api.deviceStream(videoId);
      if (ctrl.signal.aborted) return null;
      if (stream && (s.itag !== stream.itag || s.contentLength !== stream.contentLength)) parts.length = 0; // other file: start over
      stream = s;
      try {
        await downloadRanges(s.href, parts, s.contentLength || 0, ctrl.signal, progress);
        fetched = true;
      } catch (e: any) {
        // the link expired / was refused: blame its player client (like a failed playback) and resolve again
        if (e?.name !== 'AbortError' && [401, 403, 404, 410].includes(e?.status) && attempt < 2) {
          this.api.invalidateAudio(videoId);
          continue;
        }
        throw e;
      }
    }
    if (ctrl.signal.aborted || !stream) return null;
    const mime = (stream.mimeType || 'audio/mp4').split(';')[0].trim() || 'audio/mp4';
    const blob = new Blob(parts as ArrayBuffer[], { type: mime });
    if (blob.size < 20_000 || (stream.contentLength && blob.size !== stream.contentLength)) throw new Error(`The file came back incomplete (${blob.size} of ${stream.contentLength ?? '?'} bytes, ${parts.filter(Boolean).length} parts)`);
    return { blob, size: blob.size, mime, itag: stream.itag };
  }

  /** File path (MarrowFiles): the phone downloads into a private part file itself (nothing big crosses into JS);
   *  a refused / expired link is resolved again and the part continues when it's the same file. */
  private async fetchToFile(song: DlSong, ctrl: AbortController, progress: (r: number, t: number) => void): Promise<Fetched | null> {
    const files = this.files!;
    const key = song.id;
    const onAbort = () => files.cancel({ key }).catch(() => {});
    ctrl.signal.addEventListener('abort', onAbort);
    this.progressCbs.set(key, progress);
    try {
      if (!song.videoId) {
        if (!song.url) throw new Error('No file for this song');
        const href = new URL(song.url, location.href).href;
        const r = await files.fetch({ key, url: href, restart: true }).catch(fileError);
        if (r.size < 20_000) throw new Error(`The file came back incomplete (${r.size} bytes)`);
        return { blob: null, size: r.size, mime: mimeOf(href), itag: 0 };
      }
      let stream: { itag: number; contentLength: number | null } | null = null;
      let restart = true;
      for (let attempt = 0; ; attempt++) {
        const s = await this.api.deviceStream(song.videoId);
        if (ctrl.signal.aborted) return null;
        if (stream && (s.itag !== stream.itag || s.contentLength !== stream.contentLength)) restart = true; // other file
        stream = s;
        try {
          const r = await files.fetch({ key, url: new URL(s.href, location.href).href, total: s.contentLength || 0, restart }).catch(fileError);
          if (r.size < 20_000 || (s.contentLength && r.size !== s.contentLength)) {
            await files.discardPart({ key }).catch(() => {});
            throw new Error(`The file came back incomplete (${r.size} of ${s.contentLength ?? '?'} bytes)`);
          }
          const mime = (s.mimeType || 'audio/mp4').split(';')[0].trim() || 'audio/mp4';
          return { blob: null, size: r.size, mime, itag: s.itag };
        } catch (e: any) {
          restart = false;
          if (e?.name !== 'AbortError' && [401, 403, 404, 410].includes(e?.status) && attempt < 2) {
            this.api.invalidateAudio(song.videoId);
            continue;
          }
          throw e;
        }
      }
    } finally {
      ctrl.signal.removeEventListener('abort', onAbort);
      this.progressCbs.delete(key);
    }
  }
  private batchDone = 0;

  private failedRun(song: DlSong, e: any): void {
    const offline = e?.code === 'OFFLINE' || e instanceof TypeError || (typeof navigator !== 'undefined' && navigator.onLine === false);
    if (offline) {
      // keep it queued: it starts again when the network is back
      this.setState(song.id, { status: 'queued', progress: 0 });
      if (navigator.onLine === false) this.online.set(false);
      else setTimeout(() => this.pump(), 15000);
      return;
    }
    const full = e?.name === 'QuotaExceededError' || /quota/i.test(e?.message || '');
    console.warn(`[downloads] ${song.id} failed:`, e?.code || e?.status || '', e?.message || e);
    this.queue.update((q) => q.filter((s) => s.id !== song.id));
    this.saveQueue();
    this.failedSongs.update((l) => [...l.filter((s) => s.id !== song.id), song]);
    this.setState(song.id, { status: 'error', progress: 0, error: full ? 'No space left' : e?.message || 'Download failed' });
    if (full) {
      this.toast.showToast('dlFull');
      this.cancelAll();
    } else this.toast.showToast('dlFailed', song.name);
  }

  private setOnline(on: boolean): void {
    this.online.set(on);
    if (on) this.pump();
  }

  private setState(id: string, st: DlState): void {
    this.active.update((m) => ({ ...m, [id]: st }));
  }

  private clearState(id: string): void {
    this.active.update((m) => {
      if (!(id in m)) return m;
      const { [id]: _gone, ...rest } = m;
      return rest;
    });
  }

  private saveQueue(): void {
    try {
      if (this.queue().length) localStorage.setItem(QUEUE_KEY, JSON.stringify(this.queue()));
      else localStorage.removeItem(QUEUE_KEY);
    } catch {}
  }

  private toDl(song: any): DlSong | null {
    const key = dlKey(song);
    if (!key) return null;
    const name = song.name ?? song.songName ?? 'Song';
    const singer = song.singer ?? song.songSinger ?? '';
    const image = imageUrl(song.image ?? song.songImage ?? '');
    const own = key.startsWith('own:');
    return {
      id: key, videoId: own ? '' : key.slice(3), name, singer, image, artists: song.artists, album: song.album ?? null,
      duration: song.duration || undefined,
      ...(own ? { songId: Number(song.id), url: songUrl(song.songAudio ?? song.song ?? song.url ?? '') } : {}),
    };
  }

  private nameOf = (song: any) => song?.name ?? song?.songName ?? '';

  private trimUrls(): void {
    const playing = (document.getElementById('audioPlayer') as HTMLAudioElement | null)?.src;
    for (const [key, url] of this.urls) {
      if (this.urls.size <= MAX_URLS) break;
      if (url === playing) continue;
      URL.revokeObjectURL(url);
      this.urls.delete(key);
    }
  }

  private dropUrl(key: string): void {
    const url = this.urls.get(key);
    const playing = (document.getElementById('audioPlayer') as HTMLAudioElement | null)?.src;
    if (url && url !== playing) URL.revokeObjectURL(url); // the playing song keeps its URL until it changes
    this.urls.delete(key);
  }

  private askPersist(): void {
    if (this.askedPersist) return;
    this.askedPersist = true;
    navigator.storage?.persist?.().then(() => this.refreshStorage(), () => {});
  }

  async refreshStorage(): Promise<void> {
    try {
      const est = await navigator.storage?.estimate?.();
      const persisted = (await navigator.storage?.persisted?.()) ?? null;
      if (est) this.storageInfo.set({ usage: est.usage || 0, quota: est.quota || 0, persisted });
    } catch {}
  }
}
