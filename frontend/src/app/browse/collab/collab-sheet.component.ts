import { Component, DestroyRef, afterNextRender, ElementRef, NgZone, computed, effect, inject, input, output, signal, viewChild } from '@angular/core';
import { CollabInfo, LocalPlaylist, Person, YtMusicApi } from '../../core/ytmusic';
import { NavStackService } from '../../core/nav-stack.service';
import { attachSheetDrag } from '../../ui/sheet-drag';
import { ToastService } from '../../ui/toast.service';
import { PersonFaceComponent } from '../../ui/person-face.component';
import { ViewService } from '../view.service';

// "Collaborators" sheet of a playlist page (collaborative playlists, backend library/playlists/<id>/collaborators):
// owner = add mutual friends (max 10), remove someone, stop collaborating (everyone else loses the playlist; their
// songs stay); collaborator = see who's in, Leave. Same look as the "New playlist" sheet (src/create-playlist.css:
// bottom sheet on phones with drag-to-close, centred dialog on desktop); Back / Escape / backdrop / ✕ close it.
@Component({
  selector: 'div[app-collab-sheet]',
  imports: [PersonFaceComponent],
  host: { '(document:keydown.escape)': 'close()' },
  template: `
    <div class="cp-root cl-root">
      <div #backdrop class="cp-backdrop" (click)="close()"></div>
      <div #sheet class="cp-sheet cl-sheet" role="dialog" aria-modal="true" aria-labelledby="clTitle">
        <span class="cp-grip" aria-hidden="true"></span>
        <header class="cp-head">
          <div>
            <h2 id="clTitle">Collaborators</h2>
            <p class="cp-sub">{{ isOwner() ? 'Friends you add can add, remove and reorder songs, rename it and change the cover. Only you can delete it.' : 'Everyone here can add, remove and reorder songs. Only the owner can delete it.' }}</p>
          </div>
          <button type="button" class="cp-close" (click)="close()" aria-label="Close" title="Close"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
        </header>

        <ul class="cl-people" data-list="members">
          @if (owner(); as o) {
            <li class="cl-person" [attr.data-user]="o.username"><span app-face [person]="o"></span><span class="cl-name"><b>{{ o.displayName }}</b><small>&#64;{{ o.username }} · owner</small></span></li>
          }
          @for (c of members(); track c.username) {
            <li class="cl-person" [attr.data-user]="c.username">
              <span app-face [person]="c"></span><span class="cl-name"><b>{{ c.displayName }}</b><small>&#64;{{ c.username }}{{ c.username === me() ? ' · you' : '' }}</small></span>
              @if (isOwner()) {<button class="ytm-pill cl-remove" (click)="remove(c)" [disabled]="busy()" [attr.aria-label]="'Remove ' + c.displayName">Remove</button>}
            </li>
          }
        </ul>

        @if (isOwner()) {
          <div class="cl-add">
            <p class="cp-label">Add friends <small>({{ members().length }} of {{ info()?.max ?? 10 }})</small></p>
            @if (loading()) {
              <p class="cp-hint">Digging up your friends…</p>
            } @else if (friends().length) {
              <ul class="cl-people" data-list="friends">
                @for (f of friends(); track f.username) {
                  <li class="cl-person" [attr.data-user]="f.username">
                    <span app-face [person]="f"></span><span class="cl-name"><b>{{ f.displayName }}</b><small>&#64;{{ f.username }}</small></span>
                    <button class="ytm-pill ytm-pill--primary cl-add-btn" (click)="add(f)" [disabled]="busy() || full()">Add</button>
                  </li>
                }
              </ul>
            } @else {
              <p class="cp-hint cl-empty">{{ members().length ? 'Every friend is already in.' : 'Only friends who follow each other can make playlists together.' }}
                <button class="ytm-link" type="button" (click)="openFriends()">Find friends</button></p>
            }
          </div>
          @if (playlist().collaborative) {
            @if (confirmOff()) {
              <div class="cl-confirm"><span>Stop collaborating? {{ members().length ? 'Everyone else loses this playlist (their songs stay in it).' : '' }}</span>
                <button class="ytm-pill pl-danger" (click)="stop()" [disabled]="busy()">Stop</button><button class="ytm-pill" (click)="confirmOff.set(false)">Keep</button></div>
            } @else {
              <button class="cl-stop" type="button" (click)="confirmOff.set(true)"><i class="fa-solid fa-user-slash" aria-hidden="true"></i> Stop collaborating</button>
            }
          }
        } @else {
          @if (confirmLeave()) {
            <div class="cl-confirm"><span>Leave “{{ playlist().title }}”? It disappears from your library; the others keep it.</span>
              <button class="ytm-pill pl-danger cl-leave-yes" (click)="leave()" [disabled]="busy()">Leave</button><button class="ytm-pill" (click)="confirmLeave.set(false)">Stay</button></div>
          } @else {
            <button class="cl-stop cl-leave" type="button" (click)="confirmLeave.set(true)"><i class="fa-solid fa-right-from-bracket" aria-hidden="true"></i> Leave playlist</button>
          }
        }
      </div>
    </div>
  `,
})
export class CollabSheetComponent {
  readonly playlist = input.required<LocalPlaylist>();
  readonly me = input<string>('');
  readonly changed = output<LocalPlaylist>();
  readonly left = output<void>();
  readonly closed = output<void>();

