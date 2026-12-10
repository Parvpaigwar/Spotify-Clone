// Actions on songs used by the new pages: play a list, like / unlike (Liked Songs + the server copy for stats),
// Play next, and the "Save to playlist" picker (local playlists live on the Django backend).
import { Injectable, Injector, effect, inject, signal, untracked } from '@angular/core';
import { AccountService } from '../core/account.service';
import { isNetworkError } from '../core/network.service';
import { JamService } from '../jam/jam.service';
import { SongData, SongId } from '../core/models';
import { PlayQueueService } from '../core/play-queue.service';
import { StorageService } from '../core/storage.service';
import { TasteService } from '../core/taste.service';
import { UiStateService } from '../core/ui-state.service';
import { LocalPlaylist, SavedItem, SavedKind, YtMusicApi, YtTrack, backendKey, songToTrack } from '../core/ytmusic';
import { PlaySongService } from '../playback/play-song.service';
import { RadioService } from '../playback/radio.service';
import { ToastService } from '../ui/toast.service';

export interface PickerState {
  x: number;
  y: number;
  songs: SongData[];
}

@Injectable({ providedIn: 'root' })
export class LibraryActionsService {
  private readonly api = inject(YtMusicApi);
  private readonly injector = inject(Injector);
  private readonly storage = inject(StorageService);
  private readonly queue = inject(PlayQueueService);
  private readonly taste = inject(TasteService);
  private readonly songs = inject(PlaySongService);
  private readonly radio = inject(RadioService);
  private readonly toast = inject(ToastService);
  private readonly ui = inject(UiStateService);
  private readonly account = inject(AccountService);

  /** Liked song ids (mirrors localStorage likedsongDataLS, so hearts update everywhere). */
  readonly likedIds = signal<ReadonlySet<string>>(new Set(this.storage.getLikedsongData().map(String)));
  /** The open "Save to playlist" picker, or null. */
  readonly picker = signal<PickerState | null>(null);
  /** Local playlists (sidebar + picker); refreshed after every change. */
  readonly playlists = signal<LocalPlaylist[]>([]);
  /** Id of the last playlist songs were added to (an open playlist page reloads when it's this one). */
  readonly lastAdded = signal<{ id: number; at: number } | null>(null);
  /** Saved artists / albums / playlists / podcast episodes (server, library/saved). */
  readonly saved = signal<SavedItem[]>([]);
  /** Bumped when saved episodes change (the open "Your Episodes" page reloads). */
  readonly savedVersion = signal(0);

  /** The Play / Shuffle that is starting (playKey), from the tap until its first song really plays (or fails).
   *  Buttons show a spinner + aria-busy and are disabled meanwhile; the same tap again is ignored (single-flight). */
  readonly starting = signal<string | null>(null);
  private startingTimer = 0;

  constructor() {
    this.refreshPlaylists();
    this.refreshSaved();
    // Likes made while the server couldn't be reached are sent at startup and whenever it is reachable again
    effect(() => {
      this.account.reconnects();
      this.account.user();
      untracked(() => this.flushLikes());
    });
    // Started = the player plays and no link / file is being loaded any more
    effect(() => {
      if (this.starting() && this.ui.isPlaying() && !this.ui.isLoading()) this.endStarting();
    });
  }

  /** Same list + same button = same key ("Shuffle" ignores the index; a tap on another song of the list is a new start). */
  private playKey = (label: string, index: number, shuffle: boolean) => `${label}|${shuffle ? 'shuffle' : index}`;

  /** The Play (index 0) / Shuffle button of this list is waiting for its first song. */
  isStarting = (label: string, shuffle = false, index = 0) => this.starting() === this.playKey(label, index, shuffle);

  private endStarting(): void {
    clearTimeout(this.startingTimer);
    this.starting.set(null);
  }

  refreshSaved(): void {
    this.api
      .saved()
      .then(({ items }) => this.saved.set(items || []))
      .catch(() => {}); // server down / endpoint missing: nothing saved to show
  }

  isSaved = (kind: SavedKind, id: unknown) => this.saved().some((x) => x.kind === kind && String(x.id) === String(id));

