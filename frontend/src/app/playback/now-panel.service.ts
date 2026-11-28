// Now Playing panel content: cover / title / singer / "playing from" label (port of the old nowPanel.js).
// Open/close live in PlayerService.
// The old module wrote into #nowCover / #nowPanelName / #nowPanelSinger / #nowSource / .App__now-stage;
// here it sets UiStateService.nowSong / nowSource and the Now Playing panel component renders them:
//   nowSong  → #nowCover src+alt = songImage/songName, .App__now-stage style --now-cover: url("<songImage>")
//              (JSON.stringify of the URL), #nowPanelName = songName, #nowPanelSinger = songSinger
//   nowSource → #nowSource data-source = kind,
//              content = <i class="{icon}" aria-hidden="true"></i> + " " + text (SOURCES below; unknown kind → library)
import { Injectable, inject } from '@angular/core';
import { NowSource, StoredSong } from '../core/models';
import { UiStateService } from '../core/ui-state.service';

export const SOURCES: Record<NowSource, [icon: string, text: string]> = {
  // No streaming-service names in the UI (user decision 2026-11-28): both online sources just say "Full song".
  ytmusic: ['fa-solid fa-compact-disc', 'Full song'], // app / server mode: <audio> (SimpMusic pipeline)
  youtube: ['fa-solid fa-compact-disc', 'Full song'], // web mode: the IFrame player
  preview: ['fa-brands fa-apple', '30s preview'],
  library: ['fa-solid fa-bone', 'Your library'],
};

@Injectable({ providedIn: 'root' })
export class NowPanelService {
  private readonly ui = inject(UiStateService);

  // song: an entry from songsLS ({ songName, songSinger, songImage })
  setNowSong = (song: StoredSong) => {
    this.ui.nowSong.set(song);
  };

  setNowSource = (kind: NowSource) => {
    this.ui.nowSource.set(kind);
  };
}
