import { Component, DOCUMENT, computed, effect, inject, signal, untracked } from '@angular/core';
import { DecimalPipe, NgTemplateOutlet } from '@angular/common';
import { SongData } from '../core/models';
import { OtpCodeComponent, OtpVerified } from '../shell/otp-code.component';
import { StorageService } from '../core/storage.service';
import { FALLBACK_IMAGE } from '../core/media';
import { LocalPlaylist, YtHeader, YtMusicApi, YtSettings, YtShelf, YtTrack, bestThumb, trackToSong } from '../core/ytmusic';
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
import { AccountService, MIN_PASSWORD_LENGTH } from '../core/account.service';
import { MODE, MODES, MODE_SWITCH, setMode } from '../core/mode';
import { WhatsNewPageComponent } from './whats-new-page.component';
import { FriendsPageComponent } from './friends-page.component';
import { AdminPageComponent } from './admin-page.component';
import { BrowsePageComponent } from './browse-page.component';
import { StylePickerComponent } from '../now-playing/style-picker.component';
import { CreatePlaylistService } from './create-playlist.service';
import { ProfilePictureComponent } from './profile-picture.component';
import { WhatsNewService } from './whats-new.service';
import { PlaybackHealthComponent } from './playback-health.component';
import { AppIconPickerComponent } from './app-icon-picker.component';
import { BlendPageComponent } from './blend/blend-page.component';
import { BlendEntryService } from './blend/blend-entry.service';
import { JamPageComponent } from '../jam/jam-page.component';
import { JamService } from '../jam/jam.service';
import { ShareService } from './share/share.service';
import { GoogleButtonComponent } from '../ui/google-button.component';
import { ReportsService } from './reports/reports.service';
import { ReportPageComponent } from './reports/report-page.component';
import { AdminApiService } from './admin/admin-api.service';

interface PageData {
  header?: YtHeader;
  songs?: SongData[];
  shelves?: YtShelf[];
  continuation?: string | null;
  radioPlaylistId?: string | null;
  local?: LocalPlaylist;
}

const SKULLS = ['red-headphones', 'headphones-rock', 'flower-headphones', 'real-headphones', 'red-earphones', 'gold-headphones', 'hooded-headphones', 'candle-turntable'];

// Pages inside the main view: album, artist, playlist, Your Library, listening stats, import and the Profile page
// (the listener's account first, then Your style, then the few plain settings and the links that used to sit in the
// top bar's gear menu). Built from Marrow's own pieces: section headers, song cards, skeleton art.
@Component({
  selector: 'section[app-ytm-view]',
  host: { class: 'App__section ytm-view', '[attr.data-view]': 'view()?.kind ?? null' },
  imports: [OtpCodeComponent, SongCardComponent, CollectionCardComponent, TrackListComponent, PlaylistPageComponent, WhatsNewPageComponent, FriendsPageComponent, AdminPageComponent, BrowsePageComponent, StylePickerComponent, ProfilePictureComponent, PlaybackHealthComponent, AppIconPickerComponent, BlendPageComponent, JamPageComponent, ReportPageComponent, GoogleButtonComponent, DecimalPipe, NgTemplateOutlet],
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
  protected readonly blendEntry = inject(BlendEntryService);
  protected readonly jam = inject(JamService);
  private readonly share = inject(ShareService);
  protected readonly reports = inject(ReportsService);
  protected readonly adminApi = inject(AdminApiService);

  // Mode (core/mode.ts): the switch is a development tool
  protected readonly mode = MODE;
  protected readonly modes = MODES;
  protected readonly modeSwitch = MODE_SWITCH;
  protected readonly setMode = setMode;

  // Marrow account form
  protected readonly authTab = signal<'login' | 'signup'>('login');
  protected readonly authName = signal('');
  protected readonly authPass = signal('');
  protected readonly minPass = MIN_PASSWORD_LENGTH;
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
  private readonly createSheet = inject(CreatePlaylistService);

  // stats / profile pages
  protected readonly stats = signal<any>(null);
  protected readonly days = signal(7);
  protected readonly maxHour = computed(() => Math.max(1, ...(this.stats()?.hourHistogram || [0])));
  protected readonly news = inject(WhatsNewService);
  private readonly document = inject(DOCUMENT);
  protected readonly tryingLight = signal(false);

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
        case 'shared-playlist':
        case 'blend':
        case 'blend-invite':
        case 'jam':
          // the playlist page (playlist-page/) and the Blend page (blend/) load their own songs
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
        case 'profile':
        case 'settings':
          this.data.set({});
          this.api.config().then((c) => this.account$.config.set(c)).catch(() => {});
          if (this.account$.user()) this.reports.refreshUnread(); // dot on My reports
          if (this.account$.user()?.isAdmin) this.adminApi.refreshBadge(); // new reports on the Admin row
          break;
        case 'import':
        case 'whats-new':
        case 'friends':
        case 'browse':
        case 'admin':
        case 'reports':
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
    this.actions.playAll(songs, index, this.playLabel(), shuffle);
  }

  private playLabel(): string {
    const v = this.view();
    const label = v?.kind === 'album' ? 'Album' : v?.kind === 'artist' ? 'Artist' : v?.kind === 'library' ? 'Recently played' : 'Playlist';
    const title = this.data()?.header?.title || this.data()?.local?.title || v?.title || '';
    return title ? `${label} · ${title}` : label;
  }

  /** Play (or Shuffle) tapped and its first song still loading: spinner, disabled. */
  protected busy(shuffle = false): boolean {
    return this.actions.isStarting(this.playLabel(), shuffle);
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
  /** Your Library page "New playlist": the shared create sheet (opens the new playlist's page). */
  protected createPlaylist(): void {
    this.createSheet.open({ from: 'library-page' });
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

  /** Catalog playlist → "Share · copy link": a snapshot of the songs on screen (share/share.service.ts). */
  protected async shareCollection(): Promise<void> {
    const v = this.view();
    const d = this.data();
    if (!v?.id || !d?.songs?.length) return;
    const title = d.header?.title || v.title || 'Playlist';
    try {
      const { path } = await this.share.snapshotLink({ source: `${v.kind}:${v.id}`.slice(0, 96), title, image: /^(https:|\/theme\/)/.test(this.cover(d.header)) ? this.cover(d.header) : '', tracks: this.share.toTracks(d.songs) });
      await this.share.copy(this.share.url(path), title);
    } catch {
      this.toast.showToast('serverDown');
    }
  }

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

  // ---------- profile: settings ----------
  protected setOffset(value: string): void {
    this.settings.set('lyricsOffsetMs', Math.max(-3000, Math.min(3000, Number(value) || 0)));
  }
  protected offsetLabel = (ms: number) => (!ms ? 'In time' : `${Math.abs(ms / 1000).toFixed(2).replace(/0$/, '')} s ${ms > 0 ? 'later' : 'earlier'}`);

  /** The "Light mode" switch slides on… the page winces, and it snaps back. Marrow is dark only. */
  protected tryLightMode(): void {
    if (this.tryingLight()) return;
    this.tryingLight.set(true);
    this.document.body.classList.add('is-sunburnt');
    this.toast.showToast('lightMode');
    setTimeout(() => {
      this.tryingLight.set(false);
      this.document.body.classList.remove('is-sunburnt');
    }, 900);
  }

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
