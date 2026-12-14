// Port of the old playSong.js: start a song by id (from songsLS). What plays it depends on the mode (core/mode.ts):
//   - local songs ("12"): our own files (public/songs or Cloudinary), every mode;
//   web mode (website):
//   - iTunes songs ("itunes:<n>"): library copy, else the video found with the YouTube Data API in the IFrame
//     player, else the 30 s preview; "yt:<videoId>" songs saved in another mode play in the IFrame player too;
//   app / server mode (SimpMusic pipeline, everything through <audio>, also with the screen off):
//   - "yt:<videoId>": the audio link resolved on the device (app) or Django's stream proxy (server);
//     started by hand with nothing queued → its radio becomes the queue (endless);
//   - "itunes:<n>": library copy, else matched to a YouTube Music song (title + artist + length ±3 s), else the
//     30 s preview.
import { Injectable, inject } from '@angular/core';
import { SongId, StoredSong } from '../core/models';
import { StorageService } from '../core/storage.service';
import { UiStateService } from '../core/ui-state.service';
import { TasteService } from '../core/taste.service';
import { PlayQueueService } from '../core/play-queue.service';
import { LibraryCopyService } from '../core/library-copy.service';
import { YtMusicApi, YtSettings } from '../core/ytmusic';
import { AccountService } from '../core/account.service';
import { YoutubeService } from '../core/youtube.service';
import { isWeb } from '../core/mode';
import { ToastService } from '../ui/toast.service';
import { LyricsService } from '../now-playing/lyrics.service';
import { MoodsService } from '../now-playing/moods.service';
import { PlayerService } from './player.service';
import { setRelink } from './equalizer/byte-stream';
import { NowPanelService } from './now-panel.service';
import { MediaSessionService } from './media-session.service';
import { RadioService } from './radio.service';
import { PlaybackExtrasService } from './playback-extras.service';
import { SessionHistoryService } from './session-history.service';
import { DownloadsService } from './downloads/downloads.service';
import { LocalMusicService, isLocalSongId } from '../browse/local-music/local-music.service';

@Injectable({ providedIn: 'root' })
export class PlaySongService {
  private readonly storage = inject(StorageService);
  private readonly ui = inject(UiStateService);
  private readonly taste = inject(TasteService);
  private readonly queue = inject(PlayQueueService);
  private readonly library = inject(LibraryCopyService);
  private readonly api = inject(YtMusicApi);
  private readonly account = inject(AccountService);
  private readonly youtube = inject(YoutubeService);
  private readonly settings = inject(YtSettings);
  private readonly toast = inject(ToastService);
  private readonly lyrics = inject(LyricsService);
  private readonly moods = inject(MoodsService);
  private readonly player = inject(PlayerService);
  private readonly nowPanel = inject(NowPanelService);
  private readonly mediaSession = inject(MediaSessionService);
  private readonly radio = inject(RadioService);
  private readonly extras = inject(PlaybackExtrasService);
  private readonly session = inject(SessionHistoryService);
  private readonly downloads = inject(DownloadsService);
  private readonly localMusic = inject(LocalMusicService);

  private request = 0; // latest playSong call; older lookups are ignored
  /** The song the player actually holds (its link / video was handed to the player); null while one is being found. */
  private held: string | null = null;

  /** Does the player hold this song (so Play can simply resume it)? */
  holds = (id: unknown) => this.held !== null && this.held === String(id);

  /** Pause pressed while a song was still being found: forget that lookup (it must not start playing later). */
  cancelPending = () => {
    this.request++;
    this.held = null;
  };

  constructor() {
    this.queue.onUpNextChange(() => {
      this.warmNext();
      this.radio.maybeLoadMore();
    });
    // Play pressed on a song that never started (its link hung or failed, nothing loaded): start it again.
    // broken = the <audio> errored on that link → forget it so a fresh one is fetched.
    // resumeAt: Play on a song whose link / stream died while it was paused (lock screen after a long pause, link
    // expired, the phone changed network): same song, fresh link, same second.
    this.player.setReloadCurrent(({ broken, resumeAt }) => {
      const history = this.storage.getPlaysongData();
      const id = history[history.length - 1];
      if (id === undefined) return false;
      const song = this.storage.getSongsFromLS().find((s) => String(s.id) === String(id));
      if (resumeAt !== undefined) {
        // The website (own files, previews; its video songs never get here): the player reloads that address itself
        if (!song || isWeb) return false;
        // A link that outlived a pause isn't the player client's fault: forget it without blaming the client
        if (song.videoId && !isWeb) this.api.forgetAudio(song.videoId);
        void this.playSong(id, { fromHistory: true, resumeAt });
        return true;
      }
      if (broken && song?.videoId && !isWeb) this.api.invalidateAudio(song.videoId);
      void this.playSong(id);
      return true;
    });
  }

