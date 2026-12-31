// Marrow's REST client (Django /api/v1) + the YouTube Music shapes (SimpMusic architecture, design doc §14-17).
// Who answers the catalog calls depends on the mode (core/mode.ts):
//  - server: Django (InnerTube + yt-dlp; songs play from `${apiBase}/stream/<videoId>`, a Range proxy);
//  - app:    this device (core/device/, every request from the listener's own IP);
//  - web:    not used (the website uses iTunes + the YouTube Data API).
// Accounts, likes, playlists, stats, imports and non-YouTube lyrics always go to Django. A Marrow login's token
// (localStorage marrowTokenLS) is sent as `Authorization: Token <t>`.
import { Injectable, inject, signal } from '@angular/core';
import { environment } from '../../environments/environment';
import { SongData } from './models';
import { FALLBACK_COVER } from './image-fallback';
import { bigCover, coverAt, imageUrl } from './media';
import { netStatus } from './network.service';
import { isApp } from './mode';
import { DeviceMusic } from './device/device-music.service';
import { mediaUrl, setProxyBase } from './device/http';
import { Capacitor } from '@capacitor/core';

// No streaming-service names on screen (user decision 2026-11-28): catalog text such as a playlist subtitle
// "YouTube Music • 50 songs" becomes "50 songs". Applied to every catalog answer (device or server).
const SERVICE_NAME = /\b(YouTube\s*Music|YouTube|YT\s*Music)\b/gi;
const TEXT_KEYS = new Set(['title', 'subtitle', 'secondSubtitle', 'description', 'name', 'plays']);
const scrubText = (text: string): string => {
  if (!SERVICE_NAME.test(text)) return text; // (regexes below are linear: no nested quantifiers)
  SERVICE_NAME.lastIndex = 0;
  const parts = text
    .replace(SERVICE_NAME, '')
    .split(/[•·]/)
    .map((p) => p.trim())
    .filter(Boolean);
  return parts.join(' • ').replace(/ {2,}/g, ' ');
};
export const scrubNames = <T,>(value: T): T => {
  if (Array.isArray(value)) value.forEach(scrubNames);
  else if (value && typeof value === 'object')
    for (const [k, v] of Object.entries(value)) {
      if (typeof v === 'string' && TEXT_KEYS.has(k)) (value as any)[k] = scrubText(v);
      else if (v && typeof v === 'object') scrubNames(v);
    }
  return value;
};

/** Where a browser can reach YouTube Music from THIS computer (never Marrow's server): the dev server's proxy
 *  (proxy.conf.mjs, same origin) or the Marrow bridge (frontend/bridge, http://127.0.0.1:47171). sw.js_data
 *  answers ")]}'…" there, not the app's HTML. Sets the device engine's proxy base. */
export const BRIDGE_URL = 'http://127.0.0.1:47171';
const probeOne = async (base: string): Promise<boolean> => {
  try {
    const res = await fetch(`${base}/__yt/music/sw.js_data`, { cache: 'no-store', signal: AbortSignal.timeout(4000) });
    return res.ok && (await res.text()).startsWith(")]}'");
  } catch {
    return false;
  }
};
const probeProxy = async (): Promise<boolean> => {
  for (const base of ['', BRIDGE_URL]) {
    if (await probeOne(base)) {
      setProxyBase(base);
      if (base) console.info('[marrow] app mode: YouTube Music through the Marrow bridge on this computer');
      return true;
    }
  }
  return false;
};

export const API = environment.apiBase.replace(/\/$/, '');

