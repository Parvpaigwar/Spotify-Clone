// Per-song extras around playback:
//  - listening analytics (≈ SimpMusic PlaybackEventEntity): seconds really listened per song, sent to the backend
//    when the song changes or the page goes away (POST /events/playback) → Stats page;
//  - SponsorBlock (§11): YouTube Music songs skip community-marked non-music parts (intros, talking, …).
import { Injectable, inject } from '@angular/core';
import { StoredSong } from '../core/models';
import { API, YtMusicApi, YtSettings, authToken, songToTrack } from '../core/ytmusic';
import { PlayerService } from './player.service';

const MIN_SECONDS = 5; // shorter listens are not stored

@Injectable({ providedIn: 'root' })
export class PlaybackExtrasService {
  private readonly api = inject(YtMusicApi);
  private readonly player = inject(PlayerService);
  private readonly settings = inject(YtSettings);

  private current: { song: StoredSong; startedAt: string; listened: number } | null = null;
  private lastTime = 0;
  private segments: { start: number; end: number; category: string }[] = [];
  private skipped = new Set<number>();
  private token = 0;

  constructor() {
    this.player.onTimeUpdate(({ current }) => {
      const delta = current - this.lastTime;
      const { playing } = this.player.getPlaybackTime();
      if (this.current && playing && delta > 0 && delta < 2) this.current.listened += delta; // seeks don't count
      this.lastTime = current;
      this.skipSponsor(current);
    });
    window.addEventListener('pagehide', () => this.flush(true));
  }

  /** A new song starts (PlaySongService). */
  songStarted(song: StoredSong, autoplay: boolean): void {
    this.flush();
    this.lastTime = 0;
    this.segments = [];
    this.skipped.clear();
    const myToken = ++this.token;
    if (!autoplay) return;
    this.current = { song, startedAt: new Date().toISOString(), listened: 0 };
    const videoId = song.videoId;
    if (videoId && this.settings.value().sponsorBlock) {
      this.api
        .sponsorSegments(videoId)
        .then(({ segments }) => myToken === this.token && (this.segments = segments))
        .catch(() => {});
    }
  }

  private skipSponsor(time: number) {
    const i = this.segments.findIndex((s, index) => !this.skipped.has(index) && time >= s.start && time < s.end - 0.5);
    if (i < 0) return;
    this.skipped.add(i);
    console.info(`SponsorBlock: skipped ${this.segments[i].category} ${this.segments[i].start.toFixed(1)}–${this.segments[i].end.toFixed(1)}s`);
    this.player.seekTo(this.segments[i].end);
  }

  private flush(leaving = false) {
    const c = this.current;
    this.current = null;
    if (!c || c.listened < MIN_SECONDS) return;
    const body = { track: songToTrack(c.song), startedAt: c.startedAt, listenedS: Math.round(c.listened), device: 'web' };
    if (leaving) {
      // the page is going away: keepalive lets the request finish
      // (with the login: without it the hosted server refuses the event and the account's history misses the song)
      const token = authToken.get();
      const headers = { 'Content-Type': 'application/json', ...(token ? { Authorization: `Token ${token}` } : {}) };
      fetch(`${API}/events/playback`, { method: 'POST', keepalive: true, headers, body: JSON.stringify(body) }).catch(() => {});
      return;
    }
    this.api.playbackEvent(body).catch(() => {}); // stats are best-effort: never disturb playback
  }
}