  private quality = () => this.settings.value().quality;

  // fromHistory: Previous / Next stepping through the session (SessionHistoryService) — not recorded again
  // resumeAt: the same song again with a fresh link, continuing at that second (PlayerService's resume recovery):
  //   not a new play (no taste / listening event / radio / lyrics reload)
  playSong = async (
    id: SongId,
    { autoplay = true, fromHistory = false, resumeAt = undefined as number | undefined } = {},
  ): Promise<void> => {
    const resuming = resumeAt !== undefined;
    const startAt = resumeAt ?? 0;
    if (this.account.locked() && autoplay) return; // no account, no music (the Log in screen is showing)
    const arrLocalStoragesong = this.storage.getSongsFromLS();
    // IDs: numbers for local songs, "yt:<videoId>" for YouTube Music, "itunes:123" for older search results
    const existingsong = arrLocalStoragesong.find((currsong) => String(currsong.id) === String(id));

    if (!existingsong) {
      console.error(`Song ${id} not found in local storage.`);
      return;
    }

    // An online song we also have in our own library: play our copy (no server round-trip)
    const copy = isLocalSongId(existingsong.id) ? null : this.library.libraryCopy(existingsong, arrLocalStoragesong);
    if (copy) {
      this.queue.removeFromUpNext(existingsong.id);
      return this.playSong(copy.id, { autoplay, fromHistory, resumeAt });
    }

    const myRequest = ++this.request;
    this.held = null;
    this.player.markLoading(autoplay); // instant feedback on the play button while the link / video is found
    const startedByHand = !resuming && autoplay && !this.queue.hasContext() && !this.queue.isInUpNext(existingsong.id);
    this.storage.savingPlaySongData(existingsong.id);
    if (!fromHistory && !resuming) this.session.record(String(existingsong.id)); // Previous / Next order (SessionHistoryService)
    this.queue.removeFromUpNext(existingsong.id); // started by any route (card, search, Liked Songs, back) → no longer waiting in Play next

    if (!resuming) {
      // Long names scroll side to side instead of being cut off (the player bar's marquee renders barSong)
      this.ui.barSong.set({ name: existingsong.songName, singer: existingsong.songSinger, image: existingsong.songImage });
      this.nowPanel.setNowSong(existingsong);
      this.mediaSession.setMediaSong(existingsong); // phone notification / lock screen
      this.moods.applyVibe(existingsong); // vehicle + colours for this song's mood
      this.extras.songStarted(existingsong, autoplay);
      if (autoplay) this.taste.recordTaste(existingsong, 'play');
    } else {
      console.info(`[media] fresh link for ${existingsong.id}, continuing at ${startAt.toFixed(1)} s`);
    }

    const key = String(existingsong.id);
    const isItunes = key.startsWith('itunes:');
    if (isLocalSongId(key)) return this.playLocal(existingsong, autoplay, startAt, resuming, myRequest);
    if (isWeb) return this.playWeb(existingsong, autoplay, myRequest);

    // Older iTunes cards: find the song on YouTube Music first (once; the video id is stored with the song)
    if (isItunes && !existingsong.videoId && autoplay) {
      this.nowPanel.setNowSource('ytmusic');
      if (!resuming) this.lyrics.showLyrics(existingsong, { synced: true });
      this.player.markLookup(); // silence the previous song while we look up (Play can't restart the old one)
      try {
        const match = await this.api.match(existingsong.songName, existingsong.songSinger, existingsong.duration);
        if (myRequest !== this.request) return;
        existingsong.videoId = match.videoId;
        this.storage.saveSong({
          id: existingsong.id, name: existingsong.songName, singer: existingsong.songSinger, image: existingsong.songImage,
          song: existingsong.songAudio, youtubeQuery: existingsong.youtubeQuery, genre: existingsong.genre,
          mood: existingsong.mood, duration: existingsong.duration || match.durationS || undefined, videoId: match.videoId,
          artists: match.artists, album: match.album,
        });
      } catch (error) {
        if (myRequest !== this.request) return;
        console.warn('YouTube Music match failed:', error.message);
        return this.playPreview(existingsong, autoplay, myRequest);
      }
    }

    if (existingsong.videoId) {
      this.nowPanel.setNowSource('ytmusic');
      if (!isItunes && !resuming) this.lyrics.showLyrics(existingsong, { synced: true });
      const videoId = existingsong.videoId;
      this.player.markLookup(); // until the link arrives: no old song in the player, Play retries a hung lookup
      let url: string;
      // Downloaded on this device (playback/downloads): the stored file as a blob: URL, no network at all
      const local = await this.downloads.localUrl(existingsong);
      if (myRequest !== this.request) return;
      const fromDisk = !!local;
      try {
        url = local || (await this.api.audioUrl(videoId, this.quality()));
      } catch (error) {
        if (myRequest !== this.request) return;
        console.warn('No audio for', videoId, error.message);
        if (isItunes) return this.playPreview(existingsong, autoplay, myRequest);
        url = ''; // <audio> errors → skipped like any broken song
      }
      if (myRequest !== this.request) return;
      // a link googlevideo refuses mid-song: the MediaSource stream asks for a fresh one itself (byte-stream.ts)
      if (url && !fromDisk)
        setRelink(url, () => {
          this.api.invalidateAudio(videoId);
          return this.api.audioUrl(videoId, this.quality());
        });
      let retried = false;
      this.player.playAudio(url, {
        autoplay,
        startAt,
        // The link failed (expired, refused): get a fresh one once, then iTunes cards fall back to the preview.
        // A start timeout is usually the network, not the link: retry without blaming the player client.
        // The fresh link continues where the song was (0 for a song that never got going).
        fallback: (reason) => {
          if (myRequest !== this.request) return false;
          if (!retried && url) {
            retried = true;
            const at = this.player.resumePosition();
            if (reason !== 'timeout' && !fromDisk) this.api.invalidateAudio(videoId); // (a stored file failing: try the network)
            this.api.audioUrl(videoId, this.quality()).then(
              (fresh) =>
                myRequest === this.request &&
                this.player.playAudio(fresh, {
                  autoplay: true,
                  startAt: at,
                  fallback: isItunes ? () => this.playPreview(existingsong, true, myRequest) : null,
                }),
              () => (isItunes ? this.playPreview(existingsong, true, myRequest) : this.player.stop()),
            );
            return;
          }
          if (isItunes) return this.playPreview(existingsong, true, myRequest);
          return false;
        },
      });
      this.held = key; // the player has it now (the radio below can take a moment)
      if (startedByHand) await this.radio.startRadio(existingsong);
      if (myRequest !== this.request) return;
      this.afterStart();
      return;
    }

    if (isItunes) return this.playPreview(existingsong, autoplay, myRequest);

    this.nowPanel.setNowSource('library');
    if (!resuming) this.lyrics.showLyrics(existingsong, { synced: true });
    // Marrow's own song downloaded on this device: the stored file (offline too); it failing → the CDN file once
    const own = await this.downloads.localUrl(existingsong);
    if (myRequest !== this.request) return;
    this.player.playAudio(own || existingsong.songAudio, {
      autoplay,
      startAt,
      fallback: own ? () => myRequest === this.request && this.player.playAudio(existingsong.songAudio, { autoplay: true, startAt: this.player.resumePosition() }) : null,
    });
    this.afterStart();
  };

