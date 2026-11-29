import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { isApp } from '../core/mode';
import { DeviceMusic } from '../core/device/device-music.service';
import { MOODS_CATEGORY, MoodGroup } from '../core/device/catalog';
import { YtShelf, scrubNames, trackToSong } from '../core/ytmusic';
import { SongCardComponent } from './song-card.component';
import { CollectionCardComponent } from './collection-card.component';
import { SearchService } from './search.service';
import { ViewService } from './view.service';

// Browse (the folder button in the search bar): genres, moods and charts.
//  - app (on the device): the catalog's own "Moods & genres" tiles (each opens its page of playlists, view id =
//    the tile's params) and the charts page;
//  - website, or when the device can't reach the catalog: Marrow's curated tiles, each runs a search.
/** One retry: on a busy connection a catalog call can time out once (failures aren't cached). */
const once = async <T>(call: () => Promise<T>): Promise<T> => {
  try {
    return await call();
  } catch {
    return call();
  }
};

interface Tile { title: string; color: string; params?: string; query?: string }
interface Group { title: string; tiles: Tile[] }
/** A tile as drawn: its skeleton cut-out (public/theme/browse, see CREDITS.md there) and a one-line vibe. */
interface ShownTile extends Tile { art: string; blurb: string }

// Bone art per vibe. Catalog tiles (app mode) have their own titles ("Feel good", "Dance & electronic",
// "Indian classical"…), so each art is picked by the first pattern that matches the title; order matters
// (specific genres before broad ones: "K-pop" before "pop", "Indian classical" before "Indian").
const ART: { key: string; match: RegExp; blurb: string }[] = [
  { key: 'lo-fi', match: /lo-?fi/i, blurb: 'Tape hiss and hollow eyes' },
  { key: 'k-pop', match: /\b[kjc]-?pop\b/i, blurb: 'Choreographed rattling' },
  { key: 'hip-hop', match: /hip.?hop|rap\b|trap\b/i, blurb: 'Beats on the bone drum' },
  { key: 'r-and-b', match: /r\s?&\s?b|r'?n'?b|soul|funk/i, blurb: 'Slow, close, a little creaky' },
  { key: 'sufi', match: /sufi|ghazal|qawwal/i, blurb: 'The daf keeps the spin going' },
  { key: 'devotional', match: /devotion|spiritual|gospel|christian|bhakti|bhajan|worship/i, blurb: 'Eyes up to the sky' },
  { key: 'metal', match: /metal|punk|hardcore|grunge/i, blurb: 'Things that crawl out' },
  { key: 'rock', match: /rock/i, blurb: 'Riffs straight from the ribcage' },
  { key: 'edm', match: /edm|electronic|dance|house|techno|trance/i, blurb: 'Fully electrified' },
  { key: 'jazz', match: /jazz|blues|swing/i, blurb: 'Walking bass, walking dead' },
  { key: 'classical', match: /classical|orchestr|instrumental|carnatic|hindustani|opera|piano/i, blurb: 'First violin, last breath' },
  { key: 'punjabi', match: /punjabi|bhangra|haryanvi|bhojpuri|regional/i, blurb: 'Bhangra in the boneyard' },
  { key: 'indie', match: /indie|alternative/i, blurb: 'Two skeletons, one bench' },
  { key: 'bollywood', match: /bollywood|hindi|indian|filmi|soundtrack|musical/i, blurb: 'Filmi bones, full drama' },
  { key: 'country', match: /country|americana|folk|acoustic/i, blurb: 'Banjo in the dust' },
  { key: 'pop', match: /pop/i, blurb: 'Hats bigger than the hook' },
  { key: 'fandango', match: /latin|reggae|caribbean|afro|african|arabic|world|family|kids/i, blurb: 'Everybody up, even grandpa' },
  { key: 'sleep', match: /sleep|bedtime/i, blurb: 'Rest in peace (and bass)' },
  { key: 'chill', match: /chill|relax|calm|monsoon|rain/i, blurb: 'Feet up on the tombstone' },
  { key: 'party', match: /party|celebrat|wedding|fiesta|holiday|festiv|christmas|hanukkah|diwali|eid|new year/i, blurb: 'Rattle till sunrise' },
  { key: 'romance', match: /romanc|love|valentine/i, blurb: 'Down on one bony knee' },
  { key: 'sad', match: /sad|heartbreak|melanchol|blue/i, blurb: 'For a hollow chest' },
  { key: 'workout', match: /workout|gym|fitness|running|pump/i, blurb: 'Leg day, every day' },
  { key: 'focus', match: /focus|study|concentrat/i, blurb: 'Quiet in the crypt' },
  { key: 'night-drive', match: /drive|commute|travel|road|night/i, blurb: 'Pedal through the graveyard shift' },
];
/** Extra skeletons for titles nothing matches ("Decades", "Gujarati"…). */
const SPARE = [
  { key: 'sombrero', blurb: 'Dig in' },
  { key: 'general', blurb: 'Marching orders' },
  { key: 'headphones', blurb: 'Turn it up' },
  { key: 'fandango', blurb: 'Everybody up, even grandpa' },
];
const BLURB = new Map([...ART, ...SPARE].map((a) => [a.key, a.blurb]));
const ALL_KEYS = [...new Set([...ART, ...SPARE].map((a) => a.key))];
const hash = (s: string) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);
/** Lower is a better owner of a vibe: the title names it ("Country & Americana" for country, not "Folk & acoustic"), then shorter. */
const bare = (s: string) => s.toLowerCase().replace(/[^a-z]/g, '');
const rank = (title: string, key: string) => (bare(title).includes(bare(key)) ? 0 : 1000) + title.length;
/**
 * Art for each tile of a group. Each vibe's own skeleton goes to the tile that names it most plainly (see rank:
 * "Hip-hop" beats "Desi hip-hop"). Other tiles of that vibe take another matching vibe or repeat theirs (a repeat beats
 * a wrong picture, but never right next to itself); tiles with no vibe ("Decades", "Gujarati"…) take a skeleton not on the group yet, stable per title.
 */