// ---------- API shapes (mirror backend domain/models.py *_json) ----------
export interface YtArtist { name: string; browseId: string | null }
export interface YtTrack {
  videoId: string;
  title: string;
  artists: YtArtist[];
  album: { name: string; browseId: string | null } | null;
  durationS: number | null;
  thumbnails: string[];
  videoType: string | null;
  isLive?: boolean;
  isExplicit?: boolean;
  plays?: string | null;
  liked?: boolean;
}
export interface YtCollection {
  kind: 'album' | 'playlist' | 'artist';
  browseId: string;
  title: string;
  subtitle: string;
  thumbnails: string[];
  playlistId?: string | null;
}
/** A result opened / played from search ("Recent searches" thumbnails). Songs carry their playable record in `data`. */
export interface SearchRecentJson {
  kind: 'song' | 'artist' | 'album' | 'playlist';
  id: string;
  title: string;
  subtitle: string;
  thumbnail: string;
  data?: Record<string, any>;
  at?: string;
}
export interface YtShelf { title: string; tracks: YtTrack[]; collections: YtCollection[]; moreBrowseId?: string | null }
export interface YtHeader {
  title: string;
  subtitle: string;
  secondSubtitle: string;
  description: string;
  thumbnails: string[];
  artists: YtArtist[];
  year: number | null;
  monthlyListeners?: string;
}
export interface LyricsLine { startMs: number; endMs: number | null; text: string; words: { startMs: number; text: string }[] }
export interface LyricsData { provider: string; syncType: 'RICH_SYNCED' | 'LINE_SYNCED' | 'UNSYNCED'; providerId?: string; lines: LyricsLine[] }
export interface LyricsResponse { lyrics: LyricsData | null; trace: { provider: string; result: string; ms?: number; sync?: string }[] }
/** `image` = the cover: a skull path ("/theme/...", core/skulls.ts) or an uploaded picture: sent as a data:image URL
 *  (≤ 400 KB), stored and returned as a https://res.cloudinary.com/… URL (data URL only when the server has no Cloudinary). */
export interface LocalPlaylist {
  id: number; title: string; count: number; thumbnail: string; image?: string; tracks?: (YtTrack & { addedBy?: Person | null })[]; createdAt?: string; starter?: string | null;
  // collaborative playlists (backend library_service): owner + collaborators come with every collaborative playlist
  // and with any playlist the listener doesn't own; isOwner false = a collaborator (no Delete, "Leave" instead)
  description?: string; collaborative?: boolean; isOwner?: boolean; owner?: Person; collaborators?: (Person & { addedAt?: string })[];
}
/** What Marrow shows about another listener (never the email). */
export interface Person { username: string; displayName: string; avatar: string | null }
/** A row of the Friends page (social/following, social/followers, social/users). */
export interface FriendRow extends Person {
  following: boolean; followsYou: boolean; mutual: boolean; match?: number | null;
  listening?: { track: YtTrack; playedAt: string } | null; since?: string;
}
/** A listener's profile as the viewer sees it (social/people/<username>). */
export interface FriendProfile extends FriendRow {
  isMe: boolean; followers: number; followingCount: number; topArtists: string[]; playlists: LocalPlaylist[];
}
export interface CollabInfo extends LocalPlaylist { owner: Person; collaborators: (Person & { addedAt?: string })[]; friends: Person[]; max: number }

/** `avatar` = profile picture: a skull path ("/theme/...", core/skulls.ts), an uploaded picture (sent as a data:image
 *  URL ≤ 400 KB, returned as a res.cloudinary.com URL; a data URL when the server has no Cloudinary) or
 *  null (the top bar shows the initial). Set with `setAvatar` (POST auth/avatar). */
/** Taste scores per artist / genre (core/taste.service.ts). */
export interface TasteScores { artists: Record<string, number>; genres: Record<string, number>; updatedAt?: string | null }
/** What the personal home is built from, per account (GET me/taste → seeds). Track videoIds are backend keys:
 *  a YouTube id, "local:<n>" (Marrow's own songs) or "it:<n>" (iTunes cards from the website). */
export interface HomeSeeds {
  listenAgain: (YtTrack & { plays?: number })[];
  recent: YtTrack[];
  liked: YtTrack[];
  topArtists: { name: string; plays: number }[];
  searches: string[];
}
export interface MarrowUser {
  id: number; username: string; email?: string; emailVerified?: boolean; isAdmin?: boolean; avatar?: string | null;
  /** Edit profile (2026-12-02): shown name ("" = show the username), a usable password set (Google-only accounts: no),
   *  the linked Google account */
  displayName?: string; hasPassword?: boolean; google?: { email: string } | null;
  /** 2026-12-03: the mandatory email code is still missing (the app shows its full-screen gate). Older servers don't
   *  send it: then `!emailVerified && !google`. */
  needsVerification?: boolean;
}
export type SavedKind = 'artist' | 'album' | 'playlist' | 'episode';
export interface SavedItem { kind: SavedKind; id: string; title: string; subtitle?: string; thumbnails?: string[]; data?: any; savedAt: string }
export interface ImportItem { title: string; artist: string; album?: string; durationS?: number | null; spotifyUri?: string }

