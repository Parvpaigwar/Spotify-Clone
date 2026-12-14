// Decides where song and cover files are loaded from.
//
// - environment.cloudinaryCloudName not set (default): local files from public/songs and public/images.
// - environment.cloudinaryCloudName set: the same paths are loaded from Cloudinary's CDN.
//   "/songs/Believer.mp3" -> https://res.cloudinary.com/<cloud>/video/upload/songs/Believer.mp3
//   (Cloudinary stores audio under the "video" resource type.)
// - A full URL (https://...) in the song lists is always used as-is, so new songs can be
//   added on Cloudinary only, without putting the file in the repo.
import { environment } from '../../environments/environment';
import { dataSaverOn } from './data-use';

const CLOUD_NAME = environment.cloudinaryCloudName;

const isFullUrl = (path: string) => /^(https?:\/\/|data:|blob:)/.test(path); // blob: = files picked on this device

const cloudinaryUrl = (path: string, resourceType: string, transformation = ''): string => {
  if (!CLOUD_NAME || isFullUrl(path)) return path;
  const publicPath = encodeURI(path.replace(/^\//, ''));
  return `https://res.cloudinary.com/${CLOUD_NAME}/${resourceType}/upload/${transformation}${publicPath}`;
};

export const songUrl = (path: string): string => cloudinaryUrl(path, 'video');

// Covers: auto format (WebP/AVIF), auto quality and resized to 400px wide, so they load faster. Catalog covers
// (googleusercontent / ggpht with a size suffix) get the card size (fitCover; 2026-12-14 data usage).
export const imageUrl = (path: string): string => {
  const url = cloudinaryUrl(path, 'image', 'f_auto,q_auto,w_400/');
  return isSizedCover(url) ? fitCover(url, cardPx()) : url;
};

// ---------- catalog cover sizes (2026-12-14, "the app eats too much internet") ----------
// Every parser asked for 544 px at quality 90 for every slot (≈ 215 KB for one artist photo; a cold home = ~8–12 MB
// of covers). The image server makes any size on request (544 px JPEG 215 KB → 400 px 112 KB → 226 px 40 KB).
// Always JPEG (-rj): WebP (-rw) is 38 % smaller for photos stored as JPEG, but pictures stored as PNG come back as
// LOSSLESS WebP (one 226 px artist photo: WebP 105 KB vs JPEG 46 KB), and the URL doesn't tell which is which.
// Rules:
//  - one size for every small / medium slot (cards, rows, queue, player bar, lock screen: `cardPx`), so the same cover
//    is fetched once and comes from the cache everywhere else; big slots (Now Playing cover, page heroes): `largePx`;
//  - sizes follow the screen's pixel ratio (capped at 2×), JPEG quality 90 (Data saver: 1×, quality 75);
//  - never bigger than before (544).
const GOOGLE_COVER = /^https:\/\/[^/]*(googleusercontent\.com|ggpht\.com)\//i;
const SIZE_SUFFIX = /=(?:w\d+-h\d+|s\d+)((?:-[a-z0-9]+)*)$/i;
const BUCKETS = [60, 90, 120, 160, 226, 320, 400, 544];
const isSizedCover = (url: string): boolean => GOOGLE_COVER.test(url || '') && SIZE_SUFFIX.test(url);
const ratio = (): number => (dataSaverOn() ? 1 : Math.min(2, Math.max(1, (typeof devicePixelRatio === 'number' && devicePixelRatio) || 1)));
const bucket = (px: number): number => BUCKETS.find((b) => b >= px) ?? BUCKETS[BUCKETS.length - 1];
/** Device pixels for a slot of `css` CSS pixels. */
export const pxFor = (css: number): number => bucket(css * ratio());
/** Cards / rows / player bar / lock screen (a home card is ~150–180 CSS px). */
export const cardPx = (): number => pxFor(180);
/** Now Playing cover, page heroes. */
export const largePx = (): number => (dataSaverOn() ? 320 : 544);

/** A catalog cover at `px` device pixels, JPEG (other URLs unchanged). */
export function fitCover(url: string, px: number): string {
  if (!isSizedCover(url)) return url;
  const m = SIZE_SUFFIX.exec(url)!;
  const flags = (m[1] || '').split('-').filter((f) => f && !/^(l\d+|r[a-z])$/i.test(f)); // keep crop flags (-p, -c…)
  const n = Math.min(544, Math.round(px));
  return url.slice(0, m.index) + `=w${n}-h${n}` + flags.map((f) => '-' + f).join('') + `-l${dataSaverOn() ? 75 : 90}-rj`;
}

/** The big cover of a song (Now Playing, song page, visualizer disc). */
export const bigCover = (path: string): string => {
  const url = cloudinaryUrl(path, 'image', 'f_auto,q_auto,w_400/');
  return isSizedCover(url) ? fitCover(url, largePx()) : url;
};

/** A cover for a SMALL slot (list rows, chart caps, cloud orbs) at `px` device pixels (callers pass what a 2–3×
 *  phone needs): smaller on 1× screens and with Data saver. Other URLs are unchanged (imageUrl). */
export const coverAt = (path: string, px: number): string => {
  const url = cloudinaryUrl(path, 'image', 'f_auto,q_auto,w_400/');
  if (!isSizedCover(url)) return url;
  return fitCover(url, bucket(px * (ratio() / 2)));
};

// Used when a result has no cover art
export const FALLBACK_IMAGE =
  'data:image/svg+xml,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#3b2dbd"/><stop offset="1" stop-color="#9aa0ff"/></linearGradient></defs><rect width="100" height="100" fill="url(#g)"/><text x="50" y="62" font-size="40" text-anchor="middle" fill="#fff">♪</text></svg>'
  );