const artsFor = (titles: string[]): { art: string; blurb: string }[] => {
  const matches = titles.map((t) => ART.filter((a) => a.match.test(t)).map((a) => a.key));
  const keys: (string | undefined)[] = titles.map(() => undefined);
  const used = new Set<string>();
  const owners = new Map<string, number>();
  matches.forEach((m, i) => {
    if (!m.length) return;
    const o = owners.get(m[0]);
    if (o === undefined || rank(titles[i], m[0]) < rank(titles[o], m[0])) owners.set(m[0], i);
  });
  owners.forEach((i, key) => ((keys[i] = key), used.add(key)));
  titles.forEach((title, i) => {
    if (keys[i]) return;
    const h = hash(title);
    const spares = SPARE.map((_, j) => SPARE[(h + j) % SPARE.length].key);
    const others = ALL_KEYS.map((_, j) => ALL_KEYS[(h + j) % ALL_KEYS.length]);
    const free = () => [...spares, ...others].find((k) => !used.has(k)) ?? spares[0];
    // a tile with a vibe keeps a picture of that vibe (a repeat beats a wrong one), unless the tile next to it
    // already shows it; others take a free skeleton
    const repeat = matches[i][0];
    keys[i] = matches[i].find((k) => !used.has(k)) ?? (repeat && keys[i - 1] !== repeat && keys[i + 1] !== repeat ? repeat : free());
    used.add(keys[i]!);
  });
  return keys.map((key, i) => ({ art: `/theme/browse/${key}.webp`, blurb: BLURB.get(matches[i][0] ?? key!) ?? '' }));
};
/** Round head before each group title, like the home rows. */
const GROUP_SKULLS = ['/theme/pins/dancing.webp', '/theme/pins/vinyl-skull.webp', '/theme/pins/headphones-rock.webp'];

