import { Component, inject, input, output, signal } from '@angular/core';
import { AdminApiService, errorText } from './admin-api.service';
import { AdminStateService } from './admin-state.service';

export interface VerifyResult {
  id: number; verified: boolean; verifiedAt: string | null; hasPassword: boolean; needsVerification: boolean;
  passwordSet: boolean; message: string; verifiedTotal: number;
}

// Admin: the Verified toggle of one listener (2026-12-03), in the Listeners list and on a listener's page.
// POST admin/users/<id>/verify {verified}: verifying a listener without a password of their own gives them the password
// 123456 (developer's decision; the message says so), a password they set is never touched; un-verifying only clears
// the flag. Updates in place: the listener row / page (via `changed`), the Listeners list kept in AdminStateService and
// the overview's "verified emails" KPI — no page reload. The gated listener gets in within ~15 s (their gate re-reads
// auth/me). Styles: src/admin.css (.adm-verify).
@Component({
  selector: '[app-adm-verify]',
  host: { class: 'adm-verify', '[class.is-on]': 'on()', '[attr.data-user-id]': 'userId()' },
  template: `
    <button type="button" class="adm-switch" role="switch" [attr.aria-checked]="on()" [disabled]="busy()"
      [attr.aria-label]="(on() ? 'Verified' : 'Not verified') + ': ' + (label() || 'listener')" (click)="flip($event)">
      <i aria-hidden="true"></i>
    </button>
    <span class="adm-verify-label">{{ busy() ? '…' : on() ? 'Verified' : 'Not verified' }}</span>
    @if (msg()) {<span class="adm-verify-msg" role="status" [class.is-bad]="bad()">{{ msg() }}</span>}
  `,
})
export class AdminVerifyComponent {
  readonly userId = input.required<number>();
  readonly verified = input(false);
  readonly label = input('');
  readonly changed = output<VerifyResult>();
  private readonly api = inject(AdminApiService);
  private readonly state = inject(AdminStateService);
  protected readonly busy = signal(false);
  protected readonly msg = signal<string | null>(null);
  protected readonly bad = signal(false);
  private readonly local = signal<boolean | null>(null);
  protected on = () => this.local() ?? this.verified();

  protected async flip(event: Event): Promise<void> {
    event.stopPropagation();
    if (this.busy()) return;
    const next = !this.on();
    this.busy.set(true);
    this.msg.set(null);
    this.bad.set(false);
    try {
      const r = await this.api.setVerified(this.userId(), next);
      this.local.set(r.verified);
      this.msg.set(r.message);
      this.state.applyVerified(r);
      this.changed.emit(r);
    } catch (e) {
      this.bad.set(true);
      this.msg.set(errorText(e));
    } finally {
      this.busy.set(false);
    }
  }
}
