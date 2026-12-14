// Push notifications (Android app, Firebase Cloud Messaging through @capacitor/push-notifications; APK 1.3.0+).
// Claude.md "Push notifications", docs/PUSH_SETUP.md, server: backend/services/push_service.py + push_triggers.py.
//  - Only where the plugin exists (Capacitor.isPluginAvailable('PushNotifications')): the website and older APKs
//    (1.1.1 / 1.2.0 with a newer OTA bundle) do nothing here. Tests: `window.__marrowPushMock` (set before the app
//    starts) stands in for the plugin (test/push.mjs).
//  - Logged in + allowed → register → the FCM token goes to the server (POST me/devices, bound to this login; the
//    server drops it when the login ends). A new token (FCM rotates them) is sent again with `replaces`. Logout →
//    unregister (the phone forgets the token; the next login gets a fresh one).
//  - Asking (Android 13+): never at launch. The primer card (ui/push-primer.component.ts) shows a few seconds after
//    the first song of a session starts: "Get told when your artists drop new songs" + Allow / Not now; Not now
//    snoozes 14 days, after 3 Not nows it never comes back by itself (Settings → Notifications still asks). The
//    MarrowMedia plugin no longer asks by itself in APKs that have this plugin, so there is one prompt, not two.
//  - A push that arrives while Marrow is open = a Marrow toast with "Open"; a tap on a notification (app in the
//    background or closed) opens what it is about (`open()`), once the Log in screen is out of the way.
//  - Settings (GET/PATCH me/notifications) are per account on the server, editable on the website too.
//  - New releases: WhatsNewService reports what the catalog shows on artist pages (`reportReleases`); the server
//    pushes the new ones to the artist's other listeners (it never asks YouTube itself).
import { Injectable, NgZone, computed, effect, inject, signal, untracked } from '@angular/core';
import { Capacitor, PluginListenerHandle } from '@capacitor/core';
import { PushNotifications } from '@capacitor/push-notifications';
import { AccountService } from './account.service';
import { YtMusicApi, trackToSong } from './ytmusic';
import { UiStateService } from './ui-state.service';
import { StorageService } from './storage.service';
import { PlayQueueService } from './play-queue.service';
import { environment } from '../../environments/environment';
import { ToastService } from '../ui/toast.service';
import { ViewService, ViewKind } from '../browse/view.service';
import { SearchService } from '../browse/search.service';
import { PlaySongService } from '../playback/play-song.service';

export type PushCategory = 'releases' | 'friends' | 'recap' | 'recommendations' | 'news';
export interface NotificationSettings {
  enabled: boolean;
  categories: Record<PushCategory, boolean>;
  quietHours: { enabled: boolean; start: string; end: string };
  tz?: string;
  tzOffset?: number;
}
export type PushPermission = 'granted' | 'denied' | 'prompt' | 'unknown';
/** What a notification carries (FCM data, all strings): {type, id?, title?, artist?, thumb?}. */
export type PushData = Record<string, string | undefined>;

/** Android notification channels (ids = backend/services/push_service.py CHANNEL). "Now playing" belongs to
 *  MarrowMedia and is left alone. Importance: 4 = high (heads-up), 3 = default. */
export const CHANNELS = [
  { id: 'marrow_new_music', name: 'New music', description: 'New songs from artists you follow or play a lot, and music picked for you', importance: 3 },
  { id: 'marrow_friends', name: 'Friends & Jams', description: 'Someone followed you, joined your Jam or your Bone Blend', importance: 4 },
  { id: 'marrow_recaps', name: 'Your recaps', description: 'Your week in bones, every Monday', importance: 3 },
  { id: 'marrow_news', name: 'App news', description: 'New Marrow versions and features', importance: 2 },
] as const;

