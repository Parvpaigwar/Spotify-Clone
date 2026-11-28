// YOUTUBE lyrics on the device (port of backend/providers/lyrics/youtube_captions.py + domain/lrc.py plain_lyrics):
// the video's own (non auto-generated) captions as LINE_SYNCED if it has real ones, else YouTube Music's Lyrics tab
// (`next` -> MPLY… browse id -> plain text) as UNSYNCED. Captions come from the /player answer (the backend gets
// them through yt-dlp); timedtext may refuse requests without a PO token, then the Lyrics tab is used.
import { recipe } from './clients';
import { deviceFetch } from './http';
import { InnerTube } from './innertube';
import { parseLyricsTab, parseNext } from './parsers';
import { AudioResolver } from './player';

export interface DeviceLyricsLine { startMs: number; endMs: number | null; text: string; words: { startMs: number; text: string }[] }
export interface DeviceLyrics { provider: string; syncType: 'RICH_SYNCED' | 'LINE_SYNCED' | 'UNSYNCED'; providerId: string | null; lines: DeviceLyricsLine[] }

const PROVIDER = 'YOUTUBE';

/** Python str.splitlines() */
const splitLines = (text: string): string[] => {
  const parts = text.split(/\r\n|[\n\r\v\f\x1c-\x1e\x85\u2028\u2029]/);
  if (parts.length && parts[parts.length - 1] === '' && text.length) parts.pop();
  return text ? parts : [];
};

export function plainLyrics(text: string, provider = PROVIDER): DeviceLyrics | null {
  const rows = splitLines(text || '').map((t) => t.replace(/\s+$/, ''));
  if (!rows.some(Boolean)) return null;
  return { provider, syncType: 'UNSYNCED', providerId: null, lines: rows.map((t) => ({ startMs: 0, endMs: null, text: t, words: [] })) };
}

/** json3 caption events -> lines (only events with text and a start). */
export function captionLines(events: any[]): DeviceLyricsLine[] {
  const lines: DeviceLyricsLine[] = [];
  for (const e of events || []) {
    const text = (e?.segs || []).map((s: any) => s?.utf8 || '').join('').replace(/\n/g, ' ').trim();
    if (text && 'tStartMs' in e) {
      const start = Math.trunc(Number(e.tStartMs));
      lines.push({ startMs: start, endMs: start + Math.trunc(Number(e.dDurationMs || 0)) || null, text, words: [] });
    }
  }
  return lines;
}

/** Caption track like the backend's (yt-dlp `subtitles` = uploaded captions, no auto-generated): language, else any. */
export function pickCaptionTrack(tracks: any[], language = 'en'): any | null {
  const real = (tracks || []).filter((t) => t?.baseUrl && t.kind !== 'asr');
  return real.find((t) => t.languageCode === language) || real.find((t) => String(t.languageCode || '').startsWith(language)) || real[0] || null;
}

export class DeviceLyricsProvider {
  constructor(readonly it: InnerTube, readonly audio: AudioResolver) {}

  async captions(videoId: string): Promise<any[] | null> {
    try {
      const data = await this.audio.playerResponse(videoId);
      const track = pickCaptionTrack(data?.captions?.playerCaptionsTracklistRenderer?.captionTracks);
      if (!track) return null;
      const url = new URL(track.baseUrl, 'https://www.youtube.com');
      url.searchParams.set('fmt', 'json3');
      const res = await deviceFetch(url.toString(), { headers: { 'User-Agent': recipe().player.userAgent }, timeoutMs: recipe().requestTimeoutMs });
      if (res.status !== 200) return null;
      const text = await res.text();
      return text ? JSON.parse(text)?.events || null : null;
    } catch {
      return null;
    }
  }

  async find(videoId: string): Promise<DeviceLyrics | null> {
    if (!videoId || videoId.includes(':')) return null;
    const events = await this.captions(videoId);
    if (events) {
      const lines = captionLines(events);
      if (lines.length >= 4) return { provider: PROVIDER, syncType: 'LINE_SYNCED', providerId: `cc:${videoId}`, lines };
    }
    const tab = parseNext(await this.it.next(videoId)).lyricsBrowseId;
    if (!tab) return null;
    const lyr = plainLyrics(parseLyricsTab(await this.it.browse(tab)) || '');
    if (lyr) lyr.providerId = tab;
    return lyr;
  }
}
