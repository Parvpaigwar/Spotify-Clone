// The Log in / Sign up screen. Covers the whole app while nobody is logged in and a login is required
// (AccountService.locked: always on the live website and in the app; in local dev only when the server refuses
// guests). No music plays behind it (PlaySongService checks the same flag). Marrow's look: deep purple, the
// skeleton with headphones, bone details; a split screen on desktop, stacked on phones.
// The gate (2026-12-03, the code is mandatory): while a logged-in listener's email is not verified the same screen
// asks for it (AccountService.gate): 'email' = add an email first, 'code' = the 6-digit code (Resend with a 60 s
// countdown, the spam hint right after a code went out, Change email), then 'password' = "Set your password" for an
// account without one. "Log out" is the only way out: no Skip. While the code step shows, auth/me is re-read every
// 15 s and when the page comes back (an admin may have verified the account: it then opens by itself).
import { Component, DestroyRef, ElementRef, afterNextRender, effect, inject, signal, viewChild } from '@angular/core';
import { AccountService, MIN_PASSWORD_LENGTH, PASSWORD_TOO_SHORT } from '../core/account.service';
import { ApiError } from '../core/ytmusic';
import { LibraryActionsService } from '../browse/library-actions.service';
import { OtpCodeComponent } from './otp-code.component';
import { GoogleButtonComponent } from '../ui/google-button.component';

/** "parvpaigwar@gmail.com" -> "pa•••••••@gmail.com" */
export function maskEmail(email: string): string {
  const [local, domain] = String(email || '').split('@');
  if (!domain) return email;
  const keep = local.length <= 2 ? 1 : 2;
  return `${local.slice(0, keep)}${'•'.repeat(Math.max(3, Math.min(8, local.length - keep)))}@${domain}`;
}

