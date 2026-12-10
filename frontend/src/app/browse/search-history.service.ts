import { Injectable, effect, inject, signal, untracked } from '@angular/core';
import { AccountService } from '../core/account.service';
import { SongData } from '../core/models';
import { imageUrl } from '../core/media';
import { SearchRecentJson, YtCollection, YtMusicApi, bestThumb } from '../core/ytmusic';

// The search page's history (2026-11-30, SimpMusic-style search screen), PER USER:
//  - recent query texts (what the listener submitted: Enter, a suggestion, a history row), newest first, deduped;
//  - recent opened items: songs played / artists, albums, playlists opened from the search page ("Recent searches"
//    thumbnails). Songs keep their small playable record so a tap plays them again.
// Logged in → Marrow's server (`search/history`, `search/recent`; table `SearchHistory` + `SearchRecentItem`).
// Logged out / guest → this browser only (localStorage `marrowSearchLS`). Logging in / out switches the lists.
// Both modes record (the website searches iTunes, the app the catalog; only the query / item is stored).

export type RecentItem = SearchRecentJson;

const LS = 'marrowSearchLS';
const MAX_QUERIES = 20;
const MAX_ITEMS = 20;

const sameQuery = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const sameItem = (a: RecentItem, kind: string, id: string) => a.kind === kind && a.id === id;

/** The fields a song needs to be played again (StorageService.saveSong + PlaySongService). Kept small (< 4 KB). */
function songRecord(s: SongData): Record<string, any> {
  const cut = (v: any, n = 300) => (typeof v === 'string' ? v.slice(0, n) : v);
  const rec: Record<string, any> = {
    id: s.id, name: cut(s.name), singer: cut(s.singer), image: cut(s.image, 600), song: cut(s.song, 1200),
  };
  for (const k of ['youtubeQuery', 'genre', 'mood', 'duration', 'videoId'] as const) if (s[k] != null) rec[k] = cut(s[k]);
  if (Array.isArray(s['artists'])) rec['artists'] = s['artists'].slice(0, 4).map((a: any) => ({ name: cut(a?.name, 120), browseId: a?.browseId ?? null }));
  if (s['album']) rec['album'] = typeof s['album'] === 'object' ? { name: cut(s['album'].name, 120), browseId: s['album'].browseId ?? null } : cut(s['album'], 120);
  return JSON.stringify(rec).length > 3900 ? { id: s.id, name: cut(s.name, 120), singer: cut(s.singer, 120), image: cut(s.image, 600), song: cut(s.song, 1200), videoId: s['videoId'] } : rec;
}

@Injectable({ providedIn: 'root' })
export class SearchHistoryService {
  private readonly account = inject(AccountService);
  private readonly api = inject(YtMusicApi);

  readonly queries = signal<string[]>([]);
  readonly items = signal<RecentItem[]>([]);
  /** Whose lists are shown: a user id, or null = this browser (logged out / guest). */
  private owner: number | null | undefined = undefined;
  private loadSeq = 0;
  /** The last server load failed (offline). */
  private failed = false;

  constructor() {
    // back online: lists that couldn't load offline load now
    let seenReconnects = this.account.reconnects();
    effect(() => {
      const n = this.account.reconnects();
      if (n === seenReconnects) return;
      seenReconnects = n;
      untracked(() => this.failed && this.refresh());
    });
    effect(() => {
      const uid = this.account.user()?.id ?? null;
      const waiting = !uid && this.account.hasSession(); // a saved login still loading: don't flash local lists
      this.account.changes();
      untracked(() => !waiting && this.load(uid));
    });
  }

  private get server(): boolean {
    return this.owner != null;
  }

  private load(uid: number | null): void {
    const seq = ++this.loadSeq;
    this.owner = uid;
    if (uid == null) {
      const saved = readLocal();
      this.queries.set(saved.queries);
      this.items.set(saved.items);
      return;
    }
    this.queries.set([]);
    this.items.set([]);
    this.failed = false;
    this.api
      .searchHistory()
      .then((r) => {
        if (seq !== this.loadSeq) return;
        this.queries.set((r?.history || []).slice(0, MAX_QUERIES));
        this.items.set((r?.items || []).slice(0, MAX_ITEMS));
      })
      .catch((e) => {
        if (seq === this.loadSeq) this.failed = true;
        console.warn('[search] history did not load:', e?.message || e);
      });
  }

  /** Reload (the page opens: another device may have searched meanwhile). */
  refresh(): void {
    if (this.owner !== undefined) this.load(this.owner);
  }

  addQuery(raw: string): void {
    const q = raw.trim().slice(0, 255);
    if (!q) return;
    this.queries.update((list) => [q, ...list.filter((x) => !sameQuery(x, q))].slice(0, MAX_QUERIES));
    if (this.server) this.api.recordSearch(q).catch(() => {});
    else this.saveLocal();
  }

  removeQuery(q: string): void {
    this.queries.update((list) => list.filter((x) => !sameQuery(x, q)));
    if (this.server) this.api.deleteSearchQuery(q).catch(() => {});
    else this.saveLocal();
  }

  /** "Clear all": the queries and the recent items. */
  clearAll(): void {
    this.queries.set([]);
    this.items.set([]);
    if (this.server) this.api.clearSearchHistory().catch(() => {});
    else this.saveLocal();
  }

  addSong(s: SongData): void {
    if (!s?.id || !s.name) return;
    this.addItem({ kind: 'song', id: String(s.id), title: s.name, subtitle: s.singer || '', thumbnail: imageUrl(s.image) || '', data: songRecord(s) });
  }

  addCollection(c: YtCollection): void {
    if (!c?.browseId || !c.title) return;
    this.addItem({ kind: c.kind, id: c.browseId, title: c.title, subtitle: c.subtitle || '', thumbnail: bestThumb(c.thumbnails, 226) || '' });
  }

  private addItem(item: RecentItem): void {
    if (item.thumbnail.startsWith('data:')) item = { ...item, thumbnail: '' };
    item = { ...item, at: new Date().toISOString() };
    this.items.update((list) => [item, ...list.filter((x) => !sameItem(x, item.kind, item.id))].slice(0, MAX_ITEMS));
    if (this.server) {
      const { at: _at, ...body } = item;
      this.api.recordRecentItem(body).catch(() => {});
    } else this.saveLocal();
  }

  removeItem(item: RecentItem): void {
    this.items.update((list) => list.filter((x) => !sameItem(x, item.kind, item.id)));
    if (this.server) this.api.deleteRecentItem(item.kind, item.id).catch(() => {});
    else this.saveLocal();
  }

  private saveLocal(): void {
    try {
      localStorage.setItem(LS, JSON.stringify({ queries: this.queries(), items: this.items() }));
    } catch {
      // storage full / blocked: the lists live for this visit only
    }
  }
}

function readLocal(): { queries: string[]; items: RecentItem[] } {
  try {
    const v = JSON.parse(localStorage.getItem(LS) || '{}');
    return {
      queries: Array.isArray(v.queries) ? v.queries.filter((q: any) => typeof q === 'string').slice(0, MAX_QUERIES) : [],
      items: Array.isArray(v.items) ? v.items.filter((i: any) => i && i.kind && i.id && i.title).slice(0, MAX_ITEMS) : [],
    };
  } catch {
    return { queries: [], items: [] };
  }
}
