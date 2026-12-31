import { Injectable, Injector, effect, inject, isDevMode, signal, untracked } from '@angular/core';
import { Capacitor } from '@capacitor/core';
import { App } from '@capacitor/app';
import { AccountService } from './account.service';
import { UiStateService } from './ui-state.service';
import { View, ViewService } from '../browse/view.service';
import { SearchService } from '../browse/search.service';

// Links that open the Android APP (2026-12-31, developer: "a Jam link must open the app when it's installed, like an
// Amazon link opens Amazon"). The APK declares (AndroidManifest.xml, MarrowActivity):
//   https://marrow.fly.dev/listen/jam/<token> | /listen/p/<token> | /listen/blend/<token>   (verified App Links:
//     .well-known/assetlinks.json on the website, frontend/deploy-web)
//   marrow://jam/<token> (+ p / blend)   (what the website's "Continue in app" sends through an intent:// URL)
// Android hands the link to the running app (`appUrlOpen`; singleTask = the same activity) or starts it with it
// (`App.getLaunchUrl()`). Here: link → the page it stands for (Jam invite = accept / join, shared playlist, Blend
// invite), opened once the listener is past the login gate. APKs without those intent filters never get such a
// link, so this does nothing there. Dev builds: `__marrowAppLink(url)` simulates a link tapped while the app runs,
// `window.__marrowLaunchUrl` (set before startup) a cold start with a link.

const SITE_HOSTS = new Set(['marrow.fly.dev']);
const PATH = /\/(jam|p|blend)\/([A-Za-z0-9_-]{8,32})(?:[/?#]|$)/;

/** The page an app link stands for, or null (a link we don't know / another host). */
export const viewForAppLink = (url: string): View | null => {
  const raw = String(url || '').trim();
  const m = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]*)(.*)$/i.exec(raw);
  if (!m) return null;
  const scheme = m[1].toLowerCase();
  let path: string;
  if (scheme === 'marrow') path = `/${m[2]}${m[3]}`; // marrow://jam/<token> → /jam/<token>
  else if (scheme === 'https' && (SITE_HOSTS.has(m[2].toLowerCase()) || (isDevMode() && /^localhost(:\d+)?$/.test(m[2])))) path = m[3];
  else return null;
  const p = PATH.exec(path);
  if (!p) return null;
  const [, kind, id] = p;
  if (kind === 'jam') return { kind: 'jam', id, title: 'Jam' };
  if (kind === 'p') return { kind: 'shared-playlist', id, title: 'Shared playlist' };
  return { kind: 'blend-invite', id, title: 'Bone Blend' };
};

const LAUNCH_SS = 'marrowLaunchLinkSS';

@Injectable({ providedIn: 'root' })
export class AppLinksService {
  private readonly account = inject(AccountService);
  private readonly views = inject(ViewService);
  private readonly ui = inject(UiStateService);
  private readonly search = inject(SearchService);
  private readonly injector = inject(Injector);

  /** The page waiting for the login gate (or for the next tick). */
  private readonly pending = signal<View | null>(null);
  private started = false;
  private last = { key: '', at: 0 };

  start(): void {
    if (this.started) return;
    this.started = true;
    const native = Capacitor.isNativePlatform();
    const dev = isDevMode();
    if (!native && !dev) return;

    effect(() => {
      const v = this.pending();
      if (!v || this.account.locked()) return;
      untracked(() => this.open(v));
    }, { injector: this.injector });

    if (dev) (window as any).__marrowAppLink = (url: string) => this.handle(url);
    if (native) {
      App.addListener('appUrlOpen', (e) => this.handle(e?.url)).catch(() => {});
      App.getLaunchUrl()
        .then((r) => r?.url && this.launch(r.url))
        .catch(() => {});
    } else if ((window as any).__marrowLaunchUrl) {
      this.launch(String((window as any).__marrowLaunchUrl));
    }
  }

  /** The link the app was started with. getLaunchUrl keeps answering it for the whole process, also after a reload
   *  of the page (a live update switching bundles), so it is handled once per WebView session. */
  private launch(url: string): void {
    try {
      if (sessionStorage.getItem(LAUNCH_SS) === url) return;
      sessionStorage.setItem(LAUNCH_SS, url);
    } catch {}
    this.handle(url);
  }

  /** A tapped link → its page (now, or right after the login gate). The same link twice within 3 s (launch URL and
   *  the event for one tap) opens it once. */
  handle(url: string | undefined | null): boolean {
    const v = viewForAppLink(url || '');
    if (!v) return false;
    const key = `${v.kind}:${v.id}`;
    const now = Date.now();
    if (key === this.last.key && now - this.last.at < 3000) return true;
    this.last = { key, at: now };
    console.info('[links] opening', v.kind);
    this.pending.set(null);
    this.pending.set(v);
    return true;
  }

  private open(v: View): void {
    this.pending.set(null);
    // whatever covers the main view steps aside: the search page, the phone's Now Playing page, the Library drawer
    if (this.search.isOpen()) this.search.closePage();
    this.ui.panelExpanded.set(false);
    this.ui.libraryDrawerOpen.set(false);
    this.views.open(v);
  }
}
