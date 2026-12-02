import { Component, computed, input, output } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { DayCount, bars } from './admin-api.service';

// One bar chart (inline SVG, one series: days, or 24 hours). The heading opens the breakdown of that number; a day's
// bar opens that day (`pick` with the date; hourly bars are not clickable). Bars are SVG <a role=button> so they can
// be reached with the keyboard too.
@Component({
  selector: 'section[app-adm-chart]',
  host: { class: 'adm-card adm-chart', '[attr.data-chart]': 'key()' },
  imports: [DecimalPipe],
  template: `
    <div class="adm-card-head">
      <button type="button" class="adm-link" (click)="open.emit()"><h2>{{ title() }}</h2></button>
      <span class="App__search-note">{{ note() || 'last 30 days' }} · {{ c().total | number }}{{ unit() }}</span>
    </div>
    <svg class="adm-svg" viewBox="0 0 300 110" preserveAspectRatio="none" role="img" [attr.aria-label]="title() + ' per day'">
      <line class="adm-base" x1="0" x2="300" y1="96" y2="96" />
      @for (b of c().bars; track b.date) {
        <g class="adm-bar-g" [class.is-pickable]="pickable(b)" [attr.data-date]="b.date" [attr.data-count]="b.count"
           [attr.role]="pickable(b) ? 'button' : null" [attr.tabindex]="pickable(b) ? 0 : null"
           [attr.aria-label]="b.label + ': ' + b.count + unit()"
           (click)="pickable(b) && pick.emit(b.date)" (keydown.enter)="pickable(b) && pick.emit(b.date)">
          <rect class="adm-hit" [attr.x]="b.x - 1" y="0" [attr.width]="b.w + 2" height="96" />
          @if (b.h > 0) {<path class="adm-bar-mark" [attr.d]="b.d" />}
          <title>{{ b.label }}: {{ b.count | number }}{{ unit() }}</title>
        </g>
      }
    </svg>
    <div class="adm-axis"><span>{{ c().first }}</span><span>peak {{ c().max | number }}{{ unit() }}</span><span>{{ c().last || 'today' }}</span></div>
  `,
})
export class AdminChartComponent {
  readonly key = input('');
  readonly title = input('');
  readonly unit = input('');
  readonly note = input('');
  readonly series = input<DayCount[]>([]);
  readonly open = output<void>();
  readonly pick = output<string>();
  protected readonly c = computed(() => bars(this.series() || []));
  protected pickable = (b: { date: string; count: number }) => b.count > 0 && !b.date.startsWith('h');
}
