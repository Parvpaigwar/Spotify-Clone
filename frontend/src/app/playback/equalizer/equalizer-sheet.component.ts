// The Equalizer sheet (EqualizerService.open()): phones = a full-height bottom sheet, desktop = a centred dialog.
// Sections top to bottom (2026-12-10 layout): the big master switch, Presets (built-in + the listener's own, save /
// delete), Bands (5 / 10 / 12 vertical sliders over a response curve), Bass & effects (bass boost / 3D surround /
// volume boost), Limiter (with fine-tuning), 8D sound (switch, orbit picture, presets, movement, speed / width /
// room; 2026-12-31), Left & right balance (a level per ear + one balance slider + "Test
// left / right"; works with the equalizer off), Auto-apply, Backup. A footer keeps "Reset all" and the "Saved ✓" /
// Save button in reach. CSS: src/equalizer.css.
// Smooth: every slider drag runs outside Angular (pointer events, one rAF per frame), moves only transforms (CSS var
// --p) and changes the sound directly (EqualizerService.preview); the settings signal is written once at the end.
import { Component, ElementRef, NgZone, computed, effect, inject, signal, untracked, viewChild } from '@angular/core';
import { EqualizerService } from './equalizer.service';
import { BAL_MAX, BAND_COUNTS, BalanceSettings, E8Shape, E8_SPEED_MAX, E8_SPEED_MIN, EqSettings, LimiterSettings, MAX_DB, MIN_DB, balanceEven, e8Pos, fmtDb, fmtHz, panOf, withPan } from './eq-model';

interface SliderDef {
  key: string;
  min: number;
  max: number;
  step: number;
}

const LIMITER_ROWS: { k: keyof LimiterSettings; label: string; min: number; max: number; step: number; unit: string }[] = [
  { k: 'threshold', label: 'Threshold', min: -30, max: 0, step: 0.5, unit: 'dB' },
  { k: 'ratio', label: 'Ratio', min: 1, max: 20, step: 0.5, unit: ':1' },
  { k: 'attack', label: 'Attack', min: 0, max: 200, step: 1, unit: 'ms' },
  { k: 'release', label: 'Release', min: 10, max: 1000, step: 10, unit: 'ms' },
  { k: 'postGain', label: 'Post gain', min: -12, max: 12, step: 0.5, unit: 'dB' },
];

/** 8D sliders. Speed is shown as "seconds per turn" but the slider runs slow → fast (value = SPEED_SUM − seconds). */
const SPEED_SUM = E8_SPEED_MIN + E8_SPEED_MAX;
const E8_ROWS = [
  { key: 'e8:pace', label: 'Speed', min: E8_SPEED_MIN, max: E8_SPEED_MAX, step: 0.5 },
  { key: 'e8:depth', label: 'Width', min: 0, max: 100, step: 1 },
  { key: 'e8:room', label: 'Room', min: 0, max: 100, step: 1 },
];

