import { Component, computed, inject, signal } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { UiStateService } from '../core/ui-state.service';
import { LikedSongsService } from './liked-songs.service';
import { HomeSongsService } from './home-songs.service';
import { SearchService } from './search.service';
import { OnlineRowsService } from './online-rows.service';
import { SongCardComponent } from './song-card.component';
import { EpisodeCardComponent } from './episode-card.component';
import { BoneLoungeComponent } from './bone-lounge.component';
import { CollectionCardComponent } from './collection-card.component';
import { YtmViewComponent } from './ytm-view.component';
import { ViewService } from './view.service';
import { MixId, MixesService, mixInfo } from './mixes.service';
import { LibraryActionsService } from './library-actions.service';

export type HomeChip = 'all' | 'music' | 'podcasts';

// The "Good night" grid: each one opens its mix page (views.open({ kind: 'mix', id })).
const QUICK_LINKS: { id: MixId; name: string; img: string; cover: string }[] = [
  { id: 'liked', name: 'Liked Songs', img: '/theme/pins/red-headphones.webp', cover: 'cover--pin' },
  { id: 'daily-mix', name: 'Daily Mix', img: '/theme/pins/vinyl-hands.webp', cover: 'cover--pin' },
  { id: 'discover-weekly', name: 'Discover Weekly', img: '/theme/pins/flower-headphones.webp', cover: 'cover--pin' },
  { id: 'for-you', name: 'For You', img: '/theme/pins/orange-headphones.webp', cover: 'cover--pin' },
  { id: 'bollywood-trending', name: 'Bollywood Trending', img: '/theme/boombox.png', cover: 'cover--boombox' },
  { id: 'lofi', name: 'Lofi songs', img: '/theme/walkman.png', cover: 'cover--walkman' },
  { id: 'graveyard-shift', name: 'Graveyard Shift', img: '/theme/pinkskull.png', cover: 'cover--pinkskull' },
  { id: 'episodes', name: 'Your Episodes', img: '/theme/pins/headphones-rock.webp', cover: 'cover--pin' },
];

// Center: main view (old index.html lines 172-311). Host = <main class="App__main-view">.
// Old <template id="songTemplate"> is not rendered: cards are SongCardComponent (div[app-song-card]).
@Component({
  selector: 'main[app-main-view]',
  imports: [SongCardComponent, EpisodeCardComponent, BoneLoungeComponent, CollectionCardComponent, YtmViewComponent, NgTemplateOutlet],
  host: { class: 'App__main-view', '[class.is-detail]': '!!views.current()', '[attr.data-chip]': 'chip()' },
  templateUrl: './main-view.component.html',
})
export class MainViewComponent {
  private readonly ui = inject(UiStateService);
  private readonly likedSongs = inject(LikedSongsService);
  private readonly mixes = inject(MixesService);
  private readonly actions = inject(LibraryActionsService);
  readonly home = inject(HomeSongsService);
  readonly search = inject(SearchService);
  readonly online = inject(OnlineRowsService);
  readonly views = inject(ViewService);

  readonly quickLinks = QUICK_LINKS;

  // ---------- chips ----------
  readonly chips: { id: HomeChip; label: string }[] = [
    { id: 'all', label: 'All' },
    { id: 'music', label: 'Music' },
    { id: 'podcasts', label: 'Podcasts' },
  ];
  readonly chip = signal<HomeChip>('all');

  /** Does a row of this kind show under the current chip? */
  shows(kind: 'music' | 'podcast'): boolean {
    const chip = this.chip();
    return chip === 'all' || (chip === 'music' ? kind === 'music' : kind === 'podcast');
  }

  /** Any podcast row on screen (home shelves of podcasts count too)? */
  readonly podcastsVisible = computed(() =>
    [...this.online.podcastRows(), ...this.online.rows()].some((r) => r.kind() === 'podcast' && !r.hidden()),
  );
  /** While the podcast rows load: "Digging…"; once every source answered with nothing: a friendly empty line. */
  readonly podcastStatus = computed(() =>
    this.online.podcastRows().length ? 'Digging up podcasts…' : 'No podcasts dug up this time. Try again in a bit.',
  );

  pick(chip: HomeChip): void {
    this.chip.set(chip);
    if (chip === 'podcasts') this.online.loadPodcasts();
  }

  // ---------- quick links ----------
  openMix(id: MixId): void {
    this.views.open({ kind: 'mix', id });
  }

  // The small play button plays the mix from its first song (Liked Songs as before); an empty mix opens its page,
  // which says why it's empty.
  async playMix(id: MixId, event: Event): Promise<void> {
    event.stopPropagation();
    if (id === 'liked') return this.likedSongs.likedSongsPlaylist();
    const songs = await this.mixes.load(id).catch(() => []);
    if (!songs.length) return this.openMix(id);
    this.actions.playAll(songs, 0, `Playlist · ${mixInfo(id)?.title || ''}`);
  }

  // Footer "Dig up more songs" → search box (focused by the top bar)
  digUpMore(): void {
    this.ui.focusSearch.update((n) => n + 1);
  }
}
