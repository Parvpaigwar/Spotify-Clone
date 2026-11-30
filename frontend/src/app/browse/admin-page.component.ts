import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { DatePipe, DecimalPipe } from '@angular/common';
import { AccountService } from '../core/account.service';
import { YtMusicApi } from '../core/ytmusic';
import { FALLBACK_IMAGE } from '../core/media';
import { ViewService } from './view.service';

// Admin overview (Profile → Admin, only for Marrow admins = Django is_staff): how many people joined and what is
// happening in the app. Data: GET admin/stats (server answers 403 to everyone else). Admins see every listener with full details (user decision 2026-11-30).
// Same page in Web and App mode (it only reads Marrow's own server).

interface DayCount { date: string; count: number }
interface Feed { kind: string; at: string; username: string; text: string; detail: string; seconds?: number }

const FEED_ICON: Record<string, string> = {
  play: 'fa-solid fa-play', like: 'fa-solid fa-heart', playlist: 'fa-solid fa-list', starter: 'fa-solid fa-gift',
  signup: 'fa-solid fa-user-plus', search: 'fa-solid fa-magnifying-glass',
};
const FEED_VERB: Record<string, string> = {
  play: 'played', like: 'liked', playlist: 'made the playlist', starter: 'got the starter playlist',
  signup: 'joined Marrow', search: 'searched',
};

