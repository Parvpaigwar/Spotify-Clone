import { Component, ElementRef, OnDestroy, OnInit, inject, input, model, output, signal } from '@angular/core';
import { SKULLS, coverClassFor, imageFileToCover, randomSkull } from '../core/skulls';
import { NavStackService } from '../core/nav-stack.service';

// Playlist cover picker (Marrow's own dialog, no browser dialogs): upload a picture (cropped to a 400×400 JPEG in
// the browser, core/skulls.ts imageFileToCover) or pick one of the skulls, or roll a random skull. Previews the
// choice; Save emits the chosen cover (a "/theme/..." skull path or a data:image URL), Cancel / Escape / backdrop
// emit `cancel`. The host moves itself to <body> so no sidebar overflow / transform can clip the overlay.
// mode="avatar": the same dialog picks the listener's profile picture (round preview, "Remove" → `remove`,
// optional `hint` under the buttons, e.g. "Log in to keep it on every device").
// mode="icon": the listener's own app icon (browse/app-icon-picker.component.ts): upload only (no skull grid),
// cropped to a 512×512 square, previewed on a launcher-like rounded-square mask; "Remove" when one is set.
@Component({
  selector: 'app-cover-picker',
  host: { class: 'cover-picker', '[class.is-avatar]': "mode() === 'avatar'", '[class.is-icon]': "mode() === 'icon'", '(keydown.escape)': 'escape($event)' },
  template: `
    <div class="cover-picker-backdrop" (click)="cancel.emit()"></div>
    <div class="cover-picker-box" role="dialog" aria-modal="true" aria-labelledby="coverPickerTitle" (click)="$event.stopPropagation()">
      <div class="cover-picker-head">
        @if (mode() === 'icon') {
          <span class="cp-icon-stage" aria-hidden="false">
            <span class="cp-icon-mask">@if (choice()) {<img [src]="choice()" alt="Your app icon picture" />} @else {<i class="fa-regular fa-image" aria-hidden="true"></i>}</span>
            <span class="cp-icon-name">Marrow Music</span>
          </span>
        } @else {
          <span class="cover-picker-preview cover--art" [class]="coverClassFor(choice())"><img [src]="choice()" [alt]="mode() === 'avatar' ? 'Chosen profile picture' : 'Chosen cover'" /></span>
        }
        <div class="cover-picker-intro">
          <h2 id="coverPickerTitle">{{ heading() }}</h2>
          <p>@if (mode() === 'avatar') {Show your face, or wear one of Marrow's skulls.} @else if (mode() === 'icon') {Upload a picture. It is cropped to a square; your home screen rounds the corners.} @else {Dress your playlist in your own picture or one of Marrow's skulls.}</p>
          <div class="cover-picker-actions">
            <label class="ytm-pill cover-picker-upload">
              <i class="fa-solid fa-upload" aria-hidden="true"></i> Upload a picture
              <input type="file" accept="image/*" (change)="upload($event)" />
            </label>
            @if (mode() !== 'icon') {
              <button class="ytm-pill cover-picker-random" type="button" (click)="roll()"><i class="fa-solid fa-dice" aria-hidden="true"></i> Random skull</button>
            }
            @if (mode() !== 'cover' && current()) {
              <button class="ytm-pill cover-picker-remove" type="button" (click)="remove.emit()"><i class="fa-solid fa-trash-can" aria-hidden="true"></i> Remove</button>
            }
          </div>
          @if (hint()) {<p class="cover-picker-hint">{{ hint() }}</p>}
          @if (status()) {<p class="cover-picker-status" [class.is-error]="failed()" role="status">{{ status() }}</p>}
        </div>
      </div>
      @if (mode() !== 'icon') {
      <p class="cover-picker-label">Skull library</p>
      <div class="cover-picker-grid" role="listbox" [attr.aria-label]="mode() === 'avatar' ? 'Skull pictures' : 'Skull covers'">
        @for (s of skulls; track s) {
          <button type="button" role="option" class="cover-picker-skull cover--art" [class]="coverClassFor(s)" [class.is-picked]="choice() === s"
                  [attr.aria-selected]="choice() === s" [attr.aria-label]="name(s)" [title]="name(s)" (click)="pick(s)">
            <img [src]="s" alt="" loading="lazy" />
          </button>
        }
      </div>
      }
      <div class="cover-picker-foot">
        <button class="ytm-pill" type="button" (click)="cancel.emit()">Cancel</button>
        <button class="ytm-pill ytm-pill--primary cover-picker-save" type="button" [disabled]="busy() || !choice()" (click)="save.emit(choice())">Save</button>
      </div>
    </div>
  `,
  styles: `
    .cp-icon-stage {
      flex: none; width: 150px; height: 150px; border-radius: 18px; display: flex; flex-direction: column;
      align-items: center; justify-content: center; gap: 8px;
      background: radial-gradient(circle at 30% 20%, #4b2a6e, #1b0f2b 70%); box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.08);
    }
    .cp-icon-mask {
      width: 84px; height: 84px; border-radius: 26%; overflow: hidden; display: grid; place-items: center;
      background: #0d0714; box-shadow: 0 6px 16px rgba(0, 0, 0, 0.45); font-size: 28px; color: rgba(255, 255, 255, 0.5);
    }
    .cp-icon-mask img { width: 100%; height: 100%; object-fit: cover; display: block; }
    .cp-icon-name { font-size: 12px; color: #fff; text-shadow: 0 1px 2px rgba(0, 0, 0, 0.6); }
  `,
})
export class CoverPickerComponent implements OnInit, OnDestroy {
  /** The cover shown first (the playlist's current one); none → a random skull. */
  readonly current = input<string | null | undefined>(null);
  readonly heading = input('Choose a cover');
  /** 'avatar' = profile picture: round preview + Remove (only when one is set). */
  readonly mode = input<'cover' | 'avatar' | 'icon'>('cover');
  readonly hint = input('');
  readonly remove = output<void>();
  readonly save = output<string>();
  readonly cancel = output<void>();

