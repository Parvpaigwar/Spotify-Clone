import { Component, computed, inject, signal } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { YtMusicApi } from '../../core/ytmusic';
import { ago, errorText } from './admin-api.service';

interface PushStats {
  configured: boolean; devices: number; listeners: number; disabledDevices: number; sentToday: number; queued: number;
  failedToday: number; byKind: Record<string, number>;
  recent: { id: number; user: string; kind: string; title: string; status: string; at: string; devices: number }[];
}

const LINKS: { type: string; label: string; needsId?: string }[] = [
  { type: 'home', label: 'Home' }, { type: 'whats-new', label: "What's new" }, { type: 'friends', label: 'Friends' },
  { type: 'stats', label: 'Listening stats' }, { type: 'jam', label: 'Jam' },
  { type: 'artist', label: 'An artist page', needsId: 'Artist id' }, { type: 'album', label: 'An album page', needsId: 'Album id' },
  { type: 'playlist', label: 'A playlist page', needsId: 'Playlist id' }, { type: 'shared-playlist', label: 'A shared playlist', needsId: 'Share token' },
];
const STATUS: Record<string, string> = {
  sent: 'Sent', queued: 'Waiting (quiet hours)', failed: 'Failed', dropped: 'Dropped', unconfigured: 'Not sent (not set up)',
};

// Admin → Push: how many phones can be reached, what went out today, "Send test to me", and a broadcast to
// everyone who has App news on (preview, then count, then send). Server: GET admin/push, POST admin/push/test,
// POST admin/push/broadcast {title, body, link, dryRun} (backend/api/views/push.py).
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

      <section class="adm-card ntf-compose" id="pushBroadcast">
        <div class="adm-card-head"><h2>Tell everyone</h2><span class="App__search-note">goes to listeners with App news on</span></div>
        <label class="ntf-field">Title <input type="text" id="pushTitle" maxlength="80" [value]="title()" (input)="title.set($any($event.target).value); counted.set(null)" placeholder="Fresh bones are here" /></label>
        <label class="ntf-field">Message <textarea id="pushBody" maxlength="240" rows="2" [value]="body()" (input)="body.set($any($event.target).value); counted.set(null)" placeholder="Jams now keep playing with the screen off."></textarea></label>
        <div class="ntf-field-row">
          <label class="ntf-field">Opens <select id="pushLink" (change)="link.set($any($event.target).value); counted.set(null)">
            @for (l of links; track l.type) {<option [value]="l.type" [selected]="l.type === link()">{{ l.label }}</option>}
          </select></label>
          @if (needsId(); as label) {<label class="ntf-field">{{ label }} <input type="text" id="pushLinkId" [value]="linkId()" (input)="linkId.set($any($event.target).value); counted.set(null)" /></label>}
        </div>
        <div class="ntf-preview" id="pushPreview" aria-label="Preview">
          <span class="ntf-preview-app"><i class="fa-solid fa-skull" aria-hidden="true"></i> Marrow Music · now</span>
          <strong>{{ title() || 'Title' }}</strong>
          <span>{{ body() || 'Your message' }}</span>
        </div>
        <div class="adm-bar">
          <button class="ytm-pill" type="button" id="pushCount" [disabled]="!valid() || busy()" (click)="send(true)">Count listeners</button>
          @if (counted() !== null) {
            <button class="ytm-pill ytm-pill--primary" type="button" id="pushSend" [disabled]="busy() || !counted()" (click)="send(false)">
              {{ confirm() ? 'Tap again to send to ' + counted() : 'Send to ' + counted() + (counted() === 1 ? ' listener' : ' listeners') }}
            </button>
          }
        </div>
        @if (sentNote()) {<p class="App__search-note" id="pushSentNote">{{ sentNote() }}</p>}
      </section>

      <section class="adm-card" id="pushRecent">
        <div class="adm-card-head"><h2>Latest pushes</h2></div>
        @if (!s.recent.length) {<p class="App__search-note">Nothing sent yet.</p>}
        <ul class="ntf-log">
          @for (r of s.recent; track r.id) {
            <li><b>{{ r.title }}</b><span>{{ r.user }} · {{ r.kind }} · {{ status(r.status) }} · {{ when(r.at) }}</span></li>
          }
        </ul>
      </section>
    }
  `,
})
export class AdminPushComponent {
  private readonly api = inject(YtMusicApi);
  protected readonly links = LINKS;
  protected readonly stats = signal<PushStats | null>(null);
  protected readonly loading = signal(false);
  protected readonly error = signal('');
  protected readonly testing = signal(false);
  protected readonly testResult = signal('');
  protected readonly title = signal('');
  protected readonly body = signal('');
  protected readonly link = signal('home');
  protected readonly linkId = signal('');
  protected readonly counted = signal<number | null>(null);
  protected readonly confirm = signal(false);
  protected readonly busy = signal(false);
  protected readonly sentNote = signal('');
  protected readonly needsId = computed(() => LINKS.find((l) => l.type === this.link())?.needsId || '');
  protected readonly valid = computed(() => !!this.title().trim() && (!this.needsId() || !!this.linkId().trim()));
  protected readonly when = ago;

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
    const parts = Object.entries(s.byKind).filter(([, n]) => n).map(([k, n]) => `${n} ${k.replace('_', ' ')}`);
    return parts.join(' · ') || 'nothing yet';
  }

  protected status = (s: string) => STATUS[s] || s;

  async test(): Promise<void> {
    this.testing.set(true);
    try {
      const r = await this.api.send<{ status: string; devices: number; configured: boolean }>('POST', 'admin/push/test');
      this.testResult.set(
        r.status === 'sent' ? `Sent to your ${r.devices === 1 ? 'phone' : r.devices + ' phones'}. It should buzz in a few seconds.`
          : r.status === 'no_devices' ? 'Your account has no phone that can get pushes. Open the Marrow app (1.3.0 or newer), log in and allow notifications.'
            : r.status === 'unconfigured' ? "Not sent: push isn't connected to Firebase on the server yet."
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
      const link = { type: this.link(), ...(this.needsId() ? { id: this.linkId().trim() } : {}) };
      const r = await this.api.send<{ count: number; configured: boolean }>('POST', 'admin/push/broadcast', { title: this.title().trim(), body: this.body().trim(), link, dryRun });
      if (dryRun) this.counted.set(r.count);
      else {
        this.sentNote.set(`On its way to ${r.count} ${r.count === 1 ? 'listener' : 'listeners'}${r.configured ? '' : " (not delivered: push isn't set up on the server)"}.`);
        this.counted.set(null);
        setTimeout(() => this.load(), 1500);
      }
    } catch (e) {
      this.sentNote.set(errorText(e));
    } finally {
      this.confirm.set(false);
      this.busy.set(false);
    }
  }
}
