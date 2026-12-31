// Jam: listen together in real time (Spotify Jam / Group Session, Discord listen-along, Syncplay's idea).
// Server side: backend/services/jam_service.py (model, rules, why long-polling). This service is the whole client:
//
//  - One shared TIMELINE, not a stream: {song, positionMs at positionAt (server ms), playing}. Every member's device
//    plays the song itself through its own pipeline (PlaySongService: app mode = on-device link, web mode = the
//    video player) and steers its own player onto the timeline:
//        expected = positionMs + (serverNow − positionAt)   (while playing)
//  - Server clock: NTP-style pings to `jams/time` (the one with the smallest round trip wins:
//    offset = serverTime − (sent + received) / 2), at join and every minute.
//  - Transport (2026-12-31): a WebSocket while in a Jam (`/ws/jam/<token>`, backend services/jam_socket.py): the
//    server pushes every change to every member at once and our own changes go up the same open connection
//    (≈ one network hop each way instead of a new HTTP request + a long-poll answer). hello carries the login and
//    the version we have; pings every 20 s keep Fly's proxy from closing it and double as clock samples; no pong →
//    reconnect with backoff (immediately when the app comes back to the foreground). Fallback while the socket is
//    down (or can't connect at all): the long poll (`jams/<token>?since=<version>&wait=25`) + HTTP actions, as before.
//  - Play starts everyone together: the member who pressed Play keeps playing and shares a timeline anchored a
//    moment ahead (`startAt` ≈ now + 1.2 × round trip + 80 ms); paused members seek to that spot and start on
//    their synced clock at `startAt`. Pause carries the exact position: everyone stops and snaps to it.
//  - Permissions (developer, 2026-12-31): every member may Play / Pause / seek for everyone; the song (Next /
//    Previous / another song) stays the host's unless "Let everyone control" is on.
//  - Drift correction every 250 ms, outside Angular (Smooth animations rule): < 40 ms = fine; up to SEEK_AT =
//    playbackRate nudge on the <audio> (pitch kept, ±8 %); more = seek (the video player can only seek).
//  - Local actions are shared by whoever may control (host, or everyone when the host allows it): a new song
//    (any route: card, search, Next, autoplay → ui.nowSong changes), play / pause (PlayerService.onPlayStateChange),
//    seeks (PlayerService.onSeek). Members who may not control the song: Next / Previous are refused
//    (NavigationService gate) and another song is pulled back onto the Jam's (play / pause / seek are shared).
//  - A song's end: the "driver" (the host, or when the host is away the first member who may control) takes the
//    next song from the Jam queue, else its own autoplay picks one and shares it; everyone else waits for it.
//    Songs only change through playSong, so autoplay, repeat and session history keep working.
//  - Ids differ by mode (yt:<id> app, itunes:<n> web, numbers = Marrow's own songs): the song record is stored and
//    played through playSong, which already plays foreign ids (app matches an itunes: card to the catalog, web plays
//    a yt: record's video id). A library copy of the Jam's song counts as the same song.
//  - App mode never touches the official video API / IFrame player for a Jam (2026-12-27, developer's rule): every
//    song an app member hears is resolved on the device (InnerTube /player → googlevideo → <audio> / MediaSource).
//    An app member shares CATALOG records: an itunes: card is shared as `yt:<videoId>` once the device matched it
//    (toJamSong + the re-anchor in onLocalPlayState), so the other app members play the same catalog video without
//    matching again. A website member (Web mode: browsers can't call InnerTube, CORS) plays a yt: record in the
//    video player on THEIR device only; that never changes what app members do. App members join a Jam from inside
//    the app (Jam page → "Join a friend's Jam" → paste the link): an invite link tapped on a phone opens the browser,
//    i.e. the website, which is exactly where the video player runs (that was the "Jam uses the official API" report).
import { DOCUMENT, Injectable, Injector, NgZone, computed, effect, inject, isDevMode, signal, untracked } from '@angular/core';
import { SongData, StoredSong } from '../core/models';
import { StorageService } from '../core/storage.service';
import { UiStateService } from '../core/ui-state.service';
import { AccountService } from '../core/account.service';
import { LibraryCopyService } from '../core/library-copy.service';
import { API, YtMusicApi, authToken } from '../core/ytmusic';
import { ToastService } from '../ui/toast.service';
import { PlayerService } from '../playback/player.service';
import { PlaySongService } from '../playback/play-song.service';
import { NavigationService } from '../playback/navigation.service';
import { ViewService } from '../browse/view.service';
import { isApp } from '../core/mode';

export interface JamPerson { id?: number; username: string; displayName: string; avatar: string | null; isHost?: boolean; active?: boolean }
export interface JamSong extends SongData { addedBy?: number }
export interface JamPlayback { song: JamSong | null; positionMs: number; positionAt: number; playing: boolean; updatedBy: number | null; startAt?: number | null }
export interface JamData {
  joined: true;
  token: string;
  invitePath: string;
  version: number;
  host: number;
  isHost: boolean;
  everyoneControls: boolean;
  canControl: boolean;
  /** every member may Play / Pause / seek (server 2026-12-31; missing on an older server = only controllers) */
  canPlayPause?: boolean;
  maxMembers: number;
  members: JamPerson[];
  state: JamPlayback;
  queue: JamSong[];
  serverTime: number;
}
export interface JamInvite {
  joined: false;
  token: string;
  host: JamPerson;
  members: JamPerson[];
  memberCount: number;
  maxMembers: number;
  full: boolean;
  song: JamSong | null;
  playing: boolean;
}

type PublishBody = { song?: JamSong; positionMs?: number; playing?: boolean; queue?: JamSong[]; at?: number; startAt?: number };

const LS = 'marrowJamLS';
const LINK = /^(?:\/listen)?\/jam\/([A-Za-z0-9_-]{8,32})\/?$/;

