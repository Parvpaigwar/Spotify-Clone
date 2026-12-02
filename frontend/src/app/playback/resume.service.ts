// Pick up where the listener stopped: after a refresh (or on another device, once logged in) the player bar shows the
// last song they played, paused at the same second, instead of always song 1.
//  - Saved: song + position, in localStorage `resumeSongLS` every few seconds / on pause / when the page goes away,
//    and in the listener's server preferences (`resume`, PreferencesService) at most every 20 s, so it follows the
//    account. The song itself is stored with it, so a device that never saw the song can still show and play it.
//  - Restored: the newer of the two copies (by `at`). <audio> songs (our files; App mode) load paused and are
//    moved to the saved second. Web mode online songs play in the video player, which can't be prepared paused:
//    the bar shows the song and the first Play starts the full song at the saved second.
import { Injectable, inject } from '@angular/core';
import { SongData, StoredSong } from '../core/models';
import { StorageService } from '../core/storage.service';
import { PreferencesService } from '../core/preferences.service';
import { isWeb } from '../core/mode';
import { PlayerService } from './player.service';
import { PlaySongService } from './play-song.service';

export interface ResumePoint {
  id: string;
  time: number; // seconds
  at: number; // ms, when it was saved
  song?: SongData; // enough to show / play it on a device that doesn't have it
}

const KEY = 'resumeSongLS';
const LOCAL_EVERY = 3; // s of playback between local saves
const SERVER_EVERY = 20_000; // ms between server saves while playing
const NEAR_END = 5; // s: closer than this to the end → start the song from the top

const readLocal = (): ResumePoint | null => {
  try {
    const r = JSON.parse(localStorage.getItem(KEY));
    return r && r.id ? r : null;
  } catch {
    return null;
  }
};

@Injectable({ providedIn: 'root' })
export class ResumeService {
  private readonly storage = inject(StorageService);
  private readonly prefs = inject(PreferencesService);
  private readonly player = inject(PlayerService);
  private readonly songs = inject(PlaySongService);

  private last: ResumePoint | null = readLocal();
  private lastServerSave = 0;
  private seekOnce: { id: string; time: number } | null = null;

  /** Start saving the position (call once at startup). */
  track(): void {
    this.player.onTimeUpdate(({ current, duration }) => {
      if (this.seekOnce) return this.applySeek(current, duration);
      const id = this.currentId();
      if (id === undefined || !(current > 0)) return;
      const sameSong = this.last?.id === String(id);
      if (sameSong && Math.abs(current - this.last.time) < LOCAL_EVERY) return;
      this.remember(String(id), current, Date.now() - this.lastServerSave > SERVER_EVERY);
    });
    this.player.onPlayStateChange((playing) => !playing && this.flush());
    const away = () => this.flush();
    window.addEventListener('pagehide', away);
    document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && away());
  }

  /** Show the last song (paused at its second). false = nothing to resume (the caller shows song 1). */
  restore(): boolean {
    const local = readLocal();
    const server = this.prefs.get('resume') as ResumePoint | undefined;
    const point = server && (!local || server.at > local.at) ? server : local;
    if (!point) return false;
    let stored = this.find(point.id);
    if (!stored && point.song) {
      this.storage.saveSong(point.song);
      stored = this.find(point.id);
    }
    if (!stored) return false;
    this.last = point;

    const online = /^(yt|itunes):/.test(point.id);
    this.songs.playSong(stored.id, { autoplay: false });
    if (point.time < 1) return true;
    if (isWeb && online) {
      // The video player can't be loaded paused: the first Play starts the full song at the saved second
      const toggle = this.player.toggle;
      this.player.toggle = () => {
        this.player.toggle = toggle;
        if (String(this.currentId()) !== point.id) return toggle();
        this.seekOnce = { id: point.id, time: point.time };
        this.songs.playSong(stored.id, { autoplay: true });
      };
      return true;
    }
    this.seekOnce = { id: point.id, time: point.time };
    return true;
  }

  /** Save the position right now (e.g. before the Android app restarts to change its icon, core/app-icons.ts). */
  saveNow(): void {
    this.flush();
  }

  // Once the restored song knows its length: jump to the saved second (or from the top if it was nearly over)
  private applySeek(current: number, duration: number) {
    const target = this.seekOnce;
    if (String(this.currentId()) !== target.id) return void (this.seekOnce = null); // another song was picked
    if (!(duration > 0)) return;
    this.seekOnce = null;
    if (target.time < duration - NEAR_END && Math.abs(current - target.time) > 1) this.player.seekTo(target.time);
  }

  private currentId() {
    const history = this.storage.getPlaysongData();
    return history[history.length - 1];
  }

  private find(id: string): StoredSong | undefined {
    return this.storage.getSongsFromLS().find((s) => String(s.id) === id);
  }

  private remember(id: string, time: number, toServer: boolean) {
    this.last = { id, time: Math.round(time * 10) / 10, at: Date.now() };
    try {
      localStorage.setItem(KEY, JSON.stringify(this.last));
    } catch {}
    if (toServer) this.toServer();
  }

  private flush() {
    const id = this.currentId();
    if (id === undefined) return;
    const t = this.player.getPlaybackTime().time;
    if (t > 0) this.remember(String(id), t, true);
  }

  private toServer() {
    if (!this.last) return;
    this.lastServerSave = Date.now();
    const s = this.find(this.last.id);
    const song: SongData | undefined = s && {
      id: s.id, name: s.songName, singer: s.songSinger, image: s.songImage, song: s.songAudio,
      youtubeQuery: s.youtubeQuery, genre: s.genre, mood: s.mood, duration: s.duration,
      videoId: s.videoId, artists: s.artists, album: s.album,
    };
    this.prefs.set('resume', { ...this.last, song });
  }
}
