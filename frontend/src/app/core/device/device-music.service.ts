// YouTube Music from the device itself (the user's own IP), SimpMusic style: the same catalog answers as
// YtMusicApi (Marrow's /api/v1), plus audio URLs and YouTube lyrics, without Marrow's backend.
// Transport: CapacitorHttp in the native app, the dev server's /__yt proxy in the browser (see http.ts).
import { Injectable, NgZone, inject } from '@angular/core';
import { ApiError, LyricsData, Quality, YtCollection, YtHeader, YtShelf, YtTrack } from '../ytmusic';
import { Catalog } from './catalog';
import { DeviceError, getTransport, mediaUrl } from './http';
import { InnerTube } from './innertube';
import { DeviceLyricsProvider } from './lyrics';
import { AudioResolver } from './player';
import { RemoteRecipe } from './remote-recipe';
import { setAppVersion } from './health';
import { environment } from '../../../environments/environment';

/** DeviceError / network failure -> the app's ApiError (AbortError passes through, like fetch). */
function toApiError(e: any): any {
  if (e?.name === 'AbortError' || e instanceof ApiError) return e;
  if (e instanceof DeviceError) return new ApiError(e.code, e.message, e.status);
  return new ApiError('INTERNAL', e?.message || String(e), 500);
}

const wrap = async <T>(p: () => Promise<T>): Promise<T> => {
  try {
    return await p();
  } catch (e) {
    throw toApiError(e);
  }
};

@Injectable({ providedIn: 'root' })
export class DeviceMusic {
  readonly innertube = new InnerTube();
  readonly catalog = new Catalog(this.innertube);
  readonly audio = new AudioResolver(this.innertube);
  private readonly lyricsProvider = new DeviceLyricsProvider(this.innertube, this.audio);
  /** marrow-recipe.json from GitHub (client versions / order, minAppVersion, kill switch): launch + every 6 h. */
  readonly remote = new RemoteRecipe(environment.recipeUrl);

  constructor() {
    setAppVersion(environment.appVersion);
    // outside Angular's zone: its fetch + 6-hourly timer need no rendering (listeners like the update popup set signals)
    inject(NgZone).runOutsideAngular(() => this.remote.start().catch(() => {})); // never throws; errors are in the device's diagnostics
  }

  /** 'native' | 'browser' | 'node' */
  get transport(): string {
    return getTransport().name;
  }

  // catalog (same shapes as YtMusicApi)
  search = (q: string, filter?: string, signal?: AbortSignal, cont?: string) =>
    wrap(() => this.catalog.search(q, filter, cont, signal)) as Promise<{ tracks: YtTrack[]; collections: YtCollection[]; shelves: YtShelf[]; continuation: string | null }>;
  suggestions = (q: string, signal?: AbortSignal) =>
    wrap(async () => ({ suggestions: await this.catalog.suggestions(q, signal) }));
  home = (cont?: string) => wrap(() => this.catalog.home(cont)) as Promise<{ sections: YtShelf[]; continuation: string | null }>;
  album = (id: string) => wrap(() => this.catalog.album(id)) as Promise<{ header: YtHeader; tracks: YtTrack[]; more: YtShelf[]; continuation: string | null }>;
  playlist = (id: string, cont?: string) =>
    wrap(() => this.catalog.playlist(id, cont)) as Promise<{ header: YtHeader; tracks: YtTrack[]; more: YtShelf[]; continuation: string | null }>;
  artist = (id: string) =>
    wrap(() => this.catalog.artist(id)) as Promise<{ header: YtHeader; sections: YtShelf[]; radioPlaylistId: string | null; shufflePlaylistId: string | null }>;
  queue = (videoId: string, playlistId?: string, cont?: string) =>
    wrap(() => this.catalog.queue(videoId, playlistId, cont)) as Promise<{ tracks: YtTrack[]; continuation: string | null; playlistId: string; isRadio: boolean; lyricsBrowseId: string | null; relatedBrowseId: string | null }>;
  match = (title: string, artist: string, duration?: number) => wrap(() => this.catalog.match(title, artist, duration)) as Promise<YtTrack>;
  song = (videoId: string) => wrap(() => this.catalog.song(videoId)) as Promise<YtTrack>;

  /** URL for the <audio> element: googlevideo directly on native, the /__yt/gv/... dev proxy path in the browser. */
  audioUrl = (videoId: string, quality: Quality = 'normal'): Promise<string> =>
    wrap(async () => mediaUrl((await this.audio.resolve(videoId, quality)).url));

  /** Playback of the resolved URL failed (e.g. googlevideo 403): forget it and blame its player client, so the retry
   * uses the next client (circuit breaker in health.ts). */
  invalidateAudio = (videoId: string): void => this.audio.reportPlaybackFailure(videoId);

  /** Forget the resolved URL without blaming its client (it outlived a long pause, or the phone's IP changed). */
  forgetAudio = (videoId: string): void => this.audio.invalidate(videoId);

  /** YouTube's own lyrics: captions (LINE_SYNCED) or the YouTube Music Lyrics tab (UNSYNCED); null if none. */
  lyrics = (videoId: string): Promise<LyricsData | null> =>
    wrap(() => this.lyricsProvider.find(videoId)) as Promise<LyricsData | null>;
}
