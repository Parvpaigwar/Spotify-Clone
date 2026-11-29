import { Component, DestroyRef, inject, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { MODE_SWITCH, isApp } from '../core/mode';
import { DeviceMusic } from '../core/device/device-music.service';
import { RemoteMeta } from '../core/device/remote-recipe';
import { recipe } from '../core/device/clients';
import { ClientHealth, DiagEvent, allHealth, events, healthReport, isOpen, onHealthChange, resetHealth } from '../core/device/health';

// "Playback health" (development builds only, like the Mode switch): which player client works on this device,
// the circuit breaker, the remote recipe in use and the last failures. Everything is local (core/device/health.ts);
// "Copy report" puts a plain JSON report on the clipboard so it can be pasted when playback breaks.
@Component({
  selector: '[app-playback-health]',
  imports: [DatePipe],
  template: `
    @if (show) {
      <section class="App__section ytm-shelf ytm-settings pf-card mw-health" id="playbackHealth">
        <div class="App__section-header"><h2>Playback health</h2><span class="App__search-note">development only</span></div>
        <p class="mw-health-line">
          Recipe: <b>{{ meta()?.source || 'default' }}</b>
          @if (meta()?.updated) { ({{ meta()!.updated }}) }
          @if (meta()?.fetchedAt) { · checked {{ meta()!.fetchedAt | date: 'MMM d, HH:mm' }} }
          @if (meta()?.lastError) { · <span class="mw-bad">{{ meta()!.lastError }}</span> }
        </p>
        <table class="mw-health-table">
          <tr><th>Client</th><th>OK</th><th>Fail</th><th>Streak</th><th>Last OK</th><th>State</th></tr>
          @for (c of clients(); track c.name) {
            <tr>
              <td>{{ c.name }}</td><td>{{ c.h.ok }}</td><td>{{ c.h.fail }}</td><td>{{ c.h.streak }}</td>
              <td>{{ c.h.lastOk ? (c.h.lastOk | date: 'MMM d, HH:mm') : '–' }}</td>
              <td [class.mw-bad]="c.open">{{ c.open ? 'skipped until ' + (c.h.openUntil | date: 'HH:mm') : c.h.lastCode && c.h.streak ? c.h.lastCode : 'ok' }}</td>
            </tr>
          }
        </table>
        @if (recent().length) {
          <ul class="mw-health-events">
            @for (e of recent(); track $index) {
              <li>{{ e.t | date: 'MMM d, HH:mm:ss' }} · {{ e.kind }}{{ e.client ? ' · ' + e.client : '' }} · <b>{{ e.code }}</b>{{ e.note ? ' · ' + e.note : '' }}</li>
            }
          </ul>
        }
        <div class="mw-health-actions">
          <button type="button" (click)="copy()">{{ copied() ? 'Copied' : 'Copy report' }}</button>
          @if (device) { <button type="button" (click)="refresh()">Check recipe now</button> }
          <button type="button" (click)="reset()">Reset</button>
        </div>
      </section>
    }
  `,
  styles: [
    `
      :host { display: contents; }
      .mw-health-line { font-size: 13px; color: var(--text-sub, #b3b3b3); margin: 4px 0 10px; }
      .mw-health-table { width: 100%; border-collapse: collapse; font-size: 13px; }
      .mw-health-table th, .mw-health-table td { text-align: left; padding: 4px 8px 4px 0; }
      .mw-health-table th { color: var(--text-sub, #b3b3b3); font-weight: 600; }
      .mw-health-events { list-style: none; margin: 10px 0 0; max-height: 160px; overflow-y: auto; font-size: 12px; color: var(--text-sub, #b3b3b3); }
      .mw-bad { color: #ff6b8b; }
      .mw-health-actions { display: flex; gap: 8px; margin-top: 12px; flex-wrap: wrap; }
      .mw-health-actions button { padding: 6px 14px; border-radius: 999px; border: 1px solid var(--text-sub, #b3b3b3); font-size: 13px; }
    `,
  ],
})
export class PlaybackHealthComponent {
  protected readonly show = MODE_SWITCH;
  protected readonly device = isApp ? inject(DeviceMusic) : null;
  protected readonly meta = signal<RemoteMeta | null>(null);
  protected readonly clients = signal<{ name: string; h: ClientHealth; open: boolean }[]>([]);
  protected readonly recent = signal<DiagEvent[]>([]);
  protected readonly copied = signal(false);

  constructor() {
    if (!this.show) return;
    const destroy = inject(DestroyRef);
    this.read();
    destroy.onDestroy(onHealthChange(() => this.read()));
    if (this.device) {
      this.meta.set(this.device.remote.status());
      destroy.onDestroy(this.device.remote.onChange((m) => this.meta.set(m)));
    }
  }

  private read(): void {
    const all = allHealth();
    const names = [...new Set([...recipe().playerClients.map((c) => c.context['clientName']), ...Object.keys(all)])];
    this.clients.set(names.map((name) => ({ name, h: { ok: 0, fail: 0, streak: 0, lastOk: null, lastFail: null, lastCode: null, openUntil: null, ...all[name] }, open: isOpen(name) })));
    this.recent.set(events().slice(-12).reverse());
  }

  protected async copy(): Promise<void> {
    const text = healthReport({ recipe: this.meta(), order: recipe().playerClients.map((c) => `${c.context['clientName']} ${c.context['clientVersion']}`) });
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement('textarea'); // older WebViews
      ta.value = text;
      document.body.append(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    this.copied.set(true);
    setTimeout(() => this.copied.set(false), 1500);
  }

  protected refresh(): void {
    this.device?.remote.refresh();
  }

  protected reset(): void {
    resetHealth();
  }
}
