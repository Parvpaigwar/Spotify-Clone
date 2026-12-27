// The features hub's tiles (browse/features/*, 2026-12-05, user: "show these somewhere easier to reach").
// ONE typed list used by the hub sheet (features-hub.component.ts), the "Your tools" strip in Your Library
// (features-strip.component.ts) and the Profile page's "All features" row. Same in Web and App mode.
//
// Adding a tile = one entry here: an id (also `data-feature` on the tile, for tests), a Font Awesome icon, a short
// label (+ an optional longer `sub` for screen readers / the title tooltip), the action (gets the app Injector, so
// any service can be reached: `inj.get(MyService).open()`), and optionally `show` (hide it, e.g. admins only),
// `badge` (a dot = true, a number, or nothing) and `busy`. Tiles keep their order; `strip: true` also puts the tile
// in the Your Library strip.
import { Injector } from '@angular/core';
import { ViewService } from '../view.service';
import { AccountService } from '../../core/account.service';
import { WhatsNewService } from '../whats-new.service';
import { BlendEntryService } from '../blend/blend-entry.service';
import { JamService } from '../../jam/jam.service';
import { ReportsService } from '../reports/reports.service';
import { AdminApiService } from '../admin/admin-api.service';
import { SleepTimerService } from '../../playback/sleep-timer/sleep-timer.service';
import { EqualizerService } from '../../playback/equalizer/equalizer.service';
import { DownloadsService } from '../../playback/downloads/downloads.service';
import { LocalMusicService } from '../local-music/local-music.service';

export interface FeatureTile {
  id: string;
  /** Font Awesome classes, e.g. 'fa-solid fa-chart-bar'. */
  icon: string;
  label: string | ((inj: Injector) => string);
  /** One line about it (tooltip + aria-label). */
  sub?: string;
  action: (inj: Injector) => void;
  /** Shown only when this answers true (default: always). Read inside a template: signals are tracked. */
  show?: (inj: Injector) => boolean;
  /** true = a dot, a number > 0 = a count badge, falsy = nothing. */
  badge?: (inj: Injector) => boolean | number;
  /** The action is running (the tile is disabled meanwhile). */
  busy?: (inj: Injector) => boolean;
  /** Also in the compact Your Library strip. */
  strip?: boolean;
}

const views = (inj: Injector) => inj.get(ViewService);

/** Profile page, scrolled to one of its cards (Your style, App icon) with a short glow so the eye finds it.
 *  `expand` = a button to press once there (the App icon row opens its grid). */
function openProfileAt(id: string, expand?: string): (inj: Injector) => void {
  return (inj) => {
    views(inj).open({ kind: 'profile' });
    let tries = 0;
    const go = () => {
      const el = document.getElementById(id);
      if (!el) return void (++tries < 20 && setTimeout(go, 50));
      const btn = expand ? (document.getElementById(expand) as HTMLButtonElement | null) : null;
      if (btn && btn.getAttribute('aria-expanded') !== 'true') btn.click();
      el.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
      el.classList.remove('is-spotlit');
      void el.offsetWidth;
      el.classList.add('is-spotlit');
      setTimeout(() => el.classList.remove('is-spotlit'), 1800);
    };
    setTimeout(go, 120); // after ViewService's own scroll-to-top
  };
}

export const FEATURE_TILES: FeatureTile[] = [
  {
    id: 'vibe', icon: 'fa-solid fa-wand-magic-sparkles', label: 'Set vibe', sub: 'Your style: ride and colours', strip: true,
    action: openProfileAt('styleSetting'),
  },
  {
    id: 'app-icon', icon: 'fa-solid fa-icons', label: 'App icon', sub: 'Pick the icon on your home screen',
    action: openProfileAt('appIconSetting', 'appIconRow'),
  },
  {
    id: 'downloads', icon: 'fa-solid fa-circle-down', label: 'Downloads', sub: 'Songs saved on this phone, play them offline', strip: true,
    action: (inj) => inj.get(DownloadsService).open(),
  },
  {
    id: 'local-music', icon: 'fa-solid fa-mobile-screen-button', label: 'On this phone', sub: 'Play the songs already saved on your phone', strip: true,
    action: (inj) => inj.get(LocalMusicService).open(),
  },
  {
    id: 'equalizer', icon: 'fa-solid fa-sliders', label: 'Equalizer', sub: 'Bass, bands and presets', strip: true,
    action: (inj) => inj.get(EqualizerService).open(),
    badge: (inj) => !!inj.get(EqualizerService).settings().on,
  },
  {
    id: 'sleep', icon: 'fa-solid fa-moon', sub: 'Stop the music after a while',
    label: (inj) => { const t = inj.get(SleepTimerService); return t.active() ? t.label() : 'Sleep timer'; },
    action: (inj) => inj.get(SleepTimerService).openPicker(), strip: true,
    badge: (inj) => inj.get(SleepTimerService).active(),
  },
  {
    id: 'stats', icon: 'fa-solid fa-chart-bar', label: 'Stats', sub: 'What you really listened to', strip: true,
    action: (inj) => views(inj).open({ kind: 'stats' }),
  },
  {
    id: 'import', icon: 'fa-solid fa-file-import', label: 'Import', sub: 'Bring your playlists over', strip: true,
    action: (inj) => views(inj).open({ kind: 'import' }),
  },
  {
    id: 'whats-new', icon: 'fa-regular fa-bell', label: "What's new", sub: 'New releases from artists you play',
    action: (inj) => views(inj).open({ kind: 'whats-new' }),
    badge: (inj) => inj.get(WhatsNewService).hasNew(),
  },
  {
    id: 'blend', icon: 'fa-solid fa-bone', label: 'Bone Blend', sub: "One playlist from your taste and your friends'", strip: true,
    action: (inj) => void inj.get(BlendEntryService).create(),
    busy: (inj) => inj.get(BlendEntryService).busy(),
  },
  {
    id: 'jam', icon: 'fa-solid fa-headphones', label: (inj) => (inj.get(JamService).inJam() ? 'Your Jam' : 'Jam'),
    sub: 'Listen together with friends, in real time', strip: true,
    // not in a Jam → the Jam page: Start one, or join a friend's by pasting the invite link (stays in the app)
    action: (inj) => (inj.get(JamService).inJam() ? void inj.get(JamService).start() : views(inj).open({ kind: 'jam', title: 'Jam' })),
    busy: (inj) => inj.get(JamService).busy(),
  },
  {
    id: 'friends', icon: 'fa-solid fa-user-group', label: 'Friends', sub: 'What your friends are playing', strip: true,
    action: (inj) => views(inj).open({ kind: 'friends' }),
  },
  {
    id: 'report', icon: 'fa-solid fa-bug', label: 'Report a bug', sub: 'Report a bug or suggest something to the people who build Marrow',
    action: (inj) => inj.get(ReportsService).open(),
  },
  {
    id: 'my-reports', icon: 'fa-regular fa-envelope', label: 'My reports', sub: 'Status and our answers',
    action: (inj) => inj.get(ReportsService).openMine(),
    badge: (inj) => inj.get(ReportsService).unreadReplies() > 0,
  },
  {
    id: 'admin', icon: 'fa-solid fa-skull', label: 'Admin', sub: "Who joined and what's happening in Marrow",
    action: (inj) => views(inj).open({ kind: 'admin' }),
    show: (inj) => !!inj.get(AccountService).user()?.isAdmin,
    badge: (inj) => inj.get(AdminApiService).newReports(),
  },
];
