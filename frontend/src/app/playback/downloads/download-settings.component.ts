import { Component, inject } from '@angular/core';
import { DownloadsService, formatBytes } from './downloads.service';
import { DownloadLocationComponent } from './download-location.component';

// Profile → Settings: "Downloads" (opens the page, shows what's stored) + "Download on Wi-Fi only".
// The website shows the Downloads row too (ONE UI), its page explains that downloads live in the app.
@Component({
  selector: 'div[app-download-settings]',
  imports: [DownloadLocationComponent],
  host: { style: 'display: contents' },
  template: `
    <button class="pf-row" type="button" id="downloadsProfileRow" (click)="dl.open()">
      <span class="pf-row-main"><i class="fa-solid fa-circle-down" aria-hidden="true"></i><span><b>Downloads</b><small>{{ note() }}</small></span></span>
      <i class="fa-solid fa-chevron-right" aria-hidden="true"></i>
    </button>
    @if (dl.available) {
      <button class="pf-row" type="button" id="dlWifiSetting" role="switch" [attr.aria-checked]="dl.wifiOnly()" [class.is-on]="dl.wifiOnly()" (click)="dl.setWifiOnly(!dl.wifiOnly())">
        <span class="pf-row-main"><i class="fa-solid fa-wifi" aria-hidden="true"></i><span><b>Download on Wi-Fi only</b><small>Saves your mobile data. Downloads wait for Wi-Fi.</small></span></span>
        <span class="App__switch" aria-hidden="true"><i></i></span>
      </button>
      <div app-download-location></div>
    }
  `,
})
export class DownloadSettingsComponent {
  protected readonly dl = inject(DownloadsService);
  protected note(): string {
    if (!this.dl.available) return 'Songs that play without internet live in the app';
    const n = this.dl.count();
    return n ? `${n} ${n === 1 ? 'song' : 'songs'} on this device · ${formatBytes(this.dl.totalBytes())}` : 'Songs that play without internet';
  }
}
