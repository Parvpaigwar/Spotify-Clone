import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { coverClassFor } from '../core/skulls';
import { View, ViewService } from '../browse/view.service';
import { ShareService } from '../browse/share/share.service';
import { initialOf, memberColor } from '../browse/blend/blend.service';
import { JamInvite, JamPerson, JamService, jamAppIntent, jamTokenFrom } from './jam.service';
import { Capacitor } from '@capacitor/core';

// Jam page (view kind 'jam', id = the Jam's token; no id = the Jam I'm in). Member: the song everyone hears, the
// members' faces (host marked, away ones faded), who controls (host switch "Let everyone control"), Invite (share
// sheet / copy link, ShareService.copy), the Jam queue, Leave / End. Not a member (an invite link): the host and
// who's in, Join. Same hero / pill look as the Blend and playlist pages (global pl-* / bb-* classes).
@Component({
  selector: 'section[app-jam-page]',
  host: { class: 'jam-page pl-page', '[attr.data-jam]': "jam.jam() ? 'member' : invite() ? 'invite' : 'none'" },
  imports: [NgTemplateOutlet],
  styles: [`
    .jam-cover { position: relative; }
    .jam-live { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; color: #c9b8ff; }
    .jam-live::before { content: ''; width: 8px; height: 8px; border-radius: 50%; background: #1ed760; box-shadow: 0 0 0 0 rgba(30,215,96,.6); animation: jam-pulse 1.6s infinite; }
    @keyframes jam-pulse { 70% { box-shadow: 0 0 0 8px rgba(30,215,96,0); } 100% { box-shadow: 0 0 0 0 rgba(30,215,96,0); } }
    @media (prefers-reduced-motion: reduce) { .jam-live::before { animation: none; } }
    .jam-members { display: flex; flex-wrap: wrap; gap: 14px; margin: 8px 0 22px; padding: 0; list-style: none; }
    .jam-member { display: flex; flex-direction: column; align-items: center; gap: 6px; width: 72px; text-align: center; font-size: 12px; color: #d8cfe8; }
    .jam-member .bb-face { --bb-size: 52px; }
    .jam-member.is-away { opacity: .45; }
    .jam-member small { color: #a99bc0; font-size: 11px; }
    .jam-member .jam-crown { color: #ffd166; font-size: 11px; }
    .jam-name { max-width: 72px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .jam-controls { display: flex; align-items: center; justify-content: space-between; gap: 16px; max-width: 560px; padding: 14px 16px; margin: 0 0 18px; border-radius: 12px; background: rgba(255,255,255,.05); }
    .jam-controls b { display: block; font-size: 14px; }
    .jam-controls small { color: #a99bc0; font-size: 12px; }
    .jam-sync { color: #a99bc0; font-size: 12px; margin: -6px 0 18px; }
    .jam-queue { list-style: none; padding: 0; margin: 0 0 24px; max-width: 640px; }
    .jam-queue li { display: flex; align-items: center; gap: 12px; padding: 6px 0; }
    .jam-queue img { width: 44px; height: 44px; border-radius: 4px; object-fit: cover; background: #2a1d40; }
    .jam-queue span { display: flex; flex-direction: column; min-width: 0; }
    .jam-queue b, .jam-queue small { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .jam-queue small { color: #a99bc0; }
    .jam-hint { color: #a99bc0; font-size: 13px; max-width: 560px; margin: 0 0 20px; }
    .jam-danger { color: #ff8a8a; }
    .jam-switch { background: none; border: 0; padding: 4px; cursor: pointer; flex: none; }
    .jam-switch .App__switch { display: block; }
    .jam-switch.is-on .App__switch { background: #1ed760; }
    .jam-switch.is-on .App__switch i { transform: translateX(16px); }
    h2.jam-h { font-size: 18px; margin: 10px 0 8px; }
    .jam-join { display: flex; gap: 8px; max-width: 560px; margin: 0 0 8px; }
    .jam-join input { flex: 1; min-width: 0; height: 40px; padding: 0 14px; border-radius: 999px; border: 1px solid rgba(255,255,255,.14); background: rgba(255,255,255,.06); color: #fff; font: inherit; font-size: 14px; }
    .jam-join input:focus { outline: 2px solid #b18cff; outline-offset: 1px; }
    .jam-open-app { display: inline-flex; align-items: center; gap: 8px; margin: 0 0 18px; text-decoration: none; }
  `],
  template: `
<ng-template #face let-m>
  <span class="bb-face" [class.bb-face--pic]="!!m.avatar" [style.--bb-face]="memberColor(m)" [attr.title]="m.displayName || m.username">
    @if (m.avatar) {<span class="bb-face-pic" [class]="coverClassFor(m.avatar)"><img [src]="m.avatar" alt="" /></span>} @else {{{ initialOf(m) }}}
  </span>
</ng-template>

<header class="ytm-hero pl-hero bb-hero" [style.--hero]="'url(&quot;' + cover() + '&quot;)'">
  <span class="ytm-hero-cover pl-cover jam-cover"><img [src]="cover()" alt="" /></span>
  <div class="ytm-hero-text">
    <p class="ytm-kicker">@if (jam.jam()) {<span class="jam-live">Jam · live</span>} @else if (invite()) {Jam invite} @else {Jam}</p>
    <h1 [class.pl-title--long]="title().length > 16">{{ title() }}</h1>
    <p class="ytm-sub pl-description">
      @if (jam.jam(); as j) {
        @if (j.state.song; as s) { {{ j.state.playing ? 'Playing' : 'Paused' }}: <b>{{ s.name }}</b> · {{ s.singer }} } @else { Nothing playing yet. {{ j.canControl ? 'Pick any song and everyone hears it.' : 'Waiting for the host to pick a song.' }} }
      } @else if (invite(); as inv) {
        {{ inv.host.displayName || inv.host.username }} wants you to listen along. Everyone hears the same song at the same second, each on their own device.
      } @else {
        Listen with friends in real time: everyone hears the same song at the same second, each on their own device.
      }
    </p>
    @if (members().length) {
    <p class="ytm-sub pl-stats bb-stats">
      <span class="bb-faces">@for (m of members().slice(0, 5); track m.username) {<ng-container *ngTemplateOutlet="face; context: { $implicit: m }" />}</span>
      <b>{{ members().length }} {{ members().length === 1 ? 'listener' : 'listeners' }}</b>
    </p>
    }
  </div>
</header>

@if (loading()) {
  <p class="App__search-status ytm-status">Digging it up…</p>
} @else if (error()) {
  <p class="App__search-status is-empty ytm-status">{{ error() }}</p>
  <button class="ytm-pill" (click)="load()">Try again</button>
} @else if (jam.jam(); as j) {
  <div class="pl-actions">
    <button class="ytm-pill ytm-pill--primary" id="jamInvite" (click)="inviteLink()"><i class="fa-solid fa-user-plus" aria-hidden="true"></i> {{ copied() ? 'Invite sent' : 'Invite' }}</button>
    @if (j.isHost) {
      @if (confirmEnd()) {
        <button class="ytm-pill jam-danger" id="jamEndYes" (click)="jam.end()">End for everyone</button>
        <button class="ytm-pill" (click)="confirmEnd.set(false)">Cancel</button>
      } @else {
        <button class="ytm-pill" id="jamEnd" (click)="confirmEnd.set(true)"><i class="fa-solid fa-stop" aria-hidden="true"></i> End Jam</button>
      }
    }
    <button class="ytm-pill" id="jamLeave" (click)="jam.leave()"><i class="fa-solid fa-right-from-bracket" aria-hidden="true"></i> Leave</button>
  </div>

  <h2 class="jam-h">Listening together</h2>
  <ul class="jam-members">
    @for (m of j.members; track m.username) {
      <li class="jam-member" [class.is-away]="!m.active" [attr.data-member]="m.username">
        <ng-container *ngTemplateOutlet="face; context: { $implicit: m }" />
        <span class="jam-name">{{ m.displayName || m.username }}</span>
        @if (m.isHost) {<small class="jam-crown"><i class="fa-solid fa-crown" aria-hidden="true"></i> Host</small>} @else if (!m.active) {<small>away</small>}
      </li>
    }
  </ul>

  <div class="jam-controls">
    <span><b>{{ j.everyoneControls ? 'Everyone picks the songs' : hostName() + ' picks the songs' }}</b>
      <small>{{ j.everyoneControls ? 'Anyone can play, pause, skip or pick a song.' : 'Anyone can play, pause or seek. Others add songs with Play next.' }}</small></span>
    @if (j.isHost) {
      <button class="jam-switch" type="button" role="switch" id="jamEveryone" [class.is-on]="j.everyoneControls" [attr.aria-checked]="j.everyoneControls" (click)="jam.setEveryoneControls(!j.everyoneControls)" aria-label="Let everyone control" title="Let everyone control">
        <span class="App__switch" aria-hidden="true"><i></i></span>
      </button>
    }
  </div>
  @if (jam.drift() !== null) {<p class="jam-sync" id="jamSync">{{ syncText() }}</p>}

  <h2 class="jam-h">Up next in the Jam</h2>
  @if (j.queue.length) {
    <ul class="jam-queue">
      @for (s of j.queue; track $index) {
        <li><img [src]="s.image || '/theme/pins/vinyl-hands.webp'" alt="" /><span><b>{{ s.name }}</b><small>{{ s.singer }}@if (adder(s.addedBy); as a) { · added by {{ a }}}</small></span></li>
      }
    </ul>
  } @else {
    <p class="jam-hint">Use "Play next" on any song to add it here; it plays for everyone after the current one.</p>
  }
  <p class="jam-hint">Everyone plays the song on their own device, so it works with headphones, a speaker, or across town. Listening in the same mode keeps it tightest.</p>
  @if (android) {<a class="ytm-pill jam-open-app" id="jamOpenApp" [href]="appIntent(j.token)"><i class="fa-solid fa-mobile-screen-button" aria-hidden="true"></i> Open in the Marrow app</a>}
} @else if (invite(); as inv) {
  <div class="pl-actions">
    @if (inv.full) {
      <p class="bb-note">This Jam is full ({{ inv.maxMembers }} listeners).</p>
    } @else {
      <button class="ytm-pill ytm-pill--primary" id="jamJoin" (click)="join()" [disabled]="jam.busy()"><i class="fa-solid fa-headphones" aria-hidden="true"></i> {{ jam.busy() ? 'Joining…' : 'Join the Jam' }}</button>
    }
  </div>
  @if (android) {<a class="ytm-pill jam-open-app" id="jamOpenApp" [href]="appIntent(inv.token)"><i class="fa-solid fa-mobile-screen-button" aria-hidden="true"></i> Open in the Marrow app</a>}
} @else {
  <p class="jam-hint">You're not in a Jam yet. Start one and invite friends, or join a friend's.</p>
  <div class="pl-actions">
    <button class="ytm-pill ytm-pill--primary" id="jamStart" (click)="jam.start()" [disabled]="jam.busy()"><i class="fa-solid fa-headphones" aria-hidden="true"></i> Start a Jam</button>
  </div>
  <h2 class="jam-h">Join a friend's Jam</h2>
  <form class="jam-join" (submit)="openLink($event)">
    <input id="jamLinkInput" type="text" inputmode="url" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Paste the invite link" aria-label="Jam invite link" [value]="linkText()" (input)="linkText.set($any($event.target).value); linkError.set(false)" />
    <button class="ytm-pill" id="jamLinkOpen" type="submit" [disabled]="!linkText().trim()">Open</button>
  </form>
  @if (linkError()) {<p class="jam-hint jam-danger" id="jamLinkError">That isn't a Jam invite link. Ask your friend to send it again.</p>}
  @else {<p class="jam-hint">Got an invite in a chat? Copy the link and paste it here to listen along right in the app.</p>}
}
`,
})
export class JamPageComponent {
  readonly view = input.required<View>();
  protected readonly jam = inject(JamService);
  private readonly views = inject(ViewService);
  private readonly share = inject(ShareService);

