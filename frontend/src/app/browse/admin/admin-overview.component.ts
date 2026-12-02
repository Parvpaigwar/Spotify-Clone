import { Component, computed, inject, signal } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { FALLBACK_IMAGE } from '../../core/media';
import { ViewService } from '../view.service';
import { AdminApiService, PERIODS, Period, errorText, metricId, mins } from './admin-api.service';
import { AdminStateService } from './admin-state.service';
import { AdminChartComponent } from './admin-chart.component';

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const PLATFORM: Record<string, string> = { web: 'Website', android: 'Android', ios: 'iPhone', unknown: 'Not recorded' };
const MODE_LABEL: Record<string, string> = { web: 'Website mode', app: 'App mode', unknown: 'Not recorded' };

// Admin → Overview: KPI tiles (each opens who is behind the number), 30-day charts, the hour-of-day heatmap, top
// songs / artists / searches / genres for the chosen period, website vs app, devices, and how each number is counted.
@Component({
  selector: '[app-adm-overview]',
  host: { class: 'adm-section adm-overview' },
  imports: [DecimalPipe, AdminChartComponent],
  template: `
    <div class="adm-bar">
      <div class="adm-chipset" role="radiogroup" aria-label="Period">
        @for (p of periods; track p.id) {
          <button type="button" role="radio" class="adm-chip" [class.is-active]="state.period() === p.id" [attr.aria-checked]="state.period() === p.id" (click)="setPeriod(p.id)">{{ p.label }}</button>
        }
      </div>
      <button class="ytm-pill adm-refresh" type="button" [disabled]="loading()" (click)="load()"><i class="fa-solid fa-rotate" [class.fa-spin]="loading()" aria-hidden="true"></i> Refresh</button>
    </div>
    @if (error()) {<p class="App__search-status is-empty">{{ error() }}</p>}

    @if (state.overview(); as d) {
      @let L = d.listening[d.period];
      <p class="App__search-note adm-updated">Updated {{ clock(d.generatedAt) }} · {{ periodLabel(d.period) }}</p>
      <div class="adm-tiles">
        <button type="button" class="adm-tile adm-tile--hero" data-metric="signups" (click)="metric('signups')"><b>{{ d.users.total | number }}</b><span>listeners joined</span><small>+{{ d.users.newToday }} today · +{{ d.users.new7d }} this week · +{{ d.users.new30d }} in 30 days</small></button>
        <button type="button" class="adm-tile adm-tile--live" data-metric="activeNow" (click)="metric('activeNow')"><b>{{ d.users.activeNow | number }}</b><span><i class="adm-live-dot" aria-hidden="true"></i>active now</span><small>in the last 5 minutes</small></button>
        <button type="button" class="adm-tile" data-metric="active" (click)="metric('active', 'today')"><b>{{ d.users.dau | number }}</b><span>active today</span><small>{{ d.users.wau }} this week (WAU) · {{ d.users.mau }} in 30 days (MAU)</small></button>
        <button type="button" class="adm-tile" data-metric="minutes" (click)="metric('minutes')"><b>{{ L.minutes | number }}</b><span>minutes listened</span><small>{{ hours(L.minutes) }} · {{ periodLabel(d.period) }}</small></button>
        <button type="button" class="adm-tile" data-metric="plays" (click)="metric('plays')"><b>{{ L.plays | number }}</b><span>plays</span><small>{{ d.listening.today.plays }} today · {{ d.listening['7d'].plays }} this week · {{ d.listening.all.plays }} ever · {{ L.skips }} skips</small></button>
        <button type="button" class="adm-tile" data-metric="listeners" (click)="metric('listeners')"><b>{{ L.listeners | number }}</b><span>listeners who played</span><small>{{ periodLabel(d.period) }}</small></button>
        <button type="button" class="adm-tile" data-metric="sessions" (click)="metric('sessions', '30d')"><b>{{ d.listening.avgSessionMin }}</b><span>min per session</span><small>{{ d.listening.sessions30d }} sessions in 30 days</small></button>
        <button type="button" class="adm-tile" data-metric="verified" (click)="metric('verified', 'all')"><b>{{ d.users.verified | number }}</b><span>verified emails</span><small>{{ pct(d.users.verified, d.users.total) }} of listeners</small></button>
        <button type="button" class="adm-tile" data-metric="playlists" (click)="metric('playlists')"><b>{{ d.library.playlists | number }}</b><span>playlists made</span><small>+{{ d.library.starterPlaylists }} starter · {{ d.library.blends }} blends</small></button>
        <button type="button" class="adm-tile" data-metric="likes" (click)="metric('likes')"><b>{{ d.library.likes | number }}</b><span>liked songs</span><small>{{ d.library.likes7d }} this week · {{ d.library.follows }} follows</small></button>
        <button type="button" class="adm-tile" data-metric="searches" (click)="metric('searches')"><b>{{ d.searches.period | number }}</b><span>searches</span><small>{{ d.searches.total | number }} ever</small></button>
        <button type="button" class="adm-tile" data-metric="reports" (click)="metric('reports', 'all')"><b>{{ d.reports.open + d.reports.in_progress }}</b><span>open reports</span><small>{{ d.reports.new }} new · {{ d.reports.total }} in all</small></button>
      </div>

      <div class="adm-charts">
        <section app-adm-chart key="signups" title="New listeners" [series]="d.charts.signups" (open)="metric('signups', '30d')" (pick)="metric('signups', '30d', { name: 'day', value: $event })"></section>
        <section app-adm-chart key="plays" title="Plays" [series]="d.charts.plays" (open)="metric('plays', '30d')" (pick)="metric('plays', '30d', { name: 'day', value: $event })"></section>
        <section app-adm-chart key="minutes" title="Minutes listened" unit=" min" [series]="d.charts.minutes" (open)="metric('minutes', '30d')" (pick)="metric('minutes', '30d', { name: 'day', value: $event })"></section>
        <section app-adm-chart key="listeners" title="Listeners per day" [series]="d.charts.listeners" (open)="metric('listeners', '30d')" (pick)="metric('listeners', '30d', { name: 'day', value: $event })"></section>
      </div>

      <section class="adm-card adm-heat-card">
        <div class="adm-card-head"><button type="button" class="adm-link" (click)="metric('minutes', '30d')"><h2>When they listen</h2></button><span class="App__search-note">minutes per hour · last 30 days</span></div>
        <div class="adm-heat" role="img" aria-label="Minutes listened by weekday and hour">
          @for (row of heat(); track $index; let wd = $index) {
            <span class="adm-heat-day">{{ days[wd] }}</span>
            @for (v of row; track $index; let h = $index) {
              <button type="button" class="adm-heat-cell" [style.--a]="v.a" [attr.data-slot]="wd + '-' + h" [attr.title]="days[wd] + ' ' + h + ':00 · ' + v.m + ' min'" [attr.aria-label]="days[wd] + ' ' + h + ':00, ' + v.m + ' minutes'" [disabled]="!v.m" (click)="metric('minutes', '30d', { name: 'slot', value: wd + '-' + h })"></button>
            }
          }
          <span></span>@for (h of hoursAxis; track h) {<span class="adm-heat-hour">{{ h % 6 === 0 ? h : '' }}</span>}
        </div>
      </section>

      <div class="adm-cols">
        <section class="adm-card">
          <div class="adm-card-head"><button type="button" class="adm-link" data-head="songs" (click)="metric('plays')"><h2>Top songs</h2></button><span class="App__search-note">{{ periodLabel(d.period) }}</span></div>
          @if (d.top.songs.length) {
            <ol class="adm-list">
              @for (t of d.top.songs; track t.videoId; let i = $index) {
                <li><button type="button" class="adm-row" (click)="song(t.videoId)"><span class="adm-rank">{{ i + 1 }}</span><img [src]="t.thumbnail || fallback" alt="" loading="lazy" (error)="$any($event.target).src = fallback" /><span class="adm-main"><b>{{ t.title }}</b><small>{{ t.artists }}</small></span><span class="adm-num">{{ t.plays }}<small> plays · {{ t.minutes }} min · {{ t.listeners }} {{ t.listeners === 1 ? 'listener' : 'listeners' }}</small></span></button></li>
              }
            </ol>
          } @else {<p class="App__search-status is-empty">No plays in this period.</p>}
        </section>
        <section class="adm-card">
          <div class="adm-card-head"><button type="button" class="adm-link" data-head="artists" (click)="metric('plays')"><h2>Top artists</h2></button><span class="App__search-note">{{ periodLabel(d.period) }}</span></div>
          @if (d.top.artists.length) {
            <ol class="adm-list adm-list--bars">
              @for (a of d.top.artists; track a.name; let i = $index) {
                <li><button type="button" class="adm-row" data-artist (click)="metric('plays', undefined, { name: 'artist', value: a.name })"><span class="adm-rank">{{ i + 1 }}</span><span class="adm-main"><b>{{ a.name }}</b><i class="adm-meter"><i [style.width.%]="(a.plays / (d.top.artists[0].plays || 1)) * 100"></i></i></span><span class="adm-num">{{ a.plays }}<small> plays · {{ a.minutes }} min</small></span></button></li>
              }
            </ol>
          } @else {<p class="App__search-status is-empty">Nobody played anything in this period.</p>}
        </section>
        <section class="adm-card">
          <div class="adm-card-head"><button type="button" class="adm-link" (click)="metric('searches')"><h2>Top searches</h2></button><span class="App__search-note">{{ periodLabel(d.period) }}</span></div>
          @if (d.top.searches.length) {
            <ul class="adm-chips">@for (q of d.top.searches; track q.query) {<li><button type="button" class="adm-chipbtn" data-query (click)="metric('searches', undefined, { name: 'query', value: q.query })"><span>{{ q.query }}</span><b>{{ q.count }}</b></button></li>}</ul>
          } @else {<p class="App__search-status is-empty">No searches in this period.</p>}
          <div class="adm-card-head adm-card-head--sub"><button type="button" class="adm-link" (click)="metric('genres', 'all')"><h2>Top genres</h2></button><span class="App__search-note">from taste</span></div>
          @if (d.top.genres.length) {
            <ul class="adm-chips">@for (g of d.top.genres; track g.name) {<li><button type="button" class="adm-chipbtn" data-genre (click)="metric('genres', 'all', { name: 'genre', value: g.name })"><span>{{ g.name }}</span><b>{{ g.score | number: '1.0-0' }}</b></button></li>}</ul>
          } @else {<p class="App__search-status is-empty">No taste yet.</p>}
        </section>
      </div>

      <div class="adm-cols">
        <section class="adm-card">
          <div class="adm-card-head"><button type="button" class="adm-link" data-head="modes" (click)="metric('modes')"><h2>Website or app</h2></button><span class="App__search-note">plays · {{ periodLabel(d.period) }}</span></div>
          <ul class="adm-list adm-list--bars">
            @for (m of split(d.modes); track m.key) {
              <li><button type="button" class="adm-row" data-mode (click)="metric('plays', undefined, { name: 'mode', value: m.key })"><span class="adm-main"><b>{{ modeLabel(m.key) }}</b><i class="adm-meter"><i [style.width.%]="m.share"></i></i></span><span class="adm-num">{{ m.plays }}<small> plays · {{ m.minutes }} min</small></span></button></li>
            } @empty {<li><span class="adm-main"><small>No plays in this period.</small></span></li>}
          </ul>
        </section>
        <section class="adm-card">
          <div class="adm-card-head"><button type="button" class="adm-link" data-head="platforms" (click)="metric('platforms')"><h2>Platforms</h2></button><span class="App__search-note">plays · {{ periodLabel(d.period) }}</span></div>
          <ul class="adm-list adm-list--bars">
            @for (m of split(d.platforms); track m.key) {
              <li><button type="button" class="adm-row" data-platform (click)="metric('plays', undefined, { name: 'platform', value: m.key })"><span class="adm-main"><b>{{ platformLabel(m.key) }}</b><i class="adm-meter"><i [style.width.%]="m.share"></i></i></span><span class="adm-num">{{ m.plays }}<small> plays · {{ m.minutes }} min</small></span></button></li>
            } @empty {<li><span class="adm-main"><small>No plays in this period.</small></span></li>}
          </ul>
        </section>
        <section class="adm-card">
          <div class="adm-card-head"><button type="button" class="adm-link" data-head="devices" (click)="metric('devices', '30d')"><h2>Devices</h2></button><span class="App__search-note">logins used in 30 days</span></div>
          <ul class="adm-list">
            @for (x of d.devices; track x.name) {<li><button type="button" class="adm-row" data-device (click)="metric('devices', '30d', { name: 'device', value: x.name })"><span class="adm-main"><b>{{ x.name }}</b></span><span class="adm-num">{{ x.count }}</span></button></li>}
            @empty {<li><span class="adm-main"><small>No logins in 30 days.</small></span></li>}
          </ul>
        </section>
      </div>

      <details class="adm-card adm-how" id="admHow">
        <summary><i class="fa-regular fa-circle-question" aria-hidden="true"></i> How is this counted?</summary>
        <dl>
          <dt>Minutes listened</dt><dd>{{ d.how.minutes }} In this period {{ L.loggedMinutes | number }} minutes were logged by the apps, {{ L.minutes | number }} of them really heard.</dd>
          <dt>Plays</dt><dd>{{ d.how.plays }}</dd>
          <dt>Active · DAU / WAU / MAU</dt><dd>{{ d.how.active }}</dd>
          <dt>Active now</dt><dd>{{ d.how.activeNow }}</dd>
          <dt>Sessions</dt><dd>{{ d.how.sessions }}</dd>
          <dt>Listeners</dt><dd>{{ d.how.listeners }} @if (d.listening.guest.plays) {Plays without an account: {{ d.listening.guest.plays }} ({{ d.listening.guest.minutes }} min).}</dd>
          <dt>Website or app</dt><dd>{{ d.how.mode }}</dd>
          <dt>Devices</dt><dd>{{ d.how.devices }}</dd>
          <dt>Genres</dt><dd>{{ d.how.genres }}</dd>
        </dl>
      </details>
    } @else if (loading()) {
      <p class="App__search-status">Digging…</p>
    }
  `,
})
export class AdminOverviewComponent {
  protected readonly views = inject(ViewService);
  protected readonly state = inject(AdminStateService);
  private readonly api = inject(AdminApiService);
  protected readonly periods = PERIODS;
  protected readonly days = DAYS;
  protected readonly hoursAxis = Array.from({ length: 24 }, (_, i) => i);
  protected readonly fallback = FALLBACK_IMAGE;
  protected readonly loading = signal(false);
  protected readonly error = signal<string | null>(null);

