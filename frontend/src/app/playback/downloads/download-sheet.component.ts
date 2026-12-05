import { Component, inject } from '@angular/core';
import { NavStackService } from '../../core/nav-stack.service';
import { DownloadsService } from './downloads.service';

/** The APK on Marrow's site (Caddy: /download/marrow.apk → the latest GitHub release; the landing page uses it too). */
export const APK_URL = '/download/marrow.apk';

// Website (Web mode): every Download button opens this sheet instead of downloading. Full songs on the website
// play in a cross-origin video player whose sound can't be saved, so downloads are an app feature. Nothing is
// fetched here (no catalog, no server): it only links the APK. Back / Escape / the backdrop / "Not now" close it.
@Component({
  selector: 'div[app-download-sheet]',
  host: { style: 'display: contents', '(document:keydown.escape)': 'dl.sheetOpen.set(false)' },
  template: `@if (dl.sheetOpen()) {
    <div class="dl-sheet-backdrop" (click)="dl.sheetOpen.set(false)" aria-hidden="true"></div>
    <div class="dl-sheet" role="dialog" aria-modal="true" aria-labelledby="dlSheetTitle">
      <span class="cp-grip" aria-hidden="true"></span>
      <img class="dl-sheet-art" src="/theme/walkman.png" alt="" aria-hidden="true" />
      <h2 id="dlSheetTitle">Downloads live in the Marrow app</h2>
      <p>On the website, full songs play through a video player that can't be saved. In the Android app, tap the download arrow and the song plays without internet, even with the screen off.</p>
      <a class="ytm-pill ytm-pill--primary dl-apk" [href]="apk" download (click)="dl.sheetOpen.set(false)"><i class="fa-brands fa-android" aria-hidden="true"></i> Get the Android app</a>
      <button type="button" class="ytm-pill dl-sheet-close" (click)="dl.sheetOpen.set(false)">Not now</button>
    </div>
  }`,
})
export class DownloadSheetComponent {
  protected readonly dl = inject(DownloadsService);
  protected readonly apk = APK_URL;
  private readonly nav = inject(NavStackService).overlay('download-sheet', () => this.dl.sheetOpen(), () => this.dl.sheetOpen.set(false));
}
