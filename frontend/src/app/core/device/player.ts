// Audio URL resolution on the device: POST www.youtube.com/youtubei/v1/player with the recipe's player clients in
// order (VISIONOS, then IOS_PRODUCER, ...: see clients.ts / marrow-recipe.json), whose adaptiveFormats carry direct
// googlevideo URLs (no signature / n-challenge to solve). A client that answers LOGIN_REQUIRED / no direct URL /
// an HTTP error, or whose URL googlevideo refuses while playing (reportPlaybackFailure), counts as failed in
// health.ts (circuit breaker) and the next client is tried. Replaces the backend's
// yt-dlp tiers (backend/providers/youtube/streams.py). googlevideo URLs are bound to the IP *and address family*
// of the /player request, so the <audio> element must fetch them over the same network path.
import { ClientRecipe, recipe } from './clients';
import { recordFailure, recordSuccess, logEvent, orderClients, now } from './health';
import { DeviceError } from './http';
import { InnerTube } from './innertube';

// ---------- common/itags.py ----------
export const QUALITY: Record<string, number[]> = {
  // AAC (140) comes before Opus at "normal" because Safari / iOS WebViews can't decode WebM/Opus.
  low: [139, 249, 250, 140],
  normal: [140, 251, 250, 249, 139],
  high: [774, 141, 251, 140],
};
export const TWINS: Record<number, number> = { 774: 141, 141: 774 };
export const preference = (quality?: string | null): number[] => QUALITY[(quality || 'normal').toLowerCase()] || QUALITY['normal'];

export interface AudioStream {
  videoId: string;
  itag: number;
  mimeType: string;
  bitrate: number | null;
  sampleRate: number | null;
  contentLength: number | null;
  loudnessDb: number | null;
  approxDurationMs: number | null;
  /** real googlevideo URL (bound to this device's IP) */
  url: string;
  /** unix ms after which the URL must be resolved again */
  expiresAt: number;
  source: string;
}

const SAFETY_MS = 5 * 60 * 1000;
const RESPONSE_TTL_MS = 5 * 60 * 60 * 1000; // when a URL carries no expire=

/** Audio-only formats with a direct URL; preferred itag first (then its 256 kbps twin), else the best bitrate.
 * Multi-language audio: the default track first; DRC variants last. */
export function pickFormat(formats: any[], preferred: number[]): any | null {
  const audio = (formats || []).filter((f) => String(f?.mimeType || '').startsWith('audio/') && f.url && Number.isInteger(f.itag));
  if (!audio.length) return null;
  const langRank = (f: any) => (!f.audioTrack || f.audioTrack.audioIsDefault ? 0 : /original/i.test(f.audioTrack.displayName || '') ? 1 : 2);
  const isDrc = (f: any) => (f.isDrc || (f.xtags || '').includes('drc') ? 1 : 0);
  const sorted = [...audio].sort((a, b) => langRank(a) - langRank(b) || isDrc(a) - isDrc(b));
  const byItag = new Map<number, any>();
  for (const f of sorted) if (!byItag.has(f.itag)) byItag.set(f.itag, f);
  const order = [...preferred];
  for (const itag of preferred) {
    const twin = TWINS[itag];
    if (twin && !order.includes(twin)) order.splice(order.indexOf(itag) + 1, 0, twin);
  }
  for (const itag of order) if (byItag.has(itag)) return byItag.get(itag);
  return [...byItag.values()].reduce((a, b) => ((b.averageBitrate || b.bitrate || 0) > (a.averageBitrate || a.bitrate || 0) ? b : a));
}

export function expiresAt(url: string): number {
  const m = /[?&]expire=(\d+)/.exec(url);
  return m ? Number(m[1]) * 1000 - SAFETY_MS : Date.now() + RESPONSE_TTL_MS - SAFETY_MS;
}

