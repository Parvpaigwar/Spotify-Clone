import {
  Component,
  DestroyRef,
  DOCUMENT,
  ElementRef,
  ViewEncapsulation,
  afterRenderEffect,
  inject,
  viewChild,
} from '@angular/core';
import { PlayerService } from '../playback/player.service';
import { DEFS, RIDER_SPOTS, VEHICLES, VehiclesService } from './vehicles.service';

// Road lane between the page and the player: the vehicle drives along it with the song (port of vehicles.js).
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

  constructor() {
    this.player.onTimeUpdate(({ current, duration }) => {
      if (!this.alive || !this.dot) return; // not rendered yet
      if (!this.container.dataset['dragging']) this.place(duration ? current / duration : 0);
    });
    inject(DestroyRef).onDestroy(() => (this.alive = false));

    // setVehicle: draw the vehicle + rider into #rideCar (after render, so #rideCar exists)
    afterRenderEffect(() => {
      const mood = this.vehicles.vehicle();
      if (mood === null) return;
      this.render(mood);
    });
  }

  private place(fraction: number): void {
    const pct = `${(Math.min(1, Math.max(0, fraction)) * 100).toFixed(3)}%`;
    this.dot.style.left = pct;
    this.drivenRef().nativeElement.style.width = pct;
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