const CURATED: Group[] = [
  {
    title: 'Moods & moments',
    tiles: [
      { title: 'Chill', query: 'chill songs', color: '#a4c5ff' },
      { title: 'Party', query: 'party hits', color: '#c6ff3d' },
      { title: 'Romance', query: 'romantic songs', color: '#ff4fa3' },
      { title: 'Sad', query: 'sad songs', color: '#7d8bff' },
      { title: 'Workout', query: 'workout songs', color: '#ff5a1f' },
      { title: 'Focus', query: 'focus music', color: '#3ee0d0' },
      { title: 'Sleep', query: 'sleep music', color: '#6b3fb0' },
      { title: 'Night drive', query: 'night drive songs', color: '#ff7ad9' },
    ],
  },
  {
    title: 'Genres',
    tiles: [
      { title: 'Bollywood', query: 'bollywood hits', color: '#ffc200' },
      { title: 'Punjabi', query: 'punjabi hits', color: '#ff8a00' },
      { title: 'Hip-Hop', query: 'hip hop hits', color: '#e24b00' },
      { title: 'Pop', query: 'pop hits', color: '#ff4fa3' },
      { title: 'Rock', query: 'rock classics', color: '#d42a2a' },
      { title: 'Metal', query: 'metal songs', color: '#8a8a99' },
      { title: 'EDM', query: 'edm hits', color: '#00e0ff' },
      { title: 'Lo-fi', query: 'lofi songs', color: '#3ee0d0' },
      { title: 'Jazz', query: 'jazz classics', color: '#c99b5b' },
      { title: 'Classical', query: 'classical music', color: '#e6d8b8' },
      { title: 'Indie', query: 'indie songs', color: '#8bd36f' },
      { title: 'K-Pop', query: 'kpop hits', color: '#ff9ccf' },
      { title: 'Sufi', query: 'sufi songs', color: '#b07cff' },
      { title: 'Devotional', query: 'devotional songs', color: '#ffb347' },
      { title: 'R&B', query: 'r&b hits', color: '#9b6bff' },
      { title: 'Country', query: 'country hits', color: '#d9a55b' },
    ],
  },
];

@Component({
  selector: 'section[app-browse-page]',
  host: { class: 'mw-page mw-browse' },
  imports: [SongCardComponent, CollectionCardComponent],
  template: `
    @if (category()) {
      <header class="mw-page-head">
        <img class="mw-page-art" src="/theme/pins/candle-turntable.webp" alt="" aria-hidden="true" />
        <div>
          <p class="ytm-kicker">Browse</p>
          <h1>{{ category() }}</h1>
          <p class="ytm-sub">Playlists for this one</p>
        </div>
      </header>
    } @else {
      <header class="mw-browse-hero">
        <div class="mw-browse-hero-text">
          <p class="ytm-kicker">Browse</p>
          <h1>Dig by mood and genre</h1>
          <p class="ytm-sub">Pick a tile and see what crawls out.</p>
        </div>
        <img class="mw-browse-hero-art" src="/theme/browse/house-band.webp" alt="" aria-hidden="true" />
      </header>
    }

    @if (loading()) {
      <p class="App__search-status">Digging it up…</p>
    } @else if (params()) {
      @for (shelf of shelves(); track $index) {
        <section class="App__section App__your-shows App__section--expanded ytm-shelf">
          <div class="App__section-header"><h2>{{ shelf.title || 'More' }}</h2></div>
          <div class="App__section-grid-container songRow ytm-row">
            @for (t of shelf.tracks; track t.videoId) {<div app-song-card [song]="song(t)"></div>}
            @for (item of shelf.collections; track item.browseId) {<div app-collection-card [item]="item"></div>}
          </div>
        </section>
      } @empty {
        <p class="App__search-status is-empty">Nothing in here. Try another tile.</p>
      }
    } @else {
      @for (group of shown(); track group.title; let g = $index) {
        <section class="App__section ytm-shelf mw-bone-group">
          <div class="App__section-header"><h2><img class="App__section-skull" [src]="groupSkull(g)" alt="" aria-hidden="true" />{{ group.title }}</h2></div>
          <div class="mw-tiles">
            @for (tile of group.tiles; track tile.title) {
              <button class="mw-tile" [style.--tile]="tile.color" [attr.data-tile]="tile.title" (click)="open(tile)">
                <span class="mw-tile-text"><span class="mw-tile-title">{{ tile.title }}</span><span class="mw-tile-blurb">{{ tile.blurb }}</span></span>
                <img class="mw-tile-art" [src]="tile.art" alt="" aria-hidden="true" loading="lazy" decoding="async" />
              </button>
            }
          </div>
        </section>
      }
      @for (shelf of charts(); track $index) {
        <section class="App__section App__your-shows ytm-shelf mw-charts">
          <div class="App__section-header"><h2>{{ shelf.title || 'Charts' }}</h2><span class="App__search-note">charts</span></div>
          <div class="App__section-grid-container songRow ytm-row">
            @for (item of shelf.collections.slice(0, 12); track item.browseId) {<div app-collection-card [item]="item"></div>}
          </div>
        </section>
      }
    }
  `,
})
export class BrowsePageComponent {
  private readonly views = inject(ViewService);
  private readonly search = inject(SearchService);
  private readonly device = isApp ? inject(DeviceMusic) : null;

