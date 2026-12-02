import { Component, computed, inject, input, signal } from '@angular/core';
import { SongData } from '../core/models';
import { FALLBACK_IMAGE, imageUrl } from '../core/media';
import { PlayQueueService } from '../core/play-queue.service';
import { StorageService } from '../core/storage.service';
import { AccountService } from '../core/account.service';
import { YtMusicApi } from '../core/ytmusic';
import { PlaySongService } from '../playback/play-song.service';
import { ToastService } from '../ui/toast.service';
import { ViewService } from './view.service';

// A podcast episode card (home "Podcasts" chip). Looks like a song card; plays the episode through <audio>
// (catalog episode = its audio like any song; website = the episode's own file from the podcast feed).
// The bookmark saves it to "Your Episodes" (POST library/saved, kind "episode"; needs a Marrow login on the
// hosted server). No data-song-id on purpose: autoplay after a song never jumps into a podcast.
@Component({
  selector: 'div[app-episode-card]',
  host: {
    class: 'App__section-grid-item mw-episode',
    '[attr.data-episode-id]': 'song().id',
    '(click)': 'play()',
  },
  template: `<div class="featured-image"><img class="songImage" [src]="imageSrc()" [alt]="song().name" loading="lazy" decoding="async" (error)="broken.set(true)" /><span class="cardPlay" aria-hidden="true"><i class="fa-solid fa-play"></i></span><button type="button" class="cardNext mw-episode-save" [class.is-queued]="saved()" [attr.aria-pressed]="saved() ? 'true' : 'false'" [title]="saved() ? 'Saved to Your Episodes' : 'Save to Your Episodes'" [attr.aria-label]="(saved() ? 'Saved: ' : 'Save ') + song().name" (click)="save($event)"><i [class]="saved() ? 'fa-solid fa-bookmark' : 'fa-regular fa-bookmark'" aria-hidden="true"></i></button></div><h3 class="songName">{{ song().name }}</h3><span class="songSinger">{{ song().singer }}</span><span class="songBadge">{{ length() || 'Episode' }}</span>`,
})
export class EpisodeCardComponent {
  private readonly queue = inject(PlayQueueService);
  private readonly storage = inject(StorageService);
  private readonly songs = inject(PlaySongService);
  private readonly api = inject(YtMusicApi);
  private readonly account = inject(AccountService);
  private readonly toast = inject(ToastService);
  private readonly views = inject(ViewService);

  readonly song = input.required<SongData>();
  readonly broken = signal(false);
  readonly saved = signal(false);
  readonly imageSrc = computed(() => (this.broken() ? FALLBACK_IMAGE : imageUrl(this.song().image)));
  readonly length = computed(() => {
    const s = this.song().duration;
    if (!s) return '';
    const h = Math.floor(s / 3600);
    const m = Math.round((s % 3600) / 60);
    return h ? `${h} h ${m} min` : `${m} min`;
  });

  play(): void {
    const song = this.song();
    this.queue.clearQueue();
    this.storage.saveSong(song);
    this.songs.playSong(song.id);
  }

  async save(event: Event): Promise<void> {
    event.preventDefault();
    event.stopPropagation(); // don't start the episode
    const s = this.song();
    if (this.saved()) return;
    try {
      await this.api.save({
        kind: 'episode',
        id: String(s.videoId || s.id),
        title: s.name,
        subtitle: s.singer,
        thumbnails: [s.image].filter(Boolean),
        // track: the catalog shape the server keeps (app); song: the card itself, incl. the episode's own audio
        // file on the website ("pod:<n>" ids have no catalog video)
        data: {
          track: {
            videoId: s.videoId || String(s.id),
            title: s.name,
            artists: [{ name: s.singer, browseId: null }],
            album: null,
            durationS: s.duration || null,
            thumbnails: [s.image].filter(Boolean),
            videoType: 'MUSIC_VIDEO_TYPE_PODCAST_EPISODE',
          },
          song: s,
        },
      });
      this.saved.set(true);
      this.toast.showToast('playlistAdd', 'Your Episodes');
    } catch (e) {
      // not logged in on a server without guests: the message opens the Profile page (log in there)
      if (e?.code === 'OFFLINE') return this.toast.showToast('serverDown');
      this.toast.showToast('error', '', this.account.user() ? {} : { onClick: () => this.views.open({ kind: 'profile' }), action: 'Log in' });
    }
  }
}
