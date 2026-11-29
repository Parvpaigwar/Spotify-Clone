import { Component, DOCUMENT, ElementRef, computed, effect, inject, signal, untracked, viewChild } from '@angular/core';
import { UiStateService } from '../core/ui-state.service';
import { SearchService } from '../browse/search.service';
import { ViewService, ViewKind } from '../browse/view.service';
import { ToastService } from '../ui/toast.service';
import { MODE, MODES, MODE_SWITCH, setMode } from '../core/mode';
import { WhatsNewService } from '../browse/whats-new.service';
import { MOODS, MoodsService } from '../now-playing/moods.service';
import { VEHICLES } from '../now-playing/vehicles.service';
import { AccountService } from '../core/account.service';
import { AvatarComponent } from '../ui/avatar.component';
import { BoneBeatsService } from '../games/bone-beats/bone-beats.service';

// Top bar (old index.html lines 17-66) + its wiring from main.js / search.js.
// Host = <header class="App__top-bar">.
@Component({
  selector: 'header[app-top-bar]',
  host: {
    class: 'App__top-bar',
    '(document:click)': 'onDocumentClick($event)',
  },
  imports: [AvatarComponent],
  templateUrl: './top-bar.component.html',
})
export class TopBarComponent {
  protected readonly mode = MODE;
  protected readonly modes = MODES;
  protected readonly modeSwitch = MODE_SWITCH;
  protected readonly modeHint = MODES.find((m) => m.id === MODE)?.hint;
  protected readonly setMode = setMode;
  private readonly document = inject(DOCUMENT);
  protected readonly ui = inject(UiStateService);
  protected readonly search = inject(SearchService);
  protected readonly views = inject(ViewService);
  private readonly toast = inject(ToastService);
  protected readonly news = inject(WhatsNewService);
  private readonly moods = inject(MoodsService);
  protected readonly account = inject(AccountService);
  protected readonly styleLabel = computed(() => {
    const s = this.moods.style();
    return s ? `${VEHICLES[s.vehicle].name} · ${MOODS[s.mood].label}` : 'Automatic';
  });

  private readonly input = viewChild.required<ElementRef<HTMLInputElement>>('searchInput');
  private readonly settingsMenu = viewChild.required<ElementRef<HTMLElement>>('settingsMenu');

  readonly settingsOpen = signal(false);
  readonly tryingLight = signal(false);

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
  }

  // Home: closes an open page; on the home page itself it reloads (as before)
  // Home: close any open page; on the home page itself scroll back to the top (it used to reload the page, which
  // stopped the music).
  home(): void {
    if (this.views.current()) return this.views.home();
    this.document.querySelector('.App__main-view')?.scrollTo({ top: 0, behavior: 'smooth' });
  }

  openPage(kind: ViewKind): void {
    this.settingsOpen.set(false);
    this.views.open({ kind });
  }

  private readonly boneBeats = inject(BoneBeatsService);
  /** Gear menu → the Bone Beats rhythm game. */
  openGame(): void {
    this.settingsOpen.set(false);
    this.boneBeats.open();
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

  // Gear menu → "Your style": the Settings page, scrolled to the style picker
  openStyle(): void {
    this.openPage('settings');
    const scroll = (tries: number) => {
      const el = this.document.getElementById('styleSetting');
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      else if (tries > 0) setTimeout(() => scroll(tries - 1), 100);
    };
    setTimeout(() => scroll(20), 50);
  }

  // Settings: the gear opens a small menu. Light mode can be tried, but never turns on.
  toggleSettings(event: Event): void {
    event.stopPropagation();
    this.settingsOpen.update((open) => !open);
  }

  onDocumentClick(event: Event): void {
    if (this.settingsOpen() && !this.settingsMenu().nativeElement.contains(event.target as Node)) {
      this.settingsOpen.set(false);
    }
  }

  tryLightMode(): void {
    if (this.tryingLight()) return;
    this.tryingLight.set(true); // the switch slides on… and snaps back
    this.document.body.classList.add('is-sunburnt');
    this.toast.showToast('lightMode');
    setTimeout(() => {
      this.tryingLight.set(false);
      this.document.body.classList.remove('is-sunburnt');
    }, 900);
  }
}
