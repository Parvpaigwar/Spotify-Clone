import { Component, computed, inject, signal } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { YtMusicApi } from '../../core/ytmusic';
import { ago, errorText } from './admin-api.service';

interface Send {
  key: string; audience: string; title: string; body: string; at: string; people: number; sent: number; failed: number;
  queued: number; notSent: number;
}
interface PushStats {
  configured: boolean; devices: number; listeners: number; disabledDevices: number; sentToday: number; queued: number;
  failedToday: number; byKind: Record<string, number>;
  recent: { id: number; user: string; kind: string; title: string; status: string; at: string; devices: number }[];
  sends: Send[];
}
interface TargetUser { id: number; username: string; displayName: string; email: string; devices: number }
interface TargetSong { videoId: string; title: string; artist: string; thumb: string }

const PAGES: { type: string; label: string; needsId?: string }[] = [
  { type: 'home', label: 'Home' }, { type: 'whats-new', label: "What's new" }, { type: 'friends', label: 'Friends' },
  { type: 'stats', label: 'Listening stats' }, { type: 'jam', label: 'Jam' },
  { type: 'artist', label: 'An artist page', needsId: 'Artist id' }, { type: 'album', label: 'An album page', needsId: 'Album id' },
  { type: 'playlist', label: 'A playlist page', needsId: 'Playlist id' }, { type: 'shared-playlist', label: 'A shared playlist', needsId: 'Share token' },
];
const STATUS: Record<string, string> = {
  sent: 'Sent', queued: 'Waiting (quiet hours)', failed: 'Failed', dropped: 'Dropped', unconfigured: 'Not sent (not set up)',
};
const KIND: Record<string, string> = {
  song_of_day: 'song of the day', come_back: 'come back', jam_join: 'Jam join', blend_join: 'Blend join',
  playlist_saved: 'playlist saved', app_release: 'new version', admin_message: 'message', news: 'news',
};

