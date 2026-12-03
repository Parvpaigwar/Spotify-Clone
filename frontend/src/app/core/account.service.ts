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
  /** What the full-screen gate (shell/auth-screen.component.ts) asks of a logged-in listener (2026-12-03, the code is
   *  mandatory): 'email' = the account has no email yet, 'code' = the 6-digit code, 'password' = verified but no
   *  password of its own and no Google account ("Set your password"); null = into the app. Website and app alike
   *  (also in local dev with guests allowed). Google accounts are verified already. */
  readonly gate = computed<'email' | 'code' | 'password' | null>(() => {
    const u = this.user();
    if (!u || !this.hasSession()) return null;
    if (u.needsVerification ?? (!u.emailVerified && !u.google)) return u.email ? 'code' : 'email';
    if (u.hasPassword === false && !u.google) return 'password';
    return null;
  });
  /** The address a code was just sent to (signup, resend, change email): the gate starts the resend countdown and
   *  shows the spam hint. Memory only. */
  readonly codeSentTo = signal<string | null>(null);
  /** The Log in / Sign up screen or the gate covers the app (no music plays behind it: PlaySongService). */
  readonly locked = computed(() => (this.loginRequired() && !this.hasSession()) || !!this.gate());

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

  /** Username + email (2026-12-03: no password; the code then "Set your password" follow in the gate). The same
   *  username + email of a half-finished signup logs back into it and sends the code again (server: resumed). */
  async signup(username: string, email: string): Promise<{ resumed: boolean }> {
    const res = await this.api.signup(username.trim(), email.trim());
    this.codeSentTo.set(res.codeSent !== false || res.resumed ? res.user.email || null : null);
    this.done(res);
    return { resumed: !!res.resumed };
  }

  /** "Continue with Google" (core/google-signin.ts gets the ID token): signs in, or creates the account. Google
   *  verified the email, so there is no code step. (`starterPlaylists` is always [] since 2026-12-02.) */
  async loginWithGoogle(idToken: string): Promise<{ created: boolean; starterPlaylists: { id: number; title: string }[] }> {
    const res = await this.api.google(idToken);
    this.done(res);
    return { created: res.created, starterPlaylists: res.starterPlaylists || [] };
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

  /** The gate's re-check (every ~15 s and on resume): an admin may have verified this account meanwhile. A token the
   *  server no longer knows logs out (back to the Log in screen); offline = keep waiting. */
  async recheck(): Promise<void> {
    try {
      await this.refresh();
    } catch (e) {
      if ((e as ApiError)?.status === 401) await this.logout();
    }
  }

  /** Add / change the email: unverified again, a new verification email goes out (1 per minute). */
  async setEmail(email: string): Promise<void> {
    const { user } = await this.api.setEmail(email.trim());
    this.user.set(user);
    this.codeSentTo.set(user.emailVerified ? null : user.email || null);
  }

  async resendVerification(): Promise<{ sent: boolean; retryAfter: number }> {
    const res = await this.api.resendVerification();
    this.codeSentTo.set(this.user()?.email || null);
    return res;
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

  /** Edit profile / the gate's "Set your password" (no `current` when the account has none): at least 6
   *  characters; other devices are signed out, this one stays in. */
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
    this.codeSentTo.set(null);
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
