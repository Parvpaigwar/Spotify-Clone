import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { DatePipe, DecimalPipe, KeyValuePipe, NgTemplateOutlet } from '@angular/common';
import { SongData } from '../core/models';
import { OtpCodeComponent, OtpVerified } from '../shell/otp-code.component';
import { StorageService } from '../core/storage.service';
import { FALLBACK_IMAGE } from '../core/media';
import { LocalPlaylist, LyricsProvider, Quality, YtHeader, YtMusicApi, YtSettings, YtShelf, YtTrack, bestThumb, trackToSong } from '../core/ytmusic';
import { RadioService } from '../playback/radio.service';
import { PlaySongService } from '../playback/play-song.service';
import { ToastService } from '../ui/toast.service';
import { SongCardComponent } from './song-card.component';
import { CollectionCardComponent } from './collection-card.component';
import { TrackListComponent } from './track-list.component';
import { LibraryActionsService } from './library-actions.service';
import { View, ViewService } from './view.service';
import { ImportService } from './import.service';
import { PlaylistPageComponent } from './playlist-page/playlist-page.component';
import { LibraryItemsService } from './library-items.service';
import { SavedKind } from '../core/ytmusic';
import { AccountService } from '../core/account.service';
import { MODE, MODES, MODE_SWITCH, setMode } from '../core/mode';
import { WhatsNewPageComponent } from './whats-new-page.component';
import { FriendsPageComponent } from './friends-page.component';
import { BrowsePageComponent } from './browse-page.component';
import { BoneBeatsComponent } from '../games/bone-beats/bone-beats.component';
import { StylePickerComponent } from '../now-playing/style-picker.component';
import { CoverChooseComponent } from './cover-picker.component';
import { ProfilePictureComponent } from './profile-picture.component';

interface PageData {
  header?: YtHeader;
  songs?: SongData[];
  shelves?: YtShelf[];
  continuation?: string | null;
  radioPlaylistId?: string | null;
  local?: LocalPlaylist;
}

const SKULLS = ['red-headphones', 'headphones-rock', 'flower-headphones', 'real-headphones', 'red-earphones', 'gold-headphones', 'hooded-headphones', 'candle-turntable'];

// Pages inside the main view (≈ SimpMusic AlbumScreen / ArtistScreen / PlaylistScreen / LibraryScreen /
// AnalyticsScreen / SettingScreen, plus the research panel of design doc §17.7). Data comes only from Marrow's
// backend (/api/v1). Built from Marrow's own pieces: section headers, song cards, skeleton art.
@Component({
  selector: 'section[app-ytm-view]',
  host: { class: 'App__section ytm-view' },
  imports: [OtpCodeComponent, SongCardComponent, CollectionCardComponent, TrackListComponent, PlaylistPageComponent, WhatsNewPageComponent, FriendsPageComponent, BrowsePageComponent, BoneBeatsComponent, StylePickerComponent, CoverChooseComponent, ProfilePictureComponent, DecimalPipe, DatePipe, KeyValuePipe, NgTemplateOutlet],
  templateUrl: './ytm-view.component.html',
})
export class YtmViewComponent {
  protected readonly views = inject(ViewService);
  protected readonly actions = inject(LibraryActionsService);
  protected readonly settings = inject(YtSettings);
  private readonly api = inject(YtMusicApi);
  private readonly storage = inject(StorageService);
  private readonly radio = inject(RadioService);
  private readonly songs = inject(PlaySongService);
  private readonly toast = inject(ToastService);
  protected readonly account$ = inject(AccountService);
  protected readonly importer = inject(ImportService);
  protected readonly lib = inject(LibraryItemsService);

  // Mode (core/mode.ts): the switch is a development tool
  protected readonly mode = MODE;
  protected readonly modes = MODES;
  protected readonly modeSwitch = MODE_SWITCH;
  protected readonly setMode = setMode;

  // Marrow account form
  protected readonly authTab = signal<'login' | 'signup'>('login');
  protected readonly authName = signal('');
  protected readonly authPass = signal('');
  protected readonly authEmail = signal('');
  protected readonly authBusy = signal(false);
  protected readonly authError = signal<string | null>(null);
  // Email on the account (verification gives the starter playlists)
  protected readonly emailEditing = signal(false);
  protected readonly emailDraft = signal('');
  protected readonly emailBusy = signal(false);
  protected readonly emailError = signal<string | null>(null);

