import { Component, computed, effect, inject, input, untracked } from '@angular/core';
import { AccountService } from '../core/account.service';
import { View, ViewService } from './view.service';
import { AdminApiService, AdminTab, TABS } from './admin/admin-api.service';
import { AdminOverviewComponent } from './admin/admin-overview.component';
import { AdminListenersComponent } from './admin/admin-listeners.component';
import { AdminActivityComponent } from './admin/admin-activity.component';
import { AdminSongsComponent } from './admin/admin-songs.component';
import { AdminReportsComponent } from './admin/admin-reports.component';
import { AdminUserComponent } from './admin/admin-user.component';
import { AdminSongComponent } from './admin/admin-song.component';
import { AdminReportComponent } from './admin/admin-report.component';
import { AdminMetricComponent } from './admin/admin-metric.component';
import { AdminPushComponent } from './admin/admin-push.component';

// The admin panel (Profile → Admin; only Marrow admins = Django is_staff, the server answers 403 to everyone else).
// One view kind 'admin'; its id says what is on screen:
//   undefined | 'tab:<overview|listeners|activity|songs|reports>'  the five sections (switching tabs REPLACES the
//                                                                    page: no back-stack step per tab)
//   'user:<id>' · 'song:<videoId>' · 'report:<id>' · 'metric:<key>:<period>[:<filter>.<value>]'   detail pages, opened with
//                                                                    ViewService.open → one back-stack entry each
// Every number / row opens its detail. Same page in Web and App mode (it only reads Marrow's own server).
// Phone first; CSS in src/admin.css (container queries: the main view's width depends on the side panels).

@Component({
  selector: 'section[app-admin-page]',
  host: { class: 'mw-page adm', '[attr.data-admin]': 'route().kind' },
  imports: [AdminOverviewComponent, AdminListenersComponent, AdminActivityComponent, AdminSongsComponent,
    AdminReportsComponent, AdminUserComponent, AdminSongComponent, AdminReportComponent, AdminMetricComponent, AdminPushComponent],
  template: `
    @if (!account.user()?.isAdmin) {
      <header class="mw-page-head">
        <img class="mw-page-art" src="/theme/pins/vinyl-skull.webp" alt="" aria-hidden="true" />
        <div><p class="ytm-kicker">Admin</p><h1>The crypt keeper's view</h1></div>
      </header>
      <div class="mw-empty"><img src="/theme/pins/headache-headphones.webp" alt="" aria-hidden="true" /><p><strong>Admins only</strong></p></div>
    } @else {
      @let r = route();
      @if (r.kind === 'tab') {
        <header class="mw-page-head adm-head">
          <img class="mw-page-art" src="/theme/pins/vinyl-skull.webp" alt="" aria-hidden="true" />
          <div>
            <p class="ytm-kicker">Admin</p>
            <h1>The crypt keeper's view</h1>
            <p class="ytm-sub">Who joined Marrow and what they're digging up.</p>
          </div>
        </header>
        <nav class="adm-tabs" role="tablist" aria-label="Admin sections">
          @for (t of tabs; track t.id) {
            <button type="button" role="tab" class="adm-tab" [attr.data-tab]="t.id" [attr.aria-selected]="r.tab === t.id"
                    [class.is-active]="r.tab === t.id" (click)="pickTab(t.id)">
              <i [class]="t.icon" aria-hidden="true"></i><span>{{ t.label }}</span>
              @if (t.id === 'reports' && admin.newReports()) {<b class="adm-badge" aria-label="new reports">{{ admin.newReports() }}</b>}
            </button>
          }
        </nav>
        @switch (r.tab) {
          @case ('listeners') { <div app-adm-listeners></div> }
          @case ('activity') { <div app-adm-activity></div> }
          @case ('songs') { <div app-adm-songs></div> }
          @case ('reports') { <div app-adm-reports></div> }
          @case ('push') { <div app-adm-push></div> }
          @default { <div app-adm-overview></div> }
        }
      } @else {
        <!-- (the page's Back button is ytm-view's .ytm-back: one back-stack step) -->
        @switch (r.kind) {
          @case ('user') { <div app-adm-user [userId]="r.arg"></div> }
          @case ('song') { <div app-adm-song [videoId]="r.arg"></div> }
          @case ('report') { <div app-adm-report [reportId]="r.arg"></div> }
          @case ('metric') { <div app-adm-metric [metricKey]="r.arg" [period]="r.extra" [filter]="r.filter"></div> }
        }
      }
    }
  `,
})
export class AdminPageComponent {
  readonly view = input<View | null>(null);
  protected readonly account = inject(AccountService);
  protected readonly views = inject(ViewService);
  protected readonly admin = inject(AdminApiService);
  protected readonly tabs = TABS;

  protected readonly route = computed(() => {
    const id = String(this.view()?.id ?? '');
    const [kind, arg = '', extra = ''] = id.split(':');
    if (['user', 'song', 'report', 'metric'].includes(kind) && arg) {
      // a video id may contain ':' (never in practice, but keep the rest together)
      const rest = id.slice(kind.length + 1);
      if (kind === 'metric') {
        // metric:<key>:<period>[:<name>.<encoded value>]
        const f = id.split(':').slice(3).join(':');
        const dot = f.indexOf('.');
        let filter = '';
        if (dot > 0) {
          try {
            filter = `${f.slice(0, dot)}.${decodeURIComponent(f.slice(dot + 1))}`;
          } catch {
            filter = '';
          }
        }
        return { kind, tab: null, arg, extra: extra || '7d', filter };
      }
      return { kind, tab: null, arg: rest, extra: '', filter: '' };
    }
    const tab = (kind === 'tab' && TABS.some((t) => t.id === arg) ? arg : 'overview') as AdminTab;
    return { kind: 'tab', tab, arg: '', extra: '', filter: '' };
  });

  constructor() {
    effect(() => {
      if (this.account.user()?.isAdmin) untracked(() => this.admin.refreshBadge());
    });
  }

  protected pickTab(tab: AdminTab): void {
    this.views.replace({ kind: 'admin', id: `tab:${tab}` });
  }
}
