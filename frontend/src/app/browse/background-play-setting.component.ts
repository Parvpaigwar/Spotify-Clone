import { Component, computed, inject } from '@angular/core';
import { BackgroundPlayService } from '../playback/background-play.service';

// Profile → Settings, Android app only: "Play after a long pause" (playback/background-play.service.ts). Some phones
// put Marrow to sleep while the music is paused, and then the earbuds' / notification's Play waits until Marrow is
// opened. New APKs: the state + Android's own one-tap dialog; APK 1.3.0 / 1.3.1: opens Marrow's App info page.
@Component({
  selector: 'div[app-background-play-setting]',
  host: { style: 'display: contents' },
  template: `
    @if (bg.available) {
      <button class="pf-row" type="button" id="backgroundPlayRow" [class.is-on]="bg.status() === 'allowed'" [disabled]="!actionable()" (click)="bg.fix()">
        <span class="pf-row-main"><i class="fa-solid fa-headphones" aria-hidden="true"></i><span><b>Play after a long pause</b><small>{{ note() }}</small></span></span>
        @if (bg.status() === 'allowed') {
          <i class="fa-solid fa-check" aria-hidden="true"></i>
        } @else if (actionable()) {
          <span class="ytm-pill" aria-hidden="true">{{ bg.canRequest() ? 'Allow' : 'Settings' }}</span>
        }
      </button>
    }
  `,
})
export class BackgroundPlaySettingComponent {
  protected readonly bg = inject(BackgroundPlayService);

  protected readonly actionable = computed(() => this.bg.status() !== 'allowed' && (this.bg.canRequest() || this.bg.canOpenSettings()));

  protected readonly note = computed(() => {
    if (this.bg.status() === 'allowed') return 'Marrow may run in the background: earbuds and the notification can start music any time.';
    const why = this.bg.sleepSeen()
      ? 'Your phone put Marrow to sleep while paused, so the earbuds’ Play had to wait.'
      : 'Earbuds’ Play not working after a long pause? Your phone may be putting Marrow to sleep.';
    if (this.bg.canRequest()) return `${why} Allow Marrow to run in the background.`;
    if (this.bg.canOpenSettings()) return `${why} In Settings: Battery → allow background activity (or “Unrestricted”).`;
    return `${why} In your phone’s settings: Apps → Marrow → Battery → allow background activity.`;
  });
}
