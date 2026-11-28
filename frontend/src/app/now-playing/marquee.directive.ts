import { Directive, ElementRef, Input, OnChanges, OnDestroy, inject } from '@angular/core';

// Shows text in an element; if it's too long to fit, it scrolls side to side
// (like Spotify's now-playing title) instead of being cut off. (Port of marquee.js.)
// Usage: <div id="playingBarName" class="name" [appMarquee]="text"></div>. null/undefined = leave the element as is
// (the old page started with empty elements until the first setMarqueeText).
const marqueeElements = new Set<HTMLElement>();

const updateMarquee = (el: HTMLElement) => {
  const inner = el.querySelector('.scrollText');
  el.classList.remove('scrolling');
  const overflow = inner.scrollWidth - el.clientWidth;
  if (overflow > 0) {
    el.style.setProperty('--marquee-distance', `${overflow}px`);
    // ~40px per second, at least 4s each way
    el.style.setProperty('--marquee-duration', `${Math.max(4, overflow / 40)}s`);
    el.classList.add('scrolling');
  }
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
  window.addEventListener('resize', () => marqueeElements.forEach(updateMarquee));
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
