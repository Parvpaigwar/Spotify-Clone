import { Component, computed, inject } from '@angular/core';
import { DomSanitizer, SafeHtml } from '@angular/platform-browser';
import { MOODS, MoodsService, ORDER } from './moods.service';
import { DEFS, VEHICLES } from './vehicles.service';

// "Your style": the listener picks the ride (vehicle) and the colours (mood) once, or "Automatic" (default: every
// song picks its own vibe). Saved in PreferencesService `style` (synced per user). Shown on the Settings page;
// the gear menu links to it.
const ACCENT: Record<string, string> = { drive: '#ff4fa3', party: '#c6ff3d', moonlit: '#b07cff', rain: '#3ee0d0', hellfire: '#ff5a1f' };

@Component({
  selector: 'div[app-style-picker]',
  host: { class: 'mw-style', id: 'styleSetting' },
  template: `
    <div class="mw-style-head">
      <div class="mw-style-preview" [style.--mw-accent]="accent(current().mood)" aria-hidden="true">
        <span class="mw-style-ride" [innerHTML]="art(current().vehicle)"></span>
      </div>
      <div>
        <p class="mw-style-now">{{ label() }}</p>
        <p class="ytm-sub">{{ auto() ? 'Every song brings its own ride and colours.' : 'Every song rides with your style. Click the ride pill in Now Playing to switch it.' }}</p>
      </div>
    </div>
    <div class="ytm-modes mw-style-auto" role="radiogroup" aria-label="Style">
      <button role="radio" [attr.aria-checked]="auto()" [class.is-active]="auto()" data-style="auto" (click)="moods.setStyle(null)">Automatic</button>
      <button role="radio" [attr.aria-checked]="!auto()" [class.is-active]="!auto()" data-style="fixed" (click)="fix()">My style</button>
    </div>
    <p class="mw-style-label">Ride</p>
    <div class="mw-style-grid" role="radiogroup" aria-label="Ride">
      @for (v of order; track v) {
        <button class="mw-style-option" role="radio" [attr.data-vehicle]="v" [attr.aria-checked]="!auto() && current().vehicle === v" [class.is-active]="!auto() && current().vehicle === v" (click)="pickVehicle(v)">
          <span class="mw-style-ride" [innerHTML]="art(v)" aria-hidden="true"></span>
          <span>{{ vehicles[v].name }}</span>
        </button>
      }
    </div>
    <p class="mw-style-label">Colours</p>
    <div class="mw-style-grid" role="radiogroup" aria-label="Colours">
      @for (m of order; track m) {
        <button class="mw-style-option mw-style-mood" role="radio" [attr.data-mood]="m" [attr.aria-checked]="!auto() && current().mood === m" [class.is-active]="!auto() && current().mood === m" [style.--mw-accent]="accent(m)" (click)="pickMood(m)">
          <span class="mw-style-swatch" aria-hidden="true"><i [class]="moodsInfo[m].icon"></i></span>
          <span>{{ moodsInfo[m].label }}</span>
        </button>
      }
    </div>
  `,
})
export class StylePickerComponent {
  protected readonly moods = inject(MoodsService);
  private readonly sanitizer = inject(DomSanitizer);
  protected readonly order = ORDER;
  protected readonly vehicles = VEHICLES;
  protected readonly moodsInfo = MOODS;

  protected readonly auto = computed(() => !this.moods.style());
  /** What shows in the preview: the saved style, else what's on screen now. */
  protected readonly current = computed(() => {
    const style = this.moods.style();
    if (style) return style;
    this.moods.pill(); // re-read when the song's vibe changes
    const mood = document.body.dataset['mood'] && MOODS[document.body.dataset['mood']] ? document.body.dataset['mood'] : 'drive';
    return { vehicle: mood, mood };
  });
  protected readonly label = computed(() => {
    const { vehicle, mood } = this.current();
    return this.auto() ? 'Automatic' : `${VEHICLES[vehicle].name} · ${MOODS[mood].label}`;
  });

  // The vehicle drawings are Marrow's own constant SVG (vehicles.service.ts), safe to insert as-is.
  private readonly cache = new Map<string, SafeHtml>();
  protected art(vehicle: string): SafeHtml {
    const colour = this.accent(this.current().mood);
    const key = `${vehicle}|${colour}`;
    if (!this.cache.has(key))
      this.cache.set(
        key,
        this.sanitizer.bypassSecurityTrustHtml(
          `<svg viewBox="-10 -14 76 56" overflow="visible">${DEFS}${VEHICLES[vehicle].svg(colour)}</svg>`,
        ),
      );
    return this.cache.get(key);
  }
  protected accent = (mood: string) => ACCENT[mood] || '#a45bff';

  protected fix(): void {
    if (!this.auto()) return;
    this.moods.setStyle(this.current());
  }
  protected pickVehicle(vehicle: string): void {
    this.moods.setStyle({ vehicle, mood: this.current().mood });
  }
  protected pickMood(mood: string): void {
    this.moods.setStyle({ vehicle: this.current().vehicle, mood });
  }
}