@Component({
  selector: 'section[app-admin-page]',
  host: { class: 'mw-page adm' },
  imports: [DatePipe, DecimalPipe],
  template: `
    <header class="mw-page-head">
      <img class="mw-page-art" src="/theme/pins/vinyl-skull.webp" alt="" aria-hidden="true" />
      <div>
        <p class="ytm-kicker">Admin</p>
        <h1>The crypt keeper's view</h1>
        <p class="ytm-sub">Who joined Marrow and what they're digging up.</p>
      </div>
    </header>

    @if (!account.user()?.isAdmin) {
      <div class="mw-empty"><img src="/theme/pins/headache-headphones.webp" alt="" aria-hidden="true" /><p><strong>Admins only</strong></p></div>
    } @else {
      <div class="adm-bar">
        <span class="App__search-note">@if (data(); as d) {Updated {{ clock(d.generatedAt) }}} @else if (loading()) {Digging…}</span>
        <button class="ytm-pill adm-refresh" type="button" [disabled]="loading()" (click)="load()"><i class="fa-solid fa-rotate" [class.fa-spin]="loading()" aria-hidden="true"></i> Refresh</button>
      </div>

      @if (error()) {
        <p class="App__search-status is-empty">{{ error() }}</p>
      }
      @if (data(); as d) {
        <div class="adm-tiles">
          <div class="adm-tile adm-tile--hero"><b>{{ d.users.total | number }}</b><span>listeners joined</span><small>+{{ d.users.newToday }} today · +{{ d.users.new7d }} this week</small></div>
          <div class="adm-tile"><b>{{ d.users.activeToday | number }}</b><span>active today</span><small>{{ d.users.active7d }} this week · {{ d.users.active30d }} in 30 days</small></div>
          <div class="adm-tile"><b>{{ d.plays.total | number }}</b><span>plays</span><small>{{ d.plays.today }} today · {{ d.plays.last7d }} this week</small></div>
          <div class="adm-tile"><b>{{ d.plays.minutes7d | number }}</b><span>minutes this week</span><small>{{ d.plays.guest }} plays without an account</small></div>
          <div class="adm-tile"><b>{{ d.users.verified | number }}</b><span>verified emails</span><small>{{ pct(d.users.verified, d.users.total) }} of listeners</small></div>
          <div class="adm-tile"><b>{{ d.library.playlists | number }}</b><span>playlists made</span><small>+{{ d.library.starterPlaylists }} starter playlists</small></div>
          <div class="adm-tile"><b>{{ d.library.likes | number }}</b><span>liked songs</span><small>{{ d.library.likes7d }} this week</small></div>
          <div class="adm-tile"><b>{{ d.searches.total | number }}</b><span>searches</span><small>{{ d.searches.last7d }} this week</small></div>
        </div>

        <div class="adm-charts">
          @for (c of charts(); track c.key) {
            <section class="adm-card adm-chart" [attr.data-chart]="c.key">
              <div class="adm-card-head"><h2>{{ c.title }}</h2><span class="App__search-note">last 30 days · {{ c.total | number }}</span></div>
              <svg class="adm-svg" viewBox="0 0 300 110" preserveAspectRatio="none" role="img" [attr.aria-label]="c.title + ' per day, last 30 days'">
                <line class="adm-base" x1="0" x2="300" y1="96" y2="96" />
                @for (b of c.bars; track b.date) {
                  <g class="adm-bar-g">
                    <rect class="adm-hit" [attr.x]="b.x - 1" y="0" [attr.width]="b.w + 2" height="96" />
                    @if (b.h > 0) {<path class="adm-bar-mark" [attr.d]="b.d" />}
                    <title>{{ b.label }}: {{ b.count }}</title>
                  </g>
                }
              </svg>
              <div class="adm-axis"><span>{{ c.first }}</span><span>peak {{ c.max }}</span><span>today</span></div>
            </section>
          }
        </div>

        <div class="adm-cols">
          <section class="adm-card">
            <div class="adm-card-head"><h2>Top songs</h2><span class="App__search-note">this week</span></div>
            @if (d.topSongs.length) {
              <ol class="adm-list">
                @for (t of d.topSongs; track t.videoId; let i = $index) {
                  <li><span class="adm-rank">{{ i + 1 }}</span><img [src]="t.thumbnail || fallback" alt="" loading="lazy" (error)="$any($event.target).src = fallback" /><span class="adm-main"><b>{{ t.title }}</b><small>{{ t.artists }}</small></span><span class="adm-num">{{ t.plays }}<small> plays · {{ t.listeners }} {{ t.listeners === 1 ? "listener" : "listeners" }}</small></span></li>
                }
              </ol>
            } @else {<p class="App__search-status is-empty">No plays this week yet.</p>}
          </section>

          <section class="adm-card">
            <div class="adm-card-head"><h2>Top artists</h2><span class="App__search-note">this week</span></div>
            @if (d.topArtists.length) {
              <ol class="adm-list adm-list--bars">
                @for (a of d.topArtists; track a.name; let i = $index) {
                  <li><span class="adm-rank">{{ i + 1 }}</span><span class="adm-main"><b>{{ a.name }}</b><i class="adm-meter"><i [style.width.%]="(a.plays / d.topArtists[0].plays) * 100"></i></i></span><span class="adm-num">{{ a.plays }}</span></li>
                }
              </ol>
            } @else {<p class="App__search-status is-empty">Nobody has played anything this week.</p>}
          </section>

          <section class="adm-card">
            <div class="adm-card-head"><h2>Top searches</h2><span class="App__search-note">this week</span></div>
            @if (d.searches.top.length) {
              <ul class="adm-chips">
                @for (q of d.searches.top; track q.query) {<li><span>{{ q.query }}</span><b>{{ q.count }}</b></li>}
              </ul>
            } @else {<p class="App__search-status is-empty">No searches this week.</p>}
          </section>
        </div>

        <div class="adm-cols adm-cols--2">
          <section class="adm-card">
            <div class="adm-card-head"><h2>All listeners</h2><span class="App__search-note">{{ d.latestUsers.length }} · newest first</span></div>
            <ul class="adm-users">
              @for (u of d.latestUsers; track u.username) {
                <li [attr.data-user]="u.username">
                  @if (u.avatar) {<img class="adm-av" [src]="u.avatar" alt="" />} @else {<span class="adm-av">{{ u.username[0] }}</span>}
                  <span class="adm-main">
                    <b>{{ u.username }} @if (u.isAdmin) {<em class="adm-tag">admin</em>}</b>
                    <small>{{ u.email || 'no email' }}@if (u.verified) { <i class="fa-solid fa-circle-check adm-ok" title="Email verified" aria-label="verified"></i>}</small>
                    <small>joined {{ u.joined | date: 'd MMM y, HH:mm' }}@if (u.lastSeen) { · seen {{ ago(u.lastSeen) }}}</small>
                    <small>{{ u.likes || 0 }} likes · {{ u.playlists || 0 }} playlists · {{ u.searches || 0 }} searches · {{ u.playsWeek || 0 }} plays this week</small>
                  </span>
                  <span class="adm-num">{{ u.plays | number }}<small> plays</small></span>
                </li>
              }
            </ul>
          </section>

          <section class="adm-card">
            <div class="adm-card-head"><h2>What's happening</h2><span class="App__search-note">latest {{ d.activity.length }}</span></div>
            @if (d.activity.length) {
              <ul class="adm-feed">
                @for (e of d.activity; track $index) {
                  <li [attr.data-kind]="e.kind">
                    <i class="adm-feed-icon {{ icon(e.kind) }}" aria-hidden="true"></i>
                    <span class="adm-main"><span><b>{{ e.username }}</b> {{ verb(e.kind) }} @if (e.text) {<q>{{ e.text }}</q>}</span>@if (e.detail || e.seconds) {<small>{{ e.detail }}@if (e.seconds) { · {{ duration(e.seconds) }}}</small>}</span>
                    <time [attr.datetime]="e.at">{{ ago(e.at) }}</time>
                  </li>
                }
              </ul>
            } @else {<p class="App__search-status is-empty">The graveyard is quiet.</p>}
          </section>
        </div>
      }
    }
  `,
})
export class AdminPageComponent {
  protected readonly account = inject(AccountService);
  protected readonly views = inject(ViewService);
  private readonly api = inject(YtMusicApi);
  protected readonly fallback = FALLBACK_IMAGE;