const TOKEN_KEY = 'marrowTokenLS';
export const authToken = {
  get: (): string | null => {
    try {
      return localStorage.getItem(TOKEN_KEY);
    } catch {
      return null;
    }
  },
  set: (token: string | null) => (token ? localStorage.setItem(TOKEN_KEY, token) : localStorage.removeItem(TOKEN_KEY)),
};

// Error messages can reach the screen: name no streaming service there either ("YouTube did not answer" →
// "The music service did not answer").
const scrubMessage = (message: string) =>
  String(message ?? '')
    .replace(/\b(YouTube\s*Music|YouTube|YT\s*Music)\b/gi, 'the music service')
    .replace(/^the music service/, 'The music service');

export class ApiError extends Error {
  /** Extra fields of the server's error JSON (e.g. attemptsLeft for CODE_INVALID). */
  details: Record<string, unknown> = {};
  constructor(public code: string, message: string, public status = 0) {
    super(scrubMessage(message));
  }
}

// ---------- helpers ----------
/** The largest thumbnail at the size a slot needs (core/media.ts: WebP, screen-sized, smaller with Data saver):
 *  'card' = every small / medium slot (one URL per cover, so it is fetched once), 'large' or 544 = page heroes /
 *  Now Playing, a number = that many device pixels on a 2–3× phone (coverAt). */
const BIG = (url: string, size: number | 'card' | 'large' = 'card') => {
  if (!url || !/^https?:/i.test(url)) return url || '';
  if (size === 'large' || size === 544) return bigCover(url);
  if (size === 'card') return imageUrl(url);
  return coverAt(url, size);
};
export const bestThumb = (thumbs: string[] = [], size: number | 'card' | 'large' = 'card') => BIG(thumbs[thumbs.length - 1] || '', size);
export const artistNames = (t: { artists?: YtArtist[] }) => (t.artists || []).map((a) => a.name).filter(Boolean).join(', ');
export const ytId = (videoId: string) => `yt:${videoId}`;
export const videoIdOf = (id: unknown): string | null => {
  const s = String(id ?? '');
  return s.startsWith('yt:') ? s.slice(3) : null;
};

// ---------- research settings (Settings view; this device only) ----------
export type LyricsProvider = 'SIMPMUSIC' | 'LRCLIB' | 'BETTER_LYRICS' | 'YOUTUBE';
export type Quality = 'low' | 'normal' | 'high';
interface ResearchSettings { lyricsProvider: LyricsProvider; quality: Quality; lyricsOffsetMs: number; sponsorBlock: boolean; radio: boolean }
const SETTINGS_KEY = 'ytSettingsLS';
const DEFAULTS: ResearchSettings = { lyricsProvider: 'SIMPMUSIC', quality: 'normal', lyricsOffsetMs: 0, sponsorBlock: true, radio: true };

@Injectable({ providedIn: 'root' })
export class YtSettings {
  readonly value = signal<ResearchSettings>(this.read());

  private read(): ResearchSettings {
    try {
      return { ...DEFAULTS, ...(JSON.parse(localStorage.getItem(SETTINGS_KEY)) || {}) };
    } catch {
      return { ...DEFAULTS };
    }
  }

  set<K extends keyof ResearchSettings>(key: K, v: ResearchSettings[K]): void {
    const next = { ...this.value(), [key]: v };
    this.value.set(next);
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
  }
}

/** Audio URL of a YouTube Music song: Marrow's own backend, never googlevideo directly. */
export const streamUrl = (videoId: string, quality: Quality = 'normal') =>
  `${API}/stream/${encodeURIComponent(videoId)}${quality === 'normal' ? '' : `?quality=${quality}`}`;

const readQuality = (): Quality => {
  try {
    return JSON.parse(localStorage.getItem(SETTINGS_KEY))?.quality || 'normal';
  } catch {
    return 'normal';
  }
};