  // ---------- "On this phone" (browse/local-music/): the phone's own files, both modes ----------
  // Plugin songs = a same-origin address served by MarrowLocalMusic (Range answers); picked files = a blob: URL of
  // this session. No radio, no catalog lookups; lyrics by title + artist like Marrow's own songs.
  private playLocal(song: StoredSong, autoplay: boolean, startAt: number, resuming: boolean, myRequest: number) {
    this.nowPanel.setNowSource('library');
    const url = this.localMusic.audioUrl(song);
    if (!url) {
      this.player.markLoading(false);
      this.player.stop();
      if (autoplay) this.toast.showToast('localGone', song.songName);
      return;
    }
    if (!resuming) this.lyrics.showLyrics(song, { synced: true });
    this.player.playAudio(url, { autoplay, startAt });
    this.afterStart();
  }

  private needsYouTube = (song: StoredSong, autoplay: boolean) =>
    autoplay && Boolean(this.youtube.youtubeEnabled && (song.youtubeQuery || song.videoId)) && !this.library.libraryCopy(song);

  // ---------- web mode (the website: YouTube Data API + IFrame player) ----------
  private async playWeb(song: StoredSong, autoplay: boolean, myRequest: number) {
    if (!this.needsYouTube(song, autoplay)) {
      // Our own files, or the startup song / no key: iTunes songs get their 30 s preview
      if (String(song.id).startsWith('itunes:') || String(song.id).startsWith('yt:')) return this.playPreview(song, autoplay, myRequest);
      this.nowPanel.setNowSource('library');
      this.lyrics.showLyrics(song, { synced: true });
      this.player.playAudio(song.songAudio, { autoplay });
      return this.afterStart();
    }
    this.nowPanel.setNowSource('youtube');
    this.lyrics.showLyrics(song, { synced: true });
    this.player.stop(); // silence the previous song while we look up the video
    const fallback = () => this.playPreview(song, true, myRequest);
    try {
      const videoId = song.videoId || (await this.youtube.findYouTubeVideo(song));
      if (myRequest !== this.request) return;
      if (!videoId) return fallback();
      this.player.playYouTube(videoId, { fallback: song.songAudio ? fallback : () => this.player.stop() });
      this.afterStart();
    } catch (error) {
      if (myRequest !== this.request) return;
      console.warn('Video lookup failed:', error.message);
      fallback();
    }
  }

