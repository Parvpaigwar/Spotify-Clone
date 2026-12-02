import { Component, inject } from '@angular/core';
import { LibraryActionsService } from './library-actions.service';
import { CreatePlaylistService } from './create-playlist.service';
import { playlistCover } from '../core/skulls';

// "Save to playlist": the listener's playlists (Django backend) + "New playlist" (opens the shared create sheet,
// browse/create-playlist.component.ts, with these songs). Desktop = a pop-over next to the button; phones = a
// bottom sheet with a backdrop (src/create-playlist.css). Closes on outside click / Escape / Back.
@Component({
  selector: 'div[app-playlist-picker]',
  host: {
    '(document:click)': 'outside($event)',
    '(document:keydown.escape)': 'actions.picker.set(null)',
  },
  template: `@if (actions.picker(); as p) {
    <div class="ytm-picker-backdrop" aria-hidden="true"></div>
    <div class="ytm-picker" role="dialog" aria-label="Save to playlist" [style.left.px]="p.x" [style.top.px]="p.y" (click)="$event.stopPropagation()">
      <span class="cp-grip" aria-hidden="true"></span>
      <div class="ytm-picker-head">
        <p class="ytm-picker-title">Save to playlist</p>
        <p class="ytm-picker-song">{{ p.songs.length === 1 ? p.songs[0].name : p.songs.length + ' songs' }}</p>
      </div>
      <ul>
        <li><button class="App__settings-row ytm-picker-create" type="button" (click)="create.open({ from: 'save', songs: p.songs })"><span><span class="ytm-picker-cover ytm-picker-plus" aria-hidden="true"><i class="fa-solid fa-plus"></i></span> New playlist</span></button></li>
        @for (pl of actions.playlists(); track pl.id) {
          <li><button class="App__settings-row" (click)="actions.addTo(pl)"><span>@let c = cover(pl);<span class="ytm-picker-cover cover--art" [class]="c.coverClass"><img [src]="c.image" alt="" loading="lazy" /></span> <span class="ytm-picker-name">{{ pl.title }}</span></span><small>{{ pl.count }}</small></button></li>
        } @empty {
          <li class="App__settings-note">No playlists yet. Start one above.</li>
        }
      </ul>
    </div>
  }`,
})
export class PlaylistPickerComponent {
  protected readonly actions = inject(LibraryActionsService);
  protected readonly create = inject(CreatePlaylistService);
  protected readonly cover = playlistCover;

  outside(event: Event): void {
    // the cover picker / create sheet are dialogs on their own: clicks in them don't close this pop-over
    if (this.actions.picker() && !(event.target as HTMLElement).closest?.('.ytm-picker, .cover-picker, .cp-root')) this.actions.picker.set(null);
  }
}
