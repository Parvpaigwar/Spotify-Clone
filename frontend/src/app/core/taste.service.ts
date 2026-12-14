// Marrow's own "for you", PER LISTENER (2026-11-30; before it was one `tasteLS` per device, shared by everybody):
//   play +1 · finished the song +2 · liked +3 · skipped in the first 20 seconds −1.5
// Scores per artist and per genre. Whose scores: the logged-in Marrow account ('u<id>'), else 'guest'.
//  - Local copy per listener: localStorage `tasteLS:<scope>` (instant at startup, offline).
//  - Logged in: every change is also sent to the server as a DELTA (POST /me/taste, pending ones in
//    `tasteDeltaLS:<scope>` until confirmed), so two devices of one account add up instead of overwriting each other;
//    GET /me/taste brings the account's scores + the home SEEDS (most played, recent plays, liked, top artists,
//    searches: computed by the server from that account's own history). A new device / a fresh login therefore
//    starts from the account's taste, not from whatever this browser heard before. Cached in `marrowSeedsLS:<scope>`.
//  - Guest (logged out): local only, seeds from this browser's history / likes.
// Logging in / out switches the scope at once (scope signal → OnlineRowsService rebuilds the home, the device engine
// switches to that listener's own anonymous catalog id: YtMusicApi.setPersonalScope).
// SimpMusic does the same job with its local database (song play counts → "most played", recent, liked) and
// YouTube Music's personal Home feed; see CLAUDE.md "Personal home".
import { Injectable, effect, inject, signal, untracked } from '@angular/core';
import { SongData, StoredSong } from './models';
import { StorageService } from './storage.service';
import { OnlineSongsService } from './online-songs.service';
import { AccountService } from './account.service';
import { HomeSeeds, TasteScores, YtMusicApi, YtTrack, authToken, trackToSong } from './ytmusic';
import { later } from './idle';

const LEGACY_KEY = 'tasteLS'; // the old per-device copy: folded once into the first listener seen after the update
const KEY = (scope: string) => `tasteLS:${scope}`;
const DELTA_KEY = (scope: string) => `tasteDeltaLS:${scope}`;
const SEEDS_KEY = (scope: string) => `marrowSeedsLS:${scope}`;
/** The last logged-in user id on this device: the home's scope at startup, before auth/me answers. */
const USER_KEY = 'marrowUserIdLS';
const POINTS: Record<string, number> = { play: 1, finish: 2, like: 3, skip: -1.5 };
const SEND_DELAY = 1500; // ms: a play + an early skip → one POST
const MAX_DELTA = 10; // the server refuses bigger steps per call

export type TasteEvent = 'play' | 'finish' | 'like' | 'skip';

export interface TasteRow {
  title: string;
  note: string;
  load: () => Promise<SongData[]>;
  skull: string;
}

/** The listener's own songs for the home page, as cards (both modes). */
export interface PersonalSongs {
  /** Most played (2+ plays), best first. */
  listenAgain: SongData[];
  /** Latest plays, newest first. */
  recent: SongData[];
  liked: SongData[];
}

type Scores = { artists: Record<string, number>; genres: Record<string, number> };

const top = (map: Record<string, number>, n: number, min: number) =>
  Object.entries(map)
    .filter(([, score]) => score >= min)
    .sort((a, b) => b[1] - a[1])
    .slice(0, n)
    .map(([name]) => name);

const readJson = <T>(key: string, fallback: T): T => {
  try {
    return JSON.parse(localStorage.getItem(key)) ?? fallback;
  } catch {
    return fallback;
  }
};
const writeJson = (key: string, value: unknown) => {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {}
};
const asScores = (t: any): Scores => ({ artists: { ...(t?.artists || {}) }, genres: { ...(t?.genres || {}) } });
const isEmpty = (s: Scores) => !Object.keys(s.artists).length && !Object.keys(s.genres).length;
const round = (n: number) => Math.round(n * 10) / 10;
const addInto = (target: Scores, delta: Scores) => {
  for (const kind of ['artists', 'genres'] as const)
    for (const [name, d] of Object.entries(delta[kind])) {
      target[kind][name] = round((target[kind][name] || 0) + d);
      if (target[kind][name] <= 0) delete target[kind][name];
    }
  return target;
};
const stored = (s: StoredSong): SongData => ({ ...s, id: s.id, name: s.songName, singer: s.songSinger, image: s.songImage, song: s.songAudio });

