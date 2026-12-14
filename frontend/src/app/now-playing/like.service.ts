import { Injectable, computed, inject } from '@angular/core';
import { StorageService } from '../core/storage.service';
import { ToastService } from '../ui/toast.service';
import { UiStateService } from '../core/ui-state.service';
import { SongData } from '../core/models';
import { LibraryActionsService } from '../browse/library-actions.service';

// Player bar heart (was likeButton.js). A true toggle (2026-12-02: it used to only ever like): it goes through
// LibraryActionsService.toggleLike, the same path as the song page's heart and the track lists, so localStorage
// likedsongDataLS, the likedIds signal (every heart + the Liked Songs page) and the server's LikedSong stay in step.
@Injectable({ providedIn: 'root' })
export class LikeService {
  private readonly storage = inject(StorageService);
  private readonly toast = inject(ToastService);
  private readonly ui = inject(UiStateService);
  private readonly actions = inject(LibraryActionsService);

  /** The playing song is in Liked Songs (the player bar's heart is filled). */
  readonly liked = computed(() => {
    const s = this.ui.nowSong();
    return !!s && this.actions.isLiked(s.id);
  });

  likeButton(): void {
    const song = this.current();
    if (!song) {
      this.toast.showToast('noSongPlaying');
      return;
    }
    // A song from this phone's own files ("On this phone", ids local:<n>) means nothing on another device or to the
    // server, so it can't go into Liked Songs (2026-12-14).
    if (String(song.id).startsWith('local:')) {
      this.toast.showToast('error', '', { title: 'Only on this phone', text: "Songs from your phone's files can't be liked. Add them to a queue instead." });
      return;
    }
    this.actions.toggleLike(song);
  }

  /** The playing song in card shape: the Now Playing song, else the most recent entry in the play history. */
  private current(): SongData | null {
    let s: any = this.ui.nowSong();
    if (!s) {
      const history = this.storage.getPlaysongData();
      const id = history[history.length - 1];
      s = this.storage.getSongsFromLS().find((x: any) => String(x.id) === String(id));
    }
    return s ? { ...s, id: s.id, name: s.songName, singer: s.songSinger, image: s.songImage, song: s.songAudio } : null;
  }
}
