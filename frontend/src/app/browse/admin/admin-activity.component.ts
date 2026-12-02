import { Component, NgZone, OnDestroy, inject, input, signal } from '@angular/core';
import { ViewService } from '../view.service';
import { AdminApiService, ago, errorText, secs } from './admin-api.service';
import { AdminStateService } from './admin-state.service';
import { FEED_KINDS, feedIcon, feedVerb } from './admin-feed';

const LIVE_MS = 15000;

// Admin → Activity: the live feed of every listener (plays, likes, searches, signups, playlists, reports, follows,
// Blends), filter by kind, "Load more" pages; Live refreshes the first page every 15 s while the tab is open.
// Also used on a listener's page with [userId] (that listener only, no Live).
@Component({
  selector: '[app-adm-activity]',
  host: { class: 'adm-section adm-activity' },
  template: `
    <div class="adm-bar">
      <div class="adm-chipset adm-chipset--scroll" role="radiogroup" aria-label="Kind">
        @for (k of kinds; track k.id) {
          <button type="button" role="radio" class="adm-chip" [class.is-active]="kind() === k.id" [attr.aria-checked]="kind() === k.id" (click)="pick(k.id)">{{ k.label }}</button>
        }
      </div>
      @if (!userId()) {
        <button type="button" class="adm-chip adm-live" [class.is-active]="state.activityLive()" [attr.aria-pressed]="state.activityLive()" (click)="toggleLive()"><i class="adm-live-dot" aria-hidden="true"></i> Live</button>
      }
    </div>
    @if (error()) {<p class="App__search-status is-empty">{{ error() }}</p>}
    <ul class="adm-feed">
      @for (e of items(); track $index) {
        <li [attr.data-kind]="e.kind">
          <i class="adm-feed-icon {{ icon(e.kind) }}" aria-hidden="true"></i>
          <span class="adm-main">
            <span><button type="button" class="adm-link adm-user-link" (click)="user(e.user?.id)"><b>{{ e.username }}</b></button> {{ verb(e.kind) }}
              @if (e.text) {
                @if (e.videoId) {<button type="button" class="adm-link" (click)="song(e.videoId)"><q>{{ e.text }}</q></button>}
                @else if (e.reportId) {<button type="button" class="adm-link" (click)="report(e.reportId)"><q>{{ e.text }}</q></button>}
                @else if (e.otherUserId) {<button type="button" class="adm-link" (click)="user(e.otherUserId)"><q>{{ e.text }}</q></button>}
                @else {<q>{{ e.text }}</q>}
              }
            </span>
            @if (e.detail || e.seconds) {<small>{{ e.detail }}@if (e.seconds) { · heard {{ secs(e.seconds) }}}@if (e.platform) { · {{ e.platform }}}</small>}
          </span>
          <time [attr.datetime]="e.at" [attr.title]="e.at">{{ ago(e.at) }}</time>
        </li>
      } @empty {
        @if (!loading()) {<li><span class="adm-main"><small>The graveyard is quiet.</small></span></li>}
      }
    </ul>
    @if (hasMore()) {<div class="adm-pager"><button type="button" class="ytm-pill adm-more" [disabled]="loading()" (click)="more()">Load more</button></div>}
    @else if (loading()) {<p class="App__search-status">Digging…</p>}
  `,
})
export class AdminActivityComponent implements OnDestroy {
  readonly userId = input<number | string | null>(null);
  protected readonly state = inject(AdminStateService);
  private readonly api = inject(AdminApiService);
  private readonly views = inject(ViewService);
  private readonly zone = inject(NgZone);
  protected readonly kinds = FEED_KINDS;
  protected readonly items = signal<any[]>([]);
  protected readonly hasMore = signal(false);
  protected readonly loading = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly localKind = signal('');
  protected readonly icon = feedIcon;
  protected readonly verb = feedVerb;
  protected readonly ago = ago;
  protected readonly secs = secs;
  private page = 1;
  private timer: any = null;
  private seq = 0;

  constructor() {
    queueMicrotask(() => {
      this.load(1);
      this.schedule();
    });
  }
  ngOnDestroy(): void {
    clearInterval(this.timer);
  }

  protected kind = () => (this.userId() ? this.localKind() : this.state.activityKind());

  private schedule(): void {
    clearInterval(this.timer);
    if (this.userId() || !this.state.activityLive()) return;
    this.zone.runOutsideAngular(() => {
      this.timer = setInterval(() => document.visibilityState === 'visible' && this.page === 1 && this.zone.run(() => this.load(1, true)), LIVE_MS);
    });
  }

  async load(page: number, quiet = false): Promise<void> {
    const my = ++this.seq;
    if (!quiet) this.loading.set(true);
    try {
      const d = await this.api.activity({ kind: this.kind() || undefined, user: this.userId() ?? undefined, page, size: 30 });
      if (my !== this.seq) return;
      this.items.set(page === 1 ? d.results : [...this.items(), ...d.results]);
      this.hasMore.set(d.hasMore);
      this.page = page;
      this.error.set(null);
    } catch (e) {
      if (my === this.seq) this.error.set(errorText(e));
    } finally {
      if (my === this.seq) this.loading.set(false);
    }
  }

  protected pick(kind: string): void {
    if (this.userId()) this.localKind.set(kind);
    else this.state.activityKind.set(kind);
    this.items.set([]);
    this.load(1);
  }
  protected more(): void {
    this.load(this.page + 1);
  }
  protected toggleLive(): void {
    this.state.activityLive.update((v) => !v);
    this.schedule();
    if (this.state.activityLive()) this.load(1, true);
  }
  protected user(id: number | undefined): void {
    if (id != null && String(id) !== String(this.userId() ?? '')) this.views.open({ kind: 'admin', id: `user:${id}` });
  }
  protected song(videoId: string): void {
    this.views.open({ kind: 'admin', id: `song:${videoId}` });
  }
  protected report(id: number): void {
    this.views.open({ kind: 'admin', id: `report:${id}` });
  }
}