  /** Save / unsave an artist, album, catalog playlist or podcast episode. Resolves to the new state. */
  async toggleSaved(item: Omit<SavedItem, 'savedAt'>): Promise<boolean> {
    const was = this.isSaved(item.kind, item.id);
    // optimistic: the button flips at once, put back if the server says no
    this.saved.update((list) => (was ? list.filter((x) => !(x.kind === item.kind && String(x.id) === String(item.id))) : [{ ...item, savedAt: new Date().toISOString() }, ...list]));
    try {
      if (was) await this.api.unsave(item.kind, String(item.id));
      else await this.api.save(item);
      this.savedVersion.update((n) => n + 1);
      this.refreshSaved();
      return !was;
    } catch {
      this.refreshSaved();
      this.toast.showToast('serverDown');
      return was;
    }
  }

  /** A podcast episode (song with `episode: true`) as a saved item. Same shape as the home episode cards
   *  (episode-card.component.ts): id = catalog video or the card id ("pod:<n>" on the website), data.song = the
   *  card itself (incl. the episode's own audio file), data.track = the catalog shape. */
  episodeItem(song: SongData): Omit<SavedItem, 'savedAt'> {
    const id = String(song.videoId || song.id);
    const { episode, ...card } = song;
    void episode;
    const track = { ...songToTrack(song), videoId: id, videoType: 'MUSIC_VIDEO_TYPE_PODCAST_EPISODE' };
    return { kind: 'episode', id, title: song.name, subtitle: song.singer, thumbnails: song.image ? [song.image] : [], data: { track, song: card } };
  }

  refreshPlaylists(): void {
    this.api
      .playlists()
      .then(({ playlists }) => this.playlists.set(playlists))
      .catch(() => {}); // server down: the sidebar just shows none
  }

  // ---------- playing ----------
  /** Play a list from `index` (or shuffled). Repeated taps on the same button while its first song is still loading
   *  are ignored: returns false then (a slow link used to shuffle the queue once per tap). */
  playAll(songs: SongData[], index: number, label: string, shuffle = false): boolean {
    const key = this.playKey(label, index, shuffle);
    if (this.starting() === key || !songs.length) return false;
    clearTimeout(this.startingTimer);
    this.starting.set(key);
    this.startingTimer = window.setTimeout(() => this.starting() === key && this.endStarting(), 20000); // never stuck
    let list = songs;
    if (shuffle) {
      list = [...songs];
      for (let i = list.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [list[i], list[j]] = [list[j], list[i]];
      }
      index = 0;
    }
    const id = this.radio.playSongs(list, index, label);
    if (id === undefined) {
      this.endStarting();
      return false;
    }
    this.songs.playSong(id).then(
      // nothing is loading after the call (logged out, song missing): nothing to wait for
      () => this.starting() === key && !this.ui.isLoading() && !this.ui.isPlaying() && this.endStarting(),
      () => {
        if (this.starting() === key) this.endStarting();
        this.toast.showToast('error');
      },
    );
    return true;
  }

  playNext(song: SongData): void {
    if (this.injector.get(JamService).offerToQueue(song)) return; // in a Jam: into the Jam's queue for everyone
    this.storage.saveSong(song);
    this.queue.playNext(song.id);
    this.toast.showToast('playNext', song.name);
  }

  // ---------- likes ----------
  isLiked = (id: SongId) => this.likedIds().has(String(id));

  toggleLike(song: SongData): void {
    this.storage.saveSong(song);
    const liked = this.storage.getLikedsongData();
    const has = liked.some((x) => String(x) === String(song.id));
    const next = has ? liked.filter((x) => String(x) !== String(song.id)) : [...liked, song.id];
    localStorage.setItem('likedsongDataLS', JSON.stringify(next));
    this.likedIds.set(new Set(next.map(String)));
    const track = songToTrack(song);
    if (has) {
      this.toast.showToast('unliked', song.name);
    } else {
      this.toast.showToast('add', song.name);
      this.taste.recordTaste({ songSinger: song.singer, genre: song.genre }, 'like');
    }
    this.sendLike(backendKey(song), !has, track);
  }

  // ---------- likes outbox (2026-12-10: a like made offline reaches the server when it is reachable again) ----------
  /** localStorage marrowLikeOutboxLS = {scope ('u<id>' | 'guest'): {songKey: {like, track}}}: the latest change per
   *  song wins; kept per account, so it is only ever sent with that account's login. */
  private likeScope = () => (this.account.user() ? `u${this.account.user()!.id}` : 'guest');

  private outbox(): Record<string, Record<string, { like: boolean; track?: YtTrack }>> {
    try {
      return JSON.parse(localStorage.getItem(LIKE_OUTBOX) || '{}') || {};
    } catch {
      return {};
    }
  }

