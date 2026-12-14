import { Component, computed, effect, inject, signal } from '@angular/core';
import { SongData } from '../../core/models';
import { FALLBACK_IMAGE } from '../../core/media';
import { StorageService } from '../../core/storage.service';
import { UiStateService } from '../../core/ui-state.service';
import { LibraryActionsService } from '../../browse/library-actions.service';
import { totalTime } from '../../browse/playlist-page/playlist-page.component';
import { DL_SORTS, DlSort, DownloadsService, formatBytes } from './downloads.service';
import { APK_URL } from './download-sheet.component';
import { DownloadLocationComponent } from './download-location.component';

const time = (s?: number) => (s ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}` : '');

// The Downloads page (view kind 'downloads'): the songs stored on this device, in the playlist-page look.
// Play / Shuffle, sort, size per song + total + space left, Remove (per song and all, both confirmed inline),
// what's still downloading (progress, cancel) and the Wi-Fi only switch. Works offline: covers come from the
// stored cover blobs. On the website it explains that downloads live in the app.
@Component({
  selector: 'section[app-downloads-page]',
  imports: [DownloadLocationComponent],
  host: { class: 'pl-page dl-page' },
  template: `
    <header class="ytm-hero pl-hero pl-hero--art" style="--hero: url('/theme/pins/vinyl-skull.webp')">
      <span class="ytm-hero-cover cover--art pl-cover cover--pin dl-cover"><img src="/theme/pins/vinyl-skull.webp" alt="" /><i class="fa-solid fa-circle-down dl-cover-badge" aria-hidden="true"></i></span>
      <div class="ytm-hero-text">
        <p class="ytm-kicker">{{ dl.available ? 'On this device' : 'In the app' }}</p>
        <h1>Downloads</h1>
        <p class="ytm-sub pl-stats dl-stats">
          @if (dl.available) {
            <b>{{ dl.count() }} {{ dl.count() === 1 ? 'song' : 'songs' }}</b>
            @if (total()) {<span> • {{ total() }}</span>}
            <span> • {{ bytes(dl.totalBytes()) }}</span>
            @if (free(); as f) {<span class="dl-free"> • {{ f }} free</span>}
          } @else {
            <span>Songs that play without internet, kept on your phone.</span>
          }
        </p>
      </div>
    </header>

    @if (!dl.available) {
      <div class="dl-app-pitch">
        <img src="/theme/walkman.png" alt="" aria-hidden="true" />
        <div>
          <h2>Downloads live in the Marrow app</h2>
          <p>Songs on the website play through a video player that can't be saved. In the Android app, tap the download arrow on any song and it plays offline, even with the screen off.</p>
          <a class="ytm-pill ytm-pill--primary dl-apk" [href]="apk" download><i class="fa-brands fa-android" aria-hidden="true"></i> Get the Android app</a>
        </div>
      </div>
    } @else {
      <div class="pl-actions dl-actions">
        <button class="ytm-play" (click)="play(0)" [disabled]="!dl.count() || actions.isStarting('Downloads')" aria-label="Play downloads"><i class="fa-solid fa-play" aria-hidden="true"></i></button>
        <button class="ytm-icon pl-action" (click)="play(0, true)" [disabled]="!dl.count()" aria-label="Shuffle downloads" title="Shuffle play"><i class="fa-solid fa-shuffle" aria-hidden="true"></i></button>
        <label class="dl-sort">
          <i class="fa-solid fa-arrow-down-wide-short" aria-hidden="true"></i>
          <select [value]="dl.sort()" (change)="dl.setSort($any($event.target).value)" aria-label="Sort downloads">
            @for (s of sorts; track s.id) {<option [value]="s.id" [selected]="s.id === dl.sort()">{{ s.label }}</option>}
          </select>
        </label>
        @if (dl.count()) {
          @if (confirmAll()) {
            <span class="dl-confirm-all" role="group" aria-label="Remove every download?">
              <span>Remove all {{ dl.count() }}?</span>
              <button class="ytm-pill pl-danger" id="dlRemoveAllYes" (click)="removeAll()">Remove</button>
              <button class="ytm-pill" (click)="confirmAll.set(false)">Keep</button>
            </span>
          } @else {
            <button class="ytm-pill dl-remove-all" id="dlRemoveAll" (click)="confirmAll.set(true)"><i class="fa-regular fa-trash-can" aria-hidden="true"></i> Remove all</button>
          }
        }
      </div>

      @if (!dl.online()) {
        <p class="dl-note dl-note--offline" role="status"><i class="fa-solid fa-plane" aria-hidden="true"></i> You're offline. Downloaded songs still play.</p>
      } @else if (dl.waitingWifi()) {
        <p class="dl-note" role="status"><i class="fa-solid fa-wifi" aria-hidden="true"></i> Waiting for Wi-Fi to download {{ dl.queue().length }} {{ dl.queue().length === 1 ? 'song' : 'songs' }}.</p>
      }

      @if (pending().length) {
        <section class="dl-pending" aria-label="Downloading">
          <div class="dl-pending-head"><h2>Downloading</h2>
            <button class="ytm-pill" (click)="dl.cancelAll()">Cancel all</button></div>
          <ol class="dl-pending-list">
            @for (p of pending(); track p.id) {
              <li class="dl-pending-row" [attr.data-dl-id]="p.id" [attr.data-dl-status]="p.state?.status">
                <img [src]="p.image || fallback" alt="" loading="lazy" (error)="$any($event.target).src = fallback" />
                <span class="dl-pending-main">
                  <b>{{ p.name }}</b>
                  <small>
                    @switch (p.state?.status) {
                      @case ('downloading') {{{ pct(p.state?.progress) }}%@if (p.state?.total) { of {{ bytes(p.state!.total!) }}}}
                      @case ('error') {<span class="dl-err">{{ p.state?.error || 'Failed' }}</span>}
                      @default {{{ dl.online() ? 'Waiting' : 'Waiting for internet' }}}
                    }
                  </small>
                  <span class="dl-bar" aria-hidden="true"><i [style.transform]="'scaleX(' + (p.state?.progress || 0) + ')'"></i></span>
                </span>
                @if (p.state?.status === 'error') {
                  <button class="ytm-icon" (click)="dl.retry(p.id)" [attr.aria-label]="'Try ' + p.name + ' again'" title="Try again"><i class="fa-solid fa-rotate-right" aria-hidden="true"></i></button>
                } @else {
                  <button class="ytm-icon dl-cancel" (click)="dl.cancel(p.id)" [attr.aria-label]="'Cancel ' + p.name" title="Cancel"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
                }
              </li>
            }
          </ol>
        </section>
      }

      @if (!dl.ready()) {
        <p class="App__search-status ytm-status">Digging it up…</p>
      } @else if (dl.count()) {
        <ol class="ytm-tracks pl-tracks dl-tracks">
          @for (m of dl.sorted(); track m.id; let i = $index) {
            <li class="ytm-track dl-track" [class.is-current]="isCurrent(m)" [attr.data-song-id]="m.id" tabindex="0" (click)="play(i)" (keydown.enter)="play(i)">
              <span class="ytm-track-index"><span class="pl-num">@if (isCurrent(m)) {<i class="fa-solid fa-volume-high" aria-hidden="true"></i>} @else {{{ i + 1 }}}</span></span>
              <img class="ytm-track-cover" [src]="covers()[m.id] || m.image || fallback" alt="" loading="lazy" (error)="$any($event.target).src = fallback" />
              <span class="ytm-track-main">
                <b>{{ m.name }}</b>
                <small><i class="fa-solid fa-circle-arrow-down dl-badge" aria-label="Downloaded"></i> {{ m.singer }}<span class="dl-size-inline"> • {{ bytes(m.size) }}</span></small>
              </span>
              <span class="dl-size">{{ bytes(m.size) }}</span>
              <span class="ytm-track-actions dl-track-actions" (click)="$event.stopPropagation()">
                @if (confirmId() === m.id) {
                  <button class="ytm-pill pl-danger dl-remove-yes" (click)="remove(m.id)">Remove</button>
                  <button class="ytm-icon" (click)="confirmId.set(null)" aria-label="Keep it" title="Keep it"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
                } @else {
                  <button class="ytm-icon dl-remove" (click)="confirmId.set(m.id)" [attr.aria-label]="'Remove the download of ' + m.name" title="Remove download"><i class="fa-regular fa-trash-can" aria-hidden="true"></i></button>
                }
              </span>
              <span class="ytm-track-time">{{ time(m.duration) }}</span>
            </li>
          }
        </ol>
      } @else if (!pending().length) {
        <div class="pl-empty dl-empty">
          <img src="/theme/pins/headache-headphones.webp" alt="" aria-hidden="true" />
          <p>Nothing buried here yet. Tap <i class="fa-regular fa-circle-down" aria-label="the download arrow"></i> on a song, or Download on a playlist, and it plays without internet.</p>
        </div>
      }

      <section class="dl-settings" aria-label="Download settings">
        <button class="pf-row dl-wifi" type="button" role="switch" [attr.aria-checked]="dl.wifiOnly()" [class.is-on]="dl.wifiOnly()" (click)="dl.setWifiOnly(!dl.wifiOnly())">
          <span class="pf-row-main"><i class="fa-solid fa-wifi" aria-hidden="true"></i><span><b>Download on Wi-Fi only</b><small>{{ wifiNote() }}</small></span></span>
          <span class="App__switch" aria-hidden="true"><i></i></span>
        </button>
        <div app-download-location></div>
        @if (dl.onDevice) {
          <div class="dl-storage" aria-label="Storage">
            <small>{{ bytes(dl.totalBytes()) }} in downloads · saved as music files on this phone</small>
          </div>
        } @else if (dl.storageInfo(); as s) {
          <div class="dl-storage" aria-label="Storage">
            <span class="dl-storage-bar" aria-hidden="true"><i [style.width.%]="usedPct()"></i></span>
            <small>{{ bytes(dl.totalBytes()) }} in downloads · {{ bytes(max0(s.quota - s.usage)) }} free for Marrow on this device@if (s.persisted === false) { · may be cleared if the phone runs low on space}</small>
          </div>
        }
      </section>
    }
  `,
})
export class DownloadsPageComponent {
  protected readonly dl = inject(DownloadsService);
  protected readonly actions = inject(LibraryActionsService);
  private readonly storage = inject(StorageService);
  private readonly ui = inject(UiStateService);

  protected readonly sorts = DL_SORTS;
  protected readonly fallback = FALLBACK_IMAGE;
  protected readonly apk = APK_URL;
  protected readonly time = time;
  protected readonly bytes = formatBytes;
  protected readonly max0 = (n: number) => Math.max(0, n);
  protected readonly pct = (p?: number) => Math.round((p || 0) * 100);
  protected readonly confirmAll = signal(false);
  protected readonly confirmId = signal<string | null>(null);
  protected readonly covers = signal<Record<string, string>>({});

  protected readonly total = computed(() => totalTime(this.dl.items().reduce((t, m) => t + (m.duration || 0), 0)));
  protected readonly free = computed(() => {
    const s = this.dl.storageInfo();
    return s?.quota ? formatBytes(Math.max(0, s.quota - s.usage)) : '';
  });
  protected readonly usedPct = computed(() => {
    const s = this.dl.storageInfo();
    return s?.quota ? Math.min(100, Math.max(1, (this.dl.totalBytes() / s.quota) * 100)) : 0;
  });
  protected readonly wifiNote = computed(() => {
    if (this.dl.cellular() === null) return 'Holds downloads while the phone says it is on mobile data.';
    return this.dl.cellular() ? 'You are on mobile data right now.' : 'You are on Wi-Fi right now.';
  });
  /** Queued, downloading and failed songs. */
  protected readonly pending = computed(() => {
    this.dl.items();
    return [...this.dl.queue(), ...this.dl.failedSongs()].map((s) => ({ ...s, state: this.dl.state(s.id) }));
  });

  private readonly currentId = computed(() => {
    this.ui.nowSong();
    const h = this.storage.getPlaysongData();
    return String(h[h.length - 1] ?? '');
  });
  /** Catalog songs play as "yt:<id>", Marrow's own songs under their numeric id. */
  protected isCurrent = (m: { id: string; videoId: string; songId?: string | number }) =>
    (m.videoId ? m.id : String(m.songId ?? m.id.slice(4))) === this.currentId();

  constructor() {
    this.dl.refreshStorage();
    setTimeout(() => this.dl.backfillCovers(), 1500); // covers that failed at download time
    // covers from the stored blobs (they work offline)
    const asked = new Set<string>();
    effect(() => {
      for (const m of this.dl.items()) {
        if (asked.has(m.id) || !m.coverSize) continue;
        asked.add(m.id);
        this.dl.coverUrl(m.id).then((url) => url && this.covers.update((c) => ({ ...c, [m.id]: url })));
      }
    });
  }

  protected play(index: number, shuffle = false): void {
    const list: SongData[] = this.dl.sorted().map((m) => this.dl.toSong(m));
    if (list.length) this.actions.playAll(list, index, 'Downloads', shuffle);
  }

  protected remove(id: string): void {
    this.confirmId.set(null);
    this.dl.remove(id);
  }

  protected removeAll(): void {
    this.confirmAll.set(false);
    this.dl.removeAll();
  }

  protected readonly setSort = (s: DlSort) => this.dl.setSort(s);
}
