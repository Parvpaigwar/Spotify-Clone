// Covers that fail to load (or songs with no cover at all) never show a broken-image icon.
// One capture-phase listener on the document handles every <img> in the app (cards, lists, player bar, Now Playing…):
//  1. a catalog cover (googleusercontent, "=w544-h544…") that fails is tried once more at another size; the image
//     server sometimes refuses a burst of requests (e.g. a 79-song playlist loading at once), a retry usually works;
//     A Marrow picture on Cloudinary (uploaded avatar / playlist cover, stored with a transformation such as
//     "f_auto,q_auto,c_fill,w_400,h_400") is retried once as the plain original (transformations can be refused);
//  2. still failing, or no URL at all → Marrow's skeleton cover (`img.is-cover-fallback`, styled in research.css).
// Decorative theme pictures (/theme/…) are left alone.
export const FALLBACK_COVER = '/theme/pins/vinyl-skull.webp';

const RETRIED = 'coverRetried';
const RESIZED = /=w\d+-h\d+/;
const CLOUDINARY_TRANSFORM = /^(https:\/\/res\.cloudinary\.com\/[^/]+\/image\/upload\/)[a-z0-9_,.:]*_[a-z0-9_,.:]*\//;

/** The one retry URL for a failing cover, or '' when there is none. */
const retryUrl = (src: string): string => {
  if (RESIZED.test(src)) return src.replace(RESIZED, '=w226-h226');
  if (CLOUDINARY_TRANSFORM.test(src)) return src.replace(CLOUDINARY_TRANSFORM, '$1');
  return '';
};

const ORIGINAL = 'coverOriginal';

const fallback = (img: HTMLImageElement, original = '') => {
  img.classList.add('is-cover-fallback');
  if (original) img.dataset[ORIGINAL] = original; // tried again when the network is back (retryFallenCovers)
  img.src = FALLBACK_COVER;
};

/** The network is back (2026-12-10): covers that fell back to the skeleton (most of them because the phone was
 *  offline) load their real picture again, each with its own retry + fallback. */
export function retryFallenCovers(doc: Document = document): number {
  let n = 0;
  doc.querySelectorAll<HTMLImageElement>('img.is-cover-fallback').forEach((img) => {
    const original = img.dataset[ORIGINAL];
    if (!original || n >= 300) return;
    n++;
    delete img.dataset[ORIGINAL];
    delete img.dataset[RETRIED];
    img.classList.remove('is-cover-fallback');
    img.src = original;
  });
  return n;
}

export function installImageFallback(doc: Document = document): void {
  doc.addEventListener(
    'error',
    (event) => {
      const img = event.target as HTMLImageElement;
      if (!(img instanceof HTMLImageElement)) return;
      const src = img.getAttribute('src') || '';
      // /theme/… includes the skeleton cover itself: if even that fails, stop here
      if (src.startsWith('/theme/') || src.startsWith('data:')) return;
      if (!src) return fallback(img);
      // Retry once per URL. The URL is remembered (not just "retried once"), because the app can set the same or a
      // new cover on this <img> again later (a re-render, the next song): that one must get its retry + fallback
      // too. A plain "already fell back" flag left it as a broken image with the song name as alt text.
      const retry = retryUrl(src);
      if (retry && retry !== src && img.dataset[RETRIED] !== retry) {
        img.dataset[RETRIED] = retry;
        img.src = retry;
        return;
      }
      fallback(img, src); // (after a retry, src is the retry URL: the same picture at another size)
    },
    true, // 'error' doesn't bubble: listen in the capture phase
  );
  // A cover that arrives later for the same <img> (next song) starts clean again
  doc.addEventListener(
    'load',
    (event) => {
      const img = event.target as HTMLImageElement;
      if (img instanceof HTMLImageElement && img.classList.contains('is-cover-fallback') && !img.src.endsWith(FALLBACK_COVER)) {
        img.classList.remove('is-cover-fallback');
        delete img.dataset[RETRIED];
        delete img.dataset[ORIGINAL];
      }
    },
    true,
  );
}
