// Bone Blend (Marrow's take on a shared "blend" playlist): the listener's Blends for the sidebar, the API calls,
// and the cover made from the members' pictures. Server side: backend/services/blend_service.py (how the songs and
// the taste match are picked is documented there and in backend/README.md).
import { Injectable, effect, inject, signal, untracked } from '@angular/core';
import { AccountService } from '../../core/account.service';
import { YtMusicApi, YtTrack } from '../../core/ytmusic';

export interface BlendMember { id?: number; username: string; displayName: string; avatar: string | null; match?: number | null }
export interface BlendTrack extends YtTrack { from: number[] }
export interface BlendSummary { id: number; title: string; count: number; members: BlendMember[] }
export interface BlendData extends BlendSummary {
  inviteToken: string;
  invitePath: string;
  createdBy: number | null;
  builtOn: string | null;
  maxMembers: number;
  match: { group: number | null; pair: number | null };
  tracks: BlendTrack[];
  connecting: BlendTrack[];
}
export interface BlendInvite { title: string; members: BlendMember[]; memberCount: number; maxMembers: number; full: boolean; joined: boolean; id: number | null }

const COLORS = ['#7c4dff', '#e0457b', '#2bb3a3', '#f2a541', '#4f8cff', '#b45cff', '#ff6f4d', '#5fbf4a', '#d94dff', '#3fc1e0'];
export const memberColor = (m: { username: string }) => COLORS[[...m.username].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % COLORS.length];
export const initialOf = (m: { displayName?: string; username: string }) => (m.displayName || m.username || '?').trim().charAt(0).toUpperCase();

@Injectable({ providedIn: 'root' })
export class BlendService {
  private readonly api = inject(YtMusicApi);
  private readonly account = inject(AccountService);

  /** The listener's Blends (sidebar), newest first. */
  readonly blends = signal<BlendSummary[]>([]);
  /** Composed covers by members key (see cover()). */
  readonly covers = signal<Record<string, string>>({});

  constructor() {
    // per user: reload after login / logout
    effect(() => {
      this.account.changes();
      this.account.user();
      this.account.reconnects(); // back online
      untracked(() => this.refresh());
    });
  }

  refresh(): void {
    if (!this.account.user()) return this.blends.set([]);
    this.api.get<{ blends: BlendSummary[] }>('blends').then(
      ({ blends }) => {
        this.blends.set(blends);
        blends.forEach((b) => this.cover(b.members));
      },
      () => {},
    );
  }

  list = () => this.api.get<{ blends: BlendSummary[] }>('blends');
  get = (id: number, refresh = false) => this.api.get<BlendData>(`blends/${id}`, { refresh: refresh ? 1 : undefined });
  create = (title = '') => this.api.send<BlendData>('POST', 'blends', title ? { title } : {});
  rename = (id: number, title: string) => this.api.send<BlendData>('PATCH', `blends/${id}`, { title });
  leave = (id: number) => this.api.send<{ deleted: boolean }>('POST', `blends/${id}/leave`);
  invite = (token: string) => this.api.get<BlendInvite>(`blends/invite/${encodeURIComponent(token)}`);
  join = (token: string) => this.api.send<BlendData>('POST', `blends/invite/${encodeURIComponent(token)}/join`);

  /** Keep the sidebar's copy in step with a Blend page's answer. */
  remember(b: BlendSummary | BlendData): void {
    const summary: BlendSummary = { id: b.id, title: b.title, count: b.count, members: b.members };
    this.blends.update((list) => (list.some((x) => x.id === b.id) ? list.map((x) => (x.id === b.id ? summary : x)) : [summary, ...list]));
    this.cover(b.members);
  }

  forget(id: number): void {
    this.blends.update((list) => list.filter((x) => x.id !== id));
  }

  static key = (members: BlendMember[]) => members.slice(0, 4).map((m) => `${m.username}:${(m.avatar || '').length}:${(m.avatar || '').slice(-24)}`).join('|');