// Admin → Push: how many phones can be reached, "Send test to me", the composer (title + message, optional
// "opens…" = nothing / a page / a song found by search, audience = everyone with App news on OR one listener found
// by name / email; the reach is counted before Send; a preview of the notification) and what admins sent so far.
// Server: GET admin/push, GET admin/push/search?q=, POST admin/push/test, POST admin/push/broadcast
// {title, body, link, dryRun, userId?} (backend/api/views/push.py).
@Component({
  selector: '[app-adm-push]',
  host: { class: 'adm-section adm-push' },
  imports: [DecimalPipe],
  template: `
    <div class="adm-bar">
      <button class="ytm-pill adm-refresh" type="button" [disabled]="loading()" (click)="load()"><i class="fa-solid fa-rotate" [class.fa-spin]="loading()" aria-hidden="true"></i> Refresh</button>
      <button class="ytm-pill ytm-pill--primary" type="button" id="pushTestButton" [disabled]="testing()" (click)="test()"><i class="fa-solid fa-paper-plane" aria-hidden="true"></i> Send test to me</button>
    </div>
    @if (testResult()) {<p class="App__search-note" id="pushTestResult">{{ testResult() }}</p>}
    @if (error()) {<p class="App__search-status is-empty">{{ error() }}</p>}
    @if (stats(); as s) {
      @if (!s.configured) {
        <p class="adm-card ntf-warn" id="pushNotConfigured"><i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i> Push isn't connected to Firebase on the server yet, so nothing is delivered. Steps: docs/PUSH_SETUP.md.</p>
      }
      <div class="adm-tiles" id="pushTiles">
        <div class="adm-tile adm-tile--hero" data-push="devices"><b>{{ s.devices | number }}</b><span>phones can get pushes</span><small>{{ s.listeners }} {{ s.listeners === 1 ? 'listener' : 'listeners' }} · {{ s.disabledDevices }} gone</small></div>
        <div class="adm-tile" data-push="sent"><b>{{ s.sentToday | number }}</b><span>sent in 24 h</span><small>{{ kinds(s) }}</small></div>
        <div class="adm-tile" data-push="queued"><b>{{ s.queued | number }}</b><span>waiting for morning</span><small>quiet hours</small></div>
        <div class="adm-tile" data-push="failed"><b>{{ s.failedToday | number }}</b><span>failed in 24 h</span><small>dead phones are switched off by themselves</small></div>
      </div>
    }

    <section class="adm-card ntf-compose" id="pushComposer">
      <div class="adm-card-head"><h2>Send a notification</h2></div>

      <div class="ntf-field">To
        <div class="adm-chipset" role="radiogroup" aria-label="Audience">
          <button type="button" role="radio" class="adm-chip" id="pushToEveryone" [class.is-active]="audience() === 'everyone'" [attr.aria-checked]="audience() === 'everyone'" (click)="setAudience('everyone')">Everyone</button>
          <button type="button" role="radio" class="adm-chip" id="pushToOne" [class.is-active]="audience() === 'one'" [attr.aria-checked]="audience() === 'one'" (click)="setAudience('one')">One listener</button>
        </div>
      </div>
      @if (audience() === 'everyone') {
        <p class="App__search-note">Everyone with App news on in their settings.</p>
      } @else {
        @if (person(); as u) {
          <div class="ntf-picked" id="pushPickedUser"><i class="fa-solid fa-user" aria-hidden="true"></i><span><b>{{ u.displayName || u.username }}</b> &#64;{{ u.username }} · {{ u.devices }} {{ u.devices === 1 ? 'phone' : 'phones' }}</span>
            <button type="button" class="ytm-pill" (click)="person.set(null); counted.set(null)">Change</button></div>
        } @else {
          <label class="ntf-field">Find a listener <input type="search" id="pushUserSearch" placeholder="Username or email" [value]="userQuery()" (input)="findUsers($any($event.target).value)" /></label>
          <ul class="ntf-results" id="pushUserResults">
            @for (u of users(); track u.id) {
              <li><button type="button" [attr.data-user]="u.username" (click)="person.set(u); counted.set(null)"><b>{{ u.displayName || u.username }}</b><span>&#64;{{ u.username }}{{ u.email ? ' · ' + u.email : '' }} · {{ u.devices }} {{ u.devices === 1 ? 'phone' : 'phones' }}</span></button></li>
            }
          </ul>
        }
      }

      <label class="ntf-field">Title <input type="text" id="pushTitle" maxlength="80" [value]="title()" (input)="title.set($any($event.target).value); counted.set(null)" placeholder="Fresh bones are here" /></label>
      <label class="ntf-field">Message <textarea id="pushBody" maxlength="240" rows="2" [value]="body()" (input)="body.set($any($event.target).value); counted.set(null)" placeholder="Jams now keep playing with the screen off."></textarea></label>

      <div class="ntf-field">Opens
        <div class="adm-chipset" role="radiogroup" aria-label="Opens">
          @for (o of opens; track o.id) {
            <button type="button" role="radio" class="adm-chip" [attr.data-open]="o.id" [class.is-active]="open() === o.id" [attr.aria-checked]="open() === o.id" (click)="open.set(o.id); counted.set(null)">{{ o.label }}</button>
          }
        </div>
      </div>
      @if (open() === 'page') {
        <div class="ntf-field-row">
          <label class="ntf-field">Page <select id="pushLink" (change)="page.set($any($event.target).value)">
            @for (l of pages; track l.type) {<option [value]="l.type" [selected]="l.type === page()">{{ l.label }}</option>}
          </select></label>
          @if (needsId(); as label) {<label class="ntf-field">{{ label }} <input type="text" id="pushLinkId" [value]="pageId()" (input)="pageId.set($any($event.target).value)" /></label>}
        </div>
      } @else if (open() === 'song') {
        @if (song(); as t) {
          <div class="ntf-picked" id="pushPickedSong">@if (t.thumb) {<img [src]="t.thumb" alt="" />}<span><b>{{ t.title }}</b>{{ t.artist ? ' · ' + t.artist : '' }}</span>
            <button type="button" class="ytm-pill" (click)="song.set(null)">Change</button></div>
        } @else {
          <label class="ntf-field">Find a song <input type="search" id="pushSongSearch" placeholder="Song title" [value]="songQuery()" (input)="findSongs($any($event.target).value)" /></label>
          <ul class="ntf-results" id="pushSongResults">
            @for (t of songs(); track t.videoId) {
              <li><button type="button" [attr.data-song]="t.videoId" (click)="song.set(t)"><b>{{ t.title }}</b><span>{{ t.artist }}</span></button></li>
            }
          </ul>
        }
      }

      <div class="ntf-preview" id="pushPreview" aria-label="Preview">
        <span class="ntf-preview-app"><i class="fa-solid fa-skull" aria-hidden="true"></i> Marrow Music · now</span>
        <strong>{{ title() || 'Title' }}</strong>
        <span>{{ body() || 'Your message' }}</span>
      </div>
      <div class="adm-bar">
        <button class="ytm-pill" type="button" id="pushCount" [disabled]="!valid() || busy()" (click)="send(true)">Check reach</button>
        @if (counted(); as c) {
          <span class="App__search-note" id="pushReach">{{ c.count }} {{ c.count === 1 ? 'listener' : 'listeners' }} · {{ c.devices }} {{ c.devices === 1 ? 'phone' : 'phones' }}</span>
          <button class="ytm-pill ytm-pill--primary" type="button" id="pushSend" [disabled]="busy() || !c.count" (click)="send(false)">
            {{ confirm() ? 'Tap again to send' : 'Send' }}
          </button>
        }
      </div>
      @if (sentNote()) {<p class="App__search-note" id="pushSentNote">{{ sentNote() }}</p>}
    </section>

    @if (stats(); as s) {
      <section class="adm-card" id="pushSends">
        <div class="adm-card-head"><h2>Sent by admins</h2></div>
        @if (!s.sends.length) {<p class="App__search-note">Nothing sent yet.</p>}
        <ul class="ntf-log">
          @for (r of s.sends; track r.key) {
            <li [attr.data-send]="r.key"><b>{{ r.title }}</b>
              <span>To {{ r.audience }} · {{ when(r.at) }}</span>
              <span class="ntf-counts">{{ r.sent }} sent · {{ r.failed }} failed@if (r.queued) { · {{ r.queued }} waiting}@if (r.notSent) { · {{ r.notSent }} not sent (not set up)}</span></li>
          }
        </ul>
      </section>
      <section class="adm-card" id="pushRecent">
        <div class="adm-card-head"><h2>Latest pushes</h2></div>
        @if (!s.recent.length) {<p class="App__search-note">Nothing sent yet.</p>}
        <ul class="ntf-log">
          @for (r of s.recent; track r.id) {
            <li><b>{{ r.title }}</b><span>{{ r.user }} · {{ kind(r.kind) }} · {{ status(r.status) }} · {{ when(r.at) }}</span></li>
          }
        </ul>
      </section>
    }
  `,
})
export class AdminPushComponent {
  private readonly api = inject(YtMusicApi);
  protected readonly pages = PAGES;
  protected readonly opens = [{ id: 'none', label: 'Nothing special' }, { id: 'page', label: 'A page' }, { id: 'song', label: 'A song' }] as const;
  protected readonly stats = signal<PushStats | null>(null);
  protected readonly loading = signal(false);
  protected readonly error = signal('');
  protected readonly testing = signal(false);
  protected readonly testResult = signal('');
  protected readonly audience = signal<'everyone' | 'one'>('everyone');
  protected readonly userQuery = signal('');
  protected readonly users = signal<TargetUser[]>([]);
  protected readonly person = signal<TargetUser | null>(null);
  protected readonly title = signal('');
  protected readonly body = signal('');
  protected readonly open = signal<'none' | 'page' | 'song'>('none');
  protected readonly page = signal('home');
  protected readonly pageId = signal('');
  protected readonly songQuery = signal('');
  protected readonly songs = signal<TargetSong[]>([]);
  protected readonly song = signal<TargetSong | null>(null);
  protected readonly counted = signal<{ count: number; devices: number } | null>(null);
  protected readonly confirm = signal(false);
  protected readonly busy = signal(false);
  protected readonly sentNote = signal('');
  protected readonly needsId = computed(() => PAGES.find((l) => l.type === this.page())?.needsId || '');
  protected readonly valid = computed(() =>
    !!this.title().trim()
    && (this.audience() === 'everyone' || !!this.person())
    && (this.open() !== 'page' || !this.needsId() || !!this.pageId().trim())
    && (this.open() !== 'song' || !!this.song()));
  protected readonly when = ago;
  private searchTimer: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    void this.load();
  }

  async load(): Promise<void> {
    this.loading.set(true);
    try {
      this.stats.set(await this.api.get<PushStats>('admin/push'));
      this.error.set('');
    } catch (e) {
      this.error.set(errorText(e));
    } finally {
      this.loading.set(false);
    }
  }

  protected kinds(s: PushStats): string {
    const parts = Object.entries(s.byKind).filter(([, n]) => n).map(([k, n]) => `${n} ${this.kind(k)}`);
    return parts.join(' · ') || 'nothing yet';
  }

  protected kind = (k: string) => KIND[k] || k.replace('_', ' ');
  protected status = (s: string) => STATUS[s] || s;

  protected setAudience(a: 'everyone' | 'one'): void {
    this.audience.set(a);
    this.counted.set(null);
  }

  private search(q: string, then: (r: { users: TargetUser[]; songs: TargetSong[] }) => void): void {
    clearTimeout(this.searchTimer);
    if (q.trim().length < 2) return then({ users: [], songs: [] });
    this.searchTimer = setTimeout(async () => {
      try {
        then(await this.api.get('admin/push/search', { q: q.trim() }));
      } catch {
        then({ users: [], songs: [] });
      }
    }, 250);
  }

  protected findUsers(q: string): void {
    this.userQuery.set(q);
    this.search(q, (r) => this.users.set(r.users));
  }

  protected findSongs(q: string): void {
    this.songQuery.set(q);
    this.search(q, (r) => this.songs.set(r.songs));
  }

  private link(): Record<string, string> {
    if (this.open() === 'page') return { type: this.page(), ...(this.needsId() ? { id: this.pageId().trim() } : {}) };
    const t = this.song();
    if (this.open() === 'song' && t) return { type: 'song', id: t.videoId, title: t.title, artist: t.artist, thumb: t.thumb };
    return { type: 'home' };
  }

  async test(): Promise<void> {
    this.testing.set(true);
    try {
      const r = await this.api.send<{ status: string; devices: number; configured: boolean }>('POST', 'admin/push/test');
      this.testResult.set(
        r.status === 'sent' ? `Sent to your ${r.devices === 1 ? 'phone' : r.devices + ' phones'}. It should buzz in a few seconds.`
          : r.status === 'no_devices' ? 'Your account has no phone that can get pushes. Open the Marrow app (1.3.0 or newer), log in and allow notifications.'
            : r.status === 'unconfigured' ? "Not sent: push isn't connected to Firebase on the server yet."
              : r.status === 'off' ? 'Not sent: notifications are switched off in your own settings.'
                : `Not sent (${r.status}).`);
      void this.load();
    } catch (e) {
      this.testResult.set(errorText(e));
    } finally {
      this.testing.set(false);
    }
  }

  async send(dryRun: boolean): Promise<void> {
    if (!this.valid()) return;
    if (!dryRun && !this.confirm()) return this.confirm.set(true);
    this.busy.set(true);
    this.sentNote.set('');
    try {
      const r = await this.api.send<{ count: number; devices: number; configured: boolean }>('POST', 'admin/push/broadcast', {
        title: this.title().trim(), body: this.body().trim(), link: this.link(), dryRun,
        ...(this.audience() === 'one' && this.person() ? { userId: this.person()!.id } : {}),
      });
      if (dryRun) this.counted.set({ count: r.count, devices: r.devices });
      else {
        this.sentNote.set(`On its way to ${r.count} ${r.count === 1 ? 'listener' : 'listeners'}${r.configured ? '' : " (not delivered: push isn't set up on the server)"}.`);
        this.counted.set(null);
        setTimeout(() => this.load(), 1200);
      }
    } catch (e) {
      this.sentNote.set(errorText(e));
    } finally {
      this.confirm.set(false);
      this.busy.set(false);
    }
  }
}
