import { Component, ElementRef, Injector, NgZone, effect, inject, viewChild } from '@angular/core';
import { NavStackService } from '../../core/nav-stack.service';
import { AccountService } from '../../core/account.service';
import { attachSheetDrag } from '../../ui/sheet-drag';
import { CreatePlaylistService } from '../../browse/create-playlist.service';
import { WhatsNewService } from '../../browse/whats-new.service';
import { JamService } from '../../jam/jam.service';
import { SleepTimerService } from '../../playback/sleep-timer/sleep-timer.service';
import { EqualizerService } from '../../playback/equalizer/equalizer.service';
import { ViewService } from '../../browse/view.service';
import { BottomNavService } from './bottom-nav.service';

interface SheetRow {
  id: string;
  icon: string;
  title: string;
  sub: string;
  run: () => void;
}

// Phone bottom tab bar + its two sheets (2026-12-14). Mounted once in app.html right after the player bar; hidden
// above 768px (src/bottom-nav.css), and behind the Log in screen. The player bar sits directly above it (the .App
// grid on phones reserves --m-tab-h at the bottom). The Now Playing page covers it (it slides away while that page
// is open); the search page keeps it (Search lit), like Spotify.
// Sheets = bottom sheets over a dimmed page (ui/sheet-drag.ts: drag down / backdrop / ✕ / Escape / Back close them).
@Component({
  selector: 'nav[app-bottom-nav]',
  host: {
    class: 'm-tabs-nav',
    'aria-label': 'Main',
    '(document:keydown.escape)': 'nav.closeSheet()',
  },
  template: `
  <!-- (the fixed bar is this inner div, not the host: a fixed / transformed host would trap the sheets below in its
       stacking context) -->
  <div class="m-tabs-host" [class.is-hidden]="hidden()" [class.is-over-sheet]="!!nav.sheet()">
  <div class="m-tabs" role="tablist" id="bottomTabs">
    <button type="button" class="m-tab" role="tab" data-tab="home" [class.is-active]="nav.active() === 'home'" [attr.aria-selected]="nav.active() === 'home'" (click)="nav.home()">
      <span class="m-tab-icon m-tab-icon--logo"><img src="/icons/nocturne-64.png" alt="" aria-hidden="true" /></span><span class="m-tab-label">Home</span>
    </button>
    <button type="button" class="m-tab" role="tab" data-tab="search" [class.is-active]="nav.active() === 'search'" [attr.aria-selected]="nav.active() === 'search'" (click)="nav.openSearch()">
      <span class="m-tab-icon"><i class="fa-solid fa-magnifying-glass" aria-hidden="true"></i></span><span class="m-tab-label">Search</span>
    </button>
    <button type="button" class="m-tab" role="tab" data-tab="library" [class.is-active]="nav.active() === 'library'" [attr.aria-selected]="nav.active() === 'library'" (click)="nav.library()">
      <span class="m-tab-icon"><svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path fill="currentColor" d="M3 22a1 1 0 0 1-1-1V3a1 1 0 0 1 2 0v18a1 1 0 0 1-1 1zM15.5 2.134A1 1 0 0 0 14 3v18a1 1 0 0 0 1 1h6a1 1 0 0 0 1-1V6.464a1 1 0 0 0-.5-.866l-6-3.464zM16 20V4.732l4 2.309V20h-4zM9 22a1 1 0 0 1-1-1V3a1 1 0 0 1 2 0v18a1 1 0 0 1-1 1z"/></svg></span><span class="m-tab-label">Your Library</span>
    </button>
    <button type="button" class="m-tab" role="tab" data-tab="friends" [class.is-active]="nav.active() === 'friends'" [attr.aria-selected]="nav.active() === 'friends'" aria-haspopup="dialog" [attr.aria-expanded]="nav.sheet() === 'friends'" (click)="nav.toggleSheet('friends')">
      <span class="m-tab-icon"><i class="fa-solid fa-headphones" aria-hidden="true"></i>@if (jam.inJam()) {<span class="m-tab-dot" aria-hidden="true"></span>}</span><span class="m-tab-label">Friends</span>
    </button>
    <button type="button" class="m-tab m-tab--create" role="tab" data-tab="create" [class.is-active]="nav.sheet() === 'create'" [attr.aria-selected]="nav.sheet() === 'create'" aria-haspopup="dialog" [attr.aria-expanded]="nav.sheet() === 'create'" [attr.aria-label]="nav.sheet() === 'create' ? 'Close' : 'Create'" (click)="nav.toggleSheet('create')">
      <span class="m-tab-icon"><i class="fa-solid fa-plus" aria-hidden="true"></i>@if (news.hasNew()) {<span class="m-tab-dot" aria-hidden="true"></span>}</span><span class="m-tab-label">{{ nav.sheet() === 'create' ? 'Close' : 'Create' }}</span>
    </button>
  </div>
  </div>

  @if (nav.sheet(); as which) {
    <div class="m-tsheet-root" [attr.data-sheet]="which">
      <div #backdrop class="m-tsheet-backdrop" (click)="nav.closeSheet()"></div>
      <section #sheet class="m-tsheet" [id]="which === 'create' ? 'createSheet' : 'friendsSheet'" role="dialog" aria-modal="true" [attr.aria-label]="which === 'create' ? 'Create' : 'Friends'">
        <span class="m-tsheet-grip" aria-hidden="true"></span>
        <header class="m-tsheet-head"><h2>{{ which === 'create' ? 'Create' : 'Together' }}</h2></header>
        <ul class="m-tsheet-list" role="list">
          @for (r of which === 'create' ? createRows : friendRows; track r.id; let i = $index) {
            <li [style.--i]="i">
              <button type="button" class="m-tsheet-row" [attr.data-action]="r.id" (click)="nav.run(r.run)">
                <span class="m-tsheet-icon"><i [class]="r.icon" aria-hidden="true"></i>@if (badge(r.id)) {<span class="m-tab-dot" aria-hidden="true"></span>}</span>
                <span class="m-tsheet-text"><b>{{ label(r) }}</b><small>{{ r.sub }}</small></span>
              </button>
            </li>
          }
        </ul>
      </section>
    </div>
  }`,
})
export class BottomNavComponent {
  protected readonly nav = inject(BottomNavService);
  protected readonly jam = inject(JamService);
  protected readonly news = inject(WhatsNewService);
  private readonly sleep = inject(SleepTimerService);
  private readonly eq = inject(EqualizerService);
  private readonly account = inject(AccountService);
  private readonly views = inject(ViewService);
  private readonly injector = inject(Injector);
  private readonly zone = inject(NgZone);
  private readonly sheetEl = viewChild<ElementRef<HTMLElement>>('sheet');
  private readonly backdropEl = viewChild<ElementRef<HTMLElement>>('backdrop');

