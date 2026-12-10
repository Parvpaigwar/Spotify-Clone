import { Component, ElementRef, effect, inject, signal } from '@angular/core';
import { SongData } from '../../core/models';
import { imageUrl } from '../../core/media';
import { PlayQueueService } from '../../core/play-queue.service';
import { ToastService } from '../../ui/toast.service';
import { LibraryActionsService } from '../library-actions.service';
import { ViewService } from '../view.service';
import type { SongMenuRequest } from './viz-base';
import { NavStackService } from '../../core/nav-stack.service';
import { ShareService } from '../share/share.service';
import { DownloadsService, dlMenuIcon, dlMenuLabel } from '../../playback/downloads/downloads.service';

// The ⋮ menu of a home song (phone list rows and every home visual, phone and desktop): Play next, Save to
// playlist, Like, Go to <artist>. Fixed at the button; a page scroll, a click elsewhere or Escape closes it.
// Was inline in m-home.component (2026-11-29), moved here so the desktop home's visuals can use it too.
@Component({
  selector: 'div[app-song-menu]',
  host: { style: 'display: contents', '(document:click)': 'close()', '(document:keydown.escape)': 'close()' },
  template: `
    @if (at(); as m) {
      <div class="pl-menu m-menu" role="menu" [attr.aria-label]="'Actions for ' + m.song.name" [class.is-up]="m.up" [style.left.px]="m.x" [style.top.px]="m.y" (click)="$event.stopPropagation()">
        <div class="m-menu-song">
          <img [src]="img(m.song.image)" alt="" />
          <span class="m-song-text"><span class="m-song-title">{{ m.song.name }}</span><span class="m-song-sub">{{ m.song.singer }}</span></span>
        </div>
        <button role="menuitem" (click)="playNext(m.song)"><i class="fa-solid fa-list" aria-hidden="true"></i> {{ isQueued(m.song) ? 'Remove from Play next' : 'Play next' }}</button>
        <button role="menuitem" (click)="save($event, m.song)"><i class="fa-solid fa-plus" aria-hidden="true"></i> Save to playlist</button>
        <button role="menuitem" (click)="like(m.song)"><i [class]="actions.isLiked(m.song.id) ? 'fa-solid fa-heart' : 'fa-regular fa-heart'" aria-hidden="true"></i> {{ actions.isLiked(m.song.id) ? 'Remove from Liked Songs' : 'Add to Liked Songs' }}</button>
        @if (dl.canDownload(m.song)) {
          <button role="menuitem" class="dl-menuitem" [attr.data-dl]="dl.state(m.song)?.status || 'none'" (click)="download(m.song)"><i [class]="dlIcon(m.song)" aria-hidden="true"></i> {{ dlLabel(m.song) }}</button>
        }
        @if (!isEpisode(m.song)) {
          <button role="menuitem" class="m-menu-share" (click)="shareSong(m.song)"><i class="fa-solid fa-share-nodes" aria-hidden="true"></i> Share</button>
        }
        @if (artistOf(m.song); as a) {
          <button role="menuitem" (click)="artist(m.song)"><i class="fa-solid fa-user" aria-hidden="true"></i> Go to {{ a.name }}</button>
        }
      </div>
    }
  `,
})
export class SongMenuComponent {
  protected readonly actions = inject(LibraryActionsService);
  protected readonly dl = inject(DownloadsService);
  protected readonly dlIcon = (s: SongData) => dlMenuIcon(this.dl.state(s)?.status);
  protected readonly dlLabel = (s: SongData) => dlMenuLabel(this.dl.state(s));
  private readonly views = inject(ViewService);
  private readonly queue = inject(PlayQueueService);
  private readonly toast = inject(ToastService);
  private readonly share = inject(ShareService);
  private readonly el = inject<ElementRef<HTMLElement>>(ElementRef);

  protected readonly at = signal<{ song: SongData; x: number; y: number; up: boolean } | null>(null);
  private readonly navMenu = inject(NavStackService).overlay('menu', () => !!this.at(), () => this.close()); // Back closes it
  protected readonly img = (src: string) => imageUrl(src);

  constructor() {
    // a scroll of the page closes it (it's fixed to where the button was)
    effect((onCleanup) => {
      if (!this.at()) return;
      const main = this.el.nativeElement.closest('main') ?? this.el.nativeElement.closest('.sp-page')?.querySelector('.sp-body'); // search page: its body scrolls
      const close = () => this.close();
      main?.addEventListener('scroll', close, { passive: true, once: true });
      onCleanup(() => main?.removeEventListener('scroll', close));
    });
  }

  open({ song, anchor }: SongMenuRequest): void {
    if (this.at()?.song === song) return this.close();
    const r = anchor.getBoundingClientRect();
    const height = 6 * 44 + 72; // 6 items (with Share) + the song header
    const bar = document.getElementById('playingBar')?.getBoundingClientRect().height || 150;
    const up = r.bottom + 4 + height > window.innerHeight - bar - 8; // keep it above the player bar
    this.at.set({ song, x: Math.max(8, Math.min(r.right - 232, window.innerWidth - 240)), y: up ? Math.max(8, r.top - 4 - height) : r.bottom + 4, up });
  }
  close(): void {
    if (this.at()) this.at.set(null);
  }
  protected isEpisode = (song: SongData) => String(song.id).startsWith('pod:') || !!song['episode'];
  protected shareSong(song: SongData): void {
    this.close();
    void this.share.shareSong(song);
  }

  protected isQueued = (song: SongData) => this.queue.isInUpNext(song.id);
  protected playNext(song: SongData): void {
    this.close();
    if (this.queue.isInUpNext(song.id)) {
      this.queue.removeFromUpNext(song.id);
      this.toast.showToast('removedFromNext', song.name);
    } else this.actions.playNext(song);
  }
  protected save(event: Event, song: SongData): void {
    this.close();
    this.actions.openPicker(event, [song]);
  }
  protected download(song: SongData): void {
    this.close();
    this.dl.toggle(song);
  }
  protected like(song: SongData): void {
    this.close();
    this.actions.toggleLike(song);
  }
  protected artistOf = (song: SongData): { name: string; browseId: string } | null =>
    ((song['artists'] as { name: string; browseId: string | null }[] | undefined)?.find((a) => a.browseId) as any) || null;
  protected artist(song: SongData): void {
    this.close();
    const a = this.artistOf(song);
    if (a) this.views.open({ kind: 'artist', id: a.browseId, title: a.name });
  }
}
