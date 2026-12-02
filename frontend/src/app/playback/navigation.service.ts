// Port of the old forwardButton.js, backwardButton.js, pauseButton.js and the playback wiring in main.js
// (currentSong, nextFromUser, onEnded → forward, onPlayStateChange → icon + body.is-playing, media session).
import { DOCUMENT, Injectable, inject } from '@angular/core';
import { StorageService } from '../core/storage.service';
import { UiStateService } from '../core/ui-state.service';
import { PlayQueueService } from '../core/play-queue.service';
import { UpNextService } from '../core/up-next.service';
import { LibraryCopyService } from '../core/library-copy.service';
import { TasteService } from '../core/taste.service';
import { PlayerService } from './player.service';
import { PlaySongService } from './play-song.service';
import { MediaSessionService } from './media-session.service';
import { PlaybackModeService } from './playback-mode.service';
import { SessionHistoryService } from './session-history.service';

@Injectable({ providedIn: 'root' })
export class NavigationService {
  private readonly document = inject(DOCUMENT);
  private readonly storage = inject(StorageService);
  private readonly ui = inject(UiStateService);
  private readonly queue = inject(PlayQueueService);
  private readonly upNext = inject(UpNextService);
  private readonly library = inject(LibraryCopyService);
  private readonly taste = inject(TasteService);
  private readonly player = inject(PlayerService);
  private readonly songs = inject(PlaySongService);
  private readonly mediaSession = inject(MediaSessionService);
  private readonly modes = inject(PlaybackModeService);
  private readonly session = inject(SessionHistoryService); // created at startup: applies the saved shuffle / repeat

  private initialized = false;
  /** Jam (jam/jam.service.ts): Next / Previous / a song's end while listening together. true = the Jam handled it
   *  (it follows the shared song, or takes the Jam queue), so nothing happens locally. */
  private jamGate: ((action: 'next' | 'previous' | 'ended') => boolean) | null = null;
  setJamGate = (gate: ((action: 'next' | 'previous' | 'ended') => boolean) | null) => (this.jamGate = gate);

  // Next song:
  //  1. "Play next" songs, then the active playlist queue (e.g. Liked Songs) — PlayQueueService
  //  2. otherwise the up-next picker (UpNextService): session-aware, artist-diverse, learns from skips
  // Shuffle reorders the context queue itself (PlayQueueService.setShuffle); repeat all loops it.
  // Page hidden (phone locked, other tab): YouTube songs can't start, so only <audio> songs are picked;
  // queued YouTube songs stay in the queue for when the page is visible again. Nothing left → just stop.
  forwardButton = () => {
    const hidden = document.visibilityState === 'hidden';
    const songs = hidden ? this.storage.getSongsFromLS() : null;
    // After going back with Previous: first the songs we had already played after this one (SessionHistoryService)
    const ahead = this.session.forward(hidden ? (id) => this.library.playsInBackground(id, songs) : undefined);
    if (ahead !== undefined) {
      this.songs.playSong(ahead, { fromHistory: true });
      return;
    }
    const queued = this.queue.nextInQueue(hidden ? (id) => this.library.playsInBackground(id, songs) : undefined, {
      loop: this.ui.repeat() === 'all', // repeat all: the context queue starts again (PlayQueueService)
    });
    if (queued !== undefined) {
      this.songs.playSong(queued);
      return;
    }
    const next = this.upNext.pickNext({ backgroundOnly: hidden });
    if (next !== undefined) this.songs.playSong(next);
  };

  // Previous (Spotify-style): more than 3 s into the song → back to its start; otherwise the song played before this
  // one in this session (SessionHistoryService: real play order, so pressing it again keeps going back instead of
  // bouncing between two songs). Page hidden (web mode): songs that can't start hidden are stepped over.
  backwardButton = () => {
    if (this.jamGate?.('previous')) return;
    const { time } = this.player.getPlaybackTime();
    if (time > 3) {
      this.player.seekTo(0);
      return;
    }
    const hidden = document.visibilityState === 'hidden';
    const songs = hidden ? this.storage.getSongsFromLS() : null;
    const previous = this.session.back(hidden ? (id) => this.library.playsInBackground(id, songs) : undefined);
    if (previous !== undefined) this.songs.playSong(previous, { fromHistory: true });
    else if (time > 0) this.player.seekTo(0); // the first song of the session: just restart it
  };

  // Play/pause for whichever player is active. The icon follows onPlayStateChange (init → UiStateService.isPlaying).
  // While a song is still being found (spinning ring): Pause cancels that lookup, so it can't start playing later.
  // After such a cancel the player doesn't hold the current song (in web mode it may still hold the previous video):
  // Play starts the current song from scratch. Songs that hung or failed to load are restarted by
  // PlayerService.toggle (audioStuck → reloadCurrent), which the lock-screen / headset buttons use too.
  pauseButton = () => {
    if (this.ui.isLoading()) {
      this.songs.cancelPending();
      this.player.stop();
      this.player.markLoading(false);
      return;
    }
    const history = this.storage.getPlaysongData();
    const current = history[history.length - 1];
    if (current !== undefined && !this.songs.holds(current)) {
      this.songs.playSong(current);
      return;
    }
    this.player.toggle();
  };

  // The song playing right now (last entry of the play history), for the taste tracker
  currentSong = () => {
    const history = this.storage.getPlaysongData();
    const id = history[history.length - 1];
    return this.storage.getSongsFromLS().find((song) => String(song.id) === String(id));
  };

  // Next (player bar + phone notification / headphone buttons)
  nextFromUser = () => {
    if (this.jamGate?.('next')) return;
    // Skipped within the first 20 seconds: not their thing
    const { time, playing } = this.player.getPlaybackTime();
    if (playing && time < 20) {
      this.taste.recordTaste(this.currentSong(), 'skip');
      this.upNext.noteSkip(this.currentSong()); // steer the rest of this session away from it (UpNextService)
    }

    // Next while repeating one song: like Spotify, repeat drops to "all" and the next song plays
    if (this.ui.repeat() === 'one') this.modes.setRepeat('all');
    this.forwardButton();
  };

  /** Called once by the shell (after playSong(1, { autoplay: false })), as main.js did. */
  init = () => {
    if (this.initialized) return;
    this.initialized = true;

    // Play/pause icon follows the real player state (audio or YouTube)
    this.player.onLoading((loading) => this.ui.isLoading.set(loading));
    this.player.onPlayStateChange((isPlaying) => {
      this.ui.isPlaying.set(isPlaying);
      this.document.body.classList.toggle('is-playing', isPlaying); // the skull logo nods along
    });

    // When a song ends, play the next one (same as the forward button):
    // next in the queue (e.g. Liked Songs) if one is active, otherwise the up-next picker
    // (also after a song that failed to load — PlayerService stops after 3 broken songs in a row)
    // Repeat one: the same song again (not after a load error: that one skips as usual).
    this.player.onEnded((info) => {
      if (this.jamGate?.('ended')) return;
      if (!info?.error) this.taste.recordTaste(this.currentSong(), 'finish'); // listened to the end
      if (!info?.error && this.ui.repeat() === 'one') return this.player.replay();
      this.forwardButton();
    });

    this.mediaSession.setupMediaSession({ next: this.nextFromUser, previous: this.backwardButton });
  };
}
