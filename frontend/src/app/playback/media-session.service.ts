// Phone / OS media controls (Android notification, lock screen, headphone buttons, desktop media keys).
// Shows the song name, singer and cover instead of the page title, and wires prev / play / pause / next / seek.
// Note: while a YouTube song plays, the YouTube player (its own frame) may show its own info there instead.
import { Injectable, inject } from '@angular/core';
import { StoredSong } from '../core/models';
import { PlayerService } from './player.service';

@Injectable({ providedIn: 'root' })
export class MediaSessionService {
  private readonly player = inject(PlayerService);

  private readonly supported = 'mediaSession' in navigator;
  private readonly LOGO = { src: new URL('/icons/marrow-artwork-512.png', location.href).href, sizes: '512x512', type: 'image/png' };
  private playing = false;

  // song: an entry from songsLS ({ songName, songSinger, songImage })
  setMediaSong = (song: StoredSong) => {
    if (!this.supported || !song) return;
    const artwork: MediaImage[] = [];
    if (song.songImage) artwork.push({ src: new URL(song.songImage, location.href).href, sizes: '400x400' });
    artwork.push(this.LOGO); // fallback if the cover can't load
    navigator.mediaSession.metadata = new MediaMetadata({
      title: song.songName,
      artist: song.songSinger,
      album: 'Marrow',
      artwork,
    });
  };

  // actions: { next, previous } from NavigationService.init (same as the player-bar buttons)
  setupMediaSession = ({ next, previous }: { next: () => void; previous: () => void }) => {
    if (!this.supported) return;
    const { onPlayStateChange, onTimeUpdate, seek, toggle } = this.player;
    const session = navigator.mediaSession;
    const handle = (action: MediaSessionAction, fn: MediaSessionActionHandler) => {
      try {
        session.setActionHandler(action, fn);
      } catch {
        // action not supported by this browser
      }
    };

    handle('play', () => !this.playing && toggle());
    handle('pause', () => this.playing && toggle());
    handle('stop', () => this.playing && toggle());
    handle('nexttrack', next);
    handle('previoustrack', previous);

    let last = { current: 0, duration: 0 };
    const seekTo = (seconds: number) => last.duration && seek(Math.min(Math.max(seconds, 0), last.duration) / last.duration);
    handle('seekto', (e) => seekTo(e.seekTime));
    handle('seekforward', (e) => seekTo(last.current + (e.seekOffset || 10)));
    handle('seekbackward', (e) => seekTo(last.current - (e.seekOffset || 10)));

    onPlayStateChange((isPlaying) => {
      this.playing = isPlaying;
      session.playbackState = isPlaying ? 'playing' : 'paused';
    });

    // Progress bar in the notification
    let lastSent = 0;
    onTimeUpdate(({ current, duration }) => {
      last = { current, duration };
      if (!duration || !Number.isFinite(duration)) return;
      const now = Date.now();
      if (now - lastSent < 1000 && current > 1) return; // once a second is plenty
      lastSent = now;
      try {
        session.setPositionState({ duration, position: Math.min(current, duration), playbackRate: 1 });
      } catch {
        // older browsers
      }
    });
  };
}
