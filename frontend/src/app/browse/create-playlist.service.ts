// The ONE "New playlist" sheet (browse/create-playlist.component.ts), opened from every entry point: the Your
// Library "+" (sidebar / phone drawer), the Your Library page, Home's "Make a playlist" tile and the
// "Save to playlist" pop-over (song page, Now Playing, track lists: then the new playlist gets those songs).
import { Injectable, inject, signal } from '@angular/core';
import { SongData } from '../core/models';
import { YtMusicApi, songToTrack } from '../core/ytmusic';
import { ToastService } from '../ui/toast.service';
import { LibraryActionsService } from './library-actions.service';
import { ViewService } from './view.service';

export interface CreatePlaylistRequest {
  /** Where it was opened from: 'save' = the "Save to playlist" pop-over (songs go into the new playlist). */
  from: 'library' | 'library-page' | 'home' | 'save';
  /** Songs to put in the new playlist (from 'save'). */
  songs?: SongData[];
}

@Injectable({ providedIn: 'root' })
export class CreatePlaylistService {
  private readonly actions = inject(LibraryActionsService);
  private readonly api = inject(YtMusicApi);
  private readonly views = inject(ViewService);
  private readonly toast = inject(ToastService);

  /** The open sheet, or null. */
  readonly request = signal<CreatePlaylistRequest | null>(null);
  readonly busy = signal(false);

  open(request: CreatePlaylistRequest): void {
    this.actions.picker.set(null); // the sheet replaces the "Save to playlist" pop-over
    this.busy.set(false);
    this.request.set(request);
  }

  close(): void {
    this.request.set(null);
  }

  /** The name the server gives an unnamed playlist (shown as the placeholder). */
  defaultName = () => `My Playlist #${this.actions.playlists().length + 1}`;

  /** Creates it (empty name → the server's "My Playlist #n"; no cover → a random skull), adds the songs when it
   *  came from "Save to playlist" (toast, stays where the listener is), else opens the new playlist's page. */
  async create(title: string, image: string | null): Promise<boolean> {
    const req = this.request();
    if (!req || this.busy()) return false;
    this.busy.set(true);
    const pl = await this.actions.createPlaylist(title.trim(), image); // toasts "server down" itself
    if (!pl) {
      this.busy.set(false);
      return false;
    }
    // the library shows it at once (refreshPlaylists confirms with the server's list)
    this.actions.playlists.update((list) => (list.some((p) => p.id === pl.id) ? list : [{ ...pl, count: pl.count ?? 0 }, ...list]));
    const songs = req.songs || [];
    this.request.set(null);
    this.busy.set(false);
    if (songs.length) {
      try {
        await this.api.addToPlaylist(pl.id, songs.map(songToTrack));
        this.toast.showToast('playlistAdd', pl.title);
        this.actions.lastAdded.set({ id: pl.id, at: Date.now() });
      } catch {
        this.toast.showToast('serverDown');
      }
      this.actions.refreshPlaylists();
    } else {
      this.toast.showToast('playlistNew', pl.title);
      this.views.open({ kind: 'local-playlist', id: pl.id, title: pl.title });
    }
    return true;
  }
}
