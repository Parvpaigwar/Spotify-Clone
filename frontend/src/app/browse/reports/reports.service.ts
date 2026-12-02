// "Report a bug / Suggest something" (every logged-in listener; Profile → More) and "My reports" (status + the
// admins' reply). The form state lives here so it survives the page being re-created (e.g. "Attach this screen"
// steps Back to the page the listener came from, grabs it, and returns).
// Server: POST reports (multipart: kind, title, body, context JSON, images ≤ 3), GET reports, GET reports/<id>
// (backend/services/report_service.py; screenshots go to Cloudinary or, without keys, into the database).
import { Injectable, inject, signal } from '@angular/core';
import { Capacitor } from '@capacitor/core';
import { environment } from '../../../environments/environment';
import { MODE } from '../../core/mode';
import { StorageService } from '../../core/storage.service';
import { UiStateService } from '../../core/ui-state.service';
import { API, ApiError, YtMusicApi, authToken } from '../../core/ytmusic';
import { ViewService } from '../view.service';

export type ReportKind = 'bug' | 'suggestion' | 'other';
export interface Shot { blob: Blob; url: string; width: number; height: number }

export const MAX_SHOTS = 3;
const MAX_SIDE = 1600; // px: screenshots are shrunk before upload (≤ 5 MB on the server, usually ~200-400 KB)

@Injectable({ providedIn: 'root' })
export class ReportsService {
  private readonly api = inject(YtMusicApi);
  private readonly views = inject(ViewService);
  private readonly storage = inject(StorageService);
  private readonly ui = inject(UiStateService);

  // the form
  readonly kind = signal<ReportKind>('bug');
  readonly title = signal('');
  readonly body = signal('');
  readonly shots = signal<Shot[]>([]);
  /** The page the listener was on when they opened the form (part of the context). */
  private fromPage = 'home';

  /** Replies the listener has not opened yet (dot on the Profile page's "My reports" row). */
  readonly unreadReplies = signal(0);

  /** Website only: "Attach this screen" (the browser asks which tab / screen to share, one frame is kept). */
  readonly canCapture = !Capacitor.isNativePlatform() && typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getDisplayMedia;

  open(kind?: ReportKind): void {
    const cur = this.views.current();
    if (!(cur?.kind === 'reports')) this.fromPage = cur ? `${cur.kind}${cur.id != null ? ':' + String(cur.id).slice(0, 40) : ''}` : 'home';
    if (kind) this.kind.set(kind);
    this.views.open({ kind: 'reports', id: 'new' });
  }
  openMine(): void {
    this.views.open({ kind: 'reports' });
  }

  /** What is sent along automatically (shown to the listener before sending). */
  context(): Record<string, string | number | boolean> {
    const history = this.storage.getPlaysongData();
    const songId = history.length ? String(history[history.length - 1]) : '';
    const ctx: Record<string, any> = {
      appVersion: environment.appVersion,
      mode: MODE === 'app' ? 'app' : 'web',
      platform: Capacitor.getPlatform(),
      screen: `${screen.width}×${screen.height}`,
      viewport: `${innerWidth}×${innerHeight}`,
      pixelRatio: Math.round((devicePixelRatio || 1) * 100) / 100,
      page: this.fromPage,
      songId,
      songTitle: this.ui.barSong()?.name || '',
      language: navigator.language,
      online: navigator.onLine,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || '',
      userAgent: navigator.userAgent,
    };
    for (const k of Object.keys(ctx)) if (ctx[k] === '' || ctx[k] == null) delete ctx[k];
    return ctx;
  }

