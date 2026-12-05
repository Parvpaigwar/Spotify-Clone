// The features hub (browse/features/*): open / close + running a tile. Opened from the top bar's grid button
// (desktop), the phone home's "Features" chip, the Your Library strip's "All" tile and the Profile page's
// "All features" row. The sheet itself = features-hub.component.ts (mounted once in app.html).
import { Injectable, Injector, computed, inject, signal } from '@angular/core';
import { AccountService } from '../../core/account.service';
import { UiStateService } from '../../core/ui-state.service';
import { ReportsService } from '../reports/reports.service';
import { AdminApiService } from '../admin/admin-api.service';
import { FEATURE_TILES, FeatureTile } from './features';

@Injectable({ providedIn: 'root' })
export class FeaturesHubService {
  private readonly injector = inject(Injector);
  private readonly account = inject(AccountService);
  private readonly ui = inject(UiStateService);

  readonly isOpen = signal(false);

  /** The tiles this listener sees (admin-only ones only for admins), in order. */
  readonly tiles = computed(() => FEATURE_TILES.filter((t) => !t.show || t.show(this.injector)));
  /** Tiles for the compact Your Library strip. */
  readonly stripTiles = computed(() => this.tiles().filter((t) => t.strip));
  /** Something new behind a tile (a dot on the entry buttons). */
  readonly hasNews = computed(() => this.tiles().some((t) => !!t.badge?.(this.injector)));

  open(): void {
    this.ui.libraryDrawerOpen.set(false); // phones: the hub replaces the drawer it was opened from
    this.isOpen.set(true);
    // fresh dots: answers on My reports, new reports for admins
    if (this.account.user()) void this.injector.get(ReportsService).refreshUnread();
    if (this.account.user()?.isAdmin) void this.injector.get(AdminApiService).refreshBadge();
  }

  close(): void {
    this.isOpen.set(false);
  }

  toggle(): void {
    if (this.isOpen()) this.close();
    else this.open();
  }

  /** A tile was tapped: the hub closes and the feature's own screen opens (the same call its Profile row made). */
  run(tile: FeatureTile): void {
    if (tile.busy?.(this.injector)) return;
    this.close();
    tile.action(this.injector);
  }

  label = (t: FeatureTile) => (typeof t.label === 'function' ? t.label(this.injector) : t.label);
  badge = (t: FeatureTile) => t.badge?.(this.injector) || 0;
  busy = (t: FeatureTile) => !!t.busy?.(this.injector);
}
