import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { ViewService } from '../view.service';
import { AdminApiService, MetricPage, PERIODS, Period, errorText, metricId } from './admin-api.service';
import { AdminChartComponent } from './admin-chart.component';
import { AdminTableComponent } from './admin-table.component';

// Admin → what is behind one number (page id `metric:<key>:<period>[:<filter>]`, services/admin_metrics.py): the
// number, sibling numbers as tiles (each opens its own page), a chart (a day's bar opens that day), and full
// sortable tables: e.g. "minutes this week" = who listened how long, which songs got the minutes, which artists,
// and the play log. Period chips and the filter's ✕ REPLACE the page (no extra back step); everything else opens a
// new page (one back step each).
@Component({
  selector: '[app-adm-metric]',
  host: { class: 'adm-section adm-metric', '[attr.data-metric-page]': 'metricKey()' },
  imports: [DecimalPipe, AdminChartComponent, AdminTableComponent],
  template: `
    <header class="mw-page-head adm-head">
      <div>
        <p class="ytm-kicker">Admin · breakdown</p>
        <h1>{{ d()?.title || metricKey() }}</h1>
        @if (d()?.note) {<p class="ytm-sub adm-note"><i class="fa-regular fa-circle-question" aria-hidden="true"></i> {{ d()!.note }}</p>}
      </div>
    </header>
    <div class="adm-bar">
      <div class="adm-chipset" role="radiogroup" aria-label="Period">
        @for (p of periods; track p.id) {
          <button type="button" role="radio" class="adm-chip" [class.is-active]="period() === p.id" [attr.aria-checked]="period() === p.id" (click)="setPeriod(p.id)">{{ p.label }}</button>
        }
      </div>
      @if (d()?.filter; as f) {
        <button type="button" class="adm-chip is-active adm-filter" id="admMetricFilter" (click)="clearFilter()" aria-label="Remove the filter">{{ f.label }} <i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
      }
    </div>
    @if (error()) {<p class="App__search-status is-empty">{{ error() }}</p>}
    @if (d(); as d) {
      <p class="App__search-note adm-sum" id="admMetricSum"><b>{{ d.sum | number }}</b> {{ d.unit }} · {{ periodLabel(d.period) }}@if (loading()) { · digging…}</p>
      @if (d.totals.length) {
        <div class="adm-tiles adm-tiles--small">
          @for (t of d.totals; track t.key) {
            @if (t.metric || t.filter) {
              <button type="button" class="adm-tile" [attr.data-total]="t.key" (click)="openTotal(t)"><b>{{ t.value | number }}</b><span>{{ t.label }}</span></button>
            } @else {
              <div class="adm-tile" [attr.data-total]="t.key"><b>{{ t.value | number }}</b><span>{{ t.label }}</span></div>
            }
          }
        </div>
      }
      @if (d.chart; as c) {
        <div class="adm-charts adm-charts--one">
          <section app-adm-chart [key]="'metric-' + d.key" [title]="c.title" [unit]="c.unit ? ' ' + c.unit : ''" [note]="c.hourly ? 'per hour' : periodLabel(d.period)"
                   [series]="c.series" (open)="tabId.set('log')" (pick)="day($event)"></section>
        </div>
      }
      @if (d.tables.length > 1) {
        <nav class="adm-chipset adm-table-tabs" role="tablist" aria-label="Lists">
          @for (t of d.tables; track t.id) {
            <button type="button" role="tab" class="adm-chip" [attr.data-tab]="t.id" [class.is-active]="tab()?.id === t.id" [attr.aria-selected]="tab()?.id === t.id" (click)="tabId.set(t.id)">{{ t.title }} <b>{{ t.total | number }}</b></button>
          }
        </nav>
      }
      @if (tab(); as t) {
        <section class="adm-card">
          @if (d.tables.length === 1) {<div class="adm-card-head"><h2>{{ t.title }}</h2><span class="App__search-note">{{ t.total | number }}</span></div>}
          @for (x of [t]; track x.id + d.period + (d.filter?.value || '')) {
            <div app-adm-table [table]="x" [metricKey]="d.key" [period]="d.period"></div>
          }
        </section>
      }
    } @else if (loading()) {<p class="App__search-status">Digging…</p>}
  `,
})
export class AdminMetricComponent {
  readonly metricKey = input.required<string>();
  readonly period = input<string>('7d');
  readonly filter = input<string>('');
  private readonly api = inject(AdminApiService);
  private readonly views = inject(ViewService);
  protected readonly periods = PERIODS;
  protected readonly d = signal<MetricPage | null>(null);
  protected readonly loading = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly tabId = signal('');
  protected readonly tab = computed(() => {
    const ts = this.d()?.tables || [];
    return ts.find((t) => t.id === this.tabId()) || ts[0] || null;
  });
  private seq = 0;

  constructor() {
    effect(() => {
      const key = this.metricKey();
      const p = (this.period() || '7d') as Period;
      const f = this.filter();
      untracked(() => this.load(key, p, f));
    });
  }

  async load(key: string, period: Period, filter: string): Promise<void> {
    const my = ++this.seq;
    this.loading.set(true);
    try {
      const d = await this.api.metric(key, period, filter);
      if (my !== this.seq) return;
      if (this.d()?.key !== d.key) this.tabId.set('');
      this.d.set(d);
      this.error.set(null);
    } catch (e) {
      if (my === this.seq) this.error.set(errorText(e));
    } finally {
      if (my === this.seq) this.loading.set(false);
    }
  }
  private filterObj() {
    const f = this.d()?.filter;
    return f ? { name: f.name, value: f.value } : null;
  }
  protected setPeriod(p: Period): void {
    // the period is part of the page's id: Back returns to the period seen before
    this.views.replace({ kind: 'admin', id: metricId(this.metricKey(), p, this.filterObj()) });
  }
  protected clearFilter(): void {
    this.views.replace({ kind: 'admin', id: metricId(this.metricKey(), this.period()) });
  }
  protected day(date: string): void {
    this.views.open({ kind: 'admin', id: metricId(this.metricKey(), this.period(), { name: 'day', value: date }) });
  }
  protected openTotal(t: MetricPage['totals'][number]): void {
    if (t.filter) this.views.open({ kind: 'admin', id: metricId(this.d()?.key === 'modes' || this.d()?.key === 'platforms' ? 'plays' : this.metricKey(), this.period(), t.filter) });
    else if (t.metric) this.views.open({ kind: 'admin', id: metricId(t.metric, t.period || this.period(), this.filterObj()) });
  }
  protected periodLabel = (p: string) => ({ today: 'today', '7d': 'last 7 days', '30d': 'last 30 days', all: 'all time' } as any)[p] || p;
}
