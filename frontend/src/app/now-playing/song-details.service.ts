// Data for the full Now Playing view = the song details page (song-details.component.ts + the hero in
// now-panel.component.ts): meta line (artist, album, year, length, plays), "Recommended", the artist's popular
// tracks, releases and albums.
//  - App mode (SimpMusic pipeline): the song's radio (`queue/<videoId>`), the artist page (`artists/<id>`: top songs
//    shelf, albums, singles) and the album header (year) from Marrow's backend / the device.
//  - Web mode (and songs without catalog ids): iTunes Search by the artist (popular tracks) and by genre
//    (recommended), iTunes lookup for album + year. No album / artist pages there, so those sections are skipped.
// Loaded only while the song page (desktop) or the phone sheet's Song pane is open, cached per song.
import { Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import { SongData, StoredSong } from '../core/models';
import { UiStateService } from '../core/ui-state.service';
import { YtMusicApi, YtCollection, YtTrack, bestThumb, trackToSong, videoIdOf } from '../core/ytmusic';
import { searchItunes } from '../core/itunes';
import { isWeb } from '../core/mode';
import { View } from '../browse/view.service';

export interface DetailTrack {
  song: SongData;
  plays?: string | null;
}
export interface DetailCard {
  title: string;
  sub: string;
  image: string;
  raw: string; // the catalog's own thumbnail URL (tried when the resized one fails)
  view: View | null;
}
export interface SongDetails {
  key: string;
  artist: { name: string; image: string | null; view: View | null } | null;
  album: { name: string; view: View | null } | null;
  year: string | null;
  duration: number | null;
  plays: string | null;
  recommended: DetailTrack[];
  popular: DetailTrack[];
  releases: DetailCard[];
  albums: DetailCard[];
  artistView: View | null;
  loading: boolean;
}

const empty = (key: string, song: StoredSong): SongDetails => ({
  key,
  artist: song.songSinger ? { name: song.artists?.[0]?.name || song.songSinger.split(/,\s*/)[0], image: null, view: null } : null,
  album: song.album?.name ? { name: song.album.name, view: song.album.browseId ? { kind: 'album', id: song.album.browseId } : null } : null,
  year: null,
  duration: song.duration || null,
  plays: null,
  recommended: [],
  popular: [],
  releases: [],
  albums: [],
  artistView: null,
  loading: true,
});

const cardOf = (c: YtCollection): DetailCard => ({
  title: c.title,
  sub: c.subtitle,
  image: bestThumb(c.thumbnails, 300),
  raw: c.thumbnails?.[c.thumbnails.length - 1] || '',
  view: c.kind === 'artist' ? { kind: 'artist', id: c.browseId } : { kind: c.kind === 'playlist' ? 'playlist' : 'album', id: c.browseId },
});
const fromTrack = (t: YtTrack): DetailTrack => ({ song: trackToSong(t), plays: t.plays });
const norm = (s = '') => s.toLowerCase().replace(/[^a-z0-9ऀ-ൿ]+/g, ' ').trim();

@Injectable({ providedIn: 'root' })
export class SongDetailsService {
  private readonly ui = inject(UiStateService);
  private readonly api = inject(YtMusicApi);

  private readonly cache = new Map<string, SongDetails>();
  readonly details = signal<SongDetails | null>(null);
  /** The YouTube Music tracks behind the lists (to play them as a queue). */
  readonly ytLists = new Map<string, { recommended: YtTrack[]; popular: YtTrack[] }>();

  private readonly wanted = computed(() => {
    // Desktop only: phones show the expanded sheet, not the song page (no extra catalog requests there)
    const phone = window.matchMedia('(max-width: 768px)').matches;
    const full = phone
      ? this.ui.panelExpanded() && !this.ui.panelHidden() && this.ui.nowTab() === 'song' // the phone sheet's Song pane
      : this.ui.nowPlayingSize() === 'full' && !this.ui.panelHidden();
    return full ? this.ui.nowSong() : null;
  });

  constructor() {
    effect(() => {
      const song = this.wanted();
      if (!song) return;
      untracked(() => this.load(song));
    });
  }

  private set(d: SongDetails) {
    this.cache.set(d.key, d);
    if (String(this.ui.nowSong()?.id) === d.key) this.details.set({ ...d });
  }

  private async load(song: StoredSong): Promise<void> {
    const key = String(song.id);
    const hit = this.cache.get(key);
    if (hit) return this.details.set(hit);
    const d = empty(key, song);
    this.set(d);
    const videoId = song.videoId || videoIdOf(song.id);
    try {
      if (!isWeb && videoId) await this.loadCatalog(d, song, videoId);
      else await this.loadItunes(d, song);
    } catch (error) {
      console.warn('[song page]', error?.message || error);
    }
    d.loading = false;
    this.set(d);
  }

  // ---------- app mode: the music catalog ----------
  private async loadCatalog(d: SongDetails, song: StoredSong, videoId: string): Promise<void> {
    const artistId = song.artists?.find((a) => a.browseId)?.browseId || null;
    const albumId = song.album?.browseId || null;
    const lists = { recommended: [] as YtTrack[], popular: [] as YtTrack[] };
    this.ytLists.set(d.key, lists);
    const [radio, artist, album] = await Promise.allSettled([
      this.api.queue(videoId),
      artistId ? this.api.artist(artistId) : Promise.reject(new Error('no artist id')),
      albumId ? this.api.album(albumId) : Promise.reject(new Error('no album id')),
    ]);
    if (radio.status === 'fulfilled') {
      const self = radio.value.tracks.find((t) => t.videoId === videoId);
      d.plays = self?.plays || null;
      d.duration = d.duration || self?.durationS || null;
      lists.recommended = radio.value.tracks.filter((t) => t.videoId !== videoId && !t.isLive).slice(0, 10);
      d.recommended = lists.recommended.map(fromTrack);
    }
    if (album.status === 'fulfilled') d.year = album.value.header.year ? String(album.value.header.year) : null;
    if (artist.status === 'fulfilled') {
      const a = artist.value;
      d.artistView = { kind: 'artist', id: artistId };
      d.artist = { name: a.header.title || d.artist?.name, image: a.header.thumbnails?.length ? bestThumb(a.header.thumbnails, 240) : null, view: d.artistView };
      const top = a.sections.find((s) => s.tracks?.length);
      lists.popular = (top?.tracks || []).slice(0, 10);
      d.popular = lists.popular.map(fromTrack);
      const cols = (re: RegExp) => a.sections.find((s) => re.test(s.title) && s.collections?.length)?.collections || [];
      d.albums = cols(/album/i).slice(0, 8).map(cardOf);
      d.releases = cols(/single|release|\bep\b/i).slice(0, 8).map(cardOf);
      if (!d.year) {
        const own = [...d.albums, ...d.releases].find((c) => norm(c.title) === norm(song.album?.name));
        d.year = own?.sub.match(/\b(19|20)\d\d\b/)?.[0] || null;
      }
    }
    if (!d.recommended.length && !d.popular.length) await this.loadItunes(d, song); // nothing from the catalog
  }

  // ---------- web mode: iTunes ----------
  private async loadItunes(d: SongDetails, song: StoredSong): Promise<void> {
    const artist = d.artist?.name || song.songSinger;
    const itunesId = String(song.id).startsWith('itunes:') ? String(song.id).slice(7) : null;
    const [byArtist, byGenre, lookup] = await Promise.allSettled([
      artist ? searchItunes(artist, 25, isWeb) : Promise.resolve([]),
      song.genre ? searchItunes(`${song.genre} hits`, 20, isWeb) : Promise.resolve([]),
      itunesId ? this.itunesLookup(itunesId) : Promise.resolve(null),
    ]);
    const me = norm(song.songName);
    const others = (list: SongData[]) => list.filter((s) => String(s.id) !== d.key && norm(s.name) !== me);
    const artistSongs = byArtist.status === 'fulfilled' ? others(byArtist.value) : [];
    const mine = artistSongs.filter((s) => norm(s.singer).includes(norm(artist).split(' ')[0] || ''));
    d.popular = (mine.length >= 3 ? mine : artistSongs).slice(0, 10).map((s) => ({ song: s }));
    const shown = new Set(d.popular.map((t) => norm(t.song.name)));
    const genre = byGenre.status === 'fulfilled' ? others(byGenre.value) : [];
    const rest = artistSongs.filter((s) => !shown.has(norm(s.name)));
    d.recommended = [...genre.filter((s) => norm(s.singer) !== norm(artist)), ...rest].slice(0, 10).map((s) => ({ song: s }));
    const info = lookup.status === 'fulfilled' ? lookup.value : null;
    if (info) {
      d.album = info.collectionName ? { name: info.collectionName, view: null } : d.album;
      d.year = info.releaseDate ? info.releaseDate.slice(0, 4) : d.year;
    }
  }

  private async itunesLookup(id: string): Promise<{ collectionName?: string; releaseDate?: string } | null> {
    const res = await fetch(`https://itunes.apple.com/lookup?${new URLSearchParams({ id, country: 'IN' })}`, { redirect: 'manual' });
    if (!res.ok) return null;
    return (await res.json()).results?.[0] || null;
  }
}