/** A YouTube Music track as a Marrow card / songsLS song ({ id, name, singer, image, song, ... }). */
export const trackToSong = (t: YtTrack, extra: Partial<SongData> = {}): SongData => ({
  id: ytId(t.videoId),
  name: t.title,
  singer: artistNames(t) || 'Unknown artist',
  image: bestThumb(t.thumbnails) || FALLBACK_COVER, // no cover at all: the skeleton record
  song: streamUrl(t.videoId, readQuality()),
  duration: t.durationS || undefined,
  videoId: t.videoId,
  artists: t.artists,
  album: t.album,
  badge: t.videoType === 'MUSIC_VIDEO_TYPE_OMV' || t.videoType === 'MUSIC_VIDEO_TYPE_UGC' ? 'Video' : undefined,
  ...extra,
});

/** Back from a stored song to the track JSON the backend understands (likes, playlists, analytics). */
// Backend keys (max 16 chars): YouTube id, else "local:<n>" for Marrow's own songs, "it:<n>" for old iTunes cards.
export const backendKey = (s: any): string =>
  s.videoId || videoIdOf(s.id) || (String(s.id).startsWith('itunes:') ? `it:${String(s.id).slice(7)}` : `local:${s.id}`).slice(0, 16);

export const songToTrack = (s: any): YtTrack => ({
  videoId: backendKey(s),
  title: s.songName ?? s.name,
  artists: s.artists || String(s.songSinger ?? s.singer ?? '').split(/,\s*/).filter(Boolean).map((name: string) => ({ name, browseId: null })),
  album: s.album || null,
  durationS: s.duration || null,
  thumbnails: [s.songImage ?? s.image].filter(Boolean),
  videoType: null,
});

// ---------- the REST client ----------
@Injectable({ providedIn: 'root' })
export class YtMusicApi {
  /** App mode: the on-device engine answers every YouTube Music call (core/device/). */
  private readonly device = isApp ? inject(DeviceMusic) : null;
  /** Where app mode's YouTube Music calls go: true = this device (the phone app always; a browser when the dev
   *  server's /__yt proxy exists), false = the same SimpMusic pipeline on the local Django server (a dev server
   *  started before proxy.conf.mjs existed, or `ng build` served without it). Decided once, on the first call. */
  private onDevice: Promise<boolean> | null = null;
  private deviceKnown: boolean | null = null;

  private useDevice(): Promise<boolean> {
    return (this.onDevice ??= (Capacitor.isNativePlatform() ? Promise.resolve(true) : probeProxy()).then((yes) => {
      this.deviceKnown = yes;
      if (!yes) console.info('[marrow] app mode: no /__yt proxy on this dev server → YouTube Music via the local Django server');
      return yes;
    }));
  }

  constructor() {
    const d = this.device;
    if (!d) return;
    // Each catalog call: the device engine when available, else the Django pipeline (the methods defined below)
    const via = <A extends any[], R>(onDevice: (...a: A) => Promise<R>, onServer: (...a: A) => Promise<R>) =>
      async (...a: A): Promise<R> => {
        if (await this.useDevice()) return onDevice(...a).then(scrubNames);
        return onServer(...a).catch((e) => {
          // The hosted server never fetches YouTube (PIPELINE_DISABLED): App mode in a browser needs the bridge
          if (e?.code === 'PIPELINE_DISABLED') {
            throw new ApiError('BRIDGE_NEEDED', 'App mode needs the Marrow bridge on this computer: cd frontend && npm run bridge, then reload.', 503);
          }
          throw e;
        });
      };
    const server = { ...this };
    this.search = via(
      (q, filter, signal, cont, record = false) => {
        if (record && q && !cont) this.recordSearch(q).catch(() => {}); // the listener's history lives on the server
        return d.search(q, filter, signal, cont);
      },
      server.search,
    );
    this.suggestions = via((q, signal) => d.suggestions(q, signal), server.suggestions);
    this.home = via((cont) => d.home(cont), server.home);
    this.album = via((id) => d.album(id) as any, server.album);
    this.playlist = via((id, cont) => d.playlist(id, cont) as any, server.playlist);
    this.artist = via((id) => d.artist(id), server.artist);
    this.queue = via((videoId, playlistId, cont) => d.queue(videoId, playlistId, cont), server.queue);
    this.match = via((title, artist, duration) => d.match(title, artist, duration), server.match);
    this.audioUrl = via((videoId, quality = 'normal') => d.audioUrl(videoId, quality), server.audioUrl);
    this.invalidateAudio = (videoId) => this.deviceKnown && d.invalidateAudio(videoId);
    this.forgetAudio = (videoId) => this.deviceKnown && d.forgetAudio(videoId);
    this.deviceLyrics = via((videoId: string) => d.lyrics(videoId), async (_videoId: string): Promise<LyricsData | null> => null);
  }

