import { Component, inject, signal } from '@angular/core';
import { LibraryActionsService } from './library-actions.service';

// "Save to playlist" pop-over: the local playlists (Django backend) + a new one. Closes on outside click / Escape.
@Component({
  selector: 'div[app-playlist-picker]',
  host: {
    '(document:click)': 'outside($event)',
    '(document:keydown.escape)': 'actions.picker.set(null)',
  },
  template: `@if (actions.picker(); as p) {
    <div class="ytm-picker" role="dialog" aria-label="Save to playlist" [style.left.px]="p.x" [style.top.px]="p.y" (click)="$event.stopPropagation()">
      <p class="App__settings-title">Save {{ p.songs.length === 1 ? p.songs[0].name : p.songs.length + ' songs' }} to…</p>
      <form class="ytm-picker-new" (submit)="$event.preventDefault(); create()">
        <input [value]="title()" (input)="title.set($any($event.target).value)" placeholder="New playlist name" aria-label="New playlist name" />
        <button class="ytm-pill" type="submit">Create</button>
      </form>
      <ul>
        @for (pl of actions.playlists(); track pl.id) {
          <li><button class="App__settings-row" (click)="actions.addTo(pl)"><span><i class="fa-solid fa-list-ul" aria-hidden="true"></i> {{ pl.title }}</span><small>{{ pl.count }}</small></button></li>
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

  create(): void {
    this.actions.addTo(null, this.title().trim());
    this.title.set('');
  }

  outside(event: Event): void {
    if (this.actions.picker() && !(event.target as HTMLElement).closest?.('.ytm-picker')) this.actions.picker.set(null);
  }
}