  /** The cover for these members: their pictures (or initials) in a split circle on the bone-purple ground, drawn
   *  once on a canvas and kept as a data URL (works as <img src> everywhere: sidebar, page, story). */
  cover(members: BlendMember[]): string {
    const key = BlendService.key(members);
    const done = this.covers()[key];
    if (done) return done;
    if (!this.pending.has(key)) {
      this.pending.add(key);
      drawCover(members).then((url) => this.covers.update((c) => ({ ...c, [key]: url }))).catch(() => {});
    }
    return '/theme/pins/vinyl-hands.webp';
  }
  private readonly pending = new Set<string>();
}

const loadImage = (src: string) =>
  new Promise<HTMLImageElement | null>((done) => {
    if (!src) return done(null);
    const img = new Image();
    if (/^https?:/.test(src)) img.crossOrigin = 'anonymous';
    img.onload = () => done(img);
    img.onerror = () => done(null);
    img.src = src;
  });

/** Square cover (320 px): up to 4 members as wedges of one circle, a thin bone ring, "BLEND" under it. */
export async function drawCover(members: BlendMember[], size = 320): Promise<string> {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d')!;
  const bg = g.createLinearGradient(0, 0, size, size);
  bg.addColorStop(0, '#2a1446');
  bg.addColorStop(1, '#120a1f');
  g.fillStyle = bg;
  g.fillRect(0, 0, size, size);
  const shown = members.slice(0, 4);
  const imgs = await Promise.all(shown.map((m) => loadImage(m.avatar || '')));
  const cx = size / 2;
  const cy = size * 0.44;
  const r = size * 0.33;
  const n = Math.max(1, shown.length);
  shown.forEach((m, i) => {
    const a0 = -Math.PI / 2 + (i * 2 * Math.PI) / n;
    const a1 = a0 + (2 * Math.PI) / n;
    g.save();
    g.beginPath();
    if (n > 1) g.moveTo(cx, cy);
    g.arc(cx, cy, r, a0, a1);
    g.closePath();
    g.clip();
    const img = imgs[i];
    if (img) {
      const s = Math.max((2 * r) / img.width, (2 * r) / img.height);
      // each wedge shows the middle of its own picture, shifted toward the wedge
      const mid = (a0 + a1) / 2;
      const shift = n > 1 ? r * 0.35 : 0;
      const w = img.width * s;
      const h = img.height * s;
      g.drawImage(img, cx - w / 2 + Math.cos(mid) * shift, cy - h / 2 + Math.sin(mid) * shift, w, h);
    } else {
      g.fillStyle = memberColor(m);
      g.fillRect(0, 0, size, size);
      const mid = (a0 + a1) / 2;
      const d = n > 1 ? r * 0.5 : 0;
      g.fillStyle = '#f5ecdc';
      g.font = `700 ${Math.round(r * (n > 2 ? 0.55 : 0.7))}px Inter, system-ui, sans-serif`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText(initialOf(m), cx + Math.cos(mid) * d, cy + Math.sin(mid) * d);
    }
    g.restore();
  });
  // wedge seams + ring
  g.strokeStyle = '#f5ecdc';
  g.lineWidth = size * 0.012;
  if (n > 1) {
    for (let i = 0; i < n; i++) {
      const a = -Math.PI / 2 + (i * 2 * Math.PI) / n;
      g.beginPath();
      g.moveTo(cx, cy);
      g.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
      g.stroke();
    }
  }
  g.beginPath();
  g.arc(cx, cy, r, 0, Math.PI * 2);
  g.lineWidth = size * 0.02;
  g.stroke();
  g.fillStyle = '#f5ecdc';
  g.font = `800 ${Math.round(size * 0.085)}px Inter, system-ui, sans-serif`;
  g.textAlign = 'center';
  g.textBaseline = 'alphabetic';
  g.fillText('BONE BLEND', cx, size * 0.93);
  try {
    return c.toDataURL('image/webp', 0.85);
  } catch {
    return '/theme/pins/vinyl-hands.webp'; // a tainted canvas (a picture without CORS)
  }
}
