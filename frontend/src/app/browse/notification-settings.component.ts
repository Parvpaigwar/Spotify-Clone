import { Component, computed, inject, signal } from '@angular/core';
import { AccountService } from '../core/account.service';
import { PushService } from '../core/push.service';

// Profile → Settings → "Notifications" (core/push.service.ts): ONE switch, on / off (user decision 2026-12-27: no
// per-kind switches or quiet-hours settings on the profile; the server keeps its defaults for those).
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
    }
  `,
})
export class NotificationSettingsComponent {
  protected readonly account = inject(AccountService);
  protected readonly push = inject(PushService);
  private readonly asking = signal(false);

  /** On = wanted on the server AND (on the phone) allowed by Android. */
  protected readonly on = computed(() => !!this.push.settings()?.enabled && (!this.push.available || this.push.permission() !== 'denied'));

  constructor() {
    if (this.push.available) void this.push.checkPermission();
  }

  protected masterNote(): string {
    if (!this.push.settings()) return this.push.settingsError() ? "Couldn't load your settings" : 'Loading…';
    if (!this.push.available) return 'Songs picked for you, friends and your weekly recap, in the Marrow app on your phone';
    if (this.push.permission() === 'denied') return "Blocked in your phone's settings: Apps → Marrow Music → Notifications";
    return this.push.settings()!.enabled ? 'On: songs picked for you, friends, your weekly recap' : 'Off: Marrow stays quiet';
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


}