export const CATEGORY_ROWS: { id: PushCategory; label: string; note: string; icon: string }[] = [
  { id: 'releases', label: 'New releases', note: 'From artists you follow or play a lot', icon: 'fa-solid fa-compact-disc' },
  { id: 'friends', label: 'Friends', note: 'Follows, Jam joins, Bone Blend joins, saved playlists', icon: 'fa-solid fa-user-group' },
  { id: 'recap', label: 'Weekly recap', note: 'Monday morning: your week in bones', icon: 'fa-solid fa-calendar-week' },
  { id: 'recommendations', label: 'Recommendations', note: 'Now and then, when you have been away', icon: 'fa-solid fa-wand-magic-sparkles' },
  { id: 'news', label: 'App news', note: 'New Marrow versions and features', icon: 'fa-solid fa-bullhorn' },
];

const TOKEN_LS = 'marrowPushTokenLS';
const PRIMER_LS = 'marrowPushPrimerLS'; // {at: last "Not now", n: how many}
const REPORTED_LS = 'marrowReleasesReportedLS'; // release ids already told to the server
const PRIMER_SNOOZE = 14 * 86400000;
const PRIMER_MAX = 3;
const PRIMER_DELAY = 8000;
const VIEW_TYPES: Partial<Record<string, ViewKind>> = {
  artist: 'artist', album: 'album', playlist: 'playlist', 'shared-playlist': 'shared-playlist', 'local-playlist': 'local-playlist',
  blend: 'blend', jam: 'jam', friends: 'friends', 'whats-new': 'whats-new', admin: 'admin', stats: 'stats',
};

const read = <T>(key: string, fallback: T): T => {
  try {
    return JSON.parse(localStorage.getItem(key) || 'null') ?? fallback;
  } catch {
    return fallback;
  }
};
const write = (key: string, value: unknown): void => {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch {}
};

/** The plugin, or the test stand-in. */
function plugin(): typeof PushNotifications | null {
  const mock = typeof window !== 'undefined' ? (window as any).__marrowPushMock : null;
  if (mock) return mock;
  return Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('PushNotifications') ? PushNotifications : null;
}

@Injectable({ providedIn: 'root' })
export class PushService {
  private readonly account = inject(AccountService);
  private readonly api = inject(YtMusicApi);
  private readonly ui = inject(UiStateService);
  private readonly toast = inject(ToastService);
  private readonly views = inject(ViewService);
  private readonly search = inject(SearchService);
  private readonly storage = inject(StorageService);
  private readonly queue = inject(PlayQueueService);
  private readonly songs = inject(PlaySongService);
  private readonly zone = inject(NgZone);

  private readonly push = plugin();
  /** This build can receive push notifications (Android app 1.3.0+, or the test stand-in). */
  readonly available = !!this.push;
  readonly permission = signal<PushPermission>('unknown');
  readonly token = signal<string | null>(read<string | null>(TOKEN_LS, null));
  /** The server knows this phone for the logged-in account. */
  readonly registered = signal(false);
  readonly primerVisible = signal(false);
  readonly settings = signal<NotificationSettings | null>(null);
  readonly settingsError = signal<string | null>(null);
  private readonly pending = signal<PushData | null>(null);
  private readonly userId = computed(() => this.account.user()?.id ?? null);
  private registeredFor: number | null = null;
  private primerTimer: ReturnType<typeof setTimeout> | undefined;
  private handles: PluginListenerHandle[] = [];

  constructor() {
    // dev / tests: what happened, and open() by hand
    if (typeof window !== 'undefined') (window as any).__marrowPush = this;
    // a tap that opened the app waits until the account is known and the Log in screen is gone (and the shell had a
    // moment to start, so the page it opens isn't replaced by the startup)
    effect(() => {
      const data = this.pending();
      if (!data || !this.account.user() || this.account.locked()) return;
      untracked(() => {
        this.pending.set(null);
        setTimeout(() => this.zone.run(() => this.open(data)), document.readyState === 'complete' ? 0 : 400);
      });
    });
    // settings follow the account (website too)
    effect(() => {
      const id = this.userId();
      untracked(() => {
        this.settings.set(null);
        if (id) void this.loadSettings();
      });
    });
    if (!this.push) return;
    void this.listen();
    // logged in → register (if allowed); logged out → unregister
    effect(() => {
      const id = this.userId();
      untracked(() => void this.onAccount(id));
    });
    // the primer: a few seconds after the first song of the session starts
    effect(() => {
      if (!this.ui.isPlaying()) return;
      untracked(() => this.armPrimer());
    });
  }

