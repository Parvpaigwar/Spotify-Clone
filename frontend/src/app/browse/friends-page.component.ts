import { Component, DestroyRef, computed, effect, inject, signal, untracked } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { AccountService } from '../core/account.service';
import { FriendRow, YtMusicApi, YtTrack, bestThumb } from '../core/ytmusic';
import { FALLBACK_IMAGE } from '../core/media';
import { ViewService } from './view.service';
import { PersonFaceComponent } from '../ui/person-face.component';
import { FriendsService } from './friends/friends.service';

// Friends (the people icon in the top bar): your friends with picture, name, @username, taste match, "Listening now"
// and a Friends badge when you follow each other; people who follow you (follow back = mutual friends); what friends
// played lately; find other Marrow listeners. A row opens the friend's profile (view 'friend', friends/). Needs a
// Marrow login. Refreshes every 30 s while open and visible, and when the app comes back to the foreground.
const POLL = 30000;

@Component({
  selector: 'section[app-friends-page]',
  host: { class: 'mw-page mw-friends' },
  imports: [PersonFaceComponent, NgTemplateOutlet],
  template: `
    <header class="mw-page-head">
      <img class="mw-page-art" src="/theme/pins/dancing-earbuds.webp" alt="" aria-hidden="true" />
      <div>
        <p class="ytm-kicker">Friends</p>
        <h1>Your crew</h1>
        <p class="ytm-sub">Follow each other to become friends: see what they play and make playlists together.</p>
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
      <section class="App__section ytm-shelf fr-section">
        <div class="App__section-header"><h2>Your friends</h2>@if (friends.following().length) {<span class="App__search-note">{{ friends.following().length }}</span>}</div>
        @if (friends.following().length) {
          <ul class="mw-people fr-list" data-list="following">
            @for (u of friends.following(); track u.username) {
              <li [attr.data-user]="u.username" [class.is-mutual]="u.mutual">
                <ng-container *ngTemplateOutlet="row; context: { $implicit: u }" />
              </li>
            }
          </ul>
        } @else if (friends.loaded()) {
          <p class="App__search-status is-empty">Nobody yet. The graveyard is lonely: find a listener below.</p>
        }
      </section>

      @if (followBack().length) {
        <section class="App__section ytm-shelf fr-section">
          <div class="App__section-header"><h2>Follow you</h2><span class="App__search-note">follow back to become friends</span></div>
          <ul class="mw-people fr-list" data-list="followers">
            @for (u of followBack(); track u.username) {
              <li [attr.data-user]="u.username"><ng-container *ngTemplateOutlet="row; context: { $implicit: u }" /></li>
            }
          </ul>
        </section>
      }

      <section class="App__section ytm-shelf">
        <div class="App__section-header"><h2>Lately</h2><span class="App__search-note">updates every 30 seconds</span></div>
        @if (error()) {
          <p class="App__search-status is-empty">{{ error() }}</p>
        } @else if (!friends.activity().length) {
          <p class="App__search-status is-empty">{{ friends.following().length ? 'Your friends are quiet right now.' : 'Follow someone to see what they play.' }}</p>
        } @else {
          <ul class="mw-activity">
            @for (a of friends.activity(); track a.username + a.playedAt) {
              <li>
                <button class="mw-activity-row" [attr.data-user]="a.username" (click)="friends.play(a.track)" [title]="'Play ' + a.track.title">
                  <img [src]="thumb(a.track)" alt="" loading="lazy" (error)="$any($event.target).src = fallback" />
                  <span class="mw-activity-text">
                    <strong class="fr-activity-who"><span app-face [person]="a"></span><span class="fr-activity-name">{{ a.displayName || a.username }}</span></strong>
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
          <ul class="mw-people fr-list" data-list="results">
            @for (u of results(); track u.username) {
              <li [attr.data-user]="u.username"><ng-container *ngTemplateOutlet="row; context: { $implicit: u }" /></li>
            }
          </ul>
        } @else if (searched()) {
          <p class="App__search-status is-empty">No listener by that name.</p>
        }
      </section>
    }

    <!-- one friend row: face, name, @username, badge, listening now / taste match; the row opens the profile -->
    <ng-template #row let-u>
      <div class="fr-row" role="button" tabindex="0" [attr.aria-label]="'Open ' + (u.displayName || u.username) + '’s profile'" (click)="open(u)" (keydown.enter)="open(u)" (keydown.space)="$event.preventDefault(); open(u)">
        <span class="fr-row-face" app-face [person]="u"></span>
        <span class="fr-row-text">
          <span class="fr-row-name"><b>{{ u.displayName || u.username }}</b>
            @if (u.mutual) {<span class="fr-badge" title="You follow each other">Friends</span>} @else if (u.followsYou && !u.following) {<span class="fr-badge fr-badge--soft">Follows you</span>}
          </span>
          <small class="fr-row-sub">
            <span class="fr-handle">&#64;{{ u.username }}</span>
            @if (u.listening) {<span class="fr-live" [title]="'Listening to ' + u.listening.track.title"><i class="fr-live-dot" aria-hidden="true"></i>{{ u.listening.track.title }}</span>}
          </small>
        </span>
        @if (u.match != null) {<span class="fr-match" [style.--m]="u.match" [attr.aria-label]="'Taste match ' + u.match + '%'" title="Taste match"><b>{{ u.match }}%</b><i>match</i></span>}
        <button class="ytm-pill fr-follow" [class.is-active]="u.following" (click)="$event.stopPropagation(); toggle(u)" (keydown.enter)="$event.stopPropagation()" [attr.aria-pressed]="u.following">{{ u.following ? 'Following' : u.followsYou ? 'Follow back' : 'Follow' }}</button>
      </div>
    </ng-template>
  `,
})
export class FriendsPageComponent {
  protected readonly account = inject(AccountService);
  protected readonly views = inject(ViewService);
  protected readonly friends = inject(FriendsService);
  private readonly api = inject(YtMusicApi);
  protected readonly fallback = FALLBACK_IMAGE;

