import { Component, effect, inject, input, signal, untracked } from '@angular/core';
import { ViewService } from '../view.service';
import { ToastService } from '../../ui/toast.service';
import { AdminApiService, ago, errorText, when } from './admin-api.service';
import { REPORT_KINDS, REPORT_STATUSES } from './admin-reports.component';

const CONTEXT_LABEL: Record<string, string> = {
  appVersion: 'App version', mode: 'Mode', platform: 'Platform', screen: 'Screen', viewport: 'Window',
  pixelRatio: 'Pixel ratio', songId: 'Song id', songTitle: 'Song', page: 'Page', userAgent: 'Browser',
  language: 'Language', online: 'Online', time: 'Sent at', timezone: 'Time zone',
};

// Admin → one report: text, screenshots (tap = full size), the context the app attached, the reporter (opens their
// page), status buttons and one reply the listener reads under "My reports".
@Component({
  selector: '[app-adm-report]',
  host: { class: 'adm-section adm-report' },
  template: `
    @if (error()) {<p class="App__search-status is-empty">{{ error() }}</p>}
    @if (d(); as r) {
      <header class="adm-person">
        <i class="adm-feed-icon adm-feed-icon--big {{ kind(r.kind).icon }}" aria-hidden="true"></i>
        <div class="adm-main">
          <p class="ytm-kicker">{{ kind(r.kind).label }} · {{ when(r.createdAt) }}</p>
          <h1 class="adm-title">{{ r.title }}</h1>
          <p class="adm-sub"><span class="adm-status" [attr.data-status]="r.status">{{ r.statusLabel }}</span></p>
        </div>
      </header>

      <section class="adm-card">
        <button type="button" class="adm-row adm-reporter" (click)="user(r.user.id)">
          @if (r.user.avatar) {<img class="adm-av" [src]="r.user.avatar" alt="" />} @else {<span class="adm-av">{{ r.user.username[0] }}</span>}
          <span class="adm-main"><b>{{ r.user.username }}</b><small>{{ r.user.email || 'no email' }} · open their page</small></span>
          <i class="fa-solid fa-chevron-right" aria-hidden="true"></i>
        </button>
        @if (r.body) {<p class="adm-body">{{ r.body }}</p>} @else {<p class="App__search-note">No description.</p>}
        @if (r.images.length) {
          <div class="adm-shots">
            @for (img of r.images; track $index) {
              <button type="button" class="adm-shot" (click)="zoom.set(img.url)" [attr.aria-label]="'Screenshot ' + ($index + 1)"><img [src]="img.url" alt="" /></button>
            }
          </div>
        }
      </section>

      <section class="adm-card">
        <div class="adm-card-head"><h2>Status</h2></div>
        <div class="adm-chipset" role="radiogroup" aria-label="Status">
          @for (s of statuses; track s.id) {
            <button type="button" role="radio" class="adm-chip" [attr.data-status]="s.id" [class.is-active]="r.status === s.id" [attr.aria-checked]="r.status === s.id" [disabled]="saving()" (click)="save({ status: s.id })">{{ s.label }}</button>
          }
        </div>
        <div class="adm-card-head adm-card-head--sub"><h2>Reply</h2>@if (r.repliedAt) {<span class="App__search-note">sent {{ ago(r.repliedAt) }}@if (r.repliedBy) { by {{ r.repliedBy }}}</span>}</div>
        <textarea class="adm-reply" id="admReply" rows="4" maxlength="5000" placeholder="Write back to the listener (they see it under My reports)" [value]="reply()" (input)="reply.set($any($event.target).value)"></textarea>
        <div class="adm-reply-bar">
          <button type="button" class="ytm-pill ytm-pill--primary adm-send" [disabled]="saving() || reply().trim() === (r.reply || '')" (click)="save({ reply: reply() })">{{ r.reply ? 'Update reply' : 'Send reply' }}</button>
        </div>
      </section>

      <section class="adm-card">
        <div class="adm-card-head"><h2>Context</h2><span class="App__search-note">attached by the app</span></div>
        <dl class="adm-context">
          @for (c of context(r.context); track c.k) {<div><dt>{{ c.label }}</dt><dd>{{ c.v }}</dd></div>}
        </dl>
      </section>

      @if (zoom(); as z) {
        <div class="adm-zoom" role="dialog" aria-label="Screenshot" (click)="zoom.set(null)" (keydown.escape)="zoom.set(null)" tabindex="-1">
          <img [src]="z" alt="Screenshot, full size" />
          <a class="ytm-pill" [href]="z" target="_blank" rel="noopener" (click)="$event.stopPropagation()">Open in a new tab</a>
        </div>
      }
    } @else if (loading()) {<p class="App__search-status">Digging…</p>}
  `,
})
export class AdminReportComponent {
  readonly reportId = input.required<string>();
  private readonly api = inject(AdminApiService);
  private readonly views = inject(ViewService);
  private readonly toast = inject(ToastService);
  protected readonly statuses = REPORT_STATUSES;
  protected readonly d = signal<any | null>(null);
  protected readonly reply = signal('');
  protected readonly zoom = signal<string | null>(null);
  protected readonly loading = signal(false);
  protected readonly saving = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly ago = ago;
  protected readonly when = when;

  constructor() {
    effect(() => {
      const id = this.reportId();
      untracked(() => this.load(id));
    });
  }

  async load(id: string): Promise<void> {
    this.loading.set(true);
    try {
      const d = await this.api.report(id);
      this.d.set(d);
      this.reply.set(d.reply || '');
      this.error.set(null);
      this.api.refreshBadge(); // opening it marks it seen
    } catch (e) {
      this.error.set(errorText(e));
    } finally {
      this.loading.set(false);
    }
  }

  protected async save(body: { status?: string; reply?: string }): Promise<void> {
    this.saving.set(true);
    try {
      const d = await this.api.updateReport(this.reportId(), body);
      this.d.set(d);
      this.reply.set(d.reply || '');
      this.toast.showToast('adminSaved', body.reply !== undefined ? 'The listener sees your reply under My reports.' : `Marked “${d.statusLabel}”.`);
    } catch (e) {
      this.error.set(errorText(e));
    } finally {
      this.saving.set(false);
    }
  }

  protected kind = (k: string) => REPORT_KINDS[k] || REPORT_KINDS['other'];
  protected context(ctx: Record<string, any>) {
    return Object.entries(ctx || {}).map(([k, v]) => ({ k, label: CONTEXT_LABEL[k] || k, v: k === 'time' ? when(String(v)) : String(v) }));
  }
  protected user(id: number): void {
    this.views.open({ kind: 'admin', id: `user:${id}` });
  }
}
