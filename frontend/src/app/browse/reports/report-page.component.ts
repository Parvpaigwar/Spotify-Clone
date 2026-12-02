import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { AccountService } from '../../core/account.service';
import { ToastService } from '../../ui/toast.service';
import { View, ViewService } from '../view.service';
import { MAX_SHOTS, ReportKind, ReportsService } from './reports.service';

const KINDS: { id: ReportKind; label: string; icon: string; hint: string }[] = [
  { id: 'bug', label: 'Bug', icon: 'fa-solid fa-bug', hint: 'Something broke or acts strange' },
  { id: 'suggestion', label: 'Suggestion', icon: 'fa-regular fa-lightbulb', hint: 'An idea to make Marrow better' },
  { id: 'other', label: 'Other', icon: 'fa-regular fa-comment', hint: 'Anything else' },
];
const CONTEXT_LABEL: Record<string, string> = {
  appVersion: 'App version', mode: 'Mode', platform: 'Platform', screen: 'Screen', viewport: 'Window', pixelRatio: 'Pixel ratio',
  page: 'Page', songId: 'Song id', songTitle: 'Song', language: 'Language', online: 'Online', timezone: 'Time zone', userAgent: 'Browser',
};
const KIND_ICON: Record<string, string> = { bug: 'fa-solid fa-bug', suggestion: 'fa-regular fa-lightbulb', other: 'fa-regular fa-comment' };

// View kind 'reports': id 'new' = the "Report a bug / Suggest something" form, no id = My reports (status + the
// admins' reply), id <number> = one of my reports. Login required (the server refuses the guest user too).
@Component({
  selector: 'section[app-report-page]',
  host: { class: 'mw-page rp', '[attr.data-rp]': 'mode()' },
  template: `
    @if (!account.user() || account.user()?.username === 'guest') {
      <header class="mw-page-head"><img class="mw-page-art" src="/theme/pins/hooded-headphones.webp" alt="" aria-hidden="true" /><div><p class="ytm-kicker">Reports</p><h1>Log in first</h1><p class="ytm-sub">Reports and suggestions need a Marrow account, so we can answer you.</p></div></header>
    } @else if (mode() === 'new') {
      <header class="mw-page-head">
        <img class="mw-page-art" src="/theme/pins/vinyl-skull.webp" alt="" aria-hidden="true" />
        <div><p class="ytm-kicker">Help us dig</p><h1>Report a bug or suggest something</h1><p class="ytm-sub">It goes straight to the people who build Marrow.</p></div>
      </header>
      <form class="rp-form" (submit)="$event.preventDefault(); send()">
        <div class="rp-kinds" role="radiogroup" aria-label="Type">
          @for (k of kinds; track k.id) {
            <button type="button" role="radio" class="rp-kind" [attr.data-kind]="k.id" [class.is-active]="r.kind() === k.id" [attr.aria-checked]="r.kind() === k.id" (click)="r.kind.set(k.id)">
              <i [class]="k.icon" aria-hidden="true"></i><b>{{ k.label }}</b><small>{{ k.hint }}</small>
            </button>
          }
        </div>
        <label class="rp-field"><span>Title</span>
          <input id="rpTitle" type="text" maxlength="120" required [placeholder]="r.kind() === 'suggestion' ? 'e.g. A sleep timer' : 'e.g. Play does nothing after a song ends'" [value]="r.title()" (input)="r.title.set($any($event.target).value)" />
        </label>
        <label class="rp-field"><span>Tell us more</span>
          <textarea id="rpBody" rows="5" maxlength="5000" [placeholder]="r.kind() === 'bug' ? 'What did you do, what happened, what did you expect?' : 'Describe it in your own words'" [value]="r.body()" (input)="r.body.set($any($event.target).value)"></textarea>
        </label>

        <div class="rp-field">
          <span>Screenshots <small>(up to {{ max }}, optional)</small></span>
          <div class="rp-shots">
            @for (s of r.shots(); track $index; let i = $index) {
              @if (s) {
                <figure class="rp-shot"><img [src]="s.url" alt="" /><button type="button" class="rp-shot-x" (click)="r.removeShot(i)" [attr.aria-label]="'Remove screenshot ' + (i + 1)"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button></figure>
              } @else {<figure class="rp-shot is-busy"><i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i></figure>}
            }
            @if (r.shots().length < max) {
              <label class="rp-add"><input id="rpFiles" type="file" accept="image/png,image/jpeg,image/webp" multiple (change)="pick($any($event.target))" /><i class="fa-regular fa-image" aria-hidden="true"></i><span>Add picture</span></label>
              @if (r.canCapture) {<button type="button" class="rp-add" id="rpCapture" (click)="capture()"><i class="fa-solid fa-display" aria-hidden="true"></i><span>Attach this screen</span></button>}
            }
          </div>
        </div>

        <details class="rp-context" open>
          <summary>Sent along automatically</summary>
          <dl>@for (c of ctx(); track c.k) {<div><dt>{{ c.label }}</dt><dd>{{ c.v }}</dd></div>}</dl>
          <p class="App__search-note">Plus your account name, so we can reply under My reports.</p>
        </details>

        @if (msg()) {<p class="rp-msg" role="alert">{{ msg() }}</p>}
        <div class="rp-actions">
          <button type="button" class="ytm-pill" (click)="r.openMine()">My reports</button>
          <button type="submit" class="ytm-pill ytm-pill--primary rp-send" id="rpSend" [disabled]="busy() || !r.title().trim()">@if (busy()) {<i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i> Sending…} @else {Send}</button>
        </div>
      </form>
    } @else if (mode() === 'mine') {
      <header class="mw-page-head">
        <img class="mw-page-art" src="/theme/pins/headphones-rock.webp" alt="" aria-hidden="true" />
        <div><p class="ytm-kicker">Reports</p><h1>My reports</h1><p class="ytm-sub">What you sent and what we answered.</p></div>
      </header>
      <div class="rp-actions rp-actions--top"><button type="button" class="ytm-pill ytm-pill--primary" id="rpNew" (click)="r.open()"><i class="fa-solid fa-plus" aria-hidden="true"></i> New report</button></div>
      @if (msg()) {<p class="App__search-status is-empty">{{ msg() }}</p>}
      <ul class="rp-list">
        @for (x of list(); track x.id) {
          <li [attr.data-report]="x.id"><button type="button" class="rp-row" (click)="views.open({ kind: 'reports', id: x.id })">
            <i class="adm-feed-icon {{ icon(x.kind) }}" aria-hidden="true"></i>
            <span class="adm-main"><b>{{ x.title }}</b><small>{{ date(x.createdAt) }}@if (x.reply) { · <span class="rp-replied">answered</span>}</small></span>
            @if (x.replyNew) {<span class="mw-dot" aria-label="New reply"></span>}
            <span class="adm-status" [attr.data-status]="x.status">{{ x.statusLabel }}</span>
          </button></li>
        } @empty {
          @if (!busy()) {<li class="rp-empty"><img src="/theme/pins/red-headphones.webp" alt="" aria-hidden="true" /><p>No reports yet. Found something odd? Tell us.</p></li>}
        }
      </ul>
    } @else {
      @if (one(); as x) {
        <header class="mw-page-head">
          <i class="adm-feed-icon adm-feed-icon--big {{ icon(x.kind) }}" aria-hidden="true"></i>
          <div><p class="ytm-kicker">{{ x.kind === 'bug' ? 'Bug' : x.kind === 'suggestion' ? 'Suggestion' : 'Report' }} · {{ date(x.createdAt) }}</p><h1>{{ x.title }}</h1>
            <p class="ytm-sub"><span class="adm-status" [attr.data-status]="x.status">{{ x.statusLabel }}</span></p></div>
        </header>
        @if (x.reply) {
          <section class="rp-reply"><p class="ytm-kicker"><i class="fa-solid fa-skull" aria-hidden="true"></i> Marrow answered · {{ date(x.repliedAt) }}</p><p>{{ x.reply }}</p></section>
        } @else {<p class="App__search-note rp-wait">No answer yet. You'll see it here.</p>}
        @if (x.body) {<p class="rp-text">{{ x.body }}</p>}
        @if (x.images?.length) {<div class="rp-shots">@for (img of x.images; track $index) {<a class="rp-shot" [href]="img.url" target="_blank" rel="noopener"><img [src]="img.url" alt="" /></a>}</div>}
      } @else if (msg()) {<p class="App__search-status is-empty">{{ msg() }}</p>}
    }
  `,
})
export class ReportPageComponent {
  readonly view = input<View | null>(null);
  protected readonly account = inject(AccountService);
  protected readonly views = inject(ViewService);
  protected readonly r = inject(ReportsService);
  private readonly toast = inject(ToastService);
  protected readonly kinds = KINDS;
  protected readonly max = MAX_SHOTS;
  protected readonly busy = signal(false);
  protected readonly msg = signal<string | null>(null);
  protected readonly list = signal<any[]>([]);
  protected readonly one = signal<any | null>(null);

