// Marrow accounts (sign up / log in on Marrow's Django server). Each account has its own likes, playlists,
// history and stats on the server. Without one, the server either uses a shared "guest" (local development,
// ALLOW_GUEST) or answers AUTH_REQUIRED (hosted server).
import { Injectable, computed, inject, isDevMode, signal } from '@angular/core';
import { ApiError, MarrowUser, YtMusicApi, authToken } from './ytmusic';
import { setAdmin } from './mode';

/** The ONLY password rule (same on the server, backend/accounts/validators.py): at least 6 characters, anything allowed. */
export const MIN_PASSWORD_LENGTH = 6;
export const PASSWORD_TOO_SHORT = `Password must be at least ${MIN_PASSWORD_LENGTH} characters`;

@Injectable({ providedIn: 'root' })
export class AccountService {
  private readonly api = inject(YtMusicApi);

  /** The logged-in Marrow user, or null (guest / logged out). */
  readonly user = signal<MarrowUser | null>(null);
  /** Server settings: guests allowed? server fetching music? (null until the server answered). */
  readonly config = signal<{ youtubePipeline: boolean; allowGuest: boolean; googleSignIn?: boolean } | null>(null);
  /** Bumped on every login / logout, so pages reload their per-user data. */
  readonly changes = signal(0);
  /** Logged out / guest: the profile picture lives in this browser only (localStorage `marrowAvatarLS`). */
  readonly localAvatar = signal<string | null>(readLocalAvatar());
  /** The profile picture to show (skull path / data URL), or null = show the initial. */
  readonly avatar = computed(() => (this.user() ? this.user()!.avatar || null : this.restoring() ? null : this.localAvatar()));
  /** A saved token whose user hasn't loaded yet: don't flash this browser's local picture meanwhile. */
  private readonly restoring = signal(!!authToken.get());
  /** A login token is held (assumed valid until the server says otherwise, so a reload doesn't flash the gate). */
  readonly hasSession = signal(!!authToken.get());
  /** No music without an account (user decision 2026-11-29): always on the live website and the app (production
   *  builds); in local development only when the server refuses guests (ALLOW_GUEST off). */
  readonly loginRequired = computed(() => !isDevMode() || this.config()?.allowGuest === false);
  /** Just signed up with an email: the address the code went to, so the "Check your inbox" step shows (on the
   *  Log in screen, and on the Settings form in local dev). Cleared by verifying or "Skip for now". Memory only:
   *  a reload enters the app unverified (Settings still has "Enter code"). */
  readonly otpPending = signal<string | null>(null);
  /** The Log in / Sign up screen covers the app (shell/auth-screen.component.ts), also during the code step. */
  readonly locked = computed(() => this.loginRequired() && (!this.hasSession() || !!this.otpPending()));

  constructor() {
    this.api.config().then((c) => this.config.set(c)).catch(() => {});
    if (authToken.get()) {
      this.api
        .me()
        .then(({ user }) => {
          this.user.set(user);
          setAdmin(!!user.isAdmin);
        })
        .catch((e: ApiError) => {
          if (e.status !== 401) return; // offline: keep what we knew
          authToken.set(null); // expired / logged out elsewhere
          this.hasSession.set(false);
          setAdmin(false);
        })
        .finally(() => this.restoring.set(false));
    } else {
      this.restoring.set(false);
      setAdmin(false);
    }
  }

  async signup(username: string, password: string, email?: string): Promise<void> {
    if (password.length < MIN_PASSWORD_LENGTH) throw new ApiError('WEAK_PASSWORD', PASSWORD_TOO_SHORT, 400);
    const res = await this.api.signup(username.trim(), password, email?.trim());
    this.otpPending.set(res.user.email && !res.user.emailVerified ? res.user.email : null);
    this.done(res);
  }

  /** "Continue with Google" (core/google-signin.ts gets the ID token): signs in, or creates the account. Google
   *  verified the email, so there is no code step. (`starterPlaylists` is always [] since 2026-12-02.) */
  async loginWithGoogle(idToken: string): Promise<{ created: boolean; starterPlaylists: { id: number; title: string }[] }> {
    const res = await this.api.google(idToken);
    this.otpPending.set(null);
    this.done(res);
    return { created: res.created, starterPlaylists: res.starterPlaylists || [] };
  }

