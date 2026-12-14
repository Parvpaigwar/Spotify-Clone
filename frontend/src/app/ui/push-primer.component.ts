import { Component, inject } from '@angular/core';
import { PushService } from '../core/push.service';

// "A song a day, picked from your bones": the polite card before Android's notification prompt (Android 13+).
// PushService decides when (a few seconds after the first song of a session, never at launch, snoozed after
// "Not now"); Allow opens the system prompt. Only in the Android app with push (core/push.service.ts).
@Component({
  selector: 'div[app-push-primer]',
  host: { style: 'display: contents' },
  template: `
    @if (push.primerVisible()) {
      <aside class="ntf-primer" id="pushPrimer" role="dialog" aria-labelledby="pushPrimerTitle" aria-describedby="pushPrimerText">
        <img class="ntf-primer-art" src="/theme/pins/vinyl-hands.webp" alt="" aria-hidden="true" />
        <div class="ntf-primer-copy">
          <strong id="pushPrimerTitle">A song a day, picked from your bones</strong>
          <span id="pushPrimerText">Allow notifications for a daily song you love, friends joining your Jam and your week in bones. You pick what in Settings.</span>
          <div class="ntf-primer-actions">
            <button type="button" class="ytm-pill ytm-pill--primary" id="pushPrimerAllow" (click)="push.requestPermission()">Allow</button>
            <button type="button" class="ytm-pill" id="pushPrimerLater" (click)="push.dismissPrimer()">Not now</button>
          </div>
        </div>
      </aside>
    }
  `,
})
export class PushPrimerComponent {
  protected readonly push = inject(PushService);
}