  // Import page
  protected readonly importLink = signal('');

  protected readonly view = this.views.current;
  protected readonly loading = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly data = signal<PageData | null>(null);
  protected readonly fallback = FALLBACK_IMAGE;
  protected readonly skull = (i: number) => `/theme/pins/${SKULLS[i % SKULLS.length]}.webp`;
  protected readonly cover = (h?: YtHeader) => bestThumb(h?.thumbnails || [], 544) || FALLBACK_IMAGE;
  protected readonly toSongs = (shelf: YtShelf) => shelf.tracks.map((t) => trackToSong(t));

  // library page
  protected readonly recent = signal<SongData[]>([]);
  protected readonly newTitle = signal('');
  protected readonly newImage = signal<string | null>(null); // optional cover for a new playlist; none → random skull

  // stats / research / settings pages
  protected readonly stats = signal<any>(null);
  protected readonly days = signal(7);
  protected readonly research = signal<any>(null);
  protected readonly server = signal<'checking' | 'ok' | 'down'>('checking');
  protected readonly maxHour = computed(() => Math.max(1, ...(this.stats()?.hourHistogram || [0])));
  protected readonly hitRates = computed(() => {
    const rows = (this.research()?.summary || []).filter((r: any) => r.stage === 'lyrics');
    const by: Record<string, { hit: number; total: number; ms: number }> = {};
    for (const r of rows) {
      const p = (by[r.provider] ||= { hit: 0, total: 0, ms: 0 });
      p.total += r.n;
      if (r.result === 'hit') p.hit += r.n;
      p.ms += r.avg_ms * r.n;
    }
    return Object.entries(by).map(([provider, v]) => ({ provider, ...v, rate: v.total ? v.hit / v.total : 0, avg: v.total ? Math.round(v.ms / v.total) : 0 }));
  });
  protected readonly tiers = computed(() =>
    (this.research()?.summary || []).filter((r: any) => r.stage === 'stream.extract' || r.stage === 'stream.first_byte' || r.stage.startsWith('innertube.')),
  );
  protected readonly providers: { id: LyricsProvider; label: string }[] = [
    { id: 'SIMPMUSIC', label: 'SimpMusic Lyrics → Spotify → LRCLIB → BetterLyrics' },
    { id: 'LRCLIB', label: 'LRCLIB → BetterLyrics' },
    { id: 'BETTER_LYRICS', label: 'BetterLyrics (word sync) → SimpMusic → LRCLIB' },
    { id: 'YOUTUBE', label: 'Song page captions / lyrics tab → SimpMusic → LRCLIB' },
  ];
  protected readonly qualities: { id: Quality; label: string }[] = [
    { id: 'low', label: 'Low (~48 kbps, itag 139/249)' },
    { id: 'normal', label: 'Normal (128 kbps AAC, itag 140)' },
    { id: 'high', label: 'High (256 kbps with Premium, else 160 kbps Opus)' },
  ];

  constructor() {
    effect(() => {
      const v = this.view();
      if (v) untracked(() => this.load(v));
    });
  }

  private stored = (s: any): SongData => ({
    id: s.id, name: s.songName, singer: s.songSinger, image: s.songImage, song: s.songAudio, duration: s.duration,
    videoId: s.videoId, artists: s.artists, album: s.album, genre: s.genre, mood: s.mood, youtubeQuery: s.youtubeQuery,
  });