/** playabilityStatus -> DeviceError (BLOCKED / UNAVAILABLE / LIVE), or null when playable. */
export function playabilityError(data: any): DeviceError | null {
  const ps = data?.playabilityStatus || {};
  const status: string = ps.status || 'ERROR';
  const reason: string = ps.reason || ps.messages?.[0] || '';
  const vd = data?.videoDetails || {};
  if (vd.isLive || vd.isUpcoming || ps.liveStreamability) return new DeviceError('LIVE', 'Live streams are not supported', 422);
  if (status === 'OK') return null;
  if (status === 'LOGIN_REQUIRED') {
    if (/private/i.test(reason)) return new DeviceError('UNAVAILABLE', reason || 'This video is private', 404);
    return new DeviceError('BLOCKED', reason || 'YouTube asked for a sign-in / bot check', 503);
  }
  if (status === 'AGE_CHECK_REQUIRED' || status === 'CONTENT_CHECK_REQUIRED') {
    return new DeviceError('UNAVAILABLE', reason || 'Age-restricted video: needs a signed-in account', 403);
  }
  return new DeviceError('UNAVAILABLE', reason || `This video is unavailable (${status})`, 404); // UNPLAYABLE / ERROR
}

const clientName = (c: ClientRecipe): string => c.context['clientName'] || 'UNKNOWN';
/** After googlevideo refused a client's URL for a video, that client is skipped for the video this long. */
const SKIP_FOR_VIDEO_MS = 30 * 60 * 1000;

/** The recipe's player clients, healthiest first (health.ts). */
export function playerClients(): ClientRecipe[] {
  const r = recipe();
  const list = r.playerClients?.length ? r.playerClients : [r.player];
  return orderClients(list, clientName);
}

export class AudioResolver {
  private responses = new Map<string, { until: number; data: any; client: string }>();
  private pending = new Map<string, Promise<any>>();
  /** videoId -> client name -> skip until (the client's URL failed to play for this video) */
  private skip = new Map<string, Map<string, number>>();

  constructor(readonly it: InnerTube) {}

  /** The /player answer for a video: cached until its URLs expire, one request per video at a time. */
  playerResponse(videoId: string): Promise<any> {
    const hit = this.responses.get(videoId);
    if (hit && hit.until > Date.now()) return Promise.resolve(hit.data);
    let p = this.pending.get(videoId);
    if (!p) {
      p = this.fetchPlayable(videoId).then(({ data, client }) => {
        const first = (data?.streamingData?.adaptiveFormats || []).find((f: any) => f.url);
        this.responses.set(videoId, { until: first ? expiresAt(first.url) : Date.now() + 60_000, data, client });
        if (this.responses.size > 200) this.responses.delete(this.responses.keys().next().value!);
        return data;
      }).finally(() => this.pending.delete(videoId));
      this.pending.set(videoId, p);
    }
    return p;
  }

  /** Which client produced the cached answer for a video (null when nothing is cached). */
  clientFor(videoId: string): string | null {
    return this.responses.get(videoId)?.client ?? null;
  }

