import { NgTemplateOutlet } from '@angular/common';
import { Component, DestroyRef, ElementRef, NgZone, computed, effect, inject, signal, untracked } from '@angular/core';
import { FALLBACK_IMAGE } from '../../core/media';
import { StorageService } from '../../core/storage.service';
import { UiStateService } from '../../core/ui-state.service';
import { NavStackService } from '../../core/nav-stack.service';
import { totalTime } from '../playlist-page/playlist-page.component';
import { LOCAL_SORTS, LocalChip, LocalGroup, LocalMusicService, LocalSort, LocalTrack } from './local-music.service';

const time = (s?: number) => (s ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}` : '');
const PAGE = 150; // rows rendered at a time (a phone can hold thousands of files)

// "On this phone" page (view kind 'local-music'): the playlist-page look. Play / Shuffle, search, sort, chips
// Songs / Albums / Artists / Folders (a card opens its songs on the same page; Back / ‹ returns), ⋮ per song:
// Play next, Show album, Show artist. Native: permission card (Allow → Android's dialog; denied → Open settings),
// "Include short sounds" switch. Without the plugin: Pick audio files (this visit only).
@Component({
  selector: 'section[app-local-music-page]',
  imports: [NgTemplateOutlet],
  host: { class: 'pl-page lm-page', '(document:click)': 'menu.set(null)', '(document:keydown.escape)': 'menu.set(null)' },
  template: `
    <header class="ytm-hero pl-hero pl-hero--art" style="--hero: url('/theme/pins/real-headphones.webp')">
      <span class="ytm-hero-cover cover--art pl-cover cover--pin lm-cover"><img src="/theme/pins/real-headphones.webp" alt="" /><i class="fa-solid fa-mobile-screen-button lm-cover-badge" aria-hidden="true"></i></span>
      <div class="ytm-hero-text">
        <p class="ytm-kicker">Your files</p>
        <h1>{{ lm.title }}</h1>
        <p class="ytm-sub pl-stats lm-stats">
          @if (lm.count()) {
            <b>{{ lm.count() }} {{ lm.count() === 1 ? 'song' : 'songs' }}</b>@if (total()) {<span> • {{ total() }}</span>}
          } @else if (lm.native) {
            <span>The songs already saved on your phone, in Marrow.</span>
          } @else {
            <span>Play music files from this device. They stay on it.</span>
          }
        </p>
      </div>
    </header>

    @if (lm.native && lm.permission() === 'unknown') {
      <p class="App__search-status ytm-status">Digging through your phone…</p>
    } @else if (needsPermission()) {
      <div class="lm-perm" [attr.data-perm]="lm.permission()">
        <img src="/theme/pins/vinyl-hands.webp" alt="" aria-hidden="true" />
        <div>
          @if (lm.permission() === 'denied') {
            <h2>Marrow can't see your music</h2>
            <p>Android said no to reading music files. Open Marrow's settings, tap <b>Permissions</b>, then <b>Music and audio</b> (or <b>Files</b>) and choose <b>Allow</b>.</p>
            <div class="lm-perm-actions">
              <button class="ytm-pill ytm-pill--primary" id="lmSettings" (click)="lm.openSettings()"><i class="fa-solid fa-gear" aria-hidden="true"></i> Open settings</button>
              <button class="ytm-pill" id="lmPickInstead" (click)="pick()"><i class="fa-solid fa-folder-open" aria-hidden="true"></i> Pick audio files instead</button>
            </div>
          } @else {
            <h2>Play the music on your phone</h2>
            <p>Marrow can list the songs saved on this phone and play them here, with lyrics, the equalizer and the lock screen player. They never leave your phone.</p>
            <div class="lm-perm-actions">
              <button class="ytm-pill ytm-pill--primary" id="lmAllow" (click)="lm.allow()"><i class="fa-solid fa-unlock" aria-hidden="true"></i> Allow</button>
            </div>
          }
        </div>
      </div>
    }

    @if (ready() || lm.picked().length) {
      <div class="pl-actions lm-actions">
        <button class="ytm-play" (click)="playAll()" [disabled]="!visibleSongs().length" aria-label="Play"><i class="fa-solid fa-play" aria-hidden="true"></i></button>
        <button class="ytm-icon pl-action" id="lmShuffle" (click)="playAll(true)" [disabled]="!visibleSongs().length" aria-label="Shuffle play" title="Shuffle play"><i class="fa-solid fa-shuffle" aria-hidden="true"></i></button>
        @if (!lm.native) {
          <button class="ytm-pill ytm-pill--primary lm-pick" id="lmPick" (click)="pick()"><i class="fa-solid fa-folder-open" aria-hidden="true"></i> {{ lm.picked().length ? 'Pick more' : 'Pick audio files' }}</button>
        }
        <label class="pl-search lm-search">
          <i class="fa-solid fa-magnifying-glass" aria-hidden="true"></i>
          <input id="lmSearch" type="search" [value]="lm.query()" (input)="lm.query.set($any($event.target).value)" placeholder="Search your files" aria-label="Search your files" />
        </label>
        <label class="dl-sort lm-sort">
          <i class="fa-solid fa-arrow-down-wide-short" aria-hidden="true"></i>
          <select id="lmSort" (change)="setSort($any($event.target).value)" aria-label="Sort">
            @for (s of sorts; track s.id) {<option [value]="s.id" [selected]="s.id === lm.sort()">{{ s.label }}</option>}
          </select>
        </label>
      </div>

      <div class="App__chips ytm-chips lm-chips" role="toolbar" aria-label="Show">
        @for (c of chips; track c[0]) {
          <button class="chip lm-chip" [attr.data-chip]="c[0]" [class.chip--selected]="lm.chip() === c[0] && !lm.group()" [attr.aria-pressed]="lm.chip() === c[0]" (click)="setChip($any(c[0]))">{{ c[1] }}</button>
        }
      </div>

      @if (lm.error(); as e) {
        <p class="App__search-status is-empty ytm-status">{{ e }}</p>
        <button class="ytm-pill" (click)="lm.refresh(true)">Try again</button>
      } @else if (!lm.count() && (lm.loading() || (ready() && lm.native && !lm.loaded()))) {
        <p class="App__search-status ytm-status">Digging through your phone…</p>
      } @else if (!lm.count()) {
        <div class="pl-empty lm-empty">
          <img src="/theme/pins/headache-headphones.webp" alt="" aria-hidden="true" />
          @if (lm.native) {
            <p>No songs found on this phone. Music you copy into its Music or Download folder shows up here.</p>
          } @else {
            <p>Nothing picked yet. Choose some songs from this device and they play right here (until you close Marrow).</p>
            <button class="ytm-pill ytm-pill--primary" (click)="pick()"><i class="fa-solid fa-folder-open" aria-hidden="true"></i> Pick audio files</button>
          }
        </div>
      } @else if (lm.openGroup(); as g) {
        <div class="lm-group-head">
          <button class="ytm-pill lm-group-back" (click)="closeGroup()"><i class="fa-solid fa-chevron-left" aria-hidden="true"></i> {{ backLabel() }}</button>
          <div class="lm-group-title">
            <img [class.is-round]="g.kind === 'artists'" [src]="g.thumb || fallback" alt="" (error)="$any($event.target).src = fallback" />
            <div><h2>{{ g.title }}</h2><small>{{ g.sub }}</small></div>
          </div>
        </div>
        <ng-container *ngTemplateOutlet="rows; context: { $implicit: g.tracks }" />
      } @else {
        @switch (lm.chip()) {
          @case ('songs') {
            @if (lm.songs().length) {
              <ng-container *ngTemplateOutlet="rows; context: { $implicit: lm.songs() }" />
            } @else {
              <p class="App__search-status is-empty ytm-status">Nothing matches "{{ lm.query() }}".</p>
            }
          }
          @default {
            @if (groups().length) {
              <div class="lm-grid" [attr.data-kind]="lm.chip()">
                @for (g of shownGroups(); track g.key) {
                  <button class="lm-card" [attr.data-group]="g.key" (click)="openGroup(g)">
                    @if (g.kind === 'folders') {
                      <span class="lm-card-art lm-card-art--folder"><i class="fa-solid fa-folder" aria-hidden="true"></i></span>
                    } @else {
                      <img class="lm-card-art" [class.is-round]="g.kind === 'artists'" [src]="g.thumb || fallback" alt="" loading="lazy" (error)="$any($event.target).src = fallback" />
                    }
                    <b>{{ g.title }}</b>
                    <small>{{ g.sub }}</small>
                  </button>
                }
              </div>
              @if (groups().length > limit()) {<button class="ytm-pill lm-more-btn" (click)="more()">Show more</button>}
            } @else {
              <p class="App__search-status is-empty ytm-status">Nothing matches "{{ lm.query() }}".</p>
            }
          }
        }
      }

      @if (lm.native && lm.permission() === 'granted') {
        <section class="lm-settings" aria-label="On this phone settings">
          <button class="pf-row lm-all" id="lmIncludeAll" type="button" role="switch" [attr.aria-checked]="lm.includeAll()" [class.is-on]="lm.includeAll()" (click)="lm.setIncludeAll(!lm.includeAll())">
            <span class="pf-row-main"><i class="fa-solid fa-microphone-lines" aria-hidden="true"></i><span><b>Show short sounds too</b><small>Recordings, ringtones and clips under 30 seconds</small></span></span>
            <span class="App__switch" aria-hidden="true"><i></i></span>
          </button>
          @if (lm.unplayable()) {<p class="lm-note">{{ lm.unplayable() }} {{ lm.unplayable() === 1 ? 'file is' : 'files are' }} in a format Marrow can't play (like WMA or MIDI) and not shown.</p>}
        </section>
      } @else if (!lm.native && lm.picked().length) {
        <p class="lm-note">Picked files play until you close or reload Marrow. <button class="ytm-link" id="lmClear" (click)="lm.clearPicked()">Clear the list</button></p>
      }
    }

    <input class="lm-file" id="lmFile" type="file" accept="audio/*,.mp3,.m4a,.aac,.flac,.ogg,.opus,.wav" multiple hidden (change)="picked($event)" />

    <ng-template #rows let-list>
      <ol class="ytm-tracks pl-tracks lm-tracks">
        @for (t of $any(list).slice(0, limit()); track t.id; let i = $index) {
          <li class="ytm-track lm-track" [class.is-current]="t.id === currentId()" [attr.data-song-id]="t.id" tabindex="0" (click)="play($any(list), i)" (keydown.enter)="play($any(list), i)">
            <span class="ytm-track-index"><span class="pl-num">@if (t.id === currentId()) {<i class="fa-solid fa-volume-high" aria-hidden="true"></i>} @else {{{ i + 1 }}}</span></span>
            <img class="ytm-track-cover" [src]="t.thumb || fallback" alt="" loading="lazy" (error)="$any($event.target).src = fallback" />
            <span class="ytm-track-main">
              <b>{{ t.title }}</b>
              <small>{{ t.artist || 'Unknown artist' }}@if (t.album) {<span class="lm-album"> • {{ t.album }}</span>}</small>
            </span>
            <span class="ytm-track-actions lm-track-actions" (click)="$event.stopPropagation()">
              <button class="ytm-icon pl-more lm-more" (click)="openMenu($event, t)" [attr.aria-label]="'More for ' + t.title" aria-haspopup="menu" [attr.aria-expanded]="menu()?.track?.id === t.id" title="More"><i class="fa-solid fa-ellipsis-vertical" aria-hidden="true"></i></button>
            </span>
            <span class="ytm-track-time">{{ time(t.duration) }}</span>
          </li>
        }
      </ol>
      @if ($any(list).length > limit()) {<button class="ytm-pill lm-more-btn" (click)="more()">Show more ({{ $any(list).length - limit() }})</button>}
    </ng-template>

    @if (menu(); as m) {
      <div class="pl-menu lm-menu" role="menu" [attr.aria-label]="'Actions for ' + m.track.title" [style.left.px]="m.x" [style.top.px]="m.y" (click)="$event.stopPropagation()">
        <button role="menuitem" id="lmMenuNext" (click)="menu.set(null); lm.playNext(m.track)"><i class="fa-solid fa-list" aria-hidden="true"></i> Play next</button>
        @if (m.track.album) {<button role="menuitem" (click)="showGroup('albums', m.track)"><i class="fa-solid fa-compact-disc" aria-hidden="true"></i> Show album</button>}
        @if (m.track.artist) {<button role="menuitem" (click)="showGroup('artists', m.track)"><i class="fa-solid fa-user" aria-hidden="true"></i> Show artist</button>}
      </div>
    }
  `,
})
export class LocalMusicPageComponent {
  protected readonly lm = inject(LocalMusicService);
  private readonly storage = inject(StorageService);
  private readonly ui = inject(UiStateService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  protected readonly sorts = LOCAL_SORTS;
  protected readonly chips: [LocalChip, string][] = [['songs', 'Songs'], ['albums', 'Albums'], ['artists', 'Artists'], ['folders', 'Folders']];
  protected readonly fallback = FALLBACK_IMAGE;
  protected readonly time = time;
  protected readonly limit = signal(PAGE);
  protected readonly menu = signal<{ track: LocalTrack; x: number; y: number } | null>(null);

  protected readonly needsPermission = computed(() => this.lm.native && this.lm.permission() !== 'granted' && this.lm.permission() !== 'unknown');
  /** The list can show: the website / an old APK (picked files), or the APK with the permission given. */
  protected readonly ready = computed(() => !this.lm.native || this.lm.permission() === 'granted');
  protected readonly groups = computed<LocalGroup[]>(() => {
    const c = this.lm.chip();
    return c === 'albums' ? this.lm.albums() : c === 'artists' ? this.lm.artists() : c === 'folders' ? this.lm.folders() : [];
  });
  protected readonly shownGroups = computed(() => this.groups().slice(0, this.limit()));
  /** What Play / Shuffle play: the open album / artist / folder, else the (searched, sorted) songs. */
  protected readonly visibleSongs = computed(() => this.lm.openGroup()?.tracks ?? this.lm.songs());
  protected readonly total = computed(() => totalTime(this.lm.tracks().reduce((t, s) => t + (s.duration || 0), 0)));
  protected readonly backLabel = computed(() => ({ albums: 'Albums', artists: 'Artists', folders: 'Folders' })[this.lm.group()?.kind ?? 'albums']);

  protected readonly currentId = computed(() => {
    this.ui.nowSong();
    const h = this.storage.getPlaysongData();
    return String(h[h.length - 1] ?? '');
  });

  constructor() {
    const nav = inject(NavStackService);
    nav.overlay('menu', () => !!this.menu(), () => this.menu.set(null)); // Back closes the ⋮ menu
    nav.overlay('local-group', () => !!this.lm.group(), () => this.lm.group.set(null)); // …and an open album / artist / folder
    void this.lm.refresh();
    // Back from Settings (permission given there) / a newly copied song: read again when the app comes back
    const zone = inject(NgZone);
    const onVisible = () => document.visibilityState === 'visible' && zone.run(() => void this.lm.refresh(this.lm.permission() !== 'granted'));
    document.addEventListener('visibilitychange', onVisible);
    inject(DestroyRef).onDestroy(() => {
      document.removeEventListener('visibilitychange', onVisible);
      this.lm.group.set(null);
    });
    // a new list (chip, search, group) starts with the first page of rows
    effect(() => {
      this.lm.chip();
      this.lm.query();
      this.lm.group();
      untracked(() => this.limit.set(PAGE));
    });
  }

  protected more(): void {
    this.limit.update((n) => n + PAGE * 2);
  }

  protected setSort(s: LocalSort): void {
    this.lm.setSort(s);
  }

  protected setChip(c: LocalChip): void {
    this.lm.group.set(null);
    this.lm.chip.set(c);
  }

  protected openGroup(g: LocalGroup): void {
    this.lm.group.set({ kind: g.kind, key: g.key });
    this.host.nativeElement.closest('.App__main-view')?.scrollTo({ top: 0 });
  }

  protected closeGroup(): void {
    this.lm.group.set(null);
  }

  protected showGroup(kind: 'albums' | 'artists', t: LocalTrack): void {
    this.menu.set(null);
    this.lm.query.set('');
    this.lm.chip.set(kind);
    this.lm.group.set({ kind, key: kind === 'albums' ? t.albumKey : t.artist.toLowerCase() || '?' });
  }

  protected play(list: LocalTrack[], index: number): void {
    this.lm.play(list, index);
  }

  protected playAll(shuffle = false): void {
    this.lm.play(this.visibleSongs(), 0, shuffle);
  }

  protected pick(): void {
    this.host.nativeElement.querySelector<HTMLInputElement>('#lmFile')?.click();
  }

  protected async picked(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const n = await this.lm.addFiles(input.files);
    input.value = '';
    if (n) {
      this.lm.group.set(null);
      this.lm.chip.set('songs');
    }
  }

  protected openMenu(event: MouseEvent, track: LocalTrack): void {
    event.stopPropagation();
    if (this.menu()?.track.id === track.id) return this.menu.set(null);
    const r = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const height = 44 * 3 + 12;
    const y = r.bottom + 4 + height > window.innerHeight ? Math.max(8, r.top - 4 - height) : r.bottom + 4;
    this.menu.set({ track, x: Math.max(8, Math.min(r.right - 220, window.innerWidth - 228)), y });
    setTimeout(() => this.host.nativeElement.querySelector<HTMLElement>('.lm-menu button')?.focus());
  }
}