  /** Offline downloads (playback/downloads): the audio stream resolved on THIS device (format, size, the URL to
   *  fetch: googlevideo on the phone, the /__yt/gv proxy path in a browser). Never Marrow's server: without the
   *  device engine (web mode, no proxy / bridge) it throws NO_DEVICE. */
  async deviceStream(videoId: string): Promise<{ href: string; mimeType: string; itag: number; contentLength: number | null }> {
    const d = this.device;
    if (!d || !(await this.useDevice())) throw new ApiError('NO_DEVICE', 'Downloads need the Marrow app', 503);
    try {
      const s = await d.audio.resolve(videoId, 'normal');
      return { href: mediaUrl(s.url), mimeType: s.mimeType, itag: s.itag, contentLength: s.contentLength };
    } catch (e: any) {
      throw e instanceof ApiError ? e : new ApiError(e?.code || 'INTERNAL', e?.message || String(e), e?.status || 500);
    }
  }

  /** App mode: whose catalog session this is ('u<id>' / 'guest'). The device keeps one anonymous visitor id per
   *  Marrow account (core/device/innertube.ts), so the catalog's own Home feed learns each listener separately.
   *  Only this opaque id goes to the catalog; never the account. Cached catalog answers are dropped on a switch. */
  setPersonalScope(key: string): void {
    if (this.device?.innertube.setScope(key)) this.device.catalog.clearCache();
  }

