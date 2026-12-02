import { Component, inject, signal } from '@angular/core';
import { APP_ICONS, AppIconService, appIconImage } from '../core/app-icons';

// Profile page → Settings → "App icon": a row that opens a grid of Marrow's icons (the one in use ticked).
// Android app = the launcher icon (switched once Marrow is in the background); website = the browser tab icon.
// Same look in both (one UI rule); only the note under the grid differs. Logic: core/app-icons.ts.
@Component({
  selector: 'div[app-app-icon-picker]',
  host: { class: 'ai-picker', id: 'appIconSetting' },
  template: `
    <button class="pf-row" type="button" id="appIconRow" [attr.aria-expanded]="open()" aria-controls="appIconGrid" (click)="open.set(!open())">
      <span class="pf-row-main">
        <img class="ai-row-icon" [src]="image(icons.chosen())" alt="" width="36" height="36" />
        <span><b>App icon</b><small>{{ icons.native ? 'Pick the icon on your home screen' : 'Pick the icon on your browser tab' }}</small></span>
      </span>
      <i class="fa-solid" [class.fa-chevron-down]="!open()" [class.fa-chevron-up]="open()" aria-hidden="true"></i>
    </button>
    @if (open()) {
      <div class="ai-grid" id="appIconGrid" role="radiogroup" aria-label="App icon">
        @for (icon of list; track icon.id) {
          <button type="button" role="radio" class="ai-tile" [attr.data-icon]="icon.id" [attr.aria-checked]="icon.id === icons.chosen()"
                  [class.is-active]="icon.id === icons.chosen()" (click)="icons.choose(icon.id)">
            <span class="ai-img"><img [src]="image(icon.id)" alt="" width="64" height="64" loading="lazy" />
              @if (icon.id === icons.chosen()) {<i class="fa-solid fa-check ai-tick" aria-hidden="true"></i>}
            </span>
            <span class="ai-label">{{ icon.label }}</span>
          </button>
        }
      </div>
      <p class="pf-note ai-note" id="appIconNote">
        @if (icons.native) {
          @if (icons.pending()) {
            Your new icon arrives when you leave Marrow (after the music stops). Your home screen may take a few seconds to show it.
          } @else {
            Your home screen may take a few seconds to show a new icon. If it disappears from the home screen, add it again from your apps.
          }
        } @else {
          Changes the icon on this browser tab. In the Android app it changes the icon on your home screen.
        }
      </p>
      @if (icons.error()) {<p class="ytm-sub ytm-bad-text" role="alert">{{ icons.error() }}</p>}
    }
  `,
  styles: `
    :host { display: block; box-shadow: 0 -1px 0 rgba(255, 255, 255, 0.05); }
    .ai-row-icon { width: 36px; height: 36px; border-radius: 10px; flex: none; object-fit: cover; }
    .ai-grid {
      display: grid; grid-template-columns: repeat(auto-fill, minmax(84px, 1fr)); gap: 14px;
      padding: 6px 4px 4px;
    }
    .ai-tile {
      display: flex; flex-direction: column; align-items: center; gap: 6px; padding: 8px 4px; border: 0;
      background: transparent; color: inherit; font: inherit; cursor: pointer; border-radius: 12px;
    }
    .ai-tile:hover, .ai-tile:focus-visible { background: rgba(255, 255, 255, 0.06); }
    .ai-img { position: relative; width: 64px; height: 64px; border-radius: 16px; box-shadow: 0 0 0 2px transparent; transition: box-shadow 0.15s; }
    .ai-img img { width: 100%; height: 100%; border-radius: 16px; display: block; object-fit: cover; }
    .ai-tile.is-active .ai-img { box-shadow: 0 0 0 2px var(--panel, #121212), 0 0 0 4px var(--green, #1ed760); }
    .ai-tick {
      position: absolute; right: -6px; bottom: -6px; width: 22px; height: 22px; border-radius: 50%;
      display: grid; place-items: center; font-size: 11px; background: var(--green, #1ed760); color: #000;
    }
    .ai-label { font-size: 12px; opacity: 0.85; text-align: center; }
    .ai-tile.is-active .ai-label { opacity: 1; font-weight: 600; }
    .ai-note { margin: 6px 4px 2px; }
  `,
})
export class AppIconPickerComponent {
  protected readonly icons = inject(AppIconService);
  protected readonly list = APP_ICONS;
  protected readonly open = signal(false);
  protected readonly image = appIconImage;
}
