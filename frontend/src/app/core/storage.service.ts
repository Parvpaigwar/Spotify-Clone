import { Injectable } from '@angular/core';
import { SongData, SongId, StoredSong } from './models';
import { imageUrl, songUrl } from './media';

/**
 * localStorage songs, play history and likes (old getSongsFromLS.js, saveData.js, getPlaysongData.js,
 * savingPlaySongData.js, getLikedsongData.js and the "audius:" purge loop at the top of main.js).
 */
@Injectable({ providedIn: 'root' })
export class StorageService {
  // songsLS in memory (2026-12-02, startup perf): it holds every song the listener ever saw (≈1–2 MB after a while)
  // and every home row saves its 20 songs, so the old parse + stringify of the WHOLE key per song cost seconds of
  // main thread right after launch on a phone (quadratic). Now: parsed once, kept as an array + id → index map,
  // written back once per burst (a timer outside Angular's zone, and at once when the page is hidden / closed).
  // Other tabs' writes (storage event) drop the copy. Read-only for callers: never mutate the returned array.
  private songs: StoredSong[] | null = null;
  /** The songsLS text as last read / written by this service: a different text at flush time = written by someone
   *  else meanwhile (devtools, a test seeding history, another tab before its storage event) → merged, not lost. */
  private lastRaw: string | null = null;
  private index = new Map<string, number>();
  private flushTimer: ReturnType<typeof setTimeout> | 0 = 0;

  constructor() {
    if (typeof window === 'undefined') return;
    window.addEventListener('storage', (e) => {
      if (e.key === 'songsLS' || e.key === null) this.songs = null;
    });
    const flush = () => this.flushSongs();
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && flush());
  }

  getSongsFromLS(): StoredSong[] {
    if (this.songs) return this.songs;
    let list: StoredSong[] = [];
    try {
      this.lastRaw = localStorage.getItem('songsLS');
      list = JSON.parse(this.lastRaw || '[]');
    } catch {
      list = [];
    }
    if (!Array.isArray(list)) list = [];
    this.songs = list;
    this.index = new Map(list.map((song, i) => [String(song.id), i]));
    return list;
  }

  /** Write the in-memory songsLS now (pending saves). */
  flushSongs(): void {
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = 0;
    if (!this.dirty || !this.songs) return;
    this.dirty = false;
    try {
      const now = localStorage.getItem('songsLS');
      if (now !== this.lastRaw) {
        // someone else wrote (or cleared) songsLS since we read it: their copy + the songs saved here since the
        // last write, so neither side is lost
        let theirs: StoredSong[] = [];
        try {
          theirs = JSON.parse(now || '[]');
        } catch {}
        const list = Array.isArray(theirs) ? theirs : [];
        const index = new Map(list.map((song, i) => [String(song?.id), i]));
        for (const id of this.unsaved) {
          const song = this.songs[this.index.get(id)!];
          if (!song) continue;
          const at = index.get(id);
          if (at === undefined) index.set(id, list.push(song) - 1);
          else list[at] = song;
        }
        this.songs = list;
        this.index = index;
      }
      this.unsaved.clear();
      this.lastRaw = JSON.stringify(this.songs);
      localStorage.setItem('songsLS', this.lastRaw);
    } catch {
      // storage full: the songs stay usable in memory for this session
    }
  }
  private dirty = false;
  /** Ids saved since the last write (what this tab adds on top of another writer's copy). */
  private readonly unsaved = new Set<string>();
  private scheduleFlush(): void {
    this.dirty = true;
    if (this.flushTimer) return;
    // a plain timer: this service is created before Angular's zone matters for it, and a write needs no rendering
    const zone = (globalThis as any).Zone;
    const later = () => (this.flushTimer = setTimeout(() => this.flushSongs(), 400));
    if (zone?.root) zone.root.run(later);
    else later();
  }

  /** Save many songs at once (home rows): one pass, one write. */
  saveSongs(songs: SongData[]): void {
    for (const song of songs) this.store(song);
    if (songs.length) this.scheduleFlush();
  }

  // Stores a song in localStorage (songsLS) so playSong / likes / history can find it.
  // `song` is { id, name, singer, image, song } — the same shape as api/*.json.
  // Local IDs are numbers; YouTube Music songs use "yt:<videoId>".
  saveSong(song: SongData): void {
    this.store(song);
    this.scheduleFlush();
  }

  private store({ id, name, singer, image, song, youtubeQuery, genre, mood, duration, videoId, artists, album }: SongData): void {
    const arrLocalStoragesong = this.getSongsFromLS();
    const songdata: StoredSong = {
      id,
      songName: name,
      songImage: imageUrl(image),
      songSinger: singer,
      songAudio: songUrl(song),
    };
    // Older iTunes cards: text used to find the song on YouTube Music (backend /match)
    if (youtubeQuery) songdata.youtubeQuery = youtubeQuery;
    // Used to pick the song's vibe scene (moods.js)
    if (genre) songdata.genre = genre;
    if (mood) songdata.mood = mood;
    // Official track length (seconds): lyrics are matched to recordings of the same length (±3 s)
    if (duration) songdata.duration = duration;
    // YouTube Music songs: the video id (stream + lyrics + radio) and artist / album links (artist & album pages)
    if (videoId) songdata.videoId = videoId;
    if (artists?.length) songdata.artists = artists;
    if (album) songdata.album = album;

    // Replace any stored copy so URL changes (e.g. switching to Cloudinary) take effect
    const key = String(id);
    this.unsaved.add(key);
    const index = this.index.get(key);
    if (index === undefined) {
      this.index.set(key, arrLocalStoragesong.length);
      arrLocalStoragesong.push(songdata);
    } else {
      arrLocalStoragesong[index] = songdata;
    }
  }

  /** Play history of song IDs, most recent last, no duplicates. */
  getPlaysongData(): SongId[] {
    const playSongData = localStorage.getItem('playSongDataLS');
    if (!playSongData) {
      return [];
    }
    return JSON.parse(playSongData);
  }

  savingPlaySongData(id: SongId): void {
    let playSongData: any[] = this.getPlaysongData();
    if (playSongData) {
      if (playSongData.includes(id)) {
        playSongData = playSongData.filter((item) => item !== id);
      }
    } else {
      playSongData = [];
    }

    playSongData.push(id);

    localStorage.setItem('playSongDataLS', JSON.stringify(playSongData));
  }

  getLikedsongData(): SongId[] {
    const likedsongData = localStorage.getItem('likedsongDataLS');
    if (!likedsongData) {
      return [];
    }
    return JSON.parse(likedsongData);
  }

  // Old "audius:" song ids (Audius as a search source, removed 2026-11-12): drop them from saved songs, history and likes.
  purgeOldAudiusIds(): void {
    const old = (item: any) => String(item?.id ?? item).startsWith('audius:');
    const songs = this.getSongsFromLS(); // parsed once here, kept in memory (see getSongsFromLS)
    if (songs.some(old)) {
      this.songs = songs.filter((song) => !old(song));
      this.index = new Map(this.songs.map((song, i) => [String(song.id), i]));
      this.dirty = true;
      this.flushSongs();
    }
    for (const key of ['playSongDataLS', 'likedsongDataLS']) {
      try {
        const list = JSON.parse(localStorage.getItem(key) || '[]');
        const kept = list.filter((item: any) => !old(item));
        if (kept.length !== list.length) localStorage.setItem(key, JSON.stringify(kept));
      } catch {
        // unreadable entry: leave it as it is
      }
    }
  }

}
