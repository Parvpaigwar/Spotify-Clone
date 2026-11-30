// The colour of a song's cover, for the phone Now Playing page background (each song gets its own tint).
// The cover is drawn small (32×32) on a canvas and its pixels grouped by hue; the heaviest vivid group wins
// (weighted by saturation × brightness, near-black / near-white / grey pixels mostly ignored), then it is turned
// into a dark, rich background tone. Needs CORS: every cover host Marrow uses answers `Access-Control-Allow-Origin: *`
// (i.ytimg.com, lh3.googleusercontent.com, yt3.ggpht.com, *.mzstatic.com, res.cloudinary.com) or is same-origin.
// Anything else (or a failed load / tainted canvas) → null, and the page keeps the mood colour.

const cache = new Map<string, string | null>();
const SIZE = 32;

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  r /= 255;
  g /= 255;
  b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, s, l];
}

function pick(data: Uint8ClampedArray): string | null {
  const buckets = Array.from({ length: 12 }, () => ({ w: 0, r: 0, g: 0, b: 0 }));
  let all = { w: 0, r: 0, g: 0, b: 0 };
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 128) continue;
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const [h, s, l] = rgbToHsl(r, g, b);
    all = { w: all.w + 1, r: all.r + r, g: all.g + g, b: all.b + b };
    if (l < 0.08 || l > 0.94 || s < 0.18) continue;
    const w = s * (1 - Math.abs(l - 0.5) * 1.2);
    const k = buckets[Math.floor(h / 30) % 12];
    k.w += w;
    k.r += r * w;
    k.g += g * w;
    k.b += b * w;
  }
  const best = buckets.reduce((a, b) => (b.w > a.w ? b : a));
  let r: number, g: number, b: number;
  if (best.w > 2) [r, g, b] = [best.r / best.w, best.g / best.w, best.b / best.w];
  else if (all.w) [r, g, b] = [all.r / all.w, all.g / all.w, all.b / all.w];
  else return null;
  const [h, s, l] = rgbToHsl(r, g, b);
  // dark, rich page tone: never neon, never muddy, always readable under white text
  const sat = Math.min(0.62, Math.max(best.w > 2 ? 0.32 : 0.1, s));
  const light = Math.min(0.34, Math.max(0.2, l * 0.6));
  return `hsl(${Math.round(h)} ${Math.round(sat * 100)}% ${Math.round(light * 100)}%)`;
}

/** The smallest version of a cover the image servers offer (the colour only needs 32 px): one tiny request instead
 *  of a second full-size download, which made image hosts answer 429 and covers go missing (2026-11-30). */
export function tinyCover(src: string): string {
  try {
    const u = new URL(src, location.href);
    if (/(^|\.)(googleusercontent\.com|ggpht\.com)$/i.test(u.hostname)) {
      // …=w544-h544-l90-rj / …=s120 → …=w32-h32
      return /=[a-z]\d[^/]*$/i.test(u.pathname) ? src.replace(/=[a-z]\d[^/?#]*(?=($|[?#]))/i, '=w32-h32') : `${src}=w32-h32`;
    }
    if (/(^|\.)ytimg\.com$/i.test(u.hostname)) return src.replace(/\/[a-z0-9_]+\.(jpg|webp)(?=($|[?#]))/i, '/default.$1');
    if (/(^|\.)mzstatic\.com$/i.test(u.hostname)) return src.replace(/\/\d+x\d+bb\./, '/32x32bb.');
    if (/^res\.cloudinary\.com$/i.test(u.hostname)) return src.replace(/\/upload\/(?:f_auto,q_auto,w_\d+\/)?/, '/upload/w_32,f_auto,q_auto/');
  } catch {}
  return src;
}

/** Dominant cover colour as a CSS colour, or null when it can't be read. Cached per image URL. */
export function coverColor(original: string | null | undefined): Promise<string | null> {
  if (!original) return Promise.resolve(null);
  if (cache.has(original)) return Promise.resolve(cache.get(original)!);
  const src = tinyCover(original);
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.decoding = 'async';
    const done = (value: string | null) => {
      cache.set(original, value); // failures too: a refused cover is not asked for again
      if (cache.size > 200) cache.delete(cache.keys().next().value!);
      resolve(value);
    };
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = SIZE;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) return done(null);
        ctx.drawImage(img, 0, 0, SIZE, SIZE);
        done(pick(ctx.getImageData(0, 0, SIZE, SIZE).data));
      } catch {
        done(null); // tainted canvas: the host doesn't allow CORS
      }
    };
    img.onerror = () => done(null);
    img.src = src;
  });
}
