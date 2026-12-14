import { Component, computed, inject, signal } from '@angular/core';
import { AccountService } from '../core/account.service';
import { CATEGORY_ROWS, PushCategory, PushService } from '../core/push.service';

// Profile → Settings → "Notifications" (core/push.service.ts): master switch, one switch per kind, quiet hours.
// Saved per account on the server (me/notifications), so the website shows and edits the same settings (ONE UI);
// there they apply to the Marrow app on the listener's phone. Logged out: nothing (notifications need an account).
@Component({
  selector: 'div[app-notification-settings]',
  host: { style: 'display: contents' },
  template: `
    @if (account.user()) {
      @let s = push.settings();
      <button class="pf-row" type="button" id="notifMaster" role="switch" [attr.aria-checked]="on()" [class.is-on]="on()" [disabled]="!s" (click)="toggleMaster()">
        <span class="pf-row-main"><i class="fa-solid fa-bell" aria-hidden="true"></i><span><b>Notifications</b><small>{{ masterNote() }}</small></span></span>
        <span class="App__switch" aria-hidden="true"><i></i></span>
      </button>
      @if (s && s.enabled) {
        <div class="ntf-group" id="notifCategories" role="group" aria-label="What to be told about">
          @for (c of rows; track c.id) {
            <button class="pf-row ntf-row" type="button" role="switch" [attr.data-cat]="c.id" [attr.aria-checked]="s.categories[c.id]" [class.is-on]="s.categories[c.id]" (click)="toggle(c.id)">
              <span class="pf-row-main"><i [class]="c.icon" aria-hidden="true"></i><span><b>{{ c.label }}</b><small>{{ c.note }}</small></span></span>
              <span class="App__switch" aria-hidden="true"><i></i></span>
            </button>
          }
          <button class="pf-row ntf-row" type="button" role="switch" id="notifQuiet" [attr.aria-checked]="s.quietHours.enabled" [class.is-on]="s.quietHours.enabled" (click)="setQuiet({ enabled: !s.quietHours.enabled })">
            <span class="pf-row-main"><i class="fa-solid fa-moon" aria-hidden="true"></i><span><b>Quiet hours</b><small>Nothing buzzes from {{ s.quietHours.start }} to {{ s.quietHours.end }}; it waits until morning</small></span></span>
            <span class="App__switch" aria-hidden="true"><i></i></span>
          </button>
          @if (s.quietHours.enabled) {
            <div class="pf-row ntf-times" id="notifQuietTimes">
              <label>From <input type="time" id="notifQuietStart" [value]="s.quietHours.start" (change)="setQuiet({ start: $any($event.target).value })" /></label>
              <label>to <input type="time" id="notifQuietEnd" [value]="s.quietHours.end" (change)="setQuiet({ end: $any($event.target).value })" /></label>
            </div>
          }
        </div>
      }
    }
  `,
})
export class NotificationSettingsComponent {
  protected readonly account = inject(AccountService);
  protected readonly push = inject(PushService);
  protected readonly rows = CATEGORY_ROWS;
  private readonly asking = signal(false);

  /** On = wanted on the server AND (on the phone) allowed by Android. */
  protected readonly on = computed(() => !!this.push.settings()?.enabled && (!this.push.available || this.push.permission() !== 'denied'));

  constructor() {
    if (this.push.available) void this.push.checkPermission();
  }

  protected masterNote(): string {
    if (!this.push.settings()) return this.push.settingsError() ? "Couldn't load your settings" : 'Loading…';
    if (!this.push.available) return 'New songs, friends and your weekly recap, in the Marrow app on your phone';
    if (this.push.permission() === 'denied') return "Blocked in your phone's settings: Apps → Marrow Music → Notifications";
    return this.push.settings()!.enabled ? 'New songs from your artists, friends, your weekly recap' : 'Off: Marrow stays quiet';
  }

  protected async toggleMaster(): Promise<void> {
    const s = this.push.settings();
    if (!s || this.asking()) return;
    const next = !this.on();
    if (next && this.push.available && this.push.permission() !== 'granted') {
      this.asking.set(true);
      try {
        if ((await this.push.requestPermission()) !== 'granted') return; // the system said no: nothing to save
      } finally {
        this.asking.set(false);
      }
    }
    await this.push.saveSettings({ enabled: next }).catch(() => {});
  }

  protected toggle(id: PushCategory): void {
    const s = this.push.settings();
    if (s) void this.push.saveSettings({ categories: { ...s.categories, [id]: !s.categories[id] } }).catch(() => {});
  }

  protected setQuiet(patch: Partial<{ enabled: boolean; start: string; end: string }>): void {
    const s = this.push.settings();
    if (!s) return;
    if ((patch.start !== undefined && !/^\d\d:\d\d$/.test(patch.start)) || (patch.end !== undefined && !/^\d\d:\d\d$/.test(patch.end))) return;
    void this.push.saveSettings({ quietHours: { ...s.quietHours, ...patch } }).catch(() => {});
  }
}
