// Decides where song and cover files are loaded from.
//
// - environment.cloudinaryCloudName not set (default): local files from public/songs and public/images.
// - environment.cloudinaryCloudName set: the same paths are loaded from Cloudinary's CDN.
//   "/songs/Believer.mp3" -> https://res.cloudinary.com/<cloud>/video/upload/songs/Believer.mp3
//   (Cloudinary stores audio under the "video" resource type.)
// - A full URL (https://...) in the song lists is always used as-is, so new songs can be
//   added on Cloudinary only, without putting the file in the repo.
import { environment } from '../../environments/environment';

const CLOUD_NAME = environment.cloudinaryCloudName;

const isFullUrl = (path: string) => /^(https?:\/\/|data:|blob:)/.test(path); // blob: = files picked on this device

const cloudinaryUrl = (path: string, resourceType: string, transformation = ''): string => {
  if (!CLOUD_NAME || isFullUrl(path)) return path;
  const publicPath = encodeURI(path.replace(/^\//, ''));
  return `https://res.cloudinary.com/${CLOUD_NAME}/${resourceType}/upload/${transformation}${publicPath}`;
};

export const songUrl = (path: string): string => cloudinaryUrl(path, 'video');

// Covers: auto format (WebP/AVIF), auto quality and resized to 400px wide, so they load faster
export const imageUrl = (path: string): string => cloudinaryUrl(path, 'image', 'f_auto,q_auto,w_400/');

/** A cover for a SMALL slot (list rows, chart caps, cloud orbs): catalog covers (googleusercontent "=wN-hN") are
 *  asked for at `px` instead of the 544 px every parser asks for, so a phone home decodes small bitmaps right after
 *  launch (2026-12-02 startup perf). Other URLs are unchanged (imageUrl). */
export const coverAt = (path: string, px: number): string => {
  const url = imageUrl(path);
  return url.includes('googleusercontent.com') ? url.replace(/=w\d+-h\d+/, `=w${px}-h${px}`) : url;
};

// Used when a result has no cover art
export const FALLBACK_IMAGE =
  'data:image/svg+xml,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#3b2dbd"/><stop offset="1" stop-color="#9aa0ff"/></linearGradient></defs><rect width="100" height="100" fill="url(#g)"/><text x="50" y="62" font-size="40" text-anchor="middle" fill="#fff">♪</text></svg>'
  );
