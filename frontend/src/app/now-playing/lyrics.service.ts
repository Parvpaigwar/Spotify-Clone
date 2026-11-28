import { DOCUMENT, Injectable, NgZone, inject } from '@angular/core';
import { PlayerService } from '../playback/player.service';
import { YtMusicApi, YtSettings, LyricsData, backendKey } from '../core/ytmusic';

// Lyrics in the Now Playing panel, from Marrow's backend: the SimpMusic fallback chain
// (SimpMusic Lyrics DB → LRCLIB → BetterLyrics, or YouTube captions / YouTube Music's lyrics tab; §9 of the design doc),
// matched to the recording that plays (title words, artist, length ±3 s). The answer's `trace` says which provider
// answered; it goes to the console ([lyrics] …) and the research data, not on screen.
// One renderer for both Now Playing sizes: the side panel and the full view show the same #lyricsBody (CSS only).
// Synced lyrics follow the song every animation frame: the current line fills up karaoke-style (word by word when the
// provider has word timings) and stays in the middle, seeking re-syncs at once, clicking a line jumps there.
// Without timings (or for 30s previews) the plain lyrics are shown.
// (Port of lyrics.js. #lyricsBody / #lyricsPuller are rendered by NowPanelComponent, which calls
// attach(); the lyrics DOM inside #lyricsBody is built here imperatively, exactly as before.)

interface Version {
  synced: { t: number; text: string; words?: { t: number; text: string }[] }[] | null;
  plain: string | null;
  instrumental?: boolean;
  duration?: number;
  provider?: string;
}

const PROVIDER_NAMES: Record<string, string> = {
  SIMPMUSIC: 'SimpMusic', LRCLIB: 'LRCLIB', BETTER_LYRICS: 'BetterLyrics', YOUTUBE: 'the song page', OFFLINE: 'saved', SPOTIFY: 'Spotify',
};

// Backend lyrics → the Version shape the renderer always used
const toVersion = (l: LyricsData, duration: number): Version => ({
  synced:
    l.syncType === 'UNSYNCED'
      ? null
      : l.lines.map((line) => ({
          t: line.startMs / 1000,
          text: line.text === '♫' ? '' : line.text,
          words: line.words?.length ? line.words.map((w) => ({ t: w.startMs / 1000, text: w.text })) : undefined,
        })),
  plain: l.lines.map((line) => line.text).join('\n'),
  duration,
  provider: l.provider,
});

// Timings only fit if the lyrics were made for a recording of the same length as the one playing
const MAX_DIFF = 3; // seconds

@Injectable({ providedIn: 'root' })
export class LyricsService {
  private readonly player = inject(PlayerService);
  private readonly document = inject(DOCUMENT);
  private readonly zone = inject(NgZone);

  private readonly api = inject(YtMusicApi);
  private readonly settings = inject(YtSettings);

  private body: HTMLElement | null = null; // #lyricsBody
  private puller: HTMLElement | null = null; // #lyricsPuller
  private pendingRender: (() => void) | null = null; // drawn before the panel existed → drawn on attach()

  private readonly cache = new Map<string, Promise<Version[]>>(); // song key -> all versions
  private current: {
    synced: boolean;
    lines: { t: number | null; el: HTMLElement; end: number | null; words?: { t: number; len: number }[]; chars?: number }[];
  } | null = null;
  private token = 0;
  private duration = 0;
  private activeIndex = -1;
  private userScrolledAt = 0;
  private wantSynced = true; // false while a 30s preview plays
  private lastTime = 0;
  private scrollAnim = 0;

  constructor() {
    this.player.onTimeUpdate(({ duration: d }) => (this.duration = d));
    // The sync loop runs every frame: keep it outside Angular's change detection
    this.zone.runOutsideAngular(() => requestAnimationFrame(this.frame));
  }

  /** Called once by NowPanelComponent with #lyricsBody and #lyricsPuller. */
  attach(body: HTMLElement, puller: HTMLElement): void {
    this.body = body;
    this.puller = puller;
    this.zone.runOutsideAngular(() => {
      body.addEventListener('wheel', this.userScrolled, { passive: true });
      body.addEventListener('touchmove', this.userScrolled, { passive: true });
    });
    const pending = this.pendingRender;
    this.pendingRender = null;
    pending?.();
  }

  private choose(versions: Version[], actual: number) {
    const closest = (list: Version[]) =>
      [...list].sort((x, y) => Math.abs(x.duration - actual) - Math.abs(y.duration - actual))[0];
    const synced = versions.filter((v) => v.synced?.length);
    if (this.wantSynced && synced.length) {
      if (!actual) return { lyrics: synced[0], sync: true }; // length unknown: best guess
      const best = closest(synced);
      if (Math.abs(best.duration - actual) <= MAX_DIFF) return { lyrics: best, sync: true };
    }
    const withText = versions.filter((v) => v.plain || v.synced?.length);
    if (withText.length) return { lyrics: actual ? closest(withText) : withText[0], sync: false };
    return null;
  }

