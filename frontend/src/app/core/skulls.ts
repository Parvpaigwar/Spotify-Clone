// Marrow's skull art library: the covers a listener can pick for their own playlists (and the random default).
// Same list as backend/common/skulls.py (the server only accepts these "/theme/..." paths) — keep both in sync.
// Files: public/theme/pins/*.webp (Pinterest skeletons, backgrounds removed) + public/theme/*.png (the first art).

const PINS = [
  'candle-turntable', 'coffee-headphones', 'dancing-earbuds', 'dancing', 'flower-guitar', 'flower-headphones',
  'gold-headphones', 'headache-headphones', 'headphones-rock', 'hooded-headphones', 'hoodie-coffee',
  'moon-guitar', 'orange-headphones', 'real-headphones', 'red-earphones', 'red-headphones', 'ribcage-guitar',
  'sunglasses-headphones', 'vinyl-hands', 'vinyl-painting', 'vinyl-skull',
];
const ART = ['walkman', 'boombox', 'pinkskull', 'skeleton'];

export const SKULLS: readonly string[] = [...PINS.map((n) => `/theme/pins/${n}.webp`), ...ART.map((n) => `/theme/${n}.png`)];

export const isSkull = (src: string | null | undefined): boolean => !!src && SKULLS.includes(src);

export const randomSkull = (not?: string | null): string => {
  const pool = SKULLS.filter((s) => s !== not);
  return pool[Math.floor(Math.random() * pool.length)];
};

/** A stable skull for a playlist that has neither a cover nor songs yet (same id → same skull). */
export const skullFor = (id: number | string): string => {
  const n = [...String(id)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);
  return SKULLS[n % SKULLS.length];
};

/** The styling a cover needs: skull art sits on Marrow's dark gradient (cover--pin / cover--<art>), photos fill. */
export const coverClassFor = (src: string): string => {
  if (!src.startsWith('/theme/')) return 'cover--photo';
  const art = /^\/theme\/(walkman|boombox|pinkskull)\.png$/.exec(src)?.[1];
  return art ? `cover--skull cover--${art}` : 'cover--skull cover--pin';
};

/** A listener's own playlist cover: their image first, then the first song's thumbnail, then a skull. */
export const playlistCover = (pl: { id: number; image?: string; thumbnail?: string }): { image: string; coverClass: string } => {
  const image = pl.image || pl.thumbnail || skullFor(pl.id);
  return { image, coverClass: coverClassFor(image) };
};

/** An uploaded picture → a 400×400 centre-cropped JPEG data URL of at most 400 KB (the server's limit). */
export async function imageFileToCover(file: File, size = 400, maxBytes = 400 * 1024): Promise<string> {
  if (!file.type.startsWith('image/')) throw new Error('That file is not a picture.');
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    await img.decode().catch(() => {
      throw new Error("That picture couldn't be opened.");
    });
    const side = Math.min(img.naturalWidth, img.naturalHeight);
    if (!side) throw new Error("That picture couldn't be opened.");
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#0d0714'; // transparent PNGs land on Marrow's night, not on black JPEG noise
    ctx.fillRect(0, 0, size, size);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, size, size);
    for (const q of [0.85, 0.75, 0.65, 0.5, 0.35]) {
      const data = canvas.toDataURL('image/jpeg', q);
      if (((data.length - data.indexOf(',') - 1) * 3) / 4 <= maxBytes) return data;
    }
    throw new Error('That picture is too big even after shrinking it.');
  } finally {
    URL.revokeObjectURL(url);
  }
}
