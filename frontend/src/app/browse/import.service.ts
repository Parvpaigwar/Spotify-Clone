// Playlist import, like SimpMusic's:
//  - a Spotify playlist / album / track link (public): the server reads it from Spotify's embed page (no login),
//    then every song is matched here like the export below;
//  - a YouTube / YouTube Music playlist link (`list=`): its songs are read by the catalog and saved as is;
//  - Spotify: the listener's account-data export (Spotify → Account → Privacy → "Download your data":
//    Playlist1.json, YourLibrary.json). The server reads the files (no network), every song is matched to a
//    YouTube Music song here (title + artist, length ±3 s when known), and the playlists are saved in one go.
// App / server mode only: the website (web mode) has no YouTube Music catalog to match against.
import { Injectable, inject, signal } from '@angular/core';
import { ImportItem, YtMusicApi, YtTrack } from '../core/ytmusic';
import { LibraryActionsService } from './library-actions.service';

export interface ImportProgress {
  label: string;
  done: number;
  total: number;
  found: number;
  finished: boolean;
  error?: string;
  result?: { title: string; count: number; missing: number }[];
}

const MATCH_CONCURRENCY = 4;
const MAX_PLAYLIST_PAGES = 20; // ~100 songs a page

/** The playlist id from a link ("…list=PL…", "…/playlist?list=…", "VL…") or a bare id. */
export const isSpotifyLink = (text: string) => /open\.spotify\.com\/|^spotify:/.test(text.trim());

export const playlistIdOf = (text: string): string | null => {
  const t = text.trim();
  const fromUrl = t.match(/[?&]list=([A-Za-z0-9_-]+)/);
  if (fromUrl) return fromUrl[1];
  if (/^(VL)?(PL|OLAK5uy_|RD|LL|FL|UU)[A-Za-z0-9_-]+$/.test(t)) return t.replace(/^VL/, '');
  return null;
};

@Injectable({ providedIn: 'root' })
export class ImportService {
  private readonly api = inject(YtMusicApi);
  private readonly actions = inject(LibraryActionsService);

  readonly progress = signal<ImportProgress | null>(null);
  private running = false;

  async importLink(link: string): Promise<void> {
    if (isSpotifyLink(link)) return this.importSpotifyLink(link.trim());
    const id = playlistIdOf(link);
    if (!id) return this.progress.set({ label: 'Link', done: 0, total: 0, found: 0, finished: true, error: "That doesn't look like a playlist link. Paste a Spotify playlist link or a link with list= in it." });
    await this.run('Reading the playlist', async () => {
      let page = await this.api.playlist(id);
      const tracks: YtTrack[] = [...page.tracks];
      for (let i = 1; page.continuation && i < MAX_PLAYLIST_PAGES; i++) {
        page = await this.api.playlist(id, page.continuation);
        tracks.push(...page.tracks);
        this.set({ done: tracks.length, total: tracks.length, found: tracks.length });
      }
      const playable = tracks.filter((t) => !t.isLive && t.videoId);
      this.set({ done: playable.length, total: playable.length, found: playable.length });
      return [{ title: page.header?.title || 'Imported playlist', tracks: playable, missing: tracks.length - playable.length }];
    });
  }

  async importSpotify(files: File[]): Promise<void> {
    if (!files.length) return;
    await this.run('Reading your Spotify files', async () => this.matchAll((await this.api.parseSpotify(files)).playlists));
  }

  async importSpotifyLink(url: string): Promise<void> {
    await this.run('Reading the Spotify playlist', async () => this.matchAll((await this.api.spotifyLink(url)).playlists));
  }

  // Every song of every playlist → a catalog song (title + artist, length ±3 s when known), 4 at a time
  private async matchAll(playlists: { title: string; items: ImportItem[] }[]) {
    const total = playlists.reduce((n, p) => n + p.items.length, 0);
    this.set({ label: 'Finding the songs', total, done: 0, found: 0 });
    const cache = new Map<string, Promise<YtTrack | null>>();
    const out: { title: string; tracks: YtTrack[]; missing: number }[] = [];
    for (const p of playlists) {
      const found = await this.mapLimit(p.items, MATCH_CONCURRENCY, (item) => {
        const key = `${item.title}|${item.artist}`.toLowerCase();
        if (!cache.has(key)) cache.set(key, this.match(item));
        return cache.get(key).then((t) => {
          const cur = this.progress();
          this.set({ done: cur.done + 1, found: cur.found + (t ? 1 : 0) });
          return t;
        });
      });
      const tracks = found.filter(Boolean) as YtTrack[];
      out.push({ title: p.title, tracks, missing: p.items.length - tracks.length });
    }
    return out;
  }

  private match = (item: ImportItem): Promise<YtTrack | null> =>
    this.api.match(item.title, item.artist, item.durationS || undefined).catch(() => null);

  private async run(label: string, collect: () => Promise<{ title: string; tracks: YtTrack[]; missing: number }[]>) {
    if (this.running) return;
    this.running = true;
    this.progress.set({ label, done: 0, total: 0, found: 0, finished: false });
    try {
      const lists = (await collect()).filter((l) => l.tracks.length);
      if (!lists.length) throw new Error('No songs could be found.');
      this.set({ label: 'Saving' });
      const { created } = await this.api.importPlaylists(lists.map(({ title, tracks }) => ({ title, tracks })));
      this.actions.refreshPlaylists();
      this.set({
        finished: true,
        label: 'Done',
        result: created.map((c, i) => ({ title: c.title, count: c.count, missing: lists[i]?.missing || 0 })),
      });
    } catch (e) {
      this.set({ finished: true, error: e.code === 'AUTH_REQUIRED' ? 'Log in first (Settings → Your Marrow account).' : e.message || 'Import failed.' });
    } finally {
      this.running = false;
    }
  }

  private set(patch: Partial<ImportProgress>) {
    this.progress.update((p) => ({ ...p, ...patch }));
  }

  private async mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
    const out: R[] = new Array(items.length);
    let next = 0;
    const worker = async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]);
      }
    };
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
    return out;
  }
}