  // The playing song's length, once the player knows it (0 if it never arrives)
  private songDuration(myToken: number): Promise<number> {
    return new Promise((resolve) => {
      const started = Date.now();
      const check = () => {
        if (myToken !== this.token) return resolve(0);
        if (this.duration > 0) return resolve(this.duration);
        if (Date.now() - started > 10000) return resolve(0);
        setTimeout(check, 200);
      };
      check();
    });
  }

  // ---------- rendering ----------
  private showMessage(kind: string, title: string, text: string): void {
    this.current = null;
    const body = this.body;
    if (!body) {
      this.pendingRender = () => this.showMessage(kind, title, text);
      return;
    }
    body.className = `App__lyrics-body is-${kind}`;
    delete body.dataset['provider'];
    body.innerHTML = `<div class="App__lyrics-message"><div class="App__lyrics-art"></div><p class="App__lyrics-title"></p><p class="App__lyrics-text"></p></div>`;
    body.querySelector('.App__lyrics-title').textContent = title;
    body.querySelector('.App__lyrics-text').textContent = text;
  }

  private render(lyrics: Version, sync = this.wantSynced): void {
    const body = this.body;
    if (!body) {
      this.current = null;
      this.pendingRender = () => this.render(lyrics, sync);
      return;
    }
    body.className = 'App__lyrics-body';
    body.textContent = '';
    this.activeIndex = -1;
    const synced = sync && lyrics.synced?.length > 0;

    const lines: { t: number | null; text: string; words?: { t: number; text: string }[] }[] = synced
      ? lyrics.synced
      : (lyrics.plain || lyrics.synced?.map((l) => l.text).join('\n') || '').split('\n').map((text) => ({ t: null, text }));

    // Which provider answered: an attribute for research checks, never shown
    if (lyrics.provider) body.dataset['provider'] = PROVIDER_NAMES[lyrics.provider] || lyrics.provider;
    else delete body.dataset['provider'];
    const current = { synced, lines: [] as { t: number | null; el: HTMLElement; end: number | null; words?: { t: number; len: number }[]; chars?: number }[] };
    this.current = current;
    for (const [i, { t, text, words }] of lines.entries()) {
      const el = this.document.createElement('p');
      el.className = 'App__lyrics-line';
      el.textContent = text || '♪';
      if (!text) el.classList.add('is-gap');
      if (synced) {
        el.addEventListener('click', () => {
          if (!this.duration) return;
          this.userScrolledAt = 0; // follow the song again
          this.player.seek(t / this.duration);
        });
        el.title = 'Jump here';
      }
      body.append(el);
      // `end`: when the next line starts (used for the karaoke fill). Word-synced lines fill word by word.
      const timed = synced && words?.length ? words.map((w) => ({ t: w.t, len: w.text.length })) : undefined;
      current.lines.push({ t, el, end: synced ? (lines[i + 1]?.t ?? t + 5) : null, words: timed, chars: timed?.reduce((n, w) => n + w.len, 0) });
    }
    body.scrollTop = 0;
  }

  // Load lyrics for a song from songsLS ({ id, songName, songSinger }). synced=false for 30s previews.
  async showLyrics(song: any, { synced = true }: { synced?: boolean } = {}): Promise<void> {
    const myToken = ++this.token;
    this.wantSynced = synced;
    this.activeIndex = -2; // force a refresh
    this.showMessage('loading', 'Digging up the lyrics…', 'The skeleton is flipping through its notebook');
    const key = backendKey(song);
    try {
      // The backend matches by length too: wait for the player to know it (YouTube Music songs: from the server)
      const actual = this.wantSynced ? (song.duration || (await this.songDuration(myToken))) : 0;
      if (myToken !== this.token) return;
      const cacheKey = `${key}|${this.settings.value().lyricsProvider}`;
      if (!this.cache.has(cacheKey)) {
        this.cache.set(
          cacheKey,
          this.api
            .lyrics(key, {
              provider: this.settings.value().lyricsProvider,
              title: song.songName,
              artist: song.songSinger,
              duration: actual ? Math.round(actual) : undefined,
              youtube: 0, // the server never calls YouTube; app mode does it on the device below
            })
            .then(async (res) => {
              console.info('[lyrics]', song.songName, res.trace.map((t) => `${t.provider}:${t.result}`).join(' → '));
              if (res.lyrics) return [toVersion(res.lyrics, actual)];
              // App mode: the song page's own lyrics, fetched on the device (the server never calls YouTube)
              const own = song.videoId ? await this.api.deviceLyrics(song.videoId).catch((): null => null) : null;
              return own ? [toVersion(own, actual)] : [];
            })
            .catch((error) => {
              this.cache.delete(cacheKey); // try again next time
              throw error;
            }),
        );
      }
      const versions = await this.cache.get(cacheKey);
      if (myToken !== this.token) return;
      if (versions.length === 0)
        return this.showMessage('none', 'No lyrics for this one', 'The skeleton is just vibing along. Enjoy the music.');
      const picked = this.choose(versions, 0); // the server already matched the length
      if (!picked) return this.showMessage('none', 'Instrumental', 'No words, just bones and beats.');
      this.render(picked.lyrics, picked.sync);
    } catch (error) {
      if (myToken !== this.token) return;
      console.warn('Lyrics failed:', error.message);
      this.showMessage('none', "Couldn't reach the lyrics", "Is Marrow's server running? Play the song again to retry.");
    }
  }

