import { Injectable, inject } from '@angular/core';
import { PlayQueueService } from '../core/play-queue.service';
import { StorageService } from '../core/storage.service';
import { PlaySongService } from '../playback/play-song.service';
import { ToastService } from '../ui/toast.service';

// Port of likedSongsPlaylist.js.
@Injectable({ providedIn: 'root' })
export class LikedSongsService {
  private readonly storage = inject(StorageService);
  private readonly queue = inject(PlayQueueService);
  private readonly playSongService = inject(PlaySongService);
  private readonly toast = inject(ToastService);

  // Plays liked songs one after another: the first now, the rest as each one ends.
  likedSongsPlaylist(): void {
    const likedsongData = this.storage.getLikedsongData();
    if (likedsongData.length === 0) {
      this.toast.showToast('noLikedSongs');
      return;
    }
    this.toast.showToast('likedsongplaylist');
    this.queue.setQueue(likedsongData);
    this.playSongService.playSong(likedsongData[0]);
  }
}
