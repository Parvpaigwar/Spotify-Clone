import { Component, DestroyRef, inject } from '@angular/core';
import { DataSaverService, formatData } from '../core/data-saver';

// Profile → Settings: "Data saver" switch + data used this session (core/data-saver.ts). Same row style as the
// download settings (pf-row + App__switch, styles in src/downloads.css). Website too (ONE UI): covers and the
// next-song read-ahead get smaller there as well.
@Component({
  selector: 'div[app-data-saver-setting]',
  host: { style: 'display: contents' },
  template: `
    <button class="pf-row" type="button" id="dataSaverSetting" role="switch" [attr.aria-checked]="saver.on()" [class.is-on]="saver.on()" (click)="saver.set(!saver.on())">
      <span class="pf-row-main"><i class="fa-solid fa-leaf" aria-hidden="true"></i><span><b>Data saver</b><small>Music sounds the same; covers and extras use less data. Downloads wait for Wi-Fi.</small></span></span>
      <span class="App__switch" aria-hidden="true"><i></i></span>
    </button>
    <div class="pf-row pf-row--static" id="dataUsedRow" aria-live="off">
      <span class="pf-row-main"><i class="fa-solid fa-signal" aria-hidden="true"></i><span><b>Data used since you opened Marrow</b><small>About {{ total() }} · music {{ part('audio') }} · covers {{ part('covers') }} · rest {{ rest() }}</small></span></span>
    </div>
  `,
})
export class DataSaverSettingComponent {
  protected readonly saver = inject(DataSaverService);

  constructor() {
    this.saver.tick();
    const timer = setInterval(() => document.visibilityState === 'visible' && this.saver.tick(), 3000);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }

  protected total(): string {
    return formatData(this.saver.usage().total);
  }
  protected part(kind: 'audio' | 'covers'): string {
    return formatData(this.saver.usage()[kind]);
  }
  protected rest(): string {
    const u = this.saver.usage();
    return formatData(u.catalog + u.other);
  }
}
