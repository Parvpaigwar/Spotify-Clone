// Marrow accounts (sign up / log in on Marrow's Django server). Each account has its own likes, playlists,
// history and stats on the server. Without one, the server either uses a shared "guest" (local development,
// ALLOW_GUEST) or answers AUTH_REQUIRED (hosted server).
import { Injectable, computed, inject, isDevMode, signal } from '@angular/core';
import { ApiError, MarrowUser, YtMusicApi, authToken } from './ytmusic';
import { setAdmin } from './mode';

@Injectable({ providedIn: 'root' })
export class AccountService {
  private readonly api = inject(YtMusicApi);

  /** The logged-in Marrow user, or null (guest / logged out). */
  readonly user = signal<MarrowUser | null>(null);
  /** Server settings: guests allowed? server fetching music? (null until the server answered). */
  readonly config = signal<{ youtubePipeline: boolean; allowGuest: boolean } | null>(null);
  /** Bumped on every login / logout, so pages reload their per-user data. */
  readonly changes = signal(0);
  /** A login token is held (assumed valid until the server says otherwise, so a reload doesn't flash the gate). */
  readonly hasSession = signal(!!authToken.get());
  /** No music without an account (user decision 2026-11-29): always on the live website and the app (production
   *  builds); in local development only when the server refuses guests (ALLOW_GUEST off). */
  readonly loginRequired = computed(() => !isDevMode() || this.config()?.allowGuest === false);
  /** The Log in / Sign up screen covers the app (shell/auth-screen.component.ts). */
  readonly locked = computed(() => this.loginRequired() && !this.hasSession());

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
        });
    } else {
      setAdmin(false);
    }
  }

  async signup(username: string, password: string, email?: string): Promise<void> {
    this.done(await this.api.signup(username.trim(), password, email?.trim()));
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

  async logout(): Promise<void> {
    await this.api.logout().catch(() => {}); // the token is forgotten here either way
    authToken.set(null);
    this.user.set(null);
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