@Component({
  selector: 'div[app-equalizer-sheet]',
  host: { '(document:keydown.escape)': 'eq.isOpen() && eq.close()' },
  template: `
@if (eq.isOpen()) {
<div class="eq-root" role="dialog" aria-modal="true" aria-labelledby="eqTitle">
  <div class="eq-backdrop" aria-hidden="true" (click)="eq.close()"></div>
  <section class="eq-sheet" [class.is-off]="!s().on" #sheet>
    <span class="eq-grip" aria-hidden="true"></span>
    <header class="eq-head">
      <span class="eq-logo" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span>
      <div class="eq-titles">
        <h2 id="eqTitle">Equalizer</h2>
        <p class="eq-sub" id="eqStatus">{{ status() }}</p>
      </div>
      <button type="button" class="eq-close" aria-label="Close" title="Close" (click)="eq.close()"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
    </header>

    <div class="eq-scroll">
      <!-- master switch: the one obvious on / off -->
      <section class="eq-card eq-master" [class.is-on]="s().on">
        <button type="button" class="eq-master-row" (click)="toggle('on')" tabindex="-1" aria-hidden="true">
          <span class="eq-master-text"><b>{{ s().on ? 'Equalizer is on' : 'Equalizer is off' }}</b>
            <small>{{ s().on ? 'Your bands and effects shape every song' : 'Songs play as recorded. Switch on to tune them.' }}</small></span>
        </button>
        <button type="button" class="eq-switch eq-switch--big" id="eqMaster" role="switch" [class.is-on]="s().on" [attr.aria-checked]="s().on" aria-label="Equalizer on" (click)="toggle('on')"><i></i><span class="eq-switch-word" aria-hidden="true">{{ s().on ? 'ON' : 'OFF' }}</span></button>
      </section>

      @if (eq.unavailable()) {
        <p class="eq-note" id="eqNote"><i class="fa-solid fa-circle-info" aria-hidden="true"></i>
          The video player can't be tuned. Your sound settings work on every song in the Marrow app and on previews here.</p>
      }

      <!-- presets -->
      <section class="eq-card eq-presets">
        <div class="eq-card-head">
          <h3><i class="fa-solid fa-wand-magic-sparkles" aria-hidden="true"></i> Presets</h3>
          <button type="button" class="eq-text-btn" id="eqSaveOpen" (click)="startNaming()"><i class="fa-solid fa-bookmark" aria-hidden="true"></i> Save current</button>
        </div>
        @if (naming()) {
          <form class="eq-name" (submit)="saveName($event)">
            <input #nameInput id="eqPresetName" type="text" maxlength="32" placeholder="Name your mix, e.g. Night bus" [value]="nameDraft()" (input)="nameDraft.set($any($event.target).value)" aria-label="Preset name" />
            <button type="submit" class="eq-pill eq-pill--accent" [disabled]="!nameDraft().trim()">Save</button>
            <button type="button" class="eq-pill" (click)="naming.set(false)">Cancel</button>
          </form>
        }
        <div class="eq-chips" role="listbox" aria-label="Presets">
          @for (p of s().custom; track p.id) {
            <span class="eq-chip-wrap">
              <button type="button" role="option" class="eq-chip is-mine" [class.is-active]="s().preset === p.id" [attr.aria-selected]="s().preset === p.id" [attr.data-preset]="p.id" (click)="eq.applyPreset(p.id)">
                <i class="fa-solid fa-bone" aria-hidden="true"></i>{{ p.name }}</button>
              @if (s().preset === p.id) {
                <button type="button" class="eq-chip-x" [attr.aria-label]="'Delete ' + p.name" title="Delete" (click)="eq.deleteCustom(p.id)"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
              }
            </span>
          }
          @for (p of eq.presets; track p.id) {
            <button type="button" role="option" class="eq-chip" [class.is-active]="s().preset === p.id" [attr.aria-selected]="s().preset === p.id" [attr.data-preset]="p.id" (click)="eq.applyPreset(p.id)">{{ p.name }}</button>
          }
          @if (s().preset === 'custom') {<span class="eq-chip is-active is-ghost" aria-hidden="true">Custom</span>}
        </div>
      </section>

      <!-- bands -->
      <section class="eq-card eq-bands-card" [class.is-dim]="!s().eqOn">
        <div class="eq-card-head">
          <h3><i class="fa-solid fa-sliders" aria-hidden="true"></i> Bands</h3>
          <div class="eq-seg" role="radiogroup" aria-label="Number of bands" title="How many sliders">
            @for (n of counts; track n) {
              <button type="button" role="radio" [class.is-on]="s().bands === n" [attr.aria-checked]="s().bands === n" [attr.data-bands]="n" (click)="eq.setBands(n)">{{ n }}</button>
            }
          </div>
          <button type="button" class="eq-icon-btn" id="eqReset" aria-label="Reset bands to flat" title="Flat (all 0)" (click)="eq.reset()"><i class="fa-solid fa-rotate-left" aria-hidden="true"></i></button>
          <button type="button" class="eq-switch" id="eqBandsOn" role="switch" [class.is-on]="s().eqOn" [attr.aria-checked]="s().eqOn" aria-label="Bands on" (click)="toggle('eqOn')"><i></i></button>
        </div>
        <div class="eq-bands" [style.--n]="s().bands" [attr.data-n]="s().bands">
          <div class="eq-grid" aria-hidden="true"><span>+12</span><span>0</span><span>−12</span></div>
          <svg class="eq-curve" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
            <path class="eq-curve-fill" [attr.d]="curve().fill" />
            <path class="eq-curve-line" [attr.d]="curve().line" />
          </svg>
          @for (hz of eq.freqs(); track $index; let i = $index) {
            <div class="eq-band">
              <output class="eq-db" [attr.data-out]="'band:' + i">{{ db(s().gains[i]) }}</output>
              <div class="eq-slider is-v" role="slider" tabindex="0" [attr.data-key]="'band:' + i" [attr.aria-label]="hzLabel(hz) + ' Hz'"
                [attr.aria-valuemin]="minDb" [attr.aria-valuemax]="maxDb" [attr.aria-valuenow]="s().gains[i]" [attr.aria-valuetext]="db(s().gains[i]) + ' dB'"
                [style.--p]="pos(s().gains[i], minDb, maxDb)" (keydown)="key($event)">
                <span class="eq-rail"></span>
                <span class="eq-fill eq-fill--up"></span><span class="eq-fill eq-fill--down"></span>
                <span class="eq-thumb-run"><span class="eq-thumb"></span></span>
              </div>
              <span class="eq-hz">{{ hzLabel(hz) }}</span>
            </div>
          }
        </div>
      </section>

      <div class="eq-pair">
        <!-- effects -->
        <section class="eq-card eq-fx">
          <h3 class="eq-card-title"><i class="fa-solid fa-drum" aria-hidden="true"></i> Bass &amp; effects</h3>
          @for (fx of effects; track fx.key) {
            <div class="eq-fx-row" [class.is-dim]="!fxOn(fx.key)" [attr.data-fx]="fx.key">
              <div class="eq-fx-head">
                <span class="eq-fx-icon" aria-hidden="true"><i [class]="fx.icon"></i></span>
                <div class="eq-fx-text"><b>{{ fx.label }}</b><small>{{ fx.hint }}</small></div>
                <output class="eq-fx-val" [attr.data-out]="fx.key">{{ fxText(fx.key, fxVal(fx.key)) }}</output>
                <button type="button" class="eq-switch" role="switch" [attr.id]="'eqFx-' + fx.key" [class.is-on]="fxOn(fx.key)" [attr.aria-checked]="fxOn(fx.key)" [attr.aria-label]="fx.label + ' on'" (click)="toggle(fx.on)"><i></i></button>
              </div>
              <div class="eq-slider is-h" role="slider" tabindex="0" [attr.data-key]="fx.key" [attr.aria-label]="fx.label"
                aria-valuemin="0" aria-valuemax="100" [attr.aria-valuenow]="fxVal(fx.key)" [style.--p]="fxVal(fx.key) / 100" (keydown)="key($event)">
                <span class="eq-rail"></span><span class="eq-fill eq-fill--h"></span>
                <span class="eq-thumb-run"><span class="eq-thumb"></span></span>
              </div>
            </div>
          }
        </section>

        <!-- limiter -->
        <section class="eq-card eq-limiter" [class.is-dim]="!s().limiter.on">
          <div class="eq-fx-head">
            <span class="eq-fx-icon" aria-hidden="true"><i class="fa-solid fa-wave-square"></i></span>
            <div class="eq-fx-text"><b>Limiter</b><small>Stops crackle when you push it loud</small></div>
            <button type="button" class="eq-switch" id="eqLimiterOn" role="switch" [class.is-on]="s().limiter.on" [attr.aria-checked]="s().limiter.on" aria-label="Limiter on" (click)="toggleLimiter()"><i></i></button>
          </div>
          <button type="button" class="eq-text-btn eq-tune" [attr.aria-expanded]="tuneOpen()" (click)="tuneOpen.set(!tuneOpen())">
            Fine-tune (for experts) <i class="fa-solid fa-chevron-down" [class.is-up]="tuneOpen()" aria-hidden="true"></i></button>
          @if (tuneOpen()) {
            <div class="eq-tune-rows">
              @for (r of limiterRows; track r.k) {
                <div class="eq-tune-row">
                  <span>{{ r.label }}</span>
                  <output [attr.data-out]="'lim:' + r.k">{{ limText(r.k, s().limiter[r.k]) }}</output>
                  <div class="eq-slider is-h is-small" role="slider" tabindex="0" [attr.data-key]="'lim:' + r.k" [attr.aria-label]="r.label"
                    [attr.aria-valuemin]="r.min" [attr.aria-valuemax]="r.max" [attr.aria-valuenow]="s().limiter[r.k]"
                    [style.--p]="pos(+s().limiter[r.k], r.min, r.max)" (keydown)="key($event)">
                    <span class="eq-rail"></span><span class="eq-fill eq-fill--h"></span>
                    <span class="eq-thumb-run"><span class="eq-thumb"></span></span>
                  </div>
                </div>
              }
            </div>
          }
        </section>
      </div>

      <!-- 8D: the song circles around your head -->
      <section class="eq-card eq-8d" id="eq8d" [class.is-on]="s().e8.on && s().on">
        <div class="eq-fx-head">
          <span class="eq-fx-icon eq-8d-badge" aria-hidden="true">8D</span>
          <div class="eq-fx-text"><b>8D sound</b><small>The song circles around your head · best with headphones</small></div>
          <button type="button" class="eq-switch" id="eq8dOn" role="switch" [class.is-on]="s().e8.on" [attr.aria-checked]="s().e8.on" aria-label="8D sound on" (click)="eq.setE8({ on: !s().e8.on })"><i></i></button>
        </div>
        <div class="eq-8d-body">
          <div class="eq-orbit" aria-hidden="true" [attr.data-shape]="s().e8.shape">
            <svg class="eq-orbit-path" viewBox="-50 -50 100 100"><path [attr.d]="orbitPath()" /></svg>
            <span class="eq-orbit-head"><i class="fa-solid fa-skull"></i></span>
            <span class="eq-orbit-ear is-l">L</span><span class="eq-orbit-ear is-r">R</span>
            <span class="eq-orbit-dot" #orbitDot><i class="fa-solid fa-music"></i></span>
          </div>
          <div class="eq-8d-controls">
            <div class="eq-chips eq-8d-presets" role="listbox" aria-label="8D presets">
              @for (p of eq.e8Presets; track p.id) {
                <button type="button" role="option" class="eq-chip" [class.is-active]="s().e8.on && e8Preset() === p.id" [attr.aria-selected]="s().e8.on && e8Preset() === p.id" [attr.data-e8preset]="p.id" (click)="eq.applyE8Preset(p.id)">{{ p.name }}</button>
              }
            </div>
            <div class="eq-seg eq-8d-shape" role="radiogroup" aria-label="Movement">
              @for (sh of e8Shapes; track sh.id) {
                <button type="button" role="radio" [class.is-on]="s().e8.shape === sh.id" [attr.aria-checked]="s().e8.shape === sh.id" [attr.data-e8shape]="sh.id" (click)="eq.setE8({ shape: sh.id, on: true })">{{ sh.label }}</button>
              }
            </div>
            @for (r of e8Rows; track r.key) {
              <div class="eq-tune-row eq-8d-row">
                <span>{{ r.label }}</span>
                <output [attr.data-out]="r.key">{{ text(r.key, value(r.key)) }}</output>
                <div class="eq-slider is-h is-small" role="slider" tabindex="0" [attr.data-key]="r.key" [attr.aria-label]="r.label"
                  [attr.aria-valuemin]="r.min" [attr.aria-valuemax]="r.max" [attr.aria-valuenow]="value(r.key)" [attr.aria-valuetext]="text(r.key, value(r.key))"
                  [style.--p]="pos(value(r.key), r.min, r.max)" (keydown)="key($event)">
                  <span class="eq-rail"></span><span class="eq-fill eq-fill--h"></span>
                  <span class="eq-thumb-run"><span class="eq-thumb"></span></span>
                </div>
              </div>
            }
          </div>
        </div>
      </section>

      <!-- left / right balance -->
      <section class="eq-card eq-balance" id="eqBalance" [class.is-even]="even()">
        <div class="eq-card-head">
          <h3><i class="fa-solid fa-headphones-simple" aria-hidden="true"></i> Left &amp; right balance</h3>
          <button type="button" class="eq-text-btn" id="eqBalReset" [disabled]="even()" (click)="eq.resetBalance()"><i class="fa-solid fa-rotate-left" aria-hidden="true"></i> Even</button>
        </div>
        <p class="eq-hint">One earbud quieter? Turn that side up or the other side down. Works even with the equalizer off.</p>
        <div class="eq-ears">
          @for (ear of ears; track ear.side) {
            <div class="eq-ear" [attr.data-ear]="ear.side">
              <div class="eq-ear-head">
                <span class="eq-ear-badge" aria-hidden="true" [style.--lv]="earLevel(ear.side) / balMax">{{ ear.short }}</span>
                <b>{{ ear.label }}</b>
                <output class="eq-ear-val" [attr.data-out]="'bal:' + ear.side">{{ earLevel(ear.side) }}%</output>
              </div>
              <div class="eq-slider is-v is-level" role="slider" tabindex="0" [attr.data-key]="'bal:' + ear.side" [attr.aria-label]="ear.label + ' ear volume'"
                aria-valuemin="0" [attr.aria-valuemax]="balMax" [attr.aria-valuenow]="earLevel(ear.side)" [attr.aria-valuetext]="earLevel(ear.side) + ' percent'"
                [style.--p]="pos(earLevel(ear.side), 0, balMax)" (keydown)="key($event)">
                <span class="eq-rail"></span><span class="eq-fill eq-fill--v"></span>
                <span class="eq-mark" aria-hidden="true"><em>100%</em></span>
                <span class="eq-thumb-run"><span class="eq-thumb"></span></span>
              </div>
              <button type="button" class="eq-pill eq-test" [attr.id]="ear.side === 'left' ? 'eqTestLeft' : 'eqTestRight'" [class.is-playing]="eq.testing() === ear.side" (click)="eq.testEar(ear.side)">
                <i class="fa-solid" [class.fa-play]="eq.testing() !== ear.side" [class.fa-volume-high]="eq.testing() === ear.side" aria-hidden="true"></i>
                {{ eq.testing() === ear.side ? 'Playing…' : 'Test ' + ear.label.toLowerCase() }}</button>
            </div>
          }
        </div>
        <div class="eq-pan">
          <div class="eq-pan-head"><span>Balance</span><output id="eqPanText" data-out="bal:pan">{{ panText(pan()) }}</output></div>
          <div class="eq-pan-row">
            <span class="eq-pan-end" aria-hidden="true">L</span>
            <div class="eq-slider is-h is-pan" role="slider" tabindex="0" data-key="bal:pan" aria-label="Balance between left and right"
              aria-valuemin="-100" aria-valuemax="100" [attr.aria-valuenow]="pan()" [attr.aria-valuetext]="panText(pan())"
              [style.--p]="pos(pan(), -100, 100)" (keydown)="key($event)">
              <span class="eq-rail"></span><span class="eq-fill eq-fill--from-mid"></span><span class="eq-centre" aria-hidden="true"></span>
              <span class="eq-thumb-run"><span class="eq-thumb"></span></span>
            </div>
            <span class="eq-pan-end" aria-hidden="true">R</span>
          </div>
        </div>
      </section>

      <div class="eq-pair">
        <!-- auto-apply -->
        <section class="eq-card eq-auto">
          <div class="eq-fx-head">
            <span class="eq-fx-icon" aria-hidden="true"><i class="fa-solid fa-plug"></i></span>
            <div class="eq-fx-text"><b>Auto-apply</b><small>Switch presets when headphones or a speaker connect</small></div>
            <button type="button" class="eq-switch" id="eqAutoOn" role="switch" [class.is-on]="s().auto.on" [attr.aria-checked]="s().auto.on" aria-label="Auto-apply on" (click)="setAuto({ on: !s().auto.on })"><i></i></button>
          </div>
          @if (s().auto.on) {
            <label class="eq-select"><span>Headphones / speaker</span>
              <select (change)="setAuto({ external: $any($event.target).value })">
                <option value="" [selected]="!s().auto.external">Keep as is</option>
                @for (p of allPresets(); track p.id) {<option [value]="p.id" [selected]="s().auto.external === p.id">{{ p.name }}</option>}
              </select></label>
            <label class="eq-select"><span>Phone speaker</span>
              <select (change)="setAuto({ builtin: $any($event.target).value })">
                <option value="" [selected]="!s().auto.builtin">Keep as is</option>
                @for (p of allPresets(); track p.id) {<option [value]="p.id" [selected]="s().auto.builtin === p.id">{{ p.name }}</option>}
              </select></label>
          }
        </section>

        <!-- backup -->
        <section class="eq-card eq-backup">
          <div class="eq-fx-head">
            <span class="eq-fx-icon" aria-hidden="true"><i class="fa-solid fa-box-archive"></i></span>
            <div class="eq-fx-text"><b>Backup &amp; restore</b><small>Your presets also follow your account</small></div>
          </div>
          <div class="eq-backup-btns">
            <button type="button" class="eq-pill" id="eqExport" (click)="exportBackup()"><i class="fa-solid fa-download" aria-hidden="true"></i> Back up</button>
            <button type="button" class="eq-pill" id="eqImport" (click)="file.click()"><i class="fa-solid fa-upload" aria-hidden="true"></i> Restore</button>
            <input #file type="file" accept="application/json,.json" hidden (change)="importBackup($event)" />
          </div>
          @if (backupMsg()) {<p class="eq-small" role="status">{{ backupMsg() }}</p>}
        </section>
      </div>
    </div>

    <footer class="eq-foot">
      <button type="button" class="eq-pill" id="eqResetAll" [class.is-confirm]="confirmReset()" (click)="resetAll()">
        <i class="fa-solid fa-rotate-left" aria-hidden="true"></i> {{ confirmReset() ? 'Tap again to reset everything' : 'Reset all' }}</button>
      <button type="button" class="eq-pill eq-save" id="eqSave" [attr.data-state]="eq.saveState()" [disabled]="eq.saveState() !== 'saving'" (click)="eq.saveNow()" aria-live="polite">
        @switch (eq.saveState()) {
          @case ('saving') { <i class="fa-solid fa-floppy-disk" aria-hidden="true"></i> Saving… }
          @case ('device') { <i class="fa-solid fa-check" aria-hidden="true"></i> Saved on this device }
          @default { <i class="fa-solid fa-check" aria-hidden="true"></i> Saved }
        }
      </button>
    </footer>
  </section>
</div>
}`,
})
export class EqualizerSheetComponent {
  protected readonly eq = inject(EqualizerService);
  private readonly zone = inject(NgZone);
  protected readonly s = this.eq.settings;
  protected readonly counts = BAND_COUNTS;
  protected readonly minDb = MIN_DB;
  protected readonly maxDb = MAX_DB;
  protected readonly limiterRows = LIMITER_ROWS;
  protected readonly naming = signal(false);
  protected readonly nameDraft = signal('');
  protected readonly tuneOpen = signal(false);
  protected readonly backupMsg = signal('');
  private readonly sheet = viewChild<ElementRef<HTMLElement>>('sheet');
  private readonly nameInput = viewChild<ElementRef<HTMLInputElement>>('nameInput');

