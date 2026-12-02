import { Component, ElementRef, OnDestroy, OnInit, computed, inject, input, output, signal } from '@angular/core';
import { APP_ICONS, AppIconService, CUSTOM, PinResult, appIconImage } from '../core/app-icons';
import { AccountService } from '../core/account.service';
import { NavStackService } from '../core/nav-stack.service';
import { CoverPickerComponent } from './cover-picker.component';

// Profile page → Settings → "App icon": a row that opens a grid of Marrow's icons + "Your picture".
// Tapping a tile only SELECTS it (tick on the selection, "Current" on the icon in use); nothing changes until Save.
// Closing the grid / leaving the page drops the selection and a picture that wasn't saved.
//  - Website: Save = the browser tab icon (a built-in one, or the uploaded picture).
//  - Android app: Save on a built-in icon asks first ("Marrow will close for a moment"), then the launcher icon is
//    switched at once and Marrow restarts (AppIconService.switchNow). Save on "Your picture" uploads it and asks the
//    launcher to pin a home-screen shortcut with it (the real launcher icon can't be an uploaded picture).
// Same look in both (one UI rule); only the notes differ. Logic: core/app-icons.ts.

/** Android: "Marrow will close for a moment to change its icon" sheet. Moves itself to <body> (like the cover
 *  picker) so no transformed ancestor clips the fixed overlay. Back / Escape / backdrop = Cancel. */
@Component({
  selector: 'app-icon-confirm',
  host: { class: 'ai-confirm', '(keydown.escape)': 'cancel.emit()' },
  template: `
    <div class="ai-sheet-backdrop" (click)="cancel.emit()"></div>
    <div class="ai-sheet" role="dialog" aria-modal="true" aria-labelledby="appIconConfirmTitle" id="appIconConfirm">
      <img class="ai-sheet-icon" [src]="icon()" alt="" width="56" height="56" />
      <h3 id="appIconConfirmTitle">Change the app icon?</h3>
      <p>Marrow will close for a moment to change its icon@if (playing()) {, and the music will pause}. It opens again by itself.</p>
      <div class="ai-sheet-buttons">
        <button class="ytm-pill" type="button" (click)="cancel.emit()">Cancel</button>
        <button class="ytm-pill ytm-pill--primary" type="button" id="appIconConfirmGo" (click)="go.emit()">Change icon</button>
      </div>
    </div>
  `,
  styles: `
    .ai-sheet-backdrop { position: fixed; inset: 0; z-index: 60; background: rgba(0, 0, 0, 0.55); }
    .ai-sheet {
      position: fixed; z-index: 61; left: 50%; bottom: max(16px, env(safe-area-inset-bottom)); transform: translateX(-50%);
      width: min(420px, calc(100vw - 24px)); box-sizing: border-box; padding: 20px; border-radius: 18px;
      background: #1c1326; color: #fff; box-shadow: 0 18px 50px rgba(0, 0, 0, 0.6); text-align: center;
    }
    .ai-sheet-icon { width: 56px; height: 56px; border-radius: 14px; }
    .ai-sheet h3 { margin: 10px 0 6px; font-size: 18px; }
    .ai-sheet p { margin: 0 0 16px; opacity: 0.8; font-size: 14px; line-height: 1.4; }
    .ai-sheet-buttons { display: flex; gap: 10px; justify-content: center; }
  `,
})
export class AppIconConfirmComponent implements OnInit, OnDestroy {
  readonly icon = input('');
  readonly playing = input(false);
  readonly go = output<void>();
  readonly cancel = output<void>();
  private readonly navDialog = inject(NavStackService).overlay('dialog', () => true, () => this.cancel.emit());
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  ngOnInit(): void {
    document.body.appendChild(this.host.nativeElement);
    setTimeout(() => this.host.nativeElement.querySelector<HTMLElement>('#appIconConfirmGo')?.focus());
  }

  ngOnDestroy(): void {
    this.host.nativeElement.remove();
  }
}

