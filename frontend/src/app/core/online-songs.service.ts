// Songs found online, from the source of the current mode (core/mode.ts):
//  - web:        iTunes Search (full songs through the YouTube Data API at play time, see PlaySongService);
//  - app/server: YouTube Music "Songs" search (on the device in app mode, through Django in server mode).
// Returns songs in the same shape as api/*.json: { id, name, singer, image, song, ... }.
import { Injectable, inject } from '@angular/core';
import { SongData } from './models';
import { YtMusicApi, YtTrack, trackToSong } from './ytmusic';
import { isWeb } from './mode';
import { searchItunes } from './itunes';
import { YoutubeService } from './youtube.service';

@Injectable({ providedIn: 'root' })
export class OnlineSongsService {
  private readonly api = inject(YtMusicApi);
  private readonly youtube = inject(YoutubeService);

  /** Song search, live streams skipped. `record`: a query the listener typed (kept in their search history). */
  async searchSongs(query: string, limit: number, signal?: AbortSignal, record = false): Promise<SongData[]> {
    if (isWeb) return searchItunes(query, limit, this.youtube.youtubeEnabled, signal);
    const { tracks } = await this.api.search(query, 'songs', signal, undefined, record);
    return tracks
      .filter((t: YtTrack) => !t.isLive)
      .slice(0, limit)
      .map((t) => trackToSong(t));
  }
}
