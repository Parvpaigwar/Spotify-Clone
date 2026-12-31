import { Component, DestroyRef, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { AccountService } from '../../core/account.service';
import { FriendProfile, YtMusicApi, YtTrack, bestThumb } from '../../core/ytmusic';
import { FALLBACK_IMAGE } from '../../core/media';
import { playlistCover } from '../../core/skulls';
import { ToastService } from '../../ui/toast.service';
import { PersonFaceComponent } from '../../ui/person-face.component';
import { LibraryActionsService } from '../library-actions.service';
import { ShareService } from '../share/share.service';
import { View, ViewService } from '../view.service';
import { JamService } from '../../jam/jam.service';
import { FriendsService } from './friends.service';

// A listener's profile (view 'friend', id = username), opened from a Friends row: big picture, name, @username,
// followers, taste match with you (Bone Blend's pair score), what they're playing now, and — between mutual
// friends — their top artists and the playlists you make together. Buttons: Follow / Unfollow, Invite to Jam,
// Make a playlist together (mutual friends only). Refetched when the app comes back to the foreground.
@Component({
  selector: 'section[app-friend-page]',
  host: { class: 'fr-page' },
  imports: [PersonFaceComponent],
  template: `
    @if (loading() && !p()) {
      <p class="App__search-status ytm-status">Digging up their profile…</p>
    } @else if (error()) {
      <div class="mw-empty">
        <img src="/theme/pins/headache-headphones.webp" alt="" aria-hidden="true" />
        <p>{{ error() }}</p>
        <button class="ytm-pill" (click)="load()">Try again</button>
      </div>
    } @else if (p(); as u) {
      <header class="fr-hero">
        <span class="fr-hero-face" app-face [person]="u"></span>
        <div class="fr-hero-text">
          <p class="ytm-kicker">{{ u.isMe ? 'Your profile' : u.mutual ? 'Friend' : 'Listener' }}</p>
          <h1>{{ u.displayName || u.username }}</h1>
          <p class="ytm-sub fr-hero-sub">
            <span class="fr-handle">&#64;{{ u.username }}</span>
            <span>· {{ u.followers }} {{ u.followers === 1 ? 'follower' : 'followers' }}</span>
            <span>· {{ u.followingCount }} following</span>
            @if (u.mutual) {<span class="fr-badge">Friends</span>} @else if (u.followsYou && !u.following) {<span class="fr-badge fr-badge--soft">Follows you</span>}
          </p>
        </div>
      </header>

      <div class="fr-actions">
        @if (u.isMe) {
          <button class="ytm-pill" (click)="views.open({ kind: 'edit-profile' })"><i class="fa-solid fa-pen" aria-hidden="true"></i> Edit profile</button>
        } @else {
          <button class="ytm-pill fr-follow" [class.is-active]="u.following" [attr.aria-pressed]="u.following" (click)="toggleFollow()" [disabled]="busy()">
            @if (u.following) {<i class="fa-solid fa-check" aria-hidden="true"></i> Following} @else {<i class="fa-solid fa-user-plus" aria-hidden="true"></i> {{ u.followsYou ? 'Follow back' : 'Follow' }}}
          </button>
          <button class="ytm-pill fr-jam" (click)="inviteJam()"><i class="fa-solid fa-headphones" aria-hidden="true"></i> Invite to Jam</button>
          <button class="ytm-pill ytm-pill--primary fr-together" (click)="together()" [disabled]="busy()" [attr.aria-disabled]="!u.mutual"><i class="fa-solid fa-user-group" aria-hidden="true"></i> Make a playlist together</button>
        }
      </div>
      @if (!u.isMe && !u.mutual) {
        <p class="fr-note"><i class="fa-solid fa-circle-info" aria-hidden="true"></i> Follow each other to make playlists together{{ u.following ? ': waiting for ' + (u.displayName || u.username) + ' to follow you back.' : '.' }}</p>
      }

      <div class="fr-cards">
        @if (!u.isMe) {
          <div class="fr-card fr-match-card" [style.--m]="u.match ?? 0">
            <span class="fr-ring" aria-hidden="true"><b>{{ u.match ?? 0 }}%</b></span>
            <span><strong>Taste match</strong><small>{{ matchLine(u.match ?? 0) }}</small></span>
          </div>
        }
        @if (u.listening; as l) {
          <button class="fr-card fr-now" (click)="friends.play(l.track)" [title]="'Play ' + l.track.title">
            <img [src]="thumb(l.track)" alt="" (error)="$any($event.target).src = fallback" />
            <span><small class="fr-live"><i class="fr-live-dot" aria-hidden="true"></i>Listening now</small><strong>{{ l.track.title }}</strong><small>{{ artists(l.track) }}</small></span>
            <i class="fa-solid fa-play fr-now-play" aria-hidden="true"></i>
          </button>
        }
      </div>

      @if (u.topArtists.length) {
        <section class="App__section fr-block">
          <div class="App__section-header"><h2>{{ u.isMe ? 'Your' : 'Their' }} top artists</h2></div>
          <ul class="fr-chips">
            @for (a of u.topArtists; track a) {<li>{{ a }}</li>}
          </ul>
        </section>
      }

      @if (!u.isMe && u.mutual) {
        <section class="App__section fr-block">
          <div class="App__section-header"><h2>Playlists together</h2></div>
          @if (u.playlists.length) {
            <ul class="fr-playlists">
              @for (pl of u.playlists; track pl.id) {
                @let c = cover(pl);
                <li><button class="fr-pl" [attr.data-playlist]="pl.id" (click)="views.open({ kind: 'local-playlist', id: pl.id, title: pl.title })">
                  <span class="fr-pl-cover cover--art" [class]="c.coverClass"><img [src]="c.image" alt="" loading="lazy" /></span>
                  <b>{{ pl.title }}</b><small>{{ pl.count }} {{ pl.count === 1 ? 'song' : 'songs' }} · by {{ pl.isOwner ? 'you' : pl.owner?.displayName }}</small>
                </button></li>
              }
            </ul>
          } @else {
            <p class="App__search-status is-empty">No playlists together yet. Make one above.</p>
          }
        </section>
      }
    }
  `,
})
export class FriendPageComponent {
  readonly view = input.required<View>();
  protected readonly views = inject(ViewService);
  protected readonly friends = inject(FriendsService);
  private readonly api = inject(YtMusicApi);
  private readonly account = inject(AccountService);
  private readonly toast = inject(ToastService);
  private readonly actions = inject(LibraryActionsService);
  private readonly share = inject(ShareService);
  private readonly jam = inject(JamService);
  protected readonly fallback = FALLBACK_IMAGE;
  protected readonly cover = playlistCover;

  protected readonly p = signal<FriendProfile | null>(null);
  protected readonly loading = signal(true);
  protected readonly error = signal<string | null>(null);
  protected readonly busy = signal(false);
  private readonly username = computed(() => String(this.view().id || ''));
  private token = 0;

  constructor() {
    effect(() => {
      this.username();
      this.account.user();
      untracked(() => (this.p.set(null), this.load()));
    });
    const onVisible = () => document.visibilityState === 'visible' && this.load(false);
    document.addEventListener('visibilitychange', onVisible);
    inject(DestroyRef).onDestroy(() => document.removeEventListener('visibilitychange', onVisible));
  }

  async load(spinner = true): Promise<void> {
    const name = this.username();
    if (!name) return;
    const t = ++this.token;
    if (spinner) this.loading.set(true);
    this.error.set(null);
    try {
      const r = await this.api.person(name);
      if (t === this.token) this.p.set(r);
    } catch (e: any) {
      if (t !== this.token) return;
      if (!spinner && this.p()) return; // a background refresh failed: keep what is on screen
      this.error.set(e?.code === 'USER_NOT_FOUND' || e?.status === 404 ? 'No Marrow listener by that name.' : e?.code === 'OFFLINE' ? "Marrow's server isn't reachable right now." : e?.status === 401 || e?.code === 'LOGIN_REQUIRED' ? 'Log in to see friends.' : 'Something went wrong');
    } finally {
      if (t === this.token) this.loading.set(false);
    }
  }

  protected async toggleFollow(): Promise<void> {
    const u = this.p();
    if (!u || this.busy()) return;
    this.busy.set(true);
    const now = await this.friends.toggleFollow(u.username, u.following);
    this.busy.set(false);
    if (now === null) return this.toast.showToast('serverDown');
    this.p.set({ ...u, following: now, mutual: now && u.followsYou, followers: u.followers + (now ? 1 : -1) });
    this.load(false);
  }

  /** Make a playlist together: a new collaborative playlist with this friend (mutual friends only). */
  protected async together(): Promise<void> {
    const u = this.p();
    if (!u || this.busy()) return;
    if (!u.mutual) return this.toast.showToast('collabNotMutual');
    const me = this.account.user();
    const mine = me?.displayName || me?.username || 'Me';
    const title = `${mine} + ${u.displayName || u.username}`.slice(0, 120);
    this.busy.set(true);
    try {
      const pl = await this.api.createTogether(title, [u.username]);
      this.actions.refreshPlaylists();
      this.toast.showToast('collabMade', pl.title);
      this.views.open({ kind: 'local-playlist', id: pl.id, title: pl.title });
    } catch (e: any) {
      this.toast.showToast(e?.code === 'NOT_MUTUAL' ? 'collabNotMutual' : 'serverDown');
    } finally {
      this.busy.set(false);
    }
  }

  /** Invite to Jam: in a Jam → share its invite link; else the Jam page (start one there, then invite). */
  protected async inviteJam(): Promise<void> {
    const j = this.jam.jam();
    if (!j) return this.views.open({ kind: 'jam' });
    await this.share.copy(this.jam.url(j.invitePath), 'Join my Jam on Marrow', { heading: 'Invite to the Jam', subtitle: 'Listen together, in sync' });
  }

  protected matchLine(m: number): string {
    if (m >= 75) return 'Practically the same skeleton.';
    if (m >= 45) return 'Your bones rattle to a lot of the same songs.';
    if (m >= 15) return 'Some overlap: plenty to dig up from each other.';
    return 'Different crypts. Blend them and see what happens.';
  }

  protected thumb = (t: YtTrack) => bestThumb(t.thumbnails || [], 120) || FALLBACK_IMAGE;
  protected artists = (t: YtTrack) => (t.artists || []).map((a) => a.name).join(', ');
}
