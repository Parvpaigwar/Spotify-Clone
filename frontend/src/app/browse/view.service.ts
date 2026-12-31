// Pages that open inside the main view: album, artist, playlist, your library, a local playlist, listening stats,
// the Profile page (account + Your style + settings), playlist import and the admin overview (staff only).
// The top bar's ‹ › arrows walk this history; Home closes every page.
// Every open is also an entry in NavStackService (one back stack with the overlays + the browser history), so the
// browser's Back / Forward, Android's back and the in-app ‹ › / Back buttons all walk the same history.
import { DOCUMENT, Injectable, computed, inject, signal } from '@angular/core';
import { NavEntry, NavStackService } from '../core/nav-stack.service';

// 'settings' is an old name of 'profile' (kept so older callers still land on the Profile page).
export type ViewKind = 'album' | 'artist' | 'playlist' | 'library' | 'local-playlist' | 'stats' | 'profile' | 'settings' | 'import' | 'mix' | 'whats-new' | 'friends' | 'browse' | 'admin'
  // share links + Bone Blend: 'shared-playlist' (id = share token), 'blend' (id = Blend id), 'blend-invite' (id = invite token)
  | 'shared-playlist' | 'blend' | 'blend-invite'
  // Jam = listen together (jam/): id = the Jam's token (none = the Jam I'm in)
  | 'jam'
  // bug reports / suggestions (browse/reports/): id 'new' = the form, none = My reports, <number> = one report
  | 'reports'
  // Edit profile (browse/edit-profile.component.ts): picture, name, email, password, Google, Log out
  | 'edit-profile'
  // offline downloads (playback/downloads/): the songs stored on this device
  | 'downloads'
  // On this phone (browse/local-music/): the phone's own audio files
  | 'local-music'
  // a listener's profile (browse/friends/friend-page.component.ts): id = username
  | 'friend';

/** Pages that hide the bottom player bar (it slides down; playback goes on), whatever their id: the Profile page,
 *  Edit profile and the admin panel with every drill-down (developer 2026-12-02). Add a kind here to hide it on more
 *  pages; the shell reads `ViewService.hidesPlayerBar` (app.html → `.App.is-bar-hidden`, CSS in src/profile.css). */
export const NO_PLAYER_BAR_VIEWS: ReadonlySet<ViewKind> = new Set<ViewKind>(['profile', 'settings', 'edit-profile', 'admin']);
export interface View {
  kind: ViewKind;
  id?: string | number;
  title?: string;
}

@Injectable({ providedIn: 'root' })
export class ViewService {
  private readonly document = inject(DOCUMENT);
  private readonly nav = inject(NavStackService);
  private readonly stack = signal<View[]>([]);
  private readonly index = signal(-1);

  /** The page on screen, or null = the home page. */
  readonly current = computed(() => (this.index() >= 0 ? this.stack()[this.index()] : null));
  readonly canBack = computed(() => this.index() >= 0);
  readonly canForward = computed(() => this.index() < this.stack().length - 1);
  /** The page on screen is one of NO_PLAYER_BAR_VIEWS. */
  readonly hidesPlayerBar = computed(() => { const k = this.current()?.kind; return !!k && NO_PLAYER_BAR_VIEWS.has(k); });

  open(view: View): void {
    if (view?.kind === 'settings') view = { ...view, kind: 'profile' };
    if (!view?.kind || (['album', 'artist', 'playlist', 'mix', 'local-playlist', 'shared-playlist', 'blend', 'blend-invite', 'friend'].includes(view.kind) && !view.id)) return;
    const cur = this.current();
    if (cur && cur.kind === view.kind && String(cur.id ?? '') === String(view.id ?? '')) return this.top();
    const kept = this.stack().slice(0, this.index() + 1);
    this.stack.set([...kept, view]);
    this.index.set(kept.length);
    this.top();
    this.nav.push({ kind: 'view', undo: () => this.stepBack(), redo: () => this.stepForward() });
  }

  /** Swap the page on screen for another one (no new history step): an accepted Blend invite becomes the Blend. */
  replace(view: View): void {
    const i = this.index();
    if (i < 0) return this.open(view);
    this.stack.update((list) => list.map((v, j) => (j === i ? view : v)));
    this.top();
  }

  /** ‹ / Back: the previous page (anything open above this page closes too). Same as the browser's Back. */
  back(): void {
    if (this.index() < 0) return;
    if (!this.nav.backPast(isView)) this.stepBack(); // (a page the stack doesn't know: just step)
  }

  /** ›: the next page again (browser Forward). */
  forward(): void {
    if (!this.canForward()) return;
    if (!this.nav.forward()) {
      this.stepForward();
      this.nav.push({ kind: 'view', undo: () => this.stepBack(), redo: () => this.stepForward() });
    }
  }

  /** Back to the home page (history kept for ›): every page entry (and what's above them) leaves the stack. */
  home(): void {
    const i = this.nav.indexOf(isView);
    if (i >= 0) this.nav.unwindTo(i);
    if (this.index() >= 0) this.index.set(-1);
    this.top();
  }

  private stepBack(): void {
    if (this.index() < 0) return;
    this.index.update((i) => i - 1);
    this.top();
  }

  private stepForward(): void {
    if (!this.canForward()) return;
    this.index.update((i) => i + 1);
    this.top();
  }

  private top(): void {
    this.document.querySelector('.App__main-view')?.scrollTo({ top: 0 });
  }
}

const isView = (e: NavEntry) => e.kind === 'view';
