import { Component, effect, inject, input, signal, untracked } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { FALLBACK_IMAGE } from '../../core/media';
import { ViewService } from '../view.service';
import { AdminApiService, PERIODS, Period, ago, errorText, secs, when } from './admin-api.service';

// Admin → one song: who played it (plays, real minutes, last time), the latest plays, who liked it.
@Component({
  selector: '[app-adm-song]',
  host: { class: 'adm-section adm-song' },
  imports: [DecimalPipe],
  template: `
    @if (error()) {<p class="App__search-status is-empty">{{ error() }}</p>}
    @if (d(); as d) {
      <header class="adm-person">
        <img class="adm-cover" [src]="d.song.thumbnail || fallback" alt="" (error)="$any($event.target).src = fallback" />
        <div class="adm-main">
          <p class="ytm-kicker">Song</p>
          <h1 class="adm-title">{{ d.song.title }}</h1>
          <p class="adm-sub">{{ d.song.artists }}@if (d.song.durationS) { · {{ secs(d.song.durationS) }}}</p>
        </div>
      </header>
      <div class="adm-chipset" role="radiogroup" aria-label="Period">
        @for (p of periods; track p.id) {
          <button type="button" role="radio" class="adm-chip" [class.is-active]="period() === p.id" [attr.aria-checked]="period() === p.id" (click)="setPeriod(p.id)">{{ p.label }}</button>
        }
      </div>
      <div class="adm-tiles">
        <div class="adm-tile adm-tile--hero"><b>{{ d.totals.plays | number }}</b><span>plays</span><small>{{ d.totals.listeners }} {{ d.totals.listeners === 1 ? 'listener' : 'listeners' }}</small></div>
        <div class="adm-tile"><b>{{ d.totals.minutes | number }}</b><span>minutes heard</span></div>
        <div class="adm-tile"><b>{{ d.totals.likes | number }}</b><span>likes</span><small>all time</small></div>
        <div class="adm-tile"><b>{{ d.totals.inPlaylists | number }}</b><span>playlists</span><small>it is in</small></div>
      </div>
      <div class="adm-cols adm-cols--2">
        <section class="adm-card">
          <div class="adm-card-head"><h2>Who played it</h2></div>
          <ul class="adm-users">
            @for (l of d.listeners; track l.user.id) {
              <li><button type="button" class="adm-row" (click)="user(l.user.id)">
                @if (l.user.avatar) {<img class="adm-av" [src]="l.user.avatar" alt="" />} @else {<span class="adm-av">{{ l.user.username[0] }}</span>}
                <span class="adm-main"><b>{{ l.user.username }}</b><small>last {{ ago(l.lastPlayed) }}</small></span>
                <span class="adm-num">{{ l.plays }}<small> plays · {{ secs(l.seconds) }}</small></span>
              </button></li>
            } @empty {<li><span class="adm-main"><small>Nobody in this period.</small></span></li>}
          </ul>
        </section>
        <section class="adm-card">
          <div class="adm-card-head"><h2>Latest plays</h2></div>
          <ul class="adm-feed">
            @for (e of d.recent; track $index) {
              <li><i class="adm-feed-icon fa-solid fa-play" aria-hidden="true"></i><span class="adm-main"><span><button type="button" class="adm-link" (click)="user(e.user.id)"><b>{{ e.user.username }}</b></button> heard {{ secs(e.seconds) }}</span><small>{{ when(e.at) }}</small></span></li>
            } @empty {<li><span class="adm-main"><small>No plays.</small></span></li>}
          </ul>
          @if (d.likedBy.length) {
            <div class="adm-card-head adm-card-head--sub"><h2>Liked by</h2></div>
            <ul class="adm-chips">@for (l of d.likedBy; track l.user.id) {<li><button type="button" class="adm-link" (click)="user(l.user.id)">{{ l.user.username }}</button></li>}</ul>
          }
        </section>
      </div>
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
  protected readonly ago = ago;
  protected readonly when = when;
  protected readonly secs = secs;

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
  protected user(id: number): void {
    this.views.open({ kind: 'admin', id: `user:${id}` });
  }
}