  protected readonly balMax = BAL_MAX;
  protected readonly ears = [
    { side: 'left', label: 'Left', short: 'L' },
    { side: 'right', label: 'Right', short: 'R' },
  ] as const;
  protected readonly even = computed(() => balanceEven(this.s().balance));
  protected readonly pan = computed(() => panOf(this.s().balance));
  protected readonly confirmReset = signal(false);
  private confirmTimer: any = null;

  protected readonly effects = [
    { key: 'bass', on: 'bassOn', label: 'Bass boost', hint: 'Deeper low end', icon: 'fa-solid fa-drum' },
    { key: 'virt', on: 'virtOn', label: '3D surround', hint: 'Wider stereo sound', icon: 'fa-solid fa-headphones' },
    { key: 'boost', on: 'boostOn', label: 'Volume boost', hint: 'Louder, for noisy places', icon: 'fa-solid fa-volume-high' },
  ] as const;

  protected readonly e8Rows = E8_ROWS;
  protected readonly e8Shapes: { id: E8Shape; label: string }[] = [
    { id: 'circle', label: 'Circle' },
    { id: 'swing', label: 'Side to side' },
    { id: 'eight', label: 'Figure eight' },
  ];
  protected readonly e8Preset = computed(() => (this.s(), this.eq.e8PresetId()));
  protected readonly orbitPath = computed(() => orbitPath(this.s().e8.shape));
  private readonly orbitDot = viewChild<ElementRef<HTMLElement>>('orbitDot');

