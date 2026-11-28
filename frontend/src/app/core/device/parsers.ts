// Renderer tree -> Marrow JSON. Faithful port of backend/providers/youtube/parsers.py, common/text.py and
// domain/track_match.py. Items are produced directly in the API's camelCase shapes (domain/models.py *_json),
// so `track_json(t)` in Python == a Track here. Python truthiness is kept on purpose (an empty list is "falsy").
// Rules from SimpMusic's changelog: read musicVideoType from every known place; `next` rows may be wrapped in
// playlistPanelVideoWrapperRenderer; one odd item/shelf must never blank a whole page (item parsers return null).

export interface ArtistRef { name: string; browseId: string | null }
export interface AlbumRef { name: string; browseId: string | null }
export interface Track {
  videoId: string;
  title: string;
  artists: ArtistRef[];
  album: AlbumRef | null;
  durationS: number | null;
  thumbnails: string[];
  videoType: string | null;
  isLive: boolean;
  isExplicit: boolean;
  plays: string | null;
}
export interface Collection {
  kind: string;
  browseId: string;
  title: string;
  subtitle: string;
  thumbnails: string[];
  playlistId: string | null;
}
export interface Shelf { title: string; tracks: Track[]; collections: Collection[]; moreBrowseId: string | null }
export interface Header {
  title: string;
  subtitle: string;
  secondSubtitle: string;
  description: string;
  thumbnails: string[];
  artists: ArtistRef[];
  year: number | null;
  monthlyListeners?: string;
}

type Json = any;

const SEPARATORS = new Set([' • ', ' · ', ', ', ' & ', ' and ', ' x ']);
const PAGE_KIND: Record<string, string> = {
  MUSIC_PAGE_TYPE_ALBUM: 'album',
  MUSIC_PAGE_TYPE_PLAYLIST: 'playlist',
  MUSIC_PAGE_TYPE_ARTIST: 'artist',
  MUSIC_PAGE_TYPE_USER_CHANNEL: 'artist',
  MUSIC_PAGE_TYPE_LIBRARY_ARTIST: 'artist',
  MUSIC_PAGE_TYPE_PODCAST_SHOW_DETAIL_PAGE: 'playlist',
  MUSIC_PAGE_TYPE_AUDIOBOOK: 'album',
};
const PODCAST_SHOW_PAGE = 'MUSIC_PAGE_TYPE_PODCAST_SHOW_DETAIL_PAGE';
const PODCAST = 'MUSIC_VIDEO_TYPE_PODCAST_EPISODE';
const KIND_WORDS = new Set(['song', 'songs', 'video', 'videos', 'album', 'single', 'ep', 'playlist', 'artist', 'episode', 'podcast', 'profile']);
const VIDEO_TYPES = new Set(['MUSIC_VIDEO_TYPE_ATV', 'MUSIC_VIDEO_TYPE_OMV', 'MUSIC_VIDEO_TYPE_UGC', 'MUSIC_VIDEO_TYPE_PODCAST_EPISODE']);

// ---------- Python-like helpers ----------
const isDict = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);
const has = (o: unknown, k: string) => isDict(o) && Object.prototype.hasOwnProperty.call(o, k);

/** Python truthiness: None, '', 0, [] and {} are false. */
export function truthy(v: unknown): boolean {
  if (Array.isArray(v)) return v.length > 0;
  if (isDict(v)) return Object.keys(v).length > 0;
  return !!v;
}

/** dict.get(key, default): a present key with null stays null. Non-dicts raise like Python's AttributeError. */
function get(o: unknown, k: string, dflt: any = null): any {
  if (!isDict(o)) throw new TypeError(`.get on ${Array.isArray(o) ? 'list' : typeof o}`);
  return has(o, k) ? o[k] : dflt;
}

/** for x in v: iterating None raises in Python. */
function iter(v: unknown): any[] {
  if (Array.isArray(v)) return v;
  if (typeof v === 'string') return [...v];
  if (isDict(v)) return Object.keys(v);
  throw new TypeError('not iterable');
}

export function dig(obj: any, ...path: (string | number)[]): any {
  for (const p of path) {
    if (typeof p === 'number') {
      if (!Array.isArray(obj) && typeof obj !== 'string') return null;
      const i = p < 0 ? obj.length + p : p;
      if (i < 0 || i >= obj.length) return null;
      obj = obj[i];
    } else {
      if (!has(obj, p)) return null;
      obj = obj[p];
    }
  }
  return obj ?? null;
}

