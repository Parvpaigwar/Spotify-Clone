import { Injectable, Injector, afterNextRender, computed, inject, signal } from '@angular/core';
import { PreferencesService } from '../../core/preferences.service';

export type HomeStyle = 'classic' | 'bubbles';

const LS = 'marrowHomeStyleLS';
const isStyle = (v: unknown): v is HomeStyle => v === 'classic' || v === 'bubbles';

// Home style (Profile → Settings → "Home style: Classic / Bubbles", home-style-setting.component.ts).
// Bubbles = every song section of the home (phone + desktop) is drawn as a bubble cloud (bubble-cloud.component.ts)
// instead of its rows / lists / cards; which sections: home-viz.service.ts format(). Classic = the home exactly as
// before. Saved as the preference key `homeStyle` (per account on the server, backend ALLOWED_KEYS) and in
// localStorage marrowHomeStyleLS (logged out / guests, and the value at startup before the server answers).
// A switch happens live: one cross-fade of the page (View Transitions where the browser has them), no reload.
@Injectable({ providedIn: 'root' })
export class HomeStyleService {
  private readonly prefs = inject(PreferencesService);
  private readonly injector = inject(Injector);
  private readonly local = signal<HomeStyle>(readLocal());

  /** The account's choice (server / local preferences copy), else this device's. */
  readonly style = computed<HomeStyle>(() => {
    const v = this.prefs.value()['homeStyle'];
    return isStyle(v) ? v : this.local();
  });
  readonly bubbles = computed(() => this.style() === 'bubbles');

  set(style: HomeStyle): void {
    if (style === this.style()) return;
    const apply = () => {
      this.local.set(style);
      try {
        localStorage.setItem(LS, style);
      } catch {}
      this.prefs.set('homeStyle', style);
    };
    const doc = document as Document & { startViewTransition?: (cb: () => void | Promise<void>) => unknown };
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!doc.startViewTransition || still) return apply();
    document.documentElement.classList.add('is-home-style-switch'); // src/bubbles.css: the cross-fade's timing
    // the new home must be in the DOM when the browser takes the "after" picture: wait for Angular's next render
    const vt = doc.startViewTransition(
      () =>
        new Promise<void>((done) => {
          apply();
          afterNextRender(() => done(), { injector: this.injector });
          setTimeout(done, 400); // never hold the page frozen if no render comes
        }),
    ) as { finished?: Promise<void> };
    vt.finished?.finally(() => document.documentElement.classList.remove('is-home-style-switch'));
  }
}

function readLocal(): HomeStyle {
  try {
    const v = localStorage.getItem(LS);
    return isStyle(v) ? v : 'classic';
  } catch {
    return 'classic';
  }
}
