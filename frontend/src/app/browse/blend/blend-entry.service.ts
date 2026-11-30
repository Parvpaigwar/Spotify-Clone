// "Start a Bone Blend" from anywhere (the library's create form, the Profile page): makes the Blend on the server
// and opens its page, where Invite copies the link for friends.
import { Injectable, inject, signal } from '@angular/core';
import { AccountService } from '../../core/account.service';
import { ToastService } from '../../ui/toast.service';
import { ViewService } from '../view.service';
import { BlendService } from './blend.service';

@Injectable({ providedIn: 'root' })
export class BlendEntryService {
  private readonly blends = inject(BlendService);
  private readonly views = inject(ViewService);
  private readonly account = inject(AccountService);
  private readonly toast = inject(ToastService);
  readonly busy = signal(false);

  async create(): Promise<void> {
    if (this.busy()) return;
    if (!this.account.user()) return this.toast.showToast('blendLogin');
    this.busy.set(true);
    try {
      const b = await this.blends.create();
      this.blends.remember(b);
      this.views.open({ kind: 'blend', id: b.id, title: b.title });
    } catch (e: any) {
      this.toast.showToast(e?.code === 'LOGIN_REQUIRED' ? 'blendLogin' : 'serverDown');
    } finally {
      this.busy.set(false);
    }
  }
}
