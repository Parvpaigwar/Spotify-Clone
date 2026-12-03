// The 6-digit email code: six single-digit boxes (auto-advance, backspace, arrows, paste / SMS-style autofill of
// the whole code), Verify, clear error states and "Resend code" with a 60 s countdown. Used by the Log in /
// Sign up screen right after signing up (shell/auth-screen.component.ts) and by the Settings page's account
// section ("Enter code"). POST auth/verify-code: max 5 wrong tries per code, codes live 10 minutes
// (backend/services/email_verification.py). Styles: src/auth.css (.otp-*).
import { Component, DestroyRef, ElementRef, afterNextRender, inject, input, output, signal, viewChildren } from '@angular/core';
import { AccountService } from '../core/account.service';
import { ApiError, MarrowUser } from '../core/ytmusic';

const LENGTH = 6;
const RESEND_SECONDS = 60;

export interface OtpVerified {
  user: MarrowUser;
  starterPlaylists: { id: number; title: string }[];
}

@Component({
  selector: 'div[app-otp-code]',
  host: { class: 'otp', '[class.otp--inline]': "variant() === 'inline'", '[class.is-shaking]': 'shaking()' },
  template: `
    <form class="otp-form" (submit)="submit($event)" novalidate>
      <div class="otp-boxes" role="group" aria-label="6-digit code" (paste)="onPaste($event)">
        @for (d of digits(); track $index) {
          <input #box class="otp-box" [class.is-filled]="!!d" [class.is-bad]="!!error() && !d"
            type="text" inputmode="numeric" pattern="[0-9]*" maxlength="6"
            [attr.autocomplete]="$index === 0 ? 'one-time-code' : 'off'"
            [attr.name]="$index === 0 ? 'otp' : null"
            [attr.aria-label]="'Digit ' + ($index + 1)"
            [disabled]="busy() || dead() || done()"
            [value]="d" (input)="onInput($index, $event)" (keydown)="onKey($index, $event)" (focus)="select($event)" />
        }
      </div>

      @if (done()) {
        <p class="otp-msg otp-msg--ok" role="status"><i class="fa-solid fa-circle-check"></i> Verified. Your bones are dug up.</p>
      } @else if (error()) {
        <p class="otp-msg otp-msg--bad" role="alert"><i class="fa-solid fa-skull"></i> {{ error() }}</p>
      } @else if (info()) {
        <p class="otp-msg" role="status"><i class="fa-solid fa-envelope-open-text"></i> {{ info() }}</p>
      }

      @if (!done()) {
        <button class="otp-verify" type="submit" [disabled]="busy() || dead() || code().length < 6">
          @if (busy()) {<i class="fa-solid fa-circle-notch fa-spin"></i>}
          Verify
        </button>
      }
    </form>

    @if ((spamHint() || resent()) && !done()) {
      <p class="otp-spam" id="otpSpamHint"><i class="fa-solid fa-circle-info" aria-hidden="true"></i> Can't find it? Please check your Spam folder for the Marrow Music code.</p>
    }

    @if (showResend() && !done()) {
      <p class="otp-resend">
        {{ justSent() || resent() ? "Didn't get it?" : 'Need a code?' }}
        @if (countdown() > 0) {<span class="otp-wait">Resend code in <b>{{ countdown() }}s</b></span>}
        @else {<button type="button" class="otp-link" [disabled]="sending()" (click)="resend()">{{ justSent() || resent() ? 'Resend code' : 'Send a code' }}</button>}
      </p>
    }
  `,
})
export class OtpCodeComponent {
  private readonly account = inject(AccountService);
  private readonly boxes = viewChildren<ElementRef<HTMLInputElement>>('box');

  /** 'card' = the Log in screen, 'inline' = Settings. */
  readonly variant = input<'card' | 'inline'>('card');
  /** The code was just sent (signup): start the resend countdown right away. */
  readonly justSent = input(false);
  readonly showResend = input(true);
  readonly autofocus = input(true);
  /** A code was just sent (signup / change email): show the spam hint under the boxes (also after "Resend code"). */
  readonly spamHint = input(false);
  readonly verified = output<OtpVerified>();