  private setOutbox(scope: string, key: string, entry: { like: boolean; track?: YtTrack } | null): void {
    const all = this.outbox();
    const mine = { ...(all[scope] || {}) };
    if (entry) mine[key] = entry;
    else delete mine[key];
    if (Object.keys(mine).length) all[scope] = mine;
    else delete all[scope];
    try {
      if (Object.keys(all).length) localStorage.setItem(LIKE_OUTBOX, JSON.stringify(all));
      else localStorage.removeItem(LIKE_OUTBOX);
    } catch {}
  }

  private sendLike(key: string, like: boolean, track?: YtTrack): void {
    const scope = this.likeScope();
    this.setOutbox(scope, key, { like, track }); // until the server confirms
    (like ? this.api.like(key, track!) : this.api.unlike(key)).then(
      () => {
        const now = this.outbox()[scope]?.[key];
        if (now && now.like === like) this.setOutbox(scope, key, null);
      },
      (e) => {
        // offline / server down: stays waiting. Anything else (refused): dropped, a retry wouldn't help
        if (!isNetworkError(e)) this.setOutbox(scope, key, null);
      },
    );
  }

  private flushing = false;
  private async flushLikes(): Promise<void> {
    if (this.flushing) return;
    const scope = this.likeScope();
    if (scope !== 'guest' && !this.account.hasSession()) return;
    const waiting = Object.entries(this.outbox()[scope] || {});
    if (!waiting.length) return;
    this.flushing = true;
    try {
      for (const [key, { like, track }] of waiting) {
        try {
          if (like) await this.api.like(key, track || ({ videoId: key } as YtTrack));
          else await this.api.unlike(key);
          const now = this.outbox()[scope]?.[key];
          if (now && now.like === like) this.setOutbox(scope, key, null);
        } catch (e) {
          if (isNetworkError(e)) break; // still offline: the next reconnect tries again
          this.setOutbox(scope, key, null);
        }
      }
    } finally {
      this.flushing = false;
    }
  }

  /** Re-read likedsongDataLS into the signal (after something else wrote it). */
  syncLikes(): void {
    this.likedIds.set(new Set(this.storage.getLikedsongData().map(String)));
  }

  // ---------- playlists ----------
  /** `image`: the cover chosen in the create form (cover picker); none → the server rolls a random skull. */
  async createPlaylist(title: string, image?: string | null): Promise<LocalPlaylist | null> {
    const pl = await this.api.createPlaylist(title.trim(), image).catch(() => null);
    if (!pl) this.toast.showToast('serverDown');
    this.refreshPlaylists();
    return pl;
  }

  openPicker(event: Event, songs: SongData[]): void {
    event.stopPropagation();
    const r = (event.currentTarget as HTMLElement).getBoundingClientRect();
    this.refreshPlaylists();
    // desktop pop-over (280 × ≤ 360 px) kept inside the window; phones show it as a bottom sheet (CSS ignores x / y)
    const x = Math.max(8, Math.min(r.left, window.innerWidth - 288));
    const y = Math.max(8, r.bottom + 366 > window.innerHeight ? r.top - 366 : r.bottom + 6);
    this.picker.set({ x, y, songs });
  }

  addCurrentToPlaylist(event: Event): void {
    const history = this.storage.getPlaysongData();
    const id = history[history.length - 1];
    const s = this.storage.getSongsFromLS().find((x) => String(x.id) === String(id));
    if (!s) return this.toast.showToast('noSongPlaying');
    this.openPicker(event, [{ ...s, id: s.id, name: s.songName, singer: s.songSinger, image: s.songImage, song: s.songAudio }]);
  }

  async addTo(playlist: LocalPlaylist | null, newTitle = '', newImage: string | null = null): Promise<void> {
    const state = this.picker();
    this.picker.set(null);
    if (!state) return;
    try {
      const target = playlist ?? (await this.api.createPlaylist(newTitle, newImage));
      await this.api.addToPlaylist(target.id, state.songs.map(songToTrack));
      this.toast.showToast('playlistAdd', target.title);
      this.lastAdded.set({ id: target.id, at: Date.now() });
      this.refreshPlaylists();
    } catch {
      this.toast.showToast('serverDown');
    }
  }
}

const LIKE_OUTBOX = 'marrowLikeOutboxLS';
