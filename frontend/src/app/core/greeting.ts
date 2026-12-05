// Home greeting by the listener's own clock (2026-12-05; was a fixed "Good night"). Shared by the phone home
// (browse/m-home) and the desktop home (browse/main-view): `greeting` = "Good evening, Parv", `tagline` = one bone
// line for that part of the day, picked once per part per page load (stable while the app stays open).
// The time is the device's local time (`new Date().getHours()`, the phone's own clock and timezone). A minute timer
// (outside Angular's zone; the signals only change when the part of the day does) + visibilitychange / resume keep
// it right when the app stays open across a boundary.
import { DestroyRef, Injectable, NgZone, computed, inject, signal } from '@angular/core';
import { AccountService } from './account.service';

export type DayPart = 'morning' | 'afternoon' | 'evening' | 'night';

/** 5–11 morning, 12–16 afternoon, 17–20 evening, 21–4 night. */
export function dayPart(hour: number): DayPart {
  if (hour >= 5 && hour < 12) return 'morning';
  if (hour >= 12 && hour < 17) return 'afternoon';
  if (hour >= 17 && hour < 21) return 'evening';
  return 'night';
}

const TITLES: Record<DayPart, string> = {
  morning: 'Good morning',
  afternoon: 'Good afternoon',
  evening: 'Good evening',
  night: 'Good night',
};

export const TAGLINES: Record<DayPart, readonly string[]> = {
  morning: [
    'Rise and shine, sleepy bones',
    'Coffee for you, calcium for us',
    'Early start? Your skeleton is already up',
    'Shake the night out of your bones',
  ],
  afternoon: [
    'Half the day down, plenty of songs left',
    'Something to rattle the afternoon slump',
    'Lunch is over. The bones want a beat',
    'A little music to keep the joints moving',
  ],
  evening: [
    'Sun’s going down, volume’s going up',
    'Kick off your shoes, keep your bones',
    'The best songs come out after dark',
    'Wind down, or warm up. Your call',
  ],
  night: [
    'The dead walk at night, so for us it’s good morning',
    'Late shift for the skeleton crew',
    'Quiet streets, loud headphones',
    'Can’t sleep? Neither can we',
  ],
};

/** A short first name for the greeting: the shown name / username, first word, letters only, ≤ 12 characters. */
export function greetName(raw: string | null | undefined): string {
  const word = (raw || '').trim().split(/[\s_.@\-+0-9]+/).find(Boolean) || '';
  if (word.length < 2 || word.length > 12 || /^(guest|e2e|test)$/i.test(word)) return '';
  return word[0].toUpperCase() + word.slice(1);
}

@Injectable({ providedIn: 'root' })
export class GreetingService {
  private readonly account = inject(AccountService);
  private readonly part = signal<DayPart>(dayPart(new Date().getHours()));
  /** One tagline per part of the day, chosen the first time that part is shown in this page load. */
  private readonly picked = new Map<DayPart, string>();

  readonly greeting = computed(() => {
    const u = this.account.user();
    const name = greetName(u?.displayName || u?.username);
    return name ? `${TITLES[this.part()]}, ${name}` : TITLES[this.part()];
  });
  readonly tagline = computed(() => {
    const part = this.part();
    if (!this.picked.has(part)) {
      const list = TAGLINES[part];
      this.picked.set(part, list[Math.floor(Math.random() * list.length)]);
    }
    return this.picked.get(part)!;
  });

  constructor() {
    const zone = inject(NgZone);
    const check = () => {
      const next = dayPart(new Date().getHours());
      if (next !== this.part()) zone.run(() => this.part.set(next));
    };
    const onVisible = () => document.visibilityState === 'visible' && check();
    let timer = 0;
    zone.runOutsideAngular(() => {
      timer = window.setInterval(check, 60_000);
      document.addEventListener('visibilitychange', onVisible);
      window.addEventListener('focus', check);
    });
    inject(DestroyRef).onDestroy(() => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', check);
    });
  }
}
