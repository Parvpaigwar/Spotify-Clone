// Marrow's own "for you": learns what this listener likes, on this device only (localStorage `tasteLS`,
// no login, no server, no IP address), and builds a row of matching songs.
//   play +1 · finished the song +2 · liked +3 · skipped in the first 20 seconds −1.5
// Scores are kept per artist and per genre. YouTube's own recommendations aren't available to apps,
// so the picks are found with YouTube Music search (top artists + top genre) through Marrow's backend.
import { Injectable, inject } from '@angular/core';
import { SongData } from './models';
import { StorageService } from './storage.service';
import { OnlineSongsService } from './online-songs.service';

const KEY = 'tasteLS';
const POINTS: Record<string, number> = { play: 1, finish: 2, like: 3, skip: -1.5 };

export type TasteEvent = 'play' | 'finish' | 'like' | 'skip';

export interface TasteRow {
  title: string;
  note: string;
  load: () => Promise<SongData[]>;
  skull: string;
}

const top = (map: Record<string, number>, n: number, min: number) =>
  Object.entries(map)
    .filter(([, score]) => score >= min)
    .sort((a, b) => b[1] - a[1])
    .slice(0, n)
    .map(([name]) => name);

@Injectable({ providedIn: 'root' })
export class TasteService {
  private storage = inject(StorageService);
  private online = inject(OnlineSongsService);

  private read(): { artists: Record<string, number>; genres: Record<string, number> } {
    try {
      const t = JSON.parse(localStorage.getItem(KEY)) || {};
      return { artists: t.artists || {}, genres: t.genres || {} };
    } catch {
      return { artists: {}, genres: {} };
    }
  }

  // "Pritam, Arijit Singh & Neeti Mohan" -> "Pritam"
  firstArtist(singer = ''): string {
    return singer.split(/,|&| x | and |feat\.?|ft\./i)[0].trim();
  }

  // song: an entry from songsLS ({ songSinger, genre? }); event: play | finish | like | skip
  recordTaste(song: any, event: TasteEvent | string): void {
    if (!song || !POINTS[event]) return;
    const taste = this.read();
    const bump = (map: Record<string, number>, key: string) => {
      if (!key) return;
      map[key] = Math.round(((map[key] || 0) + POINTS[event]) * 10) / 10;
      if (map[key] <= 0) delete map[key];
    };
    bump(taste.artists, this.firstArtist(song.songSinger));
    bump(taste.genres, song.genre);
    localStorage.setItem(KEY, JSON.stringify(taste));
  }

  // How much this listener likes a song's artist and genre (0 = unknown)
  tasteScore(song: any): number {
    const taste = this.read();
    return (taste.artists[this.firstArtist(song.songSinger)] || 0) + (taste.genres[song.genre] || 0) / 2;
  }

  /** The listener's favourite artists, best first (taste scores, then the most recent plays to fill up). */
  topArtists(n = 5): string[] {
    const fromTaste = top(this.read().artists, n, 1);
    const songs = new Map(this.storage.getSongsFromLS().map((s) => [String(s.id), s]));
    const recent = [...this.storage.getPlaysongData()]
      .reverse()
      .map((id) => songs.get(String(id)))
      .filter((s) => s && typeof s.id !== 'number' && !String(s.id).startsWith('pod:')) // Marrow's own songs have made-up artists
      .map((s) => this.firstArtist(s.songSinger));
    const out: string[] = [];
    for (const a of [...fromTaste, ...recent]) if (a && !out.some((o) => o.toLowerCase() === a.toLowerCase())) out.push(a);
    return out.slice(0, n);
  }

  // The row for onlineRows, or null while there isn't enough listening to go on
  tasteRow(): TasteRow | null {
    const taste = this.read();
    const artists = top(taste.artists, 3, 2);
    const genres = top(taste.genres, 1, 3);
    if (artists.length === 0 && genres.length === 0) return null;

    const load = async (): Promise<SongData[]> => {
      const lists = await Promise.all([
        ...artists.map((artist) =>
          this.online
            .searchSongs(artist, 12)
            // keep only songs really by that artist (made-up names in the local list find nothing)
            .then((songs) => songs.filter((s) => s.singer.toLowerCase().includes(artist.toLowerCase())))
            .catch(() => [] as SongData[])
        ),
        ...genres.map((genre) => this.online.searchSongs(`${genre} hits`, 10).catch(() => [] as SongData[])),
      ]);
      // Take turns between the lists so the row is a mix; skip songs already in the local library
      const owned = new Set(
        this.storage
          .getSongsFromLS()
          .filter((song) => typeof song.id === 'number')
          .map((song) => song.songName.trim().toLowerCase())
      );
      const mixed: SongData[] = [];
      for (let i = 0; mixed.length < 24 && lists.some((l) => l[i]); i++) {
        for (const list of lists) if (list[i] && !owned.has(list[i].name.trim().toLowerCase())) mixed.push(list[i]);
      }
      return mixed;
    };

    const because = [...artists, ...genres].slice(0, 2).join(' and ');
    return { title: 'Picked for your bones', note: `because you play ${because}`, load, skull: 'sunglasses-headphones' };
  }
}