  protected readonly loading = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly invite = signal<JamInvite | null>(null);
  protected readonly copied = signal(false);
  protected readonly confirmEnd = signal(false);
  protected readonly linkText = signal('');
  protected readonly linkError = signal(false);
  /** Website on an Android phone: "Open in the Marrow app" (same intent as the invite link's chooser, jam-app-choice). */
  protected readonly android = !Capacitor.isNativePlatform() && /Android/i.test(navigator.userAgent || '');
  protected readonly initialOf = initialOf;
  protected readonly memberColor = memberColor;
  protected readonly coverClassFor = coverClassFor;

  protected readonly members = computed<JamPerson[]>(() => this.jam.jam()?.members ?? this.invite()?.members ?? []);
  protected readonly hostName = computed(() => this.jam.hostName(this.jam.jam() ?? (this.invite() as any)));
  protected readonly title = computed(() => (this.jam.jam() || this.invite() ? `${this.hostName()}'s Jam` : 'Listen together'));
  protected readonly cover = computed(() => this.jam.jam()?.state.song?.image || this.invite()?.song?.image || '/theme/pins/dancing-earbuds.webp');
  protected readonly syncText = computed(() => {
    const d = Math.abs(this.jam.drift() ?? 0);
    return d < 150 ? 'In sync with the Jam' : d < 600 ? `Catching up (${d} ms)` : 'Finding the beat…';
  });

