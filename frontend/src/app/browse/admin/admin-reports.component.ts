import { Component, inject, signal } from '@angular/core';
import { ViewService } from '../view.service';
import { AdminApiService, Page, ago, errorText } from './admin-api.service';
import { AdminStateService } from './admin-state.service';

export const REPORT_STATUSES = [
  { id: 'open', label: 'Open' }, { id: 'in_progress', label: 'In progress' }, { id: 'fixed', label: 'Fixed' }, { id: 'wont_fix', label: "Won't fix" },
];
export const REPORT_KINDS: Record<string, { label: string; icon: string }> = {
  bug: { label: 'Bug', icon: 'fa-solid fa-bug' },
  suggestion: { label: 'Suggestion', icon: 'fa-regular fa-lightbulb' },
  other: { label: 'Other', icon: 'fa-regular fa-comment' },
};
const STATUS_FILTERS = [{ id: 'active', label: 'To do' }, ...REPORT_STATUSES, { id: '', label: 'All' }];
const KIND_FILTERS = [{ id: '', label: 'Every type' }, { id: 'bug', label: 'Bugs' }, { id: 'suggestion', label: 'Suggestions' }, { id: 'other', label: 'Other' }];

// Admin → Reports: every listener's bug reports / suggestions, newest first, filter by status / type; "New" until an
// admin opened it. A row opens the report (screenshots, context, reply, status).
@Component({
  selector: '[app-adm-reports]',
  host: { class: 'adm-section adm-reports' },
  template: `
    <div class="adm-chipset adm-chipset--scroll" role="radiogroup" aria-label="Status">
      @for (s of statuses; track s.id) {
        <button type="button" role="radio" class="adm-chip" [attr.data-status]="s.id" [class.is-active]="state.reportsStatus() === s.id" [attr.aria-checked]="state.reportsStatus() === s.id" (click)="status(s.id)">{{ s.label }}@if (count(s.id) !== null) { <b>{{ count(s.id) }}</b>}</button>
      }
    </div>
    <div class="adm-chipset adm-chipset--scroll" role="radiogroup" aria-label="Type">
      @for (k of kinds; track k.id) {
        <button type="button" role="radio" class="adm-chip" [class.is-active]="state.reportsKind() === k.id" [attr.aria-checked]="state.reportsKind() === k.id" (click)="kind(k.id)">{{ k.label }}</button>
      }
    </div>
    @if (error()) {<p class="App__search-status is-empty">{{ error() }}</p>}
    @if (data(); as d) {
      <ul class="adm-reports-list">
        @for (r of d.results; track r.id) {
          <li [attr.data-report]="r.id" [class.is-new]="r.adminNew">
            <button type="button" class="adm-row" (click)="open(r.id)">
              <i class="adm-feed-icon {{ kindOf(r.kind).icon }}" aria-hidden="true"></i>
              <span class="adm-main">
                <b>@if (r.adminNew) {<em class="adm-tag adm-tag--new">new</em> }{{ r.title }}</b>
                <small>{{ kindOf(r.kind).label }} · {{ r.user.username }} · {{ ago(r.createdAt) }}@if (r.imageCount) { · <i class="fa-regular fa-image" aria-hidden="true"></i> {{ r.imageCount }}}@if (r.reply) { · replied}</small>
                @if (r.preview) {<small class="adm-preview">{{ r.preview }}</small>}
              </span>
              <span class="adm-status" [attr.data-status]="r.status">{{ r.statusLabel }}</span>
            </button>
          </li>
        } @empty {<li class="adm-empty-row"><small>No reports here. The bones are quiet.</small></li>}
      </ul>
      @if (d.pages > 1) {
        <div class="adm-pager">
          <button type="button" class="ytm-pill" [disabled]="d.page <= 1" (click)="go(d.page - 1)">‹ Newer</button>
          <span class="App__search-note">page {{ d.page }} of {{ d.pages }}</span>
          <button type="button" class="ytm-pill" [disabled]="d.page >= d.pages" (click)="go(d.page + 1)">Older ›</button>
        </div>
      }
    } @else if (loading()) {<p class="App__search-status">Digging…</p>}
  `,
})
export class AdminReportsComponent {
  protected readonly state = inject(AdminStateService);
  private readonly api = inject(AdminApiService);
  private readonly views = inject(ViewService);
  protected readonly statuses = STATUS_FILTERS;
  protected readonly kinds = KIND_FILTERS;
  protected readonly data = signal<Page<any> | null>(null);
  protected readonly loading = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly ago = ago;
  private seq = 0;

  constructor() {
    this.load();
  }

  async load(): Promise<void> {
    const my = ++this.seq;
    this.loading.set(true);
    try {
      const d = await this.api.reports({ status: this.state.reportsStatus(), kind: this.state.reportsKind() || undefined, page: this.state.reportsPage() });
      if (my === this.seq) (this.data.set(d), this.error.set(null), this.api.newReports.set(d['counts']?.new ?? 0));
    } catch (e) {
      if (my === this.seq) this.error.set(errorText(e));
    } finally {
      if (my === this.seq) this.loading.set(false);
    }
  }
  protected count(id: string): number | null {
    const c = this.data()?.['counts'];
    if (!c) return null;
    if (id === 'active') return (c.open || 0) + (c.in_progress || 0);
    if (id === '') return c.total ?? null;
    return c[id] ?? null;
  }
  protected kindOf = (k: string) => REPORT_KINDS[k] || REPORT_KINDS['other'];
  protected status(s: string): void {
    this.state.reportsStatus.set(s);
    this.state.reportsPage.set(1);
    this.load();
  }
  protected kind(k: string): void {
    this.state.reportsKind.set(k);
    this.state.reportsPage.set(1);
    this.load();
  }
  protected go(page: number): void {
    this.state.reportsPage.set(page);
    this.load();
  }
  protected open(id: number): void {
    this.views.open({ kind: 'admin', id: `report:${id}` });
  }
}
