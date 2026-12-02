import { Component, computed, inject, input, signal } from '@angular/core';
import { AccountService } from '../core/account.service';
import { AvatarComponent } from '../ui/avatar.component';
import { CoverPickerComponent } from './cover-picker.component';

// Profile page hero: the big round profile picture (tap = "Change picture": the playlist cover picker in avatar
// mode: Upload / skull grid / Random skull / Remove) beside the projected name / email / actions. Logged in → saved
// on the account (POST auth/avatar); logged out / guest → kept in this browser only (marrowAvatarLS), with a hint.
@Component({
  selector: 'div[app-profile-picture]',
  host: { class: 'mw-profile-pic', id: 'profilePicture' },
  imports: [AvatarComponent, CoverPickerComponent],
  template: `
    <button type="button" class="mw-profile-pic-btn" aria-label="Change your profile picture" title="Change picture" (click)="open.set(true)">
      <span class="App__figure mw-profile-pic-figure" app-avatar></span>
      <span class="pf-cam" aria-hidden="true"><i class="fa-solid fa-camera"></i></span>
    </button>
    <div class="mw-profile-pic-text">
      <ng-content />
      <div class="pf-actions">
        @if (showChange()) {<button class="ytm-pill" type="button" id="changeAvatar" [disabled]="busy()" (click)="open.set(true)"><i class="fa-solid fa-camera" aria-hidden="true"></i> Change picture</button>}
        <ng-content select="[pf-actions]" />
      </div>
      @if (account.avatar() && local()) {<p class="pf-note">Your picture is kept in this browser only. Log in to keep it on every device.</p>}
      @if (error()) {<p class="ytm-sub ytm-bad-text" role="alert">{{ error() }}</p>}
    </div>
    @if (open()) {
      <app-cover-picker mode="avatar" heading="Choose your profile picture" [current]="account.avatar()"
                        [hint]="local() ? 'Log in to keep it on every device.' : ''"
                        (save)="set($event)" (remove)="set(null)" (cancel)="open.set(false)" />
    }
  `,
})
export class ProfilePictureComponent {
  protected readonly account = inject(AccountService);
  /** The "Change picture" pill (logged out); logged in, the Profile shows "Edit profile" instead (edit-profile page). */
  readonly showChange = input(true);
  protected readonly open = signal(false);
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  /** Logged out (or the server refused: guest) → the picture lives in this browser only. */
  protected readonly local = computed(() => !this.account.user());

  protected async set(avatar: string | null): Promise<void> {
    this.open.set(false);
    this.busy.set(true);
    this.error.set(null);
    try {
      await this.account.setAvatar(avatar);
    } catch (e: any) {
      this.error.set(e?.code === 'PAYLOAD_TOO_LARGE' ? 'That picture is too big (400 KB at most).' : e?.message || "The picture couldn't be saved.");
    } finally {
      this.busy.set(false);
    }
  }
}