  protected readonly results = signal<FriendRow[]>([]);
  protected readonly query = signal('');
  protected readonly searched = signal(false);
  protected readonly error = this.friends.error;
  /** People who follow me and whom I don't follow yet. */
  protected readonly followBack = computed(() => this.friends.followers().filter((u) => !u.following));
  private timer: any = null;
  private typing: any = null;

  constructor() {
    effect(() => {
      const user = this.account.user();
      untracked(() => (user ? this.friends.refresh() : this.friends.clear()));
    });
    // while the page is on screen; nothing while the app is in the background (data use)
    this.timer = setInterval(() => this.account.user() && document.visibilityState === 'visible' && this.friends.loadActivity(), POLL);
    const onVisible = () => document.visibilityState === 'visible' && this.account.user() && this.friends.refresh();
    document.addEventListener('visibilitychange', onVisible);
    inject(DestroyRef).onDestroy(() => (clearInterval(this.timer), clearTimeout(this.typing), document.removeEventListener('visibilitychange', onVisible)));
  }

  protected open(u: FriendRow): void {
    this.views.open({ kind: 'friend', id: u.username, title: u.displayName || u.username });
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

  protected async toggle(u: FriendRow): Promise<void> {
    const r = await this.friends.toggleFollow(u.username, u.following);
    if (r === null) return;
    this.results.update((list) => list.map((x) => (x.username === u.username ? { ...x, following: r, mutual: r && x.followsYou } : x)));
  }

  protected thumb = (t: YtTrack) => bestThumb(t.thumbnails || [], 120) || FALLBACK_IMAGE;
  protected artists = (t: YtTrack) => (t.artists || []).map((a) => a.name).join(', ');
  protected ago(iso: string): string {
    const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
    if (s < 90) return 'now';
    if (s < 3600) return `${Math.round(s / 60)} min`;
    if (s < 86400) return `${Math.round(s / 3600)} h`;
    return `${Math.round(s / 86400)} d`;
  }
}
