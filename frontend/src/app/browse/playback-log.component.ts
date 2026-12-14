import { Component, DestroyRef, inject, signal } from '@angular/core';
import { clearPlayLog, onPlayLog, playLogEntries, playLogText, PlayLogEntry } from '../playback/playback-log';
import { ToastService } from '../ui/toast.service';

// Profile → Settings, admins only (2026-12-15): the last ~120 playback events of THIS device (playback/playback-log.ts:
// byte ranges, element events, source changes, recoveries) + Copy log, so a phone problem can be read without devtools.
@Component({
  selector: 'div[app-playback-log]',
  host: { style: 'display: contents' },
  template: `
    <button class="pf-row" type="button" id="playbackLogRow" [attr.aria-expanded]="open()" (click)="toggle()">
      <span class="pf-row-main"><i class="fa-solid fa-wave-square" aria-hidden="true"></i><span><b>Playback log</b><small>Admins only · last {{ entries().length }} events on this device</small></span></span>
      <i class="fa-solid" [class.fa-chevron-down]="!open()" [class.fa-chevron-up]="open()" aria-hidden="true"></i>
    </button>
    @if (open()) {
      <div class="pf-row pf-row--static" id="playbackLog" style="display:block">
        <div style="display:flex;gap:8px;margin-bottom:8px">
          <button class="ytm-pill" type="button" id="playbackLogCopy" (click)="copy()"><i class="fa-regular fa-copy" aria-hidden="true"></i> Copy log</button>
          <button class="ytm-pill" type="button" id="playbackLogClear" (click)="clear()">Clear</button>
        </div>
        <pre style="max-height:320px;overflow:auto;font-size:11px;line-height:1.45;white-space:pre-wrap;word-break:break-word;margin:0;opacity:.85">@for (e of entries().slice().reverse(); track $index) {{{ time(e.t) }} [{{ e.k }}] {{ e.m }}
}</pre>
      </div>
    }
  `,
})
export class PlaybackLogComponent {
  private readonly toast = inject(ToastService);
  protected readonly open = signal(false);
  protected readonly entries = signal<PlayLogEntry[]>(playLogEntries());

  constructor() {
    const off = onPlayLog(() => this.open() && this.entries.set(playLogEntries()));
    inject(DestroyRef).onDestroy(() => off());
  }

  protected toggle(): void {
    this.entries.set(playLogEntries());
    this.open.set(!this.open());
  }
  protected time(t: number): string {
    const d = new Date(t);
    const p = (n: number, w = 2) => String(n).padStart(w, '0');
    return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
  }
  protected async copy(): Promise<void> {
    const text = playLogText();
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.append(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    this.toast.showToast('logCopied');
  }
  protected clear(): void {
    clearPlayLog();
    this.entries.set([]);
  }
}
