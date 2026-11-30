// Shuffle + repeat (player bar and the full Now Playing view).
//  - shuffle on: the songs still to come in the context queue are shuffled (PlayQueueService.setShuffle);
//    off: back to their original order. The up-next picker (UpNextService) already samples randomly.
//  - repeat: off → all (the context queue starts again when it runs out) → one (the song replays when it ends).
// Stored in PreferencesService `playback: { shuffle, repeat }` (server + localStorage), mirrored in UiStateService.
import { Injectable, effect, inject, untracked } from '@angular/core';
import { PreferencesService } from '../core/preferences.service';
import { PlayQueueService } from '../core/play-queue.service';
import { UiStateService } from '../core/ui-state.service';

type Repeat = 'off' | 'all' | 'one';
const REPEATS: Repeat[] = ['off', 'all', 'one'];

@Injectable({ providedIn: 'root' })
export class PlaybackModeService {
  private readonly prefs = inject(PreferencesService);
  private readonly queue = inject(PlayQueueService);
  private readonly ui = inject(UiStateService);

  constructor() {
    // Preferences (local copy at startup, then the server's) → UI state + queue order
    effect(() => {
      const p = this.prefs.value().playback;
      const shuffle = !!p?.shuffle;
      const repeat: Repeat = REPEATS.includes(p?.repeat) ? p.repeat : 'off';
      untracked(() => {
        this.ui.shuffle.set(shuffle);
        this.ui.repeat.set(repeat);
        this.queue.setShuffle(shuffle);
      });
    });
  }

  toggleShuffle(): void {
    this.save(!this.ui.shuffle(), this.ui.repeat());
  }

  cycleRepeat(): void {
    this.save(this.ui.shuffle(), REPEATS[(REPEATS.indexOf(this.ui.repeat()) + 1) % REPEATS.length]);
  }

  setRepeat(repeat: Repeat): void {
    if (repeat !== this.ui.repeat()) this.save(this.ui.shuffle(), repeat);
  }

  private save(shuffle: boolean, repeat: Repeat): void {
    this.ui.shuffle.set(shuffle);
    this.ui.repeat.set(repeat);
    this.queue.setShuffle(shuffle);
    this.prefs.set('playback', { shuffle, repeat });
  }
}
