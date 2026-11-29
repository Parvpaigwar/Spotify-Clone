import { Injectable, computed, inject } from '@angular/core';
import { SongData, StoredSong } from '../../core/models';
import { StorageService } from '../../core/storage.service';
import { UiStateService } from '../../core/ui-state.service';
import { OnlineRow, OnlineRowsService } from '../online-rows.service';
import { HomeSongsService, LocalRow } from '../home-songs.service';

export type RowFormat = 'flow' | 'chart' | 'list';

/** Fewest songs a row needs to become a visual (fewer stay a plain row). */
const MIN_SONGS = 5;
/** The graveyard skips the latest plays (the Speed dial shows those) and holds at most this many stones. */
const FRESH_PLAYS = 12;
const MAX_STONES = 8;

const stored = (s: StoredSong): SongData => ({ ...s, id: s.id, name: s.songName, singer: s.songSinger, image: s.songImage, song: s.songAudio });

// Which home section gets which look (phone m-home and the desktop main view use the same answer, 2026-11-29,
// user: "don't present every section as the same list; at most one or two special visuals per screen"):
//  - the 1st song row on the page (personal "Picked for your bones", else the first online row) → cover flow;
//  - the 4th song row → bone chart (equalizer bars, top 10 by rank);
//  - after the 7th online row → the graveyard (songs you played before but not lately), only with history;
//  - after the 9th online row → "Dig through time" (time-dial.component.ts: spin a record through the decades);
//  - Marrow's 2nd own row → the song cloud (bigger = more yours).
// Everything else stays the 4280 rows / cards. The visuals sit several rows apart, so a screen never holds two.
@Injectable({ providedIn: 'root' })
export class HomeVizService {
  private readonly online = inject(OnlineRowsService);
  private readonly home = inject(HomeSongsService);
  private readonly storage = inject(StorageService);
  private readonly ui = inject(UiStateService);

  readonly listSongs = (songs: SongData[]) => songs.filter((s) => !s.episode);

  /** Song rows in page order (taste row first), only the ones on screen with enough songs. */
  private readonly songRows = computed(() =>
    [...this.online.tasteRows(), ...this.online.rows()].filter((r) => !r.hidden() && r.kind() === 'music' && this.listSongs(r.songs()).length >= MIN_SONGS),
  );
  private readonly flowRow = computed(() => this.songRows()[0] || null);
  private readonly chartRow = computed(() => this.songRows()[3] || null);

  format(row: OnlineRow): RowFormat {
    if (row === this.flowRow()) return 'flow';
    if (row === this.chartRow()) return 'chart';
    return 'list';
  }

  /** The local row drawn as the song cloud. */
  readonly cloudRow = computed<LocalRow | null>(() => this.home.rows()[1] || null);

  /** The online row the graveyard follows (the 7th on screen, or the last one when there are fewer). */
  readonly graveAfter = computed(() => {
    const visible = this.online.rows().filter((r) => !r.hidden());
    return visible[6] || visible[visible.length - 1] || null;
  });

  /** The online row "Dig through time" follows (the 9th on screen: well apart from the graveyard and the cloud). */
  readonly timeAfter = computed(() => {
    const visible = this.online.rows().filter((r) => !r.hidden());
    return visible[8] || visible[visible.length - 1] || null;
  });

  /** Songs played before but not lately, newest first, never one that is already in a row on this page (each song
   *  shows once). Fewer than 3 → no graveyard. */
  readonly graveSongs = computed<SongData[]>(() => {
    this.ui.nowSong(); // a new play can move a song out of (or into) the graveyard
    const onPage = new Set<string>();
    for (const r of [...this.online.tasteRows(), ...this.online.rows()]) for (const s of r.songs()) onPage.add(String(s.id));
    for (const r of this.home.rows()) for (const s of r.songs) onPage.add(String(s.id));
    const history = this.storage.getPlaysongData().map(String);
    const old = history.slice(0, Math.max(0, history.length - FRESH_PLAYS)).reverse();
    const byId = new Map(this.storage.getSongsFromLS().map((s) => [String(s.id), s]));
    const out = old
      .filter((id) => !onPage.has(id))
      .map((id) => byId.get(id))
      .filter((s): s is StoredSong => !!s && !s.episode)
      .slice(0, MAX_STONES)
      .map(stored);
    return out.length >= 3 ? out : [];
  });
}