const digOr = (dflt: any, obj: any, ...path: (string | number)[]) => {
  const v = dig(obj, ...path);
  return v === null ? dflt : v;
};

export function runs(obj: any): any[] {
  const o = truthy(obj) ? obj : {};
  const r = get(o, 'runs', []);
  return truthy(r) ? r : [];
}

export function runsText(obj: any): string {
  if (isDict(obj) && has(obj, 'simpleText')) return obj['simpleText'];
  return runs(obj).map((r) => get(r, 'text', '')).join('');
}

export function findAll(node: any, key: string, out: any[] = []): any[] {
  if (isDict(node)) {
    for (const [k, v] of Object.entries(node)) {
      if (k === key) out.push(v);
      findAll(v, key, out);
    }
  } else if (Array.isArray(node)) {
    for (const x of node) findAll(x, key, out);
  }
  return out;
}

const THUMB_PATHS: string[][] = [
  ['thumbnail', 'musicThumbnailRenderer', 'thumbnail', 'thumbnails'],
  ['thumbnailRenderer', 'musicThumbnailRenderer', 'thumbnail', 'thumbnails'],
  ['thumbnail', 'croppedSquareThumbnailRenderer', 'thumbnail', 'thumbnails'],
  ['thumbnail', 'thumbnails'],
  ['foregroundThumbnail', 'musicThumbnailRenderer', 'thumbnail', 'thumbnails'],
];

export function thumbs(obj: any): string[] {
  for (const path of THUMB_PATHS) {
    const found = dig(obj, ...path);
    if (truthy(found)) return iter(found).filter((t) => truthy(get(t, 'url'))).map((t) => t['url']);
  }
  return [];
}

export function videoTypeOf(...endpoints: any[]): string | null {
  for (const we of endpoints) {
    const value = dig(we, 'watchEndpointMusicSupportedConfigs', 'watchEndpointMusicConfig', 'musicVideoType');
    if (VIDEO_TYPES.has(value)) return value;
  }
  return null;
}

export function browseOf(runOrItem: any): [string | null, string | null] {
  const be = truthy(dig(runOrItem, 'navigationEndpoint', 'browseEndpoint')) ? dig(runOrItem, 'navigationEndpoint', 'browseEndpoint') : {};
  const page = dig(be, 'browseEndpointContextSupportedConfigs', 'browseEndpointContextMusicConfig', 'pageType');
  return [get(be, 'browseId'), page];
}

const isDigitChar = (c: string) => /^\p{Nd}$/u.test(c);
const isDigits = (s: string) => s.length > 0 && [...s].every(isDigitChar);

/** str.strip(chars) */
function stripChars(s: string, chars: string): string {
  let a = 0;
  let b = s.length;
  while (a < b && chars.includes(s[a])) a++;
  while (b > a && chars.includes(s[b - 1])) b--;
  return s.slice(a, b);
}

// Python str.strip() whitespace; Python's \w (isalnum) has no combining marks, hence [\p{L}\p{N}_] in words()
const pyStrip = (s: string) => s.replace(/^[\s\x1c-\x1f\x85]+|[\s\x1c-\x1f\x85]+$/g, '');

// ---------- common/text.py ----------
/** '3:59' -> 239, '1:02:03' -> 3723, anything else -> null. */
export function parseDuration(text: string | null | undefined): number | null {
  if (!text || !/^\d+(:\d{1,2}){1,2}$/.test(pyStrip(text))) return null;
  let seconds = 0;
  for (const part of pyStrip(text).split(':')) seconds = seconds * 60 + parseInt(part, 10);
  return seconds;
}

/** Largest thumbnail; googleusercontent URLs are resized to `size`. */
export function bestThumbnail(urls: string[], size = 544): string {
  if (!urls || !urls.length) return '';
  let url = urls[urls.length - 1];
  if (url.includes('googleusercontent.com')) url = url.replace(/=w\d+-h\d+/g, `=w${size}-h${size}`);
  return url;
}

/** Podcast lengths: '36 min' -> 2160, '2 hr 6 min' -> 7560, '45 sec' -> 45; anything else -> null. */
export function wordsDuration(text: string | null | undefined): number | null {
  const parts = [...(text || '').matchAll(/(\d+)\s*(hr|hour|hours|min|mins|minute|minutes|sec|secs|second|seconds)\b/g)];
  if (!parts.length) return null;
  const unit: Record<string, number> = { h: 3600, m: 60, s: 1 };
  return parts.reduce((sum, m) => sum + parseInt(m[1], 10) * unit[m[2][0]], 0);
}

