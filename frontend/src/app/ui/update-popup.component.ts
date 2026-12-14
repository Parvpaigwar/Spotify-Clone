import { Component, DestroyRef, NgZone, computed, effect, inject, signal } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { Capacitor } from '@capacitor/core';
import type { PluginListenerHandle } from '@capacitor/core';
import { App } from '@capacitor/app';
import { environment } from '../../environments/environment';
import { MODE_SWITCH, isApp } from '../core/mode';
import { DeviceMusic } from '../core/device/device-music.service';
import { CHECK_EVERY_MS, ReleaseInfo, UpdatePopup, apkOf, checkForUpdate, compareVersions, popupState, snoozeUpdate } from '../core/update-check';
import { YtMusicApi } from '../core/ytmusic';
import { MarrowUpdater, MarrowUpdaterPlugin, UpdateProgress, canSelfUpdate, updateErrorText } from '../core/updater';
import { afterStartup } from '../core/idle';

const RELEASES_PAGE = 'https://github.com/Parvpaigwar/Spotify-Clone/releases/latest';

/** Where the in-app install is (the popup's second axis next to UpdatePopup). */
export type InstallPhase =
  | { k: 'idle' }
  | { k: 'downloading'; received: number; total: number }
  | { k: 'verifying' }
  | { k: 'permission' } // Android 8+: "Install unknown apps" is off for Marrow
  | { k: 'ready' } // downloaded + checked: tap Install
  | { k: 'installing' } // Android's installer is open (cancelled there → back here, Install again)
  | { k: 'error'; message: string };

const mb = (n: number) => (n / 1048576).toFixed(1);

