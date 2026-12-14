import { Component, DestroyRef, ElementRef, inject, signal } from '@angular/core';
import { ViewService } from '../../browse/view.service';
import { LibraryFilter, LibraryItemsService } from '../../browse/library-items.service';
import { CreatePlaylistService } from '../../browse/create-playlist.service';
import { DownloadsService, formatBytes } from '../../playback/downloads/downloads.service';
import { BottomNavService } from './bottom-nav.service';

// Phone "Your Library" page (the middle tab, 2026-12-14): two big tiles (Downloads · Your songs = the phone's own
// music), then Liked Songs + every playlist / blend / saved artist / album (LibraryItemsService: same filter, text
// search and sort as the desktop sidebar), and Import + New playlist in the header. Rendered by ytm-view's 'library'
// case on phones only (desktop keeps the grid page). Styles: src/bottom-nav.css (.plib-*).
@Component({
  selector: 'section[app-phone-library]',
  host: { class: 'plib', id: 'phoneLibrary' },
  template: `@if (phone()) {
  <header class="plib-head">
    <h1>Your Library</h1>
    <div class="plib-actions">
      <button type="button" class="plib-icon" id="plibSearch" [class.is-on]="searching()" (click)="toggleSearch()" aria-label="Search in Your Library" title="Search"><i class="fa-solid fa-magnifying-glass" aria-hidden="true"></i></button>
      <button type="button" class="plib-icon" id="plibImport" (click)="views.open({ kind: 'import' })" aria-label="Import playlists" title="Import playlists"><i class="fa-solid fa-file-import" aria-hidden="true"></i></button>
      <button type="button" class="plib-icon" id="plibNew" (click)="create.open({ from: 'library-page' })" aria-haspopup="dialog" aria-label="New playlist" title="New playlist"><i class="fa-solid fa-plus" aria-hidden="true"></i></button>
    </div>
  </header>

  @if (searching()) {
    <label class="plib-search">
      <i class="fa-solid fa-magnifying-glass" aria-hidden="true"></i>
      <input type="search" [value]="lib.query()" (input)="lib.query.set($any($event.target).value)" (keydown.escape)="toggleSearch()" placeholder="Search in Your Library" aria-label="Search in Your Library" />
    </label>
  }

  <div class="plib-tiles">
    <button type="button" class="plib-tile plib-tile--downloads" id="plibDownloads" (click)="nav.openDownloads()">
      <span class="plib-tile-art"><i class="fa-solid fa-circle-down" aria-hidden="true"></i></span>
      <span class="plib-tile-text"><b>Downloads</b><small>{{ downloadsMeta() }}</small></span>
    </button>
    <button type="button" class="plib-tile plib-tile--local" id="plibLocal" (click)="nav.openLocalMusic()">
      <span class="plib-tile-art"><i class="fa-solid fa-mobile" aria-hidden="true"></i></span>
      <span class="plib-tile-text"><b>Your songs</b><small>Music on this phone</small></span>
    </button>
  </div>

  <div class="plib-tools">
    <div class="App__chips plib-chips" role="toolbar" aria-label="Show only">
      @if (lib.filter()) {
        <button type="button" class="chip plib-chip-clear" (click)="lib.filter.set(null)" aria-label="Show everything"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
      }
      @for (c of chips; track c.id) {
        <button type="button" class="chip" [class.chip--selected]="lib.filter() === c.id" [attr.aria-pressed]="lib.filter() === c.id" (click)="chip(c.id)">{{ c.label }}</button>
      }
    </div>
    <button type="button" class="plib-sort" (click)="lib.nextSort()" [attr.aria-label]="'Sort by ' + lib.sortLabel() + ' (change)'"><i class="fa-solid fa-arrow-down-wide-short" aria-hidden="true"></i> {{ lib.sortLabel() }}</button>
  </div>

  <ul class="plib-list">
    @for (item of items(); track item.key) {
      <li>
        <button type="button" class="plib-item" [attr.data-lib-key]="item.key" (click)="views.open(item.view)">
          <span class="plib-cover cover--art" [class]="item.coverClass" [class.is-round]="item.round"><img [src]="item.image" alt="" loading="lazy" /></span>
          <span class="plib-text"><b>{{ item.title }}</b><small>@if (item.pinned) {<i class="fa-solid fa-thumbtack" aria-hidden="true"></i> }{{ item.meta }}</small></span>
        </button>
      </li>
    } @empty {
      <li class="plib-empty">
        @if (lib.query()) {Nothing in your crypt matches “{{ lib.query() }}”.} @else {Nothing here yet. Make a playlist with +, like songs, or import one.}
      </li>
    }
  </ul>
  }`,
})
export class PhoneLibraryComponent {
  protected readonly views = inject(ViewService);
  protected readonly lib = inject(LibraryItemsService);
  protected readonly create = inject(CreatePlaylistService);
  protected readonly nav = inject(BottomNavService);
  private readonly downloads = inject(DownloadsService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  protected readonly searching = signal(false);
  /** Only phones get this page (desktop: the grid below it in ytm-view, unchanged). */
  protected readonly phone = signal(matchMedia('(max-width: 768px)').matches);

  constructor() {
    const mq = matchMedia('(max-width: 768px)');
    const on = (e: MediaQueryListEvent) => this.phone.set(e.matches);
    mq.addEventListener('change', on);
    inject(DestroyRef).onDestroy(() => mq.removeEventListener('change', on));
  }
  protected readonly chips: { id: Exclude<LibraryFilter, null>; label: string }[] = [
    { id: 'playlists', label: 'Playlists' },
    { id: 'artists', label: 'Artists' },
    { id: 'albums', label: 'Albums' },
    { id: 'podcasts', label: 'Podcasts' },
  ];

  /** Downloads has its own tile here. */
  // Downloads and On this phone are the two big tiles above the list: not repeated in it
  protected items = () => this.lib.shown().filter((i) => i.key !== 'downloads:all' && i.key !== 'local-music:all');

  protected downloadsMeta(): string {
    const d = this.downloads;
    if (!d.available) return 'Songs saved in the app';
    const n = d.count();
    return n ? `${n} ${n === 1 ? 'song' : 'songs'} · ${formatBytes(d.totalBytes())}` : 'Play them offline';
  }

  protected chip(id: Exclude<LibraryFilter, null>): void {
    this.lib.filter.update((f) => (f === id ? null : id));
  }

  protected toggleSearch(): void {
    const on = !this.searching();
    this.searching.set(on);
    if (on) setTimeout(() => this.host.nativeElement.querySelector<HTMLInputElement>('.plib-search input')?.focus());
    else this.lib.query.set('');
  }
}