  protected readonly status = computed(() => {
    const s = this.s();
    const bal = balanceEven(s.balance) ? '' : ' · balance set';
    if (!s.on) return `Off · songs play untouched${bal}`;
    if (this.eq.unavailable()) return 'On · waiting for a song it can tune';
    const name = s.preset === 'custom' ? 'Custom' : this.eq.presetName(s.preset) || 'Custom';
    const e8 = s.e8.on ? ' · 8D' : '';
    return this.eq.live() ? `On · ${name}${e8}${bal}` : `On · ${name}${e8} · starts with the music`;
  });

  protected readonly allPresets = computed(() => [...this.s().custom.map((p) => ({ id: p.id, name: p.name })), ...this.eq.presets.map((p) => ({ id: p.id, name: p.name }))]);

  protected readonly curve = computed(() => curvePaths(this.s().gains));

  constructor() {
    // drags: one set of listeners on the sheet (outside Angular), installed whenever the sheet appears
    effect((onCleanup) => {
      const el = this.sheet()?.nativeElement;
      if (!el) return;
      onCleanup(this.zone.runOutsideAngular(() => this.installDrag(el)));
    });
    // the orbit picture: the dot follows the sound's real position (the graph's turn), or a preview while not routed.
    // rAF outside Angular, transform / opacity only, only while the sheet shows it.
    effect((onCleanup) => {
      const dot = this.orbitDot()?.nativeElement;
      if (!dot) return;
      onCleanup(this.zone.runOutsideAngular(() => this.animateOrbit(dot)));
    });
    effect(() => {
      const input = this.nameInput()?.nativeElement;
      if (input) queueMicrotask(() => input.focus());
    });
  }