  // 30-second iTunes preview (starts mid-song, so its lyrics can't be synced)
  private playPreview(song: StoredSong, autoplay: boolean, myRequest: number) {
    if (myRequest !== this.request) return;
    if (autoplay && (song.videoId || isWeb)) this.toast.showToast('youtubeFallback');
    if (!song.songAudio) {
      this.player.markLoading(false);
      return this.player.stop(); // a saved YouTube Music song has no preview
    }
    this.nowPanel.setNowSource('preview');
    this.lyrics.showLyrics(song, { synced: false });
    this.player.playAudio(song.songAudio, { autoplay });
    this.afterStart();
  }

  private afterStart() {
    const history = this.storage.getPlaysongData();
    this.held = String(history[history.length - 1]);
    this.warmNext();
    if (!isWeb) this.radio.maybeLoadMore();
  }

  // Warm the next queued song so it starts without a gap. For YouTube Music songs this also resolves the audio
  // link now (device: one /player call; server: the slow yt-dlp step), not when the current song ends.
  // (Only queued songs: the up-next picker is random, so guessing its choice would load the wrong song.)
  private warmNext = () => {
    const id = this.queue.peekQueue();
    if (id === undefined) return;
    const songs = this.storage.getSongsFromLS();
    const song = songs.find((s) => String(s.id) === String(id));
    const target = this.library.libraryCopy(song, songs) || song;
    if (!target) return;
    if (isLocalSongId(target.id)) {
      const url = this.localMusic.audioUrl(target);
      if (url) this.player.preloadNext(url);
      return;
    }
    const online = String(target.id).startsWith('itunes:') || String(target.id).startsWith('yt:');
    if (isWeb) return online ? undefined : this.player.preloadNext(target.songAudio); // the IFrame player can't be warmed
    if (target.videoId) {
      this.downloads.localUrl(target).then((local) => (local ? local : this.api.audioUrl(target.videoId, this.quality()))).then(
        (url) => String(this.queue.peekQueue()) === String(id) && this.player.preloadNext(url),
        () => {},
      );
      return;
    }
    if (!online) this.downloads.localUrl(target).then((own) => String(this.queue.peekQueue()) === String(id) && this.player.preloadNext(own || target.songAudio));
  };
}
