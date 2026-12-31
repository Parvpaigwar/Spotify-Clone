import { Component, computed, inject } from '@angular/core';
import { coverClassFor } from '../core/skulls';
import { ViewService } from '../browse/view.service';
import { initialOf, memberColor } from '../browse/blend/blend.service';
import { JamService } from './jam.service';
import { AppLinksService } from '../core/app-links.service';

// While in a Jam: a small pill above the player bar (members' faces + "Jam · N"), tap = the Jam page. Hidden while
// the Jam page is open. Rendered once in app.html; it also creates JamService at startup (an open Jam is found
// again after a reload) and reads a `/listen/jam/<token>` invite link from the address (website) or from Android
// (app links: core/app-links.service.ts).
@Component({
  selector: 'div[app-jam-banner]',
  host: { class: 'jam-banner-host' },
  styles: [`
    :host { position: fixed; right: 16px; bottom: calc(var(--player-h, 88px) + 12px); z-index: 14; pointer-events: none; }
    @media (max-width: 768px) { :host { right: 10px; bottom: calc(var(--m-player-h, 76px) + env(safe-area-inset-bottom, 0px) + 10px); } }
    button { pointer-events: auto; display: inline-flex; align-items: center; gap: 8px; padding: 6px 14px 6px 6px; border: 0; border-radius: 999px;
      background: linear-gradient(135deg, #3b2370, #1c1230); color: #f1ebff; font: 600 13px/1 inherit; cursor: pointer;
      box-shadow: 0 6px 20px rgba(0,0,0,.45), inset 0 0 0 1px rgba(201,184,255,.25); }
    button:hover { filter: brightness(1.15); }
    .faces { display: inline-flex; }
    .faces .bb-face { --bb-size: 26px; }
    .faces .bb-face + .bb-face { margin-left: -8px; }
    .dot { width: 8px; height: 8px; border-radius: 50%; background: #1ed760; }
  `],
  template: `
    @if (jam.jam(); as j) {
      @if (!onPage()) {
        <button type="button" id="jamBanner" (click)="open()" [attr.aria-label]="'Jam with ' + j.members.length + ' listeners: open'">
          <span class="faces">
            @for (m of j.members.slice(0, 3); track m.username) {
              <span class="bb-face" [class.bb-face--pic]="!!m.avatar" [style.--bb-face]="memberColor(m)">
                @if (m.avatar) {<span class="bb-face-pic" [class]="coverClassFor(m.avatar)"><img [src]="m.avatar" alt="" /></span>} @else {{{ initialOf(m) }}}
              </span>
            }
          </span>
          <span class="dot" aria-hidden="true"></span> Jam · {{ j.members.length }}
        </button>
      }
    }
  `,
})
export class JamBannerComponent {
  protected readonly jam = inject(JamService);
  private readonly views = inject(ViewService);
  protected readonly initialOf = initialOf;
  protected readonly memberColor = memberColor;
  protected readonly coverClassFor = coverClassFor;
  protected readonly onPage = computed(() => this.views.current()?.kind === 'jam');

  constructor() {
    this.jam.startLinks();
    inject(AppLinksService).start();
  }

  protected open(): void {
    const j = this.jam.jam();
    if (j) this.views.open({ kind: 'jam', id: j.token, title: 'Jam' });
  }
}
