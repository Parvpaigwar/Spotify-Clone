import { Component, DestroyRef, inject, signal } from '@angular/core';
import { Capacitor } from '@capacitor/core';
import { environment } from '../../environments/environment';
import { MODE_SWITCH, isApp } from '../core/mode';
import { DeviceMusic } from '../core/device/device-music.service';
import { CHECK_EVERY_MS, ReleaseInfo, UpdatePopup, checkForUpdate, popupState, snoozeUpdate } from '../core/update-check';

const RELEASES_PAGE = 'https://github.com/Parvpaigwar/Spotify-Clone/releases/latest';

// Native app only (the website is always the latest). Sources of truth (core/update-check.ts):
//  - the latest GitHub release (tag + *.apk asset) → "A new Marrow is out" popup: [Update] opens the APK download,
//    [Later] snoozes it for 24 h;
//  - marrow-recipe.json minAppVersion (+ message) → "Please update to keep digging": cannot be dismissed.
// Checked at launch, when the app comes back to the foreground and every 24 h (GitHub at most once a day).
// Dev builds (MODE_SWITCH) can preview a state from the console / CDP: window.__marrowUpdatePopup(state).
@Component({
  selector: '[app-update-popup]',
  template: `
    @if (state(); as s) {
      @if (s.kind !== 'none') {
        <div class="mw-pop-backdrop" (click)="s.kind === 'available' && later(s.release)">
          <div class="mw-pop" role="dialog" aria-modal="true" aria-labelledby="mwPopTitle" (click)="$event.stopPropagation()">
            <img src="/theme/walkman.png" alt="" />
            @if (s.kind === 'required') {
              <h2 id="mwPopTitle">Please update to keep digging</h2>
              <p>{{ s.message || 'This Marrow is too old to keep playing. Version ' + s.minVersion + ' or newer is needed.' }}</p>
              <div class="mw-pop-actions"><a class="mw-pop-go" [href]="s.url" target="_blank" rel="noopener">Update</a></div>
            } @else {
              <h2 id="mwPopTitle">A new Marrow is out</h2>
              <p class="mw-pop-version">{{ s.release.name !== s.release.tag ? s.release.name + ' · ' : '' }}{{ s.release.tag }} (you have v{{ version }})</p>
              @if (s.release.notes) { <p class="mw-pop-notes">{{ s.release.notes }}</p> }
              <div class="mw-pop-actions">
                <button type="button" (click)="later(s.release)">Later</button>
                <a class="mw-pop-go" [href]="s.release.url" target="_blank" rel="noopener">Update</a>
              </div>
            }
          </div>
        </div>
      }
    }
  `,
  styles: [
    `
      .mw-pop-backdrop {
        position: fixed;
        inset: 0;
        z-index: 2000;
        display: grid;
        place-items: center;
        padding: 16px;
        background: rgba(0, 0, 0, 0.7);
      }
      .mw-pop {
        width: min(380px, 100%);
        max-height: calc(100vh - 32px);
        overflow-y: auto;
        padding: 20px;
        border-radius: 18px;
        text-align: center;
        background: linear-gradient(135deg, #2b1440, #170b24);
        border: 1px solid var(--mood-accent, #5b2a85);
        box-shadow: 0 10px 30px rgba(0, 0, 0, 0.6), 0 0 18px var(--mood-glow, rgba(164, 91, 255, 0.35));
        color: var(--text, #fff);
      }
      .mw-pop img { width: 84px; height: 84px; object-fit: contain; }
      .mw-pop h2 { font-size: 20px; margin: 8px 0 6px; }
      .mw-pop p { font-size: 14px; color: var(--text-sub, #b3b3b3); margin-bottom: 8px; }
      .mw-pop-notes { white-space: pre-line; text-align: left; max-height: 160px; overflow-y: auto; }
      .mw-pop-actions { display: flex; gap: 10px; justify-content: center; margin-top: 14px; }
      .mw-pop-actions button, .mw-pop-go {
        padding: 8px 20px;
        border-radius: 999px;
        font-weight: 700;
        font-size: 14px;
        text-decoration: none;
      }
      .mw-pop-actions button { border: 1px solid var(--text-sub, #b3b3b3); }
      .mw-pop-go { background: var(--text, #fff); color: #000; }
    `,
  ],
})
export class UpdatePopupComponent {
  protected readonly state = signal<UpdatePopup>({ kind: 'none' });
  protected readonly version = environment.appVersion;
  private readonly device = isApp ? inject(DeviceMusic) : null;
  private latest: ReleaseInfo | null = null;

  constructor() {
    if (MODE_SWITCH) (window as any).__marrowUpdatePopup = (s: UpdatePopup) => this.state.set(s);
    if (!Capacitor.isNativePlatform()) return; // web builds skip this
    const destroy = inject(DestroyRef);
    const remote = this.device?.remote;
    if (remote) destroy.onDestroy(remote.onChange(() => this.show()));
    const check = () => checkForUpdate(this.version, environment.releasesUrl).then((r) => ((this.latest = r), this.show()));
    check();
    const timer = setInterval(check, CHECK_EVERY_MS);
    const onVisible = () => document.visibilityState === 'visible' && check(); // at most one GitHub call a day anyway
    document.addEventListener('visibilitychange', onVisible);
    destroy.onDestroy(() => (clearInterval(timer), document.removeEventListener('visibilitychange', onVisible)));
  }

  private show(): void {
    const m = this.device?.remote.status();
    this.state.set(popupState(this.version, this.latest, m?.minAppVersion ?? null, m?.message ?? null, RELEASES_PAGE));
  }

  protected later(r: ReleaseInfo): void {
    snoozeUpdate(r.tag);
    this.show();
  }
}