// Release dates on podcast episode rows: "Sep 1", "Jul 20, 2020", "1d ago", "3 weeks ago" (Python fullmatch)
const EPISODE_DATE = /^(?:(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]* \d{1,2}(, \d{4})?|\d+\s*[a-z]+ ago)$/i;

/** Episode rows carry the release date where songs carry artists: drop unlinked artist names that are dates; if
 *  no artist is left and the row names its show (album = MPSP… show), the show's name becomes the artist. */
function podcastArtists(t: Track): void {
  if (t.videoType !== PODCAST) return;
  t.artists = t.artists.filter((a) => a.browseId || !EPISODE_DATE.test(pyStrip(a.name)));
  if (!t.artists.length && t.album && (t.album.browseId || '').startsWith('MPSP')) t.artists = [{ name: t.album.name, browseId: null }];
}

// ---------- subtitle runs ----------
function artistsAlbumDuration(runList: any[]): [ArtistRef[], AlbumRef | null, number | null, string | null] {
  const artists: ArtistRef[] = [];
  let album: AlbumRef | null = null;
  let duration: number | null = null;
  let plays: string | null = null;
  runList.forEach((run, i) => {
    const text: string = get(run, 'text', '');
    if (SEPARATORS.has(text) || !pyStrip(text)) return;
    const [bid, page] = browseOf(run);
    let d: number | null;
    if (bid && (bid.startsWith('UC') || page === 'MUSIC_PAGE_TYPE_ARTIST' || page === 'MUSIC_PAGE_TYPE_USER_CHANNEL')) {
      artists.push({ name: text, browseId: bid });
    } else if (bid && (bid.startsWith('MPRE') || page === 'MUSIC_PAGE_TYPE_ALBUM')) {
      album = { name: text, browseId: bid };
    } else if (bid && (bid.startsWith('MPSP') || page === PODCAST_SHOW_PAGE)) {
      album = { name: text, browseId: bid }; // podcast episode row: the show plays the album's role (link = show page)
    } else if ((d = parseDuration(text)) !== null) {
      duration = d;
    } else if (text.endsWith(' plays') || text.endsWith(' views')) {
      plays = text;
    } else if (i === 0 && KIND_WORDS.has(text.toLowerCase())) {
      return;
    } else if (!bid && !(text.length && isDigitChar([...text][0]))) {
      artists.push({ name: text, browseId: null }); // artist without a page (common on album rows)
    }
  });
  return [artists, album, duration, plays];
}

const track = (
  videoId: string, title: string, artists: ArtistRef[] = [], album: AlbumRef | null = null, durationS: number | null = null,
  thumbnails: string[] = [], videoType: string | null = null, isLive = false, isExplicit = false, plays: string | null = null,
): Track => ({ videoId, title, artists, album, durationS, thumbnails, videoType, isLive, isExplicit, plays });

const collection = (kind: string, browseId: string, title: string, subtitle = '', thumbnails: string[] = [], playlistId: string | null = null): Collection =>
  ({ kind, browseId, title, subtitle, thumbnails, playlistId });

const shelf = (title: string, moreBrowseId: string | null = null): Shelf => ({ title, tracks: [], collections: [], moreBrowseId });

export const isTrack = (x: unknown): x is Track => isDict(x) && typeof (x as any).videoId === 'string';
export const isCollection = (x: unknown): x is Collection => isDict(x) && typeof (x as any).browseId === 'string' && 'kind' in (x as any);

const kindOf = (page: string | null, bid: string) =>
  PAGE_KIND[page as string] || (bid.startsWith('UC') ? 'artist' : bid.startsWith('MPRE') ? 'album' : 'playlist');

