import { DOCUMENT, Injectable, effect, inject, signal, untracked } from '@angular/core';
import { VehiclesService } from './vehicles.service';
import { PreferencesService } from '../core/preferences.service';

// Vibes: every song gets a mood, and the site follows it — the vehicle driving along the progress bar
// (vehicles: convertible, party van, scooter, bicycle, chopper) plus a colour tint
// (body[data-mood] → CSS variables in styles.css).
//
// Mood = the song's title keywords → its row's mood (song cards / online rows) → its genre → a stable pick.
// Clicking the ride pill in the Now Playing panel cycles the mood (and vehicle) for that song.
//
// "Your style" (Settings page / gear menu, PreferencesService key `style`): the listener can fix a vehicle + mood.
// While set, songs no longer change the vibe; the pill shows their style, and cycling it updates the saved style.
// null / unset = "Automatic" (the per-song behaviour above).
// (Port of moods.js. Must not inject PlaySongService / NavigationService: UpNextService injects this.)

export const MOODS: Record<string, { label: string; icon: string }> = {
  drive: { label: 'Night Drive', icon: 'fa-solid fa-car-side' },
  party: { label: 'Bone Party', icon: 'fa-solid fa-van-shuttle' },
  moonlit: { label: 'Moonlit', icon: 'fa-solid fa-moon' },
  rain: { label: 'Lo-fi Rain', icon: 'fa-solid fa-bicycle' },
  hellfire: { label: 'Hellfire', icon: 'fa-solid fa-motorcycle' },
};
export const ORDER = Object.keys(MOODS);
export interface RideStyle { vehicle: string; mood: string }

const RULES: [RegExp, string][] = [
  [/lo-?fi|slowed|reverb|\brain|chill|sleep|study|ambient|jazz|classical|acoustic|alternative|indie/i, 'rain'],
  [/rock|metal|punk|grunge|believer|thunder|devil|hell|fire|demon/i, 'hellfire'],
  [/party|danc|club|disco|bass|edm|house|techno|dubstep|electronic|trap|punjabi|bhangra|reggaeton|boogie/i, 'party'],
  [/love|dil\b|ishq|pyaa?r|moon|chand|heart|romantic|r&b|soul|ghazal|sufi|bollywood|indian/i, 'moonlit'],
  [/drive|road|highway|night|car\b|ride|cruise|neon|synth|hip-?hop|rap|pop/i, 'drive'],
];
const VEHICLES_OK = (v: string) => Object.prototype.hasOwnProperty.call(MOODS, v); // vehicles are keyed like the moods
const byRules = (text: string | undefined) => (text ? RULES.find(([re]) => re.test(text))?.[1] : undefined);

const hashPick = (key: string) => {
  let h = 0;
  for (const c of key) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return ORDER[h % ORDER.length];
};

@Injectable({ providedIn: 'root' })
export class MoodsService {
  private readonly document = inject(DOCUMENT);
  private readonly vehicles = inject(VehiclesService);
  private readonly prefs = inject(PreferencesService);

  readonly MOODS = MOODS;

  /** #nowVibe pill content (NowPanelComponent renders it exactly as moods.js did). null = never shown yet. */
  readonly pill = signal<{ icon: string; text: string; title: string } | null>(null);

  private readonly overrides = new Map<string, string>(); // song id -> mood picked with the pill
  private currentSong: any = null;

  constructor() {
    // The saved style changed (Settings, another device after login): show it now, or the song's own vibe again
    effect(() => {
      const style = this.style();
      untracked(() => {
        if (style) this.show(style.mood, style.vehicle);
        else if (this.currentSong) this.show(this.moodFor(this.currentSong));
      });
    });
  }

  /** The listener's fixed style, or null = Automatic. Unknown names (old saves) count as Automatic. */
  style(): RideStyle | null {
    const s = this.prefs.value().style;
    return s && MOODS[s.mood] && VEHICLES_OK(s.vehicle) ? { vehicle: s.vehicle, mood: s.mood } : null;
  }

  setStyle(style: RideStyle | null): void {
    this.prefs.set('style', style ? { vehicle: style.vehicle, mood: style.mood } : null);
  }

  moodFor(song: any): string {
    return (
      this.overrides.get(String(song.id)) ||
      byRules(song.songName) ||
      (MOODS[song.mood] ? song.mood : undefined) ||
      byRules(song.genre) ||
      hashPick(String(song.id))
    );
  }

  // ---------- applying ----------
  // mood: the colours; vehicle: the ride on the road (the same as the mood unless the listener's style mixes them)
  private show(mood: string, vehicle = mood): void {
    const body = this.document.body;
    const recolour = body.dataset['mood'] !== mood && this.vehicles.vehicle() === vehicle;
    body.dataset['mood'] = mood;
    // The vibe's skull: marks the current lyric line (same face as the vehicle's rider)
    body.style.setProperty('--mood-skull', `url("${this.vehicles.riderPicture(vehicle)}")`);
    if (recolour) this.vehicles.vehicle.set(null); // same vehicle, new colours: draw it again
    this.vehicles.setVehicle(vehicle);
    const fixed = Boolean(this.style());
    this.pill.set({
      icon: MOODS[vehicle].icon,
      text: `${this.vehicles.vehicleName(vehicle)} · ${MOODS[mood].label}`,
      title: fixed ? 'Your style (click to change it)' : 'Change the ride for this song',
    });
  }

  // song: an entry from songsLS
  applyVibe(song: any): void {
    this.currentSong = song;
    const style = this.style();
    if (style) return this.show(style.mood, style.vehicle); // the listener's style: every song looks the same
    this.show(this.moodFor(song));
  }

  /** Ride pill click (was the #nowVibe listener in moods.js): next mood for this song, or with a fixed style the
   *  next ride + colours, saved as the new style. */
  cycleVibe(): void {
    const style = this.style();
    if (style) {
      const next = ORDER[(ORDER.indexOf(style.mood) + 1) % ORDER.length];
      return this.setStyle({ vehicle: next, mood: next }); // the effect shows it
    }
    if (!this.currentSong) return;
    const next = ORDER[(ORDER.indexOf(this.moodFor(this.currentSong)) + 1) % ORDER.length];
    this.overrides.set(String(this.currentSong.id), next);
    this.show(next);
  }
}