  private readonly api = inject(YtMusicApi);
  private readonly toast = inject(ToastService);
  private readonly views = inject(ViewService);
  protected readonly info = signal<CollabInfo | null>(null);
  protected readonly loading = signal(true);
  protected readonly busy = signal(false);
  protected readonly confirmOff = signal(false);
  protected readonly confirmLeave = signal(false);
  private open = true;
  private readonly sheet = viewChild<ElementRef<HTMLElement>>('sheet');
  private readonly backdrop = viewChild<ElementRef<HTMLElement>>('backdrop');

  protected readonly isOwner = computed(() => this.playlist().isOwner !== false);
  protected readonly owner = computed<Person | null>(() => this.info()?.owner ?? this.playlist().owner ?? null);
  protected readonly members = computed(() => this.playlist().collaborators ?? this.info()?.collaborators ?? []);
  protected readonly friends = computed(() => {
    const taken = new Set(this.members().map((m) => m.username.toLowerCase()));
    return (this.info()?.friends ?? []).filter((f) => !taken.has(f.username.toLowerCase()));
  });
  protected readonly full = computed(() => this.members().length >= (this.info()?.max ?? 10));

  constructor() {
    inject(NavStackService).overlay('dialog', () => this.open, () => this.close());
    // The page lives inside the main view (its own stacking context, under the player bar / phone tab bar):
    // the sheet's host moves to <body> so it covers everything like the "New playlist" sheet; removed on destroy.
    const host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    afterNextRender(() => document.body.appendChild(host)); // after Angular inserted it into the page
    inject(DestroyRef).onDestroy(() => host.remove());
    const zone = inject(NgZone);
    effect((onCleanup) => {
      const sheet = this.sheet()?.nativeElement;
      if (!sheet) return;
      onCleanup(attachSheetDrag(zone, { sheet, backdrop: this.backdrop()?.nativeElement, handle: '.cp-grip, .cp-head', close: () => this.close() }));
    });
    queueMicrotask(() => this.load());
  }

  /** Members + the owner's mutual friends; the server leaves out who is already in, the list here does too. */
  private async load(): Promise<void> {
    try {
      this.info.set(await this.api.collaborators(this.playlist().id));
    } catch {
      /* the list of members from the playlist itself is still shown */
    } finally {
      this.loading.set(false);
    }
  }

  protected async add(f: Person): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    try {
      const r = await this.api.addCollaborator(this.playlist().id, f.username);
      this.changed.emit(r);
      this.toast.showToast('collabAdded', f.displayName || f.username);
    } catch (e: any) {
      this.toast.showToast(e?.code === 'NOT_MUTUAL' ? 'collabNotMutual' : e?.code === 'TOO_MANY' ? 'error' : 'serverDown');
    } finally {
      this.busy.set(false);
    }
  }

  protected async remove(c: Person): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    try {
      const r = await this.api.removeCollaborator(this.playlist().id, c.username);
      if (r) this.changed.emit(r);
      this.load(); // the removed friend can be added again
    } catch {
      this.toast.showToast('serverDown');
    } finally {
      this.busy.set(false);
    }
  }

  protected async stop(): Promise<void> {
    this.busy.set(true);
    try {
      const r = await this.api.setPlaylistDetails(this.playlist().id, { collaborative: false });
      this.changed.emit(r);
      this.close();
    } catch {
      this.toast.showToast('serverDown');
    } finally {
      this.busy.set(false);
    }
  }

  protected async leave(): Promise<void> {
    const me = this.me();
    if (!me) return;
    this.busy.set(true);
    try {
      await this.api.removeCollaborator(this.playlist().id, me);
      this.toast.showToast('collabLeft', this.playlist().title);
      this.open = false;
      this.left.emit();
    } catch {
      this.toast.showToast('serverDown');
    } finally {
      this.busy.set(false);
    }
  }

  protected openFriends(): void {
    this.close();
    this.views.open({ kind: 'friends' });
  }

  close(): void {
    if (!this.open) return;
    this.open = false;
    this.closed.emit();
  }
}
