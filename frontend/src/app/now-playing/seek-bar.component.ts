// A drag-to-seek progress bar with its time labels, for the phone Now Playing page (the player bar has its own, by
// id, in player-bar.component.ts). Same behaviour: the knob + time follow the finger while dragging, the song jumps
// once on release; click to jump; ← / → 5 s. Time updates are drawn straight into the DOM outside Angular.
import { AfterViewInit, Component, ElementRef, NgZone, OnDestroy, ViewEncapsulation, inject, viewChild } from '@angular/core';
import { PlayerService } from '../playback/player.service';

const fmt = (t: number) => (Number.isFinite(t) && t > 0 ? `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}` : '0:00');

@Component({
  selector: 'div[app-seek-bar]',
  encapsulation: ViewEncapsulation.None,
  host: { class: 'App__seek' },
  template: `<div #track class="App__seek-track" role="slider" tabindex="0" aria-label="Song position" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0">
      <div #fill class="App__seek-fill"></div>
      <div #knob class="App__seek-knob"></div>
    </div>
    <div class="App__seek-times"><span #now>0:00</span><span #total>0:00</span></div>`,
})
export class SeekBarComponent implements AfterViewInit, OnDestroy {
  private readonly player = inject(PlayerService);
  private readonly zone = inject(NgZone);
  private readonly track = viewChild.required<ElementRef<HTMLElement>>('track');
  private readonly fill = viewChild.required<ElementRef<HTMLElement>>('fill');
  private readonly knob = viewChild.required<ElementRef<HTMLElement>>('knob');
  private readonly nowLabel = viewChild.required<ElementRef<HTMLElement>>('now');
  private readonly totalLabel = viewChild.required<ElementRef<HTMLElement>>('total');
  private alive = true;

  ngAfterViewInit(): void {
    const track = this.track().nativeElement;
    const fill = this.fill().nativeElement;
    const knob = this.knob().nativeElement;
    const nowLabel = this.nowLabel().nativeElement;
    const totalLabel = this.totalLabel().nativeElement;
    let duration = 0;
    let dragging: number | null = null;
    let dragFraction = 0;

    const draw = (fraction: number, current: number) => {
      const p = Math.max(0, Math.min(1, fraction)) * 100;
      fill.style.width = `${p}%`;
      knob.style.left = `${p}%`;
      nowLabel.textContent = fmt(current);
      track.setAttribute('aria-valuenow', String(Math.round(p)));
      track.setAttribute('aria-valuetext', `${fmt(current)} of ${fmt(duration)}`);
    };
    const sync = () => {
      const { time } = this.player.getPlaybackTime();
      draw(duration ? time / duration : 0, time);
    };

    this.player.onTimeUpdate(({ current, duration: d }) => {
      if (!this.alive) return;
      duration = d || 0;
      totalLabel.textContent = fmt(duration);
      if (dragging === null) draw(duration ? current / duration : 0, current);
    });

    const fractionAt = (x: number) => {
      const r = track.getBoundingClientRect();
      return r.width ? Math.max(0, Math.min(1, (x - r.left) / r.width)) : 0;
    };
    const move = (e: PointerEvent) => {
      if (e.pointerId !== dragging) return;
      dragFraction = fractionAt(e.clientX);
      draw(dragFraction, dragFraction * duration);
    };
    const end = (e: PointerEvent, commit: boolean) => {
      if (e.pointerId !== dragging) return;
      dragging = null;
      track.classList.remove('is-dragging');
      if (commit && duration) this.player.seek(dragFraction);
      else sync();
    };
    this.zone.runOutsideAngular(() => {
      track.addEventListener('pointerdown', (e) => {
        if (e.button !== 0 || !duration) return;
        e.preventDefault();
        dragging = e.pointerId;
        track.setPointerCapture(e.pointerId);
        track.classList.add('is-dragging');
        move(e);
      });
      track.addEventListener('pointermove', move);
      track.addEventListener('pointerup', (e) => end(e, true));
      track.addEventListener('pointercancel', (e) => end(e, false));
      track.addEventListener('lostpointercapture', (e) => end(e, true));
      track.addEventListener('keydown', (e) => {
        if (!duration) return;
        const now = this.player.getPlaybackTime().time;
        const to = { ArrowLeft: now - 5, ArrowRight: now + 5, Home: 0, End: duration - 1 }[e.key];
        if (to === undefined) return;
        e.preventDefault();
        this.player.seekTo(Math.max(0, Math.min(duration - 0.5, to)));
      });
    });
  }

  ngOnDestroy(): void {
    this.alive = false; // PlayerService listeners can't be removed; this one just goes quiet
  }
}
