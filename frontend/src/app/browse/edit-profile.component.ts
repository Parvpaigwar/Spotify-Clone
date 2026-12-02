import { Component, computed, inject, signal } from '@angular/core';
import { AccountService, MIN_PASSWORD_LENGTH } from '../core/account.service';
import { AvatarComponent } from '../ui/avatar.component';
import { ToastService } from '../ui/toast.service';
import { OtpCodeComponent, OtpVerified } from '../shell/otp-code.component';
import { CoverPickerComponent } from './cover-picker.component';
import { LibraryActionsService } from './library-actions.service';
import { ViewService } from './view.service';

// Edit profile (2026-12-02, developer request: "a proper Edit profile section"): view kind 'edit-profile', opened by
// the Profile page's "Edit profile" button (a normal page = one Back stack entry; Back / ‹ / Android back close it).
// Sections, phone first: Profile picture (the cover picker in avatar mode) · Display name (PATCH auth/profile) ·
// Email (change → the 6-digit code flow, verified state) · Password (POST auth/password, at least 6 characters;
// Google-only accounts: "Set a password") · Google (when linked) · Log out. The player bar is hidden on this page
// (view.service.ts NO_PLAYER_BAR_VIEWS). Styles: src/profile.css ("Edit profile").
@Component({
  selector: 'div[app-edit-profile]',
  host: { class: 'ep-page', id: 'editProfile' },
  imports: [AvatarComponent, CoverPickerComponent, OtpCodeComponent],
  template: `
    <header class="ep-head">
      <p class="pf-kicker">Profile</p>
      <h1 class="ep-title">Edit profile</h1>
    </header>
    @if (account.user(); as u) {
      <!-- Profile picture -->
      <section class="pf-card ep-card ep-pic" id="epPicture" aria-labelledby="epPicH">
        <button type="button" class="ep-pic-btn" aria-label="Change your profile picture" (click)="pickerOpen.set(true)">
          <span class="App__figure ep-pic-figure" app-avatar></span>
          <span class="pf-cam" aria-hidden="true"><i class="fa-solid fa-camera"></i></span>
        </button>
        <div class="ep-pic-text">
          <h2 id="epPicH" class="ep-h">Profile picture</h2>
          <div class="ep-actions">
            <button class="ytm-pill" type="button" id="changeAvatar" [disabled]="picBusy()" (click)="pickerOpen.set(true)"><i class="fa-solid fa-camera" aria-hidden="true"></i> Change</button>
            @if (account.avatar()) {<button class="ytm-pill" type="button" id="removeAvatar" [disabled]="picBusy()" (click)="setPicture(null)">Remove</button>}
          </div>
          @if (picError()) {<p class="ytm-sub ytm-bad-text" role="alert">{{ picError() }}</p>}
        </div>
      </section>

      <!-- Display name -->
      <section class="pf-card ep-card" id="epName">
        <h2 class="ep-h">Display name</h2>
        <p class="ep-sub">Shown on your profile and to friends. Your username stays <b>{{ u.username }}</b>.</p>
        <form class="ep-form" (submit)="saveName($event)">
          <input class="ytm-input" id="epNameInput" name="displayName" autocomplete="nickname" maxlength="40" [placeholder]="u.username"
                 [value]="nameDraft() ?? (u.displayName || '')" (input)="nameDraft.set($any($event.target).value)" />
          <button class="ytm-pill ytm-pill--primary" type="submit" id="epNameSave" [disabled]="nameBusy() || !nameChanged()">Save</button>
        </form>
        @if (nameError()) {<p class="ytm-sub ytm-bad-text" role="alert">{{ nameError() }}</p>}
      </section>

      <!-- Email -->
      <section class="pf-card ep-card" id="accountEmail">
        <h2 class="ep-h">Email</h2>
        @if (u.email && !emailEditing()) {
          <p class="pf-email ep-email" id="profileEmailEdit">
            <i class="fa-solid fa-envelope" aria-hidden="true"></i> <span>{{ u.email }}</span>
            @if (u.emailVerified) {<span class="ytm-email-badge is-verified" data-verified="true"><i class="fa-solid fa-circle-check" aria-hidden="true"></i> Verified</span>}
            @else {<span class="ytm-email-badge" data-verified="false">Not verified</span>}
          </p>
          <div class="ep-actions">
            @if (!u.emailVerified) {
              <button class="ytm-pill ytm-pill--primary" type="button" id="enterCode" [class.is-active]="codeOpen()" (click)="toggleCode()"><i class="fa-solid fa-key" aria-hidden="true"></i> Enter code</button>
              <button class="ytm-pill" type="button" id="resendVerify" [disabled]="emailBusy()" (click)="resendVerification()">Send a new code</button>
            }
            <button class="ytm-pill" type="button" id="changeEmail" (click)="startEmailEdit(u.email)">Change email</button>
          </div>
          @if (!u.emailVerified && codeOpen()) {
            <div class="ytm-otp" id="settingsOtp">
              <p class="ytm-sub">Type the 6-digit code from the email we sent to <b>{{ u.email }}</b> (codes live 10 minutes).</p>
              <div app-otp-code variant="inline" [showResend]="false" [autofocus]="!account.locked()" (verified)="codeVerified($event)"></div>
            </div>
          }
          @if (!u.emailVerified) {<p class="ep-sub">Check your inbox (and spam): a verified email gets you back in if you forget your password.</p>}
        } @else {
          @if (!u.email) {<p class="ep-sub">Add an email so you can always get back into your account.</p>}
          <form class="ep-form" (submit)="saveEmail($event)">
            <input class="ytm-input" name="newEmail" type="email" autocomplete="email" placeholder="Your email" [value]="emailDraft()" (input)="emailDraft.set($any($event.target).value)" required />
            <button class="ytm-pill ytm-pill--primary" type="submit" [disabled]="emailBusy() || !emailDraft().trim()">{{ u.email ? 'Save email' : 'Add email' }}</button>
            @if (u.email) {<button class="ytm-pill" type="button" (click)="emailEditing.set(false); emailError.set(null)">Cancel</button>}
          </form>
          @if (u.email) {<p class="ep-sub">We'll send a 6-digit code to the new address.</p>}
        }
        @if (emailError()) {<p class="ytm-sub ytm-bad-text" role="alert">{{ emailError() }}</p>}
      </section>

      <!-- Password -->
      <section class="pf-card ep-card" id="epPassword">
        <h2 class="ep-h">{{ u.hasPassword === false ? 'Set a password' : 'Password' }}</h2>
        @if (u.hasPassword === false) {<p class="ep-sub">You sign in with Google. Set a password to also log in with your username or email.</p>}
        @if (!pwOpen()) {
          <button class="ytm-pill" type="button" id="epPwOpen" (click)="pwOpen.set(true); pwError.set(null)"><i class="fa-solid fa-key" aria-hidden="true"></i> {{ u.hasPassword === false ? 'Set a password' : 'Change password' }}</button>
        } @else {
          <form class="ep-form ep-form--stack" (submit)="savePassword($event)">
            @if (u.hasPassword !== false) {
              <input class="ytm-input" id="epPwCurrent" name="current" type="password" autocomplete="current-password" placeholder="Current password" [value]="pwCurrent()" (input)="pwCurrent.set($any($event.target).value)" required />
            }
            <input class="ytm-input" id="epPwNew" name="password" type="password" autocomplete="new-password" [attr.minlength]="minPass" placeholder="New password" [value]="pwNew()" (input)="pwNew.set($any($event.target).value)" required />
            <p class="ep-sub">At least {{ minPass }} characters. Other devices will be logged out.</p>
            <div class="ep-actions">
              <button class="ytm-pill ytm-pill--primary" type="submit" id="epPwSave" [disabled]="pwBusy() || pwNew().length < minPass || (u.hasPassword !== false && !pwCurrent())">Save password</button>
              <button class="ytm-pill" type="button" (click)="closePassword()">Cancel</button>
            </div>
          </form>
        }
        @if (pwError()) {<p class="ytm-sub ytm-bad-text" role="alert">{{ pwError() }}</p>}
      </section>

      <!-- Google -->
      @if (u.google; as g) {
        <section class="pf-card ep-card" id="epGoogle">
          <h2 class="ep-h">Connected account</h2>
          <p class="ep-google"><span class="ep-g" aria-hidden="true">G</span><span><b>Google</b><small>{{ g.email || 'Connected' }}</small></span><i class="fa-solid fa-circle-check" aria-label="Connected"></i></p>
        </section>
      }

      <button class="ytm-pill ep-logout" type="button" id="logoutButton" (click)="logout()"><i class="fa-solid fa-right-from-bracket" aria-hidden="true"></i> Log out</button>

      @if (pickerOpen()) {
        <app-cover-picker mode="avatar" heading="Choose your profile picture" [current]="account.avatar()"
                          (save)="setPicture($event)" (remove)="setPicture(null)" (cancel)="pickerOpen.set(false)" />
      }
    } @else {
      <section class="pf-card ep-card">
        <p class="ep-sub">Log in to edit your profile.</p>
        <button class="ytm-pill ytm-pill--primary" type="button" (click)="views.back()">Back to Profile</button>
      </section>
    }
  `,
})
export class EditProfileComponent {
  protected readonly account = inject(AccountService);
  protected readonly views = inject(ViewService);
  private readonly toast = inject(ToastService);
  private readonly actions = inject(LibraryActionsService);
  protected readonly minPass = MIN_PASSWORD_LENGTH;