  // ---------- formatting ----------
  protected db = (v: number) => fmtDb(v ?? 0);
  protected hzLabel = fmtHz;
  protected pos = (v: number, min: number, max: number) => ((v - min) / (max - min)).toFixed(4);
  protected fxOn(key: string): boolean {
    const s = this.s();
    return key === 'bass' ? s.bassOn : key === 'virt' ? s.virtOn : s.boostOn;
  }
  protected fxVal(key: string): number {
    return (this.s() as any)[key] as number;
  }
  protected fxText(key: string, v: number): string {
    return key === 'boost' ? `+${((v / 100) * 12).toFixed(1)} dB` : `${Math.round(v)}%`;
  }
  protected limText(k: keyof LimiterSettings, v: unknown): string {
    const r = LIMITER_ROWS.find((x) => x.k === k)!;
    const n = Number(v);
    return k === 'ratio' ? `${n.toFixed(1)}:1` : `${r.unit === 'dB' ? fmtDb(n) : Math.round(n)} ${r.unit}`;
  }

  protected earLevel(side: 'left' | 'right'): number {
    return this.s().balance[side];
  }
  protected panText(p: number): string {
    if (p === 0) return 'Even';
    if (p <= -100) return 'Left only';
    if (p >= 100) return 'Right only';
    return p < 0 ? `Left louder` : `Right louder`;
  }
  protected resetAll(): void {
    clearTimeout(this.confirmTimer);
    if (!this.confirmReset()) {
      this.confirmReset.set(true);
      this.confirmTimer = setTimeout(() => this.confirmReset.set(false), 3500);
      return;
    }
    this.confirmReset.set(false);
    this.eq.resetAll();
  }