  async addFiles(files: FileList | File[]): Promise<string | null> {
    const list = [...files].filter((f) => /^image\//.test(f.type));
    if (!list.length) return 'Pick a picture (JPEG, PNG or WebP).';
    for (const f of list) {
      if (this.shots().length >= MAX_SHOTS) return `At most ${MAX_SHOTS} screenshots.`;
      try {
        this.shots.update((s) => [...s, null as any]); // keep the slot while shrinking
        const shot = await shrink(f);
        this.shots.update((s) => [...s.filter(Boolean), shot]);
      } catch {
        this.shots.update((s) => s.filter(Boolean));
        return "That picture couldn't be read.";
      }
    }
    return null;
  }

  removeShot(i: number): void {
    const s = this.shots();
    URL.revokeObjectURL(s[i]?.url);
    this.shots.set(s.filter((_, j) => j !== i));
  }

  /** "Attach this screen": the browser's share picker (this tab is preferred); the form steps out of the way while
   *  one frame is taken from the page the listener came from, then comes back. */
  async capture(): Promise<string | null> {
    if (!this.canCapture || this.shots().length >= MAX_SHOTS) return null;
    let stream: MediaStream | null = null;
    let stepped = false;
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false, preferCurrentTab: true } as any);
      const video = document.createElement('video');
      video.muted = true;
      video.srcObject = stream;
      await video.play();
      if (this.views.canBack()) {
        this.views.back();
        stepped = true;
      }
      await new Promise((r) => setTimeout(r, 700)); // the previous page paints
      const canvas = document.createElement('canvas');
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      canvas.getContext('2d')!.drawImage(video, 0, 0);
      const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/png'));
      if (!blob) return "Couldn't take the picture.";
      this.shots.update((s) => [...s, null as any]);
      const shot = await shrink(blob);
      this.shots.update((s) => [...s.filter(Boolean), shot]);
      return null;
    } catch (e: any) {
      this.shots.update((s) => s.filter(Boolean));
      return e?.name === 'NotAllowedError' ? null : "Couldn't capture the screen; pick a screenshot instead.";
    } finally {
      stream?.getTracks().forEach((t) => t.stop());
      if (stepped) this.views.forward();
    }
  }

  reset(): void {
    this.shots().forEach((s) => s && URL.revokeObjectURL(s.url));
    this.shots.set([]);
    this.title.set('');
    this.body.set('');
    this.kind.set('bug');
  }

  async submit(): Promise<any> {
    const form = new FormData();
    form.set('kind', this.kind());
    form.set('title', this.title().trim());
    form.set('body', this.body().trim());
    form.set('context', JSON.stringify(this.context()));
    this.shots().filter(Boolean).forEach((s, i) => form.append('images', s.blob, `screenshot-${i + 1}.${s.blob.type === 'image/png' ? 'png' : 'jpg'}`));
    const token = authToken.get();
    let res: Response;
    try {
      res = await fetch(`${API}/reports`, { method: 'POST', body: form, headers: token ? { Authorization: `Token ${token}` } : {} });
    } catch {
      throw new ApiError('OFFLINE', "Marrow's server isn't reachable. Try again in a moment.");
    }
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new ApiError(data?.error?.code || 'HTTP', data?.error?.message || `Server error ${res.status}`, res.status);
    this.reset();
    return data;
  }

  async mine(): Promise<any[]> {
    const d = await this.api.get<{ reports: any[]; unreadReplies: number }>('reports');
    this.unreadReplies.set(d.unreadReplies || 0);
    return d.reports;
  }
  detail = (id: number | string) => this.api.get<any>(`reports/${id}`);

  async refreshUnread(): Promise<void> {
    try {
      await this.mine();
    } catch {
      this.unreadReplies.set(0);
    }
  }
}

/** A picture → a JPEG of at most MAX_SIDE px on its longest side. */
async function shrink(file: Blob): Promise<Shot> {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
  const w = Math.max(1, Math.round(bmp.width * scale));
  const h = Math.max(1, Math.round(bmp.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const g = canvas.getContext('2d')!;
  g.fillStyle = '#000';
  g.fillRect(0, 0, w, h);
  g.drawImage(bmp, 0, 0, w, h);
  bmp.close?.();
  let blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', 0.86));
  if (!blob) throw new Error('encode');
  if (blob.size > 4.5 * 1024 * 1024) blob = (await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', 0.6))) || blob;
  return { blob, url: URL.createObjectURL(blob), width: w, height: h };
}
