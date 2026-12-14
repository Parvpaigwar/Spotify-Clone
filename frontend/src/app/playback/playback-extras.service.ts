// Per-song extras around playback:
//  - listening analytics (≈ SimpMusic PlaybackEventEntity): seconds really listened per song, sent to the backend
//    (POST /events/playback) → Stats page + the admin page's "minutes listened";
//  - SponsorBlock (§11): YouTube Music songs skip community-marked non-music parts (intros, talking, …).
//
// How a listen is counted (fixed 2026-12-02; the admin page showed far too many minutes before):
//  - only REAL seconds while playing: each step of the song's clock counts at most as much wall-clock time as really
//    passed (a faster playbackRate or a clock that jumps in small steps no longer inflates it), seeks don't count;
//  - one `clientId` per listen: the same listen can be sent several times (a checkpoint when the page is hidden, the
//    final one when the song changes / the page goes away) and the server updates ONE row (max of the seconds);
//  - a song that plays again after its end (repeat one) is a new listen;
//  - the startup song (shown paused) is counted from the first Play too;
//  - mediaDurationS (the played file's length, e.g. a 30 s preview), endedAt, mode (web | app) and platform go along.
//  The server caps every listen at the song length and counts overlapping listens of one account once
//  (backend/services/listening.py), e.g. the same account playing in two tabs.
import { Injectable, inject } from '@angular/core';
import { Capacitor } from '@capacitor/core';
import { StoredSong } from '../core/models';
import { MODE } from '../core/mode';
import { API, YtMusicApi, YtSettings, authToken, songToTrack } from '../core/ytmusic';
import { PlayerService } from './player.service';

const MIN_SECONDS = 5; // shorter listens are not stored
const SLACK_S = 0.3; // the song clock may run this much ahead of the wall clock per step (timer jitter)

interface Listen { id: string; song: StoredSong; startedAt: string; listened: number; media: number }

const newId = (): string =>
  globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

@Injectable({ providedIn: 'root' })
export class PlaybackExtrasService {
  private readonly api = inject(YtMusicApi);
  private readonly player = inject(PlayerService);
  private readonly settings = inject(YtSettings);

  private current: Listen | null = null;
  /** The song on screen that has not started playing yet (the paused startup / resumed song). */
  private pending: StoredSong | null = null;
  private lastTime = 0;
  private lastWall = 0;
  private segments: { start: number; end: number; category: string }[] = [];
  private skipped = new Set<number>();
  private token = 0;

  constructor() {
    this.player.onTimeUpdate(({ current, duration }) => this.tick(current, duration));
    // Checkpoint when the page is hidden (phones may never fire pagehide; the app can be killed in the background)
    document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && this.send(this.current, true));
    window.addEventListener('pagehide', () => this.flush(true));
  }

  private tick(current: number, duration: number) {
    const wall = performance.now();
    const delta = current - this.lastTime;
    const wallDelta = this.lastWall ? (wall - this.lastWall) / 1000 : 0;
    const { playing } = this.player.getPlaybackTime();
    if (playing && !this.current && this.pending && current > 0) this.begin(this.pending); // first Play of the startup song
    const c = this.current;
    if (c) {
      if (duration > 0) c.media = duration;
      // replayed after its end (repeat one): a new listen of the same song
      if (delta < -2 && duration > 0 && this.lastTime >= duration - 3 && current < 3) {
        const song = c.song;
        this.flush();
        this.begin(song);
      } else if (playing && delta > 0 && delta < 2) {
        this.current!.listened += Math.min(delta, wallDelta + SLACK_S); // seeks don't count, nor a fast clock
      }
    }
    this.lastTime = current;
    this.lastWall = wall;
    this.skipSponsor(current);
  }

  private begin(song: StoredSong) {
    this.pending = null;
    this.current = { id: newId(), song, startedAt: new Date().toISOString(), listened: 0, media: 0 };
  }

  /** A new song starts (PlaySongService). */
  songStarted(song: StoredSong, autoplay: boolean): void {
    this.flush();
    this.lastTime = 0;
    this.lastWall = 0;
    this.segments = [];
    this.skipped.clear();
    const myToken = ++this.token;
    if (!autoplay) {
      this.pending = song; // counted once the listener presses Play
      return;
    }
    this.begin(song);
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
    this.pending = null;
    this.send(c, leaving);
  }

  private send(c: Listen | null, keepalive: boolean) {
    if (!c || c.listened < MIN_SECONDS || String(c.song.id).startsWith('local:')) return; // the phone's own files stay on the phone
    const body = {
      track: songToTrack(c.song), startedAt: c.startedAt, endedAt: new Date().toISOString(),
      listenedS: Math.round(c.listened), mediaDurationS: c.media ? Math.round(c.media) : undefined,
      clientId: c.id, mode: MODE, platform: Capacitor.getPlatform(), device: MODE,
    };
    if (keepalive) {
      // the page is going away / hidden: keepalive lets the request finish
      // (with the login: without it the hosted server refuses the event and the account's history misses the song)
      const token = authToken.get();
      const headers = { 'Content-Type': 'application/json', ...(token ? { Authorization: `Token ${token}` } : {}) };
      fetch(`${API}/events/playback`, { method: 'POST', keepalive: true, headers, body: JSON.stringify(body) }).catch(() => {});
      return;
    }
    this.api.playbackEvent(body).catch(() => {}); // stats are best-effort: never disturb playback
  }
}