  private async load(v: View): Promise<void> {
    this.error.set(null);
    this.data.set(null);
    this.loading.set(true);
    try {
      switch (v.kind) {
        case 'album': {
          const r = await this.api.album(String(v.id));
          this.data.set({ header: r.header, songs: r.tracks.map((t) => trackToSong(t)), shelves: r.more });
          break;
        }
        case 'playlist': {
          const r = await this.api.playlist(String(v.id));
          this.data.set({ header: r.header, songs: r.tracks.map(this.episodeAware), shelves: r.more, continuation: r.continuation });
          break;
        }
        case 'artist': {
          const r = await this.api.artist(String(v.id));
          this.data.set({ header: r.header, shelves: r.sections, radioPlaylistId: r.radioPlaylistId });
          break;
        }
        case 'local-playlist':
        case 'mix':
          // the playlist page (playlist-page/) loads its own songs
          this.data.set({});
          break;
        case 'library': {
          const all = this.storage.getSongsFromLS();
          this.recent.set(
            [...this.storage.getPlaysongData()].reverse().slice(0, 30)
              .map((id) => all.find((s) => String(s.id) === String(id))).filter(Boolean).map(this.stored),
          );
          this.actions.refreshPlaylists();
          this.actions.refreshSaved();
          this.data.set({});
          break;
        }
        case 'stats':
          this.stats.set(await this.api.analytics(this.days()));
          this.data.set({});
          break;
        case 'research':
          this.research.set(await this.api.research(150));
          this.data.set({});
          break;
        case 'settings':
          this.data.set({});
          this.server.set('checking');
          this.api.config().then((c) => (this.account$.config.set(c), this.server.set('ok'))).catch(() => this.server.set('down'));
          break;
        case 'import':
        case 'whats-new':
        case 'friends':
        case 'browse':
        case 'bone-beats':
          this.data.set({});
          break;
      }
    } catch (e) {
      if (this.view() === v) this.error.set(e.message || 'Something went wrong');
    } finally {
      if (this.view() === v) this.loading.set(false);
    }
  }

  reload(): void {
    const v = this.view();
    if (v) this.load(v);
  }

  // ---------- playing ----------
  protected playFrom(songs: SongData[], index: number, shuffle = false): void {
    const v = this.view();
    const label = v?.kind === 'album' ? 'Album' : v?.kind === 'artist' ? 'Artist' : v?.kind === 'library' ? 'Recently played' : 'Playlist';
    const title = this.data()?.header?.title || this.data()?.local?.title || v?.title || '';
    this.actions.playAll(songs, index, title ? `${label} · ${title}` : label, shuffle);
  }

  protected async artistRadio(): Promise<void> {
    const d = this.data();
    const seed = d?.shelves?.find((s) => s.tracks.length)?.tracks[0];
    if (!seed) return;
    try {
      const id = d.radioPlaylistId
        ? await this.radio.playRadioPlaylist(d.radioPlaylistId, seed.videoId, `Radio · ${d.header?.title}`)
        : this.radio.playList([seed], 0, `Radio · ${d.header?.title}`);
      if (id !== undefined) this.songs.playSong(id);
      if (!d.radioPlaylistId) this.radio.startRadio({ id: `yt:${seed.videoId}`, name: seed.title });
    } catch {
      this.toast.showToast('serverDown');
    }
  }

  protected async loadMore(): Promise<void> {
    const v = this.view();
    const d = this.data();
    if (!v || !d?.continuation) return;
    const r = await this.api.playlist(String(v.id), d.continuation);
    this.data.set({ ...d, songs: [...d.songs, ...r.tracks.map(this.episodeAware)], continuation: r.continuation });
  }

  // ---------- local playlists ----------
  protected async createPlaylist(): Promise<void> {
    const pl = await this.api.createPlaylist(this.newTitle().trim(), this.newImage()).catch(() => null);
    if (!pl) return this.toast.showToast('serverDown');
    this.newTitle.set('');
    this.newImage.set(null);
    this.actions.refreshPlaylists();
    this.views.open({ kind: 'local-playlist', id: pl.id, title: pl.title });
  }

  // ---------- save / follow (artist, album, catalog playlist → Your Library) ----------
  /** Podcast episodes keep a flag so the song menu can offer "Save to Your Episodes". */
  private episodeAware = (t: YtTrack): SongData => trackToSong(t, t.videoType === 'MUSIC_VIDEO_TYPE_PODCAST_EPISODE' ? { episode: true } : {});

  protected savedKind = (): SavedKind | null => {
    const k = this.view()?.kind;
    return k === 'artist' || k === 'album' || k === 'playlist' ? k : null;
  };

  protected isSaved = () => {
    const kind = this.savedKind();
    return !!kind && this.actions.isSaved(kind, this.view()?.id);
  };

