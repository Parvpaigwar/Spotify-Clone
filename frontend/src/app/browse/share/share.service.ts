// Share by link: playlists (`/p/<token>`) and Bone Blend invites (`/blend/<token>`).
//  - Links: the website is https://marrow.fly.dev/listen, so a link is `…/listen/p/<token>`; on a dev server it is
//    `<origin>/p/<token>`; the native app always hands out the website link (the app itself has no web address).
//  - Opening one: the address is read once at startup (`start()`, called by the library sidebar, which is always on
//    the page). When the Log in screen is up, the link waits until the listener is in, then opens the page. The
//    address stays in the bar while that page is open (a reload opens it again: Caddy's SPA fallback serves the app
//    for /listen/p/…) and goes back to the app's base address as soon as another page is opened.
//  - Sharing (`open()`, one API for every Share button: songs, playlists / mixes, catalog playlists, Blend invites,
//    Jam invites), 2026-12-10 (user: "a proper share UI like other apps"):
//      1. Android app with the @capacitor/share plugin (APK ≥ 1.1.2) → Android's own share sheet (every app).
//      2. A phone / tablet browser with navigator.share → the system sheet.
//      3. Everything else (old APK 1.1.1 without the plugin, desktop browsers) → Marrow's own share sheet
//         (ui/share-sheet.component.ts): WhatsApp, Telegram, X, Facebook, Email, SMS, Instagram (copy + open),
//         Copy link, More… (navigator.share where it exists). External links leave through `openExternal()`.
//    Never a browser dialog. `copy()` = the old name, kept for callers.
//  - Songs (`shareSong()`): a one-song snapshot share (`/p/<token>`, source `song:<id>`), so the link opens in Marrow
//    on the website and in the app like any shared playlist; logged out / offline → "<title> – <artist>" + the
//    website's address.
import { DOCUMENT, Injectable, Injector, effect, inject, isDevMode, signal, untracked } from '@angular/core';
import { Capacitor } from '@capacitor/core';
import { Share } from '@capacitor/share';
import { SongData } from '../../core/models';
import { AccountService } from '../../core/account.service';
import { YtMusicApi, YtTrack, songToTrack } from '../../core/ytmusic';
import { ToastService } from '../../ui/toast.service';
import { MixesService } from '../mixes.service';
import { View, ViewService } from '../view.service';

export const SITE = 'https://marrow.fly.dev/listen';
const LINK = /^(?:\/listen)?\/(p|blend)\/([A-Za-z0-9_-]{8,32})\/?$/;

/** What a Share button hands over. `title` = the thing (song / playlist name), `text` = the message sent with the
 *  link (default = the title), `subtitle` / `image` = shown at the top of Marrow's sheet. */
export interface ShareRequest {
  url: string;
  title: string;
  text?: string;
  subtitle?: string;
  image?: string;
  /** Sheet heading, e.g. "Share song" (default "Share"). */
  heading?: string;
}

/** One app button of Marrow's share sheet. */
export interface ShareTarget {
  id: 'whatsapp' | 'telegram' | 'x' | 'facebook' | 'email' | 'sms' | 'instagram' | 'copy' | 'more';
  label: string;
}

