// Marrow accounts (sign up / log in on Marrow's Django server). Each account has its own likes, playlists,
// history and stats on the server. Without one, the server either uses a shared "guest" (local development,
// ALLOW_GUEST) or answers AUTH_REQUIRED (hosted server).
import { Injectable, inject, signal } from '@angular/core';
import { ApiError, MarrowUser, YtMusicApi, authToken } from './ytmusic';

@Injectable({ providedIn: 'root' })
export class AccountService {
  private readonly api = inject(YtMusicApi);

  /** The logged-in Marrow user, or null (guest / logged out). */
  readonly user = signal<MarrowUser | null>(null);
  /** Server settings: guests allowed? server fetching music? (null until the server answered). */
  readonly config = signal<{ youtubePipeline: boolean; allowGuest: boolean } | null>(null);
  /** Bumped on every login / logout, so pages reload their per-user data. */
  readonly changes = signal(0);

  constructor() {
    this.api.config().then((c) => this.config.set(c)).catch(() => {});
    if (authToken.get()) {
      this.api
        .me()
        .then(({ user }) => this.user.set(user))
        .catch((e: ApiError) => e.status === 401 && authToken.set(null)); // expired / logged out elsewhere
    }
  }

  async signup(username: string, password: string, email?: string): Promise<void> {
    this.done(await this.api.signup(username.trim(), password, email?.trim()));
  }

  async login(username: string, password: string): Promise<void> {
    this.done(await this.api.login(username.trim(), password));
  }

  async logout(): Promise<void> {
    await this.api.logout().catch(() => {}); // the token is forgotten here either way
    authToken.set(null);
    this.user.set(null);
    this.changes.update((n) => n + 1);
  }

  private done({ token, user }: { token: string; user: MarrowUser }) {
    authToken.set(token);
    this.user.set(user);
    this.changes.update((n) => n + 1);
  }
}
