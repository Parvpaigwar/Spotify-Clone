// Covers that fail to load (or songs with no cover at all) never show a broken-image icon.
// One capture-phase listener on the document handles every <img> in the app (cards, lists, player bar, Now Playing…):
//  1. a catalog cover (googleusercontent, "=w544-h544…") that fails is tried once more at another size; the image
//     server sometimes refuses a burst of requests (e.g. a 79-song playlist loading at once), a retry usually works;
//  2. still failing, or no URL at all → Marrow's skeleton cover (`img.is-cover-fallback`, styled in research.css).
// Decorative theme pictures (/theme/…) are left alone.
export const FALLBACK_COVER = '/theme/pins/vinyl-skull.webp';

const RETRIED = 'coverRetried';
const RESIZED = /=w\d+-h\d+/;

const fallback = (img: HTMLImageElement) => {
  if (img.classList.contains('is-cover-fallback')) return; // the fallback itself failed: stop here
  img.classList.add('is-cover-fallback');
  img.src = FALLBACK_COVER;
};

export function installImageFallback(doc: Document = document): void {
  doc.addEventListener(
    'error',
    (event) => {
      const img = event.target as HTMLImageElement;
      if (!(img instanceof HTMLImageElement)) return;
      const src = img.getAttribute('src') || '';
      if (src.startsWith('/theme/') || src.startsWith('data:')) return;
      if (!src) return fallback(img);
      if (!img.dataset[RETRIED] && RESIZED.test(src)) {
        img.dataset[RETRIED] = '1';
        img.src = src.replace(RESIZED, '=w226-h226');
        return;
      }
      fallback(img);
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
      }
    },
    true,
  );
}
