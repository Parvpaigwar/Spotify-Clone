import { Component, inject } from '@angular/core';
import { DownloadsService } from './downloads.service';

// "Download location" (APK 1.3.0+ with the MarrowFiles plugin; nothing without it): where downloaded songs are
// saved as files, "Choose folder…" (the system folder picker) and back to Music/Marrow Music. Shown on the
// Downloads page and in Profile → Settings. "Choose folder…" also brings back songs downloaded before a reinstall:
// picking the old folder (the picker opens at Music/Marrow Music) reads its "Marrow Music.m3u" index.
@Component({
  selector: 'div[app-download-location]',
  host: { class: 'dl-location', id: 'dlLocation' },
  template: `
    @if (dl.onDevice) {
      <div class="pf-row dl-folder-row">
        <span class="pf-row-main"><i class="fa-solid fa-folder-open" aria-hidden="true"></i>
          <span><b>Download location</b><small class="dl-folder-label" id="dlFolderLabel">{{ dl.folder()?.label || 'Music/Marrow Music' }}</small></span></span>
      </div>
      <div class="dl-folder-actions">
        <button class="ytm-pill" type="button" id="dlChooseFolder" [disabled]="dl.folderBusy()" (click)="dl.chooseFolder()"><i class="fa-regular fa-folder" aria-hidden="true"></i> Choose folder…</button>
        @if (dl.folder()?.kind === 'custom') {
          <button class="ytm-pill" type="button" id="dlDefaultFolder" (click)="dl.useDefaultFolder()">Use Music/Marrow Music</button>
        }
      </div>
      <small class="dl-folder-note">Songs are saved as music files, so they stay on your phone even if you reinstall Marrow. Reinstalled? Choose the Marrow Music folder to bring your downloads back.</small>
    }
  `,
})
export class DownloadLocationComponent {
  protected readonly dl = inject(DownloadsService);
}