  // ---------- native side ----------

  private async listen(): Promise<void> {
    const p = this.push!;
    try {
      for (const c of CHANNELS) await p.createChannel({ ...c, visibility: 1, vibration: true, lights: true, lightColor: '#9B6BFF' }).catch(() => {});
      this.handles.push(
        await p.addListener('registration', ({ value }) => this.zone.run(() => void this.gotToken(value))),
        await p.addListener('registrationError', (e: any) => console.warn('[push] registration failed:', e?.error || e)),
        await p.addListener('pushNotificationReceived', (n) => this.zone.run(() => this.foreground(n))),
        await p.addListener('pushNotificationActionPerformed', (a) => this.zone.run(() => this.tapped(a?.notification?.data))),
      );
    } catch (e) {
      console.warn('[push] plugin not usable:', (e as Error)?.message || e);
    }
  }

  async checkPermission(): Promise<PushPermission> {
    if (!this.push) return 'unknown';
    try {
      const { receive } = await this.push.checkPermissions();
      const state: PushPermission = receive === 'granted' ? 'granted' : receive === 'denied' ? 'denied' : 'prompt';
      this.permission.set(state);
      return state;
    } catch {
      return 'unknown';
    }
  }

  /** The system prompt (Android 13+; older Androids answer "granted" right away). Then register. */
  async requestPermission(): Promise<PushPermission> {
    if (!this.push) return 'unknown';
    this.primerVisible.set(false);
    try {
      const { receive } = await this.push.requestPermissions();
      this.permission.set(receive === 'granted' ? 'granted' : receive === 'denied' ? 'denied' : 'prompt');
    } catch {
      return this.permission();
    }
    if (this.permission() === 'granted') await this.registerNow();
    return this.permission();
  }

  private async onAccount(id: number | null): Promise<void> {
    if (id == null) {
      clearTimeout(this.primerTimer);
      this.primerVisible.set(false);
      if (this.registeredFor != null || this.token()) await this.unregister();
      return;
    }
    if ((await this.checkPermission()) === 'granted') await this.registerNow();
  }

  private async registerNow(): Promise<void> {
    if (!this.push || !this.userId()) return;
    try {
      await this.push.register(); // → 'registration' (also when the token didn't change)
    } catch (e) {
      // e.g. an APK built without google-services.json: push stays off, nothing else changes
      console.warn('[push] register failed:', (e as Error)?.message || e);
    }
  }

  private async gotToken(value: string): Promise<void> {
    if (!value) return;
    const previous = this.token();
    this.token.set(value);
    write(TOKEN_LS, value);
    const id = this.userId();
    if (!id) return;
    try {
      await this.api.send('POST', 'me/devices', {
        token: value, platform: Capacitor.getPlatform() === 'web' ? 'android' : Capacitor.getPlatform(),
        appVersion: environment.appVersion, ...(previous && previous !== value ? { replaces: previous } : {}),
      });
      this.registeredFor = id;
      this.registered.set(true);
    } catch (e) {
      console.warn('[push] the server did not take the device:', (e as Error)?.message || e);
    }
  }

  private async unregister(): Promise<void> {
    this.registeredFor = null;
    this.registered.set(false);
    try {
      await this.push?.unregister();
    } catch {}
    this.token.set(null);
    write(TOKEN_LS, null);
  }

  // ---------- primer card ----------

  private armPrimer(): void {
    if (this.primerTimer || this.primerVisible()) return;
    this.primerTimer = setTimeout(async () => {
      if (!this.userId() || this.account.locked()) return void (this.primerTimer = undefined);
      const seen = read<{ at: number; n: number }>(PRIMER_LS, { at: 0, n: 0 });
      if (seen.n >= PRIMER_MAX || Date.now() - seen.at < PRIMER_SNOOZE) return;
      if ((await this.checkPermission()) === 'prompt') this.zone.run(() => this.primerVisible.set(true));
    }, PRIMER_DELAY);
  }

