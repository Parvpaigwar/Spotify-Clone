// Everything in "Your Library" as one list (sidebar + the full Your Library page): Liked Songs, the
// listener's playlists (server), and saved artists / albums / catalog playlists / podcast episodes (server,
// library/saved). Filters (chips + text) and sorting (Recents / Alphabetical / Creator) live here so both places
// agree. "Recents" = when you last opened it on this device (localStorage marrowLibRecentLS), else when saved.
import { Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import { AccountService } from '../core/account.service';
import { SavedItem, bestThumb } from '../core/ytmusic';
import { playlistCover } from '../core/skulls';
import { LibraryActionsService } from './library-actions.service';
import { MIXES } from './mixes.service';
import { View, ViewService } from './view.service';
import { BlendService } from './blend/blend.service';
import { DownloadsService, formatBytes } from '../playback/downloads/downloads.service';
import { LocalMusicService } from './local-music/local-music.service';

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
  private readonly blends = inject(BlendService);
  private readonly downloads = inject(DownloadsService);
  private readonly localMusic = inject(LocalMusicService);

  readonly filter = signal<LibraryFilter>(null);
  readonly query = signal('');
  readonly sort = signal<LibrarySort>(this.readSort());
  private readonly recent = signal<Record<string, number>>(readRecent());

  constructor() {
    // Remember what was opened (for "Recents")
    effect(() => {
      const v = this.views.current();
      if (!v || !['mix', 'local-playlist', 'artist', 'album', 'playlist', 'blend'].includes(v.kind)) return;
      untracked(() => this.touch(`${v.kind}:${v.id}`));
    });
    // Back in the app / tab: collaborative playlists may have changed on a friend's phone (at most every 30 s)
    let lastFocus = 0;
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible' || !this.account.user() || Date.now() - lastFocus < 30000) return;
      lastFocus = Date.now();
      this.actions.refreshPlaylists();
    });
    // Per-user data after login / logout
    let first = true;
    effect(() => {
      this.account.changes();
      this.account.reconnects(); // back online: playlists / saved items that didn't load offline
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
    // Only what is the listener's own (user decision 2026-11-28): Liked Songs, their playlists, what they saved.
    // Marrow's made-for-you mixes live on Home (quick links), not here; Your Episodes shows once something is saved.
    const liked = MIXES.find((m) => m.id === 'liked')!;
    add({ key: 'mix:liked', type: 'playlist', title: liked.title, meta: `Playlist • ${this.actions.likedIds().size} songs`, creator: me, image: liked.image, coverClass: liked.coverClass, round: false, pinned: true, view: { kind: 'mix', id: 'liked', title: liked.title } });
    // Downloads (playback/downloads/): songs stored on this device, pinned under Liked Songs (the website: the page
    // explains that downloads live in the app)
    const dl = this.downloads;
    const n = dl.count();
    add({ key: 'downloads:all', type: 'playlist', title: 'Downloads', meta: dl.available ? (n ? `Offline • ${n} ${n === 1 ? 'song' : 'songs'} • ${formatBytes(dl.totalBytes())}` : 'Offline • songs on this device') : 'Offline • in the app', creator: me, image: '/theme/pins/vinyl-skull.webp', coverClass: 'cover--pin', round: false, pinned: true, view: { kind: 'downloads', id: 'all', title: 'Downloads' } });
    // On this phone (browse/local-music/): the phone's own audio files (website: files picked this visit)
    const lm = this.localMusic;
    const ln = lm.count();
    add({ key: 'local-music:all', type: 'playlist', title: lm.title, meta: ln ? `Your files • ${ln} ${ln === 1 ? 'song' : 'songs'}` : lm.native ? 'Your files • songs saved on this phone' : 'Your files • play music from this device', creator: me, image: '/theme/pins/real-headphones.webp', coverClass: 'cover--pin', round: false, pinned: true, view: { kind: 'local-music', id: 'all', title: lm.title } });
    for (const pl of this.actions.playlists()) {
      // collaborative playlists (own or someone else's): "Collaborative • <owner>"
      const by = pl.isOwner === false ? pl.owner?.displayName || pl.owner?.username || '' : me;
      const kind = pl.collaborative ? 'Collaborative' : 'Playlist';
      add({ key: `local-playlist:${pl.id}`, type: 'playlist', title: pl.title, meta: `${kind} • ${by} • ${pl.count} ${pl.count === 1 ? 'song' : 'songs'}`, creator: by, ...playlistCover(pl), round: false, pinned: false, view: { kind: 'local-playlist', id: pl.id, title: pl.title } });
    }
    // Bone Blends the listener is in (browse/blend/): cover = the members' pictures
    const covers = this.blends.covers();
    for (const b of this.blends.blends()) {
      const n = b.members.length;
      const image = covers[BlendService.key(b.members)] || this.blends.cover(b.members);
      add({ key: `blend:${b.id}`, type: 'playlist', title: b.title, meta: `Bone Blend • ${n} ${n === 1 ? 'member' : 'members'}`, creator: b.members[0]?.displayName || me, image, coverClass: 'cover--photo', round: false, pinned: false, view: { kind: 'blend', id: b.id, title: b.title } });
    }
    const episodes = MIXES.find((m) => m.id === 'episodes')!;
    const savedEpisodes = this.actions.saved().filter((s) => s.kind === 'episode').length;
    if (savedEpisodes) add({ key: 'mix:episodes', type: 'podcast', title: episodes.title, meta: `Episodes • ${savedEpisodes} saved`, creator: me, image: episodes.image, coverClass: episodes.coverClass, round: false, pinned: false, view: { kind: 'mix', id: 'episodes', title: episodes.title } });
    for (const s of this.actions.saved()) if (s.kind !== 'episode') add(this.fromSaved(s)); // episodes: via Your Episodes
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
      if (a.pinned) return a.order - b.order; // Liked Songs, then Downloads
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