  protected toggleSave(): void {
    const kind = this.savedKind();
    const h = this.data()?.header;
    const v = this.view();
    if (!kind || !v?.id) return;
    const subtitle = kind === 'artist' ? h?.monthlyListeners || '' : (h?.artists || []).map((a) => a.name).filter(Boolean).join(', ') || h?.secondSubtitle || '';
    this.actions.toggleSaved({ kind, id: String(v.id), title: h?.title || v.title || '', subtitle, thumbnails: h?.thumbnails?.slice(-1) || [], data: { year: h?.year ?? null } });
  }

  // ---------- stats ----------
  protected setDays(n: number): void {
    this.days.set(n);
    this.reload();
  }
  protected hourLabel = (h: number) => (h === 0 ? '12a' : h < 12 ? `${h}a` : h === 12 ? '12p' : `${h - 12}p`);

  // ---------- settings ----------
  protected setOffset(value: string): void {
    this.settings.set('lyricsOffsetMs', Math.max(-3000, Math.min(3000, Number(value) || 0)));
  }

  protected csvUrl = () => this.api.researchCsvUrl();

  // ---------- Marrow account ----------
  protected async submitAuth(event: Event): Promise<void> {
    event.preventDefault();
    if (this.authBusy()) return;
    this.authBusy.set(true);
    this.authError.set(null);
    try {
      if (this.authTab() === 'signup') await this.account$.signup(this.authName(), this.authPass(), this.authEmail());
      else await this.account$.login(this.authName(), this.authPass());
      this.authPass.set('');
      this.actions.refreshPlaylists();
    } catch (e) {
      this.authError.set(e.code === 'OFFLINE' ? "Marrow's server isn't reachable." : e.message || 'That didn\'t work.');
    } finally {
      this.authBusy.set(false);
    }
  }

  /** Settings' "Enter code": open by the button, or right after signing up here with an email. */
  private readonly codeToggle = signal(false);
  protected readonly codeOpen = computed(() => this.codeToggle() || !!this.account$.otpPending());

  protected toggleCode(): void {
    const open = !this.codeOpen();
    this.codeToggle.set(open);
    if (!open) this.account$.finishOtp();
  }

  protected codeVerified({ starterPlaylists }: OtpVerified): void {
    this.actions.refreshPlaylists();
    this.toast.showToast(starterPlaylists.length ? 'emailVerified' : 'emailVerifiedAgain');
    this.codeToggle.set(false);
    this.account$.finishOtp();
  }

  protected startEmailEdit(current: string): void {
    this.emailDraft.set(current || '');
    this.emailError.set(null);
    this.emailEditing.set(true);
  }

  private emailProblem(e: any): string {
    if (e?.code === 'RATE_LIMITED') return 'One email per minute. Check your inbox (and spam) first.';
    if (e?.code === 'OFFLINE') return "Marrow's server isn't reachable.";
    return e?.message || "That didn't work.";
  }

  protected async saveEmail(event: Event): Promise<void> {
    event.preventDefault();
    if (this.emailBusy()) return;
    this.emailBusy.set(true);
    this.emailError.set(null);
    try {
      await this.account$.setEmail(this.emailDraft());
      this.emailEditing.set(false);
      this.toast.showToast('verifySent', this.account$.user()?.email || 'your inbox');
    } catch (e) {
      this.emailError.set(this.emailProblem(e));
    } finally {
      this.emailBusy.set(false);
    }
  }

  protected async resendVerification(): Promise<void> {
    if (this.emailBusy()) return;
    this.emailBusy.set(true);
    this.emailError.set(null);
    try {
      await this.account$.resendVerification();
      this.toast.showToast('verifySent', this.account$.user()?.email || 'your inbox');
    } catch (e: any) {
      if (e?.code === 'ALREADY_VERIFIED') await this.account$.refresh().catch(() => {});
      else this.emailError.set(this.emailProblem(e));
    } finally {
      this.emailBusy.set(false);
    }
  }

  protected async logout(): Promise<void> {
    this.emailEditing.set(false);
    await this.account$.logout();
    this.actions.refreshPlaylists();
  }

  // ---------- import ----------
  protected spotifyFiles(input: HTMLInputElement): void {
    const files = [...(input.files || [])];
    input.value = '';
    this.importer.importSpotify(files);
  }
}
