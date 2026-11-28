import { Injectable, inject } from '@angular/core';
import { StorageService } from '../core/storage.service';
import { TasteService } from '../core/taste.service';
import { ToastService } from '../ui/toast.service';
import { YtMusicApi, backendKey, songToTrack } from '../core/ytmusic';
import { LibraryActionsService } from '../browse/library-actions.service';

// Player bar heart (port of likeButton.js). The heart icon itself never changes (same as the old app);
// the toast tells the user whether the song was added or already liked.
@Injectable({ providedIn: 'root' })
export class LikeService {
  private readonly storage = inject(StorageService);
  private readonly toast = inject(ToastService);
  private readonly taste = inject(TasteService);
  private readonly api = inject(YtMusicApi);
  private readonly actions = inject(LibraryActionsService);

  likeButton(): void {
    // The current song is the most recent entry in the play history
    const history = this.storage.getPlaysongData();
    const id = history[history.length - 1];
    const song = this.storage.getSongsFromLS().find((currsong: any) => String(currsong.id) === String(id));
    if (!song) {
      this.toast.showToast('noSongPlaying');
      return;
    }

    const likedsongData = this.storage.getLikedsongData();
    if (likedsongData.includes(id)) {
      this.toast.showToast('repeat', song.songName);
    } else {
      likedsongData.push(id);
      localStorage.setItem('likedsongDataLS', JSON.stringify(likedsongData));
      this.toast.showToast('add', song.songName);
      this.taste.recordTaste(song, 'like');
      this.actions.syncLikes();
      this.api.like(backendKey(song), songToTrack(song)).catch(() => {}); // server copy (stats); best-effort
    }
  }
}
