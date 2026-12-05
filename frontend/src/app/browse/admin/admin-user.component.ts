import { Component, effect, inject, input, signal, untracked } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { FALLBACK_IMAGE } from '../../core/media';
import { ViewService } from '../view.service';
import { AdminApiService, ago, errorText, metricId, mins, secs, when } from './admin-api.service';
import { AdminChartComponent } from './admin-chart.component';
import { AdminActivityComponent } from './admin-activity.component';
import { REPORT_KINDS } from './admin-reports.component';
import { AdminVerifyComponent, VerifyResult } from './admin-verify.component';

// Admin → one listener: profile, totals (real minutes), last played, listening chart + hours, top songs / artists,
// taste, devices (logins), the full listening history (pages), searches, likes, playlists with their songs, recent
// search items, saved items, follows, Blends, their reports and their activity feed.
@Component({
  selector: '[app-adm-user]',
  host: { class: 'adm-section adm-user' },
  imports: [DecimalPipe, AdminChartComponent, AdminActivityComponent, AdminVerifyComponent],
  template: `
    @if (error()) {<p class="App__search-status is-empty">{{ error() }}</p>}
    @if (d(); as d) {
      @let p = d.profile;
      @let t = d.totals;
      <header class="adm-person">
        @if (p.avatar) {<img class="adm-av adm-av--big" [src]="p.avatar" alt="" />} @else {<span class="adm-av adm-av--big">{{ p.username[0] }}</span>}
        <div class="adm-main">
          <p class="ytm-kicker">Listener</p>
          <h1 class="adm-title">{{ p.displayName || p.username }}</h1>
          <p class="adm-sub">&#64;{{ p.username }}@if (p.isAdmin) {<em class="adm-tag">admin</em>}@if (p.activeNow) {<em class="adm-tag adm-tag--live">active now</em>}@if (!p.isActive) {<em class="adm-tag">disabled</em>}</p>
          <p class="adm-sub adm-signin">@if (p.google) {<em class="adm-tag adm-tag--google"><i class="fa-brands fa-google" aria-hidden="true"></i> Google</em> signs in with Google@if (p.googleEmail && p.googleEmail !== p.email) { ({{ p.googleEmail }})}@if (p.hasPassword) { · also has a password}} @else {<em class="adm-tag"><i class="fa-solid fa-envelope" aria-hidden="true"></i> Email</em> signs in with username / email + password}</p>
          <p class="adm-sub">{{ p.email || 'no email' }}@if (p.verified) { <i class="fa-solid fa-circle-check adm-ok" aria-label="verified"></i> verified {{ when(p.verifiedAt) }}} @else if (p.email) { · not verified}@if (p.hasPassword === false) { · no password yet}</p>
          <div app-adm-verify class="adm-verify--page" [userId]="p.id" [verified]="p.verified" [label]="p.username" (changed)="verifiedChanged($event)"></div>
        </div>
      </header>
      <dl class="adm-facts">
        <div><dt>Joined</dt><dd>{{ when(p.joined) }}</dd></div>
        <div><dt>Last login</dt><dd>{{ when(p.lastLogin) }}</dd></div>
        <div><dt>Last seen</dt><dd>{{ ago(p.lastSeen) }}</dd></div>
        <div><dt>First song</dt><dd>{{ when(d.firstPlayedAt) }}</dd></div>
      </dl>

      <div class="adm-tiles">
        <button type="button" class="adm-tile adm-tile--hero" data-total="minutes" (click)="mine('minutes')"><b>{{ t.minutes | number }}</b><span>minutes listened</span><small>{{ hours(t.minutes) }} · {{ t.minutes7d }} min this week</small></button>
        <button type="button" class="adm-tile" data-total="plays" (click)="mine('plays')"><b>{{ t.plays | number }}</b><span>plays</span><small>{{ t.plays7d }} this week · {{ t.skips }} skips · {{ t.sessions }} sessions, avg {{ t.avgSessionMin }} min</small></button>
        <button type="button" class="adm-tile" data-total="likes" (click)="mine('likes')"><b>{{ t.likes | number }}</b><span>likes</span><small>{{ t.playlists }} playlists · {{ t.saved }} saved</small></button>
        <button type="button" class="adm-tile" data-total="searches" (click)="mine('searches')"><b>{{ t.searches | number }}</b><span>searches</span><small>{{ t.following }} following · {{ t.followers }} followers · {{ t.blends }} blends · {{ t.reports }} reports</small></button>
      </div>

      @if (d.lastPlayed; as lp) {
        <section class="adm-card adm-last">
          <div class="adm-card-head"><h2>Last played</h2><span class="App__search-note">{{ ago(lp.at) }}</span></div>
          <button type="button" class="adm-row" (click)="song(lp.song.videoId)"><img [src]="lp.song.thumbnail || fallback" alt="" (error)="$any($event.target).src = fallback" /><span class="adm-main"><b>{{ lp.song.title }}</b><small>{{ lp.song.artists }} · {{ when(lp.at) }}</small></span><span class="adm-num">{{ secs(lp.seconds) }}<small> heard</small></span></button>
        </section>
      }

      <div class="adm-charts">
        <section app-adm-chart key="user-minutes" title="Minutes per day" unit=" min" [series]="d.chart" (open)="mine('minutes')" (pick)="mine('minutes')"></section>
        <section class="adm-card">
          <div class="adm-card-head"><h2>Hours of the day</h2><span class="App__search-note">minutes, all time</span></div>
          <div class="adm-hours">@for (m of d.hours; track $index; let h = $index) {<i [style.height.%]="hourPct(d.hours, m)" [attr.title]="h + ':00 · ' + m + ' min'"></i>}</div>
          <div class="adm-axis"><span>0:00</span><span>12:00</span><span>23:00</span></div>
        </section>
      </div>

      <div class="adm-cols">
        <section class="adm-card">
          <div class="adm-card-head"><h2>Top songs</h2><span class="App__search-note">all time</span></div>
          <ol class="adm-list">
            @for (s of d.topSongs; track s.videoId; let i = $index) {
              <li><button type="button" class="adm-row" (click)="song(s.videoId)"><span class="adm-rank">{{ i + 1 }}</span><img [src]="s.thumbnail || fallback" alt="" loading="lazy" (error)="$any($event.target).src = fallback" /><span class="adm-main"><b>{{ s.title }}</b><small>{{ s.artists }}</small></span><span class="adm-num">{{ s.plays }}<small> · {{ s.minutes }} min</small></span></button></li>
            } @empty {<li><span class="adm-main"><small>Nothing played yet.</small></span></li>}
          </ol>
        </section>
        <section class="adm-card">
          <div class="adm-card-head"><h2>Top artists</h2></div>
          <ol class="adm-list adm-list--bars">
            @for (a of d.topArtists; track a.name; let i = $index) {
              <li><button type="button" class="adm-row" (click)="metric('plays', 'artist', a.name)"><span class="adm-rank">{{ i + 1 }}</span><span class="adm-main"><b>{{ a.name }}</b><i class="adm-meter"><i [style.width.%]="(a.plays / (d.topArtists[0].plays || 1)) * 100"></i></i></span><span class="adm-num">{{ a.plays }}<small> plays · {{ a.minutes }} min</small></span></button></li>
            } @empty {<li><span class="adm-main"><small>No artists yet.</small></span></li>}
          </ol>
        </section>
        <section class="adm-card">
          <div class="adm-card-head"><h2>Taste</h2><span class="App__search-note">what Home is built from</span></div>
          @if (d.taste.artists.length || d.taste.genres.length) {
            <ul class="adm-chips">@for (x of d.taste.genres; track x.name) {<li><button type="button" class="adm-chipbtn" (click)="metric('genres', 'genre', x.name)"><span>{{ x.name }}</span><b>{{ x.score }}</b></button></li>}</ul>
            <ul class="adm-chips adm-chips--sub">@for (x of d.taste.artists; track x.name) {<li><button type="button" class="adm-chipbtn" (click)="metric('plays', 'artist', x.name)"><span>{{ x.name }}</span><b>{{ x.score }}</b></button></li>}</ul>
          } @else {<p class="App__search-status is-empty">No taste profile yet.</p>}
        </section>
      </div>

      <section class="adm-card" id="admHistory">
        <div class="adm-card-head"><button type="button" class="adm-link" (click)="mine('minutes')"><h2>Listening history</h2></button><span class="App__search-note">{{ history().total | number }} listens · newest first</span></div>
        <ul class="adm-list adm-history">
          @for (h of history().results; track h.id) {
            <li><button type="button" class="adm-row" (click)="song(h.song.videoId)">
              <img [src]="h.song.thumbnail || fallback" alt="" loading="lazy" (error)="$any($event.target).src = fallback" />
              <span class="adm-main"><b>{{ h.song.title }}</b><small>{{ h.song.artists }} · {{ when(h.at) }}@if (h.platform) { · {{ h.platform }}}@if (h.mode) { · {{ h.mode === 'app' ? 'app' : 'website' }}}</small></span>
              <span class="adm-num">{{ secs(h.seconds) }}<small><br />{{ h.play ? 'play' : h.counted === 'overlap' ? 'same listen' : 'skip' }}@if (h.loggedSeconds > h.seconds) { · logged {{ secs(h.loggedSeconds) }}}</small></span>
            </button></li>
          } @empty {<li><span class="adm-main"><small>No plays yet.</small></span></li>}
        </ul>
        @if (history().page < history().pages) {<div class="adm-pager"><button type="button" class="ytm-pill adm-more" (click)="moreHistory()">Load more</button></div>}
      </section>

      <div class="adm-cols">
        <section class="adm-card">
          <div class="adm-card-head"><button type="button" class="adm-link" (click)="mine('searches')"><h2>Searches</h2></button><span class="App__search-note">{{ t.searches }}</span></div>
          <ul class="adm-list">@for (s of d.searches; track $index) {<li><button type="button" class="adm-row" (click)="metric('searches', 'query', s.query)"><span class="adm-main"><b>{{ s.query }}</b></span><time class="App__search-note">{{ ago(s.at) }}</time></button></li>} @empty {<li><span class="adm-main"><small>No searches.</small></span></li>}</ul>
        </section>
        <section class="adm-card">
          <div class="adm-card-head"><button type="button" class="adm-link" (click)="mine('likes')"><h2>Likes</h2></button><span class="App__search-note">{{ t.likes }}</span></div>
          <ul class="adm-list">@for (l of d.likes; track $index) {<li><button type="button" class="adm-row" (click)="song(l.song.videoId)"><img [src]="l.song.thumbnail || fallback" alt="" loading="lazy" (error)="$any($event.target).src = fallback" /><span class="adm-main"><b>{{ l.song.title }}</b><small>{{ l.song.artists }}</small></span><time class="App__search-note">{{ ago(l.at) }}</time></button></li>} @empty {<li><span class="adm-main"><small>No likes.</small></span></li>}</ul>
        </section>
        <section class="adm-card">
          <div class="adm-card-head"><h2>Devices</h2><span class="App__search-note">logins</span></div>
          <ul class="adm-list">@for (x of d.devices; track $index) {<li><button type="button" class="adm-row" (click)="metric('devices', 'device', x.name)"><span class="adm-main"><b>{{ x.name }}</b><small [attr.title]="x.userAgent">since {{ when(x.since) }} · used {{ ago(x.lastUsed) }}</small></span></button></li>} @empty {<li><span class="adm-main"><small>No logins.</small></span></li>}</ul>
        </section>
      </div>

      <section class="adm-card">
        <div class="adm-card-head"><h2>Playlists</h2><span class="App__search-note">{{ d.playlistsList.length }}</span></div>
        @for (pl of d.playlistsList; track pl.id) {
          <details class="adm-pl">
            <summary><span class="adm-main"><b>{{ pl.title }}@if (pl.starter) {<em class="adm-tag">starter</em>}</b><small>{{ pl.count }} songs · made {{ when(pl.createdAt) }}</small></span></summary>
            <ol class="adm-list">@for (s of pl.songs; track $index; let i = $index) {<li><button type="button" class="adm-row" (click)="song(s.videoId)"><span class="adm-rank">{{ i + 1 }}</span><span class="adm-main"><b>{{ s.title }}</b><small>{{ s.artists }}</small></span></button></li>} @empty {<li><span class="adm-main"><small>Empty.</small></span></li>}</ol>
          </details>
        } @empty {<p class="App__search-status is-empty">No playlists.</p>}
      </section>

      <div class="adm-cols">
        <section class="adm-card">
          <div class="adm-card-head"><h2>Opened from search</h2></div>
          <ul class="adm-list">@for (r of d.recentItems; track $index) {<li><span class="adm-main"><b>{{ r.title }}</b><small>{{ r.kind }}@if (r.subtitle) { · {{ r.subtitle }}} · {{ ago(r.at) }}</small></span></li>} @empty {<li><span class="adm-main"><small>Nothing yet.</small></span></li>}</ul>
        </section>
        <section class="adm-card">
          <div class="adm-card-head"><h2>Saved</h2></div>
          <ul class="adm-list">@for (r of d.saved; track $index) {<li><span class="adm-main"><b>{{ r.title || r.id }}</b><small>{{ r.kind }}@if (r.subtitle) { · {{ r.subtitle }}} · {{ ago(r.at) }}</small></span></li>} @empty {<li><span class="adm-main"><small>Nothing saved.</small></span></li>}</ul>
        </section>
        <section class="adm-card">
          <div class="adm-card-head"><h2>Friends &amp; Blends</h2></div>
          <ul class="adm-list">
            @for (f of d.following; track f.id) {<li><button type="button" class="adm-row" (click)="user(f.id)"><span class="adm-main"><b>follows {{ f.username }}</b></span></button></li>}
            @for (f of d.followers; track f.id) {<li><button type="button" class="adm-row" (click)="user(f.id)"><span class="adm-main"><b>followed by {{ f.username }}</b></span></button></li>}
            @for (b of d.blends; track b.id) {<li><span class="adm-main"><b>Blend “{{ b.title }}”</b><small>{{ b.members }} members · joined {{ ago(b.joinedAt) }}</small></span></li>}
            @if (!d.following.length && !d.followers.length && !d.blends.length) {<li><span class="adm-main"><small>No friends or Blends yet.</small></span></li>}
          </ul>
        </section>
      </div>

      <section class="adm-card">
        <div class="adm-card-head"><h2>Reports</h2><span class="App__search-note">{{ d.reports.length }}</span></div>
        <ul class="adm-list">
          @for (r of d.reports; track r.id) {
            <li><button type="button" class="adm-row" (click)="report(r.id)"><i class="adm-feed-icon {{ kindIcon(r.kind) }}" aria-hidden="true"></i><span class="adm-main"><b>{{ r.title }}</b><small>{{ ago(r.createdAt) }}</small></span><span class="adm-status" [attr.data-status]="r.status">{{ r.statusLabel }}</span></button></li>
          } @empty {<li><span class="adm-main"><small>No reports.</small></span></li>}
        </ul>
      </section>

      <section class="adm-card">
        <div class="adm-card-head"><h2>Activity</h2></div>
        <div app-adm-activity [userId]="p.id"></div>
      </section>
    } @else if (loading()) {<p class="App__search-status">Digging…</p>}
  `,
})
export class AdminUserComponent {
  readonly userId = input.required<string>();
  private readonly api = inject(AdminApiService);
  private readonly views = inject(ViewService);
  protected readonly fallback = FALLBACK_IMAGE;
  protected readonly d = signal<any | null>(null);
  protected readonly history = signal<any>({ results: [], page: 1, pages: 1, total: 0 });
  protected readonly loading = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly ago = ago;
  protected readonly when = when;
  protected readonly secs = secs;
  protected readonly hours = mins;

