import { DestroyRef, Directive, ElementRef, afterNextRender, computed, inject, output } from '@angular/core';
import { SongData } from '../../core/models';
import { coverAt, imageUrl } from '../../core/media';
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
  /** A small cover (chart caps, cloud orbs, stone medals): a small bitmap to fetch and decode. */
  protected readonly imgAt = (src: string, px: number) => coverAt(src, px);
  /** The song in the player bar (its cover / bar / stone gets the "playing" look). */
  protected readonly nowId = computed(() => String(this.ui.nowSong()?.id ?? ''));

  constructor() {
    const destroyRef = inject(DestroyRef);
    afterNextRender(() => {
      const el = this.host.nativeElement;
      const io = new IntersectionObserver(
        (entries) => {
          const e = entries[entries.length - 1]; // several can queue up (layout shifts while rows load): the newest wins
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
    // a touch long-press already opened it (Android also sends contextmenu for the same press)
    if (event.type === 'contextmenu' && performance.now() - this.pressedAt < 1200) return;
    this.menu.emit({ song, anchor: anchor || (event.currentTarget as HTMLElement) });
  }

  // ---------- long-press (touch / pen) = the song menu; mouse uses right-click (contextmenu) ----------
  private pressTimer = 0;
  /** When the last long-press fired: the click that follows it must not play the song. */
  private pressedAt = -1e9;
  private swallowClick = false;

  protected pressStart(event: PointerEvent, song: SongData): void {
    this.swallowClick = false;
    if (event.pointerType === 'mouse' || !event.isPrimary) return;
    const target = event.currentTarget as HTMLElement;
    const x0 = event.clientX;
    const y0 = event.clientY;
    const done = () => {
      clearTimeout(this.pressTimer);
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', done);
      target.removeEventListener('pointercancel', done);
    };
    const move = (e: PointerEvent) => Math.hypot(e.clientX - x0, e.clientY - y0) > 10 && done(); // a scroll, not a press
    target.addEventListener('pointermove', move, { passive: true });
    target.addEventListener('pointerup', done);
    target.addEventListener('pointercancel', done);
    clearTimeout(this.pressTimer);
    this.pressTimer = window.setTimeout(() => {
      done();
      this.pressedAt = performance.now();
      this.swallowClick = true;
      navigator.vibrate?.(12);
      this.menu.emit({ song, anchor: target });
    }, 480);
  }

  /** A tap right after a long-press is the end of that press, not a tap: swallowed whole (a click reaching the
   *  document would close the song menu the press just opened). */
  protected wasLongPress(event?: Event): boolean {
    const was = this.swallowClick;
    this.swallowClick = false;
    if (was && event) {
      event.preventDefault();
      event.stopPropagation();
    }
    return was;
  }
}