  protected readonly digits = signal<string[]>(Array(LENGTH).fill(''));
  protected readonly busy = signal(false);
  protected readonly sending = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly info = signal<string | null>(null);
  /** The code can't be used any more (5 wrong tries / expired / none waiting): only "Resend code" helps. */
  protected readonly dead = signal(false);
  protected readonly done = signal(false);
  protected readonly shaking = signal(false);
  protected readonly countdown = signal(0);
  protected readonly resent = signal(false);
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor() {
    inject(DestroyRef).onDestroy(() => this.stopTimer());
    afterNextRender(() => {
      if (this.justSent()) this.startCountdown();
      if (this.autofocus()) this.focus(0);
    });
  }

  protected code(): string {
    return this.digits().join('');
  }

  /** Clear the boxes and focus the first one (also after "Change email"). */
  reset(info: string | null = null, justSent = false): void {
    this.clearBoxes();
    this.error.set(null);
    this.info.set(info);
    this.dead.set(false);
    this.done.set(false);
    if (justSent) this.startCountdown();
    setTimeout(() => this.focus(0));
  }

  protected select(event: Event): void {
    (event.target as HTMLInputElement).select();
  }

  protected onInput(index: number, event: Event): void {
    const el = event.target as HTMLInputElement;
    let typed = el.value.replace(/\D/g, '');
    const old = this.digits()[index];
    if (typed.length === 2 && old && typed.includes(old)) typed = typed.replace(old, ''); // typed next to the old digit
    if (typed.length > 1) {
      this.fill(index, typed); // autofill of the whole code / fast typing
      return;
    }
    this.setDigit(index, typed);
    el.value = typed;
    if (typed && index < LENGTH - 1) this.focus(index + 1);
    this.afterChange();
  }

  protected onKey(index: number, event: KeyboardEvent): void {
    const key = event.key;
    if (key === 'Backspace') {
      event.preventDefault();
      if (this.digits()[index]) this.setDigit(index, '');
      else if (index > 0) {
        this.setDigit(index - 1, '');
        this.focus(index - 1);
      }
      this.error.set(null);
    } else if (key === 'Delete') {
      event.preventDefault();
      this.setDigit(index, '');
    } else if (key === 'ArrowLeft' && index > 0) {
      event.preventDefault();
      this.focus(index - 1);
    } else if (key === 'ArrowRight' && index < LENGTH - 1) {
      event.preventDefault();
      this.focus(index + 1);
    } else if (/^\d$/.test(key) && this.digits()[index] === key && index < LENGTH - 1) {
      // same digit again: the input event wouldn't change anything, still move on
      event.preventDefault();
      this.focus(index + 1);
    }
  }

  protected onPaste(event: ClipboardEvent): void {
    const text = (event.clipboardData?.getData('text') || '').replace(/\D/g, '');
    if (!text) return;
    event.preventDefault();
    const start = text.length >= LENGTH ? 0 : this.boxes().findIndex((b) => b.nativeElement === document.activeElement);
    this.fill(Math.max(0, start), text);
  }

  private fill(start: number, text: string): void {
    const next = [...this.digits()];
    let i = start;
    for (const ch of text.slice(0, LENGTH - start)) next[i++] = ch;
    this.digits.set(next);
    this.boxes().forEach((b, n) => (b.nativeElement.value = next[n]));
    this.focus(Math.min(i, LENGTH - 1));
    this.afterChange();
  }

  private setDigit(index: number, value: string): void {
    const next = [...this.digits()];
    next[index] = value;
    this.digits.set(next);
    // write the box too: typing sets el.value directly, so the [value] binding may still hold its old '' and skip
    // the DOM write when the digit goes back to '' (Backspace left the digits on screen; found 2026-12-03)
    const el = this.boxes()[index]?.nativeElement;
    if (el && el.value !== value) el.value = value;
  }

