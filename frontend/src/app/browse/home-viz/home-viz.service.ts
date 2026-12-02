import { Injectable, computed, inject } from '@angular/core';
import { SongData, StoredSong } from '../../core/models';
import { StorageService } from '../../core/storage.service';
import { UiStateService } from '../../core/ui-state.service';
import { OnlineRow, OnlineRowsService } from '../online-rows.service';
import { HomeSongsService } from '../home-songs.service';
import { HomeStyleService } from '../bubbles/home-style.service';

/** bubbles = the Bubbles home style (bubbles/home-style.service.ts): every song row is a bubble cloud. */
export type RowFormat = 'flow' | 'chart' | 'list' | 'bubbles';

/** Fewest songs a row needs to become a visual (fewer stay a plain row). */
const MIN_SONGS = 5;
/** The graveyard's old plays skip the latest ones (the Speed dial shows those); at most this many of them. */
const FRESH_PLAYS = 12;
const MAX_OLD_STONES = 8;
/** Stones drawn in the graveyard; the merged rows' songs beyond this stay on the page as hidden autoplay markers. */
const MAX_STONES = 24;

// The three online rows merged into the graveyard: OnlineRow.grave = the three genre rows this listener cares least
// about (online-rows.service.ts rankGenreRows; cold start = Lo-fi flips · EDM & Dance · Pop hits, as before).

/** One cloud song: `rank` = 1 for the first song of its row … → 0 for the last (one input of "how yours"). */
export interface CloudEntry {
  song: SongData;
  rank: number;
}

/** One headstone: `row` = the merged row it came from (its songs are autoplay markers), '' = an old play. */
export interface GraveStone {
  song: SongData;
  row: string;
}
export interface Graveyard {
  stones: GraveStone[];
  /** Songs of the merged rows that got no stone: hidden markers, so autoplay still reaches them. */
  markers: SongData[];
}

const stored = (s: StoredSong): SongData => ({ ...s, id: s.id, name: s.songName, singer: s.songSinger, image: s.songImage, song: s.songAudio });

// Which home section gets which look (phone m-home and the desktop main view use the same answer).
// v4 (2026-11-29, user: "merge rows into the visuals, so they take the rows' space"):
//  - the 1st song row on the page (personal "Picked for your bones", else the first online row) → cover flow;
//  - the 4th song row → bone chart (equalizer bars, top 10 by rank);
//  - "Dig through time" after the 3rd online row on the page;
//  - the graveyard "Back from the grave" = old plays + the songs of THREE online rows (OnlineRow.grave; those rows are
//    no longer drawn), after the 6th online row on the page;
//  - the song cloud "Your top bones" = the songs of Marrow's FIVE own rows (the rows are no longer drawn), where
//    those rows were (the end of the page).
// Merged songs stay autoplay markers (.App__section-grid-item[data-song-id], up-next.service.ts) inside the visual,
// so each song is still on the page once and "next song" reaches it. The visuals sit rows apart, never two at once.
@Injectable({ providedIn: 'root' })
export class HomeVizService {
  private readonly online = inject(OnlineRowsService);
  private readonly home = inject(HomeSongsService);
  private readonly storage = inject(StorageService);
  private readonly ui = inject(UiStateService);
  private readonly homeStyle = inject(HomeStyleService);

  readonly listSongs = (songs: SongData[]) => songs.filter((s) => !s.episode);

  /** Is this online row merged into the graveyard (not drawn as a row)? */
  merged(row: OnlineRow): boolean {
    return !!row.grave;
  }

  /** Online rows drawn as rows, in page order. */
  readonly pageRows = computed(() => this.online.rows().filter((r) => !this.merged(r)));
  private readonly visibleRows = computed(() => this.pageRows().filter((r) => !r.hidden()));

  /** Song rows in page order (taste row first), only the ones on screen with enough songs. */
  private readonly songRows = computed(() =>
    [...this.online.tasteRows(), ...this.pageRows()].filter((r) => !r.hidden() && r.kind() === 'music' && this.listSongs(r.songs()).length >= MIN_SONGS),
  );
  private readonly flowRow = computed(() => this.songRows()[0] || null);
  private readonly chartRow = computed(() => this.songRows()[3] || null);

  format(row: OnlineRow): RowFormat {
    if (this.homeStyle.bubbles() && row.kind() === 'music' && this.listSongs(row.songs()).length) return 'bubbles';
    if (row === this.flowRow()) return 'flow';
    if (row === this.chartRow()) return 'chart';
    return 'list';
  }

  /** The online row "Dig through time" follows (the 3rd on screen). */
  readonly timeAfter = computed(() => {
    const visible = this.visibleRows();
    return visible[2] || visible[visible.length - 1] || null;
  });

  /** The online row the graveyard follows (the 6th on screen, or the last one when there are fewer). */
  readonly graveAfter = computed(() => {
    const visible = this.visibleRows();
    const at = visible[5] || visible[visible.length - 1] || null;
    return at === this.timeAfter() && visible.length > 1 ? null : at; // too few rows: the graveyard goes to the end
  });

  /** The song cloud: Marrow's five own rows merged (each song once, in row order). */
  readonly cloudSongs = computed<CloudEntry[]>(() => {
    const seen = new Set<string>();
    const out: CloudEntry[] = [];
    for (const row of this.home.rows()) {
      const n = row.songs.length;
      row.songs.forEach((song, i) => {
        if (seen.has(String(song.id)) || song.episode) return;
        seen.add(String(song.id));
        out.push({ song, rank: n > 1 ? 1 - i / (n - 1) : 1 });
      });
    }
    return out;
  });

  /** Old plays (played before but not lately, newest first, in no row of the page) + the merged rows' songs
   *  (interleaved, so the yard mixes the three rows). Fewer than 3 stones → no graveyard. */
  readonly graveyard = computed<Graveyard>(() => {
    this.ui.nowSong(); // a new play can move a song out of (or into) the old plays
    const merged = this.online.rows().filter((r) => this.merged(r) && !r.hidden());
    const fromRows = merged.map((r) => this.listSongs(r.songs()));
    const onPage = new Set<string>();
    for (const r of [...this.online.tasteRows(), ...this.online.rows()]) for (const s of r.songs()) onPage.add(String(s.id));
    for (const r of this.home.rows()) for (const s of r.songs) onPage.add(String(s.id));
    const history = this.storage.getPlaysongData().map(String);
    const old = history.slice(0, Math.max(0, history.length - FRESH_PLAYS)).reverse();
    const byId = new Map(this.storage.getSongsFromLS().map((s) => [String(s.id), s]));
    const stones: GraveStone[] = old
      .filter((id) => !onPage.has(id))
      .map((id) => byId.get(id))
      .filter((s): s is StoredSong => !!s && !s.episode)
      .slice(0, MAX_OLD_STONES)
      .map((s) => ({ song: stored(s), row: '' }));
    const markers: SongData[] = [];
    const longest = Math.max(0, ...fromRows.map((l) => l.length));
    for (let i = 0; i < longest; i++) {
      fromRows.forEach((list, r) => {
        const song = list[i];
        if (!song) return;
        if (stones.length < MAX_STONES) stones.push({ song, row: merged[r].title });
        else markers.push(song);
      });
    }
    // only old plays and fewer than 3 of them: no graveyard (merged rows' songs always get one)
    return stones.length >= 3 || stones.some((s) => s.row) ? { stones, markers } : { stones: [], markers: [] };
  });
}
