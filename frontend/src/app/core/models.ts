// Shapes shared by every part of the app (same as the old vanilla JS app).

export type SongId = number | string; // numbers = local songs, "yt:<videoId>" = YouTube Music (via the backend), "itunes:<trackId>" = older iTunes cards. Compare with String(a) === String(b).

/** A song as listed in src/app/data/*.json or made from a YouTube Music track by trackToSong (old api/*.json shape). */
export interface SongData {
  id: SongId;
  name: string;
  singer: string;
  image: string;
  song: string;
  youtubeQuery?: string; // iTunes songs: text used to find the full song on YouTube
  genre?: string;
  mood?: string;
  duration?: number; // seconds (iTunes trackTimeMillis / 1000)
  [key: string]: any;
}

/** A song as stored in localStorage "songsLS" (written by StorageService.saveSong). */
export interface StoredSong {
  id: SongId;
  songName: string;
  songImage: string;
  songSinger: string;
  songAudio: string;
  youtubeQuery?: string;
  genre?: string;
  mood?: string;
  duration?: number;
  videoId?: string; // YouTube Music songs (and iTunes cards once matched)
  artists?: { name: string; browseId: string | null }[];
  album?: { name: string; browseId: string | null } | null;
  [key: string]: any;
}

export type NowSource = 'ytmusic' | 'youtube' | 'preview' | 'library';
export type PanelMode = 'audio' | 'youtube';
