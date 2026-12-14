// "On this phone" (2026-12-14): the audio files already on the listener's phone, played inside Marrow.
//
// Two sources, one page (browse/local-music/local-music-page.component.ts, view kind 'local-music'):
//  - Native (APK with the MarrowLocalMusic plugin, local-music.plugin.ts): permission asked only when the listener
//    taps "Allow", then MediaStore's list (songs, albums, artists, folders). Audio + covers are served by the plugin
//    at the page's own origin ({base}/audio/<id> with real Range answers, {base}/art/<id>?s=<px>), so seeking, the
//    equalizer and the visualizer work like for any same-origin file.
//  - No plugin (the website, APKs before 1.3.0 that get this JS by OTA): "Pick audio files" (<input type=file>) →
//    blob: URLs for this session only; title / artist / album / cover from an ID3 tag when there is one, else from
//    the file name ("Artist - Title.mp3").
// Songs are "local:<MediaStore id>" / "local:f-<hash>" and play through the normal player (PlaySongService.playLocal):
// queue, autoplay within the list, lock screen, equalizer, lyrics by title + artist. Nothing about them goes to
// Marrow's server: no listening events, no taste deltas (PlaybackExtrasService / TasteService skip local ids); the
// play history stays on the device like every play.
import { Injectable, Injector, computed, inject, signal } from '@angular/core';
import { SongData, StoredSong } from '../../core/models';
import { ViewService } from '../view.service';
import { LibraryActionsService } from '../library-actions.service';
import { LocalPermission, MarrowLocalMusicPlugin, NativeLocalSong, localMusicPlugin } from './local-music.plugin';
import { readTags, tagsFromName } from './id3';

export const LOCAL_PREFIX = 'local:';
/** Is this one of the phone's own files (On this phone)? */
export const isLocalSongId = (id: unknown): boolean => String(id ?? '').startsWith(LOCAL_PREFIX);

export type LocalSort = 'added' | 'title' | 'artist' | 'album';
export type LocalChip = 'songs' | 'albums' | 'artists' | 'folders';
export const LOCAL_SORTS: { id: LocalSort; label: string }[] = [
  { id: 'added', label: 'Recently added' },
  { id: 'title', label: 'Title' },
  { id: 'artist', label: 'Artist' },
  { id: 'album', label: 'Album' },
];

/** A song of the page (seconds, ms since 1970). */
export interface LocalTrack {
  id: string; // "local:…"
  title: string;
  artist: string;
  album: string;
  albumKey: string;
  duration: number;
  size: number;
  added: number;
  folder: string;
  mime: string;
  /** small cover for rows / cards ('' = none) */
  thumb: string;
  /** bigger cover for the player / lock screen ('' = none) */
  cover: string;
  audio: string;
  picked?: boolean;
}

export interface LocalGroup {
  kind: Exclude<LocalChip, 'songs'>;
  key: string;
  title: string;
  sub: string;
  thumb: string;
  tracks: LocalTrack[];
}

/** Containers the phone's WebView can't play (the list hides them; counted in `unplayable`). */
const UNPLAYABLE = /(x-ms-wma|amr|midi|x-mid|sp-midi|x-matroska|x-realaudio|vnd\.rn-realaudio|imelody|x-aiff|aiff|ac3|dts)/i;
const SORT_LS = 'marrowLocalSortLS';
const ALL_LS = 'marrowLocalAllLS';
/** Most songs handed to one Play / Shuffle (they are saved to songsLS like any queue). */
export const MAX_QUEUE = 500;

const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });
const cmp = (a: string, b: string) => (!a && b ? 1 : a && !b ? -1 : collator.compare(a, b));
const readLS = (k: string) => {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
};
const writeLS = (k: string, v: string) => {
  try {
    localStorage.setItem(k, v);
  } catch {}
};
const hash = (s: string) => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36);
};

@Injectable({ providedIn: 'root' })
export class LocalMusicService {
  private readonly views = inject(ViewService);
  // (lazy: PlaySongService injects this service and LibraryActionsService injects PlaySongService)
  private readonly injector = inject(Injector);
  private get actions(): LibraryActionsService {
    return this.injector.get(LibraryActionsService);
  }
  private readonly plugin: MarrowLocalMusicPlugin | null = localMusicPlugin();

