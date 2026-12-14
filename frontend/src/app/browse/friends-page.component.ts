import { Component, DestroyRef, effect, inject, signal, untracked } from '@angular/core';
import { DatePipe } from '@angular/common';
import { AccountService } from '../core/account.service';
import { StorageService } from '../core/storage.service';
import { YtMusicApi, YtTrack, bestThumb, trackToSong } from '../core/ytmusic';
import { FALLBACK_IMAGE } from '../core/media';
import { PlaySongService } from '../playback/play-song.service';
import { PlayQueueService } from '../core/play-queue.service';
import { SearchService } from './search.service';
import { ViewService } from './view.service';

// Friend activity (the people icon in the top bar): find other Marrow listeners, follow / unfollow them and see
// what they're playing (social/* on Marrow's server; needs a Marrow login). Refreshes every 30 s while open.
interface Activity { username: string; track: YtTrack; playedAt: string }
const POLL = 30000;

@Component({
  selector: 'section[app-friends-page]',
  host: { class: 'mw-page mw-friends' },
  imports: [DatePipe],
  template: `
    <header class="mw-page-head">
      <img class="mw-page-art" src="/theme/pins/dancing-earbuds.webp" alt="" aria-hidden="true" />
      <div>
        <p class="ytm-kicker">Friend activity</p>
        <h1>Who's rattling what</h1>
        <p class="ytm-sub">Follow other Marrow listeners and see what they're playing.</p>
      </div>
    </header>

    @if (!account.user()) {
      <div class="mw-empty mw-friends-login">
        <img src="/theme/pins/hooded-headphones.webp" alt="" aria-hidden="true" />
        <p><strong>Log in to see friends</strong></p>
        <p class="ytm-sub">Friends follow each other's Marrow accounts. Log in (or sign up) on your Profile (tap your picture, top right).</p>
        <button class="ytm-pill" (click)="views.open({ kind: 'profile' })"><i class="fa-solid fa-right-to-bracket" aria-hidden="true"></i> Log in</button>
      </div>
    } @else {
      <section class="App__section ytm-shelf">
        <div class="App__section-header"><h2>Listening now</h2><span class="App__search-note">updates every 30 seconds</span></div>
        @if (error()) {
          <p class="App__search-status is-empty">{{ error() }}</p>
        } @else if (!activity().length) {
          <p class="App__search-status is-empty">{{ following().length ? 'Your friends are quiet right now.' : 'Follow someone below to see what they play.' }}</p>
        } @else {
          <ul class="mw-activity">
            @for (a of activity(); track a.username + a.playedAt) {
              <li>
                <button class="mw-activity-row" [attr.data-user]="a.username" (click)="play(a.track)" [title]="'Play ' + a.track.title">
                  <img [src]="thumb(a.track)" alt="" loading="lazy" (error)="$any($event.target).src = fallback" />
                  <span class="mw-activity-text">
                    <strong>{{ a.username }}</strong>
                    <span class="mw-activity-track">{{ a.track.title }} · {{ artists(a.track) }}</span>
                  </span>
                  <time [attr.datetime]="a.playedAt">{{ ago(a.playedAt) }}</time>
                </button>
              </li>
            }
          </ul>
        }
      </section>

      <section class="App__section ytm-shelf ytm-settings">
        <div class="App__section-header"><h2>Find listeners</h2></div>
        <form class="ytm-inline-form" (submit)="find($event)">
          <input class="mw-friends-search" type="search" placeholder="Their Marrow username" autocomplete="off" aria-label="Find a listener" [value]="query()" (input)="onQuery($any($event.target).value)" />
          <button class="ytm-pill" type="submit"><i class="fa-solid fa-magnifying-glass" aria-hidden="true"></i> Find</button>
        </form>
        @if (results().length) {
          <ul class="mw-people">
            @for (u of results(); track u.username) {
              <li [attr.data-user]="u.username"><span class="mw-person"><span class="App__figure">{{ u.username[0] }}</span>{{ u.username }}</span>
                <button class="ytm-pill" [class.is-active]="u.following" (click)="toggle(u.username, u.following)">{{ u.following ? 'Following' : 'Follow' }}</button></li>
            }
          </ul>
        } @else if (searched()) {
          <p class="App__search-status is-empty">No listener by that name.</p>
        }
      </section>

      <section class="App__section ytm-shelf">
        <div class="App__section-header"><h2>Following</h2></div>
        @if (following().length) {
          <ul class="mw-people">
            @for (u of following(); track u.username) {
              <li [attr.data-user]="u.username"><span class="mw-person"><span class="App__figure">{{ u.username[0] }}</span>{{ u.username }} <small>since {{ u.since | date: 'mediumDate' }}</small></span>
                <button class="ytm-pill is-active" (click)="toggle(u.username, true)">Unfollow</button></li>
            }
          </ul>
        } @else {
          <p class="App__search-status is-empty">Nobody yet. The graveyard is lonely.</p>
        }
      </section>
    }
  `,
})
export class FriendsPageComponent {
  protected readonly account = inject(AccountService);
  protected readonly views = inject(ViewService);
  private readonly api = inject(YtMusicApi);
  private readonly storage = inject(StorageService);
  private readonly songs = inject(PlaySongService);
  private readonly queue = inject(PlayQueueService);
  private readonly search = inject(SearchService);
  protected readonly fallback = FALLBACK_IMAGE;