  constructor() {
    effect(() => {
      const id = this.userId();
      untracked(() => this.load(id));
    });
  }

  async load(id: string): Promise<void> {
    this.loading.set(true);
    try {
      const d = await this.api.user(id);
      if (id !== this.userId()) return;
      this.d.set(d);
      this.history.set(d.history);
      this.error.set(null);
    } catch (e) {
      this.error.set(errorText(e));
    } finally {
      this.loading.set(false);
    }
  }

  protected async moreHistory(): Promise<void> {
    const h = this.history();
    const next = await this.api.userSection(this.userId(), 'history', h.page + 1, h.size || 30).catch(() => null);
    if (next) this.history.set({ ...next, results: [...h.results, ...next.results] });
  }
  /** The Verified toggle answered: this page's profile in place (no reload). */
  protected verifiedChanged(r: VerifyResult): void {
    const d = this.d();
    if (d) this.d.set({ ...d, profile: { ...d.profile, verified: r.verified, verifiedAt: r.verifiedAt, hasPassword: r.hasPassword } });
  }
  protected hourPct = (all: number[], m: number) => (m ? Math.max(4, (m / Math.max(1, ...all)) * 100) : 0);
  protected kindIcon = (k: string) => (REPORT_KINDS[k] || REPORT_KINDS['other']).icon;
  protected song(videoId: string): void {
    this.views.open({ kind: 'admin', id: `song:${videoId}` });
  }
  protected user(id: number): void {
    this.views.open({ kind: 'admin', id: `user:${id}` });
  }
  /** This listener's numbers on a metric page (all time, filtered to them). */
  protected mine(key: string): void {
    this.views.open({ kind: 'admin', id: metricId(key, 'all', { name: 'user', value: String(this.userId()) }) });
  }
  protected metric(key: string, name: string, value: string): void {
    this.views.open({ kind: 'admin', id: metricId(key, 'all', { name, value }) });
  }
  protected report(id: number): void {
    this.views.open({ kind: 'admin', id: `report:${id}` });
  }
}
