import { Directive, ElementRef, Input, OnChanges, OnDestroy, inject } from '@angular/core';

// Shows text in an element; if it's too long to fit, it scrolls side to side
// (like Spotify's now-playing title) instead of being cut off. (Port of marquee.js.)
// Usage: <div id="playingBarName" class="name" [appMarquee]="text"></div>. null/undefined = leave the element as is
// (the old page started with empty elements until the first setMarqueeText).
const marqueeElements = new Set<HTMLElement>();

// Measuring right when the text is set forced a synchronous layout of the whole app in the middle of a render
// (the first render after launch: ~2 s at 4× CPU, 2026-12-02 startup perf). Now every text change / resize only
// queues the element; once per animation frame (outside Angular's zone) all queued ones are measured first, then
// written, so the page is laid out once for all of them.
const queued = new Set<HTMLElement>();
let frame = 0;
const rootZone = <T>(fn: () => T): T => {
  const zone = (globalThis as any).Zone;
  return zone?.root ? zone.root.run(fn) : fn();
};
const flush = () => {
  frame = 0;
  const list = [...queued].filter((el) => el.isConnected);
  queued.clear();
  list.forEach((el) => el.classList.remove('scrolling'));
  const overflows = list.map((el) => (el.querySelector('.scrollText')?.scrollWidth ?? 0) - el.clientWidth); // reads
  list.forEach((el, i) => {
    const overflow = overflows[i];
    if (overflow > 0) {
      el.style.setProperty('--marquee-distance', `${overflow}px`);
      // ~40px per second, at least 4s each way
      el.style.setProperty('--marquee-duration', `${Math.max(4, overflow / 40)}s`);
      el.classList.add('scrolling');
    }
  });
};
const updateMarquee = (el: HTMLElement) => {
  queued.add(el);
  if (!frame && typeof requestAnimationFrame !== 'undefined') frame = rootZone(() => requestAnimationFrame(flush));
};

export const setMarqueeText = (el: HTMLElement, text: string) => {
  el.textContent = '';
  const inner = document.createElement('span');
  inner.className = 'scrollText';
  inner.textContent = text;
  el.append(inner);
  el.title = text;
  marqueeElements.add(el);
  updateMarquee(el);
};

// Re-check when the window size changes the available width
if (typeof window !== 'undefined') {
  rootZone(() => window.addEventListener('resize', () => marqueeElements.forEach(updateMarquee), { passive: true }));
}

@Directive({ selector: '[appMarquee]' })
export class MarqueeDirective implements OnChanges, OnDestroy {
  private readonly el: HTMLElement = inject(ElementRef).nativeElement;

  @Input() appMarquee: string | null | undefined;

  ngOnChanges(): void {
    if (this.appMarquee === null || this.appMarquee === undefined) return;
    setMarqueeText(this.el, this.appMarquee);
  }

  ngOnDestroy(): void {
    marqueeElements.delete(this.el);
  }
}