// ---------- item parsers ----------
/** musicResponsiveListItemRenderer -> Track (has a videoId) or Collection (album/artist/playlist row). */
export function parseResponsiveItem(r: any): Track | Collection | null {
  try {
    const cols = iter(get(r, 'flexColumns', [])).map((c) => {
      const t = dig(c, 'musicResponsiveListItemFlexColumnRenderer', 'text');
      return truthy(t) ? t : {};
    });
    if (!cols.length || !runs(cols[0]).length) return null;
    const first = runs(cols[0])[0];
    const we = digOr({}, first, 'navigationEndpoint', 'watchEndpoint');
    const overlayWe = digOr({}, r, 'overlay', 'musicItemThumbnailOverlayRenderer', 'content', 'musicPlayButtonRenderer',
      'playNavigationEndpoint', 'watchEndpoint');
    const weOr = truthy(we) ? we : {};
    const ovOr = truthy(overlayWe) ? overlayWe : {};
    const videoId = [get(weOr, 'videoId'), dig(r, 'playlistItemData', 'videoId'), get(ovOr, 'videoId')].find(truthy) ?? null;
    const title = runsText(cols[0]);
    const subRuns: any[] = [];
    for (const c of cols.slice(1)) subRuns.push(...runs(c), { text: ' • ' });
    if (videoId) {
      let [artists, album, duration, plays] = artistsAlbumDuration(subRuns);
      if (duration === null) {
        for (const fc of iter(get(r, 'fixedColumns', []))) {
          duration = parseDuration(runsText(dig(fc, 'musicResponsiveListItemFixedColumnRenderer', 'text')));
          if (duration !== null) break;
        }
      }
      const b = get(r, 'badges', []);
      const badges: any[] = truthy(b) ? iter(b) : [];
      const t = track(
        videoId, title, artists, album, duration, thumbs(r), videoTypeOf(weOr, ovOr),
        badges.some((x) => has(x, 'liveBadgeRenderer')),
        badges.some((x) => dig(x, 'musicInlineBadgeRenderer', 'icon', 'iconType') === 'MUSIC_EXPLICIT_BADGE'),
        plays,
      );
      podcastArtists(t);
      return t;
    }
    const [bid, page] = browseOf(r);
    if (!bid) return null;
    const subtitle = subRuns.slice(0, -1).map((x) => get(x, 'text', '')).join('');
    return collection(kindOf(page, bid), bid, title, stripChars(subtitle, ' •'), thumbs(r));
  } catch {
    return null; // never let one item abort a list
  }
}

/** musicTwoRowItemRenderer (home / carousel cards). */
export function parseTwoRow(r: any): Track | Collection | null {
  try {
    const title = runsText(get(r, 'title'));
    const sub = runs(get(r, 'subtitle'));
    const nav = get(r, 'navigationEndpoint', {});
    const we = get(nav, 'watchEndpoint');
    if (truthy(we) && truthy(get(we, 'videoId'))) {
      const [artists, album, duration, plays] = artistsAlbumDuration(sub);
      return track(we['videoId'], title, artists, album, duration, thumbs(r), videoTypeOf(we), false, false, plays);
    }
    const [bid, page] = browseOf(r);
    if (!bid) return null;
    const playId = dig(r, 'thumbnailOverlay', 'musicItemThumbnailOverlayRenderer', 'content', 'musicPlayButtonRenderer',
      'playNavigationEndpoint', 'watchPlaylistEndpoint', 'playlistId');
    return collection(kindOf(page, bid), bid, title, runsText(get(r, 'subtitle')), thumbs(r), playId);
  } catch {
    return null;
  }
}

/** playlistPanelVideoRenderer, or the wrapper signed-in `next` responses use for ~80% of rows. */
export function parsePanelVideo(item: any): Track | null {
  let v: any;
  try {
    v = get(item, 'playlistPanelVideoRenderer');
    if (!truthy(v)) v = dig(item, 'playlistPanelVideoWrapperRenderer', 'primaryRenderer', 'playlistPanelVideoRenderer');
    if (!truthy(v) || !truthy(get(v, 'videoId'))) return null;
  } catch {
    return null;
  }
  try {
    let [artists, album] = artistsAlbumDuration(runs(get(v, 'longBylineText')));
    if (!artists.length) [artists, album] = artistsAlbumDuration(runs(get(v, 'shortBylineText')));
    const we = digOr({}, v, 'navigationEndpoint', 'watchEndpoint');
    const b = get(v, 'badges', []);
    const badges: any[] = truthy(b) ? iter(b) : [];
    return track(
      v['videoId'], runsText(get(v, 'title')), artists, album, parseDuration(runsText(get(v, 'lengthText'))), thumbs(v),
      videoTypeOf(truthy(we) ? we : {}), badges.some((x) => has(x, 'liveBadgeRenderer')),
    );
  } catch {
    return null;
  }
}

