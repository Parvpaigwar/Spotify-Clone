import { Component, computed, inject, input, signal } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { FALLBACK_IMAGE } from '../../core/media';
import { ViewService } from '../view.service';
import { Col, Table, ago, metricId, secs, when } from './admin-api.service';

const COUNTED: Record<string, string> = { play: 'play', short: 'skip (too short)', overlap: 'same listen (2nd tab / device)' };

// One sortable list of a metric page (services/admin_metrics.py tables): tap a column name to sort by it (again =
// the other way round), 50 rows at a time (+ Show more). Every row opens something: the listener, the song, the
// report, or this page filtered (`filter` cells: an artist, a search, a device ...), always with ViewService.open =
// one back-stack entry. Phone first: the first column is the row's title, the others wrap under it as chips with
// their column name; from 640 px they are real columns (src/admin.css .adm-table).
@Component({
  selector: '[app-adm-table]',
  host: { class: 'adm-table-wrap', '[attr.data-table]': 'table().id' },
  imports: [DecimalPipe],
  template: `
    @let t = table();
    <div class="adm-table" role="table" [attr.aria-label]="t.title" [style.--cols]="t.columns.length">
      <div class="adm-tr adm-th" role="row">
        @for (c of t.columns; track c.key; let first = $first) {
          <button type="button" role="columnheader" class="adm-td" [class.adm-td--main]="first" [attr.data-col]="c.key"
                  [class.is-sorted]="sortKey() === c.key" [attr.aria-sort]="sortKey() === c.key ? (dir() === 'asc' ? 'ascending' : 'descending') : 'none'"
                  (click)="sortBy(c)">{{ c.label }}@if (sortKey() === c.key) {<i class="fa-solid" [class.fa-arrow-down-wide-short]="dir() === 'desc'" [class.fa-arrow-up-short-wide]="dir() === 'asc'" aria-hidden="true"></i>}</button>
        }
      </div>
      @for (r of shown(); track $index) {
        <button type="button" class="adm-tr" role="row" [class.is-static]="!target(r)" (click)="go(r)">
          @for (c of t.columns; track c.key; let first = $first) {
            <span class="adm-td" role="cell" [class.adm-td--main]="first" [attr.data-col]="c.key" [attr.data-label]="c.label">
              @switch (c.type) {
                @case ('user') {
                  @if (r[c.key]; as u) {@if (u.avatar) {<img class="adm-av" [src]="u.avatar" alt="" />} @else {<span class="adm-av">{{ u.username?.[0] }}</span>}<b>{{ u.username }}</b>} @else {—}
                }
                @case ('song') {
                  @if (r[c.key]; as s) {<img class="adm-tcover" [src]="s.thumbnail || fallback" alt="" loading="lazy" (error)="$any($event.target).src = fallback" /><span class="adm-tmain"><b>{{ s.title }}</b><small>{{ s.artists }}@if (s.ids?.length > 1) { · {{ s.ids.length }} ids}</small></span>} @else {—}
                }
                @case ('filter') {<b>{{ r[c.key]?.label }}</b>}
                @case ('report') {<b>{{ r[c.key]?.title }}</b>}
                @case ('min') {{{ r[c.key] | number }} min}
                @case ('sec') {{{ secs(r[c.key]) }}}
                @case ('date') {<span [attr.title]="when(r[c.key])">{{ ago(r[c.key]) }}</span>}
                @case ('num') {{{ r[c.key] | number }}}
                @default {{{ c.key === 'counted' ? counted(r[c.key]) : (r[c.key] || '—') }}}
              }
            </span>
          }
        </button>
      } @empty {<p class="App__search-status is-empty">Nothing here in this period.</p>}
    </div>
    @if (t.total > t.rows.length) {<p class="App__search-note">Showing the first {{ t.rows.length | number }} of {{ t.total | number }}.</p>}
    @if (sorted().length > limit()) {
      <div class="adm-pager"><button type="button" class="ytm-pill adm-more" (click)="limit.set(limit() + 50)">Show more ({{ sorted().length - limit() | number }} left)</button></div>
    }
  `,
})
export class AdminTableComponent {
  readonly table = input.required<Table>();
  /** The metric page this table is on (filter cells open it filtered). */
  readonly metricKey = input('');
  readonly period = input('7d');
  private readonly views = inject(ViewService);
  protected readonly fallback = FALLBACK_IMAGE;
  protected readonly ago = ago;
  protected readonly when = when;
  protected readonly secs = secs;
  protected readonly limit = signal(50);
  private readonly sortOverride = signal<{ key: string; dir: 'asc' | 'desc' } | null>(null);
  protected readonly sortKey = computed(() => this.sortOverride()?.key ?? this.table().sort);
  protected readonly dir = computed(() => this.sortOverride()?.dir ?? this.table().dir);

  protected readonly sorted = computed(() => {
    const t = this.table();
    const o = this.sortOverride();
    if (!o) return t.rows; // the server's order (its tie-breaks match the overview)
    const col = t.columns.find((c) => c.key === o.key);
    const val = (r: any) => {
      const v = r[o.key];
      if (!col) return v;
      if (col.type === 'user') return (v?.username || '').toLowerCase();
      if (col.type === 'song') return (v?.title || '').toLowerCase();
      if (col.type === 'filter') return (v?.label || '').toLowerCase();
      if (col.type === 'report') return (v?.title || '').toLowerCase();
      if (col.type === 'date') return v ? Date.parse(v) : 0;
      if (col.type === 'text') return String(v || '').toLowerCase();
      return v ?? 0;
    };
    const sign = o.dir === 'asc' ? 1 : -1;
    return [...t.rows].map((r, i) => ({ r, i })).sort((a, b) => {
      const x = val(a.r), y = val(b.r);
      return x < y ? -sign : x > y ? sign : a.i - b.i;
    }).map((x) => x.r);
  });
  protected readonly shown = computed(() => this.sorted().slice(0, this.limit()));

  protected sortBy(c: Col): void {
    const textual = ['user', 'song', 'filter', 'report', 'text'].includes(c.type);
    const dir = this.sortKey() === c.key ? (this.dir() === 'asc' ? 'desc' : 'asc') : textual ? 'asc' : 'desc';
    this.sortOverride.set({ key: c.key, dir });
  }
  protected counted = (k: string) => COUNTED[k] || k || '—';

  protected target(r: any): string | null {
    const cols = this.table().columns;
    for (const c of cols) {
      const v = r[c.key];
      if (!v) continue;
      if (c.type === 'filter' && this.metricKey()) {
        const key = v.name === 'query' ? 'searches' : v.name === 'device' ? 'devices' : v.name === 'genre' ? 'genres' : ['mode', 'platform', 'artist'].includes(v.name) ? 'plays' : this.metricKey();
        return metricId(key, this.period(), { name: v.name, value: v.value });
      }
      if (c.type === 'report') return `report:${v.id}`;
      if (c.type === 'song' && c === cols[0]) return `song:${v.videoId}`;
      if (c.type === 'user' && c === cols[0]) return `user:${v.id}`;
    }
    // log rows (when / listener / song): the song; else the first listener / song in the row
    const song = cols.find((c) => c.type === 'song' && r[c.key]);
    if (song) return `song:${r[song.key].videoId}`;
    const user = cols.find((c) => c.type === 'user' && r[c.key]);
    return user ? `user:${r[user.key].id}` : null;
  }
  protected go(r: any): void {
    const id = this.target(r);
    if (id) this.views.open({ kind: 'admin', id });
  }
}