  /** The APK can read the phone's music itself (else: Pick audio files). */
  readonly native = !!this.plugin;
  readonly title = this.native ? 'On this phone' : 'On this device';

  readonly permission = signal<LocalPermission | 'unknown'>(this.native ? 'unknown' : 'granted');
  readonly loading = signal(false);
  readonly loaded = signal(false);
  readonly error = signal<string | null>(null);
  private readonly scanned = signal<LocalTrack[]>([]);
  readonly picked = signal<LocalTrack[]>([]);
  /** Files on the phone the WebView can't play (hidden from the list). */
  readonly unplayable = signal(0);
  readonly includeAll = signal(readLS(ALL_LS) === '1');

  readonly sort = signal<LocalSort>((LOCAL_SORTS.some((s) => s.id === readLS(SORT_LS)) ? readLS(SORT_LS) : 'added') as LocalSort);
  readonly chip = signal<LocalChip>('songs');
  readonly query = signal('');
  /** An album / artist / folder opened on the page (null = the chip's list). */
  readonly group = signal<{ kind: LocalGroup['kind']; key: string } | null>(null);

  private base = '';
  private readonly blobs = new Map<string, string>(); // picked id → blob: URL (this session)

  /** Every song (MediaStore + picked files), newest first. */
  readonly tracks = computed(() => {
    const all = [...this.picked(), ...this.scanned()];
    return all.sort((a, b) => b.added - a.added);
  });
  readonly count = computed(() => this.tracks().length);

  private readonly matching = computed(() => {
    const q = this.query().trim().toLowerCase();
    const all = this.tracks();
    if (!q) return all;
    const words = q.split(/\s+/);
    return all.filter((t) => {
      const hay = `${t.title} ${t.artist} ${t.album} ${t.folder}`.toLowerCase();
      return words.every((w) => hay.includes(w));
    });
  });

  /** Songs after search + sort. */
  readonly songs = computed(() => sortTracks(this.matching(), this.sort()));

  readonly albums = computed(() => this.groups('albums'));
  readonly artists = computed(() => this.groups('artists'));
  readonly folders = computed(() => this.groups('folders'));

  /** The open album / artist / folder with its songs (album order: as tagged = title within the album). */
  readonly openGroup = computed<LocalGroup | null>(() => {
    const g = this.group();
    if (!g) return null;
    const list = g.kind === 'albums' ? this.albums() : g.kind === 'artists' ? this.artists() : this.folders();
    return list.find((x) => x.key === g.key) ?? null;
  });

  private groups(kind: LocalGroup['kind']): LocalGroup[] {
    const map = new Map<string, LocalGroup>();
    for (const t of this.matching()) {
      const key = kind === 'albums' ? t.albumKey : kind === 'artists' ? t.artist.toLowerCase() || '?' : t.folder || '?';
      let g = map.get(key);
      if (!g) {
        const title =
          kind === 'albums' ? t.album || 'Unknown album' : kind === 'artists' ? t.artist || 'Unknown artist' : t.folder.split('/').pop() || 'Phone storage';
        g = { kind, key, title, sub: '', thumb: '', tracks: [] };
        map.set(key, g);
      }
      g.tracks.push(t);
      if (!g.thumb && t.thumb) g.thumb = t.thumb;
    }
    const list = [...map.values()];
    for (const g of list) {
      const n = g.tracks.length;
      const songs = `${n} ${n === 1 ? 'song' : 'songs'}`;
      if (kind === 'albums') g.sub = [g.tracks[0].artist || '', songs].filter(Boolean).join(' • ');
      else if (kind === 'folders') g.sub = `${g.key === '?' ? '' : g.key + ' • '}${songs}`;
      else g.sub = songs;
      g.tracks = kind === 'artists' || kind === 'folders' ? sortTracks(g.tracks, this.sort()) : sortTracks(g.tracks, 'title');
    }
    return list.sort((a, b) => cmp(a.title, b.title));
  }

  // ---------- page ----------
  open(): void {
    this.views.open({ kind: 'local-music', id: 'all', title: this.title });
  }