type Tab = 'login' | 'signup';
const RECHECK_MS = 15_000;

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
        <p class="auth-kicker"><i class="fa-solid fa-bone"></i> Marrow Music</p>
        <h2>Music you feel<br />in your bones.</h2>
        <p>Your likes, playlists and late-night lyrics, kept in one crypt.</p>
      </div>
    </div>

    <div class="auth-panel">
      <div class="auth-card">
        <div class="auth-brand">
          <img src="/icons/nocturne-logo.png" alt="" />
          <span>Marrow Music</span>
        </div>

        @switch (account.gate()) {
        @case ('code') {
          @let sentTo = account.user()?.email || '';
          <!-- the mandatory code (signup, or an unverified account after login) -->
          <div class="auth-otp" id="authGate" data-step="code">
            <div class="auth-otp-icon" aria-hidden="true"><i class="fa-solid fa-envelope-open-text"></i><img src="/theme/pinkskull.png" alt="" /></div>
            <h1 id="authTitle">Check your inbox</h1>
            @if (account.codeSentTo()) {
              <p class="auth-sub">We sent a 6-digit code to <b class="auth-otp-email">{{ mask(sentTo) }}</b>. Enter it to verify your email.</p>
            } @else {
              <p class="auth-sub">Verify your email to keep using Marrow: enter the 6-digit code we sent to <b class="auth-otp-email">{{ mask(sentTo) }}</b>, or send a new one.</p>
            }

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
              <!-- re-created after "Change email" (this @else is left meanwhile): a fresh countdown for the new address -->
              <div app-otp-code [justSent]="!!account.codeSentTo()" [spamHint]="!!account.codeSentTo()"></div>
              <div class="auth-otp-links">
                <button type="button" class="auth-ghost" id="otpChangeEmail" (click)="startChange(sentTo)"><i class="fa-solid fa-pen"></i> Change email</button>
                <button type="button" class="auth-ghost" id="gateLogout" (click)="logout()"><i class="fa-solid fa-right-from-bracket"></i> Log out</button>
              </div>
            }
          </div>
        }
        @case ('email') {
          <!-- an older account without an email: add one first, then the code -->
          <div class="auth-otp" id="authGate" data-step="email">
            <div class="auth-otp-icon" aria-hidden="true"><i class="fa-solid fa-envelope"></i><img src="/theme/pinkskull.png" alt="" /></div>
            <h1 id="authTitle">Add your email</h1>
            <p class="auth-sub">Marrow now verifies every account. Add your email and we'll send you a 6-digit code.</p>
            <form (submit)="changeEmail($event)" novalidate>
              <label class="auth-field">
                <span>Email</span>
                <input #newEmail name="newEmail" type="email" autocomplete="email" placeholder="you@example.com"
                  [value]="draft()" (input)="draft.set($any($event.target).value)" />
              </label>
              @if (changeError()) {<p class="auth-error" role="alert"><i class="fa-solid fa-skull"></i> {{ changeError() }}</p>}
              <button class="auth-submit" type="submit" [disabled]="busy() || !draft().trim()">
                @if (busy()) {<i class="fa-solid fa-circle-notch fa-spin"></i>} Send code
              </button>
            </form>
            <div class="auth-otp-links auth-otp-links--end">
              <button type="button" class="auth-ghost" id="gateLogout" (click)="logout()"><i class="fa-solid fa-right-from-bracket"></i> Log out</button>
            </div>
          </div>
        }
        @case ('password') {
          <!-- verified, no password of its own yet (not a Google account) -->
          <div class="auth-otp" id="authGate" data-step="password">
            <p class="auth-verified"><i class="fa-solid fa-circle-check" aria-hidden="true"></i> Email verified</p>
            <h1 id="authTitle">Set your password</h1>
            <p class="auth-sub">You'll use it with your username or email to log in to Marrow.</p>
            <form (submit)="savePassword($event)" novalidate>
              <label class="auth-field">
                <span>Password</span>
                <div class="auth-password">
                  <input #newPass id="gatePassword" name="password" [type]="showPass() ? 'text' : 'password'" autocomplete="new-password" [attr.minlength]="minPass"
                    [value]="pass()" (input)="pass.set($any($event.target).value)" placeholder="••••••••" />
                  <button type="button" class="auth-eye" (click)="showPass.set(!showPass())" [attr.aria-label]="showPass() ? 'Hide password' : 'Show password'">
                    <i [class]="showPass() ? 'fa-regular fa-eye-slash' : 'fa-regular fa-eye'"></i>
                  </button>
                </div>
                <small class="auth-hint">At least {{ minPass }} characters.</small>
              </label>
              <label class="auth-field">
                <span>Confirm password <small>optional</small></span>
                <input id="gatePassword2" name="confirm" [type]="showPass() ? 'text' : 'password'" autocomplete="new-password"
                  [value]="pass2()" (input)="pass2.set($any($event.target).value)" placeholder="••••••••" />
              </label>
              @if (error()) {<p class="auth-error" role="alert"><i class="fa-solid fa-skull"></i> {{ error() }}</p>}
              <button class="auth-submit" type="submit" id="gatePasswordSave" [disabled]="busy() || pass().length < minPass">
                @if (busy()) {<i class="fa-solid fa-circle-notch fa-spin"></i>} Save password
              </button>
            </form>
            <div class="auth-otp-links auth-otp-links--end">
              <button type="button" class="auth-ghost" id="gateLogout" (click)="logout()"><i class="fa-solid fa-right-from-bracket"></i> Log out</button>
            </div>
          </div>
        }
        @default {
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
              <span>Email</span>
              <input name="email" type="email" autocomplete="email" required [value]="email()" (input)="email.set($any($event.target).value)" placeholder="you@example.com" />
              <small class="auth-hint">We'll email you a 6-digit code. You set your password right after.</small>
            </label>
          } @else {
          <label class="auth-field">
            <span>Password</span>
            <div class="auth-password">
              <input name="password" [type]="showPass() ? 'text' : 'password'" required autocomplete="current-password"
                [value]="pass()" (input)="pass.set($any($event.target).value)" placeholder="••••••••" />
              <button type="button" class="auth-eye" (click)="showPass.set(!showPass())" [attr.aria-label]="showPass() ? 'Hide password' : 'Show password'">
                <i [class]="showPass() ? 'fa-regular fa-eye-slash' : 'fa-regular fa-eye'"></i>
              </button>
            </div>
          </label>
          }

          @if (error()) {<p class="auth-error" role="alert"><i class="fa-solid fa-skull"></i> {{ error() }}</p>}

          <button class="auth-submit" type="submit" [disabled]="busy() || !name().trim() || (tab() === 'signup' ? !email().trim() : !pass())">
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
        }
      </div>
      <p class="auth-foot">Free full songs · music is never stored on our servers</p>
    </div>
  `,
})
export class AuthScreenComponent {
  protected readonly account = inject(AccountService);
  private readonly actions = inject(LibraryActionsService);
  private readonly first = viewChild<ElementRef<HTMLInputElement>>('first');
  private readonly newEmail = viewChild<ElementRef<HTMLInputElement>>('newEmail');
  private readonly newPass = viewChild<ElementRef<HTMLInputElement>>('newPass');
  protected readonly mask = maskEmail;

  // the gate's steps
  protected readonly changing = signal(false);
  protected readonly draft = signal('');
  protected readonly changeError = signal<string | null>(null);
  protected readonly pass2 = signal('');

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
    // While the code / email step shows: re-read auth/me every 15 s and when the page comes back to the front
    // (an admin's Verified toggle lets the listener in without a reload). Nothing runs on the Log in form.
    let timer: ReturnType<typeof setInterval> | null = null;
    const onVisible = () => {
      if (document.visibilityState === 'visible') void this.account.recheck();
    };
    const stop = () => {
      if (timer) clearInterval(timer);
      timer = null;
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
    effect(() => {
      const step = this.account.gate();
      stop();
      if (step === 'code' || step === 'email') {
        timer = setInterval(() => void this.account.recheck(), RECHECK_MS);
        document.addEventListener('visibilitychange', onVisible);
        window.addEventListener('focus', onVisible);
      }
      if (step) {
        this.error.set(null);
        this.pass.set('');
        this.pass2.set('');
        this.showPass.set(false);
      }
      if (step === 'password') setTimeout(() => this.newPass()?.nativeElement.focus());
      if (step === 'email') setTimeout(() => this.newEmail()?.nativeElement.focus());
    });
    inject(DestroyRef).onDestroy(stop);
  }

  protected switchTab(tab: Tab): void {
    this.tab.set(tab);
    this.error.set(null);
    setTimeout(() => this.first()?.nativeElement.focus());
  }

  protected async submit(event: Event): Promise<void> {
    event.preventDefault();
    const signup = this.tab() === 'signup';
    if (this.busy() || !this.name().trim() || (signup ? !this.email().trim() : !this.pass())) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      if (signup) await this.account.signup(this.name(), this.email());
      else await this.account.login(this.name(), this.pass());
    } catch (e) {
      this.error.set(this.message(e as ApiError));
    } finally {
      this.busy.set(false);
    }
  }

  protected async savePassword(event: Event): Promise<void> {
    event.preventDefault();
    if (this.busy()) return;
    if (this.pass().length < MIN_PASSWORD_LENGTH) return this.error.set(PASSWORD_TOO_SHORT);
    if (this.pass2() && this.pass2() !== this.pass()) return this.error.set("The two passwords don't match.");
    this.busy.set(true);
    this.error.set(null);
    try {
      await this.account.changePassword('', this.pass()); // the gate closes: app.ts shows the welcome toast
    } catch (e) {
      this.error.set(this.message(e as ApiError));
    } finally {
      this.busy.set(false);
    }
  }

  protected async logout(): Promise<void> {
    await this.account.logout();
    this.actions.refreshPlaylists();
    this.changing.set(false);
    this.tab.set('login');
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
      this.changing.set(false); // a new code component starts (countdown + spam hint) for the new address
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
      case 'EMAIL_REQUIRED':
        return 'Enter your email: we send you a 6-digit code.';
      case 'NOT_VERIFIED':
        return 'Verify your email first.';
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