  // ---------- switches ----------
  protected toggle(key: 'on' | 'eqOn' | 'bassOn' | 'virtOn' | 'boostOn'): void {
    const s = this.s();
    const v = !s[key];
    this.eq.update({ [key]: v, ...(key !== 'on' && v ? { on: true } : {}) } as Partial<EqSettings>);
  }
  protected toggleLimiter(): void {
    const s = this.s();
    this.eq.update({ limiter: { ...s.limiter, on: !s.limiter.on } });
  }
  protected setAuto(patch: Partial<EqSettings['auto']>): void {
    this.eq.update({ auto: { ...this.s().auto, ...patch } });
  }

  // ---------- presets ----------
  protected startNaming(): void {
    const s = this.s();
    const mine = s.custom.find((p) => p.id === s.preset);
    this.nameDraft.set(mine?.name || '');
    this.naming.set(true);
  }
  protected saveName(e: Event): void {
    e.preventDefault();
    if (this.eq.saveCustom(this.nameDraft())) this.naming.set(false);
  }

  // ---------- backup ----------
  protected async exportBackup(): Promise<void> {
    const text = this.eq.backupText();
    const name = `marrow-equalizer-${new Date().toISOString().slice(0, 10)}.json`;
    try {
      const file = new File([text], name, { type: 'application/json' });
      const nav: any = navigator;
      if (nav.canShare?.({ files: [file] }) && matchMedia('(pointer: coarse)').matches) {
        await nav.share({ files: [file], title: 'Marrow equalizer presets' });
        return this.backupMsg.set('Backup shared.');
      }
    } catch (e: any) {
      if (e?.name === 'AbortError') return;
    }
    try {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
      a.download = name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      this.backupMsg.set(`Saved ${name}.`);
    } catch {
      await navigator.clipboard?.writeText(text).catch(() => {});
      this.backupMsg.set('Backup copied to the clipboard.');
    }
  }
  protected async importBackup(e: Event): Promise<void> {
    const input = e.target as HTMLInputElement;
    const f = input.files?.[0];
    input.value = '';
    if (!f) return;
    try {
      const n = this.eq.restore(await f.text());
      this.backupMsg.set(n ? `Restored ${n} preset${n === 1 ? '' : 's'}.` : 'Restored your settings.');
    } catch (err: any) {
      this.backupMsg.set(err?.message || 'Could not read that file.');
    }
  }

  // ---------- sliders ----------
  private def(el: HTMLElement): SliderDef | null {
    const key = el.dataset['key'] || '';
    if (key.startsWith('band:')) return { key, min: MIN_DB, max: MAX_DB, step: 0.5 };
    if (key === 'bass' || key === 'virt' || key === 'boost') return { key, min: 0, max: 100, step: 1 };
    if (key === 'bal:left' || key === 'bal:right') return { key, min: 0, max: BAL_MAX, step: 1 };
    if (key === 'bal:pan') return { key, min: -100, max: 100, step: 1 };
    const e = E8_ROWS.find((x) => x.key === key);
    if (e) return { key, min: e.min, max: e.max, step: e.step };
    const r = LIMITER_ROWS.find((x) => `lim:${x.k}` === key);
    return r ? { key, min: r.min, max: r.max, step: r.step } : null;
  }

  protected value(key: string): number {
    const s = this.s();
    if (key === 'e8:pace') return SPEED_SUM - s.e8.speed;
    if (key === 'e8:depth' || key === 'e8:room') return s.e8[key.slice(3) as 'depth' | 'room'];
    if (key.startsWith('band:')) return s.gains[+key.slice(5)] ?? 0;
    if (key === 'bal:pan') return panOf(s.balance);
    if (key.startsWith('bal:')) return s.balance[key.slice(4) as 'left' | 'right'];
    if (key.startsWith('lim:')) return Number(s.limiter[key.slice(4) as keyof LimiterSettings]);
    return (s as any)[key];
  }