/** musicMultiRowListItemRenderer: a podcast episode row on a show page (MPSP…). Length is in words. */
export function parseMultiRow(r: any): Track | null {
  try {
    let we = dig(r, 'onTap', 'watchEndpoint');
    if (!truthy(we)) we = dig(r, 'overlay', 'musicItemThumbnailOverlayRenderer', 'content', 'musicPlayButtonRenderer', 'playNavigationEndpoint', 'watchEndpoint');
    if (!truthy(we)) we = {};
    if (!truthy(get(we, 'videoId'))) return null;
    let progress = dig(r, 'playbackProgress', 'musicPlaybackProgressRenderer');
    if (!truthy(progress)) progress = {};
    return track(we['videoId'], runsText(get(r, 'title')), [], null, wordsDuration(runsText(get(progress, 'durationText'))), thumbs(r), videoTypeOf(we) || PODCAST);
  } catch {
    return null;
  }
}

export function parseItem(wrapper: any): Track | Collection | null {
  if (has(wrapper, 'musicResponsiveListItemRenderer')) return parseResponsiveItem(wrapper['musicResponsiveListItemRenderer']);
  if (has(wrapper, 'musicTwoRowItemRenderer')) return parseTwoRow(wrapper['musicTwoRowItemRenderer']);
  if (has(wrapper, 'playlistPanelVideoRenderer') || has(wrapper, 'playlistPanelVideoWrapperRenderer')) return parsePanelVideo(wrapper);
  if (has(wrapper, 'musicMultiRowListItemRenderer')) return parseMultiRow(wrapper['musicMultiRowListItemRenderer']);
  return null;
}

function add(s: Shelf, item: Track | Collection | null) {
  if (isTrack(item)) s.tracks.push(item);
  else if (item) s.collections.push(item as Collection);
}

export function continuationToken(node: any): string | null {
  for (const key of ['nextContinuationData', 'reloadContinuationData', 'nextRadioContinuationData']) {
    const found = findAll(node, key);
    if (found.length) return get(found[0], 'continuation');
  }
  const found = findAll(node, 'continuationCommand');
  if (found.length) return get(found[0], 'token');
  return null;
}

// ---------- shelves ----------
/** One entry of sectionListRenderer.contents -> 0..n shelves. Unknown renderers are skipped. */
export function parseSection(section: any): Shelf[] {
  const out: Shelf[] = [];
  for (const [kind, body] of Object.entries(section as Record<string, any>)) {
    try {
      if (kind === 'musicCarouselShelfRenderer') {
        const hdr = digOr({}, body, 'header', 'musicCarouselShelfBasicHeaderRenderer');
        const h = truthy(hdr) ? hdr : {};
        const btn = dig(h, 'moreContentButton', 'buttonRenderer');
        const s = shelf(runsText(get(h, 'title')) || '', browseOf(truthy(btn) ? btn : {})[0]);
        for (const w of iter(get(body, 'contents', []))) add(s, parseItem(w));
        out.push(s);
      } else if (kind === 'musicShelfRenderer' || kind === 'musicPlaylistShelfRenderer') {
        const s = shelf(runsText(get(body, 'title')) || '');
        for (const w of iter(get(body, 'contents', []))) add(s, parseItem(w));
        s.moreBrowseId = dig(body, 'bottomEndpoint', 'browseEndpoint', 'browseId');
        out.push(s);
      } else if (kind === 'itemSectionRenderer') {
        const s = shelf('');
        for (const w of iter(get(body, 'contents', []))) {
          if (isDict(w) && ['musicShelfRenderer', 'musicCarouselShelfRenderer'].some((k) => k in w)) out.push(...parseSection(w));
          else add(s, parseItem(w));
        }
        if (s.tracks.length || s.collections.length) out.push(s);
      } else if (kind === 'musicCardShelfRenderer') { // search "top result" card
        const s = shelf('Top result');
        const titleRuns = runs(get(body, 'title'));
        const titleRun = (titleRuns.length ? titleRuns : [{}])[0];
        const we = dig(titleRun, 'navigationEndpoint', 'watchEndpoint');
        if (truthy(we) && truthy(get(we, 'videoId'))) {
          const [artists, album, duration, plays] = artistsAlbumDuration(runs(get(body, 'subtitle')));
          s.tracks.push(track(we['videoId'], get(titleRun, 'text', ''), artists, album, duration, thumbs(body), videoTypeOf(we), false, false, plays));
        } else {
          const [bid, page] = browseOf(titleRun);
          if (bid) {
            s.collections.push(collection(PAGE_KIND[page as string] ?? 'artist', bid, get(titleRun, 'text', ''),
              runsText(get(body, 'subtitle')), thumbs(body)));
          }
        }
        const contents = get(body, 'contents', []);
        for (const w of truthy(contents) ? iter(contents) : []) add(s, parseItem(w));
        out.push(s);
      } else if (kind === 'gridRenderer') {
        const s = shelf(runsText(dig(body, 'header', 'gridHeaderRenderer', 'title')));
        for (const w of iter(get(body, 'items', []))) add(s, parseItem(w));
        out.push(s);
      }
    } catch {
      /* skipped unreadable shelf */
    }
  }
  return out.filter((s) => s.tracks.length || s.collections.length);
}

