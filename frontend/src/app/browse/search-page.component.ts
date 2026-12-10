import { Component, DestroyRef, ElementRef, computed, effect, inject, signal, viewChild } from '@angular/core';
import { Capacitor } from '@capacitor/core';
import { SearchGroup, SearchService } from './search.service';
import { isWeb } from '../core/mode';
import { RecentItem, SearchHistoryService } from './search-history.service';
import { SongCardComponent } from './song-card.component';
import { CollectionCardComponent } from './collection-card.component';
import { SongMenuComponent } from './home-viz/song-menu.component';
import { ViewService } from './view.service';
import { SongData } from '../core/models';
import { FALLBACK_IMAGE } from '../core/media';
import { PlayQueueService } from '../core/play-queue.service';
import { StorageService } from '../core/storage.service';
import { PlaySongService } from '../playback/play-song.service';
import { YtCollection } from '../core/ytmusic';

const PHONE = '(max-width: 768px)';
const LONG_PRESS_MS = 550;

// The search page (2026-11-30, user: "a proper search bar like SimpMusic"; SimpMusic's SearchScreen.kt copied):
//  - phones: full screen above everything but the player bar; its own row = ← + "Type to search" box (✕ clear,
//    mic where the browser does speech recognition). Desktop: it covers the main view; the top bar box is the input.
//  - empty box: "Recent searches" = a row of square covers (artists round) of what was played / opened from search,
//    then the recent query texts (clock icon, ✕ = forget one, long-press too, ↖ = put it in the box), "Clear all".
//  - typing: suggestion rows (recent matches with a clock, catalog ones with a magnifier, ↖ fills) + top results.
//  - Enter / a row: the result groups (Songs / Artists / Albums / Playlists) in #searchResults.
// One back-stack entry (app.ts): Back / ← closes it. A page opened from a result covers it; Back returns here.
// History per user: SearchHistoryService (server when logged in, this browser otherwise).
/** How many search results show as big covers above the list. */
const BIG = 6;