  /** The settings patch for one slider value (turning on what it belongs to). */
  private patch(key: string, v: number): Partial<EqSettings> {
    const s = this.s();
    if (key.startsWith('band:')) {
      const gains = s.gains.slice();
      gains[+key.slice(5)] = v;
      return { gains, preset: 'custom', eqOn: true, on: true };
    }
    // balance never switches the equalizer on (it works by itself)
    if (key === 'bal:pan') return { balance: withPan(s.balance, v) };
    if (key.startsWith('bal:')) return { balance: { ...s.balance, [key.slice(4)]: v } };
    if (key.startsWith('lim:')) return { limiter: { ...s.limiter, [key.slice(4)]: v, on: true }, on: true };
    if (key === 'e8:pace') return { e8: { ...s.e8, speed: SPEED_SUM - v, on: true }, on: true };
    if (key.startsWith('e8:')) return { e8: { ...s.e8, [key.slice(3)]: v, on: true }, on: true };
    const on = key === 'bass' ? 'bassOn' : key === 'virt' ? 'virtOn' : 'boostOn';
    return { [key]: v, [on]: true, on: true } as Partial<EqSettings>;
  }

  protected text(key: string, v: number): string {
    if (key.startsWith('band:')) return fmtDb(v);
    if (key === 'e8:pace') return `${+(SPEED_SUM - v).toFixed(1)} s a turn`;
    if (key === 'e8:depth') return `${v}%`;
    if (key === 'e8:room') return v === 0 ? 'Dry' : `${v}%`;
    if (key === 'bal:pan') return this.panText(v);
    if (key.startsWith('bal:')) return `${v}%`;
    if (key.startsWith('lim:')) return this.limText(key.slice(4) as keyof LimiterSettings, v);
    return this.fxText(key, v);
  }

  protected key(e: KeyboardEvent): void {
    const el = e.currentTarget as HTMLElement;
    const d = this.def(el);
    if (!d) return;
    const big = (d.max - d.min) / 10;
    const delta = ({ ArrowUp: d.step, ArrowRight: d.step, ArrowDown: -d.step, ArrowLeft: -d.step, PageUp: big, PageDown: -big } as Record<string, number>)[e.key];
    let v = this.value(d.key);
    if (delta !== undefined) v += delta;
    else if (e.key === 'Home') v = d.min;
    else if (e.key === 'End') v = d.max;
    else if (e.key === '0' && d.key.startsWith('band:')) v = 0;
    else if (e.key === '0' && d.key === 'bal:pan') v = 0;
    else return;
    e.preventDefault();
    v = Math.min(d.max, Math.max(d.min, Math.round(v / d.step) * d.step));
    this.eq.update(this.patch(d.key, v));
  }

