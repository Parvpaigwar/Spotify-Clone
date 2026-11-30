import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { SongData } from '../../core/models';
import { LocalPlaylist, YtMusicApi, backendKey } from '../../core/ytmusic';
import { AccountService } from '../../core/account.service';
import { ToastService } from '../../ui/toast.service';
import { LibraryActionsService } from '../library-actions.service';
import { View, ViewService } from '../view.service';
import { TrackListComponent, TrackMove } from '../track-list.component';
import { MixId, MixesService, mixInfo } from '../mixes.service';
import { CoverPickerComponent } from '../cover-picker.component';
import { playlistCover } from '../../core/skulls';
import { NavStackService } from '../../core/nav-stack.service';

/** "1 hr 12 min" / "34 min 10 sec" */
export const totalTime = (seconds: number): string => {
  if (!seconds) return '';
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  return h ? `${h} hr ${m} min` : `${m} min ${Math.floor(seconds % 60)} sec`;
};

/** Case- and accent-insensitive text for the playlist search (NFD drops Latin accents; Devanagari stays as typed). */
const fold = (s: string) => (s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').normalize('NFC').toLowerCase();

const moved = <T,>(list: T[], { from, to }: TrackMove): T[] => {
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
};

// One playlist page for every list of songs the listener owns or Marrow builds for them:
//  - the built-in mixes (view kind 'mix', id = MixId; contents in mixes.service.ts, order in preferences)
//  - the listener's own playlists on Marrow's server (kind 'local-playlist'; order / name saved on the server)
// Header (cover, title, description, songs + total time, Play / Shuffle / ⋯) and a song list that can be dragged
// into a new order (track-list.component.ts).
@Component({
  selector: 'div[app-playlist-page]',
  host: { class: 'pl-page', '(document:keydown)': 'findKey($event)' },
  imports: [TrackListComponent, CoverPickerComponent],
  templateUrl: './playlist-page.component.html',
})
export class PlaylistPageComponent {
  readonly view = input.required<View>();

  protected readonly views = inject(ViewService);
  protected readonly actions = inject(LibraryActionsService);
  private readonly mixes = inject(MixesService);
  private readonly api = inject(YtMusicApi);
  private readonly account = inject(AccountService);
  private readonly toast = inject(ToastService);

  protected readonly songs = signal<SongData[]>([]);
  protected readonly local = signal<LocalPlaylist | null>(null);
  protected readonly loading = signal(true);
  protected readonly error = signal<string | null>(null);
  protected readonly custom = signal(false); // a mix in the listener's own order

  protected readonly mix = computed(() => (this.view().kind === 'mix' ? mixInfo(this.view().id) ?? null : null));
  protected readonly title = computed(() => this.mix()?.title ?? this.local()?.title ?? this.view().title ?? 'Playlist');
  // own playlists: the chosen cover (skull or upload) → the first song's thumbnail → a skull (core/skulls.ts)
  private readonly localCover = computed(() => {
    const pl = this.local();
    return pl ? playlistCover(pl) : { image: '/theme/pins/vinyl-hands.webp', coverClass: 'cover--pin' };
  });
  protected readonly cover = computed(() => this.mix()?.image ?? this.localCover().image);
  protected readonly coverClass = computed(() => this.mix()?.coverClass ?? this.localCover().coverClass);
  protected readonly pickingCover = signal(false);
  protected readonly owner = computed(() => (this.mix() ? 'Marrow' : this.account.user()?.username || 'You'));
  protected readonly total = computed(() => {
    const list = this.songs();
    const known = list.filter((s) => s.duration);
    const sum = known.reduce((t, s) => t + (s.duration || 0), 0);
    return sum ? `${known.length < list.length ? 'about ' : ''}${totalTime(sum)}` : '';
  });
  // ---------- search in this playlist ----------
  protected readonly searchOpen = signal(false);
  protected readonly query = signal('');
  protected readonly filtering = computed(() => !!fold(this.query()).trim());
  /** Positions (in the full list) of the songs that match, in list order. */
  private readonly matches = computed(() => {
    const words = fold(this.query()).split(/\s+/).filter(Boolean);
    return this.songs()
      .map((s, i) => ({ s, i, text: fold(`${s.name} ${s.singer} ${(s.artists || []).map((a: any) => a.name).join(' ')} ${s.album?.name || ''}`) }))
      .filter((x) => words.every((w) => x.text.includes(w)))
      .map((x) => x.i);
  });
  protected readonly shown = computed(() => (this.filtering() ? this.matches().map((i) => this.songs()[i]) : this.songs()));
  protected readonly numbers = computed(() => this.matches().map((i) => i + 1));

  protected openSearch(): void {
    this.searchOpen.set(true);
    setTimeout(() => document.querySelector<HTMLInputElement>('.pl-search input')?.focus());
  }

  protected closeSearch(): void {
    this.query.set('');
    this.searchOpen.set(false);
  }

  /** Ctrl / Cmd + F on a playlist page: the playlist's own search box. */
  protected findKey(event: KeyboardEvent): void {
    if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'f' && this.songs().length) {
      event.preventDefault();
      this.openSearch();
    }
  }

  /** A click in a filtered list plays that song with the whole playlist as the queue. */
  protected playShown(index: number): void {
    this.playFrom(this.filtering() ? this.matches()[index] : index);
  }

  protected readonly unit = computed(() => (this.mix()?.id === 'episodes' ? 'episode' : 'song'));
  protected readonly removable = computed(() => !this.mix() || !!this.mix()!.removeLabel);
  protected readonly removeLabel = computed(() => this.mix()?.removeLabel || 'Remove from this playlist');
  protected readonly refreshable = computed(() => !!this.mix() && this.mix()!.refresh !== 'never');

  // header ⋯ menu, rename, delete
  protected readonly menuOpen = signal(false);
  private readonly navMenu = inject(NavStackService).overlay('menu', () => this.menuOpen(), () => this.menuOpen.set(false)); // Back closes it
  protected readonly renaming = signal(false);
  protected readonly newName = signal('');
  protected readonly confirmDelete = signal(false);

  private token = 0;

  constructor() {
    effect(() => {
      const v = this.view();
      untracked(() => this.load(v));
    });
    // Liked Songs follows every heart (here, in the player bar, anywhere)
    let likedSeen = false;
    effect(() => {
      this.actions.likedIds();
      if (likedSeen && untracked(this.mix)?.id === 'liked') untracked(() => this.load(this.view(), false));
      likedSeen = true;
    });
    // Saved episodes changed
    let savedSeen = false;
    effect(() => {
      this.actions.savedVersion();
      if (savedSeen && untracked(this.mix)?.id === 'episodes') untracked(() => this.load(this.view(), false));
      savedSeen = true;
    });
    // Songs saved into the playlist that's open right now (e.g. "Save" in Now Playing)
    effect(() => {
      const added = this.actions.lastAdded();
      const pl = untracked(this.local);
      if (added && pl && added.id === pl.id) untracked(() => this.load(this.view(), false));
    });
  }

  private async load(v: View, spinner = true, fresh = false): Promise<void> {
    const token = ++this.token;
    this.error.set(null);
    this.menuOpen.set(false);
    this.renaming.set(false);
    this.confirmDelete.set(false);
    this.pickingCover.set(false);
    if (spinner) {
      this.loading.set(true);
      this.songs.set([]);
      this.local.set(null);
      this.closeSearch();
    }
    try {
      let songs: SongData[];
      if (v.kind === 'mix') {
        songs = await this.mixes.load(v.id as MixId, fresh);
        if (token !== this.token) return;
        this.custom.set(!!this.mixes.savedOrder(String(v.id))?.length);
      } else {
        const pl = await this.api.localPlaylist(Number(v.id));
        if (token !== this.token) return;
        this.local.set(pl);
        songs = this.mixes.withDurations((pl.tracks || []).map((t) => this.mixes.serverTrackToSong(t)));
      }
      this.songs.set(songs);
      // lengths of Marrow's own songs, read once from the files
      this.mixes.probeDurations(songs, (id, seconds) => {
        if (token === this.token) this.songs.update((list) => list.map((s) => (String(s.id) === id ? { ...s, duration: seconds } : s)));
      });
    } catch (e) {
      if (token === this.token) this.error.set(e?.code === 'OFFLINE' ? "Marrow's server isn't reachable right now." : e?.message || 'Something went wrong');
    } finally {
      if (token === this.token) this.loading.set(false);
    }
  }

  protected reload(): void {
    this.load(this.view());
  }

  // ---------- playing ----------
  protected playFrom(index: number, shuffle = false): void {
    const list = this.songs();
    if (!list.length) return;
    this.actions.playAll(list, index, `Playlist · ${this.title()}`, shuffle);
  }

  // ---------- order ----------
  protected async reorder(move: TrackMove): Promise<void> {
    const before = this.songs();
    const next = moved(before, move);
    this.songs.set(next);
    const mix = this.mix();
    if (mix) {
      this.mixes.saveOrder(mix.id, next.map((s) => String(s.id)));
      this.custom.set(true);
      return;
    }
    const pl = this.local();
    if (!pl) return;
    try {
      const r = await this.api.reorderPlaylist(pl.id, next.map(backendKey));
      if (r?.id === pl.id) this.local.set({ ...pl, ...r });
      this.syncSidebar(r);
    } catch {
      this.songs.set(before);
      this.toast.showToast('serverDown');
    }
  }

  protected resetOrder(): void {
    const mix = this.mix();
    this.menuOpen.set(false);
    if (!mix) return;
    this.mixes.saveOrder(mix.id, null);
    this.custom.set(false);
    this.load(this.view(), false);
  }

  protected refreshMix(): void {
    this.menuOpen.set(false);
    this.load(this.view(), true, true);
  }

  // ---------- remove ----------
  protected async removeSong(song: SongData): Promise<void> {
    const mix = this.mix();
    const id = String(song.id);
    if (mix?.id === 'liked') return this.actions.toggleLike(song); // the likedIds effect reloads
    if (mix?.id === 'episodes') {
      await this.actions.toggleSaved(this.actions.episodeItem(song));
      return;
    }
    if (mix) {
      this.mixes.hide(mix.id, id);
      this.songs.update((list) => list.filter((s) => String(s.id) !== id));
      return;
    }
    const pl = this.local();
    if (!pl) return;
    const before = this.songs();
    this.songs.set(before.filter((s) => String(s.id) !== id));
    try {
      const r = await this.api.removeFromPlaylist(pl.id, backendKey(song));
      this.local.set(r);
      this.syncSidebar(r);
    } catch {
      this.songs.set(before);
      this.toast.showToast('serverDown');
    }
  }

  // ---------- header menu ----------
  protected toggleMenu(event: Event): void {
    event.stopPropagation();
    this.menuOpen.update((o) => !o);
    this.confirmDelete.set(false);
  }

  protected saveAll(event: Event): void {
    this.menuOpen.set(false);
    if (this.songs().length) this.actions.openPicker(event, this.songs());
  }

  protected startRename(): void {
    this.menuOpen.set(false);
    this.newName.set(this.local()?.title || '');
    this.renaming.set(true);
    setTimeout(() => document.querySelector<HTMLInputElement>('.pl-rename input')?.select());
  }

  protected async rename(): Promise<void> {
    const pl = this.local();
    const title = this.newName().trim();
    this.renaming.set(false);
    if (!pl || !title || title === pl.title) return;
    this.local.set({ ...pl, title });
    try {
      const r = await this.api.renamePlaylist(pl.id, title);
      this.local.set({ ...pl, ...r, tracks: pl.tracks });
      this.syncSidebar({ ...r, title });
    } catch {
      this.local.set(pl);
      this.toast.showToast('serverDown');
    }
  }

  /** Cover picker → Save: show it at once, store it on the server, put it back if that fails. */
  protected async setCover(image: string): Promise<void> {
    this.pickingCover.set(false);
    const pl = this.local();
    if (!pl || image === pl.image) return;
    this.local.set({ ...pl, image });
    try {
      const r = await this.api.setPlaylistImage(pl.id, image);
      if (this.local()?.id === pl.id) this.local.set({ ...this.local()!, image: r.image ?? image });
      this.syncSidebar({ ...r, image: r.image ?? image });
    } catch (e: any) {
      if (this.local()?.id === pl.id) this.local.set({ ...this.local()!, image: pl.image });
      this.toast.showToast(e?.status === 413 || e?.code === 'PAYLOAD_TOO_LARGE' ? 'error' : 'serverDown');
    }
  }

  protected async deletePlaylist(): Promise<void> {
    const pl = this.local();
    if (!pl) return;
    try {
      await this.api.deletePlaylist(pl.id);
    } catch {
      return this.toast.showToast('serverDown');
    }
    this.actions.refreshPlaylists();
    this.views.back();
  }

  /** The sidebar's copy of this playlist (title, count, cover) from the server's answer. */
  private syncSidebar(r: Partial<LocalPlaylist> | null): void {
    const id = this.local()?.id;
    if (!r || id === undefined) return;
    const count = r.tracks ? r.tracks.length : r.count;
    this.actions.playlists.update((list) =>
      list.map((p) => (p.id === id ? { ...p, title: r.title ?? p.title, count: count ?? p.count, thumbnail: r.thumbnail ?? p.thumbnail, image: r.image ?? p.image } : p)),
    );
  }

  protected closeMenus(): void {
    this.menuOpen.set(false);
    this.confirmDelete.set(false);
  }
}