  protected readonly heat = computed(() => {
    const h: number[][] = this.state.overview()?.heatmap || [];
    const max = Math.max(1, ...h.flat());
    return h.map((row) => row.map((m) => ({ m, a: m ? (0.18 + 0.82 * (m / max)).toFixed(2) : '0' })));
  });

  constructor() {
    this.load();
  }

  async load(): Promise<void> {
    if (this.loading()) return;
    this.loading.set(true);
    try {
      this.state.overview.set(await this.api.overview(this.state.period()));
      this.error.set(null);
      this.api.refreshBadge();
    } catch (e) {
      this.error.set(errorText(e));
    } finally {
      this.loading.set(false);
    }
  }

  protected setPeriod(p: Period): void {
    this.state.period.set(p);
    this.load();
  }

  protected metric(key: string, period?: Period, filter?: { name: string; value: string }): void {
    this.views.open({ kind: 'admin', id: metricId(key, period || this.state.period(), filter) });
  }
  protected song(videoId: string): void {
    this.views.open({ kind: 'admin', id: `song:${videoId}` });
  }

  protected split(obj: Record<string, { plays: number; minutes: number }>) {
    const list = Object.entries(obj || {}).map(([key, v]) => ({ key, ...v }));
    const total = list.reduce((s, x) => s + x.plays, 0) || 1;
    return list.sort((a, b) => b.plays - a.plays).map((x) => ({ ...x, share: (x.plays / total) * 100 }));
  }
  protected modeLabel = (k: string) => MODE_LABEL[k] || k;
  protected platformLabel = (k: string) => PLATFORM[k] || k;
  protected periodLabel = (p: string) => ({ today: 'today', '7d': 'last 7 days', '30d': 'last 30 days', all: 'all time' } as any)[p] || p;
  protected pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : '0%');
  protected hours = mins;
  protected clock = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}
