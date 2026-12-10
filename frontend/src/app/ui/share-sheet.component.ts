// Marrow's own share sheet (ShareService.open() when there is no native one: the Android app before the Share
// plugin (APK 1.1.1) and desktop browsers). A bottom sheet on phones (grip, drag down to close), a small centred
// dialog on desktop: the song / playlist (cover, title, subtitle), then big round app buttons (WhatsApp, Telegram, X,
// Facebook, Email, SMS, Instagram, Copy link, More…), then the link itself. Back / Escape / the backdrop / ✕ close it
// (NavStack overlay 'share'). Look: src/share-sheet.css (the "New playlist" sheet's .cp-* glass).
import { Component, DestroyRef, ElementRef, NgZone, ViewEncapsulation, computed, effect, inject, untracked, viewChild } from '@angular/core';
import { NavStackService } from '../core/nav-stack.service';
import { ShareService, ShareTarget } from '../browse/share/share.service';
import { attachSheetDrag } from './sheet-drag';

@Component({
  selector: 'div[app-share-sheet]',
  encapsulation: ViewEncapsulation.None,
  host: { '(document:keydown.escape)': 'share.sheet() && share.closeSheet()' },
  template: `@if (share.sheet(); as r) {
  <div class="cp-root sh-root" role="dialog" aria-modal="true" aria-labelledby="shTitle">
    <div #backdrop class="cp-backdrop" (click)="share.closeSheet()"></div>
    <div #sheet class="cp-sheet sh-sheet">
      <span class="cp-grip sh-grip" aria-hidden="true"></span>
      <div class="cp-head sh-head">
        <span class="sh-cover" aria-hidden="true">
          @if (r.image) {<img [src]="r.image" alt="" />} @else {<i class="fa-solid fa-share-nodes"></i>}
        </span>
        <div class="sh-what">
          <small id="shTitle">{{ r.heading || 'Share' }}</small>
          <b>{{ r.title }}</b>
          @if (r.subtitle) {<span>{{ r.subtitle }}</span>}
        </div>
        <button type="button" class="cp-close" aria-label="Close" title="Close" (click)="share.closeSheet()"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
      </div>

      <div class="sh-apps" role="group" aria-label="Share with">
        @for (t of targets(); track t.id) {
          <button type="button" class="sh-app" [attr.data-target]="t.id" (click)="share.pick(t.id)">
            <span class="sh-icon" aria-hidden="true">
              @switch (t.id) {
                @case ('whatsapp') {<i class="fa-brands fa-whatsapp"></i>}
                @case ('telegram') {<i class="fa-brands fa-telegram"></i>}
                @case ('x') {<svg viewBox="0 0 24 24" width="22" height="22"><path fill="currentColor" d="M18.24 2.25h3.31l-7.23 8.26 8.5 11.24h-6.66l-5.21-6.82-5.97 6.82H1.67l7.73-8.84L1.25 2.25H8.08l4.71 6.23zm-1.16 17.52h1.83L7.08 4.13H5.12z"/></svg>}
                @case ('facebook') {<i class="fa-brands fa-facebook-f"></i>}
                @case ('email') {<i class="fa-solid fa-envelope"></i>}
                @case ('sms') {<i class="fa-solid fa-comment-dots"></i>}
                @case ('instagram') {<i class="fa-brands fa-instagram"></i>}
                @case ('copy') {<i class="fa-solid fa-link"></i>}
                @case ('more') {<i class="fa-solid fa-ellipsis"></i>}
              }
            </span>
            <span class="sh-label">{{ t.label }}</span>
          </button>
        }
      </div>

      <button type="button" class="sh-link" (click)="share.pick('copy')" title="Copy link">
        <span>{{ r.url }}</span><b>Copy</b>
      </button>
    </div>
  </div>
}`,
})
export class ShareSheetComponent {
  protected readonly share = inject(ShareService);
  private readonly zone = inject(NgZone);
  private readonly nav = inject(NavStackService).overlay('share', () => !!this.share.sheet(), () => this.share.closeSheet());

  protected readonly targets = computed<ShareTarget[]>(() => {
    this.share.sheet(); // re-read canMore() each time the sheet opens
    const list: ShareTarget[] = [
      { id: 'whatsapp', label: 'WhatsApp' },
      { id: 'instagram', label: 'Instagram' },
      { id: 'telegram', label: 'Telegram' },
      { id: 'x', label: 'X' },
      { id: 'facebook', label: 'Facebook' },
      { id: 'sms', label: 'Messages' },
      { id: 'email', label: 'Email' },
      { id: 'copy', label: 'Copy link' },
    ];
    if (this.share.canMore()) list.push({ id: 'more', label: 'More…' });
    return list;
  });

  private readonly sheetEl = viewChild<ElementRef<HTMLElement>>('sheet');
  private readonly backdrop = viewChild<ElementRef<HTMLElement>>('backdrop');

  constructor() {
    // phones: drag the sheet down to close it (same as the other sheets)
    let detach: (() => void) | null = null;
    effect(() => {
      const sheet = this.sheetEl()?.nativeElement;
      const backdrop = this.backdrop()?.nativeElement;
      untracked(() => {
        detach?.();
        detach = null;
        if (sheet) detach = attachSheetDrag(this.zone, { sheet, backdrop, handle: '.sh-grip, .sh-head', close: () => this.share.closeSheet() });
      });
    });
    inject(DestroyRef).onDestroy(() => detach?.());
  }
}