  // picture
  protected readonly pickerOpen = signal(false);
  protected readonly picBusy = signal(false);
  protected readonly picError = signal<string | null>(null);

  // display name (null = not edited yet: the field shows the saved name)
  protected readonly nameDraft = signal<string | null>(null);
  protected readonly nameBusy = signal(false);
  protected readonly nameError = signal<string | null>(null);
  protected readonly nameChanged = computed(() => {
    const d = this.nameDraft();
    return d !== null && d.trim().replace(/\s+/g, ' ') !== (this.account.user()?.displayName || '');
  });

  // email
  protected readonly emailEditing = signal(false);
  protected readonly emailDraft = signal('');
  protected readonly emailBusy = signal(false);
  protected readonly emailError = signal<string | null>(null);
  private readonly codeToggle = signal(false);
  protected readonly codeOpen = computed(() => this.codeToggle() || !!this.account.otpPending());

  // password
  protected readonly pwOpen = signal(false);
  protected readonly pwCurrent = signal('');
  protected readonly pwNew = signal('');
  protected readonly pwBusy = signal(false);
  protected readonly pwError = signal<string | null>(null);

  private problem(e: any): string {
    if (e?.code === 'OFFLINE') return "Marrow's server isn't reachable.";
    return e?.message || "That didn't work.";
  }

