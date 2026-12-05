import { Component, OnDestroy, inject, signal } from '@angular/core';
import { DatePipe, DecimalPipe } from '@angular/common';
import { ViewService } from '../view.service';
import { AdminApiService, ago, errorText } from './admin-api.service';
import { AdminStateService } from './admin-state.service';
import { AdminVerifyComponent } from './admin-verify.component';

const FILTERS = [
  { id: '', label: 'Everyone' }, { id: 'active7d', label: 'Active this week' }, { id: 'new7d', label: 'New this week' },
  { id: 'verified', label: 'Verified' }, { id: 'unverified', label: 'Not verified' }, { id: 'google', label: 'Google sign-in' }, { id: 'noplays', label: 'Never played' },
  { id: 'inactive30d', label: 'Gone quiet (30 days)' }, { id: 'admin', label: 'Admins' },
];
const SORTS = [
  { id: 'joined', label: 'Joined' }, { id: 'seen', label: 'Last seen' }, { id: 'minutes', label: 'Minutes' },
  { id: 'plays', label: 'Plays' }, { id: 'likes', label: 'Likes' }, { id: 'searches', label: 'Searches' }, { id: 'name', label: 'Name' },
];

// Admin → Listeners: every account with search, filters, sort and pages; a row opens the listener's full page.
@Component({
  selector: '[app-adm-listeners]',
  host: { class: 'adm-section adm-listeners' },
  imports: [DatePipe, DecimalPipe, AdminVerifyComponent],
  template: `
    <div class="adm-toolbar">
      <label class="adm-search"><i class="fa-solid fa-magnifying-glass" aria-hidden="true"></i>
        <input type="search" id="admUserSearch" placeholder="Name or email" [value]="state.usersQ()" (input)="typed($any($event.target).value)" aria-label="Search listeners" />
      </label>
      <label class="adm-select"><span>Sort</span>
        <select id="admUserSort" [value]="state.usersSort()" (change)="sort($any($event.target).value)">
          @for (s of sorts; track s.id) {<option [value]="s.id">{{ s.label }}</option>}
        </select>
      </label>
      <button type="button" class="adm-chip adm-dir" (click)="flip()" [attr.aria-label]="state.usersDir() === 'desc' ? 'Highest first' : 'Lowest first'"><i class="fa-solid" [class.fa-arrow-down-wide-short]="state.usersDir() === 'desc'" [class.fa-arrow-up-short-wide]="state.usersDir() === 'asc'" aria-hidden="true"></i></button>
    </div>
    <div class="adm-chipset adm-chipset--scroll" role="radiogroup" aria-label="Filter">
      @for (f of filters; track f.id) {
        <button type="button" role="radio" class="adm-chip" [class.is-active]="state.usersFilter() === f.id" [attr.aria-checked]="state.usersFilter() === f.id" (click)="filter(f.id)">{{ f.label }}</button>
      }
    </div>
    @if (error()) {<p class="App__search-status is-empty">{{ error() }}</p>}
    @if (state.users(); as d) {
      <p class="App__search-note">{{ d.total | number }} {{ d.total === 1 ? 'listener' : 'listeners' }}@if (loading()) { · digging…}</p>
      <ul class="adm-users">
        @for (u of d.results; track u.id) {
          <li [attr.data-user]="u.username">
            <button type="button" class="adm-row" (click)="open(u)">
              @if (u.avatar) {<img class="adm-av" [src]="u.avatar" alt="" />} @else {<span class="adm-av">{{ u.username[0] }}</span>}
              <span class="adm-main">
                <b>{{ u.username }}@if (u.isAdmin) {<em class="adm-tag">admin</em>}@if (u.activeNow) {<em class="adm-tag adm-tag--live">now</em>}@if (u.google) {<em class="adm-tag adm-tag--google" title="Signs in with Google"><i class="fa-brands fa-google" aria-hidden="true"></i> Google</em>}</b>
                <small>{{ u.email || 'no email' }}@if (u.verified) { <i class="fa-solid fa-circle-check adm-ok" title="Email verified" aria-label="verified"></i>}</small>
                <small>joined {{ u.joined | date: 'd MMM y, HH:mm' }} · seen {{ ago(u.lastSeen) }}</small>
                <small>{{ u.likes }} likes · {{ u.playlists }} playlists · {{ u.searches }} searches · {{ u.plays7d }} plays this week@if (u.reports) { · {{ u.reports }} reports}</small>
              </span>
              <span class="adm-num">{{ u.minutes | number }}<small> min</small><br /><small>{{ u.plays | number }} plays</small></span>
            </button>
            <!-- the Verified toggle (admin-verify.component.ts): updates this row + the KPI in place -->
            <span app-adm-verify [userId]="u.id" [verified]="u.verified" [label]="u.username"></span>
          </li>
        } @empty {<li><span class="adm-main"><small>Nobody matches.</small></span></li>}
      </ul>
      @if (d.pages > 1) {
        <div class="adm-pager">
          <button type="button" class="ytm-pill" [disabled]="d.page <= 1" (click)="go(d.page - 1)">‹ Newer</button>
          <span class="App__search-note">page {{ d.page }} of {{ d.pages }}</span>
          <button type="button" class="ytm-pill" [disabled]="d.page >= d.pages" (click)="go(d.page + 1)">More ›</button>
        </div>
      }
    } @else if (loading()) {<p class="App__search-status">Digging…</p>}
  `,
})
export class AdminListenersComponent implements OnDestroy {
  protected readonly state = inject(AdminStateService);
  private readonly api = inject(AdminApiService);
  private readonly views = inject(ViewService);
  protected readonly filters = FILTERS;
  protected readonly sorts = SORTS;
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
      const d = await this.api.users({ q: this.state.usersQ(), sort: this.state.usersSort(), dir: this.state.usersDir(),
        filter: this.state.usersFilter(), page: this.state.usersPage(), size: 25 });
      if (my !== this.seq) return;
      this.state.users.set(d);
      this.error.set(null);
    } catch (e) {
      if (my === this.seq) this.error.set(errorText(e));
    } finally {
      if (my === this.seq) this.loading.set(false);
    }
  }

  protected typed(q: string): void {
    this.state.usersQ.set(q);
    this.state.usersPage.set(1);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.load(), 300);
  }
  protected sort(s: string): void {
    this.state.usersSort.set(s);
    this.state.usersDir.set(s === 'name' ? 'asc' : 'desc');
    this.state.usersPage.set(1);
    this.load();
  }
  protected flip(): void {
    this.state.usersDir.update((d) => (d === 'desc' ? 'asc' : 'desc'));
    this.load();
  }
  protected filter(f: string): void {
    this.state.usersFilter.set(f);
    this.state.usersPage.set(1);
    this.load();
  }
  protected go(page: number): void {
    this.state.usersPage.set(page);
    this.load();
    document.querySelector('.App__main-view')?.scrollTo({ top: 0 });
  }
  protected open(u: any): void {
    this.views.open({ kind: 'admin', id: `user:${u.id}`, title: u.username });
  }
}
