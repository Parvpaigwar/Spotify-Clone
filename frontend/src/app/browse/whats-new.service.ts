// "What's new" (the bell in the top bar): new releases from the listener's top artists.
//  - who: TasteService.topArtists() (taste scores, then recent plays);
//  - app: each artist's page in the catalog (found by the browseId stored with their songs, else an artist search),
//    its "Albums" / "Singles" shelves; the catalog only gives a year, so "new" = first seen on this device;
//  - web: iTunes albums by that artist, newest first (real release dates).
// The bell shows a dot when something is newer than PreferencesService `whatsNewSeenAt` (set when the page opens).
// Loaded once a few seconds after startup and again when the page opens (if older than an hour).
import { Injectable, NgZone, computed, effect, inject, signal, untracked } from '@angular/core';
import { AccountService } from '../core/account.service';
import { isWeb } from '../core/mode';
import { TasteService } from '../core/taste.service';
import { StorageService } from '../core/storage.service';
import { PreferencesService } from '../core/preferences.service';
import { YtCollection, YtMusicApi } from '../core/ytmusic';
import { recentReleases } from '../core/itunes';
import { afterStartup } from '../core/idle';
import { PushService } from '../core/push.service';

export interface Release {
  id: string;
  title: string;
  artist: string;
  image: string;
  kind: string; // Album / Single / EP
  at: number; // ms: release date (web) or first seen here (app)
  label: string; // "Nov 27" / "2026"
  collection?: YtCollection; // app: opens the album page
  itunesId?: number; // web: its songs come from an iTunes lookup
  artistId?: string; // app: the artist's catalog id (reported to the server for release pushes)
  year?: number | null;
}

const FIRST_SEEN_KEY = 'marrowReleasesSeenLS';
const ARTISTS = 5;
const PER_ARTIST = 4;
const DAY = 86400000;
const STALE = 3600000;
const START_DELAY = 6000;

const readSeen = (): Record<string, number> => {
  try {
    return JSON.parse(localStorage.getItem(FIRST_SEEN_KEY)) || {};
  } catch {
    return {};
  }
};

@Injectable({ providedIn: 'root' })
export class WhatsNewService {
  private readonly taste = inject(TasteService);
  private readonly storage = inject(StorageService);
  private readonly prefs = inject(PreferencesService);
  private readonly api = inject(YtMusicApi);
  private readonly zone = inject(NgZone);
  private readonly account = inject(AccountService);
  private readonly push = inject(PushService);

  readonly releases = signal<Release[]>([]);
  readonly artists = signal<string[]>([]);
  readonly loading = signal(false);
  private loadedAt = 0;
  private running: Promise<void> | null = null;

  /** Releases count as new after this moment (never opened: the last 30 days). */
  readonly seenAt = computed(() => this.prefs.value().whatsNewSeenAt ?? Date.now() - 30 * DAY);
  /** The dot on the bell. */
  readonly hasNew = computed(() => this.releases().some((r) => r.at > this.seenAt()));

  constructor() {
    afterStartup(() => this.zone.run(() => this.refresh()), START_DELAY); // after the first screen, when nobody scrolls
    // back online: a load that found nothing (offline) tries again
    let seen = this.account.reconnects();
    effect(() => {
      const n = this.account.reconnects();
      if (n === seen) return;
      seen = n;
      untracked(() => this.loadedAt && !this.releases().length && this.artists().length && this.refresh(true));
    });
  }

  /** The page opened: everything on it is now seen. */
  markSeen(): void {
    this.prefs.set('whatsNewSeenAt', Date.now());
  }

  refresh(force = false): Promise<void> {
    if (this.running) return this.running;
    if (!force && this.loadedAt && Date.now() - this.loadedAt < STALE) return Promise.resolve();
    this.running = this.load().finally(() => (this.running = null));
    return this.running;
  }

  private async load(): Promise<void> {
    const artists = this.taste.topArtists(ARTISTS);
    this.artists.set(artists);
    if (!artists.length) {
      this.releases.set([]);
      this.loadedAt = Date.now();
      return;
    }
    this.loading.set(true);
    try {
      const lists = await Promise.all(artists.map((a) => (isWeb ? this.fromItunes(a) : this.fromCatalog(a)).catch(() => [] as Release[])));
      const seen = new Map<string, Release>();
      for (const r of lists.flat()) if (!seen.has(r.id)) seen.set(r.id, r);
      this.releases.set([...seen.values()].sort((a, b) => b.at - a.at));
      this.loadedAt = Date.now();
      // push notifications: the server tells the artist's other listeners about releases it didn't know yet
      if (!isWeb) this.push.reportReleases(this.releases());
    } finally {
      this.loading.set(false);
    }
  }

  private async fromItunes(artist: string): Promise<Release[]> {
    const rows = await recentReleases(artist, PER_ARTIST);
    return rows.map((r) => ({
      id: `it:${r.collectionId}`,
      title: r.title.replace(/ - (Single|EP)$/, ''),
      artist: r.artist,
      image: r.image,
      kind: / - Single$/.test(r.title) ? 'Single' : / - EP$/.test(r.title) ? 'EP' : r.kind || 'Album',
      at: Date.parse(r.releasedAt) || 0,
      label: new Date(r.releasedAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }),
      itunesId: r.collectionId,
    }));
  }

  // The artist's browseId: from a stored song of theirs, else the first artist search result
  private async artistId(name: string): Promise<string | null> {
    const lower = name.toLowerCase();
    for (const s of this.storage.getSongsFromLS()) {
      const a = s.artists?.find((x) => x.browseId && x.name?.toLowerCase() === lower);
      if (a) return a.browseId;
    }
    const { collections } = await this.api.search(name, 'artists');
    return collections.find((c) => c.kind === 'artist')?.browseId || null;
  }

  private async fromCatalog(artist: string): Promise<Release[]> {
    const id = await this.artistId(artist);
    if (!id) return [];
    const page = await this.api.artist(id);
    const shelves = page.sections.filter((s) => /album|single|\bep\b/i.test(s.title || '') && s.collections.length);
    const firstSeen = readSeen();
    const now = Date.now();
    const year = new Date().getFullYear();
    const out: Release[] = [];
    for (const shelf of shelves) {
      for (const c of shelf.collections.slice(0, PER_ARTIST)) {
        const y = Number((c.subtitle || '').match(/\b(19|20)\d{2}\b/)?.[0]) || null;
        if (y && y < year - 1) continue; // only this year's and last year's
        const key = `yt:${c.browseId}`;
        firstSeen[key] ??= now;
        out.push({
          id: key,
          title: c.title,
          artist: page.header?.title || artist,
          image: c.thumbnails?.[c.thumbnails.length - 1] || '',
          kind: /single/i.test(shelf.title) ? 'Single' : 'Album',
          // first seen here, but never later than the end of its year (a 2025 album isn't "new" in 2026 forever)
          at: y && y < year ? Math.min(firstSeen[key], Date.UTC(y, 11, 31)) : firstSeen[key],
          label: y ? String(y) : 'New',
          artistId: id,
          year: y,
          collection: { ...c, subtitle: `${page.header?.title || artist} • ${c.subtitle || ''}`.replace(/ • $/, '') },
        });
      }
    }
    try {
      localStorage.setItem(FIRST_SEEN_KEY, JSON.stringify(firstSeen));
    } catch {}
    return out;
  }
}