// Native app only (the website is always the latest; iOS can't sideload, so it only gets the browser link).
// Sources of truth (core/update-check.ts): the latest GitHub release (tag + *.apk asset + notes) and
// marrow-recipe.json minAppVersion (+ message).
//  - HARD update (default for every newer release, and always below minAppVersion): full-screen, no Later; Escape,
//    the backdrop, history and Android's back button can't close it (back minimizes the app).
//  - "[optional]" in the release notes: the old dismissible card ([Later] = snooze 24 h).
// [Update now] downloads the APK inside the app (core/updater.ts → MarrowUpdater plugin: progress, SHA-256 from
// GitHub's asset digest), asks once for "Install unknown apps" if needed, then opens Android's installer. Cancelled
// installer → the popup stays with Install. Errors → Try again + "Download in browser".
// Checked at launch, when the app comes back to the foreground and every 6 h.
// Dev builds (MODE_SWITCH) can preview from the console / CDP: window.__marrowUpdatePopup(state, phase?) and mock the
// plugin with window.__marrowUpdaterMock (test/update-popup.mjs).
@Component({
  selector: '[app-update-popup]',
  template: `
    @if (state(); as s) {
      @if (s.kind === 'available') {
        <div class="mw-pop-backdrop" (click)="later(s.release)">
          <div class="mw-pop" role="dialog" aria-modal="true" aria-labelledby="mwPopTitle" (click)="$event.stopPropagation()">
            <img src="/theme/walkman.png" alt="" />
            <h2 id="mwPopTitle">A new Marrow is out</h2>
            <p class="mw-pop-version">{{ versionLine(s.release) }}</p>
            @if (s.release.notes) { <p class="mw-pop-notes">{{ s.release.notes }}</p> }
            <ng-container *ngTemplateOutlet="progressTpl" />
            <div class="mw-pop-actions">
              @if (busy()) {
                <button type="button" class="mw-pop-later" (click)="cancel()">Cancel</button>
              } @else {
                <button type="button" class="mw-pop-later" (click)="later(s.release)">Later</button>
              }
              <ng-container *ngTemplateOutlet="actionTpl; context: { $implicit: s.release, url: s.release.url }" />
            </div>
            <ng-container *ngTemplateOutlet="fallbackTpl; context: { url: s.release.url }" />
          </div>
        </div>
      } @else if (s.kind === 'required') {
        <div class="mw-hard" role="alertdialog" aria-modal="true" aria-labelledby="mwHardTitle" aria-describedby="mwHardSub">
          <div class="mw-hard-glow" aria-hidden="true"></div>
          <div class="mw-hard-body">
            <div class="mw-hard-art" aria-hidden="true">
              <span class="mw-hard-disc"></span>
              <img src="/theme/skeleton.png" alt="" />
            </div>
            <p class="mw-hard-kicker">Update required</p>
            <h2 id="mwHardTitle">{{ s.reason === 'recipe' ? 'Please update to keep digging' : 'Fresh bones are here' }}</h2>
            <p id="mwHardSub" class="mw-hard-sub">
              @if (s.release) { {{ versionLine(s.release) }} } @else { Version {{ s.minVersion }} or newer · you have v{{ version }} }
            </p>
            @if (s.message) { <p class="mw-hard-msg">{{ s.message }}</p> }
            @if (s.release?.notes) {
              <div class="mw-hard-notes">
                <h3>What's new</h3>
                <p>{{ s.release!.notes }}</p>
              </div>
            } @else if (!s.message) {
              <p class="mw-hard-msg">This version of Marrow is too old to keep playing. The update takes a minute and keeps your playlists, likes and account.</p>
            }
          </div>
          <div class="mw-hard-foot">
            <ng-container *ngTemplateOutlet="progressTpl" />
            @if (s.release && selfUpdate && apk(s.release)) {
              <ng-container *ngTemplateOutlet="actionTpl; context: { $implicit: s.release, url: s.url }" />
              <ng-container *ngTemplateOutlet="fallbackTpl; context: { url: s.url }" />
            } @else {
              <a class="mw-btn mw-btn-go" [href]="s.url" target="_blank" rel="noopener">Download the update</a>
              <p class="mw-hard-hint">Open the downloaded file to install it. Your account and playlists stay.</p>
            }
          </div>
        </div>
      }
    }

    <ng-template #progressTpl>
      @switch (phase().k) {
        @case ('downloading') {
          <div class="mw-prog" role="progressbar" aria-label="Downloading the update" aria-valuemin="0" aria-valuemax="100" [attr.aria-valuenow]="percent()">
            <div class="mw-prog-bar"><span [style.width.%]="percent() ?? 8" [class.is-unknown]="percent() === null"></span></div>
            <p class="mw-prog-text">Digging up the update… {{ progressText() }}</p>
          </div>
        }
        @case ('verifying') {
          <div class="mw-prog"><div class="mw-prog-bar"><span style="width: 100%"></span></div><p class="mw-prog-text">Checking every bone (verifying the download)…</p></div>
        }
        @case ('permission') {
          <div class="mw-note">
            <strong>Allow Marrow to install updates</strong>
            <p>Android asks this once. Tap <b>Open settings</b>, switch on <b>Allow from this source</b>, then come back: the update continues by itself.</p>
          </div>
        }
        @case ('ready') { <p class="mw-prog-text">Downloaded and checked. Tap Install to finish.</p> }
        @case ('installing') { <p class="mw-prog-text">Tap <b>Install</b> on Android's screen. When it's done, open Marrow again.</p> }
        @case ('error') { <p class="mw-err" role="alert">{{ errorText() }}</p> }
      }
    </ng-template>

    <ng-template #actionTpl let-r let-url="url">
      @switch (phase().k) {
        @case ('idle') { <button type="button" class="mw-btn mw-btn-go" (click)="start(r)">Update now</button> }
        @case ('downloading') { <button type="button" class="mw-btn mw-btn-go" disabled>Downloading…</button> }
        @case ('verifying') { <button type="button" class="mw-btn mw-btn-go" disabled>Verifying…</button> }
        @case ('permission') { <button type="button" class="mw-btn mw-btn-go" (click)="openSettings()">Open settings</button> }
        @case ('error') { <button type="button" class="mw-btn mw-btn-go" (click)="start(r)">Try again</button> }
        @default { <button type="button" class="mw-btn mw-btn-go" (click)="install(r)">Install</button> }
      }
    </ng-template>

    <ng-template #fallbackTpl let-url="url">
      @if (phase().k === 'error') {
        <a class="mw-fallback" [href]="url" target="_blank" rel="noopener">Download in browser instead</a>
      }
    </ng-template>
  `,
  imports: [NgTemplateOutlet],
  styles: [
    `
      :host { display: contents; }
      /* ----- optional update: the old card ----- */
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
      .mw-pop-actions .mw-btn { width: auto; padding: 8px 20px; font-size: 14px; }
      .mw-pop-later {
        padding: 8px 20px;
        border-radius: 999px;
        font-weight: 700;
        font-size: 14px;
        border: 1px solid var(--text-sub, #b3b3b3);
      }

      /* ----- hard update: full screen, bone duotone ----- */
      .mw-hard {
        --bone: #efe6d2;
        --bone-sub: #bfb3c9;
        --violet: #b07cff;
        position: fixed;
        inset: 0;
        z-index: 2100;
        display: flex;
        flex-direction: column;
        overflow: hidden;
        color: var(--bone);
        background: radial-gradient(120% 70% at 50% 0%, #3a1a5c 0%, #1d0d2e 55%, #0e0617 100%);
        padding: env(safe-area-inset-top, 0) 0 env(safe-area-inset-bottom, 0);
        touch-action: pan-y;
        overscroll-behavior: contain;
      }
      .mw-hard-glow {
        position: absolute;
        inset: -20% -30% auto;
        height: 60%;
        background: radial-gradient(closest-side, rgba(176, 124, 255, 0.28), transparent);
        pointer-events: none;
      }
      .mw-hard-body {
        position: relative;
        flex: 1;
        min-height: 0;
        overflow-y: auto;
        padding: 28px 20px 12px;
        text-align: center;
        width: min(520px, 100%);
        margin: 0 auto;
      }
      .mw-hard-art { position: relative; width: 150px; height: 150px; margin: 4px auto 10px; }
      .mw-hard-disc {
        position: absolute;
        inset: 12px;
        border-radius: 50%;
        background: repeating-radial-gradient(circle, #1a0d27 0 3px, #24123a 3px 5px);
        box-shadow: 0 0 0 2px rgba(239, 230, 210, 0.15), 0 0 40px rgba(176, 124, 255, 0.35);
        animation: mw-spin 6s linear infinite;
      }
      .mw-hard-disc::after {
        content: '';
        position: absolute;
        inset: 38%;
        border-radius: 50%;
        background: var(--violet);
        box-shadow: inset 0 0 0 5px #2b1440;
      }
      .mw-hard-art img {
        position: absolute;
        left: 50%;
        bottom: -6px;
        width: 118px;
        transform: translateX(-50%);
        filter: drop-shadow(0 6px 14px rgba(0, 0, 0, 0.6));
        animation: mw-nod 1.6s ease-in-out infinite;
        transform-origin: 50% 90%;
      }
      @keyframes mw-spin { to { transform: rotate(360deg); } }
      @keyframes mw-nod { 50% { transform: translateX(-50%) rotate(-4deg); } }
      @media (prefers-reduced-motion: reduce) {
        .mw-hard-disc, .mw-hard-art img { animation: none; }
      }
      .mw-hard-kicker {
        display: inline-block;
        font-size: 11px;
        font-weight: 800;
        letter-spacing: 0.14em;
        text-transform: uppercase;
        color: #170b24;
        background: var(--bone);
        border-radius: 999px;
        padding: 4px 10px;
        margin-bottom: 10px;
      }
      .mw-hard h2 { font-size: clamp(24px, 7vw, 32px); line-height: 1.1; font-weight: 900; margin: 0 0 8px; }
      .mw-hard-sub { font-size: 14px; color: var(--bone-sub); margin: 0 0 14px; }
      .mw-hard-msg { font-size: 14px; color: var(--bone); opacity: 0.9; margin: 0 0 14px; line-height: 1.45; }
      .mw-hard-notes {
        text-align: left;
        background: rgba(239, 230, 210, 0.06);
        border: 1px solid rgba(239, 230, 210, 0.14);
        border-radius: 14px;
        padding: 12px 14px;
      }
      .mw-hard-notes h3 { font-size: 13px; letter-spacing: 0.08em; text-transform: uppercase; color: var(--violet); margin: 0 0 6px; }
      .mw-hard-notes p { white-space: pre-line; font-size: 14px; line-height: 1.45; color: var(--bone); margin: 0; overflow-wrap: anywhere; }
      .mw-hard-foot {
        position: relative;
        display: grid;
        gap: 10px;
        padding: 14px 20px 20px;
        width: min(520px, 100%);
        margin: 0 auto;
        background: linear-gradient(transparent, rgba(14, 6, 23, 0.9) 30%);
        text-align: center;
      }
      .mw-hard-hint { font-size: 12px; color: var(--bone-sub); margin: 0; }

      /* ----- shared ----- */
      .mw-btn {
        display: block;
        width: 100%;
        padding: 14px 20px;
        border-radius: 999px;
        font-weight: 800;
        font-size: 16px;
        text-align: center;
        text-decoration: none;
        border: 0;
        cursor: pointer;
      }
      .mw-btn-go { background: #efe6d2; color: #170b24; box-shadow: 0 0 22px rgba(176, 124, 255, 0.45); }
      .mw-btn-go:disabled { opacity: 0.6; cursor: default; box-shadow: none; }
      .mw-prog { display: grid; gap: 6px; text-align: left; }
      .mw-prog-bar { height: 10px; border-radius: 999px; background: rgba(239, 230, 210, 0.12); overflow: hidden; }
      .mw-prog-bar span {
        display: block;
        height: 100%;
        border-radius: inherit;
        background: linear-gradient(90deg, #7c4dcc, #b07cff 60%, #efe6d2);
        box-shadow: 0 0 12px rgba(176, 124, 255, 0.7);
        transition: width 0.2s linear;
      }
      .mw-prog-bar span.is-unknown { animation: mw-indef 1.2s ease-in-out infinite alternate; }
      @keyframes mw-indef { from { margin-left: 0; } to { margin-left: 92%; } }
      .mw-prog-text { font-size: 13px; color: var(--bone-sub, #b3b3b3); margin: 0; }
      .mw-note {
        text-align: left;
        padding: 12px 14px;
        border-radius: 14px;
        background: rgba(176, 124, 255, 0.14);
        border: 1px solid rgba(176, 124, 255, 0.45);
        font-size: 14px;
      }
      .mw-note strong { display: block; margin-bottom: 4px; }
      .mw-note p { margin: 0; line-height: 1.45; color: inherit; font-size: 13px; }
      .mw-err { margin: 0; font-size: 14px; color: #ffb4c4; }
      .mw-fallback { font-size: 13px; color: var(--bone-sub, #b3b3b3); text-decoration: underline; }
      .mw-pop .mw-prog, .mw-pop .mw-note { margin-top: 10px; }
    `,
  ],
})
export class UpdatePopupComponent {
  protected readonly state = signal<UpdatePopup>({ kind: 'none' });
  protected readonly phase = signal<InstallPhase>({ k: 'idle' });
  /** The INSTALLED APK's version (App.getInfo), not the web code's: an OTA bundle built for a newer package.json
   *  can run on an older APK (web-bundle.yml also publishes for older APKs), and that phone must still be offered
   *  the newer APK. Starts as the build's version, corrected before the first check. */
  protected version = environment.appVersion;
  private readonly device = isApp ? inject(DeviceMusic) : null;
  private readonly zone = inject(NgZone);
  private latest: ReleaseInfo | null = null;
  private readonly api = inject(YtMusicApi);
  /** Hard-update floor from OUR server (Fly env MIN_APP_VERSION → GET config.minAppVersion, 2026-12-14): checked at
   *  every launch / return to the app, so a forced update reaches phones at once instead of within the 6 h GitHub
   *  check. Below it → GitHub is asked right away (force) for the APK. */
  private serverMin: string | null = null;
  private lastForced = 0;
  private readonly mock: MarrowUpdaterPlugin | null = MODE_SWITCH ? (window as any).__marrowUpdaterMock || null : null;
  private readonly updater: MarrowUpdaterPlugin = this.mock || MarrowUpdater;
  /** this build can download + install its own update (Android app, or the dev mock) */
  protected readonly selfUpdate = !!this.mock || canSelfUpdate();
  private progressSub: Promise<PluginListenerHandle> | null = null;
  private phaseTag = '';

