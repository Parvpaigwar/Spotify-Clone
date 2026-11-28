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
    <header class="mw-page-head">
      <img class="mw-page-art" src="/theme/pins/candle-turntable.webp" alt="" aria-hidden="true" />
      <div>
        <p class="ytm-kicker">Browse</p>
        <h1>{{ category() ? category() : 'Dig by mood and genre' }}</h1>
        <p class="ytm-sub">{{ category() ? 'Playlists for this one' : 'Pick a tile and see what crawls out.' }}</p>
      </div>
    </header>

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
      @for (group of groups(); track group.title) {
        <section class="App__section ytm-shelf">
          <div class="App__section-header"><h2>{{ group.title }}</h2></div>
          <div class="mw-tiles">
            @for (tile of group.tiles; track tile.title) {
              <button class="mw-tile" [style.--tile]="tile.color" [attr.data-tile]="tile.title" (click)="open(tile)">{{ tile.title }}</button>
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
