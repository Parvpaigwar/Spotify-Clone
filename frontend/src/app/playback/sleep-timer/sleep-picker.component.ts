// Sleep timer picker (SleepTimerService.openPicker()): a bottom sheet on phones (grip, drag down to close), a small
// centred dialog on desktop. While a timer runs it shows the countdown ring with +5 / +15 min and Turn off above the
// choices. Back / Escape / the backdrop / ✕ close it (NavStack overlay 'sleep'). Look: src/sleep-timer.css (the
// "New playlist" sheet's purple glass, .cp-* classes reused).
import { Component, DestroyRef, ElementRef, NgZone, ViewEncapsulation, computed, effect, inject, signal, untracked, viewChild } from '@angular/core';
import { NavStackService } from '../../core/nav-stack.service';
import { attachSheetDrag } from '../../ui/sheet-drag';
import { SleepTimerService, describeSleep } from './sleep-timer.service';

@Component({
  selector: 'div[app-sleep-picker]',
  encapsulation: ViewEncapsulation.None,
  host: { '(document:keydown.escape)': 'sleep.pickerOpen() && sleep.closePicker()' },
  template: `@if (sleep.pickerOpen()) {
  <div class="cp-root st-root" role="dialog" aria-modal="true" aria-labelledby="stTitle">
    <div #backdrop class="cp-backdrop" (click)="sleep.closePicker()"></div>
    <div #sheet class="cp-sheet st-sheet">
      <span class="cp-grip st-grip" aria-hidden="true"></span>
      <div class="cp-head st-head">
        <span class="st-moon" aria-hidden="true"><i class="fa-solid fa-moon"></i></span>
        <div>
          <h2 id="stTitle">Sleep timer</h2>
          <p class="cp-sub">{{ sub() }}</p>
        </div>
        <button type="button" class="cp-close" aria-label="Close" title="Close" (click)="sleep.closePicker()"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
      </div>

      @if (sleep.active()) {
        <div class="st-now" [class.is-fading]="sleep.fading()">
          <div class="st-ring" [style.--st-p]="progress()" aria-hidden="true">
            <span>{{ sleep.mode() === 'timer' ? sleep.label() : '' }}@if (sleep.mode() === 'end-of-song') {<i class="fa-solid fa-music"></i>}</span>
          </div>
          <div class="st-now-copy">
            <b>{{ sleep.mode() === 'timer' ? 'Pausing in ' + sleep.label() : 'Pausing after this song' }}</b>
            <small>{{ sleep.mode() === 'timer' ? 'at ' + endsAt() + ' · fades out gently' : 'No next song starts' }}</small>
            <div class="st-now-actions">
              <button type="button" class="st-pill" data-extend="5" (click)="sleep.extend(5)">+5 min</button>
              <button type="button" class="st-pill" data-extend="15" (click)="sleep.extend(15)">+15 min</button>
              <button type="button" class="st-pill st-off" (click)="turnOff()">Turn off</button>
            </div>
          </div>
        </div>
      }

      <div class="st-grid" role="group" aria-label="Stop the music after">
        @for (p of presets; track p.min) {
          <button type="button" class="st-chip" [attr.data-min]="p.min" [class.is-on]="chosen() === p.min" (click)="pick(p.min)">{{ p.label }}</button>
        }
        <button type="button" class="st-chip st-custom-toggle" [class.is-open]="customOpen()" [attr.aria-expanded]="customOpen()" (click)="customOpen.set(!customOpen())"><i class="fa-solid fa-sliders" aria-hidden="true"></i>Custom</button>
        <button type="button" class="st-chip st-wide" data-min="end" [class.is-on]="sleep.mode() === 'end-of-song'" (click)="pickEnd()"><i class="fa-solid fa-music" aria-hidden="true"></i> End of this song</button>
      </div>

      @if (customOpen()) {
        <div class="st-custom">
          <div class="st-step" role="group" aria-label="Hours">
            <button type="button" aria-label="Fewer hours" (click)="bump('h', -1)" [disabled]="hours() <= 0"><i class="fa-solid fa-minus" aria-hidden="true"></i></button>
            <label><input type="number" inputmode="numeric" min="0" max="23" [value]="hours()" (input)="typed('h', $event)" aria-label="Hours" /><span>h</span></label>
            <button type="button" aria-label="More hours" (click)="bump('h', 1)" [disabled]="hours() >= 23"><i class="fa-solid fa-plus" aria-hidden="true"></i></button>
          </div>
          <div class="st-step" role="group" aria-label="Minutes">
            <button type="button" aria-label="Fewer minutes" (click)="bump('m', -5)"><i class="fa-solid fa-minus" aria-hidden="true"></i></button>
            <label><input type="number" inputmode="numeric" min="0" max="59" [value]="minutes()" (input)="typed('m', $event)" aria-label="Minutes" /><span>min</span></label>
            <button type="button" aria-label="More minutes" (click)="bump('m', 5)"><i class="fa-solid fa-plus" aria-hidden="true"></i></button>
          </div>
          <button type="button" class="st-start" [disabled]="!customTotal()" (click)="startCustom()">Start · {{ customTotal() ? describe(customTotal() * 60000) : '0 min' }}</button>
        </div>
      }
    </div>
  </div>
}`,
})
export class SleepPickerComponent {
  protected readonly sleep = inject(SleepTimerService);
  private readonly zone = inject(NgZone);
  private readonly nav = inject(NavStackService).overlay('sleep', () => this.sleep.pickerOpen(), () => this.sleep.closePicker());