  protected readonly busy = computed(() => ['downloading', 'verifying'].includes(this.phase().k));
  protected readonly percent = computed(() => {
    const p = this.phase();
    return p.k === 'downloading' && p.total > 0 ? Math.min(100, Math.round((p.received / p.total) * 100)) : null;
  });
  protected readonly progressText = computed(() => {
    const p = this.phase();
    if (p.k !== 'downloading') return '';
    return p.total > 0 ? `${mb(p.received)} MB of ${mb(p.total)} MB` : `${mb(p.received)} MB`;
  });
  protected readonly errorText = computed(() => {
    const p = this.phase();
    return p.k === 'error' ? p.message : '';
  });

  constructor() {
    const destroy = inject(DestroyRef);
    if (MODE_SWITCH) {
      (window as any).__marrowUpdatePopup = (s: UpdatePopup, phase?: InstallPhase) => {
        this.setState(s);
        if (phase) this.phase.set(phase);
      };
    }

    // Hard popup: Escape never reaches the rest of the app; optional: Escape = Later (or Cancel while downloading)
    const onKey = (e: KeyboardEvent) => {
      const s = this.state();
      if (s.kind === 'none' || e.key !== 'Escape') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (s.kind === 'available') this.zone.run(() => this.dismissOptional(s.release));
    };
    window.addEventListener('keydown', onKey, true);
    destroy.onDestroy(() => window.removeEventListener('keydown', onKey, true));

    // Android back button: only taken over while a popup shows (Capacitor's default back behaviour otherwise)
    let back: Promise<PluginListenerHandle> | null = null;
    effect(() => {
      const visible = this.state().kind !== 'none';
      if (!Capacitor.isNativePlatform()) return;
      if (visible && !back) {
        back = App.addListener('backButton', () =>
          this.zone.run(() => {
            const s = this.state();
            if (s.kind === 'available') this.dismissOptional(s.release);
            else App.minimizeApp(); // hard update: back never closes it
          }),
        );
      } else if (!visible && back) {
        back.then((h) => h.remove());
        back = null;
      }
    });

    const onVisible = () => document.visibilityState === 'visible' && this.zone.run(() => this.onResume());
    document.addEventListener('visibilitychange', onVisible);
    destroy.onDestroy(() => document.removeEventListener('visibilitychange', onVisible));

    if (!Capacitor.isNativePlatform()) return; // web builds never check
    const remote = this.device?.remote;
    if (remote) destroy.onDestroy(remote.onChange(() => this.show()));
    const resume = App.addListener('resume', () => this.zone.run(() => this.onResume()));
    // the first check waits until the home is on screen and nobody scrolls (core/idle.ts): it is a GitHub API call
    // + a render, nobody waits for it in the first seconds (2026-12-02 startup perf)
    afterStartup(() => this.zone.run(() => this.check()), 5000);
    const timer = setInterval(() => this.check(), CHECK_EVERY_MS);
    destroy.onDestroy(() => (clearInterval(timer), resume.then((h) => h.remove())));
  }

