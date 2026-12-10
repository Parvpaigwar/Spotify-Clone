import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { SongData } from '../../core/models';
import { AccountService } from '../../core/account.service';
import { coverClassFor } from '../../core/skulls';
import { ToastService } from '../../ui/toast.service';
import { LibraryActionsService } from '../library-actions.service';
import { View, ViewService } from '../view.service';
import { ShareService } from '../share/share.service';
import { totalTime } from '../playlist-page/playlist-page.component';
import { BlendData, BlendInvite, BlendMember, BlendService, initialOf, memberColor } from './blend.service';
import { drawStory, storyBlob } from './blend-story';
import { NavStackService } from '../../core/nav-stack.service';

const time = (s?: number) => (s ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}` : '');

// Bone Blend page (view kinds 'blend' = a Blend you're in, id = Blend id; 'blend-invite' = an invite link, id = the
// invite token). Same layout and looks as a playlist page (pl-hero, pl-actions, song rows); each song shows whose
// taste it came from (member pictures / initials), the hero shows the taste match, and the ⋯ menu has Invite /
// Story / Members / Rename / Leave. The ⋯ menu, the members sheet and the story are NavStack overlays (Back closes them).
@Component({
  selector: 'section[app-blend-page]',
  host: { class: 'bb-page pl-page', '(document:keydown.escape)': 'closeStory(); closeMembers()' },
  imports: [NgTemplateOutlet],
  templateUrl: './blend-page.component.html',
})
export class BlendPageComponent {
  readonly view = input.required<View>();

  protected readonly views = inject(ViewService);
  protected readonly actions = inject(LibraryActionsService);
  private readonly blends = inject(BlendService);
  private readonly share = inject(ShareService);
  private readonly account = inject(AccountService);
  private readonly toast = inject(ToastService);

  protected readonly loading = signal(true);
  protected readonly error = signal<string | null>(null);
  protected readonly blend = signal<BlendData | null>(null);
  protected readonly invite = signal<BlendInvite | null>(null);
  protected readonly songs = signal<SongData[]>([]);
  protected readonly joining = signal(false);

  readonly menuOpen = signal(false);
  readonly storyOpen = signal(false);
  readonly membersOpen = signal(false);
  protected readonly renaming = signal(false);
  protected readonly newName = signal('');
  protected readonly confirmLeave = signal(false);
  protected readonly storyUrl = signal<string | null>(null);
  private storyCanvas: HTMLCanvasElement | null = null;

  protected readonly time = time;
  protected readonly initialOf = initialOf;
  protected readonly memberColor = memberColor;
  protected readonly coverClassFor = coverClassFor;

  protected readonly members = computed<BlendMember[]>(() => this.blend()?.members ?? this.invite()?.members ?? []);
  protected readonly title = computed(() => this.blend()?.title ?? this.invite()?.title ?? 'Bone Blend');
  protected readonly cover = computed(() => {
    const m = this.members();
    return m.length ? this.blends.covers()[BlendService.key(m)] || this.blends.cover(m) : '/theme/pins/vinyl-hands.webp';
  });
  private readonly byId = computed(() => new Map((this.blend()?.members ?? []).map((m) => [m.id!, m])));
  protected readonly score = computed(() => {
    const b = this.blend();
    return b ? (b.match.pair ?? b.match.group) : null;
  });
  protected readonly myMatch = computed(() => this.blend()?.members.find((m) => m.id === this.account.user()?.id)?.match ?? null);
  protected readonly total = computed(() => {
    const sum = this.songs().reduce((t, s) => t + (s.duration || 0), 0);
    return sum ? totalTime(sum) : '';
  });
  protected readonly canInvite = computed(() => {
    const b = this.blend();
    return !!b && b.members.length < b.maxMembers;
  });

  private token = 0;

  constructor() {
    const nav = inject(NavStackService);
    nav.overlay('menu', () => this.menuOpen(), () => this.closeMenus());
    nav.overlay('blend-members', () => this.membersOpen(), () => this.closeMembers());
    nav.overlay('blend-story', () => this.storyOpen(), () => this.closeStory());
    effect(() => {
      const v = this.view();
      untracked(() => this.load(v));
    });
  }

  /** Members a song came from (pictures in the row). */
  protected from(i: number): BlendMember[] {
    const t = this.blend()?.tracks[i];
    return (t?.from || []).map((id) => this.byId().get(id)).filter((m): m is BlendMember => !!m);
  }

  protected fromLabel(i: number): string {
    const names = this.from(i).map((m) => m.displayName || m.username);
    return names.length ? `From ${names.join(' and ')}` : '';
  }

  private async load(v: View, refresh = false): Promise<void> {
    const token = ++this.token;
    this.error.set(null);
    this.closeMenus();
    this.renaming.set(false);
    if (!refresh) {
      this.loading.set(true);
      this.blend.set(null);
      this.invite.set(null);
      this.songs.set([]);
    }
    try {
      if (v.kind === 'blend-invite') {
        const inv = await this.blends.invite(String(v.id));
        if (token !== this.token) return;
        if (inv.joined && inv.id) return this.views.replace({ kind: 'blend', id: inv.id, title: inv.title });
        this.invite.set(inv);
      } else {
        const b = await this.blends.get(Number(v.id), refresh);
        if (token !== this.token) return;
        this.setBlend(b);
      }
    } catch (e: any) {
      if (token !== this.token) return;
      this.error.set(
        e?.code === 'OFFLINE' ? "Marrow's server isn't reachable right now."
        : e?.code === 'NOT_FOUND' ? (v.kind === 'blend-invite' ? 'This invite has crumbled to dust: the Blend was deleted or the link is wrong.' : "This Blend isn't yours to dig in (any more).")
        : e?.message || 'Something went wrong',
      );
    } finally {
      if (token === this.token) this.loading.set(false);
    }
  }

  private setBlend(b: BlendData): void {
    this.blend.set(b);
    this.songs.set(b.tracks.map((t) => this.share.toSong(t)));
    this.blends.remember(b);
  }

  protected reload(refresh = false): void {
    this.load(this.view(), refresh);
  }

  // ---------- invite ----------
  protected async join(): Promise<void> {
    const v = this.view();
    if (this.joining() || v.kind !== 'blend-invite') return;
    if (!this.account.user()) return this.toast.showToast('blendLogin');
    this.joining.set(true);
    try {
      const b = await this.blends.join(String(v.id));
      this.blends.remember(b);
      this.toast.showToast('blendJoined', b.title);
      this.views.replace({ kind: 'blend', id: b.id, title: b.title });
    } catch (e: any) {
      if (e?.code === 'BLEND_FULL') this.toast.showToast('blendFull');
      else if (e?.code === 'LOGIN_REQUIRED' || e?.status === 401) this.toast.showToast('blendLogin');
      else this.toast.showToast('serverDown');
    } finally {
      this.joining.set(false);
    }
  }

  protected inviteLink(): void {
    const b = this.blend();
    this.closeMenus();
    if (b) this.share.copy(this.share.url(b.invitePath), `Join my Bone Blend “${b.title}” on Marrow`, { heading: 'Invite to your Bone Blend', subtitle: b.title, image: this.cover() || undefined });
  }

  // ---------- playing ----------
  protected playFrom(index: number, shuffle = false): void {
    const list = this.songs();
    if (list.length) this.actions.playAll(list, index, `Bone Blend · ${this.title()}`, shuffle);
  }

  /** Play (or Shuffle) tapped and its first song still loading: spinner, disabled. */
  protected busy(shuffle = false): boolean {
    return this.actions.isStarting(`Bone Blend · ${this.title()}`, shuffle);
  }

  // ---------- menu ----------
  protected toggleMenu(event: Event): void {
    event.stopPropagation();
    this.menuOpen.update((o) => !o);
    this.confirmLeave.set(false);
  }

  closeMenus(): void {
    this.menuOpen.set(false);
    this.confirmLeave.set(false);
  }

  protected saveAll(event: Event): void {
    this.closeMenus();
    if (this.songs().length) this.actions.openPicker(event, this.songs());
  }

  protected startRename(): void {
    this.closeMenus();
    this.newName.set(this.blend()?.title || '');
    this.renaming.set(true);
    setTimeout(() => document.querySelector<HTMLInputElement>('.bb-page .pl-rename input')?.select());
  }

  protected async rename(): Promise<void> {
    const b = this.blend();
    const title = this.newName().trim();
    this.renaming.set(false);
    if (!b || !title || title === b.title) return;
    this.blend.set({ ...b, title });
    try {
      this.setBlend(await this.blends.rename(b.id, title));
    } catch {
      this.blend.set(b);
      this.toast.showToast('serverDown');
    }
  }

  protected async leave(): Promise<void> {
    const b = this.blend();
    this.closeMenus();
    if (!b) return;
    try {
      await this.blends.leave(b.id);
    } catch {
      return this.toast.showToast('serverDown');
    }
    this.blends.forget(b.id);
    this.toast.showToast('blendLeft', b.title);
    this.views.back();
  }

  openMembers(): void {
    this.closeMenus();
    this.membersOpen.set(true);
  }

  closeMembers(): void {
    this.membersOpen.set(false);
  }

  // ---------- story ----------
  async openStory(): Promise<void> {
    const b = this.blend();
    this.closeMenus();
    if (!b) return;
    this.storyOpen.set(true);
    this.storyUrl.set(null);
    try {
      this.storyCanvas = await drawStory(b, this.account.user()?.id ?? null);
      if (this.storyOpen()) this.storyUrl.set(this.storyCanvas.toDataURL('image/png'));
    } catch {
      this.storyOpen.set(false);
      this.toast.showToast('error');
    }
  }

  closeStory(): void {
    this.storyOpen.set(false);
    this.storyUrl.set(null);
    this.storyCanvas = null;
  }

  private fileName = () => `marrow-blend-${(this.title() || 'blend').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'blend'}.png`;

  /** The story picture through the share sheet (with the invite link), else saved as a file. */
  protected async shareStory(): Promise<void> {
    const b = this.blend();
    if (!this.storyCanvas || !b) return;
    const blob = await storyBlob(this.storyCanvas);
    if (!blob) return this.toast.showToast('error');
    const file = new File([blob], this.fileName(), { type: 'image/png' });
    const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean };
    if (nav.share && nav.canShare?.({ files: [file] })) {
      try {
        await nav.share({ files: [file], title: b.title, text: `Our Bone Blend: ${this.score() ?? '—'}% taste match`, url: this.share.url(b.invitePath) });
        return;
      } catch (e: any) {
        if (e?.name === 'AbortError') return;
      }
    }
    this.saveStory(blob);
  }

  protected async saveStory(blob?: Blob | null): Promise<void> {
    blob ??= this.storyCanvas ? await storyBlob(this.storyCanvas) : null;
    if (!blob) return;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = this.fileName();
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    this.toast.showToast('storySaved');
  }
}
