import { Component, computed, input } from '@angular/core';
import { Person } from '../core/ytmusic';
import { coverClassFor } from '../core/skulls';

const COLORS = ['#7c4dff', '#b04dff', '#ff4d9d', '#4d8bff', '#22b8a6', '#e0883a', '#c44dff', '#5b6cff'];

/** Another listener's round face (Friends, friend profile, collaborative playlists): their picture (skull art or a
 *  photo) or the initial on a colour picked from the username. Size: CSS `--face` (default 32px). */
@Component({
  selector: 'span[app-face]',
  host: { class: 'fr-face', '[class.has-pic]': '!!pic()', '[style.--face-bg]': 'color()', '[attr.title]': 'label() || null', '[attr.data-face]': 'person()?.username || null' },
  template: `@if (pic(); as s) {<span class="fr-face-pic" [class]="cls()"><img [src]="s" alt="" loading="lazy" /></span>} @else {{{ initial() }}}`,
})
export class PersonFaceComponent {
  readonly person = input<Partial<Person> | null | undefined>(null);
  readonly label = input<string>('');
  protected readonly pic = computed(() => this.person()?.avatar || '');
  protected readonly cls = computed(() => coverClassFor(this.pic()));
  protected readonly initial = computed(() => (this.person()?.displayName || this.person()?.username || '?').trim().charAt(0).toUpperCase());
  protected readonly color = computed(() => {
    const name = this.person()?.username || '';
    let h = 0;
    for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
    return COLORS[h % COLORS.length];
  });
}