  /**
   * Try the player clients in order until one gives a playable answer with direct audio URLs.
   * Client problems (LOGIN_REQUIRED / bot check, no direct URL, HTTP 4xx/5xx, timeout) → next client.
   * Video problems (live, private) → stop at once. When every client says UNAVAILABLE the video itself is the
   * problem, so no client is blamed for it. OFFLINE / aborted → stop, nobody is blamed.
   */
  private async fetchPlayable(videoId: string): Promise<{ data: any; client: string }> {
    const disabled = recipe().playbackDisabled;
    if (disabled) throw new DeviceError('DISABLED', disabled, 503);
    const skipped = this.skip.get(videoId);
    let clients = playerClients().filter((c) => !((skipped?.get(clientName(c)) ?? 0) > now()));
    if (!clients.length) {
      this.skip.delete(videoId); // every client failed for this video: start over
      clients = playerClients();
    }
    const failures: { name: string; err: DeviceError; videoProblem: boolean }[] = [];
    for (const c of clients) {
      const name = clientName(c);
      let data: any;
      try {
        data = await this.it.player(videoId, c);
      } catch (e: any) {
        if (e?.name === 'AbortError' || e?.code === 'OFFLINE') throw e;
        const err = e instanceof DeviceError ? e : new DeviceError('UPSTREAM', e?.message || String(e), 502);
        failures.push({ name, err, videoProblem: false });
        continue;
      }
      const err = playabilityError(data);
      if (err?.code === 'LIVE') throw err;
      if (err && /private/i.test(err.message) && err.code === 'UNAVAILABLE') throw err;
      if (err) {
        // LOGIN_REQUIRED (bot check) is the client's problem; UNPLAYABLE may be either ("not available with this client")
        failures.push({ name, err, videoProblem: err.code === 'UNAVAILABLE' });
        continue;
      }
      if (!pickFormat(data?.streamingData?.adaptiveFormats || [], preference('normal'))) {
        failures.push({ name, err: new DeviceError('UNAVAILABLE', 'no direct audio URL', 502), videoProblem: false });
        continue;
      }
      for (const f of failures) recordFailure(f.name, f.err.code, 'resolve', f.err.message);
      recordSuccess(name);
      return { data, client: name };
    }
    // nothing worked
    if (failures.length && failures.every((f) => f.videoProblem)) {
      logEvent({ kind: 'resolve', code: 'VIDEO_UNAVAILABLE', note: `${failures.length} clients said unavailable` });
      throw failures[0].err;
    }
    for (const f of failures) if (!f.videoProblem) recordFailure(f.name, f.err.code, 'resolve', f.err.message);
    const last = failures.find((f) => !f.videoProblem) ?? failures[failures.length - 1];
    throw last?.err ?? new DeviceError('UNAVAILABLE', `No playable audio for ${videoId}`, 502);
  }

  async resolve(videoId: string, quality: string = 'normal'): Promise<AudioStream> {
    if (!/^[A-Za-z0-9_-]{11}$/.test(videoId)) throw new DeviceError('BAD_REQUEST', `Not a YouTube video id: ${videoId}`, 400);
    const data = await this.playerResponse(videoId);
    const f = pickFormat(data?.streamingData?.adaptiveFormats || [], preference(quality));
    if (!f) {
      this.invalidate(videoId);
      throw new DeviceError('UNAVAILABLE', `No playable audio for ${videoId}`, 502);
    }
    return {
      videoId,
      itag: f.itag,
      mimeType: f.mimeType,
      bitrate: f.averageBitrate || f.bitrate || null,
      sampleRate: f.audioSampleRate ? Number(f.audioSampleRate) : null,
      contentLength: f.contentLength ? Number(f.contentLength) : null,
      loudnessDb: typeof f.loudnessDb === 'number' ? f.loudnessDb : null,
      approxDurationMs: f.approxDurationMs ? Number(f.approxDurationMs) : null,
      url: f.url,
      expiresAt: expiresAt(f.url),
      source: `device:${this.clientFor(videoId) ?? clientName(recipe().player)}`,
    };
  }

  /** Forget a video's URLs (they will be resolved again on the next call). */
  invalidate(videoId: string): void {
    this.responses.delete(videoId);
  }

  /**
   * The <audio> element could not play the URL (googlevideo 403 etc.): blame the client that made it, skip that
   * client for this video, and forget the URL, so the retry goes to the next client.
   */
  reportPlaybackFailure(videoId: string, code = 'PLAY_FAILED'): void {
    const client = this.clientFor(videoId);
    this.invalidate(videoId);
    if (!client) return;
    recordFailure(client, code, 'play');
    const m = this.skip.get(videoId) ?? new Map<string, number>();
    m.set(client, now() + SKIP_FOR_VIDEO_MS);
    this.skip.set(videoId, m);
    if (this.skip.size > 200) this.skip.delete(this.skip.keys().next().value!);
  }
}