  /** The page opened / came back to the foreground: read the permission, then the list (once). */
  async refresh(force = false): Promise<void> {
    if (!this.plugin) return;
    try {
      const { state } = await this.plugin.checkPermission();
      this.permission.set(state);
      if (state === 'granted' && (force || !this.loaded())) await this.scan();
    } catch (e: any) {
      this.error.set(e?.message || 'Could not read the music on this phone');
    }
  }

  /** "Allow": Android's permission dialog (only ever from this tap). */
  async allow(): Promise<void> {
    if (!this.plugin) return;
    try {
      const { state } = await this.plugin.requestPermission();
      this.permission.set(state);
      if (state === 'granted') await this.scan();
    } catch (e: any) {
      this.error.set(e?.message || 'Could not ask for the permission');
    }
  }

  openSettings(): void {
    this.plugin?.openSettings().catch(() => {});
  }

  setSort(s: LocalSort): void {
    this.sort.set(s);
    writeLS(SORT_LS, s);
  }

  setIncludeAll(on: boolean): void {
    this.includeAll.set(on);
    writeLS(ALL_LS, on ? '1' : '0');
    if (this.permission() === 'granted') void this.scan();
  }

  async scan(): Promise<void> {
    if (!this.plugin || this.loading()) return;
    this.loading.set(true);
    this.error.set(null);
    try {
      const { base, songs } = await this.plugin.list({ includeAll: this.includeAll() });
      this.base = String(base || '').replace(/\/+$/, '');
      let bad = 0;
      const list: LocalTrack[] = [];
      for (const s of songs || []) {
        if (s.mime && UNPLAYABLE.test(s.mime)) {
          bad++;
          continue;
        }
        list.push(this.fromNative(s));
      }
      this.unplayable.set(bad);
      this.scanned.set(list);
      this.loaded.set(true);
    } catch (e: any) {
      if (e?.code === 'PERMISSION') this.permission.set('denied');
      else this.error.set(e?.message || 'Could not read the music on this phone');
    } finally {
      this.loading.set(false);
    }
  }

  private fromNative(s: NativeLocalSong): LocalTrack {
    const id = String(s.id);
    const art = `${this.base}/art/${encodeURIComponent(id)}`;
    const album = s.album || '';
    return {
      id: LOCAL_PREFIX + id,
      title: s.title || tagsFromName(s.name || '').title || 'Untitled',
      artist: s.artist || '',
      album,
      albumKey: s.albumId ? `a${s.albumId}` : `n${album.toLowerCase()}|${(s.artist || '').toLowerCase()}`,
      duration: Math.round((Number(s.duration) || 0) / 1000),
      size: Number(s.size) || 0,
      added: (Number(s.dateAdded) || 0) * 1000,
      folder: s.folder || '',
      mime: s.mime || '',
      thumb: `${art}?s=160`,
      cover: `${art}?s=512`,
      audio: `${this.base}/audio/${encodeURIComponent(id)}`,
    };
  }