  /** "Not now": back in 14 days, never after the 3rd time. */
  dismissPrimer(): void {
    const seen = read<{ at: number; n: number }>(PRIMER_LS, { at: 0, n: 0 });
    write(PRIMER_LS, { at: Date.now(), n: seen.n + 1 });
    this.primerVisible.set(false);
  }

  // ---------- incoming ----------

  private foreground(n: { title?: string; body?: string; data?: PushData }): void {
    const data = n?.data || {};
    this.toast.showToast('push', '', {
      title: n?.title || data['title'] || 'Marrow',
      text: n?.body || '',
      action: 'Open',
      onClick: () => this.zone.run(() => this.open(data)),
    });
  }

  private tapped(data: PushData | undefined): void {
    this.pending.set({ ...(data || {}) });
  }

  /** Open what a notification is about. */
  open(data: PushData): void {
    const type = String(data?.['type'] || 'home');
    const id = data?.['id'] || undefined;
    this.ui.panelExpanded.set(false);
    this.ui.libraryDrawerOpen.set(false);
    if (this.search.isOpen()) this.search.closePage();
    if (type === 'song' && id) return void this.playSong(data);
    const kind = VIEW_TYPES[type];
    if (!kind) return this.views.home();
    if (kind === 'admin' && !this.account.user()?.isAdmin) return this.views.home();
    this.views.open({ kind, ...(id ? { id: kind === 'blend' || kind === 'local-playlist' ? Number(id) : id } : {}) });
  }

  private playSong(data: PushData): void {
    const videoId = String(data['id']).replace(/^yt:/, '');
    const song = trackToSong({
      videoId, title: data['title'] || 'Song', artists: data['artist'] ? [{ name: data['artist'], browseId: null } as any] : [],
      album: null, durationS: null, thumbnails: data['thumb'] ? [data['thumb']] : [], videoType: null,
    });
    this.storage.saveSong(song);
    this.queue.clearQueue();
    void this.songs.playSong(`yt:${videoId}`);
  }

  // ---------- settings (per account, on the server) ----------

  async loadSettings(): Promise<void> {
    try {
      const r = await this.api.get<{ notifications: NotificationSettings }>('me/notifications');
      this.settings.set(r.notifications);
      this.settingsError.set(null);
    } catch (e) {
      this.settingsError.set((e as Error)?.message || 'Could not load');
    }
  }

  async saveSettings(patch: Partial<NotificationSettings>): Promise<void> {
    const before = this.settings();
    if (before) this.settings.set({ ...before, ...patch, categories: { ...before.categories, ...(patch.categories || {}) }, quietHours: { ...before.quietHours, ...(patch.quietHours || {}) } });
    let tz = '';
    try {
      tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
    } catch {}
    try {
      const r = await this.api.send<{ notifications: NotificationSettings }>('PATCH', 'me/notifications', { ...patch, tz, tzOffset: -new Date().getTimezoneOffset() });
      this.settings.set(r.notifications);
    } catch (e) {
      this.settings.set(before);
      this.toast.showToast('error');
      throw e;
    }
  }

  // ---------- releases seen on this phone (WhatsNewService) ----------

  reportReleases(list: { id: string; title: string; artist: string; artistId?: string; kind?: string; year?: number | null; image?: string }[]): void {
    if (!this.userId() || !list.length) return;
    const done = new Set(read<string[]>(REPORTED_LS, []));
    const fresh = list.filter((r) => r.id.startsWith('yt:') && !done.has(r.id)).slice(0, 40);
    if (!fresh.length) return;
    const releases = fresh.map((r) => ({
      id: r.id, title: r.title, artist: r.artist, artistId: r.artistId || '', kind: r.kind || 'Album', year: r.year ?? null,
      thumbnail: r.image && r.image.startsWith('https://') ? r.image : '',
    }));
    this.api.send('POST', 'me/releases-seen', { releases }).then(
      () => write(REPORTED_LS, [...done, ...fresh.map((r) => r.id)].slice(-600)),
      () => {},
    );
  }
}