  protected readonly data = signal<any | null>(null);
  protected readonly loading = signal(false);
  protected readonly error = signal<string | null>(null);

  protected readonly charts = computed(() => {
    const d = this.data();
    if (!d) return [];
    return [
      { key: 'signups', title: 'New listeners', series: d.charts.signups as DayCount[] },
      { key: 'plays', title: 'Plays', series: d.charts.plays as DayCount[] },
    ].map((c) => {
      const max = Math.max(1, ...c.series.map((p) => p.count));
      const step = 300 / Math.max(1, c.series.length);
      const w = Math.max(2, step - 2); // 2px gap between bars
      const bars = c.series.map((p, i) => {
        const h = p.count ? Math.max(3, (p.count / max) * 90) : 0;
        const x = i * step + 1;
        const r = Math.min(2, w / 2, h);
        const y = 96 - h;
        // rounded top, square base anchored on the baseline
        const dPath = `M${x},96 V${y + r} Q${x},${y} ${x + r},${y} H${x + w - r} Q${x + w},${y} ${x + w},${y + r} V96 Z`;
        return { date: p.date, count: p.count, x, w, h, d: dPath, label: this.dayLabel(p.date) };
      });
      return { ...c, bars, max: Math.max(...c.series.map((p) => p.count)), total: c.series.reduce((s, p) => s + p.count, 0),
               first: c.series.length ? this.dayLabel(c.series[0].date) : '' };
    });
  });

  constructor() {
    effect(() => {
      const admin = !!this.account.user()?.isAdmin;
      untracked(() => (admin ? this.load() : this.data.set(null)));
    });
  }

  async load(): Promise<void> {
    if (this.loading()) return;
    this.loading.set(true);
    try {
      this.data.set(await this.api.adminStats());
      this.error.set(null);
    } catch (e) {
      this.error.set(e?.status === 403 ? 'Only Marrow admins can open this.'
        : e?.code === 'OFFLINE' ? "Marrow's server isn't answering." : "Couldn't load the overview.");
    } finally {
      this.loading.set(false);
    }
  }

  protected icon = (kind: string) => FEED_ICON[kind] || 'fa-solid fa-bone';
  protected verb = (kind: string) => FEED_VERB[kind] || kind;
  protected pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : '0%');
  protected duration = (s: number) => (s >= 60 ? `${Math.floor(s / 60)} min ${s % 60 ? (s % 60) + ' s' : ''}`.trim() : `${s} s`);
  protected dayLabel = (iso: string) => new Date(iso + 'T00:00:00').toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  protected clock = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  protected ago(iso: string): string {
    const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
    if (s < 90) return 'just now';
    if (s < 3600) return `${Math.round(s / 60)} min ago`;
    if (s < 86400) return `${Math.round(s / 3600)} h ago`;
    if (s < 86400 * 60) return `${Math.round(s / 86400)} d ago`;
    return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  }
}
