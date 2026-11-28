// Queues from YouTube Music (≈ SimpMusic's queue handler, §8 / §17.5):
//  - song radio: tapping a YouTube Music song with nothing queued starts its radio (`next` with RDAMVM<videoId>);
//    when fewer than 3 songs are left, the next page is fetched with the continuation token (endless radio);
//  - albums / playlists / artist radios: played in order as the context queue.
// App / server mode only (core/mode.ts): the website (web mode) has no radio.
// Picking another card by hand clears the context queue (PlayQueueService.clearQueue), which ends the radio.
import { Injectable, inject, signal } from '@angular/core';
import { SongData, SongId } from '../core/models';
import { PlayQueueService } from '../core/play-queue.service';
import { StorageService } from '../core/storage.service';
import { YtMusicApi, YtSettings, YtTrack, trackToSong, videoIdOf } from '../core/ytmusic';
import { isWeb } from '../core/mode';

const LOAD_MORE_BELOW = 3;
const MAX_RADIO_SONGS = 300; // SimpMusic trims radio history above ~120; we simply stop growing here

@Injectable({ providedIn: 'root' })
export class RadioService {
  private readonly api = inject(YtMusicApi);
  private readonly queue = inject(PlayQueueService);
  private readonly storage = inject(StorageService);
  private readonly settings = inject(YtSettings);

  /** What the context queue is, for the Now Playing panel ("Radio: <song>", "Album: <title>"). */
  readonly label = signal<string | null>(null);
  /** Bumped whenever the queue changes, so the Up next list re-renders. */
  readonly version = signal(0);

  private radio: { seed: string; playlistId: string; continuation: string | null } | null = null;
  private loading = false;
  private token = 0;

  private saveTracks(tracks: YtTrack[]): SongData[] {
    const songs = tracks.filter((t) => !t.isLive).map((t) => trackToSong(t));
    songs.forEach((s) => this.storage.saveSong(s));
    return songs;
  }

  private changed() {
    this.version.update((n) => n + 1);
  }

  /** Song radio for a YouTube Music song that was started by hand (no context queue). */
  async startRadio(song: { id: SongId; songName?: string; name?: string }): Promise<void> {
    const videoId = videoIdOf(song.id) || (song as any).videoId;
    if (isWeb || !videoId || !this.settings.value().radio) return;
    const myToken = ++this.token;
    this.queue.setQueue([song.id]);
    this.radio = null;
    this.label.set(`Radio · ${song.songName ?? song.name}`);
    this.changed();
    try {
      const res = await this.api.queue(videoId);
      if (myToken !== this.token || !this.queue.hasContext()) return; // another song was picked meanwhile
      const songs = this.saveTracks(res.tracks).filter((s) => String(s.id) !== String(song.id));
      this.queue.appendToQueue(songs.map((s) => s.id));
      this.radio = { seed: videoId, playlistId: res.playlistId, continuation: res.continuation };
      this.changed();
    } catch (error) {
      console.warn('Radio failed:', error.message); // the up-next picker takes over when the queue runs out
    }
  }

  /** Called after every song change: endless radio = fetch the next page when the queue runs low. */
  async maybeLoadMore(): Promise<void> {
    this.changed();
    if (isWeb) return;
    if (!this.queue.hasContext()) {
      this.radio = null;
      this.label.set(null);
      return;
    }
    const r = this.radio;
    if (!r?.continuation || this.loading || this.queue.remaining() >= LOAD_MORE_BELOW) return;
    if (this.queue.upcoming().length > MAX_RADIO_SONGS) return;
    this.loading = true;
    const myToken = this.token;
    try {
      const res = await this.api.queue(r.seed, r.playlistId, r.continuation);
      if (myToken !== this.token || this.radio !== r) return;
      this.queue.appendToQueue(this.saveTracks(res.tracks).map((s) => s.id));
      r.continuation = res.continuation;
      this.changed();
    } catch (error) {
      console.warn('Radio continuation failed:', error.message);
    } finally {
      this.loading = false;
    }
  }

  /** Play a list (album, playlist, artist top songs) from `index`, in order. Returns the id to play. */
  playList(tracks: YtTrack[], index: number, label: string): SongId | undefined {
    return this.playSongs(this.saveTracks(tracks), index, label);
  }

  /** Same for songs already in Marrow's card shape (Liked Songs, local playlists, history). */
  playSongs(songs: SongData[], index: number, label: string): SongId | undefined {
    songs.forEach((s) => this.storage.saveSong(s));
    if (!songs.length) return undefined;
    this.token++;
    this.radio = null;
    const start = Math.max(0, Math.min(index, songs.length - 1));
    this.queue.setQueue(songs.slice(start).map((s) => s.id));
    this.label.set(label);
    this.changed();
    return songs[start].id;
  }

  /** A YouTube Music radio playlist (artist radio "RDEM…", mixes "RDCLAK…"): load it, then play it as a queue. */
  async playRadioPlaylist(playlistId: string, seedVideoId: string, label: string): Promise<SongId | undefined> {
    const res = await this.api.queue(seedVideoId, playlistId);
    const id = this.playList(res.tracks, 0, label);
    this.radio = { seed: seedVideoId, playlistId: res.playlistId, continuation: res.continuation };
    return id;
  }

  /** The upcoming songs for the "Up next" list: Play next picks first, then the context queue. */
  upcoming(limit = 20): SongData[] {
    this.version();
    const songs = this.storage.getSongsFromLS();
    const ids = [...this.queue.peekUpNext(), ...this.queue.upcoming()].slice(0, limit);
    return ids
      .map((id) => songs.find((s) => String(s.id) === String(id)))
      .filter(Boolean)
      .map((s) => ({ id: s.id, name: s.songName, singer: s.songSinger, image: s.songImage, song: s.songAudio }));
  }
}
