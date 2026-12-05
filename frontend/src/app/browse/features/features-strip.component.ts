import { Component, computed, inject, input } from '@angular/core';
import { FeaturesHubService } from './features-hub.service';

// "Your tools": a compact sideways row of feature tiles (2026-12-05). In the Your Library sidebar / phone drawer
// (shell/library.component.html: the strip's tiles + "All" = the hub) and on the Your Library page
// (place="page": every tile + "All"). Tiles + actions: browse/features/features.ts. Styles: src/features-hub.css.
@Component({
  selector: 'div[app-features-strip]',
  host: { class: 'fs-strip', '[class.fs-strip--page]': "place() === 'page'" },
  template: `
    <div class="fs-head">
      <span class="fs-title">Your tools</span>
    </div>
    <ul class="fs-row" role="list" aria-label="Your tools">
      <li>
        <button type="button" class="fs-tile fs-all" data-feature="all" (click)="hub.open()" aria-haspopup="dialog" aria-label="All features" title="All features">
          <span class="fs-icon"><i class="fa-solid fa-grip" aria-hidden="true"></i>@if (hub.hasNews()) {<span class="fh-dot" aria-hidden="true"></span>}</span>
          <span class="fs-label">All</span>
        </button>
      </li>
      @for (t of tiles(); track t.id) {
        <li>
          <button type="button" class="fs-tile" [attr.data-feature]="t.id" [title]="t.sub || hub.label(t)" [attr.aria-label]="hub.label(t) + (t.sub ? ': ' + t.sub : '')"
                  [disabled]="hub.busy(t)" (click)="hub.run(t)">
            <span class="fs-icon">
              <i [class]="hub.busy(t) ? 'fa-solid fa-circle-notch fa-spin' : t.icon" aria-hidden="true"></i>
              @if (hub.badge(t)) {<span class="fh-dot" aria-hidden="true"></span>}
            </span>
            <span class="fs-label">{{ hub.label(t) }}</span>
          </button>
        </li>
      }
    </ul>`,
})
export class FeaturesStripComponent {
  protected readonly hub = inject(FeaturesHubService);
  readonly place = input<'sidebar' | 'page'>('sidebar');
  protected readonly tiles = computed(() => (this.place() === 'page' ? this.hub.tiles() : this.hub.stripTiles()));
}
