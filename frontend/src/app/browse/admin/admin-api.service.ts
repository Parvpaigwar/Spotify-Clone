// The admin panel's server calls (/api/v1/admin/..., staff only: everyone else gets 403) and the shared bits of
// the admin pages (period names, time / duration formatting, the 30-day bar chart maths). Same in Web and App mode:
// it only reads Marrow's own server.
import { Injectable, inject, signal } from '@angular/core';
import { YtMusicApi } from '../../core/ytmusic';

export type Period = 'today' | '7d' | '30d' | 'all';
export const PERIODS: { id: Period; label: string }[] = [
  { id: 'today', label: 'Today' }, { id: '7d', label: '7 days' }, { id: '30d', label: '30 days' }, { id: 'all', label: 'All time' },
];
export type AdminTab = 'overview' | 'listeners' | 'activity' | 'songs' | 'reports';
export const TABS: { id: AdminTab; label: string; icon: string }[] = [
  { id: 'overview', label: 'Overview', icon: 'fa-solid fa-chart-simple' },
  { id: 'listeners', label: 'Listeners', icon: 'fa-solid fa-user-group' },
  { id: 'activity', label: 'Activity', icon: 'fa-solid fa-bolt' },
  { id: 'songs', label: 'Songs', icon: 'fa-solid fa-music' },
  { id: 'reports', label: 'Reports', icon: 'fa-solid fa-bug' },
];

export interface Page<T> { results: T[]; page: number; size: number; total: number; pages: number; [k: string]: any }
export interface DayCount { date: string; count: number }

const tz = () => new Date().getTimezoneOffset();

@Injectable({ providedIn: 'root' })
export class AdminApiService {
  private readonly api = inject(YtMusicApi);

  /** Reports nobody has opened yet (badge on the Profile page's Admin row and the Reports tab). */
  readonly newReports = signal(0);

  overview = (period: Period) => this.api.get<any>('admin/overview', { tz: tz(), period });
  users = (p: { q?: string; sort?: string; dir?: string; filter?: string; page?: number; size?: number }) =>
    this.api.get<Page<any>>('admin/users', p);
  user = (id: number | string) => this.api.get<any>(`admin/users/${id}`, { tz: tz() });
  userSection = (id: number | string, section: 'history' | 'searches' | 'likes', page = 1, size = 30) =>
    this.api.get<Page<any>>(`admin/users/${id}/${section}`, { page, size });
  activity = (p: { kind?: string; user?: number | string; page?: number; size?: number }) =>
    this.api.get<{ results: any[]; page: number; hasMore: boolean }>('admin/activity', p);
  songs = (p: { period?: Period; q?: string; sort?: string; page?: number; size?: number }) =>
    this.api.get<Page<any>>('admin/songs', { tz: tz(), ...p });
  song = (videoId: string, period: Period = 'all') => this.api.get<any>(`admin/songs/${encodeURIComponent(videoId)}`, { tz: tz(), period });
  metric = (key: string, period: Period, page = 1) => this.api.get<Page<any>>(`admin/metric/${key}`, { tz: tz(), period, page });
  reports = (p: { status?: string; kind?: string; user?: number | string; q?: string; page?: number }) =>
    this.api.get<Page<any>>('admin/reports', p);
  report = (id: number | string) => this.api.get<any>(`admin/reports/${id}`);
  updateReport = (id: number | string, body: { status?: string; reply?: string }) => this.api.send<any>('PATCH', `admin/reports/${id}`, body);

  async refreshBadge(): Promise<void> {
    try {
      this.newReports.set((await this.api.get<{ newReports: number }>('admin/badge')).newReports || 0);
    } catch {
      /* not an admin / offline: no badge */
    }
  }
}

// ---------- formatting shared by the admin pages ----------
export function ago(iso: string | null | undefined): string {
  if (!iso) return 'never';
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (s < 90) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  if (s < 86400 * 60) return `${Math.round(s / 86400)} d ago`;
  return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}
export const when = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—';
export const secs = (s: number | null | undefined) => {
  s = Math.round(s || 0);
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min${s % 60 ? ` ${s % 60} s` : ''}`;
  return `${Math.floor(m / 60)} h ${m % 60} min`;
};
export const mins = (m: number | null | undefined) => {
  m = Math.round(m || 0);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
};
export const dayLabel = (iso: string) => new Date(iso + 'T00:00:00').toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
export const errorText = (e: any) =>
  e?.status === 403 ? 'Only Marrow admins can open this.' : e?.status === 404 ? 'Not found.'
    : e?.code === 'OFFLINE' ? "Marrow's server isn't answering." : "Couldn't load this.";

/** Bars of a 30-day series for a 300×110 SVG (rounded tops, square base on the baseline). */
export function bars(series: DayCount[]) {
  const max = Math.max(1, ...series.map((p) => p.count));
  const step = 300 / Math.max(1, series.length);
  const w = Math.max(2, step - 2);
  return {
    max: Math.max(0, ...series.map((p) => p.count)),
    total: series.reduce((s, p) => s + p.count, 0),
    first: series.length ? dayLabel(series[0].date) : '',
    bars: series.map((p, i) => {
      const h = p.count ? Math.max(3, (p.count / max) * 90) : 0;
      const x = i * step + 1;
      const r = Math.min(2, w / 2, h);
      const y = 96 - h;
      const d = `M${x},96 V${y + r} Q${x},${y} ${x + r},${y} H${x + w - r} Q${x + w},${y} ${x + w},${y + r} V96 Z`;
      return { date: p.date, count: p.count, x, w, h, d, label: dayLabel(p.date) };
    }),
  };
}
