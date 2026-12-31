import { Component, DestroyRef, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { SongData } from '../../core/models';
import { LocalPlaylist, YtMusicApi, backendKey } from '../../core/ytmusic';
import { AccountService } from '../../core/account.service';
import { ToastService } from '../../ui/toast.service';
import { LibraryActionsService } from '../library-actions.service';
import { View, ViewService } from '../view.service';
import { TrackListComponent, TrackMove } from '../track-list.component';
import { MixId, MixesService, mixInfo } from '../mixes.service';
import { CoverPickerComponent } from '../cover-picker.component';
import { coverClassFor, playlistCover, skullFor } from '../../core/skulls';
import { SharedPlaylist, ShareService } from '../share/share.service';
import { NavStackService } from '../../core/nav-stack.service';
import { DownloadAllComponent } from '../../playback/downloads/download-all.component';
import { CollabSheetComponent } from '../collab/collab-sheet.component';
import { PersonFaceComponent } from '../../ui/person-face.component';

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
//  - a playlist someone shared by link (kind 'shared-playlist', id = share token; read-only, "Save to your library")
// Header (cover, title, description, songs + total time, Play / Shuffle / ⋯) and a song list that can be dragged
// into a new order (track-list.component.ts).
@Component({
  selector: 'div[app-playlist-page]',
  host: { class: 'pl-page', '(document:keydown)': 'findKey($event)' },
  imports: [TrackListComponent, CoverPickerComponent, DownloadAllComponent, CollabSheetComponent, PersonFaceComponent],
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
  private readonly share = inject(ShareService);

  protected readonly songs = signal<SongData[]>([]);
  protected readonly local = signal<LocalPlaylist | null>(null);
  protected readonly loading = signal(true);
  protected readonly error = signal<string | null>(null);
  protected readonly custom = signal(false); // a mix in the listener's own order
  protected readonly shared = signal<SharedPlaylist | null>(null); // a playlist opened from a share link

  protected readonly mix = computed(() => (this.view().kind === 'mix' ? mixInfo(this.view().id) ?? null : null));
  protected readonly title = computed(() => this.mix()?.title ?? this.local()?.title ?? this.shared()?.title ?? this.view().title ?? 'Playlist');
  // own playlists: the chosen cover (skull or upload) → the first song's thumbnail → a skull (core/skulls.ts)
  private readonly localCover = computed(() => {
    const sh = this.shared();
    if (sh) {
      const image = sh.image || sh.thumbnail || skullFor(sh.token);
      return { image, coverClass: coverClassFor(image) };
    }
    const pl = this.local();
    return pl ? playlistCover(pl) : { image: '/theme/pins/vinyl-hands.webp', coverClass: 'cover--pin' };
  });
  protected readonly cover = computed(() => this.mix()?.image ?? this.localCover().image);
  protected readonly coverClass = computed(() => this.mix()?.coverClass ?? this.localCover().coverClass);
  protected readonly pickingCover = signal(false);
  protected readonly owner = computed(() => (this.mix() ? 'Marrow' : this.shared()?.owner.displayName || (this.local()?.isOwner === false ? this.local()?.owner?.displayName : null) || this.account.user()?.username || 'You'));
  // ---------- collaborative playlists (browse/collab/) ----------
  /** Owner first, then the collaborators (only for a collaborative playlist with someone in it). */
  protected readonly members = computed(() => {
    const pl = this.local();
    if (!pl?.collaborative || !pl.collaborators?.length) return [];
    const owner = pl.owner ?? (this.account.user() ? { username: this.account.user()!.username, displayName: this.account.user()!.displayName || this.account.user()!.username, avatar: this.account.user()!.avatar ?? null } : null);
    return owner ? [owner, ...pl.collaborators] : pl.collaborators;
  });
  /** Collaborators button: the user's own non-starter playlists (owner, logged in), or any collaborative one they're in. */
  protected readonly collabable = computed(() => {
    const pl = this.local();
    return !!pl && !!this.account.user() && (pl.collaborative || (pl.isOwner !== false && !pl.starter));
  });
  protected readonly collabOpen = signal(false);
  protected readonly me = computed(() => this.account.user()?.username || '');
  protected readonly ownerPic = computed(() => this.shared()?.owner.avatar || '/icons/nocturne-32.png');
  /** "Share": own playlists, the shared one, and every mix that is a list of songs (not Your Episodes). */
  protected readonly shareable = computed(() => !!this.local() || !!this.shared() || (!!this.mix() && this.mix()!.id !== 'episodes' && this.songs().length > 0));
  protected readonly saving = signal(false);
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
  protected readonly removable = computed(() => !this.shared() && (!this.mix() || !!this.mix()!.removeLabel));
  protected readonly removeLabel = computed(() => this.mix()?.removeLabel || 'Remove from this playlist');
  protected readonly refreshable = computed(() => !!this.mix() && this.mix()!.refresh !== 'never');

  // header ⋯ menu, rename, delete
  protected readonly menuOpen = signal(false);
  private readonly navMenu = inject(NavStackService).overlay('menu', () => this.menuOpen(), () => this.menuOpen.set(false)); // Back closes it
  protected readonly renaming = signal(false);
  protected readonly newName = signal('');
  protected readonly newDesc = signal('');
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
    // Back to the app / tab: a collaborative playlist may have changed on another member's phone
    const onVisible = () => {
      if (document.visibilityState !== 'visible' || this.view().kind !== 'local-playlist' || this.renaming()) return;
      this.load(this.view(), false);
    };
    document.addEventListener('visibilitychange', onVisible);
    inject(DestroyRef).onDestroy(() => document.removeEventListener('visibilitychange', onVisible));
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
    if (spinner) this.collabOpen.set(false);
    if (spinner) {
      this.loading.set(true);
      this.songs.set([]);
      this.local.set(null);
      this.shared.set(null);
      this.closeSearch();
    }
    try {
      let songs: SongData[];
      if (v.kind === 'mix') {
        songs = await this.mixes.load(v.id as MixId, fresh);
        if (token !== this.token) return;
        this.custom.set(!!this.mixes.savedOrder(String(v.id))?.length);
      } else if (v.kind === 'shared-playlist') {
        const sh = await this.share.shared(String(v.id));
        if (token !== this.token) return;
        this.shared.set(sh);
        songs = this.mixes.withDurations((sh.tracks || []).map((t) => this.share.toSong(t)));
      } else {
        const pl = await this.api.localPlaylist(Number(v.id));
        if (token !== this.token) return;
        this.local.set(pl);
        songs = this.mixes.withDurations((pl.tracks || []).map((t) => this.mixes.serverTrackToSong(t, pl.collaborative && t.addedBy ? { addedBy: t.addedBy } : {})));
      }
      this.songs.set(songs);
      // lengths of Marrow's own songs, read once from the files
      this.mixes.probeDurations(songs, (id, seconds) => {
        if (token === this.token) this.songs.update((list) => list.map((s) => (String(s.id) === id ? { ...s, duration: seconds } : s)));
      });
    } catch (e) {
      if (token === this.token && v.kind === 'local-playlist' && e?.status === 404 && !spinner) return this.gone();
      if (token === this.token) this.error.set(e?.code === 'NOT_FOUND' && v.kind === 'shared-playlist' ? 'This link leads to an empty grave: the playlist was deleted or the link is wrong.' : e?.status === 404 && v.kind === 'local-playlist' ? 'This playlist is gone: its owner deleted it or took you off it.' : e?.code === 'OFFLINE' ? "Marrow's server isn't reachable right now." : e?.message || 'Something went wrong');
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

  /** Play (or Shuffle) tapped and its first song still loading: spinner, disabled. */
  protected busy(shuffle = false): boolean {
    return this.actions.isStarting(`Playlist · ${this.title()}`, shuffle);
  }

  // ---------- order ----------
  protected async reorder(move: TrackMove): Promise<void> {
    if (this.shared()) return; // someone else's playlist: read-only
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
      const r = await this.api.reorderPlaylist(pl.id, next.map(backendKey), !!pl.collaborative);
      if (r?.id === pl.id) this.local.set({ ...pl, ...r });
      this.syncSidebar(r);
      // another member changed the list meanwhile: show the server's merged order
      if (pl.collaborative && r?.tracks && r.tracks.map((t) => t.videoId).join() !== next.map(backendKey).join()) this.load(this.view(), false);
    } catch (e: any) {
      this.songs.set(before);
      if (e?.status === 404) return this.gone();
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
    } catch (e: any) {
      this.songs.set(before);
      if (e?.status === 404) return this.gone();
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

  /** "Share" (the share sheet): own playlist → its stable token; a mix → a snapshot of the songs on screen. */
  protected async shareLink(): Promise<void> {
    this.menuOpen.set(false);
    const title = this.title();
    try {
      let path: string;
      const pl = this.local();
      const sh = this.shared();
      const mix = this.mix();
      if (pl) path = (await this.share.playlistLink(pl.id)).path;
      else if (sh) path = `/p/${sh.token}`;
      else if (mix) path = (await this.share.snapshotLink({ source: `mix:${mix.id}`, title, image: mix.image, tracks: this.share.toTracks(this.songs()) })).path;
      else return;
      const cover = this.cover();
      await this.share.copy(this.share.url(path), title, { heading: 'Share playlist', subtitle: `${this.songs().length} songs`, image: typeof cover === 'string' && cover ? cover : undefined });
    } catch {
      this.toast.showToast('serverDown');
    }
  }

  /** A shared playlist → "Save to your library": a copy of it among the listener's own playlists. */
  protected async saveShared(): Promise<void> {
    const sh = this.shared();
    this.menuOpen.set(false);
    if (!sh || this.saving()) return;
    if (!this.account.user()) return this.toast.showToast('blendLogin');
    this.saving.set(true);
    try {
      const copy = await this.share.saveCopy(sh.token);
      this.actions.refreshPlaylists();
      this.toast.showToast('sharedSaved', copy.title);
      this.views.open({ kind: 'local-playlist', id: copy.id, title: copy.title });
    } catch {
      this.toast.showToast('serverDown');
    } finally {
      this.saving.set(false);
    }
  }

  protected startRename(): void {
    this.menuOpen.set(false);
    this.newName.set(this.local()?.title || '');
    this.newDesc.set(this.local()?.description || '');
    this.renaming.set(true);
    setTimeout(() => document.querySelector<HTMLInputElement>('.pl-rename input')?.select());
  }

  protected async rename(): Promise<void> {
    const pl = this.local();
    const title = this.newName().trim();
    const description = this.newDesc().replace(/\s+/g, ' ').trim();
    this.renaming.set(false);
    if (!pl || !title || (title === pl.title && description === (pl.description || ''))) return;
    this.local.set({ ...pl, title, description });
    try {
      const r = await this.api.setPlaylistDetails(pl.id, { title, description });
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

  /** The sheet added / removed someone or turned collaboration off: the new member list (songs stay). */
  protected collabChanged(r: LocalPlaylist): void {
    const pl = this.local();
    if (!pl || r?.id !== pl.id) return;
    this.local.set({ ...pl, ...r, tracks: r.tracks ?? pl.tracks });
    if (r.collaborative !== pl.collaborative) this.load(this.view(), false); // faces per row on / off
    this.actions.refreshPlaylists();
  }

  /** "Leave playlist" in the ⋯ menu (collaborators only; the owner deletes instead). */
  protected async leavePlaylist(): Promise<void> {
    const pl = this.local();
    const me = this.me();
    if (!pl || !me) return;
    try {
      await this.api.removeCollaborator(pl.id, me);
    } catch {
      return this.toast.showToast('serverDown');
    }
    this.toast.showToast('collabLeft', pl.title);
    this.afterLeave();
  }

  protected afterLeave(): void {
    this.collabOpen.set(false);
    this.closeMenus();
    this.actions.refreshPlaylists();
    this.views.back();
  }

  /** The playlist is no longer there for this listener (deleted by its owner, or they were taken off it). */
  private gone(): void {
    this.toast.showToast('collabGone');
    this.actions.refreshPlaylists();
    if (this.views.current()?.kind === 'local-playlist') this.views.back();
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