  /** "Wrong lyrics": the server forgets this copy and the chain looks again (skipping it). */
  async rejectCurrent(song: any): Promise<void> {
    const key = backendKey(song);
    await this.api.rejectLyrics(key).catch(() => {});
    for (const k of [...this.cache.keys()]) if (k.startsWith(`${key}|`)) this.cache.delete(k);
    return this.showLyrics(song, { synced: this.wantSynced });
  }

  // Switch the current song's lyrics to plain (e.g. YouTube failed → 30s preview from the middle of the song)
  // (also applies if the lyrics are still loading)
  useUnsyncedLyrics(): void {
    this.wantSynced = false;
    if (this.current?.synced) {
      const lines = this.current.lines.map(({ el }) => el.textContent).join('\n');
      this.render({ plain: lines, synced: null });
    }
  }

  // ---------- syncing ----------
  private readonly userScrolled = () => {
    // Phone sheet not yet scrolled down to the card: the swipe moves the sheet, not the lyrics
    if (getComputedStyle(this.body).overflowY === 'hidden') return;
    this.userScrolledAt = Date.now();
    cancelAnimationFrame(this.scrollAnim);
  };

  // Scroll the current line to the middle. Not instant = the skeleton pulls the chain and the lyrics
  // glide up with it (our own eased scroll, so both move together).
  private centre(el: HTMLElement, instant: boolean): void {
    const body = this.body;
    const puller = this.puller;
    const bodyBox = body.getBoundingClientRect();
    const elBox = el.getBoundingClientRect();
    const max = body.scrollHeight - body.clientHeight;
    const from = body.scrollTop;
    const to = Math.min(max, Math.max(0, from + (elBox.top - bodyBox.top) - body.clientHeight / 2 + elBox.height / 2));
    cancelAnimationFrame(this.scrollAnim);
    if (instant || Math.abs(to - from) < 2) {
      body.scrollTop = to;
      return;
    }
    puller.classList.remove('is-pulling');
    void puller.offsetWidth; // restart the pull
    puller.classList.add('is-pulling');
    // The skeleton drops first; the lyrics follow a moment later, as if the rope dragged them
    const start = performance.now() + 220;
    const DURATION = 650;
    const step = (now: number) => {
      const p = Math.min(1, Math.max(0, (now - start) / DURATION));
      const eased = p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2;
      body.scrollTop = from + (to - from) * eased;
      if (p < 1) this.scrollAnim = requestAnimationFrame(step);
    };
    this.scrollAnim = requestAnimationFrame(step);
  }

  private readonly frame = () => {
    requestAnimationFrame(this.frame);
    if (!this.current?.synced) return;
    // Lyrics offset (Settings, e.g. Bluetooth latency): applied when reading, never written into the lyrics
    const time = this.player.getPlaybackTime().time - this.settings.value().lyricsOffsetMs / 1000;
    const jumped = Math.abs(time - this.lastTime) > 1.5; // seek, or a new song
    this.lastTime = time;
    if (jumped) this.userScrolledAt = 0;

    const lines = this.current.lines;
    let index = -1;
    for (let i = 0; i < lines.length && lines[i].t <= time + 0.15; i++) index = i;

    if (index !== this.activeIndex) {
      const previous = this.activeIndex;
      this.activeIndex = index;
      lines.forEach(({ el }, i) => {
        el.classList.toggle('is-active', i === index);
        el.classList.toggle('is-past', i < index);
        if (i !== index) el.style.removeProperty('--fill');
      });
      // Keep the current line in the middle, unless the user is scrolling the lyrics themselves
      if (index >= 0 && Date.now() - this.userScrolledAt > 4000) {
        this.centre(lines[index].el, jumped || previous < 0 || Math.abs(index - previous) > 2);
      }
    }
    // Karaoke fill of the current line, from its start to when the next line starts
    if (index >= 0) {
      const { t, end, el, words, chars } = lines[index];
      let fill = Math.min(1, Math.max(0, (time - t) / Math.max(0.5, end - t)));
      if (words?.length && chars) {
        // Word timing: whole words up to the current one, then the current word filling until the next starts
        let done = 0;
        for (let w = 0; w < words.length; w++) {
          if (words[w].t > time) break;
          const next = words[w + 1]?.t ?? end;
          done += words[w].len * Math.min(1, Math.max(0, (time - words[w].t) / Math.max(0.15, next - words[w].t)));
        }
        fill = Math.min(1, done / chars);
      }
      el.style.setProperty('--fill', `${(fill * 100).toFixed(1)}%`);
    }
  };
}