function sectionList(node: any): any[] {
  const out: any[] = [];
  for (const sl of findAll(node, 'sectionListRenderer')) out.push(...iter(get(sl, 'contents', [])));
  return out;
}

export interface SearchResult { shelves: Shelf[]; tracks: Track[]; collections: Collection[]; continuation: string | null }

/** Search -> {shelves, tracks, collections, continuation}. Old (musicShelfRenderer) and new (itemSectionRenderer
 * per row) layouts, and search continuations (musicShelfContinuation). */
export function parseSearch(data: any): SearchResult {
  let shelves: Shelf[] = [];
  let token: string | null = null;
  const cont = dig(data, 'continuationContents', 'musicShelfContinuation');
  if (truthy(cont)) {
    shelves = parseSection({ musicShelfRenderer: cont });
    token = continuationToken(get(cont, 'continuations'));
  } else {
    const t = dig(data, 'contents', 'tabbedSearchResultsRenderer', 'tabs', 0, 'tabRenderer', 'content');
    const tab = truthy(t) ? t : data;
    for (const section of sectionList(tab)) shelves.push(...parseSection(section));
    for (const shelfBody of findAll(tab, 'musicShelfRenderer')) token = token || continuationToken(get(shelfBody, 'continuations'));
  }
  const tracks: Track[] = [];
  const collections: Collection[] = [];
  const seen = new Set<string>();
  for (const s of shelves) {
    for (const t of s.tracks) if (!seen.has(t.videoId)) { seen.add(t.videoId); tracks.push(t); }
    for (const c of s.collections) if (!seen.has(c.browseId)) { seen.add(c.browseId); collections.push(c); }
  }
  return { shelves, tracks, collections, continuation: token };
}

/** Home / explore / charts / moods -> {shelves, continuation}. */
export function parseBrowseSections(data: any): { shelves: Shelf[]; continuation: string | null } {
  const cont = dig(data, 'continuationContents', 'sectionListContinuation');
  if (truthy(cont)) {
    const shelves = iter(get(cont, 'contents', [])).flatMap((section) => parseSection(section));
    return { shelves, continuation: continuationToken(get(cont, 'continuations')) };
  }
  const shelves = sectionList(get(data, 'contents')).flatMap((section) => parseSection(section));
  let token: string | null = null;
  for (const sl of findAll(get(data, 'contents'), 'sectionListRenderer')) token = token || continuationToken(get(sl, 'continuations'));
  return { shelves, continuation: token };
}

const HEADER_KEYS = ['musicResponsiveHeaderRenderer', 'musicImmersiveHeaderRenderer', 'musicVisualHeaderRenderer',
  'musicDetailHeaderRenderer', 'musicEditablePlaylistDetailHeaderRenderer'];

