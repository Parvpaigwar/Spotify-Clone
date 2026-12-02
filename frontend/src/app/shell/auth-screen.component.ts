// The Log in / Sign up screen. Covers the whole app while nobody is logged in and a login is required
// (AccountService.locked: always on the live website and in the app; in local dev only when the server refuses
// guests). No music plays behind it (PlaySongService checks the same flag). Marrow's look: deep purple, the
// skeleton with headphones, bone details; a split screen on desktop, stacked on phones.
// Right after signing up with an email the card turns into the "Check your inbox" step (AccountService.otpPending):
// the 6-digit code (otp-code.component.ts), "Change email" and "Skip for now" (enters the app unverified).
import { Component, ElementRef, afterNextRender, inject, signal, viewChild } from '@angular/core';
import { AccountService, MIN_PASSWORD_LENGTH, PASSWORD_TOO_SHORT } from '../core/account.service';
import { ApiError } from '../core/ytmusic';
import { LibraryActionsService } from '../browse/library-actions.service';
import { ToastService } from '../ui/toast.service';
import { OtpCodeComponent, OtpVerified } from './otp-code.component';
import { GoogleButtonComponent } from '../ui/google-button.component';

/** "parvpaigwar@gmail.com" -> "pa•••••••@gmail.com" */
export function maskEmail(email: string): string {
  const [local, domain] = String(email || '').split('@');
  if (!domain) return email;
  const keep = local.length <= 2 ? 1 : 2;
  return `${local.slice(0, keep)}${'•'.repeat(Math.max(3, Math.min(8, local.length - keep)))}@${domain}`;
}

type Tab = 'login' | 'signup';

@Component({
  selector: 'section[app-auth-screen]',
  imports: [OtpCodeComponent, GoogleButtonComponent],
  host: { class: 'auth', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'authTitle' },
  template: `
    <div class="auth-art" aria-hidden="true">
      <div class="auth-glow"></div>
      <img class="auth-skeleton" src="/theme/skeleton.png" alt="" />
      <img class="auth-pin auth-pin--1" src="/theme/pins/vinyl-skull.webp" alt="" />
      <img class="auth-pin auth-pin--2" src="/theme/pins/red-headphones.webp" alt="" />
      <img class="auth-pin auth-pin--3" src="/theme/pins/moon-guitar.webp" alt="" />
      <div class="auth-art-copy">
        <p class="auth-kicker"><i class="fa-solid fa-bone"></i> Marrow</p>
        <h2>Music you feel<br />in your bones.</h2>
        <p>Your likes, playlists and late-night lyrics, kept in one crypt.</p>
      </div>
    </div>

    <div class="auth-panel">
      <div class="auth-card">
        <div class="auth-brand">
          <img src="/icons/nocturne-logo.png" alt="" />
          <span>Marrow</span>
        </div>

        @if (account.otpPending(); as sentTo) {
          <!-- step 2 after signing up: the 6-digit code from the email -->
          <div class="auth-otp">
            <div class="auth-otp-icon" aria-hidden="true"><i class="fa-solid fa-envelope-open-text"></i><img src="/theme/pinkskull.png" alt="" /></div>
            <h1 id="authTitle">Check your inbox</h1>
            <p class="auth-sub">We sent a 6-digit code to <b class="auth-otp-email">{{ mask(sentTo) }}</b>. Enter it to verify your email and get 3 starter playlists.</p>

            @if (changing()) {
              <form class="auth-otp-change" (submit)="changeEmail($event)" novalidate>
                <label class="auth-field">
                  <span>New email</span>
                  <input #newEmail name="newEmail" type="email" autocomplete="email" placeholder="you@example.com"
                    [value]="draft()" (input)="draft.set($any($event.target).value)" />
                </label>
                @if (changeError()) {<p class="auth-error" role="alert"><i class="fa-solid fa-skull"></i> {{ changeError() }}</p>}
                <div class="auth-otp-row">
                  <button class="auth-submit auth-submit--small" type="submit" [disabled]="busy() || !draft().trim()">
                    @if (busy()) {<i class="fa-solid fa-circle-notch fa-spin"></i>} Send code
                  </button>
                  <button class="auth-ghost" type="button" (click)="changing.set(false); changeError.set(null)">Cancel</button>
                </div>
              </form>
            } @else {
              <div app-otp-code [justSent]="true" (verified)="onVerified($event)"></div>
              @if (!justVerified()) {
              <div class="auth-otp-links">
                <button type="button" class="auth-ghost" id="otpChangeEmail" (click)="startChange(sentTo)"><i class="fa-solid fa-pen"></i> Change email</button>
                <button type="button" class="auth-ghost" id="otpSkip" (click)="skip()">Skip for now <i class="fa-solid fa-arrow-right"></i></button>
              </div>
              }
            }
          </div>
        } @else {
        <h1 id="authTitle">{{ tab() === 'login' ? 'Welcome back' : 'Dig your own grave' }}</h1>
        <p class="auth-sub">{{ tab() === 'login' ? 'Log in to keep listening.' : 'Create an account to start listening.' }}</p>

        <div class="auth-tabs" role="tablist">
          <button type="button" role="tab" [attr.aria-selected]="tab() === 'login'" [class.is-active]="tab() === 'login'" (click)="switchTab('login')">Log in</button>
          <button type="button" role="tab" [attr.aria-selected]="tab() === 'signup'" [class.is-active]="tab() === 'signup'" (click)="switchTab('signup')">Sign up</button>
        </div>

        <form (submit)="submit($event)" novalidate>
          <label class="auth-field">
            <span>{{ tab() === 'login' ? 'Email or username' : 'Username' }}</span>
            <input #first name="username" [attr.autocomplete]="tab() === 'login' ? 'username' : 'username'" required
              [value]="name()" (input)="name.set($any($event.target).value)"
              [placeholder]="tab() === 'login' ? 'you@example.com' : 'nightcrawler'" />
          </label>

          @if (tab() === 'signup') {
            <label class="auth-field">
              <span>Email <small>verify it to get 3 starter playlists</small></span>
              <input name="email" type="email" autocomplete="email" [value]="email()" (input)="email.set($any($event.target).value)" placeholder="you@example.com" />
            </label>
          }

          <label class="auth-field">
            <span>Password</span>
            <div class="auth-password">
              <input name="password" [type]="showPass() ? 'text' : 'password'" required
                [attr.autocomplete]="tab() === 'signup' ? 'new-password' : 'current-password'"
                [attr.minlength]="tab() === 'signup' ? minPass : null"
                [value]="pass()" (input)="pass.set($any($event.target).value)" placeholder="••••••••" />
              <button type="button" class="auth-eye" (click)="showPass.set(!showPass())" [attr.aria-label]="showPass() ? 'Hide password' : 'Show password'">
                <i [class]="showPass() ? 'fa-regular fa-eye-slash' : 'fa-regular fa-eye'"></i>
              </button>
            </div>
            @if (tab() === 'signup') {<small class="auth-hint">At least {{ minPass }} characters.</small>}
          </label>

          @if (error()) {<p class="auth-error" role="alert"><i class="fa-solid fa-skull"></i> {{ error() }}</p>}

          <button class="auth-submit" type="submit" [disabled]="busy() || !name().trim() || !pass()">
            @if (busy()) {<i class="fa-solid fa-circle-notch fa-spin"></i>}
            {{ tab() === 'login' ? 'Log in' : 'Create account' }}
          </button>
        </form>

        <!-- Continue with Google: signs in or creates the account; no code step (Google verified the email) -->
        <div app-google-button></div>

        <p class="auth-switch">
          @if (tab() === 'login') {New to Marrow? <button type="button" (click)="switchTab('signup')">Create an account</button>}
          @else {Already have an account? <button type="button" (click)="switchTab('login')">Log in</button>}
        </p>
        }
      </div>
      <p class="auth-foot">A research project · music is never stored on our servers</p>
    </div>
  `,
})
export class AuthScreenComponent {
  protected readonly account = inject(AccountService);
  private readonly actions = inject(LibraryActionsService);
  private readonly toast = inject(ToastService);
  private readonly first = viewChild<ElementRef<HTMLInputElement>>('first');
  private readonly newEmail = viewChild<ElementRef<HTMLInputElement>>('newEmail');
  protected readonly mask = maskEmail;