  protected readonly params = computed(() => {
    const v = this.views.current();
    return v?.kind === 'browse' && v.id ? String(v.id) : null;
  });
  protected readonly category = computed(() => (this.params() ? this.views.current()?.title || '' : ''));
  protected readonly loading = signal(false);
  protected readonly groups = signal<Group[]>(CURATED);
  protected readonly shown = computed(() =>
    this.groups().map((g) => {
      const arts = artsFor(g.tiles.map((t) => t.title));
      return { title: g.title, tiles: g.tiles.map((t, i): ShownTile => ({ ...t, ...arts[i] })) };
    }),
  );
  protected readonly groupSkull = (i: number) => GROUP_SKULLS[i % GROUP_SKULLS.length];
  protected readonly charts = signal<YtShelf[]>([]);
  protected readonly shelves = signal<YtShelf[]>([]);
  protected readonly song = (t: any) => trackToSong(t);

  constructor() {
    effect(() => {
      const params = this.params();
      untracked(() => (params ? this.loadCategory(params) : this.loadTop()));
    });
  }

  private async loadTop(): Promise<void> {
    if (!this.device) return; // website: curated tiles
    this.loading.set(true);
    try {
      const [moods, charts] = await Promise.all([
        once(() => this.device.catalog.moodsAndGenres()),
        this.device.catalog.browse('FEmusic_charts').catch(() => ({ sections: [] as YtShelf[] })),
      ]);
      if (moods.length)
        this.groups.set(
          scrubNames(moods).map((g: MoodGroup) => ({ title: g.title, tiles: g.tiles.map((t) => ({ title: t.title, params: t.params, color: t.color || '#a45bff' })) })),
        );
      this.charts.set(scrubNames(charts.sections as YtShelf[]).filter((s) => s.collections.length));
    } catch (e) {
      console.warn('[browse] moods & genres failed, using curated tiles:', e?.message || e);
      // no device engine here (e.g. a dev server without the proxy): curated tiles
    } finally {
      this.loading.set(false);
    }
  }

  private async loadCategory(params: string): Promise<void> {
    if (!this.device) return;
    this.loading.set(true);
    this.shelves.set([]);
    try {
      const { sections } = await once(() => this.device.catalog.browse(MOODS_CATEGORY, params));
      if (this.params() === params) this.shelves.set(scrubNames(sections as YtShelf[]).filter((s) => s.tracks.length || s.collections.length));
    } catch (e) {
      console.warn('[browse] category failed:', e?.message || e);
      this.shelves.set([]);
    } finally {
      this.loading.set(false);
    }
  }

  protected open(tile: Tile): void {
    if (tile.params) return this.views.open({ kind: 'browse', id: tile.params, title: tile.title });
    this.views.home(); // results show on the home page
    this.search.searchFor(tile.query || tile.title);
  }
}
