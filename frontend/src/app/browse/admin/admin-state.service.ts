// What the admin sections remember while the admin opens details and comes Back (the section components are
// re-created on every page change): period, filters, search boxes, the last answers (shown at once, refreshed after).
import { Injectable, signal } from '@angular/core';
import { Period } from './admin-api.service';

@Injectable({ providedIn: 'root' })
export class AdminStateService {
  readonly period = signal<Period>('7d');
  readonly overview = signal<any | null>(null);

  readonly usersQ = signal('');
  readonly usersSort = signal('joined');
  readonly usersDir = signal<'asc' | 'desc'>('desc');
  readonly usersFilter = signal('');
  readonly usersPage = signal(1);
  readonly users = signal<any | null>(null);

  readonly activityKind = signal('');
  readonly activityLive = signal(true);

  readonly songsPeriod = signal<Period>('7d');
  readonly songsQ = signal('');
  readonly songsSort = signal('plays');
  readonly songsDir = signal<'asc' | 'desc'>('desc');
  readonly songsPage = signal(1);

  readonly reportsStatus = signal('active');
  readonly reportsKind = signal('');
  readonly reportsPage = signal(1);

  /** After the Verified toggle: the kept Listeners page and the overview's "verified emails" KPI, in place. */
  applyVerified(r: { id: number; verified: boolean; hasPassword: boolean; verifiedTotal: number }): void {
    const users = this.users();
    if (users?.results) {
      this.users.set({ ...users, results: users.results.map((u: any) => (u.id === r.id ? { ...u, verified: r.verified, hasPassword: r.hasPassword } : u)) });
    }
    const o = this.overview();
    if (o?.users) this.overview.set({ ...o, users: { ...o.users, verified: r.verifiedTotal } });
  }
}