  // the code step
  protected readonly changing = signal(false);
  protected readonly draft = signal('');
  protected readonly changeError = signal<string | null>(null);
  protected readonly justVerified = signal(false);

  protected readonly tab = signal<Tab>('login');
  protected readonly name = signal('');
  protected readonly email = signal('');
  protected readonly pass = signal('');
  protected readonly minPass = MIN_PASSWORD_LENGTH;
  protected readonly showPass = signal(false);
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);

  constructor() {
    afterNextRender(() => this.first()?.nativeElement.focus());
  }

  protected switchTab(tab: Tab): void {
    this.tab.set(tab);
    this.error.set(null);
    setTimeout(() => this.first()?.nativeElement.focus());
  }

  protected async submit(event: Event): Promise<void> {
    event.preventDefault();
    if (this.busy() || !this.name().trim() || !this.pass()) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      if (this.tab() === 'signup') await this.account.signup(this.name(), this.pass(), this.email());
      else await this.account.login(this.name(), this.pass());
    } catch (e) {
      this.error.set(this.message(e as ApiError));
    } finally {
      this.busy.set(false);
    }
  }

  protected onVerified({ starterPlaylists }: OtpVerified): void {
    this.actions.refreshPlaylists();
    this.toast.showToast(starterPlaylists.length ? 'emailVerified' : 'emailVerifiedAgain');
    this.justVerified.set(true);
    setTimeout(() => this.account.finishOtp(), 900); // let the "Verified" state show for a moment
  }

  protected skip(): void {
    this.account.finishOtp();
  }

  protected startChange(current: string): void {
    this.draft.set(current);
    this.changeError.set(null);
    this.changing.set(true);
    setTimeout(() => this.newEmail()?.nativeElement.select());
  }

  protected async changeEmail(event: Event): Promise<void> {
    event.preventDefault();
    if (this.busy() || !this.draft().trim()) return;
    this.busy.set(true);
    this.changeError.set(null);
    try {
      await this.account.setEmail(this.draft());
      this.changing.set(false); // a new code component starts (countdown included) for the new address
    } catch (e) {
      const err = e as ApiError;
      this.changeError.set(err?.code === 'RATE_LIMITED' ? 'One code per minute: wait a moment, then try again.' : this.message(err));
    } finally {
      this.busy.set(false);
    }
  }

  private message(e: ApiError): string {
    switch (e?.code) {
      case 'INVALID_CREDENTIALS':
        return "Those bones don't match: check your email/username and password.";
      case 'USERNAME_TAKEN':
        return 'That username is already taken. Try another one.';
      case 'EMAIL_TAKEN':
        return 'An account with this email already exists. Log in instead.';
      case 'INVALID_USERNAME':
        return 'Usernames use letters, numbers, dots, dashes or underscores (up to 30).';
      case 'INVALID_EMAIL':
        return "That email doesn't look right.";
      case 'WEAK_PASSWORD':
        return PASSWORD_TOO_SHORT;
      case 'OFFLINE':
        return "Marrow's server isn't reachable. Check your connection and try again.";
      default:
        return e?.message || 'Something went wrong. Try again.';
    }
  }
}
