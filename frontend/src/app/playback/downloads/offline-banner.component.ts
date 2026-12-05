import { Component, inject } from '@angular/core';
import { DownloadsService } from './downloads.service';

// Home, while the device is offline: "You're offline" + a way to the downloaded songs (they still play).
@Component({
  selector: 'div[app-offline-banner]',
  host: { style: 'display: contents' },
  template: `@if (!dl.online()) {
    <div class="dl-offline" role="status">
      <i class="fa-solid fa-plane" aria-hidden="true"></i>
      <span><b>You're offline</b><small>@if (dl.count()) {{{ dl.count() }} downloaded {{ dl.count() === 1 ? 'song plays' : 'songs play' }} without internet.} @else {Downloaded songs play without internet.}</small></span>
      <button type="button" class="ytm-pill ytm-pill--primary" id="offlineDownloads" (click)="dl.open()"><i class="fa-solid fa-circle-down" aria-hidden="true"></i> Downloads</button>
    </div>
  }`,
})
export class OfflineBannerComponent {
  protected readonly dl = inject(DownloadsService);
}