  // ---------- Pick audio files (no plugin) ----------
  async addFiles(files: FileList | File[] | null): Promise<number> {
    const list = [...(files || [])].filter((f) => f && (/^audio\//.test(f.type) || /\.(mp3|m4a|aac|flac|ogg|oga|opus|wav|weba|webm)$/i.test(f.name)));
    if (!list.length) return 0;
    const known = new Set(this.picked().map((t) => t.id));
    const now = Date.now();
    const added: LocalTrack[] = [];
    let i = 0;
    for (const f of list) {
      const id = `${LOCAL_PREFIX}f-${hash(`${f.name}|${f.size}|${f.lastModified}`)}`;
      if (known.has(id)) continue;
      known.add(id);
      const url = URL.createObjectURL(f);
      this.blobs.set(id, url);
      const named = tagsFromName(f.name);
      const tags = await readTags(f);
      let cover = '';
      if (tags?.picture?.data.length) {
        const pic = tags.picture.data;
        cover = URL.createObjectURL(new Blob([pic.buffer.slice(pic.byteOffset, pic.byteOffset + pic.byteLength) as ArrayBuffer], { type: tags.picture.mime }));
      }
      const artist = tags?.artist || named.artist;
      const album = tags?.album || '';
      added.push({
        id,
        title: tags?.title || named.title,
        artist,
        album,
        albumKey: `n${album.toLowerCase()}|${artist.toLowerCase()}`,
        duration: 0,
        size: f.size,
        added: now + list.length - i++, // keeps the picked order under "Recently added"
        folder: (f as any).webkitRelativePath?.split('/').slice(0, -1).join('/') || 'Picked files',
        mime: f.type,
        thumb: cover,
        cover,
        audio: url,
        picked: true,
      });
    }
    if (!added.length) return 0;
    this.picked.update((p) => [...added, ...p]);
    void this.readDurations(added);
    return added.length;
  }

  /** Lengths of picked files, two at a time, from their metadata. */
  private async readDurations(tracks: LocalTrack[]): Promise<void> {
    const queue = [...tracks];
    const one = async () => {
      for (let t = queue.shift(); t; t = queue.shift()) {
        const d = await new Promise<number>((resolve) => {
          const a = new Audio();
          a.preload = 'metadata';
          const done = (v: number) => {
            a.removeAttribute('src');
            a.load();
            resolve(v);
          };
          a.onloadedmetadata = () => done(Number.isFinite(a.duration) ? a.duration : 0);
          a.onerror = () => done(0);
          setTimeout(() => done(0), 8000);
          a.src = t!.audio;
        });
        if (d > 0) {
          const id = t.id;
          this.picked.update((p) => p.map((x) => (x.id === id ? { ...x, duration: Math.round(d) } : x)));
        }
      }
    };
    await Promise.all([one(), one()]);
  }

  clearPicked(): void {
    for (const t of this.picked()) {
      const url = this.blobs.get(t.id);
      if (url) URL.revokeObjectURL(url);
      if (t.cover.startsWith('blob:')) URL.revokeObjectURL(t.cover);
      this.blobs.delete(t.id);
    }
    this.picked.set([]);
  }

  // ---------- playing ----------
  toSong(t: LocalTrack): SongData {
    return {
      id: t.id,
      name: t.title,
      singer: t.artist || 'Unknown artist',
      image: t.cover,
      song: t.audio,
      duration: t.duration || undefined,
      album: t.album ? { name: t.album, browseId: null } : null,
    };
  }

  /** Play `list` from `index`: the rest of the list, then its start (the whole list once), at most MAX_QUEUE songs. */
  play(list: LocalTrack[], index = 0, shuffle = false, label = this.title): void {
    if (!list.length) return;
    let order = [...list.slice(index), ...list.slice(0, index)];
    if (shuffle) {
      for (let i = order.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [order[i], order[j]] = [order[j], order[i]];
      }
    }
    order = order.slice(0, MAX_QUEUE);
    this.actions.playAll(order.map((t) => this.toSong(t)), 0, label, false);
  }

  playNext(t: LocalTrack): void {
    this.actions.playNext(this.toSong(t));
  }

  /** The address <audio> plays for a local song (PlaySongService), or null when it isn't reachable any more
   *  (a file picked in an earlier visit, or a phone song on a device without the plugin). */
  audioUrl(song: Pick<StoredSong, 'id' | 'songAudio'>): string | null {
    const id = String(song.id);
    if (!isLocalSongId(id)) return null;
    if (id.startsWith(`${LOCAL_PREFIX}f-`)) return this.blobs.get(id) ?? null;
    if (!this.native) return null;
    if (this.base) return `${this.base}/audio/${encodeURIComponent(id.slice(LOCAL_PREFIX.length))}`;
    return song.songAudio && /^https?:/.test(song.songAudio) ? song.songAudio : null;
  }
}

export function sortTracks(list: LocalTrack[], sort: LocalSort): LocalTrack[] {
  const out = [...list];
  switch (sort) {
    case 'title':
      return out.sort((a, b) => cmp(a.title, b.title));
    case 'artist':
      return out.sort((a, b) => cmp(a.artist, b.artist) || cmp(a.album, b.album) || cmp(a.title, b.title));
    case 'album':
      return out.sort((a, b) => cmp(a.album, b.album) || cmp(a.title, b.title));
    default:
      return out.sort((a, b) => b.added - a.added);
  }
}