/** Album / playlist / artist header. */
export function parseHeader(data: any): Header {
  for (const key of HEADER_KEYS) {
    const found = findAll(data, key);
    if (!found.length) continue;
    let h = found[0];
    if (key === 'musicEditablePlaylistDetailHeaderRenderer') {
      const a = dig(h, 'header', 'musicResponsiveHeaderRenderer');
      const b = dig(h, 'header', 'musicDetailHeaderRenderer');
      h = truthy(a) ? a : truthy(b) ? b : h;
    }
    const strap = runs(get(h, 'straplineTextOne'));
    const artists = strap.filter((r) => !SEPARATORS.has(get(r, 'text'))).map((r) => ({ name: r['text'], browseId: browseOf(r)[0] }));
    const sub = runsText(get(h, 'subtitle'));
    const yr = runs(get(h, 'subtitle')).find((r) => isDigits(get(r, 'text', '')) && r['text'].length === 4);
    const year = yr ? parseInt(yr['text'], 10) : null;
    const desc = runsText(dig(h, 'description', 'musicDescriptionShelfRenderer', 'description')) || runsText(get(h, 'description'));
    let thumbnails = thumbs(h);
    if (!thumbnails.length) {
      const lists = findAll(get(h, 'thumbnail'), 'thumbnails');
      thumbnails = iter((lists.length ? lists : [[]])[0]).map((t) => t['url']);
    }
    return {
      title: runsText(get(h, 'title')),
      subtitle: sub,
      secondSubtitle: runsText(get(h, 'secondSubtitle')),
      description: desc,
      thumbnails,
      artists,
      year,
      monthlyListeners: runsText(get(h, 'monthlyListenerCount')),
    };
  }
  return { title: '', subtitle: '', secondSubtitle: '', description: '', thumbnails: [], artists: [], year: null };
}

export interface CollectionPage { header: Header; tracks: Track[]; more: Shelf[]; continuation: string | null }

/** Album (MPREb_…), playlist (VL…) or podcast show (MPSP…) page -> {header, tracks, more (other shelves), continuation}. */
export function parseCollectionPage(data: any): CollectionPage {
  const header = parseHeader(data);
  const tracks: Track[] = [];
  const more: Shelf[] = [];
  let token: string | null = null;
  // musicShelfContinuation: next page of a podcast show (MPSP…, musicMultiRowListItemRenderer rows)
  let cont = dig(data, 'continuationContents', 'musicPlaylistShelfContinuation');
  if (!truthy(cont)) cont = dig(data, 'continuationContents', 'musicShelfContinuation');
  if (truthy(cont)) {
    for (const w of iter(get(cont, 'contents', []))) {
      const item = parseItem(w);
      if (isTrack(item)) tracks.push(item);
    }
    return { header, tracks, more, continuation: continuationToken(cont) };
  }
  const items = dig(data, 'onResponseReceivedActions', 0, 'appendContinuationItemsAction', 'continuationItems');
  if (truthy(items)) {
    for (const w of iter(items)) {
      const item = parseItem(w);
      if (isTrack(item)) tracks.push(item);
    }
    return { header, tracks, more, continuation: continuationToken(items.slice(-1)) };
  }
  for (const section of sectionList(get(data, 'contents'))) {
    let matched = false;
    for (const kind of ['musicShelfRenderer', 'musicPlaylistShelfRenderer']) {
      const body = get(section, kind);
      if (!truthy(body)) continue;
      for (const w of iter(get(body, 'contents', []))) {
        const item = parseItem(w);
        if (isTrack(item)) tracks.push(item);
      }
      token = token || continuationToken(get(body, 'continuations')) || continuationToken(iter(get(body, 'contents', [])).slice(-1));
      matched = true;
      break;
    }
    if (!matched) more.push(...parseSection(section));
  }
  // Album rows have no cover and often no artist link: take them from the header
  const headArtists = header.artists.map((a) => ({ name: a.name, browseId: a.browseId }));
  for (const t of tracks) {
    if (!t.thumbnails.length) t.thumbnails = header.thumbnails;
    if (!t.artists.length) {
      t.artists = [...headArtists];
    } else { // attach the header's artist links to rows that name the same artist without a link
      const links = new Map(headArtists.map((a) => [a.name.toLowerCase(), a.browseId] as const));
      for (const a of t.artists) a.browseId = a.browseId || (links.get(a.name.toLowerCase()) ?? null);
    }
  }
  return { header, tracks, more, continuation: token };
}

export interface ArtistPage { header: Header; shelves: Shelf[]; radioPlaylistId: string | null; shufflePlaylistId: string | null }

export function parseArtistPage(data: any): ArtistPage {
  const header = parseHeader(data);
  const shelves = sectionList(get(data, 'contents')).flatMap((section) => parseSection(section));
  const radio = dig(findAll(data, 'startRadioButton'), 0, 'buttonRenderer', 'navigationEndpoint', 'watchPlaylistEndpoint', 'playlistId');
  const shuffle = dig(findAll(data, 'playButton'), 0, 'buttonRenderer', 'navigationEndpoint', 'watchPlaylistEndpoint', 'playlistId');
  return { header, shelves, radioPlaylistId: radio, shufflePlaylistId: shuffle };
}