const enc = encodeURIComponent;
/** The address each app's "share this" page / scheme takes (null = no web share intent: copy instead). */
export function shareTargetUrl(id: ShareTarget['id'], r: ShareRequest): string | null {
  const text = r.text || r.title;
  const both = `${text} ${r.url}`;
  switch (id) {
    case 'whatsapp': return `https://wa.me/?text=${enc(both)}`;
    case 'telegram': return `https://t.me/share/url?url=${enc(r.url)}&text=${enc(text)}`;
    case 'x': return `https://twitter.com/intent/tweet?text=${enc(text)}&url=${enc(r.url)}`;
    case 'facebook': return `https://www.facebook.com/sharer/sharer.php?u=${enc(r.url)}`;
    case 'email': return `mailto:?subject=${enc(r.title)}&body=${enc(`${text}\n\n${r.url}`)}`;
    case 'sms': return `sms:?&body=${enc(both)}`; // "?&" works on Android and iOS
    case 'instagram': return 'https://www.instagram.com/'; // opens the app (app link); the link is copied first
    default: return null;
  }
}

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
  /** Marrow's own share sheet: what it shares, or null = closed (ui/share-sheet.component.ts). */
  readonly sheet = signal<ShareRequest | null>(null);
  /** Song share: the link is being made (the Share button shows a spinner). */
  readonly preparing = signal(false);
  private settle: ((handed: boolean) => void) | null = null;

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

  /** Old name: share a link (see `open()`). Resolves true when the link was handed over. */
  copy(url: string, title = 'Marrow', extra: Partial<ShareRequest> = {}): Promise<boolean> {
    return this.open({ url, title, ...extra });
  }

  /** Share: the native sheet where there is one, else Marrow's own sheet. Resolves true once the link was handed
   *  over (an app picked / copied), false when the listener closed the sheet. */
  async open(req: ShareRequest): Promise<boolean> {
    const win = this.document.defaultView;
    const text = req.text || req.title;
    // 1. the Android app's own share sheet (@capacitor/share; old APKs without it fall through)
    const native = this.nativeShare();
    if (native) {
      try {
        await native({ title: req.title, text, url: req.url, dialogTitle: req.heading || 'Share with' });
        return true;
      } catch (e: any) {
        if (/cancel/i.test(String(e?.message || e))) return false;
        console.warn('[marrow] native share failed, using Marrow\'s sheet', e);
      }
    }
    // 2. a phone / tablet browser's system sheet
    const nav = win?.navigator as Navigator | undefined;
    const touch = !!win?.matchMedia?.('(pointer: coarse)').matches;
    if (!Capacitor.isNativePlatform() && touch && nav?.share) {
      try {
        await nav.share({ title: req.title, text, url: req.url });
        return true;
      } catch (e: any) {
        if (e?.name === 'AbortError') return false; // the listener closed the sheet
        // not allowed here: Marrow's sheet
      }
    }
    // 3. Marrow's own sheet
    this.warmIcons();
    return new Promise<boolean>((resolve) => {
      this.settle?.(false);
      this.settle = resolve;
      this.sheet.set(req);
    });
  }

  /** Android's share sheet (@capacitor/share, APK ≥ 1.1.2), or null (old APK, website). Dev builds:
   *  window.__marrowShareMock = {share(opts)} (set before the app starts) stands in for it (test/share-sheet.mjs). */
  private nativeShare(): ((o: { title: string; text: string; url: string; dialogTitle: string }) => Promise<unknown>) | null {
    const mock = isDevMode() ? (this.document.defaultView as any)?.__marrowShareMock : null;
    if (mock && typeof mock.share === 'function') return (o) => mock.share(o);
    if (Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('Share')) return (o) => Share.share(o);
    return null;
  }

  /** The app logos (WhatsApp, Instagram…) are in Font Awesome's brands font, which the browser only loads when
   *  something first uses it: ask for it as soon as a share starts, so the sheet's buttons don't open blank. (The font
   *  is one of the app's own files since 2026-12-27, src/fonts/: works offline too.) */
  private warmIcons(): void {
    try {
      void this.document.fonts?.load('400 16px "Font Awesome 6 Brands"').catch(() => {});
    } catch {}
  }

  /** Close Marrow's sheet (handed = an app was picked / the link copied). */
  closeSheet(handed = false): void {
    if (!this.sheet()) return;
    this.sheet.set(null);
    const s = this.settle;
    this.settle = null;
    s?.(handed);
  }

  /** "More…" in Marrow's sheet: the system sheet where the browser has one. */
  canMore(): boolean {
    return !Capacitor.isNativePlatform() && typeof this.document.defaultView?.navigator?.share === 'function';
  }

  /** One app button of Marrow's sheet. */
  async pick(id: ShareTarget['id']): Promise<void> {
    const r = this.sheet();
    if (!r) return;
    if (id === 'copy') {
      if (await this.writeClipboard(r.url)) {
        this.toast.showToast('linkCopied', r.title);
        this.closeSheet(true);
      } else this.toast.showToast('linkCopyFailed', r.url);
      return;
    }
    if (id === 'more') {
      try {
        await this.document.defaultView!.navigator.share({ title: r.title, text: r.text || r.title, url: r.url });
        this.closeSheet(true);
      } catch {}
      return;
    }
    if (id === 'instagram') {
      // Instagram has no "share this link" address: copy it, then open the app, the listener pastes it
      const ok = await this.writeClipboard(r.url);
      this.toast.showToast(ok ? 'linkCopiedInsta' : 'linkCopyFailed', ok ? '' : r.url);
    }
    const url = shareTargetUrl(id, r);
    if (url) this.openExternal(url);
    this.closeSheet(true);
  }

  /** Another app / the system browser, never this page: the Android WebView hands every address that isn't the
   *  app's own to Android (Bridge.launchIntent → ACTION_VIEW: WhatsApp, Telegram, mail, SMS…); a browser opens a new
   *  tab for web addresses and the mail / SMS app for mailto: / sms:. */
  openExternal(url: string): void {
    const win = this.document.defaultView!;
    if (!Capacitor.isNativePlatform() && /^(mailto|sms):/i.test(url)) {
      const a = this.document.createElement('a');
      a.href = url;
      a.rel = 'noopener';
      a.style.display = 'none';
      this.document.body.appendChild(a);
      a.click();
      a.remove();
      return;
    }
    win.open(url, '_blank', Capacitor.isNativePlatform() ? undefined : 'noopener');
  }

  /** Share a song: a one-song link that opens in Marrow (logged out / offline: its name + the website). */
  async shareSong(song: SongData | null | undefined): Promise<boolean> {
    if (!song || this.preparing()) return false;
    const title = song.name || 'A song';
    const artist = song.singer || '';
    const image = /^(https:|\/theme\/)/.test(song.image || '') ? song.image : '';
    let url = this.url('/');
    this.warmIcons();
    this.preparing.set(true);
    try {
      const tracks = this.toTracks([song]);
      if (tracks.length && !this.account.locked()) {
        const source = `song:${tracks[0].videoId}`.replace(/[^A-Za-z0-9_:.\-]/g, '_').slice(0, 96);
        url = this.url((await this.snapshotLink({ source, title, image, tracks })).path);
      }
    } catch {
      // not logged in / offline: the name + the website
    } finally {
      this.preparing.set(false);
    }
    return this.open({ url, title, subtitle: artist, image: song.image, text: artist ? `${title} – ${artist}` : title, heading: 'Share song' });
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