@Injectable({ providedIn: 'root' })
export class TasteService {
  private storage = inject(StorageService);
  private online = inject(OnlineSongsService);
  private account = inject(AccountService);
  private api = inject(YtMusicApi);

  /** Whose taste: 'u<id>' / 'guest'; null only while a saved login's user is still unknown (first start after the
   *  update). Logging in / out changes it at once. */
  readonly scope = signal<string | null>(this.startScope());
  /** Bumped when the current listener's scores / seeds arrive from the server. */
  readonly version = signal(0);

  private scores: Scores = { artists: {}, genres: {} };
  private seeds: HomeSeeds | null = null;
  private loading: Promise<void> = Promise.resolve();
  private timer: any = null;

  constructor() {
    this.useScope(this.scope());
    effect(() => {
      const user = this.account.user();
      const session = this.account.hasSession();
      this.account.changes();
      untracked(() => {
        if (user) {
          writeJson(USER_KEY, user.id);
          this.switchTo(`u${user.id}`);
        } else if (!session) {
          try {
            localStorage.removeItem(USER_KEY);
          } catch {}
          this.switchTo('guest');
        }
        // a session whose user is still loading: keep the scope we started with
      });
    });
    // The server is reachable again: send the deltas that waited offline, then take the account's copy + seeds
    let seenReconnects = this.account.reconnects();
    effect(() => {
      const n = this.account.reconnects();
      if (n === seenReconnects) return;
      seenReconnects = n;
      untracked(() => {
        const scope = this.scope();
        if (scope?.startsWith('u')) this.loading = this.refresh(scope);
      });
    });
    // A saved login whose user never answers (offline at the first start after the update): taste as a guest
    if (!this.scope()) setTimeout(() => !this.scope() && this.switchTo('guest'), 4000);
    const away = () => this.send(true);
    window.addEventListener('pagehide', away);
    document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && away());
  }

  private startScope(): string | null {
    if (!authToken.get()) return 'guest';
    const id = readJson<number | null>(USER_KEY, null);
    return id ? `u${id}` : null;
  }

  private switchTo(scope: string) {
    if (scope === this.scope()) return;
    this.send(); // the old listener's waiting changes stay saved under their scope (sent at their next login)
    this.scope.set(scope);
    this.useScope(scope);
  }

  /** Load the listener's local copy now, the server's in the background (ready() waits for it). */
  private useScope(scope: string | null) {
    if (!scope) return;
    this.api.setPersonalScope(scope);
    this.scores = asScores(readJson(KEY(scope), null));
    this.seeds = readJson<HomeSeeds | null>(SEEDS_KEY(scope), null);
    // the old shared per-device copy: given once to the first listener seen after the update
    const legacy = readJson<any>(LEGACY_KEY, null);
    if (legacy) {
      try {
        localStorage.removeItem(LEGACY_KEY);
      } catch {}
      const old = asScores(legacy);
      if (!isEmpty(old)) {
        addInto(this.scores, old);
        writeJson(KEY(scope), this.scores);
        if (scope.startsWith('u')) this.queue(scope, old);
      }
    }
    this.loading = scope.startsWith('u') ? this.refresh(scope) : Promise.resolve();
  }

  /** The server's copy of this account (after sending what's waiting). Never throws. */
  private async refresh(scope: string): Promise<void> {
    await this.send();
    try {
      const { taste, seeds } = await this.api.taste();
      if (scope !== this.scope()) return;
      // changes made meanwhile (not yet confirmed) stay on top of the server's copy
      this.scores = addInto(asScores(taste), asScores(readJson(DELTA_KEY(scope), null)));
      this.seeds = seeds;
      writeJson(KEY(scope), this.scores);
      writeJson(SEEDS_KEY(scope), seeds);
      this.version.update((n) => n + 1);
    } catch {
      // offline / server down: the local copy stays
    }
  }

  /** Resolves once the current listener is known and their server copy arrived (or `timeoutMs` passed). */
  async ready(timeoutMs = 2500): Promise<void> {
    const until = Date.now() + timeoutMs;
    // waiting polls outside Angular's zone: a zone timer every 50 ms ran change detection for the whole app 20×/s
    // right after launch, while auth/me was still on its way (2026-12-02 startup perf)
    while (!this.scope() && Date.now() < until) await new Promise<void>((r) => later(r, 50));
    const left = Math.max(0, until - Date.now());
    await Promise.race([this.loading, new Promise<void>((r) => later(r, left))]);
  }

  // ---------- deltas to the server ----------
  private queue(scope: string, delta: Scores) {
    const pending = addSigned(asScores(readJson(DELTA_KEY(scope), null)), delta);
    writeJson(DELTA_KEY(scope), pending);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.send(), SEND_DELAY);
  }

  /** Send the current listener's waiting deltas (only theirs: the request carries their login). */
  private async send(leaving = false): Promise<void> {
    clearTimeout(this.timer);
    const scope = this.scope();
    if (!scope?.startsWith('u') || !authToken.get()) return;
    const pending = asScores(readJson(DELTA_KEY(scope), null));
    if (isEmpty(pending)) return;
    const body = clip(pending);
    // what doesn't fit in this request waits for the next one; the rest is re-added below if the server refuses it
    const rest = addSigned(asScores(pending), { artists: negate(body.artists), genres: negate(body.genres) });
    if (isEmpty(nonZero(rest))) {
      try {
        localStorage.removeItem(DELTA_KEY(scope));
      } catch {}
    } else writeJson(DELTA_KEY(scope), nonZero(rest));
    try {
      const { taste } = await this.api.addTaste(body, leaving);
      if (scope !== this.scope()) return;
      this.scores = addInto(asScores(taste), asScores(readJson(DELTA_KEY(scope), null)));
      writeJson(KEY(scope), this.scores);
    } catch {
      writeJson(DELTA_KEY(scope), addSigned(asScores(readJson(DELTA_KEY(scope), null)), body)); // try again later
    }
  }

  // "Pritam, Arijit Singh & Neeti Mohan" -> "Pritam"
  firstArtist(singer = ''): string {
    return singer.split(/,|&| x | and |feat\.?|ft\./i)[0].trim();
  }

  // song: an entry from songsLS ({ songSinger, genre? }); event: play | finish | like | skip
  recordTaste(song: any, event: TasteEvent | string): void {
    const scope = this.scope() || 'guest';
    if (!song || !POINTS[event]) return;
    if (String(song.id ?? '').startsWith('local:')) return; // On this phone: the phone's own files teach nothing to the account
    const delta: Scores = { artists: {}, genres: {} };
    const artist = this.firstArtist(song.songSinger);
    if (artist) delta.artists[artist] = POINTS[event];
    if (song.genre) delta.genres[song.genre] = POINTS[event];
    if (isEmpty(delta)) return;
    addInto(this.scores, delta);
    writeJson(KEY(scope), this.scores);
    if (scope.startsWith('u')) this.queue(scope, delta);
  }

  // How much this listener likes a song's artist and genre (0 = unknown)
  tasteScore(song: any): number {
    return (this.scores.artists[this.firstArtist(song.songSinger)] || 0) + (this.scores.genres[song.genre] || 0) / 2;
  }

  /** Genre scores (OnlineRowsService orders the genre rows by them). */
  genreScores(): Record<string, number> {
    return { ...this.scores.genres };
  }

  artistScores(): Record<string, number> {
    return { ...this.scores.artists };
  }

  /** The listener's favourite artists, best first: taste scores, then the account's most played artists and recent
   *  plays (server seeds); a guest's own recent plays on this browser. */
  topArtists(n = 5): string[] {
    const fromTaste = top(this.scores.artists, n, 1);
    const own = this.personalSongs();
    const fromSeeds = (this.seeds?.topArtists || []).map((a) => a.name);
    const recent = own.recent
      .filter((s) => typeof s.id !== 'number' && !String(s.id).startsWith('pod:') && !s.episode) // Marrow's own songs have made-up artists
      .map((s) => this.firstArtist(s.singer));
    const out: string[] = [];
    for (const a of [...fromTaste, ...fromSeeds, ...recent]) if (a && !out.some((o) => o.toLowerCase() === a.toLowerCase())) out.push(a);
    return out.slice(0, n);
  }

  /** The listener's own songs as cards: the account's (server seeds) when logged in, else this browser's history. */
  personalSongs(): PersonalSongs {
    const byId = new Map(this.storage.getSongsFromLS().map((s) => [String(s.id), s]));
    const scope = this.scope();
    if (scope?.startsWith('u') && this.seeds) {
      const card = (t: YtTrack) => this.trackCard(t, byId);
      const list = (ts: YtTrack[] | undefined) => (ts || []).map(card).filter((s): s is SongData => !!s);
      return { listenAgain: list(this.seeds.listenAgain), recent: list(this.seeds.recent), liked: list(this.seeds.liked) };
    }
    if (scope?.startsWith('u')) return { listenAgain: [], recent: [], liked: [] }; // not loaded (offline): nothing borrowed from other listeners
    const pick = (ids: unknown[]) =>
      ids
        .map((id) => byId.get(String(id)))
        .filter((s): s is StoredSong => !!s)
        .map(stored);
    return { listenAgain: [], recent: pick([...this.storage.getPlaysongData()].reverse().slice(0, 24)), liked: pick([...this.storage.getLikedsongData()].reverse().slice(0, 24)) };
  }

  /** A server track (backend key) back to a card: a catalog song, Marrow's own song or a website iTunes card. */
  private trackCard(t: YtTrack, byId: Map<string, StoredSong>): SongData | null {
    const key = String(t.videoId || '');
    if (key.startsWith('local:')) {
      const own = byId.get(key.slice(6));
      return own ? stored(own) : null; // Marrow's own song (numeric id)
    }
    if (key.startsWith('it:')) {
      const id = `itunes:${key.slice(3)}`;
      const known = byId.get(id);
      if (known) return stored(known);
      const singer = (t.artists || []).map((a) => a.name).join(', ');
      return { id, name: t.title, singer, image: t.thumbnails?.[0] || '', song: '', youtubeQuery: `${t.title} ${singer}`.trim(), duration: t.durationS || undefined };
    }
    if (!key || key.includes(':')) return null;
    const known = byId.get(`yt:${key}`);
    return known ? stored(known) : trackToSong(t);
  }

  // The row for onlineRows, or null while there isn't enough listening to go on
  tasteRow(): TasteRow | null {
    const artists = top(this.scores.artists, 3, 2);
    const genres = top(this.scores.genres, 1, 3);
    if (artists.length === 0 && genres.length === 0) return null;

    const load = async (): Promise<SongData[]> => {
      const lists = await Promise.all([
        ...artists.map((artist) =>
          this.online
            .searchSongs(artist, 12)
            // keep only songs really by that artist (made-up names in the local list find nothing)
            .then((songs) => songs.filter((s) => s.singer.toLowerCase().includes(artist.toLowerCase())))
            .catch(() => [] as SongData[])
        ),
        ...genres.map((genre) => this.online.searchSongs(`${genre} hits`, 10).catch(() => [] as SongData[])),
      ]);
      // Take turns between the lists so the row is a mix; skip songs already in the local library
      const owned = new Set(
        this.storage
          .getSongsFromLS()
          .filter((song) => typeof song.id === 'number')
          .map((song) => song.songName.trim().toLowerCase())
      );
      const mixed: SongData[] = [];
      for (let i = 0; mixed.length < 24 && lists.some((l) => l[i]); i++) {
        for (const list of lists) if (list[i] && !owned.has(list[i].name.trim().toLowerCase())) mixed.push(list[i]);
      }
      return mixed;
    };

    const because = [...artists, ...genres].slice(0, 2).join(' and ');
    return { title: 'Picked for your bones', note: `because you play ${because}`, load, skull: 'sunglasses-headphones' };
  }
}

/** Sum two delta sets keeping negatives (a skip waits as −1.5 until sent). */
function addSigned(target: Scores, delta: Scores): Scores {
  for (const kind of ['artists', 'genres'] as const)
    for (const [name, d] of Object.entries(delta[kind])) target[kind][name] = round((target[kind][name] || 0) + d);
  return target;
}

const negate = (m: Record<string, number>) => Object.fromEntries(Object.entries(m).map(([k, v]) => [k, -v]));
const nonZero = (d: Scores): Scores => ({
  artists: Object.fromEntries(Object.entries(d.artists).filter(([, v]) => v !== 0)),
  genres: Object.fromEntries(Object.entries(d.genres).filter(([, v]) => v !== 0)),
});

/** One request: at most 60 names per kind, each step within ±10 (the server's limits). */
function clip(d: Scores): Scores {
  const one = (m: Record<string, number>) =>
    Object.fromEntries(
      Object.entries(m)
        .filter(([, v]) => v !== 0)
        .sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))
        .slice(0, 60)
        .map(([k, v]) => [k, Math.max(-MAX_DELTA, Math.min(MAX_DELTA, v))]),
    );
  return { artists: one(d.artists), genres: one(d.genres) };
}
