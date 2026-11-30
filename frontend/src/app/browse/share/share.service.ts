// Share by link: playlists (`/p/<token>`) and Bone Blend invites (`/blend/<token>`).
//  - Links: the website is https://marrow.fly.dev/listen, so a link is `…/listen/p/<token>`; on a dev server it is
//    `<origin>/p/<token>`; the native app always hands out the website link (the app itself has no web address).
//  - Opening one: the address is read once at startup (`start()`, called by the library sidebar, which is always on
//    the page). When the Log in screen is up, the link waits until the listener is in, then opens the page. The
//    address stays in the bar while that page is open (a reload opens it again: Caddy's SPA fallback serves the app
//    for /listen/p/…) and goes back to the app's base address as soon as another page is opened.
//  - Copying: the system share sheet on touch devices that have one (navigator.share), else the clipboard, then a
//    "Link copied" toast. Never a browser dialog.
import { DOCUMENT, Injectable, Injector, effect, inject, untracked } from '@angular/core';
import { Capacitor } from '@capacitor/core';
import { SongData } from '../../core/models';
import { AccountService } from '../../core/account.service';
import { YtMusicApi, YtTrack, songToTrack } from '../../core/ytmusic';
import { ToastService } from '../../ui/toast.service';
import { MixesService } from '../mixes.service';
import { View, ViewService } from '../view.service';

export const SITE = 'https://marrow.fly.dev/listen';
const LINK = /^(?:\/listen)?\/(p|blend)\/([A-Za-z0-9_-]{8,32})\/?$/;

export interface SharedOwner { username: string; displayName: string; avatar: string | null }
export interface SharedPlaylist {
  token: string;
  kind: 'playlist' | 'snapshot';
  source: string | null;
  title: string;
  image: string;
  thumbnail: string;
  owner: SharedOwner;
  isOwner: boolean;
  count: number;
  tracks: YtTrack[];
}

@Injectable({ providedIn: 'root' })
export class ShareService {
  private readonly document = inject(DOCUMENT);
  private readonly api = inject(YtMusicApi);
  private readonly views = inject(ViewService);
  private readonly account = inject(AccountService);
  private readonly toast = inject(ToastService);
  private readonly mixes = inject(MixesService);
  private readonly injector = inject(Injector);
  private started = false;
  /** The page the address bar currently names (a shared playlist / a Blend invite), or null. */
  private linked: View | null = null;
  private waiting = true;

  // ---------- API ----------
  playlistLink = (id: number) => this.api.send<{ token: string; path: string }>('POST', `library/playlists/${id}/share`);
  snapshotLink = (body: { source: string; title: string; image?: string; tracks: YtTrack[] }) =>
    this.api.send<{ token: string; path: string }>('POST', 'library/shares', body);
  shared = (token: string) => this.api.get<SharedPlaylist>(`shared/${encodeURIComponent(token)}`);
  saveCopy = (token: string) => this.api.send<{ id: number; title: string; count: number }>('POST', `shared/${encodeURIComponent(token)}/save`);

  /** A track from a share link (or a Blend) as a song the player knows, in both modes. */
  toSong = (t: YtTrack): SongData => {
    const song = this.mixes.serverTrackToSong(t);
    const key = String(t.videoId || '');
    // An iTunes card from someone else's web-mode library (not in this browser): rebuild it, so web mode finds the
    // full song by name and app mode matches it, exactly as for the listener's own iTunes cards.
    if (key.startsWith('it:') && String(song.id).startsWith('yt:')) {
      const singer = (t.artists || []).map((a) => a.name).filter(Boolean).join(', ') || song.singer;
      return { id: `itunes:${key.slice(3)}`, name: t.title, singer, image: song.image, song: '', youtubeQuery: `${t.title} ${singer}`, duration: t.durationS || undefined, artists: t.artists, album: t.album };
    }
    return song;
  };

  /** Songs → the track JSON a snapshot share stores. */
  toTracks = (songs: SongData[]): YtTrack[] => songs.filter((s) => !String(s.id).startsWith('pod:')).map(songToTrack);

  // ---------- links ----------
  url(path: string): string {
    if (Capacitor.isNativePlatform()) return SITE + path;
    const loc = this.document.defaultView!.location;
    return `${loc.origin}${loc.pathname.startsWith('/listen') ? '/listen' : ''}${path}`;
  }

  /** Share sheet (touch devices that have one) or clipboard → toast. Resolves true when the link was handed over. */
  async copy(url: string, title = 'Marrow'): Promise<boolean> {
    const nav = this.document.defaultView?.navigator as Navigator | undefined;
    const touch = !!this.document.defaultView?.matchMedia?.('(pointer: coarse)').matches;
    if (nav?.share && (touch || Capacitor.isNativePlatform())) {
      try {
        await nav.share({ title, text: title, url });
        return true;
      } catch (e: any) {
        if (e?.name === 'AbortError') return false; // the listener closed the sheet
        // not allowed here: fall through to the clipboard
      }
    }
    if (await this.writeClipboard(url)) {
      this.toast.showToast('linkCopied', title);
      return true;
    }
    this.toast.showToast('linkCopyFailed', url);
    return false;
  }

  private async writeClipboard(text: string): Promise<boolean> {
    try {
      await this.document.defaultView!.navigator.clipboard.writeText(text);
      return true;
    } catch {}
    // older WebViews / no permission: a hidden textarea + execCommand
    try {
      const ta = this.document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0;pointer-events:none';
      this.document.body.appendChild(ta);
      ta.select();
      const ok = this.document.execCommand('copy');
      ta.remove();
      return ok;
    } catch {
      return false;
    }
  }

  // ---------- opening a link ----------
  start(): void {
    if (this.started) return;
    this.started = true;
    const win = this.document.defaultView;
    const m = win ? LINK.exec(win.location.pathname) : null;
    if (m) {
      const view: View = m[1] === 'p' ? { kind: 'shared-playlist', id: m[2], title: 'Shared playlist' } : { kind: 'blend-invite', id: m[2], title: 'Bone Blend' };
      this.linked = view;
      // behind the Log in screen: wait until the listener is in
      const opener = effect(() => {
        if (this.account.locked()) return;
        this.waiting = false;
        untracked(() => this.views.open(view));
        opener.destroy();
      }, { injector: this.injector });
    }
    // another page opened: the address goes back to the app's own
    effect(() => {
      const cur = this.views.current();
      const linked = this.linked;
      if (!linked || !win) return;
      if (cur && cur.kind === linked.kind && String(cur.id) === String(linked.id)) return;
      if (this.waiting) return; // not opened yet (e.g. still behind the Log in screen)
      this.linked = null;
      untracked(() => win.history.replaceState(win.history.state, '', (win.location.pathname.startsWith('/listen') ? '/listen/' : '/') + win.location.search));
    }, { injector: this.injector });
  }
}