  private check(): void {
    const serverMin = this.api
      .config()
      .then((c: any) => (typeof c?.minAppVersion === 'string' && c.minAppVersion.trim()) || null)
      .catch(() => this.serverMin); // offline / server down: keep the last answer
    Promise.all([App.getInfo().then((i) => i.version || environment.appVersion, () => environment.appVersion), serverMin])
      .then(([v, min]) => {
        this.version = v;
        this.serverMin = min;
        const below = !!min && compareVersions(min, v) === 1;
        // below the floor → ask GitHub now (at most once a minute, GitHub allows 60 calls / hour without a login)
        const force = below && Date.now() - this.lastForced > 60_000;
        if (force) this.lastForced = Date.now();
        return checkForUpdate(v, environment.releasesUrl, undefined, force);
      })
      .then((r) => ((this.latest = r), this.show()));
  }

  private show(): void {
    const m = this.device?.remote.status();
    const recipeMin = m?.minAppVersion ?? null;
    // the higher of the two floors (recipe on GitHub, server env)
    const min = !recipeMin ? this.serverMin : !this.serverMin ? recipeMin : compareVersions(this.serverMin, recipeMin) === 1 ? this.serverMin : recipeMin;
    this.setState(popupState(this.version, this.latest, min, m?.message ?? null, RELEASES_PAGE));
  }

