import {
  Component,
  DestroyRef,
  DOCUMENT,
  ElementRef,
  ViewEncapsulation,
  afterRenderEffect,
  NgZone,
  inject,
  viewChild,
} from '@angular/core';
import { PlayerService } from '../playback/player.service';
import { DEFS, RIDER_SPOTS, VEHICLES, VehiclesService } from './vehicles.service';

// Road lane between the page and the player: the vehicle drives along it with the song (port of vehicles.js).
// Smoothness: the player reports the time only ~4×/s (video: 2×/s), so moving on those events makes the vehicle
// hop. While a song plays, a requestAnimationFrame loop (outside Angular) reads the exact time every frame and
// moves the vehicle with a GPU transform (translate3d) and reveals the driven trail with clip-path, so nothing
// triggers layout or change detection: 60 fps glide. Paused / seeking / dragging: placed once.
//  - click it  → it does a trick (hop, wheelie, honk…)
//  - drag it   → seek: drop it anywhere on the road and the song jumps there
//  - click the lane (not the vehicle) → seek
@Component({
  selector: 'div[app-ride-lane]',
  encapsulation: ViewEncapsulation.None,
  host: { '(click)': 'laneClick($event)' },
  template: `<div class="App__ride-road"><div #driven id="rideDriven" class="App__ride-driven"></div></div>
<div #dot id="rideCar" class="App__ride-car"
  (pointerdown)="pointerDown($event)" (pointermove)="pointerMove($event)"
  (pointerup)="endDrag($event)" (pointercancel)="endDrag($event)"
  (animationend)="animationEnd($event)"></div>`,
})
export class RideLaneComponent {
  private readonly player = inject(PlayerService);
  private readonly vehicles = inject(VehiclesService);
  private readonly document = inject(DOCUMENT);
  private readonly container: HTMLElement = inject(ElementRef).nativeElement;

  private readonly dotRef = viewChild<ElementRef<HTMLElement>>('dot');
  private readonly drivenRef = viewChild<ElementRef<HTMLElement>>('driven');
  private get dot() {
    return this.dotRef()?.nativeElement;
  }

  private drag: { startX: number; moved: boolean; fraction: number | null } | null = null;
  private alive = true;
  private readonly zone = inject(NgZone);
  private duration = 0;
  private laneWidth = 0;
  private frame = 0;
  private lastX = -1;
  private resize: ResizeObserver | null = null;

  constructor() {
    this.player.onTimeUpdate(({ current, duration }) => {
      this.duration = duration || 0;
      if (!this.alive || !this.dot) return; // not rendered yet
      if (!this.frame && !this.container.dataset['dragging']) this.place(duration ? current / duration : 0);
    });
    this.player.onPlayStateChange((playing) => (playing ? this.startGlide() : this.stopGlide()));
    this.zone.runOutsideAngular(() => {
      // the observer's own size (no forced layout); it reports once right after the first layout
      this.resize = new ResizeObserver((entries) => {
        this.laneWidth = entries[entries.length - 1].contentRect.width;
        this.lastX = -1;
        const { time } = this.player.getPlaybackTime();
        if (this.dot) this.place(this.duration ? time / this.duration : 0);
      });
      this.resize.observe(this.container);
    });
    inject(DestroyRef).onDestroy(() => {
      this.alive = false;
      this.stopGlide();
      this.resize?.disconnect();
    });

    // setVehicle: draw the vehicle + rider into #rideCar (after render, so #rideCar exists)
    afterRenderEffect(() => {
      const mood = this.vehicles.vehicle();
      if (mood === null) return;
      this.render(mood);
    });
  }

  private place(fraction: number): void {
    const f = Math.min(1, Math.max(0, fraction || 0));
    const width = this.laneWidth; // 0 = not laid out yet: the ResizeObserver places the dot right after the first layout
    if (!width) return;
    const x = Math.round(f * width * 2) / 2; // half-pixel steps: no sub-pixel shimmer
    if (x === this.lastX) return;
    this.lastX = x;
    this.dot.style.transform = `translate3d(${x}px, 0, 0) translateX(-50%)`;
    this.drivenRef().nativeElement.style.clipPath = `inset(-14px ${((1 - f) * 100).toFixed(3)}% -14px -14px)`;
  }