  private clearBoxes(): void {
    this.digits.set(Array(LENGTH).fill(''));
    this.boxes().forEach((b) => (b.nativeElement.value = ''));
  }

  private afterChange(): void {
    this.error.set(null);
    if (this.code().length === LENGTH) void this.verify();
  }

  private focus(index: number): void {
    const el = this.boxes()[index]?.nativeElement;
    if (el && !el.disabled) {
      el.focus();
      el.select();
    }
  }

  protected submit(event: Event): void {
    event.preventDefault();
    void this.verify();
  }

  private async verify(): Promise<void> {
    if (this.busy() || this.dead() || this.done() || this.code().length < LENGTH) return;
    this.busy.set(true);
    this.error.set(null);
    this.info.set(null);
    try {
      const res = await this.account.verifyCode(this.code());
      this.done.set(true);
      this.stopTimer();
      this.verified.emit(res);
    } catch (e) {
      const err = e as ApiError;
      if (err?.code === 'ALREADY_VERIFIED') {
        await this.account.refresh().catch(() => {});
        this.done.set(true);
        const user = this.account.user();
        if (user) this.verified.emit({ user, starterPlaylists: [] });
        return;
      }
      this.error.set(this.message(err));
      if (['TOO_MANY_ATTEMPTS', 'CODE_EXPIRED', 'NO_CODE', 'NO_EMAIL'].includes(err?.code)) this.dead.set(true);
      this.clearBoxes();
      this.shake();
    } finally {
      this.busy.set(false);
      if (!this.dead() && !this.done()) setTimeout(() => this.focus(0));
    }
  }

  private message(e: ApiError): string {
    switch (e?.code) {
      case 'CODE_INVALID': {
        const left = Number(e.details?.['attemptsLeft']);
        return Number.isFinite(left)
          ? `That code isn't right. ${left} ${left === 1 ? 'try' : 'tries'} left.`
          : "That code isn't right.";
      }
      case 'TOO_MANY_ATTEMPTS':
        return 'Too many wrong tries: this code is buried. Send a new one.';
      case 'CODE_EXPIRED':
        return 'This code has expired (codes live 10 minutes). Send a new one.';
      case 'NO_CODE':
        return 'No code is waiting for this email. Send a new one.';
      case 'NO_EMAIL':
        return 'Add an email address first.';
      case 'OFFLINE':
        return "Marrow's server isn't reachable. Check your connection and try again.";
      default:
        return e?.message || 'Something went wrong. Try again.';
    }
  }

  protected async resend(): Promise<void> {
    if (this.sending() || this.countdown() > 0) return;
    this.sending.set(true);
    try {
      await this.account.resendVerification();
      this.resent.set(true);
      this.reset('A fresh code is on its way. Check your inbox.', true);
    } catch (e) {
      const err = e as ApiError;
      if (err?.code === 'ALREADY_VERIFIED') {
        await this.account.refresh().catch(() => {});
        this.done.set(true);
        const user = this.account.user();
        if (user) this.verified.emit({ user, starterPlaylists: [] });
      } else if (err?.code === 'RATE_LIMITED') {
        this.error.set('One code per minute. Check your inbox (and spam) first.');
        this.startCountdown();
      } else {
        this.error.set(this.message(err));
      }
    } finally {
      this.sending.set(false);
    }
  }

  private startCountdown(): void {
    this.stopTimer();
    this.countdown.set(RESEND_SECONDS);
    this.timer = setInterval(() => {
      this.countdown.update((n) => Math.max(0, n - 1));
      if (this.countdown() === 0) this.stopTimer();
    }, 1000);
  }

  private stopTimer(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private shake(): void {
    this.shaking.set(false);
    requestAnimationFrame(() => {
      this.shaking.set(true);
      setTimeout(() => this.shaking.set(false), 450);
    });
  }
}
