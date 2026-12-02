import { Component, effect, inject, input, signal, untracked } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { ViewService } from '../view.service';
import { AdminApiService, PERIODS, Page, Period, ago, errorText, when } from './admin-api.service';

const TITLES: Record<string, { title: string; unit: string }> = {
  minutes: { title: 'Minutes listened', unit: 'min' }, plays: { title: 'Plays', unit: 'plays' },
  listeners: { title: 'Listeners who played', unit: 'min' }, active: { title: 'Active listeners', unit: '' },
  signups: { title: 'New listeners', unit: '' }, verified: { title: 'Verified emails', unit: '' },
  likes: { title: 'Liked songs', unit: '' }, playlists: { title: 'Playlists made', unit: '' },
  searches: { title: 'Searches', unit: '' }, sessions: { title: 'Listening sessions', unit: 'sessions' },
};

// Admin → what is behind one number: e.g. "minutes listened this week" = who listened and how long. Rows open the
// listener (and the song, for likes). The note says how the number is counted.
@Component({
  selector: '[app-adm-metric]',
  host: { class: 'adm-section adm-metric' },
  imports: [DecimalPipe],
  template: `
    <header class="mw-page-head adm-head">
      <div>
        <p class="ytm-kicker">Admin · breakdown</p>
        <h1>{{ meta().title }}</h1>
        @if (d()?.note) {<p class="ytm-sub adm-note"><i class="fa-regular fa-circle-question" aria-hidden="true"></i> {{ d()!.note }}</p>}
      </div>
    </header>
    <div class="adm-chipset" role="radiogroup" aria-label="Period">
      @for (p of periods; track p.id) {
        <button type="button" role="radio" class="adm-chip" [class.is-active]="per() === p.id" [attr.aria-checked]="per() === p.id" (click)="setPeriod(p.id)">{{ p.label }}</button>
      }
    </div>
    @if (error()) {<p class="App__search-status is-empty">{{ error() }}</p>}
    @if (d(); as d) {
      <p class="App__search-note adm-sum" id="admMetricSum">{{ d.sum | number }} {{ meta().unit || (d.total === 1 ? 'entry' : 'entries') }} in all · {{ d.total | number }} rows</p>
      <ul class="adm-users adm-metric-rows">
        @for (r of d.results; track $index) {
          <li><button type="button" class="adm-row" (click)="open(r)">
            @if (r.user?.avatar) {<img class="adm-av" [src]="r.user.avatar" alt="" />} @else {<span class="adm-av">{{ r.user?.username?.[0] }}</span>}
            <span class="adm-main">
              <b>{{ r.user?.username }}@if (r.text) { · <q>{{ r.text }}</q>}</b>
              @if (r.label || r.at) {<small>{{ r.label }}@if (r.label && r.at) { · }@if (r.at) {<span>{{ when(r.at) }}</span>}</small>}
            </span>
            @if (r.value !== null && r.value !== undefined && meta().unit) {<span class="adm-num">{{ r.value | number }}<small> {{ meta().unit }}</small></span>}
            @else if (r.at) {<span class="adm-num"><small>{{ ago(r.at) }}</small></span>}
          </button></li>
        } @empty {<li><span class="adm-main"><small>Nothing in this period.</small></span></li>}
      </ul>
      @if (d.pages > 1) {
        <div class="adm-pager">
          <button type="button" class="ytm-pill" [disabled]="d.page <= 1" (click)="load(d.page - 1)">‹ Back</button>
          <span class="App__search-note">page {{ d.page }} of {{ d.pages }}</span>
          <button type="button" class="ytm-pill" [disabled]="d.page >= d.pages" (click)="load(d.page + 1)">More ›</button>
        </div>
      }
    } @else if (loading()) {<p class="App__search-status">Digging…</p>}
  `,
})
export class AdminMetricComponent {
  readonly metricKey = input.required<string>();
  readonly period = input<string>('7d');
  private readonly api = inject(AdminApiService);
  private readonly views = inject(ViewService);
  protected readonly periods = PERIODS;
  protected readonly per = signal<Period>('7d');
  protected readonly d = signal<Page<any> | null>(null);
  protected readonly loading = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly ago = ago;
  protected readonly when = when;
  protected meta = () => TITLES[this.metricKey()] || { title: this.metricKey(), unit: '' };

  constructor() {
    effect(() => {
      const key = this.metricKey();
      const p = (this.period() || '7d') as Period;
      untracked(() => {
        this.per.set(p);
        this.load(1, key);
      });
    });
  }

  async load(page = 1, key = this.metricKey()): Promise<void> {
    this.loading.set(true);
    try {
      this.d.set(await this.api.metric(key, this.per(), page));
      this.error.set(null);
    } catch (e) {
      this.error.set(errorText(e));
    } finally {
      this.loading.set(false);
    }
  }
  protected setPeriod(p: Period): void {
    // the period is part of the page's id: Back returns to the period seen before
    this.views.replace({ kind: 'admin', id: `metric:${this.metricKey()}:${p}` });
  }
  protected open(r: any): void {
    if (r.videoId && this.metricKey() === 'likes') this.views.open({ kind: 'admin', id: `song:${r.videoId}` });
    else if (r.user?.id != null) this.views.open({ kind: 'admin', id: `user:${r.user.id}` });
  }
}