  // Every frame while playing: the exact playback position (audio.currentTime / the video's getCurrentTime)
  private startGlide(): void {
    if (this.frame) return;
    this.zone.runOutsideAngular(() => {
      const tick = () => {
        if (!this.alive) return;
        if (this.dot && !this.container.dataset['dragging'] && this.duration) {
          const { time } = this.player.getPlaybackTime();
          this.place(time / this.duration);
        }
        this.frame = requestAnimationFrame(tick);
      };
      this.frame = requestAnimationFrame(tick);
    });
  }

  private stopGlide(): void {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
  }

  private accent(): string {
    return getComputedStyle(this.document.body).getPropertyValue('--mood-accent').trim() || '#a45bff';
  }

  private render(mood: string): void {
    const dot = this.dot;
    const v = VEHICLES[mood] || VEHICLES['drive'];
    const spot = RIDER_SPOTS[mood] || RIDER_SPOTS['drive'];
    dot.dataset['vehicle'] = mood;
    dot.title = `${v.name}: click for a trick, drag to jump in the song`;
    dot.innerHTML = `
<span class="ride" aria-hidden="true">
  <span class="ride-bubble"></span>
  <span class="ride-body">
    <svg class="ride-svg" viewBox="0 0 64 40" overflow="visible">${DEFS}${v.svg(this.accent())}</svg>
    <span class="ride-rider" style="--rx:${spot.x};--ry:${spot.y};--rs:${spot.size};background-image:url('/theme/pins/${v.rider}.webp')"></span>
  </span>
  <span class="ride-puffs"><i></i><i></i><i></i></span>
</span>`;
    dot.setAttribute('role', 'slider');
    dot.setAttribute('aria-label', `Song position (${v.name})`);
  }

  // ---------- click = trick, drag = seek ----------
  private trick(): void {
    const v = VEHICLES[this.vehicles.current] || VEHICLES['drive'];
    const ride = this.dot.querySelector<HTMLElement>('.ride');
    if (!ride) return;
    ride.querySelector('.ride-bubble').textContent = v.trick;
    ride.classList.remove('is-trick');
    void ride.offsetWidth; // restart the animation
    ride.classList.add('is-trick');
  }

  animationEnd(e: AnimationEvent): void {
    if (e.animationName.startsWith('trick')) this.dot.querySelector('.ride')?.classList.remove('is-trick');
  }

  pointerDown(e: PointerEvent): void {
    e.preventDefault();
    e.stopPropagation();
    this.dot.setPointerCapture(e.pointerId);
    this.drag = { startX: e.clientX, moved: false, fraction: null };
  }

  pointerMove(e: PointerEvent): void {
    const drag = this.drag;
    if (!drag) return;
    if (Math.abs(e.clientX - drag.startX) > 4) drag.moved = true;
    if (!drag.moved) return;
    const rect = this.container.getBoundingClientRect();
    drag.fraction = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    this.container.dataset['dragging'] = 'true'; // song-time updates don't move the vehicle while dragging
    this.place(drag.fraction);
  }

  endDrag(e: PointerEvent): void {
    if (!this.drag) return;
    const { moved, fraction } = this.drag;
    this.drag = null;
    delete this.container.dataset['dragging'];
    if (moved && fraction !== null) this.player.seek(fraction);
    else if (e.type === 'pointerup') this.trick();
  }

  // Clicking the lane (not the vehicle) also jumps there
  laneClick(e: MouseEvent): void {
    if (this.dot.contains(e.target as Node)) return;
    const rect = this.container.getBoundingClientRect();
    this.player.seek((e.clientX - rect.left) / rect.width);
  }
}