  /** A different release resets the install progress; the same one (re-check every 6 h) keeps it. */
  private setState(s: UpdatePopup): void {
    const tag = s.kind === 'available' ? s.release.tag : s.kind === 'required' ? s.release?.tag || '' : '';
    if (tag !== this.phaseTag) {
      if (this.busy()) this.updater.cancel().catch(() => {});
      this.phaseTag = tag;
      this.phase.set({ k: 'idle' });
    }
    this.state.set(s);
  }

  /** Back from the installer / settings / another app. */
  private onResume(): void {
    if (Capacitor.isNativePlatform()) this.check(); // at most one GitHub call per 6 h anyway
    const p = this.phase().k;
    const r = this.currentRelease();
    if (!r) return;
    if (p === 'permission') {
      this.updater.canInstall().then(({ allowed }) => allowed && this.install(r)).catch(() => {});
    } else if (p === 'installing') {
      // Still running this version → the installer was cancelled (a finished install restarts the app)
      this.phase.set({ k: 'ready' });
    }
  }

  private currentRelease(): ReleaseInfo | null {
    const s = this.state();
    return s.kind === 'available' ? s.release : s.kind === 'required' ? s.release : null;
  }

  protected apk(r: ReleaseInfo): string | null {
    return apkOf(r);
  }

