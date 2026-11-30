// Pages that open inside the main view: album, artist, playlist, your library, a local playlist, listening stats,
// the Profile page (account + Your style + settings) and playlist import.
// The top bar's ‹ › arrows walk this history; Home closes every page.
import { DOCUMENT, Injectable, computed, inject, signal } from '@angular/core';

// 'settings' is an old name of 'profile' (kept so older callers still land on the Profile page).
export type ViewKind = 'album' | 'artist' | 'playlist' | 'library' | 'local-playlist' | 'stats' | 'profile' | 'settings' | 'import' | 'mix' | 'whats-new' | 'friends' | 'browse' | 'bone-beats'
  // share links + Bone Blend: 'shared-playlist' (id = share token), 'blend' (id = Blend id), 'blend-invite' (id = invite token)
  | 'shared-playlist' | 'blend' | 'blend-invite';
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
    if (!view?.kind || (['album', 'artist', 'playlist', 'mix', 'local-playlist', 'shared-playlist', 'blend', 'blend-invite'].includes(view.kind) && !view.id)) return;
    const cur = this.current();
    if (cur && cur.kind === view.kind && String(cur.id ?? '') === String(view.id ?? '')) return this.top();
    const kept = this.stack().slice(0, this.index() + 1);
    this.stack.set([...kept, view]);
    this.index.set(kept.length);
    this.top();
  }

  /** Swap the page on screen for another one (no new history step): an accepted Blend invite becomes the Blend. */
  replace(view: View): void {
    const i = this.index();
    if (i < 0) return this.open(view);
    this.stack.update((list) => list.map((v, j) => (j === i ? view : v)));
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
