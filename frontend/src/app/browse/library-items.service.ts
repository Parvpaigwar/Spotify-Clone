// Everything in "Your Library" as one list (sidebar + the full Your Library page): Marrow's built-in mixes, the
// listener's playlists (server), and saved artists / albums / catalog playlists / podcast episodes (server,
// library/saved). Filters (chips + text) and sorting (Recents / Alphabetical / Creator) live here so both places
// agree. "Recents" = when you last opened it on this device (localStorage marrowLibRecentLS), else when saved.
import { Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import { AccountService } from '../core/account.service';
import { SavedItem, bestThumb } from '../core/ytmusic';
import { LibraryActionsService } from './library-actions.service';
import { MIXES } from './mixes.service';
import { View, ViewService } from './view.service';

export type LibraryFilter = 'playlists' | 'artists' | 'albums' | 'podcasts' | null;
export type LibrarySort = 'recents' | 'alpha' | 'creator';

export interface LibraryItem {
  key: string; // "mix:liked", "local-playlist:3", "artist:UC…"
  type: 'playlist' | 'artist' | 'album' | 'podcast';
  title: string;
  meta: string;
  creator: string;
  image: string;
  coverClass: string; // cover--pin / cover--boombox / … ('' for real artwork)
  round: boolean;
  pinned: boolean; // Liked Songs stays on top, like the original sidebar
  view: View;
  order: number; // original position
}

const RECENT_KEY = 'marrowLibRecentLS';
const SORT_KEY = 'marrowLibSortLS';
const readRecent = (): Record<string, number> => {
  try {
    return JSON.parse(localStorage.getItem(RECENT_KEY)) || {};
  } catch {
    return {};
  }
};

export const SORTS: { id: LibrarySort; label: string }[] = [
  { id: 'recents', label: 'Recents' },
  { id: 'alpha', label: 'Alphabetical' },
  { id: 'creator', label: 'Creator' },
];

@Injectable({ providedIn: 'root' })
export class LibraryItemsService {
  private readonly actions = inject(LibraryActionsService);
  private readonly views = inject(ViewService);
  private readonly account = inject(AccountService);

  readonly filter = signal<LibraryFilter>(null);
  readonly query = signal('');
  readonly sort = signal<LibrarySort>(this.readSort());
  private readonly recent = signal<Record<string, number>>(readRecent());

  constructor() {
    // Remember what was opened (for "Recents")
    effect(() => {
      const v = this.views.current();
      if (!v || !['mix', 'local-playlist', 'artist', 'album', 'playlist'].includes(v.kind)) return;
      untracked(() => this.touch(`${v.kind}:${v.id}`));
    });
    // Per-user data after login / logout
    let first = true;
    effect(() => {
      this.account.changes();
      if (first) return void (first = false); // LibraryActionsService loaded them already
      untracked(() => {
        this.actions.refreshPlaylists();
        this.actions.refreshSaved();
      });
    });
  }

  private readSort(): LibrarySort {
    try {
      const s = localStorage.getItem(SORT_KEY) as LibrarySort;
      return SORTS.some((x) => x.id === s) ? s : 'recents';
    } catch {
      return 'recents';
    }
  }

  nextSort(): void {
    const i = SORTS.findIndex((s) => s.id === this.sort());
    const next = SORTS[(i + 1) % SORTS.length].id;
    this.sort.set(next);
    try {
      localStorage.setItem(SORT_KEY, next);
    } catch {}
  }

  readonly sortLabel = computed(() => SORTS.find((s) => s.id === this.sort())!.label);

  touch(key: string): void {
    const next = { ...this.recent(), [key]: Date.now() };
    this.recent.set(next);
    try {
      localStorage.setItem(RECENT_KEY, JSON.stringify(next));
    } catch {}
  }

  /** Every item, unfiltered, in its original order. */
  readonly all = computed<LibraryItem[]>(() => {
    const me = this.account.user()?.username || 'You';
    const items: LibraryItem[] = [];
    const add = (i: Omit<LibraryItem, 'order'>) => items.push({ ...i, order: items.length });
    for (const m of MIXES) {
      if (m.id === 'episodes') continue; // listed with the podcasts below
      add({ key: `mix:${m.id}`, type: 'playlist', title: m.title, meta: m.id === 'liked' ? `Playlist • ${this.actions.likedIds().size} songs` : 'Playlist • Marrow', creator: 'Marrow', image: m.image, coverClass: m.coverClass, round: false, pinned: m.id === 'liked', view: { kind: 'mix', id: m.id, title: m.title } });
    }
    for (const pl of this.actions.playlists()) {
      add({ key: `local-playlist:${pl.id}`, type: 'playlist', title: pl.title, meta: `Playlist • ${me} • ${pl.count} ${pl.count === 1 ? 'song' : 'songs'}`, creator: me, image: pl.thumbnail || '/theme/pins/vinyl-hands.webp', coverClass: pl.thumbnail ? '' : 'cover--pin', round: false, pinned: false, view: { kind: 'local-playlist', id: pl.id, title: pl.title } });
    }
    const episodes = MIXES.find((m) => m.id === 'episodes')!;
    const savedEpisodes = this.actions.saved().filter((s) => s.kind === 'episode').length;
    add({ key: 'mix:episodes', type: 'podcast', title: episodes.title, meta: `Episodes • ${savedEpisodes} saved`, creator: 'Marrow', image: episodes.image, coverClass: episodes.coverClass, round: false, pinned: false, view: { kind: 'mix', id: 'episodes', title: episodes.title } });
    for (const s of this.actions.saved()) add(this.fromSaved(s));
    return items;
  });

  private fromSaved(s: SavedItem): Omit<LibraryItem, 'order'> {
    const image = bestThumb(s.thumbnails || [], 226) || '/theme/pins/vinyl-skull.webp';
    const coverClass = s.thumbnails?.length ? '' : 'cover--pin';
    switch (s.kind) {
      case 'artist':
        return { key: `artist:${s.id}`, type: 'artist', title: s.title, meta: 'Artist', creator: s.title, image, coverClass, round: true, pinned: false, view: { kind: 'artist', id: s.id, title: s.title } };
      case 'album':
        return { key: `album:${s.id}`, type: 'album', title: s.title, meta: ['Album', s.subtitle].filter(Boolean).join(' • '), creator: s.subtitle || '', image, coverClass, round: false, pinned: false, view: { kind: 'album', id: s.id, title: s.title } };
      case 'playlist':
        return { key: `playlist:${s.id}`, type: 'playlist', title: s.title, meta: ['Playlist', s.subtitle].filter(Boolean).join(' • '), creator: s.subtitle || '', image, coverClass, round: false, pinned: false, view: { kind: 'playlist', id: s.id, title: s.title } };
      default: // a podcast episode: opens Your Episodes
        return { key: `episode:${s.id}`, type: 'podcast', title: s.title, meta: ['Episode', s.subtitle].filter(Boolean).join(' • '), creator: s.subtitle || '', image, coverClass, round: false, pinned: false, view: { kind: 'mix', id: 'episodes', title: 'Your Episodes' } };
    }
  }

  /** What the sidebar / library page shows: filtered by chip + text, then sorted. */
  readonly shown = computed<LibraryItem[]>(() => {
    const f = this.filter();
    const q = this.query().trim().toLowerCase();
    const wanted = f ? ({ playlists: 'playlist', artists: 'artist', albums: 'album', podcasts: 'podcast' } as const)[f] : null;
    const list = this.all().filter((i) => (!wanted || i.type === wanted) && (!q || `${i.title} ${i.meta}`.toLowerCase().includes(q)));
    const recent = this.recent();
    const saved = new Map(this.actions.saved().map((s) => [`${s.kind}:${s.id}`, Date.parse(s.savedAt) || 0]));
    const when = (i: LibraryItem) => recent[i.key] || saved.get(i.key) || 0;
    const by = this.sort();
    return [...list].sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      if (by === 'alpha') return a.title.localeCompare(b.title, undefined, { sensitivity: 'base' });
      if (by === 'creator') return a.creator.localeCompare(b.creator, undefined, { sensitivity: 'base' }) || a.title.localeCompare(b.title);
      return when(b) - when(a) || a.order - b.order;
    });
  });

  isOpen(item: LibraryItem): boolean {
    const v = this.views.current();
    return !!v && `${v.kind}:${v.id}` === item.key;
  }
}