@Component({
  selector: 'div[app-app-icon-picker]',
  host: { class: 'ai-picker', id: 'appIconSetting' },
  imports: [CoverPickerComponent, AppIconConfirmComponent],
  template: `
    <button class="pf-row" type="button" id="appIconRow" [attr.aria-expanded]="open()" aria-controls="appIconGrid" (click)="toggle()">
      <span class="pf-row-main">
        <img class="ai-row-icon" [src]="tileImage(icons.chosen())" alt="" width="36" height="36" />
        <span><b>App icon</b><small>{{ icons.native ? 'Pick the icon on your home screen' : 'Pick the icon on your browser tab' }}</small></span>
      </span>
      <i class="fa-solid" [class.fa-chevron-down]="!open()" [class.fa-chevron-up]="open()" aria-hidden="true"></i>
    </button>
    @if (open()) {
      <div class="ai-grid" id="appIconGrid" role="radiogroup" aria-label="App icon">
        @for (icon of list; track icon.id) {
          <button type="button" role="radio" class="ai-tile" [attr.data-icon]="icon.id" [attr.aria-checked]="icon.id === selected()"
                  [class.is-active]="icon.id === selected()" (click)="select(icon.id)">
            <span class="ai-img"><img [src]="image(icon.id)" alt="" width="64" height="64" loading="lazy" />
              @if (icon.id === selected()) {<i class="fa-solid fa-check ai-tick" aria-hidden="true"></i>}
            </span>
            <span class="ai-label">{{ icon.label }}</span>
            @if (icon.id === icons.chosen()) {<span class="ai-current">Current</span>}
          </button>
        }
        <button type="button" role="radio" class="ai-tile ai-tile--custom" data-icon="custom" [attr.aria-checked]="selected() === 'custom'"
                [class.is-active]="selected() === 'custom'" (click)="selectCustom()">
          <span class="ai-img">
            @if (customImage(); as src) {<img [src]="src" alt="" width="64" height="64" />} @else {<span class="ai-plus"><i class="fa-solid fa-plus" aria-hidden="true"></i></span>}
            @if (selected() === 'custom') {<i class="fa-solid fa-check ai-tick" aria-hidden="true"></i>}
          </span>
          <span class="ai-label">Your picture</span>
          @if (!icons.native && icons.chosen() === 'custom' && !draft()) {<span class="ai-current">Current</span>}
        </button>
      </div>
      <div class="ai-actions">
        <button class="ytm-pill ytm-pill--primary" type="button" id="appIconSave" [disabled]="!dirty() || busy()" (click)="save()">
          {{ busy() ? 'Saving…' : saveLabel() }}
        </button>
        @if (selected() === 'custom' && customImage()) {
          <button class="ytm-pill" type="button" id="appIconChangePicture" [disabled]="busy()" (click)="pickerOpen.set(true)">Change picture</button>
        }
        @if (icons.custom() && !draft()) {
          <button class="ytm-pill" type="button" id="appIconRemovePicture" [disabled]="busy()" (click)="removeCustom()">Remove your picture</button>
        }
      </div>
      <p class="pf-note ai-note" id="appIconNote">
        @if (message()) {
          {{ message() }}
        } @else if (selected() === 'custom') {
          @if (icons.native) {
            Your launcher will ask to add Marrow with your picture to the home screen.
          } @else {
            Your picture becomes the icon on this browser tab.
          }
        } @else if (icons.native) {
          @if (icons.pending()) {
            Your new icon arrives when you leave Marrow (after the music stops). Your home screen may take a few seconds to show it.
          } @else {
            Marrow closes for a moment to change its icon. Your home screen may take a few seconds to show it; if it disappears, add it again from your apps.
          }
        } @else {
          Changes the icon on this browser tab. In the Android app it changes the icon on your home screen.
        }
      </p>
      @if (icons.error() || error()) {<p class="ytm-sub ytm-bad-text" role="alert">{{ error() || icons.error() }}</p>}
    }
    @if (confirming(); as id) {
      <app-icon-confirm [icon]="image(id)" [playing]="playing()" (go)="confirmSwitch()" (cancel)="confirming.set(null)" />
    }
    @if (pickerOpen()) {
      <app-cover-picker mode="icon" heading="Your picture as the app icon" [current]="customImage()"
                        [hint]="account.user() ? '' : 'Log in to use your own picture.'"
                        (save)="pictureChosen($event)" (remove)="removeFromPicker()" (cancel)="pickerOpen.set(false)" />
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
    .ai-plus {
      width: 100%; height: 100%; border-radius: 16px; display: grid; place-items: center; font-size: 20px;
      border: 2px dashed rgba(255, 255, 255, 0.25); box-sizing: border-box; color: rgba(255, 255, 255, 0.7);
    }
    .ai-tile.is-active .ai-img { box-shadow: 0 0 0 2px var(--panel, #121212), 0 0 0 4px var(--green, #1ed760); }
    .ai-tick {
      position: absolute; right: -6px; bottom: -6px; width: 22px; height: 22px; border-radius: 50%;
      display: grid; place-items: center; font-size: 11px; background: var(--green, #1ed760); color: #000;
    }
    .ai-label { font-size: 12px; opacity: 0.85; text-align: center; }
    .ai-tile.is-active .ai-label { opacity: 1; font-weight: 600; }
    .ai-current { font-size: 10px; text-transform: uppercase; letter-spacing: 0.06em; opacity: 0.6; margin-top: -4px; }
    .ai-actions { display: flex; flex-wrap: wrap; gap: 8px; margin: 10px 4px 0; }
    .ai-note { margin: 8px 4px 2px; }
  `,
})
export class AppIconPickerComponent {
  protected readonly icons = inject(AppIconService);
  protected readonly account = inject(AccountService);
  protected readonly list = APP_ICONS;
  protected readonly open = signal(false);
  protected readonly image = appIconImage;
  /** The tile picked in the grid (not applied until Save). */
  protected readonly selected = signal<string>('default');
  /** A new picture chosen in the cover picker, not uploaded yet (data URL). */
  protected readonly draft = signal<string | null>(null);
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly message = signal<string | null>(null);
  /** Android: the built-in icon waiting for "Change icon" in the confirm sheet. */
  protected readonly confirming = signal<string | null>(null);
  protected readonly pickerOpen = signal(false);
  protected readonly playing = signal(false);