  /** Leave the code step (verified, or "Skip for now": the app opens unverified). */
  finishOtp(): void {
    this.otpPending.set(null);
  }

  async login(username: string, password: string): Promise<void> {
    this.done(await this.api.login(username.trim(), password));
  }

  /** Reload the user from the server (after verifying the email, possibly on another tab / device). */
  async refresh(): Promise<void> {
    if (!authToken.get()) return;
    const { user } = await this.api.me();
    this.user.set(user);
  }

  /** Add / change the email: unverified again, a new verification email goes out (1 per minute). */
  async setEmail(email: string): Promise<void> {
    const { user } = await this.api.setEmail(email.trim());
    this.user.set(user);
    if (this.otpPending()) this.otpPending.set(user.emailVerified ? null : user.email);
  }

  resendVerification(): Promise<{ sent: boolean; retryAfter: number }> {
    return this.api.resendVerification();
  }

  /** The token from the email link. Works logged out too; when it is this account, the user is updated. */
  async verifyEmail(token: string): Promise<{ user: MarrowUser; starterPlaylists: { id: number; title: string }[] }> {
    const res = await this.api.verifyEmail(token);
    if (this.user()?.id === res.user.id) this.user.set(res.user);
    else await this.refresh().catch(() => {});
    return res;
  }

  /** The 6-digit code from the email (logged in). Same answer as verifyEmail; the user is updated. */
  async verifyCode(code: string): Promise<{ user: MarrowUser; starterPlaylists: { id: number; title: string }[] }> {
    const res = await this.api.verifyCode(code);
    this.user.set(res.user);
    return res;
  }

  /** Edit profile: the shown name ("" = the username). */
  async setDisplayName(name: string): Promise<void> {
    const { user } = await this.api.setDisplayName(name.trim());
    this.user.set(user);
  }

  /** Edit profile: a new password (at least 6 characters); other devices are signed out, this one stays in. */
  async changePassword(current: string, password: string): Promise<void> {
    if (password.length < MIN_PASSWORD_LENGTH) throw new ApiError('WEAK_PASSWORD', PASSWORD_TOO_SHORT, 400);
    const { user } = await this.api.changePassword(current, password);
    this.user.set(user);
  }

  /** Set / clear (null) the profile picture: on the account when logged in, else only in this browser.
   *  Returns where it was kept ('local' also when the server refuses guests: 403 LOGIN_REQUIRED). */
  async setAvatar(avatar: string | null): Promise<'account' | 'local'> {
    if (this.user()) {
      try {
        const { user } = await this.api.setAvatar(avatar);
        this.user.set(user);
        return 'account';
      } catch (e) {
        if ((e as ApiError)?.code !== 'LOGIN_REQUIRED') throw e;
      }
    }
    try {
      if (avatar) localStorage.setItem(AVATAR_LS, avatar);
      else localStorage.removeItem(AVATAR_LS);
    } catch {
      throw new Error("This browser couldn't keep the picture (storage is full or blocked).");
    }
    this.localAvatar.set(avatar);
    return 'local';
  }

  async logout(): Promise<void> {
    await this.api.logout().catch(() => {}); // the token is forgotten here either way
    authToken.set(null);
    this.user.set(null);
    this.otpPending.set(null);
    this.hasSession.set(false);
    this.changes.update((n) => n + 1);
    setAdmin(false);
  }

  private done({ token, user }: { token: string; user: MarrowUser }) {
    authToken.set(token);
    this.user.set(user);
    this.hasSession.set(true);
    this.changes.update((n) => n + 1);
    setAdmin(!!user.isAdmin);
  }
}

const AVATAR_LS = 'marrowAvatarLS';

function readLocalAvatar(): string | null {
  try {
    return localStorage.getItem(AVATAR_LS) || null;
  } catch {
    return null;
  }
}
