import { DestroyRef, Directive, ElementRef, afterNextRender, computed, inject, output } from '@angular/core';
import { SongData } from '../../core/models';
import { imageUrl } from '../../core/media';
import { PlayQueueService } from '../../core/play-queue.service';
import { StorageService } from '../../core/storage.service';
import { UiStateService } from '../../core/ui-state.service';
import { PlaySongService } from '../../playback/play-song.service';

/** What a ⋮ button (or a long press / right-click) on a song of the home visuals sends to the song menu. */
export interface SongMenuRequest {
  song: SongData;
  anchor: HTMLElement;
}

// Shared bits of the home visuals (cover flow, bone chart, song cloud, graveyard; styles: src/home-viz.css):
//  - play a song exactly like a card does (a hand-picked song ends any playlist queue);
//  - ⋮ → `menu` output, opened by the page's SongMenuComponent;
//  - performance: the host gets `.is-live` only while it is on screen (IntersectionObserver), and every looping
//    animation in home-viz.css runs only under `.is-live`, so off-screen visuals cost nothing.
@Directive()
export abstract class VizBase {
  private readonly queue = inject(PlayQueueService);
  private readonly storage = inject(StorageService);
  private readonly playSongService = inject(PlaySongService);
  protected readonly ui = inject(UiStateService);
  protected readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  readonly menu = output<SongMenuRequest>();

  protected readonly img = (src: string) => imageUrl(src);
  /** The song in the player bar (its cover / bar / stone gets the "playing" look). */
  protected readonly nowId = computed(() => String(this.ui.nowSong()?.id ?? ''));

  constructor() {
    const destroyRef = inject(DestroyRef);
    afterNextRender(() => {
      const el = this.host.nativeElement;
      const io = new IntersectionObserver(
        ([e]) => {
          el.classList.toggle('is-live', e.isIntersecting);
          if (e.isIntersecting) el.classList.add('is-seen'); // one-time entrances (the chart's bars rising)
        },
        { rootMargin: '80px 0px' },
      );
      io.observe(el);
      destroyRef.onDestroy(() => io.disconnect());
    });
  }

  protected play(song: SongData): void {
    this.queue.clearQueue();
    this.storage.saveSong(song);
    this.playSongService.playSong(song.id);
  }

  protected openMenu(event: Event, song: SongData, anchor?: HTMLElement): void {
    event.preventDefault();
    event.stopPropagation(); // don't play the song
    this.menu.emit({ song, anchor: anchor || (event.currentTarget as HTMLElement) });
  }
}
