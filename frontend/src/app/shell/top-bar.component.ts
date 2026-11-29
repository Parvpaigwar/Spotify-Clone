import { Component, DOCUMENT, ElementRef, NgZone, effect, inject, untracked, viewChild } from '@angular/core';
import { UiStateService } from '../core/ui-state.service';
import { SearchService } from '../browse/search.service';
import { ViewService, ViewKind } from '../browse/view.service';
import { WhatsNewService } from '../browse/whats-new.service';
import { AccountService } from '../core/account.service';
import { AvatarComponent } from '../ui/avatar.component';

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
  protected readonly ui = inject(UiStateService);
  protected readonly search = inject(SearchService);
  protected readonly views = inject(ViewService);
  protected readonly news = inject(WhatsNewService);
  protected readonly account = inject(AccountService);

  private readonly input = viewChild.required<ElementRef<HTMLInputElement>>('searchInput');

  constructor() {
    // Search focus requests (sidebar/browse button, footer "Dig up more songs")
    effect(() => {
      if (this.ui.focusSearch() > 0) this.input().nativeElement.focus();
    });
    // Searches started from a page (Browse tiles, a friend's song): show the words in the box
    effect(() => {
      const ext = this.search.external();
      if (ext) untracked(() => (this.input().nativeElement.value = ext.query));
    });
    // The home chips row blends into the purple greeting; only once the main view is scrolled does it get a soft
    // translucent fade behind it (body.is-main-scrolled, src/profile.css). Outside Angular: no change detection.
    this.zone.runOutsideAngular(() => {
      let on = false;
      this.document.addEventListener('scroll', (e) => {
        const el = e.target as HTMLElement;
        if (!el?.classList?.contains('App__main-view')) return;
        const next = el.scrollTop > 8;
        if (next !== on) this.document.body.classList.toggle('is-main-scrolled', (on = next));
      }, { capture: true, passive: true });
    });
  }

  // Home (the skull logo, and the house button on desktop): close any open page; on the home page itself scroll
  // back to the top. It used to reload the page, which stopped the music: never again.
  home(): void {
    this.ui.libraryDrawerOpen.set(false);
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

  // Search as you type (after a short pause) and on Enter
  onInput(): void {
    const input = this.input().nativeElement;
    this.search.onInput(() => input.value);
  }

  submit(event: Event): void {
    event.preventDefault();
    this.views.home(); // results show on the home page
    const input = this.input().nativeElement;
    this.search.onSubmit(input.value);
    input.blur(); // closes the phone keyboard
  }

  // "Browse" button: genres, moods and charts
  browse(): void {
    this.views.open({ kind: 'browse' });
  }
}
