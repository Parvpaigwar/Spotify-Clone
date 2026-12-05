import { Component, ElementRef, NgZone, effect, inject, untracked, viewChild } from '@angular/core';
import { NavStackService } from '../../core/nav-stack.service';
import { attachSheetDrag } from '../../ui/sheet-drag';
import { FeaturesHubService } from './features-hub.service';

// The features hub sheet (2026-12-05): every extra feature as a grid of icon tiles. Phones (≤768px) = a bottom
// sheet (grip, drag down to close: ui/sheet-drag.ts), desktop = a centred panel. ✕ / Escape / the backdrop /
// Back (NavStack overlay 'features') close it; a tile closes it and opens that feature's own screen.
// Tiles: browse/features/features.ts. Styles: src/features-hub.css.
@Component({
  selector: 'div[app-features-hub]',
  host: { '(document:keydown.escape)': 'escape()' },
  template: `@if (hub.isOpen()) {
    <div class="fh-root">
      <div #backdrop class="fh-backdrop" (click)="hub.close()"></div>
      <section #sheet class="fh-sheet" id="featuresHub" role="dialog" aria-modal="true" aria-labelledby="fhTitle">
        <span class="fh-grip" aria-hidden="true"></span>
        <header class="fh-head">
          <div>
            <h2 id="fhTitle">Features</h2>
            <p class="fh-sub">Everything Marrow can do, one tap away</p>
          </div>
          <button type="button" class="fh-close" (click)="hub.close()" aria-label="Close" title="Close"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
        </header>
        <ul class="fh-grid" role="list">
          @for (t of hub.tiles(); track t.id; let i = $index) {
            <li [style.--i]="i">
              <button type="button" class="fh-tile" [attr.data-feature]="t.id" [title]="t.sub || ''" [attr.aria-label]="hub.label(t) + (t.sub ? ': ' + t.sub : '')"
                      [disabled]="hub.busy(t)" [class.is-busy]="hub.busy(t)" (click)="hub.run(t)">
                <span class="fh-icon">
                  <i [class]="hub.busy(t) ? 'fa-solid fa-circle-notch fa-spin' : t.icon" aria-hidden="true"></i>
                  @if (hub.badge(t); as b) {
                    @if (b === true) {<span class="fh-dot" aria-hidden="true"></span>} @else {<span class="fh-count" aria-hidden="true">{{ b > 99 ? '99+' : b }}</span>}
                  }
                </span>
                <span class="fh-label">{{ hub.label(t) }}</span>
              </button>
            </li>
          }
        </ul>
      </section>
    </div>
  }`,
})
export class FeaturesHubComponent {
  protected readonly hub = inject(FeaturesHubService);
  private readonly zone = inject(NgZone);
  private readonly sheet = viewChild<ElementRef<HTMLElement>>('sheet');
  private readonly backdrop = viewChild<ElementRef<HTMLElement>>('backdrop');

  constructor() {
    // Back (browser / Android / swipe) closes it
    inject(NavStackService).overlay('features', () => this.hub.isOpen(), () => this.hub.close());
    effect((onCleanup) => {
      const sheet = this.sheet()?.nativeElement;
      if (!sheet) return;
      onCleanup(attachSheetDrag(this.zone, { sheet, backdrop: this.backdrop()?.nativeElement, handle: '.fh-grip, .fh-head', close: () => this.hub.close() }));
      // keyboard users land on the first tile
      untracked(() => setTimeout(() => sheet.querySelector<HTMLElement>('.fh-tile')?.focus({ preventScroll: true }), 40));
    });
  }

  protected escape(): void {
    if (this.hub.isOpen()) this.hub.close();
  }
}