  /** Behind the Log in screen nothing shows. (The Now Playing page covers the bar with CSS.) */
  protected hidden = () => this.account.locked();

  protected readonly friendRows: SheetRow[] = [
    { id: 'friends', icon: 'fa-solid fa-user-group', title: 'Friends', sub: 'See what your friends are playing', run: () => this.views.open({ kind: 'friends' }) },
    { id: 'jam', icon: 'fa-solid fa-headphones', title: 'Jam', sub: 'Listen together, in real time', run: () => this.nav.feature('jam') },
    { id: 'blend', icon: 'fa-solid fa-bone', title: 'Bone Blend', sub: "One playlist from your taste and your friends'", run: () => this.nav.feature('blend') },
  ];

  protected readonly createRows: SheetRow[] = [
    { id: 'playlist', icon: 'fa-solid fa-music', title: 'Playlist', sub: 'Build a playlist with songs', run: () => this.injector.get(CreatePlaylistService).open({ from: 'home' }) },
    { id: 'equalizer', icon: 'fa-solid fa-sliders', title: 'Equalizer', sub: 'Bass, bands and presets', run: () => this.nav.feature('equalizer') },
    { id: 'sleep', icon: 'fa-solid fa-moon', title: 'Sleep timer', sub: 'Stop the music after a while', run: () => this.nav.feature('sleep') },
    { id: 'stats', icon: 'fa-solid fa-chart-bar', title: 'Listening stats', sub: 'What you really listened to', run: () => this.nav.feature('stats') },
    { id: 'vibe', icon: 'fa-solid fa-wand-magic-sparkles', title: 'Set vibe', sub: 'Your style: ride and colours', run: () => this.nav.feature('vibe') },
    { id: 'app-icon', icon: 'fa-solid fa-icons', title: 'App icon', sub: 'Pick the icon on your home screen', run: () => this.nav.feature('app-icon') },
    { id: 'whats-new', icon: 'fa-regular fa-bell', title: "What's new", sub: 'New releases from artists you play', run: () => this.nav.feature('whats-new') },
  ];

  constructor() {
    const stack = inject(NavStackService);
    stack.overlay('tab-friends', () => this.nav.sheet() === 'friends', () => this.nav.closeSheet());
    stack.overlay('tab-create', () => this.nav.sheet() === 'create', () => this.nav.closeSheet());
    effect((onCleanup) => {
      const sheet = this.sheetEl()?.nativeElement;
      if (!sheet) return;
      onCleanup(attachSheetDrag(this.zone, { sheet, backdrop: this.backdropEl()?.nativeElement, handle: '.m-tsheet-grip, .m-tsheet-head', close: () => this.nav.closeSheet() }));
    });
  }

  protected label(r: SheetRow): string {
    if (r.id === 'sleep' && this.sleep.active()) return `Sleep timer · ${this.sleep.label()}`;
    if (r.id === 'jam' && this.jam.inJam()) return 'Your Jam';
    return r.title;
  }

  protected badge(id: string): boolean {
    if (id === 'whats-new') return this.news.hasNew();
    if (id === 'equalizer') return !!this.eq.settings().on;
    if (id === 'sleep') return this.sleep.active();
    if (id === 'jam') return this.jam.inJam();
    return false;
  }
}
