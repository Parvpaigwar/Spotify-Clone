import { ApplicationRef, Component, DOCUMENT, ElementRef, NgZone, effect, inject, untracked, viewChild } from '@angular/core';
import { UiStateService } from '../core/ui-state.service';
import { SearchService } from '../browse/search.service';
import { ViewService, ViewKind } from '../browse/view.service';
import { WhatsNewService } from '../browse/whats-new.service';
import { AccountService } from '../core/account.service';
import { AvatarComponent } from '../ui/avatar.component';
import { FeaturesHubService } from '../browse/features/features-hub.service';
import { BottomNavService } from './bottom-nav/bottom-nav.service';

// Top bar (old index.html lines 17-66) + its wiring from main.js / search.js.
// Host = <header class="App__top-bar">.
@Component({
  selector: 'header[app-top-bar]',
  host: { class: 'App__top-bar' },
  imports: [AvatarComponent],
  templateUrl: './top-bar.component.html',
})
export class TopBarComponent {
  private readonly document = inject(DOCUMENT);
  private readonly zone = inject(NgZone);
  private readonly appRef = inject(ApplicationRef);
  protected readonly ui = inject(UiStateService);
  protected readonly search = inject(SearchService);
  protected readonly views = inject(ViewService);
  protected readonly news = inject(WhatsNewService);
  protected readonly account = inject(AccountService);
  protected readonly features = inject(FeaturesHubService);
  protected readonly bnav = inject(BottomNavService);

  private readonly input = viewChild.required<ElementRef<HTMLInputElement>>('searchInput');
  private readonly hostEl = inject<ElementRef<HTMLElement>>(ElementRef);

  constructor() {
    // Search focus requests (sidebar/browse button, footer "Dig up more songs"): the search page opens
    effect(() => {
      if (this.ui.focusSearch() > 0) untracked(() => this.openSearch());
    });
    // Desktop: the page asks for the focus (↖ fill, ✕ clear): this box is its input
    effect(() => {
      if (this.search.focusRequest() > 0 && !this.phone()) untracked(() => this.input().nativeElement.focus());
    });
    // The home chips row blends into the purple greeting; only once the main view is scrolled does it get a soft
    // translucent fade behind it (body.is-main-scrolled, src/profile.css). Outside Angular: no change detection.
    this.zone.runOutsideAngular(() => {
      let on = false;
      let overChips = false;
      this.document.addEventListener('scroll', (e) => {
        const el = e.target as HTMLElement;
        if (!el?.classList?.contains('App__main-view')) return;
        const next = el.scrollTop > 8;
        if (next !== on) this.document.body.classList.toggle('is-main-scrolled', (on = next));
        // Phones: the header gets its shade ONLY while the home chips row (All / Music / Podcasts…) is passing under it;
        // otherwise it stays fully transparent as at first (user 2026-12-14).
        const chips = el.querySelector<HTMLElement>('.App__main-chips');
        const head = this.hostEl.nativeElement;
        let over = false;
        if (chips && head && next) {
          const c = chips.getBoundingClientRect();
          const h = head.getBoundingClientRect();
          over = c.bottom > h.top + 4 && c.top < h.bottom;
        }
        if (over !== overChips) this.document.body.classList.toggle('is-head-over-chips', (overChips = over));
      }, { capture: true, passive: true });
    });
  }

  // Home (the skull logo, and the house button on desktop): close any open page; on the home page itself scroll
  // back to the top. It used to reload the page, which stopped the music: never again.
  home(): void {
    this.ui.libraryDrawerOpen.set(false);
    if (this.search.isOpen()) this.search.closePage();
    if (this.views.current()) return this.views.home();
    const main = this.document.querySelector<HTMLElement>('.App__main-view');
    if (!main || main.scrollTop === 0) return;
    const reduced = this.document.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    main.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' });
    // A smooth scroll can be swallowed or stop short while rows above are still loading (scroll anchoring):
    // finish the job with a jump.
    setTimeout(() => { if (main.scrollTop !== 0) main.scrollTo({ top: 0 }); }, 700);
  }

  openPage(kind: ViewKind): void {
    this.views.open({ kind });
  }

  private phone(): boolean {
    return !!this.document.defaultView?.matchMedia?.('(max-width: 768px)').matches;
  }

  // The box was tapped / focused: the search page opens. Phones: render it now and move the focus (and the
  // keyboard) to the page's own box while still inside the tap, so iOS / Android keep the keyboard up.
  openSearch(): void {
    const wasVisible = this.search.visible();
    this.search.openPage(false);
    if (!this.phone()) return void (this.document.activeElement !== this.input().nativeElement && this.input().nativeElement.focus());
    if (!wasVisible) this.appRef.tick();
    this.document.getElementById('searchPageInput')?.focus({ preventScroll: true });
  }

  closeSearch(): void {
    this.search.closePage();
    this.input().nativeElement.blur();
  }

  clearSearch(): void {
    this.search.clear();
    this.input().nativeElement.focus();
  }

  // Suggestions as you type, top results after a short pause, all results on Enter
  onInput(): void {
    const input = this.input().nativeElement;
    this.search.onInput(() => input.value);
  }

  submit(event: Event): void {
    event.preventDefault();
    const input = this.input().nativeElement;
    this.search.onSubmit(input.value);
    input.blur(); // closes the phone keyboard
  }

  // "Browse" button: genres, moods and charts
  browse(): void {
    this.views.open({ kind: 'browse' });
  }
}
