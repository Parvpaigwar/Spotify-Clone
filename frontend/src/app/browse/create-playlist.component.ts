import { Component, ElementRef, NgZone, OnDestroy, effect, inject, signal, untracked, viewChild } from '@angular/core';
import { attachSheetDrag } from '../ui/sheet-drag';
import { NavStackService } from '../core/nav-stack.service';
import { BlendEntryService } from './blend/blend-entry.service';
import { CoverChooseComponent } from './cover-picker.component';
import { CreatePlaylistService } from './create-playlist.service';

// The ONE "New playlist" sheet for every entry point (CreatePlaylistService.open): phones = a bottom sheet that
// rides above the keyboard (visualViewport → --cp-kb), desktop = a centred dialog. Cover (optional, the shared cover
// picker; none → a random skull) + name (autofocus, Enter = Create), Cancel / ✕ / Escape / backdrop / Back close it
// (NavStack overlay 'dialog'); on phones also a drag down on the grip / header / the sheet at its top
// (ui/sheet-drag.ts; the page behind never scrolls). Styles: src/create-playlist.css (Marrow's purple dialog look, the vibe's accent).
@Component({
  selector: 'div[app-create-playlist]',
  imports: [CoverChooseComponent],
  host: { '(document:keydown.escape)': 'escape()' },
  template: `@if (svc.request(); as r) {
    <div class="cp-root" [class.is-save]="r.from === 'save'">
      <div #backdrop class="cp-backdrop" (click)="close()"></div>
      <form #sheet class="cp-sheet" role="dialog" aria-modal="true" aria-labelledby="cpTitle" (submit)="$event.preventDefault(); submit()" (keydown.escape)="$event.stopPropagation(); close()">
        <span class="cp-grip" aria-hidden="true"></span>
        <header class="cp-head">
          <div>
            <h2 id="cpTitle">New playlist</h2>
            <p class="cp-sub">
              @if (r.songs?.length) {With <b>{{ r.songs!.length === 1 ? r.songs![0].name : r.songs!.length + ' songs' }}</b> in it} @else {A fresh grave for your favourite bones}
            </p>
          </div>
          <button type="button" class="cp-close" (click)="close()" aria-label="Close" title="Close"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
        </header>
        <div class="cp-body">
          <button app-cover-choose class="cp-cover" [(image)]="image" [label]="false"></button>
          <div class="cp-fields">
            <label class="cp-label" for="cpName">Name</label>
            <input id="cpName" class="cp-input" [value]="title()" (input)="title.set($any($event.target).value)" [placeholder]="svc.defaultName()"
                   maxlength="120" autocomplete="off" enterkeyhint="done" spellcheck="false" />
            <p class="cp-hint">{{ image() ? 'Tap the cover to change it.' : 'Tap the cover to pick one. No pick = a random skull.' }}</p>
          </div>
        </div>
        @if (r.from === 'library') {
          <button class="cp-blend" type="button" (click)="startBlend()" [disabled]="blendEntry.busy()"><i class="fa-solid fa-bone" aria-hidden="true"></i> Or start a Bone Blend with friends</button>
        }
        <footer class="cp-foot">
          <button class="cp-btn cp-cancel" type="button" (click)="close()">Cancel</button>
          <button class="cp-btn cp-create" type="submit" [disabled]="svc.busy()">{{ svc.busy() ? 'Creating…' : r.songs?.length ? 'Create and add' : 'Create' }}</button>
        </footer>
      </form>
    </div>
  }`,
})
export class CreatePlaylistComponent implements OnDestroy {
  protected readonly svc = inject(CreatePlaylistService);
  protected readonly blendEntry = inject(BlendEntryService);
  protected readonly title = signal('');
  protected readonly image = signal<string | null>(null);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly zone = inject(NgZone);
  private kbOff: (() => void) | null = null;
  private readonly sheet = viewChild<ElementRef<HTMLElement>>('sheet');
  private readonly backdrop = viewChild<ElementRef<HTMLElement>>('backdrop');

  constructor() {
    // Back (browser / Android / swipe) closes it; the cover picker above it has its own entry
    inject(NavStackService).overlay('dialog', () => !!this.svc.request(), () => this.svc.close());
    effect((onCleanup) => {
      const sheet = this.sheet()?.nativeElement;
      if (!sheet) return;
      onCleanup(attachSheetDrag(this.zone, { sheet, backdrop: this.backdrop()?.nativeElement, handle: '.cp-grip, .cp-head', close: () => this.close() }));
    });
    effect(() => {
      const open = !!this.svc.request();
      untracked(() => {
        if (open) {
          this.title.set('');
          this.image.set(null);
          this.watchKeyboard();
          // focus the name (opens the phone keyboard; the sheet rides above it)
          setTimeout(() => this.host.nativeElement.querySelector<HTMLInputElement>('#cpName')?.focus({ preventScroll: true }), 60);
        } else this.unwatchKeyboard();
      });
    });
  }

  ngOnDestroy(): void {
    this.unwatchKeyboard();
  }

  protected submit(): void {
    void this.svc.create(this.title(), this.image());
  }

  protected close(): void {
    this.svc.close();
  }

  protected escape(): void {
    // the cover picker (on <body>) stops its own Escape; this one closes only the sheet
    if (this.svc.request() && !document.querySelector('app-cover-picker')) this.close();
  }

  protected startBlend(): void {
    this.close();
    this.blendEntry.create();
  }

  /** Browsers that overlay the keyboard (iOS, Chrome with resizes-visual): lift the sheet by the covered part. */
  private watchKeyboard(): void {
    const vv = window.visualViewport;
    if (!vv || this.kbOff) return;
    const root = document.documentElement;
    const update = () => {
      const covered = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop));
      root.style.setProperty('--cp-kb', covered + 'px');
    };
    this.zone.runOutsideAngular(() => {
      vv.addEventListener('resize', update);
      vv.addEventListener('scroll', update);
    });
    update();
    this.kbOff = () => {
      vv.removeEventListener('resize', update);
      vv.removeEventListener('scroll', update);
      root.style.removeProperty('--cp-kb');
    };
  }

  private unwatchKeyboard(): void {
    this.kbOff?.();
    this.kbOff = null;
  }
}
