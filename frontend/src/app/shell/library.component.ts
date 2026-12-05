import { DownloadsService } from '../playback/downloads/downloads.service';
import { Component, DestroyRef, ElementRef, NgZone, effect, inject, signal, untracked } from '@angular/core';
import { installDrawerSwipe } from './drawer-swipe';
import { SearchService } from '../browse/search.service';
import { AccountService } from '../core/account.service';
import { UiStateService } from '../core/ui-state.service';
import { ViewKind, ViewService } from '../browse/view.service';
import { LibraryActionsService } from '../browse/library-actions.service';
import { LibraryFilter, LibraryItemsService } from '../browse/library-items.service';
import { CreatePlaylistService } from '../browse/create-playlist.service';
import { ShareService } from '../browse/share/share.service';
import { FeaturesStripComponent } from '../browse/features/features-strip.component';

// Left: Your Library (old index.html lines 69-169). Host = <nav class="App__nav-bar" aria-label="Your Library">.
// Chips filter the list (Playlists / Artists / Albums / Podcasts), the magnifier filters it by text, the sort
// button cycles Recents / Alphabetical / Creator, "+" opens the shared "New playlist" sheet (CreatePlaylistService), "→" opens the full library page.
// Every playlist opens its own page (browse/playlist-page).
// Phones (≤768px): hidden by default; the → button in the top bar slides it in as a drawer (`.is-drawer-open`),
// closed by the backdrop, its close button, Escape, or opening anything from it.
@Component({
  selector: 'nav[app-library]',
  host: { class: 'App__nav-bar', 'aria-label': 'Your Library', '[class.is-drawer-open]': 'ui.libraryDrawerOpen()', '(document:keydown.escape)': 'ui.libraryDrawerOpen.set(false)' },
  imports: [FeaturesStripComponent],
  templateUrl: './library.component.html',
})
export class LibraryComponent {
  protected readonly views = inject(ViewService);
  protected readonly actions = inject(LibraryActionsService);
  protected readonly lib = inject(LibraryItemsService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  protected readonly ui = inject(UiStateService);
  protected readonly create = inject(CreatePlaylistService);
  protected readonly downloads = inject(DownloadsService);

  constructor() {
    // A share link (/p/<token>) or a Bone Blend invite (/blend/<token>) in the address: open it (once logged in)
    inject(ShareService).start();
    // Opening a page from the drawer closes it (the page is what the listener wants to see)
    effect(() => {
      this.views.current();
      untracked(() => this.ui.libraryDrawerOpen.set(false));
    });
    // A tap beside the open drawer (on the dimmed page) only closes it; it doesn't reach what's underneath
    document.addEventListener(
      'click',
      (e) => {
        if (!this.ui.libraryDrawerOpen()) return;
        const t = e.target as Node;
        // (dialogs opened from the drawer live on <body>: the create sheet, the cover picker)
        if (this.host.nativeElement.contains(t) || (t as Element).closest?.('.m-lib-open, .cp-root, .cover-picker')) return;
        e.preventDefault();
        e.stopPropagation();
        this.ui.libraryDrawerOpen.set(false);
      },
      true,
    );
    // Phones: swipe right on Home opens the drawer, swipe left closes it (drawer-swipe.ts; outside Angular's zone)
    const zone = inject(NgZone);
    const search = inject(SearchService);
    const account = inject(AccountService);
    const phone = window.matchMedia('(max-width: 768px)');
    const stop = zone.runOutsideAngular(() =>
      installDrawerSwipe({
        drawer: this.host.nativeElement,
        canOpen: () => phone.matches && !this.views.current() && !search.isOpen() && !this.ui.panelExpanded() && !account.locked(),
        isOpen: () => this.ui.libraryDrawerOpen(),
        setOpen: (open) => zone.run(() => this.ui.libraryDrawerOpen.set(open)),
      }),
    );
    inject(DestroyRef).onDestroy(stop);
  }

  protected readonly chips: { id: Exclude<LibraryFilter, null>; label: string }[] = [
    { id: 'playlists', label: 'Playlists' },
    { id: 'artists', label: 'Artists' },
    { id: 'albums', label: 'Albums' },
    { id: 'podcasts', label: 'Podcasts' },
  ];
  protected readonly searching = signal(false);

  open(kind: ViewKind): void {
    this.views.open({ kind });
  }

  protected chip(id: Exclude<LibraryFilter, null>): void {
    this.lib.filter.update((f) => (f === id ? null : id));
  }

  protected toggleSearch(): void {
    const on = !this.searching();
    this.searching.set(on);
    if (on) setTimeout(() => this.host.nativeElement.querySelector<HTMLInputElement>('.lib-search input')?.focus());
    else this.lib.query.set('');
  }
}