  protected readonly mode = computed(() => {
    const id = this.view()?.id;
    return id === 'new' ? 'new' : id == null || id === '' ? 'mine' : 'one';
  });
  protected readonly ctx = computed(() => {
    this.mode();
    return Object.entries(this.r.context()).map(([k, v]) => ({ k, label: CONTEXT_LABEL[k] || k, v: String(v) }));
  });

  constructor() {
    effect(() => {
      const m = this.mode();
      const id = this.view()?.id;
      const user = this.account.user();
      untracked(() => {
        this.msg.set(null);
        if (!user) return;
        if (m === 'mine') this.loadMine();
        if (m === 'one') this.loadOne(id!);
      });
    });
  }

  private async loadMine(): Promise<void> {
    this.busy.set(true);
    try {
      this.list.set(await this.r.mine());
    } catch (e: any) {
      this.msg.set(e?.code === 'OFFLINE' ? "Marrow's server isn't answering." : "Couldn't load your reports.");
    } finally {
      this.busy.set(false);
    }
  }
  private async loadOne(id: string | number): Promise<void> {
    this.one.set(null);
    try {
      this.one.set(await this.r.detail(id));
      this.r.refreshUnread();
    } catch {
      this.msg.set("Couldn't find that report.");
    }
  }

  protected async pick(input: HTMLInputElement): Promise<void> {
    if (!input.files?.length) return;
    this.msg.set(await this.r.addFiles(input.files));
    input.value = '';
  }
  protected async capture(): Promise<void> {
    this.msg.set(await this.r.capture());
  }
  protected async send(): Promise<void> {
    if (this.busy() || !this.r.title().trim()) return;
    this.busy.set(true);
    this.msg.set(null);
    try {
      const rep = await this.r.submit();
      this.toast.showToast('reportSent');
      this.views.replace({ kind: 'reports', id: rep.id });
    } catch (e: any) {
      this.msg.set(e?.message || "Couldn't send it. Try again.");
    } finally {
      this.busy.set(false);
    }
  }
  protected icon = (k: string) => KIND_ICON[k] || KIND_ICON['other'];
  protected date = (iso: string) =>
    iso ? new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
}