export interface NextResult {
  tracks: Track[];
  continuation: string | null;
  playlistId: string | null;
  lyricsBrowseId?: string;
  relatedBrowseId?: string;
}

/** `next` -> {tracks, continuation, playlistId, lyricsBrowseId, relatedBrowseId}. */
export function parseNext(data: any): NextResult {
  const a = dig(findAll(data, 'playlistPanelRenderer'), 0);
  const b = dig(data, 'continuationContents', 'playlistPanelContinuation');
  const panel = truthy(a) ? a : truthy(b) ? b : {};
  const tracks = iter(get(panel, 'contents', [])).map(parsePanelVideo).filter((t): t is Track => !!t);
  const tabIds: { lyricsBrowseId?: string; relatedBrowseId?: string } = {};
  for (const tab of findAll(data, 'tabRenderer')) {
    const bid: string = dig(tab, 'endpoint', 'browseEndpoint', 'browseId') || '';
    if (bid.startsWith('MPLY')) tabIds.lyricsBrowseId = bid;
    else if (bid.startsWith('MPTR')) tabIds.relatedBrowseId = bid;
  }
  return { tracks, continuation: continuationToken(get(panel, 'continuations')), playlistId: get(panel, 'playlistId'), ...tabIds };
}

export function parseSuggestions(data: any): string[] {
  const out: string[] = [];
  for (const s of findAll(data, 'searchSuggestionRenderer')) {
    const text = runsText(get(s, 'suggestion'));
    if (text && !out.includes(text)) out.push(text);
  }
  return out;
}

/** browse MPLY… -> plain lyrics text (YouTube Music's own lyrics tab, from Musixmatch/LyricFind). */
export function parseLyricsTab(data: any): string | null {
  const s = dig(findAll(data, 'musicDescriptionShelfRenderer'), 0);
  return truthy(s) ? runsText(get(s, 'description')) : null;
}

export const thumbnail = (item: { thumbnails: string[] }) => bestThumbnail(item.thumbnails);

// ---------- domain/track_match.py (SimpMusic TrackMatch.kt) ----------
// 1. duration within ±3 s, 2. same set of version words, 3. title Dice >= 0.6, 4. one artist in common. 0 = not this song.
const VERSION_WORDS = new Set(['remix', 'live', 'acoustic', 'edit', 'mix', 'instrumental', 'cover', 'karaoke',
  'sped', 'slowed', 'nightcore', 'demo', 'unplugged', 'version', 'reverb', 'lofi']);
const NOISE = /[(\[](official|lyric|lyrics|audio|video|visualizer|music video|from|full song|hd|4k)[^)\]]*[)\]]/giu;
const FEAT = /(?<![\p{L}\p{N}_])(feat\.?|ft\.?|featuring)(?![\p{L}\p{N}_]).*$/iu;

export function words(s: string): string[] {
  let t = (s || '').toLowerCase().replace(NOISE, ' ');
  t = t.replace(FEAT, ' ');
  return (t.match(/[\p{L}\p{N}_]+/gu) || []).filter((w) => w !== 'remastered');
}

export function dice(a: string[], b: string[]): number {
  if (!a.length || !b.length) return 0;
  const sa = new Set(a);
  const sb = new Set(b);
  let both = 0;
  sa.forEach((w) => sb.has(w) && both++);
  return (2 * both) / (sa.size + sb.size);
}

const versionSet = (ws: string[]) => [...new Set(ws.filter((w) => VERSION_WORDS.has(w)))].sort().join(' ');

export function matchScore(
  wantTitle: string, wantArtists: (string | null | undefined)[] | null, wantDur: number | null | undefined,
  candTitle: string, candArtists: (string | null | undefined)[] | null, candDur: number | null | undefined, maxDiff = 3,
): number {
  if (wantDur && candDur && Math.abs(Number(wantDur) - Number(candDur)) > maxDiff) return 0;
  const wt = words(wantTitle);
  const ct = words(candTitle);
  if (versionSet(wt) !== versionSet(ct)) return 0;
  const title = dice(wt, ct);
  if (title < 0.6) return 0;
  const wa = (wantArtists || []).filter(Boolean) as string[];
  const ca = (candArtists || []).filter(Boolean) as string[];
  if (wa.length && ca.length && !wa.some((a) => ca.some((b) => dice(words(a), words(b)) >= 0.5))) return 0;
  return title;
}