@Component({
  selector: 'section[app-search-page]',
  imports: [SongCardComponent, CollectionCardComponent, SongMenuComponent],
  host: {
    class: 'sp-page',
    role: 'dialog',
    'aria-label': 'Search',
    '[hidden]': '!search.visible()',
    '[attr.data-phase]': 'search.phase()',
    '(keydown.escape)': 'back()',
  },
  template: `
    <div class="sp-head">
      <button type="button" class="sp-back" aria-label="Close search" title="Back" (click)="back()"><i class="fa-solid fa-arrow-left" aria-hidden="true"></i></button>
      <form class="sp-box" role="search" (submit)="submit($event)">
        <i class="fa-solid fa-magnifying-glass sp-box-icon" aria-hidden="true"></i>
        <input #box id="searchPageInput" type="search" enterkeyhint="search" placeholder="Type to search" autocomplete="off" autocapitalize="off" spellcheck="false"
          aria-label="Search songs, artists, albums" [value]="search.query()" (input)="onInput()" />
        @if (search.query()) {
          <button type="button" class="sp-clear" aria-label="Clear" (click)="clearBox()"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
        }
        @if (speech) {
          <button type="button" class="sp-mic" [class.is-listening]="listening()" [attr.aria-pressed]="listening()" aria-label="Search by voice" title="Search by voice" (click)="voice()"><i class="fa-solid fa-microphone" aria-hidden="true"></i></button>
        }
      </form>
    </div>

    <div class="sp-body" #body>
      @switch (search.phase()) {
        @case ('recent') {
          @if (history.items().length || history.queries().length) {
            <div class="sp-section-head">
              <h2>Recent searches</h2>
              <button type="button" class="sp-clear-all" [class.is-armed]="confirmClear()" (click)="clearAll()">{{ confirmClear() ? 'Tap again to clear' : 'Clear all' }}</button>
            </div>
            @if (history.items().length) {
              <div class="sp-strip" role="list" aria-label="Recently opened">
                @for (item of history.items(); track item.kind + ':' + item.id) {
                  <div class="sp-tile" role="listitem" [class.is-round]="item.kind === 'artist'" [attr.data-kind]="item.kind" [attr.data-recent-id]="item.id">
                    <button type="button" class="sp-tile-open" [attr.aria-label]="label(item)"
                      (click)="openItem(item)" (contextmenu)="removeItem(item, $event)"
                      (pointerdown)="pressStart(item)" (pointerup)="pressEnd()" (pointerleave)="pressEnd()" (pointercancel)="pressEnd()">
                      <span class="sp-tile-art"><img [src]="item.thumbnail || fallback" alt="" loading="lazy" /></span>
                      <span class="sp-tile-title">{{ item.title }}</span>
                      <span class="sp-tile-sub">{{ kindLabel(item) }}</span>
                    </button>
                    <button type="button" class="sp-tile-x" [attr.aria-label]="'Remove ' + item.title + ' from recent searches'" (click)="removeItem(item, $event)"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
                  </div>
                }
              </div>
            }
            <ul class="sp-list" aria-label="Recent searches">
              @for (q of history.queries(); track q) {
                <li class="sp-row sp-row--recent" [attr.data-query]="q">
                  <button type="button" class="sp-row-main" (click)="pick(q)"
                    (pointerdown)="pressStart(q)" (pointerup)="pressEnd()" (pointerleave)="pressEnd()" (pointercancel)="pressEnd()" (contextmenu)="forget(q, $event)">
                    <i class="fa-solid fa-clock-rotate-left sp-row-icon" aria-hidden="true"></i><span class="sp-row-text">{{ q }}</span>
                  </button>
                  <button type="button" class="sp-row-x" [attr.aria-label]="'Remove ' + q" title="Remove" (click)="forget(q, $event)"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
                  <button type="button" class="sp-row-fill" [attr.aria-label]="'Put ' + q + ' in the search box'" title="Edit" (click)="fill(q)"><i class="fa-solid fa-arrow-up" aria-hidden="true"></i></button>
                </li>
              }
            </ul>
          } @else {
            <div class="sp-empty">
              <img src="/theme/pins/vinyl-hands.webp" alt="" aria-hidden="true" />
              <h2>Everything you need</h2>
              <p>Dig up songs, artists, albums and playlists. What you search shows up here.</p>
            </div>
          }
        }
        @case ('typing') {
          <ul class="sp-list sp-suggest" aria-label="Suggestions">
            @for (row of search.suggestionRows(); track row.text) {
              <li class="sp-row" [class.sp-row--recent]="row.recent" [attr.data-suggestion]="row.text">
                <button type="button" class="sp-row-main" (click)="pick(row.text)">
                  <i class="fa-solid sp-row-icon" [class.fa-clock-rotate-left]="row.recent" [class.fa-magnifying-glass]="!row.recent" aria-hidden="true"></i><span class="sp-row-text">{{ row.text }}</span>
                </button>
                <button type="button" class="sp-row-fill" [attr.aria-label]="'Put ' + row.text + ' in the search box'" title="Edit" (click)="fill(row.text)"><i class="fa-solid fa-arrow-up" aria-hidden="true"></i></button>
              </li>
            }
          </ul>
          @if (!webResults && (top().songs.length || top().collections.length)) {
            <div class="sp-section-head sp-top-head"><h2>Top results</h2></div>
            <div class="sp-top sp-songs">
              @for (item of top().collections; track item.browseId) {<div app-collection-card [item]="item" (click)="history.addCollection(item)" (keydown.enter)="history.addCollection(item)"></div>}
              @for (song of top().songs; track song.id) {<div app-song-card [song]="song" [actionsRow]="true" (menu)="songMenu.open($event)" (click)="history.addSong(song)"></div>}
            </div>
          }
        }
        @case ('results') {}
      }

      <div id="searchResults" class="App__search-results sp-results" [hidden]="search.resultsHidden()">
        <!-- Top results as big covers (user 2026-12-05: "big icon for some songs, then the list"); "Your songs" is
             no longer a group of its own: Marrow's own matches lead these covers -->
        @if (big().length) {
          <div class="sp-section-head sp-big-head"><h2>Top results</h2></div>
          <div class="App__section-grid-container songRow sp-big">@for (song of big(); track song.id) {<div app-song-card [song]="song" (click)="history.addSong(song)"></div>}</div>
        }
        @for (group of search.groups(); track group) {
          @if (group.title !== 'Your songs') {
          <div class="App__search-group sp-group" [attr.data-group]="group.title">
            <div class="App__section-header"><h3>{{ group.title }}</h3><span class="App__search-note">{{ group.note }}</span></div>
            @if (group.songs().length) {
              <div class="sp-songs">@for (song of listSongs(group); track $index) {<div app-song-card [song]="song" [actionsRow]="true" (menu)="songMenu.open($event)" (click)="history.addSong(song)"></div>}</div>
            }
            @if (group.collections().length) {
              <div class="App__section-grid-container songRow sp-cards">@for (item of group.collections(); track item.browseId) {<div app-collection-card [item]="item" (click)="history.addCollection(item)" (keydown.enter)="history.addCollection(item)"></div>}</div>
            }
            <p class="App__search-status" [class.is-empty]="group.statusEmpty() && !big().length" [hidden]="group.statusHidden() || (group.statusEmpty() && big().length > 0)">{{ group.status() }}</p>
          </div>
          }
        }
      </div>
    </div>
    <!-- ⋮ / long-press on a song row: Play next, Save to playlist, Like, Download, Go to artist -->
    <div app-song-menu #songMenu></div>
  `,
})
export class SearchPageComponent {
  protected readonly search = inject(SearchService);
  protected readonly history = inject(SearchHistoryService);
  private readonly views = inject(ViewService);
  private readonly queue = inject(PlayQueueService);
  private readonly storage = inject(StorageService);
  private readonly songs = inject(PlaySongService);
  protected readonly fallback = FALLBACK_IMAGE;

