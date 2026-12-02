import { Component, computed, input, output } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { DayCount, bars } from './admin-api.service';

// One 30-day bar chart (inline SVG, one series). The heading opens the breakdown of that number.
@Component({
  selector: 'section[app-adm-chart]',
  host: { class: 'adm-card adm-chart', '[attr.data-chart]': 'key()' },
  imports: [DecimalPipe],
  template: `
    <div class="adm-card-head">
      <button type="button" class="adm-link" (click)="open.emit()"><h2>{{ title() }}</h2></button>
      <span class="App__search-note">last 30 days · {{ c().total | number }}{{ unit() }}</span>
    </div>
    <svg class="adm-svg" viewBox="0 0 300 110" preserveAspectRatio="none" role="img" [attr.aria-label]="title() + ' per day, last 30 days'">
      <line class="adm-base" x1="0" x2="300" y1="96" y2="96" />
      @for (b of c().bars; track b.date) {
        <g class="adm-bar-g">
          <rect class="adm-hit" [attr.x]="b.x - 1" y="0" [attr.width]="b.w + 2" height="96" />
          @if (b.h > 0) {<path class="adm-bar-mark" [attr.d]="b.d" />}
          <title>{{ b.label }}: {{ b.count }}{{ unit() }}</title>
        </g>
      }
    </svg>
    <div class="adm-axis"><span>{{ c().first }}</span><span>peak {{ c().max | number }}{{ unit() }}</span><span>today</span></div>
  `,
})
export class AdminChartComponent {
  readonly key = input('');
  readonly title = input('');
  readonly unit = input('');
  readonly series = input<DayCount[]>([]);
  readonly open = output<void>();
  protected readonly c = computed(() => bars(this.series() || []));
}