  async get<T = any>(path: string, params: Record<string, any> = {}, signal?: AbortSignal): Promise<T> {
    const q = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => [k, String(v)]));
    return this.request<T>(`${path}${q.size ? `?${q}` : ''}`, { signal });
  }

  send<T = any>(method: 'POST' | 'DELETE' | 'PATCH' | 'PUT', path: string, body?: unknown): Promise<T> {
    return this.request<T>(path, {
      method,
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  private async request<T>(path: string, init: RequestInit): Promise<T> {
    let res: Response;
    const token = authToken.get();
    if (token) init = { ...init, headers: { ...(init.headers as Record<string, string>), Authorization: `Token ${token}` } };
    try {
      res = await fetch(`${API}/${path.replace(/^\//, '')}`, init);
    } catch (error) {
      if (error.name === 'AbortError') throw error;
      netStatus.fail(); // core/network.service.ts: everything recovers when the server answers again
      throw new ApiError('OFFLINE', "Marrow's server isn't reachable (locally: cd backend && venv/bin/python manage.py runserver)");
    }
    netStatus.ok();
    if (res.status === 204) return null as T;
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      const err = new ApiError(data?.error?.code || 'HTTP', data?.error?.message || `Server error ${res.status}`, res.status);
      const { code: _c, message: _m, source: _s, ...details } = data?.error || {};
      err.details = details;
      throw err;
    }
    return scrubNames(data) as T;
  }

  // catalog
  // record: store the query in the server's search history (only for what the listener typed)
  search = (q: string, filter?: string, signal?: AbortSignal, cont?: string, record = false) =>
    this.get<{ tracks: YtTrack[]; collections: YtCollection[]; shelves: YtShelf[]; continuation: string | null }>(
      'search', { q, filter, cont, record: record ? 1 : 0 }, signal);
  suggestions = (q: string, signal?: AbortSignal) => this.get<{ suggestions: string[] }>('search/suggestions', { q }, signal);
  home = (cont?: string) => this.get<{ sections: YtShelf[]; continuation: string | null }>('home', { cont });
  album = (id: string) => this.get<{ header: YtHeader; tracks: YtTrack[]; more: YtShelf[] }>(`albums/${id}`);
  playlist = (id: string, cont?: string) =>
    this.get<{ header: YtHeader; tracks: YtTrack[]; more: YtShelf[]; continuation: string | null }>(`playlists/${id}`, { cont });
  artist = (id: string) =>
    this.get<{ header: YtHeader; sections: YtShelf[]; radioPlaylistId: string | null; shufflePlaylistId: string | null }>(`artists/${id}`);
  queue = (videoId: string, playlistId?: string, cont?: string) =>
    this.get<{ tracks: YtTrack[]; continuation: string | null; playlistId: string; isRadio: boolean }>(`queue/${videoId}`, { playlistId, cont });
  match = (title: string, artist: string, duration?: number) => this.get<YtTrack>('match', { title, artist, duration });
  streamInfo = (videoId: string) => this.get<any>(`stream/${videoId}/info`);

  /** A playable audio URL for <audio>: Django's stream proxy (server mode) or a link resolved on the device (app). */
  audioUrl = async (videoId: string, quality: Quality = 'normal'): Promise<string> => streamUrl(videoId, quality);
  /** Forget a cached audio link (it failed to play). */
  invalidateAudio = (videoId: string): void => {};
  /** Forget a cached audio link without blaming anyone (it outlived a long pause / a network change). */
  forgetAudio = (videoId: string): void => {};
  /** App mode: the song page's lyrics, fetched on the device. Other modes: none (the server chain covers it). */
  deviceLyrics = async (videoId: string): Promise<LyricsData | null> => null;
  /** Search history for searches run on the device (app mode); server mode records them itself. */
  recordSearch = (query: string) => this.send('POST', 'search/history', { query });
  /** The search page's history (logged in): recent queries (deduped, newest first) + recently opened results. */
  searchHistory = () => this.get<{ history: string[]; items: SearchRecentJson[] }>('search/history');
  deleteSearchQuery = (q: string) => this.send('DELETE', `search/history?q=${encodeURIComponent(q)}`);
  /** Clears the queries AND the recent items. */
  clearSearchHistory = () => this.send('DELETE', 'search/history');
  recordRecentItem = (item: SearchRecentJson) => this.send<{ items: SearchRecentJson[] }>('POST', 'search/recent', item);
  deleteRecentItem = (kind: string, id: string) =>
    this.send('DELETE', `search/recent/${encodeURIComponent(kind)}/${id.split('/').map(encodeURIComponent).join('/')}`);

  // lyrics + extras
  lyrics = (key: string, params: Record<string, any>) => this.get<LyricsResponse>(`lyrics/${encodeURIComponent(key)}`, params);
  rejectLyrics = (key: string) => this.send('DELETE', `lyrics/${encodeURIComponent(key)}`);
  sponsorSegments = (videoId: string) => this.get<{ segments: { start: number; end: number; category: string }[] }>(`sponsorblock/${videoId}`);
  dislikes = (videoId: string) => this.get<{ votes: { likes: number; dislikes: number; views: number } | null }>(`dislikes/${videoId}`);

  // library
  liked = () => this.get<{ tracks: YtTrack[] }>('library/liked');
  like = (videoId: string, track: YtTrack) => this.send('POST', `library/liked/${encodeURIComponent(videoId)}`, { track });
  unlike = (videoId: string) => this.send('DELETE', `library/liked/${encodeURIComponent(videoId)}`);
  playlists = () => this.get<{ playlists: LocalPlaylist[] }>('library/playlists');
  localPlaylist = (id: number) => this.get<LocalPlaylist>(`library/playlists/${id}`);
  /** No image → the server gives the playlist a random skull (once, stable afterwards). */
  createPlaylist = (title: string, image?: string | null) =>
    this.send<LocalPlaylist>('POST', 'library/playlists', image ? { title, image } : { title });
  deletePlaylist = (id: number) => this.send('DELETE', `library/playlists/${id}`);
  addToPlaylist = (id: number, tracks: YtTrack[]) => this.send<LocalPlaylist>('POST', `library/playlists/${id}/items`, { tracks });
  removeFromPlaylist = (id: number, videoId: string) => this.send<LocalPlaylist>('DELETE', `library/playlists/${id}/items/${encodeURIComponent(videoId)}`);

  // analytics / account (the backend's trace endpoints are not used by the app's UI)
  playbackEvent = (body: unknown) => this.send('POST', 'events/playback', body);
  analytics = (days: number) => this.get<any>('analytics/summary', { days, tz: new Date().getTimezoneOffset() });
  config = () => this.get<{ youtubePipeline: boolean; allowGuest: boolean; googleSignIn?: boolean; minAppVersion?: string | null; features?: Record<string, boolean> }>('config');
  account = () => this.get<{ signedIn: boolean; name: string | null }>('accounts/youtube');
  signIn = (cookie: string) => this.send<{ signedIn: boolean; name: string }>('POST', 'accounts/youtube', { cookie });
  signOut = () => this.send('DELETE', 'accounts/youtube');

  // Marrow logins (Django users; not a streaming-service account)
  /** Since 2026-12-03 only {username, email}: the code is mandatory, then "Set your password" (a password is still
   *  accepted by the server for older app copies). resumed = a half-finished signup, logged back in + code re-sent. */
  signup = (username: string, email: string, password?: string) =>
    this.send<{ token: string; user: MarrowUser; resumed?: boolean; codeSent?: boolean }>('POST', 'auth/signup',
      password ? { username, email: email || undefined, password } : { username, email });
  login = (username: string, password: string) => this.send<{ token: string; user: MarrowUser }>('POST', 'auth/login', { username, password });
  /** "Continue with Google": a Google ID token -> the same answer as login (+ created, starter playlists given now) */
  google = (idToken: string) =>
    this.send<{ token: string; user: MarrowUser; created: boolean; starterPlaylists: { id: number; title: string }[] }>('POST', 'auth/google', { idToken });
  logout = () => this.send('POST', 'auth/logout');
  me = () => this.get<{ user: MarrowUser }>('auth/me');
  setAvatar = (avatar: string | null) => this.send<{ user: MarrowUser }>('POST', 'auth/avatar', { avatar });
  /** The listener's own app icon picture (core/app-icons.ts): a 512×512 data URL, or null to remove it */
  setAppIcon = (image: string | null) =>
    this.send<{ appIconCustom: string | null; preferences: Record<string, unknown> }>('POST', 'me/app-icon', { image });
  // Edit profile: the shown name ("" = the username) and the password (`current` not needed without one: Google-only)
  setDisplayName = (displayName: string) => this.send<{ user: MarrowUser }>('PATCH', 'auth/profile', { displayName });
  changePassword = (current: string, password: string) => this.send<{ user: MarrowUser }>('POST', 'auth/password', { current, password });
  // Email verification: the email carries a 6-digit code (shell/otp-code.component.ts) and a fallback link that
  // opens /?verify=<token> (core/verify-email.service.ts)
  setEmail = (email: string) => this.send<{ user: MarrowUser }>('POST', 'auth/email', { email });
  resendVerification = () => this.send<{ sent: boolean; retryAfter: number }>('POST', 'auth/verify/resend');
  verifyEmail = (token: string) =>
    this.send<{ user: MarrowUser; starterPlaylists: { id: number; title: string }[] }>('POST', 'auth/verify', { token });
  // ... or the 6-digit code from the same email (logged in; max 5 wrong tries per code, 10 minutes)
  verifyCode = (code: string) =>
    this.send<{ user: MarrowUser; starterPlaylists: { id: number; title: string }[] }>('POST', 'auth/verify-code', { code });

  // Preferences (core/preferences.service.ts): one JSON object per user; PATCH merges top-level keys
  preferences = () => this.get<{ preferences: Record<string, unknown> }>('me/preferences');
  savePreferences = (patch: Record<string, unknown>) => this.send<{ preferences: Record<string, unknown> }>('PATCH', 'me/preferences', patch);
  /** Same, while the page unloads (keepalive: the browser finishes it after the page is gone). */
  savePreferencesOnExit = (patch: Record<string, unknown>): void => {
    const token = authToken.get();
    fetch(`${API}/me/preferences`, {
      method: 'PATCH',
      keepalive: true,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Token ${token}` } : {}) },
      body: JSON.stringify(patch),
    }).catch(() => {});
  };

  // Taste + home seeds per account (core/taste.service.ts, backend services/taste_service.py)
  taste = () => this.get<{ taste: TasteScores; seeds: HomeSeeds }>('me/taste');
  /** Score deltas ({artists: {name: +1}, genres: {...}}): the server adds them, so devices don't overwrite each other. */
  addTaste = (delta: Partial<TasteScores>, leaving = false): Promise<{ taste: TasteScores }> => {
    if (!leaving) return this.send<{ taste: TasteScores }>('POST', 'me/taste', delta);
    const token = authToken.get();
    return fetch(`${API}/me/taste`, {
      method: 'POST',
      keepalive: true,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Token ${token}` } : {}) },
      body: JSON.stringify(delta),
    }).then((r) => (r.ok ? r.json() : Promise.reject(new ApiError('HTTP', `Server error ${r.status}`, r.status))));
  };

  // Playlist order (drag to reorder on a playlist page): the full list of videoIds in the new order
  /** merge = a collaborative playlist: songs another member added meanwhile are kept (after the listed ones). */
  reorderPlaylist = (id: number, videoIds: string[], merge = false) => this.send<LocalPlaylist>('PUT', `library/playlists/${id}/order`, merge ? { videoIds, merge } : { videoIds });
  renamePlaylist = (id: number, title: string) => this.send<LocalPlaylist>('PATCH', `library/playlists/${id}`, { title });
  /** New cover: a skull path or a data:image URL; null → the server picks a new random skull. */
  setPlaylistImage = (id: number, image: string | null) => this.send<LocalPlaylist>('PATCH', `library/playlists/${id}`, { image });
  setPlaylistDetails = (id: number, body: { title?: string; description?: string; collaborative?: boolean }) => this.send<LocalPlaylist>('PATCH', `library/playlists/${id}`, body);
  // Collaborative playlists: owner adds / removes mutual friends; a collaborator removing themselves = leave (204)
  collaborators = (id: number) => this.get<CollabInfo>(`library/playlists/${id}/collaborators`);
  addCollaborator = (id: number, username: string) => this.send<LocalPlaylist>('POST', `library/playlists/${id}/collaborators`, { username });
  removeCollaborator = (id: number, username: string) => this.send<LocalPlaylist | null>('DELETE', `library/playlists/${id}/collaborators/${encodeURIComponent(username)}`);
  createTogether = (title: string, collaborators: string[]) => this.send<LocalPlaylist>('POST', 'library/playlists', { title, collaborators });

  // Saved artists / albums / playlists / podcast episodes (Your Library chips, "Your Episodes")
  saved = (kind?: SavedKind) => this.get<{ items: SavedItem[] }>('library/saved', { kind });
  save = (item: Omit<SavedItem, 'savedAt'>) => this.send<SavedItem>('POST', 'library/saved', item);
  unsave = (kind: SavedKind, id: string) => this.send('DELETE', `library/saved/${kind}/${encodeURIComponent(id)}`);

  // Friends (Marrow users you follow) and what they're listening to
  findUsers = (q: string) => this.get<{ users: FriendRow[] }>('social/users', { q });
  following = () => this.get<{ users: FriendRow[] }>('social/following');
  followers = () => this.get<{ users: FriendRow[] }>('social/followers');
  person = (username: string) => this.get<FriendProfile>(`social/people/${encodeURIComponent(username)}`);
  follow = (username: string) => this.send<{ username: string; mutual?: boolean }>('POST', 'social/following', { username });
  unfollow = (username: string) => this.send('DELETE', `social/following/${encodeURIComponent(username)}`);
  /** Admin overview (staff only, 403 otherwise). tz = getTimezoneOffset() so the day buckets are the admin's days. */
  adminStats = () => this.get<any>('admin/stats', { tz: new Date().getTimezoneOffset() });
  activity = () => this.get<{ activity: (Partial<Person> & { username: string; track: YtTrack; playedAt: string })[] }>('social/activity');

  // Playlist import (SimpMusic-style): Spotify's account-data export is parsed by the server, matched to songs
  // on this device (or the server in server mode), then saved as Marrow playlists in one go.
  parseSpotify = async (files: File[]) => {
    const form = new FormData();
    files.forEach((f) => form.append('files', f, f.name));
    return this.request<{ playlists: { title: string; items: ImportItem[] }[] }>('import/spotify/parse', { method: 'POST', body: form });
  };
  /** A public Spotify playlist / album / track link, read by the server from Spotify's embed page. */
  spotifyLink = (url: string) => this.send<{ playlists: { title: string; items: ImportItem[] }[] }>('POST', 'import/spotify/link', { url });
  importPlaylists = (playlists: { title: string; tracks: YtTrack[] }[]) =>
    this.send<{ created: { id: number; title: string; count: number }[]; skipped: number }>('POST', 'library/import', { playlists });
}