/** The Jam token in a pasted invite link (`https://…/listen/jam/<token>`, `/jam/<token>`) or a bare token. */
export const jamTokenFrom = (text: string): string | null => {
  const t = String(text || '').trim();
  const m = /\/jam\/([A-Za-z0-9_-]{8,32})(?:[/?#]|$)/.exec(t);
  if (m) return m[1];
  return /^[A-Za-z0-9_-]{16,32}$/.test(t) ? t : null;
};
/** Android Chrome: open this Jam's invite in the installed app (marrow://jam/<token>, AndroidManifest.xml). No app,
 *  or an APK too old to know the link → Chrome loads `fallback` instead (the website says how to get the app). */
export const jamAppIntent = (token: string, fallback: string): string =>
  `intent://jam/${encodeURIComponent(token)}#Intent;scheme=marrow;package=com.parvpaigwar.marrow;S.browser_fallback_url=${encodeURIComponent(fallback)};end`;
const TICK_MS = 250;
const DEAD_ZONE = 0.04; // s: closer than this = in sync
const SEEK_AT_AUDIO = 0.6; // s: further off than this → seek (else playbackRate)
const SEEK_AT_VIDEO = 0.8; // s: the video player only seeks
const SEEK_LEAD = 0.08; // s: a seek lands a little ahead (the player needs a moment to resume)
const MAX_NUDGE = 0.08; // playbackRate 0.92 … 1.08
const SNAP_PAUSED = 0.05; // s: a paused member further off than this snaps to the Jam's position
const PING_EVERY = 20000; // ms: socket heartbeat (Fly's proxy closes quiet connections) + clock sample
const PONG_WAIT = 10000; // ms: no pong by then = the socket is dead → reconnect
const SOCKET_GRACE = 3000; // ms: the long poll starts if the socket isn't up by then
const ACK_WAIT = 2500; // ms: a change the server doesn't answer by then = the socket is dead → resent over HTTP
const SYNC_EVERY = 3; // every 3rd heartbeat also asks for the state (fresh "active" marks: who drives at a song's end)
/** `/ws/jam/<token>` on the API's host (http → ws, https → wss). */
const socketUrl = (token: string) => `${API.replace(/^http/, 'ws').replace(/\/api\/v1$/, '')}/ws/jam/${encodeURIComponent(token)}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A stored song as the small playable record the Jam shares (≤ 4 KB on the server). */
export const toJamSong = (s: StoredSong | SongData): JamSong => {
  const x: any = s;
  const rec: any = {
    id: x.id,
    name: x.songName ?? x.name,
    singer: x.songSinger ?? x.singer ?? '',
    image: x.songImage ?? x.image ?? '',
    song: x.songAudio ?? x.song ?? '',
  };
  for (const k of ['videoId', 'duration', 'youtubeQuery', 'genre', 'mood', 'album']) if (x[k]) rec[k] = x[k];
  if (x.artists?.length) rec.artists = x.artists.slice(0, 5);
  // App mode: an itunes: card the device already matched to the catalog goes out as the catalog song, so every
  // app member plays that exact video through InnerTube (no second match, no official video API anywhere)
  if (isApp && String(rec.id).startsWith('itunes:') && rec.videoId) rec.id = `yt:${rec.videoId}`;
  if (String(rec.image).startsWith('data:')) rec.image = '';
  return rec;
};

@Injectable({ providedIn: 'root' })
export class JamService {
  private readonly document = inject(DOCUMENT);
  private readonly zone = inject(NgZone);
  private readonly injector = inject(Injector);
  private readonly api = inject(YtMusicApi);
  private readonly storage = inject(StorageService);
  private readonly ui = inject(UiStateService);
  private readonly account = inject(AccountService);
  private readonly library = inject(LibraryCopyService);
  private readonly toast = inject(ToastService);
  private readonly player = inject(PlayerService);
  private readonly songs = inject(PlaySongService);
  private readonly nav = inject(NavigationService);
  private readonly views = inject(ViewService);

  /** The Jam I'm in (null = none). */
  readonly jam = signal<JamData | null>(null);
  readonly inJam = computed(() => !!this.jam());
  readonly busy = signal(false);
  /** Last measured drift of this device (ms, + = ahead), for the Jam page. Updated ≤ 1×/s. */
  readonly drift = signal<number | null>(null);
  /** How changes travel right now: 'socket' (WebSocket open) or 'poll' (fallback). */
  readonly transport = signal<'socket' | 'poll'>('poll');

  private offset = 0; // serverTime − Date.now()
  private rtt = 0;
  private gen = 0; // bumps on every enter / exit: an old poll loop stops
  private abort: AbortController | null = null;
  private pending = 0; // own state changes on their way to the server (polls don't overwrite the optimistic state)
  private timer: any = null;
  private clockTimer: any = null;
  private duration = 0;
  private selfSeeking = false;
  private lastSeekAt = 0;
  private lastStartAt = 0;
  private lastSongStartAt = 0;
  private startingSong: string | null = null;
  private anchorSong: string | null = null; // I just shared this song: re-anchor the timeline when it really starts
  private lastDriftShown = 0;
  private refusedToastAt = 0;
  private linked: string | null = null;
  private started = false;
  // socket
  private ws: WebSocket | null = null;
  private wsOpen = false; // hello answered
  private wsSince = 0; // when the current attempt started
  private wsFails = 0;
  private wsRetry: any = null;
  private pingTimer: any = null;
  private pongTimer: any = null;
  private msgId = 0;
  private beats = 0;
  private waiting = new Map<number, { resolve: (r: JamData) => void; reject: (e: any) => void }>();
  private sockBody: PublishBody | null = null; // changes sent on the socket, not acked yet (resent over HTTP if it drops)
  private clockSamples: { rtt: number; offset: number; at: number }[] = [];
  private startTimer: any = null;
  private startArmed: string | null = null;

  constructor() {
    this.nav.setJamGate(this.gate);
    this.player.onTimeUpdate((t) => (this.duration = t.duration || this.duration));
    this.player.onPlayStateChange((playing) => this.onLocalPlayState(playing));
    this.player.onSeek((s) => this.onLocalSeek(s));
    // A new song on this device (any route): share it, or pull this device back to the Jam's song
    effect(() => {
      const cur = this.ui.nowSong();
      untracked(() => this.onLocalSong(cur));
    });
    // Log in / out: find the Jam this account is in (reload, another tab); logged out = no Jam on this device
    effect(() => {
      const user = this.account.user();
      untracked(() => {
        if (!user) {
          if (this.jam()) this.exit(null);
          return;
        }
        if (!this.jam()) this.resume();
      });
    });
    // Back in the foreground (app resumed, tab shown): check the socket at once, reconnect if it's gone
    this.zone.runOutsideAngular(() => this.document.addEventListener('visibilitychange', () => {
      if (this.document.visibilityState === 'visible') this.wake();
    }));
    if (isDevMode()) {
      (window as any).__marrowJam = () => this.debug();
      // tests: play a song record as if its card was tapped (e.g. an old itunes: card, test/jam-innertube.mjs)
      // tests (test/jam-socket.mjs): 'drop' = the socket closes now; 'stall' = it stays open but nothing arrives
      // any more (a dead mobile connection) → the heartbeat finds it
      // 'mute' = silent too, but no ping: the next change's missing ack finds it
      (window as any).__marrowJamSocket = (cmd: 'drop' | 'stall' | 'mute') => {
        const ws = this.ws;
        if (!ws) return false;
        if (cmd === 'drop') ws.close(4000);
        else {
          ws.onmessage = null;
          if (cmd === 'stall') this.ping(1500);
        }
        return true;
      };
      (window as any).__marrowJamPlayRecord = (rec: SongData) => (this.storage.saveSong(rec), this.zone.run(() => this.songs.playSong(rec.id)));
    }
  }

  // ---------- API ----------
  private send = <T>(method: 'POST' | 'PATCH', path: string, body?: unknown) => this.api.send<T>(method, path, body ?? {});

  async invite(token: string): Promise<JamData | JamInvite> {
    const r = await this.api.get<JamData | JamInvite>(`jams/${encodeURIComponent(token)}`);
    if (r.joined && this.jam()?.token !== r.token) this.enter(r as JamData);
    return r;
  }

  /** Start a Jam with what this device is playing (or nothing yet) and open its page. */
  async start(): Promise<void> {
    if (this.busy()) return;
    if (!this.account.user()) return this.toast.showToast('jamLogin');
    if (this.jam()) return this.views.open({ kind: 'jam', id: this.jam()!.token, title: 'Jam' });
    this.busy.set(true);
    try {
      const cur = this.ui.nowSong();
      const { time, playing } = this.player.getPlaybackTime();
      const r = await this.send<JamData>('POST', 'jams', {
        song: cur ? toJamSong(cur) : null,
        positionMs: Math.round(time * 1000),
        playing: !!cur && playing,
      });
      this.enter(r);
      this.views.open({ kind: 'jam', id: r.token, title: 'Jam' });
      this.toast.showToast('jamStarted');
    } catch (e: any) {
      this.toast.showToast(e?.code === 'LOGIN_REQUIRED' ? 'jamLogin' : 'serverDown');
    } finally {
      this.busy.set(false);
    }
  }

  async join(token: string): Promise<boolean> {
    if (this.busy()) return false;
    if (!this.account.user()) {
      this.toast.showToast('jamLogin');
      return false;
    }
    this.busy.set(true);
    try {
      const r = await this.send<JamData>('POST', `jams/${encodeURIComponent(token)}/join`);
      this.enter(r);
      this.toast.showToast('jamJoined', this.hostName(r));
      return true;
    } catch (e: any) {
      this.toast.showToast(e?.code === 'JAM_FULL' ? 'jamFull' : e?.code === 'JAM_ENDED' ? 'jamEnded' : e?.code === 'LOGIN_REQUIRED' ? 'jamLogin' : 'serverDown');
      return false;
    } finally {
      this.busy.set(false);
    }
  }

  async leave(): Promise<void> {
    const j = this.jam();
    if (!j) return;
    this.exit('jamLeft');
    await this.send('POST', `jams/${j.token}/leave`).catch(() => {});
  }

  async end(): Promise<void> {
    const j = this.jam();
    if (!j?.isHost) return;
    this.exit('jamEndedByMe');
    await this.send('POST', `jams/${j.token}/end`).catch(() => {});
  }

  async setEveryoneControls(on: boolean): Promise<void> {
    const j = this.jam();
    if (!j?.isHost) return;
    this.jam.set({ ...j, everyoneControls: on });
    try {
      this.receive(await this.send<JamData>('PATCH', `jams/${j.token}`, { everyoneControls: on }), true);
    } catch {
      this.toast.showToast('serverDown');
    }
  }

  /** "Play next" while in a Jam: the song goes into the Jam's queue for everyone. false = not in a Jam. */
  offerToQueue(song: SongData): boolean {
    const j = this.jam();
    if (!j || String(song.id).startsWith('pod:')) return false;
    const req = this.wsOpen
      ? this.sockSend({ type: 'queue_add', song: toJamSong(song) })
      : this.send<JamData>('POST', `jams/${j.token}/queue`, { song: toJamSong(song) });
    req.then(
      (r) => (this.receive(r, true), this.toast.showToast('jamQueued', song.name)),
      () => this.toast.showToast('serverDown'),
    );
    return true;
  }

  // ---------- links ----------
  url(path: string): string {
    // same rule as ShareService.url (the native app hands out the website link)
    const native = !!(window as any).Capacitor?.isNativePlatform?.();
    if (native) return 'https://marrow.fly.dev/listen' + path;
    const loc = this.document.defaultView!.location;
    return `${loc.origin}${loc.pathname.startsWith('/listen') ? '/listen' : ''}${path}`;
  }

  /** `/listen/jam/<token>` in the address at startup: open the Jam page once the listener is in. */
  startLinks(): void {
    if (this.started) return;
    this.started = true;
    const win = this.document.defaultView;
    const m = win ? LINK.exec(win.location.pathname) : null;
    if (!m || !win) return;
    const token = m[1];
    this.linked = token;
    const opener = effect(() => {
      if (this.account.locked()) return;
      untracked(() => this.views.open({ kind: 'jam', id: token, title: 'Jam' }));
      opener.destroy();
    }, { injector: this.injector });
    // another page opened: the address goes back to the app's own
    effect(() => {
      const cur = this.views.current();
      if (!this.linked || this.account.locked()) return;
      if (cur?.kind === 'jam') return;
      this.linked = null;
      untracked(() => win.history.replaceState(win.history.state, '', (win.location.pathname.startsWith('/listen') ? '/listen/' : '/') + win.location.search));
    }, { injector: this.injector });
  }

  // ---------- being in a Jam ----------
  private async resume(): Promise<void> {
    try {
      const r = await this.api.get<{ jam: JamData | null }>('jams');
      if (r?.jam && !this.jam()) this.enter(r.jam);
      else if (!r?.jam) localStorage.removeItem(LS);
    } catch {}
  }

  private enter(r: JamData): void {
    const gen = ++this.gen;
    this.abort?.abort();
    this.pending = 0;
    this.outgoing = null;
    this.closeSocket();
    this.wsFails = 0;
    this.clockSamples = [];
    this.jam.set(r);
    try {
      localStorage.setItem(LS, r.token);
    } catch {}
    this.syncClock(gen).then(() => gen === this.gen && this.apply());
    this.offsetFrom(r.serverTime);
    this.apply();
    this.zone.runOutsideAngular(() => this.connect(gen));
    this.loop(gen);
    clearInterval(this.timer);
    clearInterval(this.clockTimer);
    this.zone.runOutsideAngular(() => {
      this.timer = setInterval(() => this.tick(), TICK_MS);
      this.clockTimer = setInterval(() => !this.wsOpen && this.syncClock(gen), 60000);
    });
  }

  /** Leave locally (the server call, if any, is the caller's). toast = the message to show. */
  private exit(toast: string | null): void {
    this.gen++;
    this.abort?.abort();
    this.abort = null;
    clearInterval(this.timer);
    clearInterval(this.clockTimer);
    this.closeSocket();
    this.disarmStart();
    this.jam.set(null);
    this.drift.set(null);
    this.startingSong = null;
    this.anchorSong = null;
    this.outgoing = null;
    this.pending = 0;
    this.player.setRate(1);
    try {
      localStorage.removeItem(LS);
    } catch {}
    if (toast) this.toast.showToast(toast);
  }

  private async loop(gen: number): Promise<void> {
    while (gen === this.gen) {
      const j = this.jam();
      if (!j) return;
      if (this.socketCarries()) {
        await sleep(250);
        continue;
      }
      const ctrl = new AbortController();
      this.abort = ctrl;
      const t0 = Date.now();
      try {
        const r = await this.api.get<JamData | JamInvite>(`jams/${j.token}`, { since: j.version, wait: 25 }, ctrl.signal);
        if (gen !== this.gen) return;
        if (!r.joined) return this.exit('jamRemoved');
        this.receive(r as JamData);
        if ((r as JamData).version === j.version && Date.now() - t0 < 800) await sleep(1000); // server busy: no wait slot
      } catch (e: any) {
        if (gen !== this.gen) return;
        if (e?.code === 'JAM_ENDED' || e?.code === 'JAM_LEFT') return this.exit('jamEnded');
        if (e?.name === 'AbortError') continue;
        await sleep(2000);
      }
    }
  }

  // ---------- socket ----------
  /** The socket is up (or still connecting, for a moment): the long poll stands by. */
  private socketCarries(): boolean {
    if (this.wsOpen) return true;
    return !!this.ws && this.wsFails === 0 && Date.now() - this.wsSince < SOCKET_GRACE;
  }

  private connect(gen: number): void {
    clearTimeout(this.wsRetry);
    const j = this.jam();
    if (gen !== this.gen || !j || this.ws) return;
    let ws: WebSocket;
    this.wsSince = Date.now();
    try {
      ws = new WebSocket(socketUrl(j.token));
    } catch {
      return this.socketDown(gen, null, false);
    }
    this.ws = ws;
    ws.onopen = () => {
      if (this.ws !== ws) return;
      ws.send(JSON.stringify({ type: 'hello', auth: authToken.get() || '', version: this.jam()?.version ?? 0 }));
    };
    ws.onmessage = (ev) => {
      if (this.ws !== ws || gen !== this.gen) return;
      let m: any;
      try {
        m = JSON.parse(String(ev.data));
      } catch {
        return;
      }
      this.onSocket(gen, m);
    };
    ws.onclose = (ev) => this.ws === ws && this.socketDown(gen, ws, this.wsOpen, ev.code);
  }

  private onSocket(gen: number, m: any): void {
    if (m.type === 'state') {
      if (m.hello) {
        this.wsOpen = true;
        this.wsFails = 0;
        this.transport.set('socket');
        this.abort?.abort(); // a long poll that was waiting: the socket carries the Jam now
        this.clockBurst();
        clearInterval(this.pingTimer);
        this.pingTimer = setInterval(() => {
          this.ping(PONG_WAIT);
          if (++this.beats % SYNC_EVERY === 0) this.ws?.send(JSON.stringify({ type: 'sync' }));
        }, PING_EVERY);
      }
      this.receive(m as JamData);
    } else if (m.type === 'pong') {
      this.onPong(m);
    } else if (m.type === 'ack') {
      const w = this.waiting.get(m.id);
      this.waiting.delete(m.id);
      if (!this.waiting.size) this.sockBody = null;
      w?.resolve(m.state as JamData);
    } else if (m.type === 'error') {
      if (m.code === 'JAM_ENDED' || m.code === 'JAM_LEFT' || m.code === 'NOT_A_MEMBER') return this.zone.run(() => this.exit('jamEnded'));
      const w = m.id != null ? this.waiting.get(m.id) : null;
      if (w) {
        this.waiting.delete(m.id);
        if (!this.waiting.size) this.sockBody = null;
        w.reject(Object.assign(new Error(m.message || m.code), { code: m.code }));
      }
    }
  }

  /** The socket closed (or never opened): the long poll takes over, and we try again with a growing pause. */
  private socketDown(gen: number, ws: WebSocket | null, wasOpen: boolean, code?: number): void {
    if (ws && this.ws !== ws) return;
    this.ws = null;
    this.wsOpen = false;
    clearInterval(this.pingTimer);
    clearTimeout(this.pongTimer);
    this.transport.set('poll');
    // changes still on their way: resend over HTTP (merged), so a dropped socket never loses a pause
    const lost = this.sockBody;
    this.sockBody = null;
    for (const w of this.waiting.values()) w.reject(Object.assign(new Error('socket closed'), { code: 'SOCKET_CLOSED' }));
    this.waiting.clear();
    if (gen !== this.gen || !this.jam()) return;
    if (lost) {
      this.outgoing = { body: { ...(this.outgoing?.body || {}), ...lost }, at: performance.now(), playing: !!this.jam()?.state.playing };
      this.pending = 1;
      this.flush(this.jam()!.token);
    }
    if (code === 4401) return; // the login was refused: polls only (they'll say so)
    if (code === 4404) return this.exit('jamEnded');
    this.wsFails = wasOpen ? 1 : this.wsFails + 1;
    const wait = wasOpen ? 300 : this.wsFails >= 4 ? 30000 : Math.min(10000, 500 * 2 ** this.wsFails) * (0.75 + Math.random() / 2);
    this.wsRetry = setTimeout(() => this.connect(gen), wait);
  }

  private closeSocket(): void {
    clearTimeout(this.wsRetry);
    clearInterval(this.pingTimer);
    clearTimeout(this.pongTimer);
    const ws = this.ws;
    this.ws = null;
    this.wsOpen = false;
    this.sockBody = null;
    for (const w of this.waiting.values()) w.reject(Object.assign(new Error('socket closed'), { code: 'SOCKET_CLOSED' }));
    this.waiting.clear();
    this.transport.set('poll');
    if (ws) {
      ws.onclose = ws.onmessage = ws.onopen = null;
      try {
        ws.close(1000);
      } catch {}
    }
  }

  /** A dead connection can look open for a long time: no pong in `wait` ms → drop it and reconnect. */
  private ping(wait: number): void {
    const ws = this.ws;
    if (!ws || !this.wsOpen) return;
    try {
      ws.send(JSON.stringify({ type: 'ping', t: performance.now() }));
    } catch {}
    if (this.pongTimer) return; // one deadline at a time
    this.pongTimer = setTimeout(() => {
      this.pongTimer = null;
      this.drop(ws, 'no answer to a ping');
    }, wait);
  }

  /** Give up on a socket that stopped answering (changes still waiting are resent over HTTP) and reconnect. */
  private drop(ws: WebSocket, why: string): void {
    if (this.ws !== ws) return;
    console.info(`[jam] ${why} on the socket: reconnecting`);
    ws.onclose = ws.onmessage = ws.onopen = null;
    try {
      ws.close(4000);
    } catch {}
    this.socketDown(this.gen, ws, true);
  }

  private onPong(m: { t: number; serverTime: number }): void {
    clearTimeout(this.pongTimer);
    this.pongTimer = null;
    if (typeof m.t !== 'number' || typeof m.serverTime !== 'number') return;
    const rtt = performance.now() - m.t;
    this.addClockSample(rtt, m.serverTime - (Date.now() - rtt / 2));
  }

  /** 5 quick pings right after hello: the best of them sets the clock. */
  private async clockBurst(): Promise<void> {
    const gen = this.gen;
    for (let i = 0; i < 5 && gen === this.gen && this.wsOpen; i++) {
      this.ws?.send(JSON.stringify({ type: 'ping', t: performance.now() }));
      await sleep(80);
    }
  }

  /** App resumed / tab shown: a socket that died while we were away is found at once. */
  private wake(): void {
    if (!this.jam()) return;
    if (this.wsOpen) return this.ping(4000);
    if (!this.ws) {
      this.wsFails = Math.min(this.wsFails, 1);
      this.zone.runOutsideAngular(() => this.connect(this.gen));
    }
  }

  /** One change over the socket → the server's answer (the state after it). */
  private sockSend(msg: Record<string, unknown>): Promise<JamData> {
    const ws = this.ws;
    if (!ws || !this.wsOpen) return Promise.reject(Object.assign(new Error('socket closed'), { code: 'SOCKET_CLOSED' }));
    const id = ++this.msgId;
    return new Promise<JamData>((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      try {
        ws.send(JSON.stringify({ ...msg, id }));
      } catch (e) {
        this.waiting.delete(id);
        reject(e);
        return;
      }
      setTimeout(() => this.waiting.has(id) && this.drop(ws, 'no answer to a change'), ACK_WAIT);
    });
  }

  /** A state from the server. Polls don't overwrite an own change that is still on its way (force = its answer). */
  private receive(r: JamData, force = false): void {
    const cur = this.jam();
    if (!cur || cur.token !== r.token) return;
    this.offsetFrom(r.serverTime);
    if (r.version < cur.version) return; // an older answer that arrived late (a poll, or an earlier change of mine)
    if (!force && (this.pending > 0 || this.waiting.size > 0)) {
      // my own change is on its way: keep its optimistic state + queue, take the rest
      this.jam.set({ ...cur, members: r.members, host: r.host, isHost: r.isHost, canControl: r.canControl, everyoneControls: r.everyoneControls });
      return;
    }
    const changed = r.version !== cur.version || force;
    this.zone.run(() => this.jam.set(r));
    if (changed) this.apply();
  }

  // ---------- clock ----------
  private offsetFrom(serverTime: number): void {
    // only a fallback before the pings ran (an answer's serverTime is late by up to the whole round trip)
    if (!this.rtt && serverTime) this.offset = serverTime - Date.now();
  }

  private async syncClock(gen: number): Promise<void> {
    let best: { rtt: number; offset: number } | null = null;
    for (let i = 0; i < 5 && gen === this.gen; i++) {
      const sent = performance.now();
      const wall = Date.now();
      try {
        const r = await this.api.get<{ serverTime: number }>('jams/time');
        const rtt = performance.now() - sent;
        const offset = r.serverTime - (wall + rtt / 2);
        if (!best || rtt < best.rtt) best = { rtt, offset };
      } catch {}
      await sleep(80);
    }
    if (best && gen === this.gen) this.addClockSample(best.rtt, best.offset);
  }

  /** Clock samples from HTTP pings and socket pongs: the smallest round trip of the last few minutes wins (its
   *  half-way estimate has the smallest possible error). */
  private addClockSample(rtt: number, offset: number): void {
    const now = Date.now();
    this.clockSamples = [...this.clockSamples.filter((x) => now - x.at < 300000), { rtt, offset, at: now }].slice(-12);
    const best = this.clockSamples.reduce((a, b) => (b.rtt < a.rtt ? b : a));
    this.offset = best.offset;
    this.rtt = best.rtt;
  }

  serverNow = () => Date.now() + this.offset;

  /** Where the Jam's song is right now (seconds). */
  expected(): number {
    const s = this.jam()?.state;
    if (!s) return 0;
    // while a Play's start is still ahead (startAt), this is a little behind positionMs: that's where the member
    // who pressed Play is right now
    const ms = s.positionMs + (s.playing ? this.serverNow() - s.positionAt : 0);
    return Math.max(0, ms) / 1000;
  }

  // ---------- following ----------
  /** Is this the Jam's song (same id, same video, or our library copy of it)? */
  private isJamSong(cur: StoredSong | null | undefined, song: JamSong | null | undefined): boolean {
    if (!cur || !song) return false;
    if (String(cur.id) === String(song.id)) return true;
    const stored = this.storage.getSongsFromLS();
    const curVideo = cur.videoId || stored.find((s) => String(s.id) === String(cur.id))?.videoId;
    if (curVideo && song.videoId && curVideo === song.videoId) return true;
    const jamStored = stored.find((s) => String(s.id) === String(song.id));
    const copy = jamStored && this.library.libraryCopy(jamStored, stored);
    return !!copy && String(copy.id) === String(cur.id);
  }

  /** Bring this device onto the Jam's state (song, then play / pause + position via the tick). */
  private apply(): void {
    const j = this.jam();
    const s = j?.state;
    if (!j || !s?.song) return;
    if (!this.isJamSong(this.ui.nowSong(), s.song)) {
      const id = String(s.song.id);
      if (this.startingSong === id && Date.now() - this.lastSongStartAt < 8000) return;
      this.startingSong = id;
      this.lastSongStartAt = Date.now();
      this.storage.saveSong(s.song);
      this.zone.run(() => this.songs.playSong(s.song!.id, { autoplay: s.playing }));
      return;
    }
    this.startingSong = null;
    this.tick();
  }

  private tick(): void {
    const j = this.jam();
    const s = j?.state;
    if (!j || !s?.song) return;
    const cur = this.ui.nowSong();
    if (!this.isJamSong(cur, s.song)) {
      if (!this.ui.isLoading() && Date.now() - this.lastSongStartAt > 8000) this.apply(); // a start that got lost
      return;
    }
    if (this.ui.isLoading()) {
      // buffering mid-song while the Jam paused: stop here too (it would start by itself once the data arrives)
      if (!s.playing && this.player.rebuffering()) this.player.pause();
      return;
    }
    const { time, playing } = this.player.getPlaybackTime();
    const video = this.player.currentEngine() === 'youtube';
    const dur = this.duration || cur?.duration || 0;
    let want = this.expected();
    if (dur) want = Math.min(want, dur);
    const now = Date.now();
    const d = time - want;
    this.showDrift(d);
    if (s.playing) {
      if (dur && want >= dur - 0.4) return this.player.setRate(1); // the end: the driver moves everyone on
      const startIn = s.positionAt - this.serverNow();
      if (!playing && startIn > 15) {
        // a Play that starts everyone together: stand at its spot now, start on the clock
        this.player.setRate(1);
        if (Math.abs(time - s.positionMs / 1000) > 0.03 && now - this.lastSeekAt > 300) {
          this.lastSeekAt = now;
          this.selfSeek(s.positionMs / 1000);
        }
        this.armStart(j, startIn);
        return;
      }
      if (!playing) {
        if (dur && time >= dur - 0.5) return; // ended here a moment early: wait for the next song
        if (now - this.lastStartAt < 2500) return;
        this.lastStartAt = now;
        this.selfSeek(want + SEEK_LEAD);
        this.zone.run(() => this.nav.pauseButton()); // Play (restarts a song the player doesn't hold)
        return;
      }
      if (Math.abs(d) > (video ? SEEK_AT_VIDEO : SEEK_AT_AUDIO)) {
        if (now - this.lastSeekAt < 1500) return;
        this.lastSeekAt = now;
        this.player.setRate(1);
        this.selfSeek(want + SEEK_LEAD);
        return;
      }
      if (video) return;
      const rate = Math.abs(d) < DEAD_ZONE ? 1 : 1 - Math.max(-MAX_NUDGE, Math.min(MAX_NUDGE, d * 0.4));
      this.player.setRate(rate);
    } else {
      this.player.setRate(1);
      this.disarmStart();
      if (playing) this.zone.run(() => this.player.toggle());
      // stop at the same spot as everyone (the position the pause carried)
      if (Math.abs(d) > SNAP_PAUSED && now - this.lastSeekAt > 400) {
        this.lastSeekAt = now;
        this.selfSeek(want);
      }
    }
  }

  /** Start this (paused) player exactly at the Play's startAt (server clock). */
  private armStart(j: JamData, startIn: number): void {
    const key = `${j.token}:${j.version}`;
    if (this.startArmed === key) return;
    this.disarmStart();
    this.startArmed = key;
    this.startTimer = setTimeout(() => {
      this.startTimer = null;
      const cur = this.jam();
      if (!cur || `${cur.token}:${cur.version}` !== key || !cur.state.playing) return;
      if (this.player.getPlaybackTime().playing) return;
      this.lastStartAt = Date.now();
      this.zone.run(() => this.nav.pauseButton()); // Play
    }, Math.max(0, startIn));
  }

  private disarmStart(): void {
    clearTimeout(this.startTimer);
    this.startTimer = null;
    this.startArmed = null;
  }

  private selfSeek(seconds: number): void {
    this.selfSeeking = true;
    try {
      this.player.seekTo(Math.max(0, seconds));
    } finally {
      this.selfSeeking = false;
    }
  }

  private showDrift(d: number): void {
    const now = Date.now();
    if (now - this.lastDriftShown < 1000) return;
    this.lastDriftShown = now;
    this.drift.set(Math.round(d * 1000));
  }

  // ---------- local actions ----------
  private canControl = () => !!this.jam()?.canControl;
  /** Play / Pause / seek for everyone: every member (server 2026-12-31); an older server: controllers only. */
  private canPlayPause = () => !!this.jam()?.canControl || this.jam()?.canPlayPause === true;
  /** How far ahead a Play anchors the shared start: enough for the change to reach the others first. */
  private startLead = () => Math.round(Math.min(500, Math.max(180, 1.2 * (this.rtt || 150) + 80)));

  private refuse(): void {
    if (Date.now() - this.refusedToastAt < 4000) return;
    this.refusedToastAt = Date.now();
    this.toast.showToast('jamNotAllowed', this.hostName(this.jam()));
  }

  private onLocalSong(cur: StoredSong | null): void {
    const j = this.jam();
    if (!j || !cur) return;
    if (this.isJamSong(cur, j.state.song)) return;
    if (String(cur.id).startsWith('pod:')) return;
    if (!this.canControl()) {
      // not allowed to change the song: back to the Jam's (after this pick's own start settles)
      this.refuse();
      this.startingSong = null;
      setTimeout(() => this.apply(), 0);
      return;
    }
    this.anchorSong = String(cur.id);
    this.publish({ song: toJamSong(cur), positionMs: 0, playing: true });
  }

  private onLocalPlayState(playing: boolean): void {
    const j = this.jam();
    const s = j?.state;
    if (!j || !s?.song || !this.isJamSong(this.ui.nowSong(), s.song)) return;
    const { time } = this.player.getPlaybackTime();
    const dur = this.duration;
    if (playing && s.playing && this.anchorSong && this.isJamSong(this.ui.nowSong(), s.song)) {
      // the song I shared really started now: the timeline starts at its real position (link lookup took a while)
      const shared = this.anchorSong;
      this.anchorSong = null;
      if (!this.canControl()) return;
      // App mode: an itunes: card shared before the device matched it → share the catalog record now (yt:<videoId>)
      const stored = isApp && String(s.song.id).startsWith('itunes:') ? this.storage.getSongsFromLS().find((x) => String(x.id) === shared) : null;
      const canon = stored?.videoId ? toJamSong(stored) : null;
      this.publish({ ...(canon ? { song: canon } : {}), positionMs: Math.round(time * 1000), playing: true });
      return;
    }
    if (playing === s.playing) return;
    if (!playing && (this.ui.isLoading() || (dur && time >= dur - 1.5))) return; // switching songs / the end
    if (!this.canPlayPause()) return this.refuse(); // the tick puts it back
    if (playing) {
      // I keep playing; everyone else starts with me at startAt, where my song will be by then
      const lead = this.startLead();
      this.publish({ positionMs: Math.round(time * 1000 + lead), playing: true, startAt: Math.round(this.serverNow() + lead) });
    } else {
      this.publish({ positionMs: Math.round(time * 1000), playing: false });
    }
  }

  private onLocalSeek(seconds: number): void {
    if (this.selfSeeking) return;
    const j = this.jam();
    const s = j?.state;
    if (!j || !s?.song || !this.isJamSong(this.ui.nowSong(), s.song)) return;
    if (this.canPlayPause()) this.publish({ positionMs: Math.round(seconds * 1000), playing: s.playing });
    else this.refuse();
  }

  /** NavigationService gate: true = the Jam handles it (nothing happens locally). */
  private gate = (action: 'next' | 'previous' | 'ended'): boolean => {
    const j = this.jam();
    if (!j) return false;
    if (action === 'ended') {
      if (!this.isDriver(j)) return true; // wait for the driver's next song
      if (this.ui.repeat() === 'one') {
        this.publish({ positionMs: 0, playing: true });
        return false; // NavigationService replays it
      }
      return this.takeQueue(j);
    }
    if (!j.canControl) {
      this.refuse();
      return true;
    }
    if (action === 'next') return this.takeQueue(j);
    return false;
  };

  /** Who moves the Jam on when a song ends: the host, or (host away) the first member here who may control. */
  private isDriver(j: JamData): boolean {
    const me = this.account.user()?.id;
    const host = j.members.find((m) => m.isHost);
    const driver = host?.active ? host : j.everyoneControls ? j.members.find((m) => m.active) : null;
    return driver ? driver.id === me : j.isHost;
  }

  private takeQueue(j: JamData): boolean {
    if (!j.queue.length) return false; // local autoplay / Next picks; the song effect shares it
    const [next, ...rest] = j.queue;
    this.anchorSong = String(next.id);
    this.publish({ song: next, positionMs: 0, playing: true, queue: rest });
    this.storage.saveSong(next);
    this.startingSong = String(next.id);
    this.lastSongStartAt = Date.now();
    this.zone.run(() => this.songs.playSong(next.id));
    return true;
  }

  /** Share a change: applied here at once (optimistic), then sent. ONE request at a time: changes made while one is
   *  on its way are merged and sent after it (eight quick seeks = the last one wins, in order, never an older one
   *  landing last). The position is sent as of the moment it leaves, a half round trip ahead (the server stamps it
   *  on arrival). */
  private outgoing: { body: PublishBody; at: number; playing: boolean } | null = null;
  private sending = false;

  private publish(body: PublishBody): void {
    const j = this.jam();
    if (!j) return;
    const now = this.serverNow();
    const state: JamPlayback = {
      ...j.state,
      ...(body.song !== undefined ? { song: body.song } : {}),
      ...(body.positionMs !== undefined ? { positionMs: body.positionMs } : {}),
      ...(body.playing !== undefined ? { playing: body.playing } : {}),
      positionAt: body.startAt ?? now,
      startAt: body.startAt ?? null,
    };
    if (body.positionMs === undefined && j.state.playing) state.positionMs = Math.round(this.expected() * 1000);
    this.jam.set({ ...j, state, queue: body.queue ?? j.queue });
    // the position refers to `at` (now, on the server's clock) unless the body names its own start
    if (body.positionMs !== undefined && body.startAt === undefined) body = { ...body, at: Math.round(now) };
    if (this.wsOpen) return this.publishSocket(j.token, body);
    const prev = { ...(this.outgoing?.body || {}) };
    if (body.positionMs !== undefined) delete prev.at, delete prev.startAt; // a new position brings its own anchor
    const merged: PublishBody = { ...prev, ...body };
    if (merged.positionMs !== undefined && body.positionMs === undefined) {
      merged.positionMs = state.positionMs; // as of now
      delete merged.startAt;
      merged.at = Math.round(now);
    }
    this.outgoing = { body: merged, at: performance.now(), playing: state.playing };
    this.pending = 1;
    this.flush(j.token);
  }

  /** Over the socket: sent at once (one ordered connection, so no merging needed); the ack carries the server's
   *  state, which replaces the optimistic one once every change of mine is answered. */
  private publishSocket(token: string, body: PublishBody): void {
    const prev = { ...(this.sockBody || {}) };
    if (body.positionMs !== undefined) delete prev.at, delete prev.startAt;
    this.sockBody = { ...prev, ...body };
    this.sockSend({ type: 'state', ...body }).then(
      (r) => {
        if (!this.waiting.size && this.jam()?.token === token) this.receive(r, true);
      },
      (e: any) => {
        if (e?.code === 'SOCKET_CLOSED') return; // resent over HTTP by socketDown
        if (e?.code === 'JAM_ENDED') return this.zone.run(() => this.exit('jamEnded'));
        if (e?.code === 'NOT_ALLOWED') this.zone.run(() => this.refuse());
        if (!this.waiting.size) this.ws?.send(JSON.stringify({ type: 'sync' })); // back to the server's state
      },
    );
  }

  private async flush(token: string): Promise<void> {
    if (this.sending || !this.outgoing) return;
    const { body, at, playing } = this.outgoing;
    this.outgoing = null;
    this.sending = true;
    // an older server ignores `at` and stamps the position on arrival: send both as of the expected arrival
    const ahead = playing && body.startAt === undefined && body.positionMs !== undefined ? performance.now() - at + this.rtt / 2 : 0;
    const sent = ahead ? { ...body, positionMs: Math.round(body.positionMs! + ahead), at: Math.round((body.at ?? this.serverNow()) + ahead) } : body;
    try {
      const r = await this.send<JamData>('POST', `jams/${token}/state`, sent);
      this.sending = false;
      if (!this.outgoing) {
        this.pending = 0;
        this.receive(r, true);
      }
    } catch (e: any) {
      this.sending = false;
      if (!this.outgoing) this.pending = 0;
      if (e?.code === 'JAM_ENDED') return this.exit('jamEnded');
      if (e?.code === 'NOT_ALLOWED') this.refuse();
    }
    if (this.outgoing && this.jam()?.token === token) this.flush(token);
  }

  hostName(j: { members: JamPerson[]; host: any } | null): string {
    const h = j?.members.find((m) => m.isHost) || (typeof j?.host === 'object' ? j.host : null);
    return h?.displayName || h?.username || 'the host';
  }

  private debug() {
    const j = this.jam();
    const { time, playing } = this.player.getPlaybackTime();
    return {
      token: j?.token ?? null, version: j?.version ?? null, song: j?.state.song?.id ?? null, jamPlaying: j?.state.playing ?? null,
      expected: this.expected(), local: time, playing, drift: j ? time - this.expected() : null, offset: this.offset, rtt: this.rtt,
      now: this.ui.nowSong()?.id ?? null, canControl: j?.canControl ?? null, rate: (this.document.getElementById('audioPlayer') as HTMLAudioElement | null)?.playbackRate,
      engine: this.player.currentEngine(), jamSongId: j?.state.song?.id ?? null, jamVideoId: j?.state.song?.videoId ?? null,
      transport: this.transport(), startAt: j?.state.startAt ?? null, positionAt: j?.state.positionAt ?? null, serverNow: this.serverNow(),
    };
  }
}
