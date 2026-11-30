// Pages that open inside the main view: album, artist, playlist, your library, a local playlist, listening stats,
// the Profile page (account + Your style + settings), playlist import and the admin overview (staff only).
// The top bar's ‹ › arrows walk this history; Home closes every page.
import { DOCUMENT, Injectable, computed, inject, signal } from '@angular/core';

// 'settings' is an old name of 'profile' (kept so older callers still land on the Profile page).
export type ViewKind = 'album' | 'artist' | 'playlist' | 'library' | 'local-playlist' | 'stats' | 'profile' | 'settings' | 'import' | 'mix' | 'whats-new' | 'friends' | 'browse' | 'bone-beats' | 'admin';
export interface View {
  kind: ViewKind;
  id?: string | number;
  title?: string;
}

@Injectable({ providedIn: 'root' })
export class ViewService {
  private readonly document = inject(DOCUMENT);
  private readonly stack = signal<View[]>([]);
  private readonly index = signal(-1);

  /** The page on screen, or null = the home page. */
  readonly current = computed(() => (this.index() >= 0 ? this.stack()[this.index()] : null));
  readonly canBack = computed(() => this.index() >= 0);
  readonly canForward = computed(() => this.index() < this.stack().length - 1);

  open(view: View): void {
    if (view?.kind === 'settings') view = { ...view, kind: 'profile' };
    if (!view?.kind || (['album', 'artist', 'playlist', 'mix', 'local-playlist'].includes(view.kind) && !view.id)) return;
    const cur = this.current();
    if (cur && cur.kind === view.kind && String(cur.id ?? '') === String(view.id ?? '')) return this.top();
    const kept = this.stack().slice(0, this.index() + 1);
    this.stack.set([...kept, view]);
    this.index.set(kept.length);
    this.top();
  }

  back(): void {
    if (this.index() < 0) return;
    this.index.update((i) => i - 1);
    this.top();
  }

  forward(): void {
    if (!this.canForward()) return;
    this.index.update((i) => i + 1);
    this.top();
  }

  /** Back to the home page (history kept for ›). */
  home(): void {
    this.index.set(-1);
    this.top();
  }

  private top(): void {
    this.document.querySelector('.App__main-view')?.scrollTo({ top: 0 });
  }
}