  protected readonly skulls = SKULLS;
  protected readonly coverClassFor = coverClassFor;
  protected readonly choice = signal('');
  protected readonly busy = signal(false);
  protected readonly status = signal('');
  protected readonly failed = signal(false);
  // A dialog that exists only while open: Back = Cancel
  private readonly navDialog = inject(NavStackService).overlay('dialog', () => true, () => this.cancel.emit());
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  ngOnInit(): void {
    this.choice.set(this.current() || (this.mode() === 'icon' ? '' : randomSkull()));
    document.body.appendChild(this.host.nativeElement);
    setTimeout(() => this.host.nativeElement.querySelector<HTMLElement>('.cover-picker-upload')?.focus());
  }

  ngOnDestroy(): void {
    this.host.nativeElement.remove();
  }

  protected name = (src: string) => (src.split('/').pop() || '').replace(/\.\w+$/, '').replace(/-/g, ' ');

  protected pick(src: string): void {
    this.choice.set(src);
    this.status.set('');
  }

  protected roll(): void {
    this.pick(randomSkull(this.choice()));
  }

  protected async upload(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    this.busy.set(true);
    this.failed.set(false);
    this.status.set('Shrinking it to fit the crypt…');
    try {
      this.choice.set(this.mode() === 'icon' ? await imageFileToCover(file, 512) : await imageFileToCover(file));
      this.status.set('Your picture is ready. Save to use it.');
    } catch (e: any) {
      this.failed.set(true);
      this.status.set(e?.message || "That picture couldn't be used.");
    } finally {
      this.busy.set(false);
    }
  }

  protected escape(event: Event): void {
    event.stopPropagation(); // don't also close the "Save to playlist" pop-over behind it
    this.cancel.emit();
  }
}

// The optional "Choose cover" step in a create-playlist form: a small button showing the chosen cover (or a
// placeholder) that opens the picker. Two-way `image` (null = none chosen → the server rolls a random skull).
@Component({
  selector: 'button[app-cover-choose]',
  host: {
    type: 'button',
    class: 'cover-choose',
    '[class.has-cover]': '!!image()',
    '[attr.aria-label]': "image() ? 'Change the cover' : 'Choose cover (optional)'",
    '[title]': "image() ? 'Change the cover' : 'Choose cover (optional)'",
    '(click)': 'openPicker($event)',
  },
  imports: [CoverPickerComponent],
  template: `
    <span class="cover-choose-thumb cover--art" [class]="image() ? coverClassFor(image()!) : ''">
      @if (image()) {<img [src]="image()" alt="" />} @else {<i class="fa-regular fa-image" aria-hidden="true"></i>}
    </span>
    @if (label()) {<span class="cover-choose-label">{{ image() ? 'Cover chosen' : 'Choose cover' }}</span>}
    @if (open()) {<app-cover-picker [current]="image()" heading="Cover for your new playlist" (save)="chosen($event)" (cancel)="open.set(false)" />}
  `,
})
export class CoverChooseComponent {
  readonly image = model<string | null>(null);
  readonly label = input(true);
  protected readonly open = signal(false);
  protected readonly coverClassFor = coverClassFor;

  protected openPicker(event: Event): void {
    event.preventDefault();
    event.stopPropagation(); // the "Save to playlist" pop-over closes on outside clicks
    this.open.set(true);
  }

  protected chosen(src: string): void {
    this.image.set(src);
    this.open.set(false);
  }
}
