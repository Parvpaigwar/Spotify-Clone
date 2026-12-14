// Phones: the → button left of the header's search box slides in this drawer from the left (like the old Your
// Library drawer) with EVERY Marrow feature, grouped, Marrow style (user 2026-12-14). Entries come from
// browse/features/features.ts FEATURE_TILES (one list for the hub, the strips and this drawer).
// Back / Escape / a tap on the dimmed page / ✕ close it (NavStack overlay 'feature-drawer').
import { Component, HostListener, Injector, inject } from '@angular/core';
import { NavStackService } from '../../core/nav-stack.service';
import { AccountService } from '../../core/account.service';
import { AvatarComponent } from '../../ui/avatar.component';
import { FEATURE_TILES, FeatureTile } from '../../browse/features/features';
import { ViewService } from '../../browse/view.service';
import { BottomNavService } from './bottom-nav.service';

interface Group {
  title: string;
  ids: string[];
}

const GROUPS: Group[] = [
  { title: 'Listen', ids: ['downloads', 'local-music', 'equalizer', 'sleep'] },
  { title: 'Together', ids: ['jam', 'friends', 'blend'] },
  { title: 'Your Marrow', ids: ['stats', 'whats-new', 'import', 'vibe', 'app-icon'] },
  { title: 'Help', ids: ['report', 'my-reports', 'admin'] },
];

@Component({
  selector: 'div[app-feature-drawer]',
  imports: [AvatarComponent],
  host: { class: 'fdr-host', '[class.is-open]': 'nav.drawerOpen()' },
  template: `
    <div class="fdr-backdrop" (click)="close()" aria-hidden="true"></div>
    <aside class="fdr" role="dialog" aria-modal="true" aria-label="All of Marrow" [attr.aria-hidden]="!nav.drawerOpen()" [attr.inert]="nav.drawerOpen() ? null : ''">
      <header class="fdr-head">
        <button type="button" class="fdr-me" (click)="profile()">
          <span class="App__figure fdr-avatar" app-avatar></span>
          <span class="fdr-me-text"><b>{{ account.user()?.username || 'Your Marrow' }}</b><small>Profile &amp; settings</small></span>
        </button>
        <button type="button" class="fdr-x" aria-label="Close" (click)="close()"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
      </header>
      <div class="fdr-body">
        @for (g of groups; track g.title) {
          @if (tilesOf(g).length) {
            <h3 class="fdr-group">{{ g.title }}</h3>
            <ul class="fdr-list">
              @for (t of tilesOf(g); track t.id) {
                <li>
                  <button type="button" class="fdr-row" [attr.data-feature]="t.id" [disabled]="busy(t)" (click)="run(t)">
                    <span class="fdr-icon"><i [class]="t.icon" aria-hidden="true"></i>@if (badge(t); as b) {<span class="fdr-badge">{{ b === true ? '' : b }}</span>}</span>
                    <span class="fdr-text"><b>{{ label(t) }}</b>@if (t.sub) {<small>{{ t.sub }}</small>}</span>
                    <i class="fa-solid fa-chevron-right fdr-go" aria-hidden="true"></i>
                  </button>
                </li>
              }
            </ul>
          }
        }
      </div>
    </aside>
  `,
})
export class FeatureDrawerComponent {
  protected readonly nav = inject(BottomNavService);
  protected readonly account = inject(AccountService);
  private readonly views = inject(ViewService);
  private readonly injector = inject(Injector);
  protected readonly groups = GROUPS;

  constructor() {
    inject(NavStackService).overlay('feature-drawer', () => this.nav.drawerOpen(), () => this.nav.drawerOpen.set(false));
  }

  protected tilesOf(g: Group): FeatureTile[] {
    return g.ids
      .map((id) => FEATURE_TILES.find((t) => t.id === id))
      .filter((t): t is FeatureTile => !!t && (!t.show || t.show(this.injector)));
  }
  protected label(t: FeatureTile): string {
    return typeof t.label === 'function' ? t.label(this.injector) : t.label;
  }
  protected badge(t: FeatureTile): boolean | number {
    return t.badge?.(this.injector) || false;
  }
  protected busy(t: FeatureTile): boolean {
    return !!t.busy?.(this.injector);
  }

  protected run(t: FeatureTile): void {
    this.close();
    // let the drawer's Back entry go first, so the page / sheet the feature opens is the newest entry
    setTimeout(() => t.action(this.injector), 30);
  }
  protected profile(): void {
    this.close();
    setTimeout(() => this.views.open({ kind: 'profile' }), 30);
  }
  protected close(): void {
    this.nav.drawerOpen.set(false);
  }

  @HostListener('document:keydown.escape')
  protected onEscape(): void {
    if (this.nav.drawerOpen()) this.close();
  }
}