  private readonly box = viewChild.required<ElementRef<HTMLInputElement>>('box');
  private readonly body = viewChild.required<ElementRef<HTMLElement>>('body');

  protected readonly confirmClear = signal(false);
  private confirmTimer: any = null;
  private pressTimer: any = null;
  private pressed = false; // a long-press just fired: swallow the click that follows

  /** Typing: the quick top results from the search that runs when typing pauses (artist / album first, then songs). */
  protected readonly top = computed(() => {
    const groups = this.search.groups();
    const songs: SongData[] = [];
    const collections: YtCollection[] = [];
    for (const g of groups) {
      songs.push(...g.songs());
      if (g.title === 'Artists') collections.push(...g.collections().slice(0, 1));
      if (g.title.startsWith('Albums')) collections.push(...g.collections().slice(0, 1));
    }
    const seen = new Set<string>();
    return { songs: songs.filter((s) => !seen.has(String(s.id)) && seen.add(String(s.id))).slice(0, 4), collections };
  });

  /** The website has no type-ahead, so typing already shows the full results (not just 4 top songs). */
  protected readonly webResults = isWeb;

  /** Results: the first songs (Marrow's own matches first) as big covers above the list. */
  protected readonly big = computed(() => {
    if (this.search.resultsHidden()) return [];
    const seen = new Set<string>();
    const out: SongData[] = [];
    for (const g of this.search.groups()) {
      if (g.title !== 'Your songs' && g.title !== 'Songs') continue;
      for (const s of g.songs()) if (!seen.has(String(s.id)) && seen.add(String(s.id))) out.push(s);
    }
    return out.slice(0, BIG);
  });
  /** The Songs list under the big covers: the rest, so no song shows twice. */
  protected listSongs(group: SearchGroup): SongData[] {
    const ids = new Set(this.big().map((s) => String(s.id)));
    return group.songs().filter((s) => !ids.has(String(s.id)));
  }