  protected async setPicture(avatar: string | null): Promise<void> {
    this.pickerOpen.set(false);
    this.picBusy.set(true);
    this.picError.set(null);
    try {
      await this.account.setAvatar(avatar);
    } catch (e: any) {
      this.picError.set(e?.code === 'PAYLOAD_TOO_LARGE' ? 'That picture is too big (400 KB at most).' : e?.message || "The picture couldn't be saved.");
    } finally {
      this.picBusy.set(false);
    }
  }

  protected async saveName(event: Event): Promise<void> {
    event.preventDefault();
    if (this.nameBusy() || !this.nameChanged()) return;
    this.nameBusy.set(true);
    this.nameError.set(null);
    try {
      await this.account.setDisplayName(this.nameDraft() || '');
      this.nameDraft.set(null);
      this.toast.showToast('profileSaved');
    } catch (e) {
      this.nameError.set(this.problem(e));
    } finally {
      this.nameBusy.set(false);
    }
  }

  protected toggleCode(): void {
    const open = !this.codeOpen();
    this.codeToggle.set(open);
    if (!open) this.account.finishOtp();
  }

  protected codeVerified(_: OtpVerified): void {
    this.actions.refreshPlaylists();
    this.toast.showToast('emailVerified');
    this.codeToggle.set(false);
    this.account.finishOtp();
  }

  protected startEmailEdit(current: string): void {
    this.emailDraft.set(current || '');
    this.emailError.set(null);
    this.emailEditing.set(true);
  }

  private emailProblem(e: any): string {
    if (e?.code === 'RATE_LIMITED') return 'One email per minute. Check your inbox (and spam) first.';
    return this.problem(e);
  }

  protected async saveEmail(event: Event): Promise<void> {
    event.preventDefault();
    if (this.emailBusy()) return;
    this.emailBusy.set(true);
    this.emailError.set(null);
    try {
      await this.account.setEmail(this.emailDraft());
      this.emailEditing.set(false);
      this.codeToggle.set(true); // the code is on its way: the boxes are ready
      this.toast.showToast('verifySent', this.account.user()?.email || 'your inbox');
    } catch (e) {
      this.emailError.set(this.emailProblem(e));
    } finally {
      this.emailBusy.set(false);
    }
  }

  protected async resendVerification(): Promise<void> {
    if (this.emailBusy()) return;
    this.emailBusy.set(true);
    this.emailError.set(null);
    try {
      await this.account.resendVerification();
      this.toast.showToast('verifySent', this.account.user()?.email || 'your inbox');
    } catch (e: any) {
      if (e?.code === 'ALREADY_VERIFIED') await this.account.refresh().catch(() => {});
      else this.emailError.set(this.emailProblem(e));
    } finally {
      this.emailBusy.set(false);
    }
  }

  protected closePassword(): void {
    this.pwOpen.set(false);
    this.pwCurrent.set('');
    this.pwNew.set('');
    this.pwError.set(null);
  }

  protected async savePassword(event: Event): Promise<void> {
    event.preventDefault();
    if (this.pwBusy()) return;
    this.pwBusy.set(true);
    this.pwError.set(null);
    try {
      await this.account.changePassword(this.pwCurrent(), this.pwNew());
      this.closePassword();
      this.toast.showToast('passwordChanged');
    } catch (e) {
      this.pwError.set(this.problem(e));
    } finally {
      this.pwBusy.set(false);
    }
  }

  protected async logout(): Promise<void> {
    await this.account.logout();
    this.actions.refreshPlaylists();
    this.views.back(); // the Profile page (logged out: its Log in form)
  }
}