  protected readonly customImage = computed(() => this.draft() ?? this.icons.custom());
  /** Something to save: another tile than the one in use, or a new picture. On Android "Your picture" can be
   *  saved again (pins the shortcut again, e.g. after it was removed from the home screen). */
  protected readonly dirty = computed(() => {
    const sel = this.selected();
    if (sel === CUSTOM) return !!this.draft() || (!!this.icons.custom() && (this.icons.native || this.icons.chosen() !== CUSTOM));
    return sel !== this.icons.chosen();
  });
  protected readonly saveLabel = computed(() => (this.selected() === CUSTOM && this.icons.native ? 'Add to home screen' : 'Apply icon'));

  protected tileImage(id: string): string {
    if (id === CUSTOM) return this.icons.custom() || appIconImage('default');
    return appIconImage(id);
  }

  protected toggle(): void {
    const next = !this.open();
    this.reset();
    this.open.set(next);
  }

  /** Drop the selection and any picture that wasn't saved. */
  private reset(): void {
    this.selected.set(this.icons.chosen());
    this.draft.set(null);
    this.error.set(null);
    this.message.set(null);
    this.confirming.set(null);
  }

  protected select(id: string): void {
    this.selected.set(id);
    this.error.set(null);
    this.message.set(null);
  }

  protected selectCustom(): void {
    this.message.set(null);
    this.error.set(null);
    if (!this.account.user()) {
      this.error.set('Log in to use your own picture as the app icon.');
      return;
    }
    if (!this.customImage()) {
      this.pickerOpen.set(true); // nothing to show yet: pick a picture first
      return;
    }
    this.selected.set(CUSTOM);
  }

  protected pictureChosen(src: string): void {
    this.pickerOpen.set(false);
    if (!src || src === this.icons.custom()) {
      if (src) this.selected.set(CUSTOM);
      return;
    }
    this.draft.set(src);
    this.selected.set(CUSTOM);
  }

  protected async save(): Promise<void> {
    const id = this.selected();
    this.error.set(null);
    this.message.set(null);
    if (id !== CUSTOM) {
      if (this.icons.native) {
        this.playing.set(this.icons.musicPlaying());
        this.confirming.set(id); // asks first: the app closes for a moment
        return;
      }
      await this.icons.choose(id);
      this.selected.set(this.icons.chosen());
      return;
    }
    this.busy.set(true);
    try {
      let url = this.icons.custom();
      if (this.draft()) {
        url = await this.icons.uploadCustom(this.draft());
        this.draft.set(null);
      }
      if (!url) return;
      if (this.icons.native) {
        const r: PinResult = await this.icons.pinCustom(url);
        this.message.set(
          r === 'requested' ? 'Your launcher will ask to add Marrow with your picture to the home screen.'
          : r === 'updated' ? 'Your picture on the home screen was updated.'
          : r === 'unsupported' ? "Your launcher can't add custom icons; pick one of the skull icons instead."
          : "The shortcut couldn't be added. Try again.",
        );
      } else {
        await this.icons.choose(CUSTOM);
      }
    } catch (e: any) {
      this.error.set(e?.code === 'PAYLOAD_TOO_LARGE' ? 'That picture is too big (400 KB at most).' : e?.message || "The picture couldn't be saved.");
    } finally {
      this.busy.set(false);
    }
  }

  protected async confirmSwitch(): Promise<void> {
    const id = this.confirming();
    this.confirming.set(null);
    if (id) await this.icons.switchNow(id);
  }

  protected removeFromPicker(): void {
    this.pickerOpen.set(false);
    if (this.draft() && this.draft() !== this.icons.custom()) {
      this.draft.set(null); // only the unsaved picture goes
      this.selected.set(this.icons.chosen());
      return;
    }
    void this.removeCustom();
  }

  protected async removeCustom(): Promise<void> {
    this.busy.set(true);
    this.error.set(null);
    this.message.set(null);
    try {
      await this.icons.removeCustom();
      this.draft.set(null);
      this.selected.set(this.icons.chosen() === CUSTOM ? 'default' : this.icons.chosen());
      if (this.icons.native) this.message.set('Your picture was removed. A shortcut with it on your home screen no longer opens Marrow.');
    } catch (e: any) {
      this.error.set(e?.message || "The picture couldn't be removed.");
    } finally {
      this.busy.set(false);
    }
  }
}