  // Voice search (Web Speech API where the browser has it: Chrome desktop / Android Chrome). NOT in the native app:
  // Android's WebView defines webkitSpeechRecognition but it never starts (no mic permission / speech service), so the
  // button did nothing there (user report 2026-12-05). Native voice search would need a plugin = a new APK.
  private readonly Recognition: any =
    typeof window !== 'undefined' && !Capacitor.isNativePlatform() ? (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition : null;
  protected readonly speech = !!this.Recognition;
  protected readonly listening = signal(false);
  private recognition: any = null;

  constructor() {
    // phones: the page's own box takes the focus (the top bar box hands over); desktop keeps the top bar box
    effect(() => {
      if (this.search.focusRequest() > 0 && this.search.visible() && matchMedia(PHONE).matches) {
        queueMicrotask(() => this.box().nativeElement.focus({ preventScroll: true }));
      }
    });
    // a new phase starts at the top (not on the first run: a new page is at the top already, and writing
    // scrollTop during the app's first render forced a layout of the whole page, 2026-12-02 startup perf)
    let firstPhase = true;
    effect(() => {
      this.search.phase();
      if (firstPhase) return void (firstPhase = false);
      const body = this.body().nativeElement;
      if (body.scrollTop) body.scrollTop = 0;
    });
    inject(DestroyRef).onDestroy(() => {
      this.recognition?.abort?.();
      clearTimeout(this.confirmTimer);
      clearTimeout(this.pressTimer);
    });
  }

  back(): void {
    this.recognition?.abort?.();
    this.search.closePage(); // the back-stack entry goes with it (app.ts overlay)
  }

  onInput(): void {
    const input = this.box().nativeElement;
    this.search.onInput(() => input.value);
  }

  submit(event: Event): void {
    event.preventDefault();
    const input = this.box().nativeElement;
    this.search.onSubmit(input.value);
    input.blur(); // closes the phone keyboard so the results have the room
  }

  clearBox(): void {
    this.search.clear();
    this.focusBox();
  }

  /** A recent query / suggestion: search it now. */
  pick(q: string): void {
    if (this.swallow()) return;
    this.search.onSubmit(q);
    this.box().nativeElement.blur();
  }

  /** ↖: put it in the box to edit (SimpMusic's ArrowOutward). */
  fill(q: string): void {
    const input = this.box().nativeElement;
    input.value = q;
    this.search.onInput(() => input.value);
    this.focusBox();
    const desktopBox = document.getElementById('searchInput') as HTMLInputElement | null;
    if (!matchMedia(PHONE).matches) desktopBox?.focus();
  }

  forget(q: string, event?: Event): void {
    event?.preventDefault();
    event?.stopPropagation();
    this.history.removeQuery(q);
  }

  clearAll(): void {
    if (!this.confirmClear()) {
      this.confirmClear.set(true);
      clearTimeout(this.confirmTimer);
      this.confirmTimer = setTimeout(() => this.confirmClear.set(false), 3000);
      return;
    }
    clearTimeout(this.confirmTimer);
    this.confirmClear.set(false);
    this.history.clearAll();
  }

  /** A recent thumbnail: play the song again / open the page. It moves to the front. */
  openItem(item: RecentItem): void {
    if (this.swallow()) return;
    if (item.kind === 'song') {
      const song = item.data as SongData | undefined;
      if (!song?.id) return;
      this.queue.clearQueue();
      this.storage.saveSong(song);
      this.songs.playSong(song.id);
      this.history.addSong(song);
      return;
    }
    const c: YtCollection = { kind: item.kind, browseId: item.id, title: item.title, subtitle: item.subtitle, thumbnails: item.thumbnail ? [item.thumbnail] : [] };
    this.history.addCollection(c);
    this.views.open({ kind: item.kind, id: item.id, title: item.title });
  }

  removeItem(item: RecentItem, event?: Event): void {
    event?.preventDefault();
    event?.stopPropagation();
    this.history.removeItem(item);
  }

  label(item: RecentItem): string {
    return item.kind === 'song' ? `Play ${item.title}` : `Open ${item.title}`;
  }

  kindLabel(item: RecentItem): string {
    const kind = { song: 'Song', artist: 'Artist', album: 'Album', playlist: 'Playlist' }[item.kind];
    return item.kind === 'artist' || !item.subtitle ? kind : `${kind} · ${item.subtitle}`;
  }

  // ---------- long-press (touch) = remove ----------
  /** A recent query (string) or a recent item: held down for LONG_PRESS_MS → removed. */
  pressStart(target: string | RecentItem): void {
    clearTimeout(this.pressTimer);
    this.pressTimer = setTimeout(() => {
      this.pressed = true;
      navigator.vibrate?.(20);
      if (typeof target === 'string') this.history.removeQuery(target);
      else this.history.removeItem(target);
    }, LONG_PRESS_MS);
  }

  pressEnd(): void {
    clearTimeout(this.pressTimer);
  }

  private swallow(): boolean {
    if (!this.pressed) return false;
    this.pressed = false;
    return true;
  }

  private focusBox(): void {
    if (matchMedia(PHONE).matches) this.box().nativeElement.focus({ preventScroll: true });
    else (document.getElementById('searchInput') as HTMLInputElement | null)?.focus();
  }

  // ---------- voice ----------
  voice(): void {
    if (this.listening()) return this.recognition?.stop?.();
    try {
      const r = new this.Recognition();
      r.lang = navigator.language || 'en-US';
      r.interimResults = true;
      r.maxAlternatives = 1;
      r.onresult = (e: any) => {
        const res = e.results[e.results.length - 1];
        const text = res?.[0]?.transcript || '';
        const input = this.box().nativeElement;
        input.value = text;
        if (res?.isFinal) this.search.onSubmit(text);
        else this.search.onInput(() => input.value);
      };
      r.onend = () => this.listening.set(false);
      r.onerror = () => this.listening.set(false);
      this.recognition = r;
      r.start();
      this.listening.set(true);
    } catch {
      this.listening.set(false);
    }
  }
}