  protected readonly activity = signal<Activity[]>([]);
  protected readonly following = signal<{ username: string; since: string }[]>([]);
  protected readonly results = signal<{ username: string; following: boolean }[]>([]);
  protected readonly query = signal('');
  protected readonly searched = signal(false);
  protected readonly error = signal<string | null>(null);
  private timer: any = null;
  private typing: any = null;

  constructor() {
    effect(() => {
      const user = this.account.user();
      untracked(() => (user ? this.refresh() : (this.activity.set([]), this.following.set([]))));
    });
    // "Listening now" while the page is on screen; nothing while the app is in the background (data use)
    this.timer = setInterval(() => this.account.user() && document.visibilityState === 'visible' && this.loadActivity(), POLL);
    inject(DestroyRef).onDestroy(() => (clearInterval(this.timer), clearTimeout(this.typing)));
  }

  private refresh(): void {
    this.loadActivity();
    this.api.following().then((r) => this.following.set(r.users), () => {});
  }

  private async loadActivity(): Promise<void> {
    try {
      const { activity } = await this.api.activity();
      this.activity.set(activity);
      this.error.set(null);
    } catch (e) {
      this.error.set(e?.code === 'OFFLINE' ? "Marrow's server isn't answering." : "Couldn't load your friends' activity.");
    }
  }

  protected onQuery(q: string): void {
    this.query.set(q);
    clearTimeout(this.typing);
    this.typing = setTimeout(() => this.runFind(), 350);
  }

  protected find(event: Event): void {
    event.preventDefault();
    clearTimeout(this.typing);
    this.runFind();
  }

  private async runFind(): Promise<void> {
    const q = this.query().trim();
    if (!q) return (this.results.set([]), this.searched.set(false));
    try {
      const { users } = await this.api.findUsers(q);
      if (q !== this.query().trim()) return;
      this.results.set(users.filter((u) => u.username !== this.account.user()?.username));
      this.searched.set(true);
    } catch {
      this.results.set([]);
    }
  }

  protected async toggle(username: string, following: boolean): Promise<void> {
    try {
      if (following) await this.api.unfollow(username);
      else await this.api.follow(username);
    } catch {
      return;
    }
    this.results.update((list) => list.map((u) => (u.username === username ? { ...u, following: !following } : u)));
    this.refresh();
  }

  // ---------- playing a friend's song ----------
  protected thumb = (t: YtTrack) => bestThumb(t.thumbnails || [], 120) || FALLBACK_IMAGE;
  protected artists = (t: YtTrack) => (t.artists || []).map((a) => a.name).join(', ');
  protected ago(iso: string): string {
    const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
    if (s < 90) return 'now';
    if (s < 3600) return `${Math.round(s / 60)} min`;
    if (s < 86400) return `${Math.round(s / 3600)} h`;
    return `${Math.round(s / 86400)} d`;
  }

  // Keys from the server: a catalog video id, "local:<n>" (Marrow's own song), "it:<n>" (older iTunes card).
  // Whatever this device can play directly it plays; otherwise the song is searched.
  protected play(t: YtTrack): void {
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
    this.search.searchFor(`${t.title} ${this.artists(t)}`.trim());
  }
}
