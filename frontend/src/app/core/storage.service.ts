import { Injectable } from '@angular/core';
import { SongData, SongId, StoredSong } from './models';
import { imageUrl, songUrl } from './media';

/**
 * localStorage songs, play history and likes (old getSongsFromLS.js, saveData.js, getPlaysongData.js,
 * savingPlaySongData.js, getLikedsongData.js and the "audius:" purge loop at the top of main.js).
 */
@Injectable({ providedIn: 'root' })
export class StorageService {
  getSongsFromLS(): StoredSong[] {
    const songs = localStorage.getItem('songsLS');
    if (!songs) {
      return [];
    }
    return JSON.parse(songs);
  }

  // Stores a song in localStorage (songsLS) so playSong / likes / history can find it.
  // `song` is { id, name, singer, image, song } — the same shape as api/*.json.
  // Local IDs are numbers; YouTube Music songs use "yt:<videoId>".
  saveSong({ id, name, singer, image, song, youtubeQuery, genre, mood, duration, videoId, artists, album }: SongData): void {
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
    const index = arrLocalStoragesong.findIndex((currsong) => String(currsong.id) === String(id));
    if (index === -1) {
      arrLocalStoragesong.push(songdata);
    } else {
      arrLocalStoragesong[index] = songdata;
    }
    localStorage.setItem('songsLS', JSON.stringify(arrLocalStoragesong));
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
    for (const key of ['songsLS', 'playSongDataLS', 'likedsongDataLS']) {
      try {
        const list = JSON.parse(localStorage.getItem(key) || '[]');
        const kept = list.filter((item: any) => !String(item?.id ?? item).startsWith('audius:'));
        if (kept.length !== list.length) localStorage.setItem(key, JSON.stringify(kept));
      } catch {
        // unreadable entry: leave it as it is
      }
    }
  }
}
