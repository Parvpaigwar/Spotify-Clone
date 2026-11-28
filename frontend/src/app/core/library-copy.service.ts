// The library copy of an online song, and which songs can play with the screen off.
// App / server mode: every song plays through <audio>, so every song can start while the page is hidden.
// Web mode: online songs play in the YouTube IFrame player, which can't start hidden; only <audio> songs
// (our own files, or an online song we also have in our own library) can.
import { Injectable, inject } from '@angular/core';
import { SongId, StoredSong } from './models';
import { StorageService } from './storage.service';
import { TasteService } from './taste.service';
import { isWeb } from './mode';

@Injectable({ providedIn: 'root' })
export class LibraryCopyService {
  private storage = inject(StorageService);
  private taste = inject(TasteService);

  // songs array -> Map(key -> library song), built once per array
  private indexes = new WeakMap<StoredSong[], Map<string, StoredSong>>();

  isItunesId(id: SongId): boolean {
    return String(id).startsWith('itunes:');
  }

  /** Songs that come from the internet (YouTube Music, older iTunes cards), not from Marrow's own library. */
  isOnlineId(id: SongId): boolean {
    return String(id).startsWith('itunes:') || String(id).startsWith('yt:');
  }

  // "Shape of You (From "X") feat. Y" + "Ed Sheeran, Z" -> "shapeofyou|edsheeran"
  private clean(text = ''): string {
    return text
      .replace(/[([][^)\]]*(from|feat|ft\.)[^)\]]*[)\]]/gi, '')
      .replace(/\s+(feat\.?|ft\.?)\s.*$/i, '')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, '');
  }

  private keyOf(song: StoredSong): string {
    return `${this.clean(song.songName)}|${this.clean(this.taste.firstArtist(song.songSinger))}`;
  }

  private libraryIndex(songs: StoredSong[]): Map<string, StoredSong> {
    if (!this.indexes.has(songs)) {
      const index = new Map<string, StoredSong>();
      for (const song of songs) if (!this.isOnlineId(song.id) && !index.has(this.keyOf(song))) index.set(this.keyOf(song), song);
      this.indexes.set(songs, index);
    }
    return this.indexes.get(songs);
  }

  // The same song from our own library (plays from our own files), or null
  libraryCopy(song: StoredSong, songs: StoredSong[] = this.storage.getSongsFromLS()): StoredSong | null {
    return song && this.isOnlineId(song.id) ? this.libraryIndex(songs).get(this.keyOf(song)) || null : null;
  }

  playsInBackground(id: SongId, songs: StoredSong[] = this.storage.getSongsFromLS()): boolean {
    const song = songs.find((s) => String(s.id) === String(id));
    if (!song) return false;
    return !isWeb || !this.isOnlineId(song.id) || Boolean(this.libraryCopy(song, songs));
  }
}
