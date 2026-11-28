import { Component, inject, signal } from '@angular/core';
import { SongData } from '../core/models';
import { FALLBACK_IMAGE } from '../core/media';
import { albumSongs } from '../core/itunes';
import { YoutubeService } from '../core/youtube.service';
import { SongCardComponent } from './song-card.component';
import { Release, WhatsNewService } from './whats-new.service';
import { ViewService } from './view.service';

// The bell's page: new releases from the artists you play (whats-new.service.ts). Opening it clears the dot.
// App: a release opens its album page. Website: its songs open right here as a row of cards.
@Component({
  selector: 'section[app-whats-new-page]',
  host: { class: 'mw-page mw-whats-new' },
  imports: [SongCardComponent],
  template: `
    <header class="mw-page-head">
      <img class="mw-page-art" src="/theme/pins/gold-headphones.webp" alt="" aria-hidden="true" />
      <div>
        <p class="ytm-kicker">What's new</p>
        <h1>Fresh from the grave</h1>
        <p class="ytm-sub">
          @if (news.artists().length) { New releases from {{ news.artists().slice(0, 3).join(', ') }}{{ news.artists().length > 3 ? ' and more' : '' }} }
          @else { Play a few songs and the bell will ring when your artists drop something new. }
        </p>
      </div>
    </header>

    @if (news.loading() && !news.releases().length) {
      <p class="App__search-status">Listening for new bones…</p>
    } @else if (!news.releases().length) {
      <p class="App__search-status is-empty">{{ news.artists().length ? 'Nothing new from your artists right now.' : 'Nothing to show yet.' }}</p>
    } @else {
      <ul class="mw-release-list">
        @for (r of news.releases(); track r.id) {
          <li>
            <button class="mw-release" [class.is-new]="r.at > seenBefore" [class.is-open]="openId() === r.id" [attr.data-release]="r.id" (click)="open(r)">
              <img [src]="r.image || fallback" alt="" loading="lazy" (error)="$any($event.target).src = fallback" />
              <span class="mw-release-text">
                <strong>{{ r.title }}</strong>
                <span>{{ r.kind }} · {{ r.artist }}</span>
              </span>
              <span class="mw-release-date">@if (r.at > seenBefore) {<em>New</em>} {{ r.label }}</span>
            </button>
          </li>
        }
      </ul>
      @if (openId()) {
        <section class="App__section App__your-shows App__section--expanded mw-release-songs">
          <div class="App__section-header"><h2>{{ openTitle() }}</h2></div>
          @if (tracks().length) {
            <div class="App__section-grid-container songRow">@for (song of tracks(); track song.id) {<div app-song-card [song]="song"></div>}</div>
          } @else {
            <p class="App__search-status">Digging it up…</p>
          }
        </section>
      }
    }
  `,
})
export class WhatsNewPageComponent {
  protected readonly news = inject(WhatsNewService);
  private readonly views = inject(ViewService);
  private readonly youtube = inject(YoutubeService);
  protected readonly fallback = FALLBACK_IMAGE;
  /** "New" badges: what was new before this visit (the dot is cleared as the page opens). */
  protected readonly seenBefore = this.news.seenAt();
  protected readonly openId = signal<string | null>(null);
  protected readonly openTitle = signal('');
  protected readonly tracks = signal<SongData[]>([]);

  constructor() {
    this.news.refresh().finally(() => this.news.markSeen());
    this.news.markSeen();
  }

  protected async open(r: Release): Promise<void> {
    if (r.collection) return this.views.open({ kind: 'album', id: r.collection.browseId, title: r.title });
    if (!r.itunesId) return;
    this.openId.set(r.id);
    this.openTitle.set(`${r.title} · ${r.artist}`);
    this.tracks.set([]);
    try {
      const songs = await albumSongs(r.itunesId, this.youtube.youtubeEnabled);
      if (this.openId() === r.id) this.tracks.set(songs);
    } catch {
      if (this.openId() === r.id) this.openTitle.set(`${r.title}: couldn't dig it up, try again`);
    }
  }
}
