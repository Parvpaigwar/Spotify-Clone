import { Component, ElementRef, inject, signal } from '@angular/core';
import { ViewKind, ViewService } from '../browse/view.service';
import { LibraryActionsService } from '../browse/library-actions.service';
import { LibraryFilter, LibraryItemsService } from '../browse/library-items.service';

// Left: Your Library (old index.html lines 69-169). Host = <nav class="App__nav-bar" aria-label="Your Library">.
// Chips filter the list (Playlists / Artists / Albums / Podcasts), the magnifier filters it by text, the sort
// button cycles Recents / Alphabetical / Creator, "+" names a new playlist inline, "→" opens the full library page.
// Every playlist opens its own page (browse/playlist-page).
@Component({
  selector: 'nav[app-library]',
  host: { class: 'App__nav-bar', 'aria-label': 'Your Library' },
  templateUrl: './library.component.html',
})
export class LibraryComponent {
  protected readonly views = inject(ViewService);
  protected readonly actions = inject(LibraryActionsService);
  protected readonly lib = inject(LibraryItemsService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  protected readonly chips: { id: Exclude<LibraryFilter, null>; label: string }[] = [
    { id: 'playlists', label: 'Playlists' },
    { id: 'artists', label: 'Artists' },
    { id: 'albums', label: 'Albums' },
    { id: 'podcasts', label: 'Podcasts' },
  ];
  protected readonly searching = signal(false);
  protected readonly creating = signal(false);
  protected readonly newTitle = signal('');
  protected readonly busy = signal(false);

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

  protected toggleCreate(): void {
    this.creating.update((c) => !c);
    this.newTitle.set('');
    if (this.creating()) setTimeout(() => this.host.nativeElement.querySelector<HTMLInputElement>('.lib-create input')?.focus());
  }

  protected async create(): Promise<void> {
    const title = this.newTitle().trim() || `My playlist #${this.actions.playlists().length + 1}`;
    if (this.busy()) return;
    this.busy.set(true);
    const pl = await this.actions.createPlaylist(title);
    this.busy.set(false);
    if (!pl) return;
    this.creating.set(false);
    this.newTitle.set('');
    this.views.open({ kind: 'local-playlist', id: pl.id, title: pl.title });
  }
}