  protected versionLine(r: ReleaseInfo): string {
    const name = r.name && r.name !== r.tag && !r.name.endsWith(r.tag) ? `${r.name} · ` : '';
    const size = r.size ? ` · ${mb(r.size)} MB` : '';
    return `${name}${r.tag}${size} · you have v${this.version}`;
  }

  protected async start(r: ReleaseInfo): Promise<void> {
    const url = apkOf(r);
    if (!url || this.busy()) return;
    if (!this.selfUpdate) {
      window.open(r.url, '_blank');
      return;
    }
    this.phase.set({ k: 'downloading', received: 0, total: r.size || 0 });
    this.progressSub ??= this.updater.addListener('progress', (p) =>
      this.zone.run(() => {
        if (!this.busy()) return;
        this.phase.set(p.phase === 'verifying' ? { k: 'verifying' } : { k: 'downloading', received: p.received, total: p.total || r.size || 0 });
      }),
    );
    try {
      await this.updater.download({ url, version: r.tag, sha256: r.sha256 || null, size: r.size || null });
      if (this.phaseTag !== r.tag || !this.busy()) return; // cancelled / another release meanwhile
      this.phase.set({ k: 'ready' });
      await this.install(r);
    } catch (e: any) {
      if (e?.code === 'CANCELLED' || this.phaseTag !== r.tag) return;
      this.fail(e);
    }
  }

  protected async install(r: ReleaseInfo): Promise<void> {
    try {
      const { allowed } = await this.updater.canInstall();
      if (!allowed) {
        this.phase.set({ k: 'permission' });
        return;
      }
      await this.updater.install({ version: r.tag });
      this.phase.set({ k: 'installing' });
    } catch (e: any) {
      if (e?.code === 'PERMISSION') this.phase.set({ k: 'permission' });
      else this.fail(e);
    }
  }

  protected openSettings(): void {
    this.updater.openInstallSettings().catch((e) => this.fail(e));
  }

  protected cancel(): void {
    this.updater.cancel().catch(() => {});
    this.phase.set({ k: 'idle' });
  }

  private fail(e: any): void {
    const code = String(e?.code || '');
    this.phase.set({ k: 'error', message: updateErrorText(code) });
  }

  private dismissOptional(r: ReleaseInfo): void {
    if (this.busy()) this.cancel();
    this.later(r);
  }

  protected later(r: ReleaseInfo): void {
    if (this.busy()) this.cancel();
    snoozeUpdate(r.tag);
    this.show();
  }
}
