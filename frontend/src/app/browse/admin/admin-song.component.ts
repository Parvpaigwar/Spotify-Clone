import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { FALLBACK_IMAGE } from '../../core/media';
import { ViewService } from '../view.service';
import { AdminApiService, PERIODS, Period, Table, errorText, metricId, secs } from './admin-api.service';
import { AdminChartComponent } from './admin-chart.component';
import { AdminTableComponent } from './admin-table.component';

// Admin → one song (all its ids together, services/song_identity.py): plays / real minutes / listeners / skips for
// the period, plays per day, every listener (sortable; a row opens the listener), the play log (every listen, real
// seconds, logged seconds and what it counted as), the ids it was played under, who liked it.
@Component({
  selector: '[app-adm-song]',
  host: { class: 'adm-section adm-song' },
  imports: [DecimalPipe, AdminChartComponent, AdminTableComponent],
  template: `
    @if (error()) {<p class="App__search-status is-empty">{{ error() }}</p>}
    @if (d(); as d) {
      <header class="adm-person">
        <img class="adm-cover" [src]="d.song.thumbnail || fallback" alt="" (error)="$any($event.target).src = fallback" />
        <div class="adm-main">
          <p class="ytm-kicker">Song</p>
          <h1 class="adm-title">{{ d.song.title }}</h1>
          <p class="adm-sub">@if (d.song.artist) {<button type="button" class="adm-link" (click)="artist(d.song.artist)">{{ d.song.artists }}</button>} @else {{{ d.song.artists }}}@if (d.song.durationS) { · {{ secs(d.song.durationS) }}}</p>
        </div>
      </header>
      <div class="adm-chipset" role="radiogroup" aria-label="Period">
        @for (p of periods; track p.id) {
          <button type="button" role="radio" class="adm-chip" [class.is-active]="period() === p.id" [attr.aria-checked]="period() === p.id" (click)="setPeriod(p.id)">{{ p.label }}</button>
        }
      </div>
      <div class="adm-tiles">
        <button type="button" class="adm-tile adm-tile--hero" data-total="plays" (click)="tab.set('listeners')"><b>{{ d.totals.plays | number }}</b><span>plays</span><small>{{ d.totals.listeners }} {{ d.totals.listeners === 1 ? 'listener' : 'listeners' }}</small></button>
        <button type="button" class="adm-tile" data-total="minutes" (click)="tab.set('listeners')"><b>{{ d.totals.minutes | number }}</b><span>minutes heard</span></button>
        <button type="button" class="adm-tile" data-total="skips" (click)="tab.set('log')"><b>{{ d.totals.skips | number }}</b><span>skips / not counted</span><small>{{ d.totals.events }} listens logged</small></button>
        <button type="button" class="adm-tile" data-total="likes" (click)="tab.set('likes')"><b>{{ d.totals.likes | number }}</b><span>likes</span><small>all time · in {{ d.totals.inPlaylists }} playlists</small></button>
      </div>
      <p class="App__search-note adm-note"><i class="fa-regular fa-circle-question" aria-hidden="true"></i> {{ d.how }}</p>
      <div class="adm-charts adm-charts--one">
        <section app-adm-chart key="song-plays" title="Plays" [note]="d.chart.hourly ? 'per hour' : 'per day'" [series]="d.chart.series" (open)="tab.set('log')" (pick)="0"></section>
      </div>
      <nav class="adm-chipset adm-table-tabs" role="tablist" aria-label="Lists">
        @for (t of tabs(); track t.id) {
          <button type="button" role="tab" class="adm-chip" [attr.data-tab]="t.id" [class.is-active]="current()?.id === t.id" (click)="tab.set(t.id)">{{ t.title }} <b>{{ t.total | number }}</b></button>
        }
      </nav>
      @if (current(); as t) {
        <section class="adm-card">
          @for (x of [t]; track x.id + period()) {<div app-adm-table [table]="x" [period]="period()"></div>}
        </section>
      }
    } @else if (loading()) {<p class="App__search-status">Digging…</p>}
  `,
})
export class AdminSongComponent {
  readonly videoId = input.required<string>();
  private readonly api = inject(AdminApiService);
  private readonly views = inject(ViewService);
  protected readonly periods = PERIODS;
  protected readonly fallback = FALLBACK_IMAGE;
  protected readonly period = signal<Period>('all');
  protected readonly d = signal<any | null>(null);
  protected readonly loading = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly tab = signal('listeners');
  protected readonly secs = secs;

  protected readonly tabs = computed<Table[]>(() => {
    const d = this.d();
    if (!d) return [];
    return [
      { id: 'listeners', title: 'Listeners', total: d.listeners.length, sort: 'plays', dir: 'desc', rows: d.listeners,
        columns: [{ key: 'user', label: 'Listener', type: 'user' }, { key: 'plays', label: 'Plays', type: 'num' },
          { key: 'minutes', label: 'Minutes', type: 'min' }, { key: 'skips', label: 'Skips', type: 'num' },
          { key: 'lastPlayed', label: 'Last', type: 'date' }] },
      { id: 'log', title: 'Play log', total: d.log.length, sort: 'at', dir: 'desc', rows: d.log,
        columns: [{ key: 'user', label: 'Listener', type: 'user' }, { key: 'at', label: 'When', type: 'date' },
          { key: 'seconds', label: 'Heard', type: 'sec' }, { key: 'loggedSeconds', label: 'Logged', type: 'sec' },
          { key: 'counted', label: 'Counted', type: 'text' }, { key: 'videoId', label: 'Id', type: 'text' },
          { key: 'platform', label: 'Platform', type: 'text' }] },
      { id: 'ids', title: 'Ids', total: d.ids.length, sort: 'plays', dir: 'desc', rows: d.ids,
        columns: [{ key: 'videoId', label: 'Id', type: 'text' }, { key: 'title', label: 'Title there', type: 'text' },
          { key: 'plays', label: 'Plays', type: 'num' }, { key: 'events', label: 'Listens logged', type: 'num' }] },
      { id: 'likes', title: 'Liked by', total: d.likedBy.length, sort: 'at', dir: 'desc', rows: d.likedBy,
        columns: [{ key: 'user', label: 'Listener', type: 'user' }, { key: 'at', label: 'Liked', type: 'date' }] },
    ];
  });
  protected readonly current = computed(() => this.tabs().find((t) => t.id === this.tab()) || this.tabs()[0] || null);

  constructor() {
    effect(() => {
      const id = this.videoId();
      untracked(() => this.load(id));
    });
  }
  async load(id: string): Promise<void> {
    this.loading.set(true);
    try {
      this.d.set(await this.api.song(id, this.period()));
      this.error.set(null);
    } catch (e) {
      this.error.set(errorText(e));
    } finally {
      this.loading.set(false);
    }
  }
  protected setPeriod(p: Period): void {
    this.period.set(p);
    this.load(this.videoId());
  }
  protected artist(name: string): void {
    this.views.open({ kind: 'admin', id: metricId('plays', this.period(), { name: 'artist', value: name }) });
  }
}
