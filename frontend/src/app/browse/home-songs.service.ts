import { Injectable, WritableSignal, inject, signal } from '@angular/core';
import { SongData } from '../core/models';
import { StorageService } from '../core/storage.service';

// Port of renderSongs / homeSongsCards in homeSongsCards.js (card building itself: song-card.component.ts).

export interface LocalRow {
  title: string;
  skull: string; // /theme/pins/… picture before the title
  containerId: string; // old #songContainer … ids (kept, other code / CSS may look for them)
  songs: SongData[];
  expanded: WritableSignal<boolean>;
}

function shuffleArray(array: any[]) {
  for (let i = array.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [array[i], array[j]] = [array[j], array[i]]; // Swap elements
  }
}

const ROW_INFO = [
  { title: 'Made for you', skull: '/theme/pins/orange-headphones.webp', containerId: 'songContainer', mood: 'drive' },
  { title: 'Your top mixes', skull: '/theme/pins/vinyl-hands.webp', containerId: 'songContainersecond', mood: 'party' },
  { title: 'Top Bollywood Songs', skull: '/theme/pins/coffee-headphones.webp', containerId: 'songContainerThird', mood: 'moonlit' },
  { title: 'Hollywood x Bollywood Mash-Ups', skull: '/theme/pins/dancing-earbuds.webp', containerId: 'songContainerFourth', mood: 'rain' },
  { title: 'Top Hollywood Songs', skull: '/theme/pins/hoodie-coffee.webp', containerId: 'songContainerFivth', mood: 'drive' },
];

@Injectable({ providedIn: 'root' })
export class HomeSongsService {
  private readonly storage = inject(StorageService);

  /** The 5 local rows in page order (rendered by the main view, below the listener's personal and online rows).
   *  The order of the rows is shuffled on every load, like the songs inside each row. */
  readonly rows = signal<LocalRow[]>([]);

  // Shuffle a list and "render" it into a row. `mood`: the row's vibe (see moods service)
  private renderSongs(songs: SongData[], info: (typeof ROW_INFO)[number]): LocalRow {
    shuffleArray(songs);
    const rowSongs: SongData[] = [];
    songs.forEach((rowSong) => {
      const song = { ...rowSong, mood: info.mood };
      rowSongs.push(song);
      this.storage.saveSong(song); // so liked songs / startup song work before any click
    });
    return { title: info.title, skull: info.skull, containerId: info.containerId, songs: rowSongs, expanded: signal(false) };
  }

  homeSongsCards(songs: SongData[], songs2: SongData[], songs3: SongData[], songs4: SongData[], songs5: SongData[]) {
    if (!songs) {
      return false;
    }
    const rows = [songs, songs2, songs3, songs4, songs5].map((list, i) => this.renderSongs(list, ROW_INFO[i]));
    shuffleArray(rows);
    this.rows.set(rows);
  }
}
