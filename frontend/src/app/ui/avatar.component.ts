import { Component, computed, inject } from '@angular/core';
import { AccountService } from '../core/account.service';
import { coverClassFor } from '../core/skulls';

// The listener's profile picture inside a round `.App__figure` (top bar, gear menu, Settings): their picture
// (skull art on the dark gradient like cover--pin, photos fill the circle) or, without one, the initial.
// Source = AccountService.avatar(): the account's `avatar`, or `marrowAvatarLS` when logged out / guest.
@Component({
  selector: 'span[app-avatar]',
  host: { class: 'mw-avatar', '[class.has-pic]': '!!src()', '[attr.data-avatar]': "src() ? 'pic' : 'initial'" },
  template: `@if (src(); as s) {<span class="mw-avatar-pic" [class]="cls()"><img [src]="s" alt="" /></span>} @else {{{ initial() }}}`,
})
export class AvatarComponent {
  private readonly account = inject(AccountService);
  protected readonly src = this.account.avatar;
  protected readonly cls = computed(() => coverClassFor(this.src() || ''));
  // Logged out keeps the old "P" the top bar always showed
  protected readonly initial = computed(() => (this.account.user()?.username || 'P').charAt(0).toUpperCase());
}
