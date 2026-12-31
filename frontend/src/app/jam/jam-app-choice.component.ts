import { Component, ElementRef, HostListener, afterNextRender, inject, signal } from '@angular/core';
import { Capacitor } from '@capacitor/core';
import { jamAppIntent } from './jam.service';

// Website on an Android phone, opened at a Jam invite link (/listen/jam/<token>): "Continue in app" or "Continue in
// web", BEFORE the login screen (developer 2026-12-31). A browser can't tell whether the app is installed, so:
//  - Continue in app = an intent:// URL for marrow://jam/<token> aimed at Marrow's package. Installed with a new APK →
//    the app opens at that Jam's invite (core/app-links.service.ts). Not installed / an old APK that doesn't know the
//    link → Chrome loads the fallback = this page with ?app=missing → "get the newest app" + Continue in web.
//  - Continue in web = today's flow (log in if needed, then the invite page's Join).
// With the new APK + verified App Links, a link tapped in a chat opens the app directly and never reaches this page.
// Desktop / iPhone (no app there) never see it. Rendered once in app.html, above the login screen.
const LINK = /^(?:\/listen)?\/jam\/([A-Za-z0-9_-]{8,32})\/?$/;
const SS = 'marrowJamChoiceSS';
const APK = '/download/marrow.apk';

@Component({
  selector: 'div[app-jam-app-choice]',
  host: { class: 'jac-host' },
  styles: [`
    :host { display: contents; }
    .jac { position: fixed; inset: 0; z-index: 1100; display: flex; align-items: flex-end; justify-content: center;
      background: rgba(9, 5, 18, .72); -webkit-backdrop-filter: blur(6px); backdrop-filter: blur(6px); }
    .jac-card { width: 100%; max-width: 440px; box-sizing: border-box; padding: 22px 20px calc(20px + env(safe-area-inset-bottom, 0px));
      border-radius: 22px 22px 0 0; background: linear-gradient(180deg, #2a1a4a 0%, #160d27 100%); color: #f1ebff;
      box-shadow: 0 -10px 40px rgba(0,0,0,.5), inset 0 1px 0 rgba(201,184,255,.18); text-align: center; }
    @media (min-width: 560px) { .jac { align-items: center; } .jac-card { border-radius: 22px; } }
    .jac-art { width: 96px; height: 96px; margin: 0 auto 10px; display: block; object-fit: contain; filter: drop-shadow(0 6px 16px rgba(177,140,255,.35)); }
    .jac-kicker { margin: 0 0 4px; font-size: 12px; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; color: #c9b8ff; }
    h2 { margin: 0 0 8px; font-size: 22px; line-height: 1.2; }
    p.jac-text { margin: 0 auto 18px; max-width: 340px; color: #cfc4e4; font-size: 14px; line-height: 1.45; }
    .jac-btn { display: flex; align-items: center; justify-content: center; gap: 10px; width: 100%; min-height: 50px; box-sizing: border-box;
      margin: 0 0 10px; padding: 0 18px; border-radius: 999px; border: 0; font: 700 15px/1 inherit; text-decoration: none; cursor: pointer; }
    .jac-btn--app { background: #1ed760; color: #0d0718; }
    .jac-btn--web { background: rgba(255,255,255,.08); color: #f1ebff; box-shadow: inset 0 0 0 1px rgba(255,255,255,.16); }
    .jac-btn:focus-visible { outline: 2px solid #b18cff; outline-offset: 2px; }
    .jac-note { margin: 4px 0 0; color: #a99bc0; font-size: 12px; line-height: 1.4; }
  `],
  template: `
    @if (token(); as t) {
      <div class="jac" id="jamAppChoice" role="dialog" aria-modal="true" aria-labelledby="jamAppChoiceTitle" [attr.data-state]="missing() ? 'missing' : 'choose'">
        <div class="jac-card">
          <img class="jac-art" src="/theme/pins/dancing-earbuds.webp" alt="" />
          @if (missing()) {
            <p class="jac-kicker">Jam invite</p>
            <h2 id="jamAppChoiceTitle">Couldn't open the app</h2>
            <p class="jac-text">Marrow isn't on this phone yet, or it's an older version that can't open links. Get the newest app, then tap the invite again. Or listen right here.</p>
            <a class="jac-btn jac-btn--app" id="jamGetApp" [href]="apk"><i class="fa-solid fa-download" aria-hidden="true"></i> Get the app</a>
            <button class="jac-btn jac-btn--web" type="button" id="jamContinueWeb" (click)="web()"><i class="fa-solid fa-globe" aria-hidden="true"></i> Continue in web</button>
          } @else {
            <p class="jac-kicker">Jam invite</p>
            <h2 id="jamAppChoiceTitle">A friend wants you to listen along</h2>
            <p class="jac-text">Everyone hears the same song at the same second. Where do you want to join?</p>
            <a class="jac-btn jac-btn--app" id="jamContinueApp" [href]="intent()" (click)="tried.set(true)"><i class="fa-solid fa-mobile-screen-button" aria-hidden="true"></i> Continue in app</a>
            <button class="jac-btn jac-btn--web" type="button" id="jamContinueWeb" (click)="web()"><i class="fa-solid fa-globe" aria-hidden="true"></i> Continue in web</button>
            <p class="jac-note">{{ tried() ? 'Opening Marrow… Nothing happened? Continue in web.' : 'The app plays every song on your phone and keeps the Jam tightest.' }}</p>
          }
        </div>
      </div>
    }
  `,
})
export class JamAppChoiceComponent {
  protected readonly token = signal<string | null>(null);
  protected readonly missing = signal(false);
  protected readonly tried = signal(false);
  protected readonly intent = signal('');
  protected readonly apk = APK;
  private readonly host = inject(ElementRef<HTMLElement>);

  constructor() {
    if (Capacitor.isNativePlatform()) return;
    const loc = window.location;
    const m = LINK.exec(loc.pathname);
    if (!m || !/Android/i.test(navigator.userAgent || '')) return;
    const token = m[1];
    const params = new URLSearchParams(loc.search);
    const missing = params.get('app') === 'missing';
    if (missing) {
      params.delete('app');
      const q = params.toString();
      window.history.replaceState(window.history.state, '', loc.pathname + (q ? `?${q}` : '') + loc.hash);
    }
    try {
      if (!missing && sessionStorage.getItem(SS) === token) return; // already chose web in this tab
    } catch {}
    this.intent.set(jamAppIntent(token, `${loc.origin}${loc.pathname}?app=missing`));
    this.missing.set(missing);
    this.token.set(token);
    // the login screen underneath focuses its first field (on a phone that raises the keyboard over this card)
    afterNextRender(() => this.keepFocus());
  }

  /** While the card shows, focus stays on it (its first button), never on a field of the login screen. */
  @HostListener('document:focusin', ['$event'])
  protected keepFocus(e?: FocusEvent): void {
    if (!this.token()) return;
    const card = this.host.nativeElement.querySelector('.jac-card') as HTMLElement | null;
    if (!card || (e?.target instanceof Node && card.contains(e.target))) return;
    (card.querySelector('.jac-btn') as HTMLElement | null)?.focus({ preventScroll: true });
  }

  /** Today's website flow: the login screen if needed, then the invite page (Join). */
  protected web(): void {
    try {
      sessionStorage.setItem(SS, this.token() || '');
    } catch {}
    this.token.set(null);
  }

  @HostListener('document:keydown.escape')
  protected escape(): void {
    if (this.token()) this.web();
  }
}