  protected readonly presets = [
    { min: 5, label: '5 min' },
    { min: 10, label: '10 min' },
    { min: 15, label: '15 min' },
    { min: 30, label: '30 min' },
    { min: 45, label: '45 min' },
    { min: 60, label: '1 hour' },
    { min: 120, label: '2 hours' },
  ];
  protected readonly describe = describeSleep;
  /** The preset last started from here (highlighted while that timer runs). */
  protected readonly chosen = signal<number | null>(null);
  protected readonly customOpen = signal(false);
  protected readonly hours = signal(0);
  protected readonly minutes = signal(20);
  protected readonly customTotal = computed(() => this.hours() * 60 + this.minutes());

  protected readonly sub = computed(() =>
    this.sleep.active() ? 'Change it, add time, or turn it off.' : 'The music fades out and pauses by itself. Sweet dreams.',
  );
  protected readonly progress = computed(() => {
    if (this.sleep.mode() !== 'timer') return 1;
    const total = this.sleep.totalMs();
    return total ? Math.max(0, Math.min(1, this.sleep.remainingMs() / total)) : 0;
  });
  protected readonly endsAt = computed(() => {
    const d = this.sleep.deadline();
    return d ? new Date(d).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '';
  });

  private readonly sheet = viewChild<ElementRef<HTMLElement>>('sheet');
  private readonly backdrop = viewChild<ElementRef<HTMLElement>>('backdrop');

  constructor() {
    // the highlighted preset follows the timer (off / changed elsewhere → none)
    effect(() => {
      if (this.sleep.mode() !== 'timer') untracked(() => this.chosen.set(null));
    });
    // phones: drag the sheet down to close it (same as the other sheets)
    let detach: (() => void) | null = null;
    effect(() => {
      const sheet = this.sheet()?.nativeElement;
      const backdrop = this.backdrop()?.nativeElement;
      untracked(() => {
        detach?.();
        detach = null;
        if (sheet) detach = attachSheetDrag(this.zone, { sheet, backdrop, handle: '.st-grip, .st-head', close: () => this.sleep.closePicker() });
      });
    });
    inject(DestroyRef).onDestroy(() => detach?.());
  }

  protected pick(min: number): void {
    this.chosen.set(min);
    this.sleep.start(min);
    this.sleep.closePicker();
  }

  protected pickEnd(): void {
    this.chosen.set(null);
    this.sleep.start('end-of-song');
    this.sleep.closePicker();
  }

  protected turnOff(): void {
    this.sleep.cancel();
    this.chosen.set(null);
  }

  protected bump(which: 'h' | 'm', by: number): void {
    if (which === 'h') return this.hours.set(Math.max(0, Math.min(23, this.hours() + by)));
    let m = this.minutes() + by;
    let h = this.hours();
    if (m >= 60) {
      if (h < 23) (h += 1), (m -= 60);
      else m = 55;
    } else if (m < 0) {
      if (h > 0) (h -= 1), (m += 60);
      else m = 0;
    }
    // minus from an odd minute lands on the 5-minute grid
    if (by < 0 && m % 5) m = Math.ceil(m / 5) * 5;
    this.hours.set(h);
    this.minutes.set(m);
  }

  protected typed(which: 'h' | 'm', event: Event): void {
    const n = Math.floor(Number((event.target as HTMLInputElement).value) || 0);
    if (which === 'h') this.hours.set(Math.max(0, Math.min(23, n)));
    else this.minutes.set(Math.max(0, Math.min(59, n)));
  }

  protected startCustom(): void {
    const total = this.customTotal();
    if (!total) return;
    this.chosen.set(null);
    this.sleep.start(total);
    this.sleep.closePicker();
  }
}
