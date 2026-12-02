import { Component, OnDestroy, inject, signal } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { FALLBACK_IMAGE } from '../../core/media';
import { ViewService } from '../view.service';
import { AdminApiService, PERIODS, Page, Period, ago, errorText } from './admin-api.service';
import { AdminStateService } from './admin-state.service';

const SORTS = [{ id: 'plays', label: 'Plays' }, { id: 'minutes', label: 'Minutes' }, { id: 'listeners', label: 'Listeners' }, { id: 'recent', label: 'Last played' }, { id: 'skips', label: 'Skips' }, { id: 'title', label: 'Title' }];

// Admin → Songs: every song played in the period, one row per song even when it was played under several ids
// (services/song_identity.py), with plays (>= 30 s, one per listen: services/listening.py), real minutes, listeners
// and skips. Search, sort by any column (tap again = the other way round; the server sorts, so pages stay right),
// pages; a row opens the song's page (who played it, the play log).
@Component({
  selector: '[app-adm-songs]',
  host: { class: 'adm-section adm-songs' },
  imports: [DecimalPipe],
  template: `
    <div class="adm-chipset" role="radiogroup" aria-label="Period">
      @for (p of periods; track p.id) {
        <button type="button" role="radio" class="adm-chip" [class.is-active]="state.songsPeriod() === p.id" [attr.aria-checked]="state.songsPeriod() === p.id" (click)="period(p.id)">{{ p.label }}</button>
      }
    </div>
    <div class="adm-toolbar">
      <label class="adm-search"><i class="fa-solid fa-magnifying-glass" aria-hidden="true"></i>
        <input type="search" placeholder="Song or artist" [value]="state.songsQ()" (input)="typed($any($event.target).value)" aria-label="Search songs" />
      </label>
    </div>
    <div class="adm-chipset adm-sorts" role="group" aria-label="Sort songs by">
      @for (s of sorts; track s.id) {
        <button type="button" class="adm-chip" [attr.data-sort]="s.id" [class.is-active]="state.songsSort() === s.id" [attr.aria-pressed]="state.songsSort() === s.id" (click)="sort(s.id)">{{ s.label }}@if (state.songsSort() === s.id) { <i class="fa-solid" [class.fa-arrow-down-wide-short]="state.songsDir() === 'desc'" [class.fa-arrow-up-short-wide]="state.songsDir() === 'asc'" [attr.aria-label]="state.songsDir() === 'desc' ? 'high to low' : 'low to high'"></i>}</button>
      }
    </div>
    @if (error()) {<p class="App__search-status is-empty">{{ error() }}</p>}
    @if (data(); as d) {
      <p class="App__search-note" id="admSongsSum">{{ d.total | number }} songs · {{ d.plays | number }} plays · {{ d.minutes | number }} min@if (loading()) { · digging…}</p>
      <ol class="adm-list adm-song-list">
        @for (t of d.results; track t.videoId; let i = $index) {
          <li><button type="button" class="adm-row" [attr.data-song]="t.videoId" [attr.data-plays]="t.plays" (click)="open(t.videoId)">
            <span class="adm-rank">{{ (d.page - 1) * d.size + i + 1 }}</span>
            <img [src]="t.thumbnail || fallback" alt="" loading="lazy" (error)="$any($event.target).src = fallback" />
            <span class="adm-main"><b>{{ t.title }}</b><small>{{ t.artists }} · last played {{ ago(t.lastPlayed) }}@if (t.ids?.length > 1) { · {{ t.ids.length }} ids}</small></span>
            <span class="adm-num">{{ t.plays }}<small> plays</small><br /><small>{{ t.minutes }} min · {{ t.listeners }} {{ t.listeners === 1 ? 'listener' : 'listeners' }}@if (t.skips) { · {{ t.skips }} skips}</small></span>
          </button></li>
        } @empty {<li><span class="adm-main"><small>No songs played in this period.</small></span></li>}
      </ol>
      @if (d.pages > 1) {
        <div class="adm-pager">
          <button type="button" class="ytm-pill" [disabled]="d.page <= 1" (click)="go(d.page - 1)">‹ Back</button>
          <span class="App__search-note">page {{ d.page }} of {{ d.pages }}</span>
          <button type="button" class="ytm-pill" [disabled]="d.page >= d.pages" (click)="go(d.page + 1)">More ›</button>
        </div>
      }
    } @else if (loading()) {<p class="App__search-status">Digging…</p>}
  `,
})
export class AdminSongsComponent implements OnDestroy {
  protected readonly state = inject(AdminStateService);
  private readonly api = inject(AdminApiService);
  private readonly views = inject(ViewService);
  protected readonly periods = PERIODS;
  protected readonly sorts = SORTS;
  protected readonly fallback = FALLBACK_IMAGE;
  protected readonly data = signal<Page<any> | null>(null);
  protected readonly loading = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly ago = ago;
  private timer: any = null;
  private seq = 0;

  constructor() {
    this.load();
  }
  ngOnDestroy(): void {
    clearTimeout(this.timer);
  }

  async load(): Promise<void> {
    const my = ++this.seq;
    this.loading.set(true);
    try {
      const d = await this.api.songs({ period: this.state.songsPeriod(), q: this.state.songsQ() || undefined, sort: this.state.songsSort(), dir: this.state.songsDir(), page: this.state.songsPage(), size: 30 });
      if (my === this.seq) (this.data.set(d), this.error.set(null));
    } catch (e) {
      if (my === this.seq) this.error.set(errorText(e));
    } finally {
      if (my === this.seq) this.loading.set(false);
    }
  }
  protected period(p: Period): void {
    this.state.songsPeriod.set(p);
    this.state.songsPage.set(1);
    this.load();
  }
  protected typed(q: string): void {
    this.state.songsQ.set(q);
    this.state.songsPage.set(1);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.load(), 300);
  }
  protected sort(s: string): void {
    if (this.state.songsSort() === s) this.state.songsDir.set(this.state.songsDir() === 'desc' ? 'asc' : 'desc');
    else this.state.songsDir.set(s === 'title' ? 'asc' : 'desc');
    this.state.songsSort.set(s);
    this.state.songsPage.set(1);
    this.load();
  }
  protected go(page: number): void {
    this.state.songsPage.set(page);
    this.load();
  }
  protected open(videoId: string): void {
    this.views.open({ kind: 'admin', id: `song:${videoId}` });
  }
}