  private animateOrbit(dot: HTMLElement): () => void {
    let raf = 0;
    const start = performance.now();
    const frame = () => {
      raf = requestAnimationFrame(frame);
      const e8 = untracked(() => this.s().e8);
      // the real turn when 8D is in the sound path; else a preview at the set speed (starts in front)
      const live = this.eq.e8Phase();
      const p = !e8.on ? 0 : live ?? ((performance.now() - start) / 1000 / e8.speed) % 1;
      const { x, y } = e8Pos(e8.shape, p * 2 * Math.PI);
      // y = in front (up on screen) … behind (down); behind = a little smaller and dimmer
      dot.style.transform = `translate(${(x * 38).toFixed(2)}cqw, ${(-y * 38).toFixed(2)}cqw) scale(${(0.85 + 0.15 * (y + 1) / 2).toFixed(3)})`;
      dot.style.opacity = (0.6 + 0.4 * (y + 1) / 2).toFixed(3);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }

  /** Pointer drags on any .eq-slider inside the sheet. Returns the cleanup.
   *  Vertical (band) sliders take the touch at once (touch-action: none). Horizontal ones allow vertical scrolling
   *  (touch-action: pan-y): they change only after a sideways move or a tap, and a scroll that takes the touch
   *  (pointercancel) puts the old value back. */
  private installDrag(root: HTMLElement): () => void {
    let active: { el: HTMLElement; d: SliderDef; rect: DOMRect; v: number; v0: number; id: number; raf: number; x0: number; y0: number; started: boolean } | null = null;
    const lastTaps = new WeakMap<HTMLElement, number>();
    const valueAt = (x: number, y: number) => {
      const { el, d, rect } = active!;
      const vertical = el.classList.contains('is-v');
      const p = vertical ? 1 - (y - rect.top) / rect.height : (x - rect.left) / rect.width;
      const raw = d.min + Math.min(1, Math.max(0, p)) * (d.max - d.min);
      return Math.min(d.max, Math.max(d.min, Math.round(raw / d.step) * d.step));
    };
    const paint = () => {
      if (!active) return;
      active.raf = 0;
      const { el, d, v } = active;
      el.style.setProperty('--p', ((v - d.min) / (d.max - d.min)).toFixed(4));
      el.setAttribute('aria-valuenow', String(v));
      const out = root.querySelector<HTMLElement>(`[data-out="${d.key}"]`);
      // write into Angular's own text node (replacing it would detach the binding: later changes wouldn't show)
      const txt = out?.firstChild;
      if (txt && txt.nodeType === Node.TEXT_NODE) txt.nodeValue = this.text(d.key, v);
      else if (out) out.textContent = this.text(d.key, v);
      const patch = this.patch(d.key, v);
      if (patch.balance) paintBalance(root, patch.balance, d.key, (k, x) => this.text(k, x));
      if (patch.gains) {
        const paths = curvePaths(patch.gains);
        root.querySelector('.eq-curve-line')?.setAttribute('d', paths.line);
        root.querySelector('.eq-curve-fill')?.setAttribute('d', paths.fill);
      }
      this.eq.preview(patch);
    };
    const down = (e: PointerEvent) => {
      const el = (e.target as HTMLElement).closest?.('.eq-slider') as HTMLElement | null;
      if (!el || !root.contains(el) || e.button > 0) return;
      const d = this.def(el);
      if (!d) return;
      const vertical = el.classList.contains('is-v');
      if (vertical) e.preventDefault();
      el.setPointerCapture?.(e.pointerId);
      const v0 = this.value(d.key);
      active = { el, d, rect: el.getBoundingClientRect(), v: v0, v0, id: e.pointerId, raf: 0, x0: e.clientX, y0: e.clientY, started: vertical || e.pointerType === 'mouse' };
      if (!active.started) return;
      el.classList.add('is-dragging');
      // double tap / double click on a band = back to 0 dB (an ear = 100 %, the balance = even)
      const now = performance.now();
      const home = d.key.startsWith('band:') || d.key === 'bal:pan' ? 0 : d.key.startsWith('bal:') ? 100 : null;
      if (home !== null && now - (lastTaps.get(el) || 0) < 320) {
        active.v = home;
        lastTaps.delete(el);
      } else {
        lastTaps.set(el, now);
        active.v = valueAt(e.clientX, e.clientY);
      }
      paint();
    };
    const move = (e: PointerEvent) => {
      if (!active || e.pointerId !== active.id) return;
      if (!active.started) {
        if (Math.abs(e.clientX - active.x0) < 6) return;
        active.started = true;
        active.el.classList.add('is-dragging');
      }
      const v = valueAt(e.clientX, e.clientY);
      if (v === active.v) return;
      active.v = v;
      if (!active.raf) active.raf = requestAnimationFrame(paint);
    };
    const end = (e: PointerEvent, cancelled: boolean) => {
      if (!active || e.pointerId !== active.id) return;
      const a = active;
      if (a.raf) cancelAnimationFrame(a.raf);
      a.el.classList.remove('is-dragging');
      active = null;
      if (cancelled && !a.el.classList.contains('is-v')) {
        // a scroll took the touch: back to the old value
        if (a.started) {
          a.v = a.v0;
          active = a;
          paint();
          active = null;
        }
        return;
      }
      if (!a.started) {
        // a tap on a horizontal slider: jump there
        active = a;
        a.v = valueAt(e.clientX, e.clientY);
        active = null;
      }
      this.zone.run(() => this.eq.update(this.patch(a.d.key, a.v)));
    };
    const up = (e: PointerEvent) => end(e, false);
    const cancel = (e: PointerEvent) => end(e, true);
    root.addEventListener('pointerdown', down);
    root.addEventListener('pointermove', move);
    root.addEventListener('pointerup', up);
    root.addEventListener('pointercancel', cancel);
    return () => {
      root.removeEventListener('pointerdown', down);
      root.removeEventListener('pointermove', move);
      root.removeEventListener('pointerup', up);
      root.removeEventListener('pointercancel', cancel);
    };
  }
}

/** While dragging one balance control, move the other two with it (ears ↔ the balance slider). */
function paintBalance(root: HTMLElement, b: BalanceSettings, dragging: string, text: (key: string, v: number) => string): void {
  const vals: Record<string, [number, number, number]> = {
    'bal:left': [b.left, 0, BAL_MAX],
    'bal:right': [b.right, 0, BAL_MAX],
    'bal:pan': [panOf(b), -100, 100],
  };
  for (const [key, [v, min, max]] of Object.entries(vals)) {
    if (key === dragging) continue;
    const el = root.querySelector<HTMLElement>(`.eq-slider[data-key="${key}"]`);
    el?.style.setProperty('--p', ((v - min) / (max - min)).toFixed(4));
    el?.setAttribute('aria-valuenow', String(v));
    const out = root.querySelector<HTMLElement>(`[data-out="${key}"]`);
    const txt = out?.firstChild;
    if (txt && txt.nodeType === Node.TEXT_NODE) txt.nodeValue = text(key, v);
  }
}

/** The path the 8D sound takes, for the orbit picture (viewBox −50…50; front = up). */
function orbitPath(shape: E8Shape): string {
  const pts: string[] = [];
  for (let i = 0; i <= 96; i++) {
    const { x, y } = e8Pos(shape, (i / 96) * 2 * Math.PI);
    pts.push(`${(x * 38).toFixed(1)},${(-y * 38).toFixed(1)}`);
  }
  return `M${pts.join(' L')}`;
}

/** Smooth response curve through the band values (viewBox 0..100; x = band columns, y = +12 top … −12 bottom). */
function curvePaths(gains: number[]): { line: string; fill: string } {
  const n = gains.length;
  const pts = gains.map((g, i) => [((i + 0.5) / n) * 100, 50 - (g / MAX_DB) * 46] as [number, number]);
  const all: [number, number][] = [[0, pts[0][1]], ...pts, [100, pts[n - 1][1]]];
  let d = `M${all[0][0]},${all[0][1].toFixed(2)}`;
  for (let i = 0; i < all.length - 1; i++) {
    const p0 = all[Math.max(0, i - 1)], p1 = all[i], p2 = all[i + 1], p3 = all[Math.min(all.length - 1, i + 2)];
    const c1x = p1[0] + (p2[0] - p0[0]) / 6, c1y = p1[1] + (p2[1] - p0[1]) / 6;
    const c2x = p2[0] - (p3[0] - p1[0]) / 6, c2y = p2[1] - (p3[1] - p1[1]) / 6;
    d += ` C${c1x.toFixed(2)},${c1y.toFixed(2)} ${c2x.toFixed(2)},${c2y.toFixed(2)} ${p2[0].toFixed(2)},${p2[1].toFixed(2)}`;
  }
  return { line: d, fill: `${d} L100,50 L0,50 Z` };
}