  constructor() {
    effect(() => {
      const v = this.view();
      untracked(() => this.load(v));
    });
    // the Jam ended / I left while this page is open → back to where I was
    let was = false;
    effect(() => {
      const inJam = this.jam.inJam();
      if (was && !inJam) untracked(() => (this.invite() ? null : this.views.back()));
      was = inJam;
    });
  }

  protected appIntent(token: string): string {
    const loc = window.location;
    return jamAppIntent(token, `${loc.origin}${loc.pathname.startsWith('/listen') ? '/listen' : ''}/jam/${token}?app=missing`);
  }

  protected adder(id?: number): string | null {
    if (!id) return null;
    const m = this.jam.jam()?.members.find((x) => x.id === id);
    return m ? m.displayName || m.username : null;
  }

  async load(v: View = this.view()): Promise<void> {
    const token = v.id ? String(v.id) : '';
    this.error.set(null);
    this.invite.set(null);
    if (!token || this.jam.jam()?.token === token) return;
    this.loading.set(true);
    try {
      const r = await this.jam.invite(token);
      if (!r.joined) this.invite.set(r as JamInvite);
    } catch (e: any) {
      this.error.set(e?.code === 'JAM_ENDED' ? 'This Jam has ended.' : e?.message || 'Something went wrong');
    } finally {
      this.loading.set(false);
    }
  }

  protected async join(): Promise<void> {
    const inv = this.invite();
    if (!inv) return;
    if (await this.jam.join(inv.token)) this.invite.set(null);
  }

  /** A pasted invite link → its invite page (host, who's in, Join), inside this app. */
  protected openLink(e: Event): void {
    e.preventDefault();
    const token = jamTokenFrom(this.linkText());
    if (!token) return this.linkError.set(true);
    this.linkText.set('');
    this.views.open({ kind: 'jam', id: token, title: 'Jam' });
  }

  protected async inviteLink(): Promise<void> {
    const j = this.jam.jam();
    if (!j) return;
    if (await this.share.copy(this.jam.url(j.invitePath), `${this.hostName()}'s Jam on Marrow`, { heading: 'Invite to the Jam', subtitle: 'Listen together, in sync' })) {
      this.copied.set(true);
      setTimeout(() => this.copied.set(false), 1600);
    }
  }
}
