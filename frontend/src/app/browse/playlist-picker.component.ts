import { Component, inject, signal } from '@angular/core';
import { LibraryActionsService } from './library-actions.service';
import { CoverChooseComponent } from './cover-picker.component';
import { playlistCover } from '../core/skulls';

// "Save to playlist" pop-over: the local playlists (Django backend) + a new one. Closes on outside click / Escape.
@Component({
  selector: 'div[app-playlist-picker]',
  imports: [CoverChooseComponent],
  host: {
    '(document:click)': 'outside($event)',
    '(document:keydown.escape)': 'actions.picker.set(null)',
  },
  template: `@if (actions.picker(); as p) {
    <div class="ytm-picker" role="dialog" aria-label="Save to playlist" [style.left.px]="p.x" [style.top.px]="p.y" (click)="$event.stopPropagation()">
      <p class="App__settings-title">Save {{ p.songs.length === 1 ? p.songs[0].name : p.songs.length + ' songs' }} to…</p>
      <form class="ytm-picker-new" (submit)="$event.preventDefault(); create()">
        <button app-cover-choose [(image)]="image" [label]="false"></button>
        <input [value]="title()" (input)="title.set($any($event.target).value)" placeholder="New playlist name" aria-label="New playlist name" />
        <button class="ytm-pill" type="submit">Create</button>
      </form>
      <ul>
        @for (pl of actions.playlists(); track pl.id) {
          <li><button class="App__settings-row" (click)="actions.addTo(pl)"><span>@let c = cover(pl);<span class="ytm-picker-cover cover--art" [class]="c.coverClass"><img [src]="c.image" alt="" loading="lazy" /></span> {{ pl.title }}</span><small>{{ pl.count }}</small></button></li>
        } @empty {
          <li class="App__settings-note">No playlists yet. Name one above.</li>
        }
      </ul>
    </div>
  }`,
})
export class PlaylistPickerComponent {
  protected readonly actions = inject(LibraryActionsService);
  protected readonly title = signal('');
  protected readonly image = signal<string | null>(null); // optional cover for the new playlist
  protected readonly cover = playlistCover;

  create(): void {
    this.actions.addTo(null, this.title().trim(), this.image());
    this.title.set('');
    this.image.set(null);
  }

  outside(event: Event): void {
    // the cover picker is a dialog on <body>: clicks in it don't close this pop-over
    if (this.actions.picker() && !(event.target as HTMLElement).closest?.('.ytm-picker, .cover-picker')) this.actions.picker.set(null);
  }
}
