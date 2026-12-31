import { Injectable, inject, signal } from '@angular/core';
import { FriendRow, Person, YtMusicApi, YtTrack, trackToSong } from '../../core/ytmusic';
import { StorageService } from '../../core/storage.service';
import { PlaySongService } from '../../playback/play-song.service';
import { PlayQueueService } from '../../core/play-queue.service';
import { SearchService } from '../search.service';
import { ViewService } from '../view.service';

type Activity = Partial<Person> & { username: string; track: YtTrack; playedAt: string };

/** Friends data shared by the Friends page and the friend profile page (social/* on Marrow's server). */
@Injectable({ providedIn: 'root' })
export class FriendsService {
  private readonly api = inject(YtMusicApi);
  private readonly storage = inject(StorageService);
  private readonly songs = inject(PlaySongService);
  private readonly queue = inject(PlayQueueService);
  private readonly search = inject(SearchService);
  private readonly views = inject(ViewService);

  readonly following = signal<FriendRow[]>([]);
  readonly followers = signal<FriendRow[]>([]);
  readonly activity = signal<Activity[]>([]);
  readonly loaded = signal(false);
  readonly error = signal<string | null>(null);

  refresh(): void {
    this.loadActivity();
    this.api.following().then((r) => (this.following.set(r.users), this.loaded.set(true)), () => {});
    this.api.followers().then((r) => this.followers.set(r.users), () => {});
  }

  clear(): void {
    this.following.set([]);
    this.followers.set([]);
    this.activity.set([]);
    this.loaded.set(false);
  }

  async loadActivity(): Promise<void> {
    try {
      const { activity } = await this.api.activity();
      this.activity.set(activity);
      this.error.set(null);
    } catch (e: any) {
      this.error.set(e?.code === 'OFFLINE' ? "Marrow's server isn't answering." : "Couldn't load your friends' activity.");
    }
  }

  /** Follow / unfollow → the new "following" state, or null when the server refused. Lists refresh after. */
  async toggleFollow(username: string, following: boolean): Promise<boolean | null> {
    try {
      if (following) await this.api.unfollow(username);
      else await this.api.follow(username);
    } catch {
      return null;
    }
    this.refresh();
    return !following;
  }

  // Keys from the server: a catalog video id, "local:<n>" (Marrow's own song), "it:<n>" (older iTunes card).
  // Whatever this device can play directly it plays; otherwise the song is searched.
  play(t: YtTrack): void {
    const key = String(t.videoId || '');
    const known = (id: string) => this.storage.getSongsFromLS().some((s) => String(s.id) === id);
    let id: string | number | null = null;
    if (key.startsWith('local:')) id = Number(key.slice(6));
    else if (key.startsWith('it:') && known(`itunes:${key.slice(3)}`)) id = `itunes:${key.slice(3)}`;
    else if (key && !key.includes(':')) {
      // a catalog song: app = its audio, website = the video player (PlaySongService)
      this.storage.saveSong(trackToSong(t));
      id = `yt:${key}`;
    }
    if (id !== null && known(String(id))) {
      this.queue.clearQueue();
      this.songs.playSong(id);
      return;
    }
    this.views.home();
    const artists = (t.artists || []).map((a) => a.name).join(', ');
    this.search.searchFor(`${t.title} ${artists}`.trim());
  }
}
