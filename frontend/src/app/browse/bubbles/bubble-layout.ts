// Packed circle layout of a bubble cloud (bubble-cloud.component.ts): deterministic (same songs + weights + box →
// same picture), computed once per data / size change and cached, so a page re-render or a cloud scrolled back in
// costs nothing. Moved here from home-viz/song-cloud.component.ts (2026-12-02) so the song cloud "Your top bones"
// and the bubble home style share it.

export interface BubbleSpot {
  /** String id of the song (or item). */
  id: string;
  weight: number;
  size: number;
  x: number;
  y: number;
}

const cache = new Map<string, BubbleSpot[]>();
const CACHE_MAX = 80;

/** Covers sized by weight so together they fill about half of the box, biggest first from the middle outwards
 *  along a golden-angle spiral that covers the whole (elliptical) box; each takes the first free spot. Too tight
 *  → everything a bit smaller and again. `items` = most weight first. */
export function packBubbles(items: { id: string; weight: number }[], box: { w: number; h: number }): BubbleSpot[] {
  const { w, h } = box;
  if (!w || !h || !items.length) return [];
  const key = `${w}x${h}|${items.map((i) => `${i.id}:${i.weight.toFixed(3)}`).join(',')}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const out = pack(items, w, h);
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!);
  cache.set(key, out);
  return out;
}

/** Spots along the golden-angle spiral as unit offsets (computed once; `pack` scales them to the box). From the
 *  startup perf work (2026-12-02): with squared distances the 28-orb phone layout went 131 → 17 ms. */
const SPOTS = 2400;
let spiralTable: { ux: Float64Array; uy: Float64Array } | null = null;
function spiral(): { ux: Float64Array; uy: Float64Array } {
  if (spiralTable) return spiralTable;
  const ux = new Float64Array(SPOTS);
  const uy = new Float64Array(SPOTS);
  for (let k = 0; k < SPOTS; k++) {
    const a = k * 2.39996; // golden angle
    const d = Math.sqrt(k / SPOTS);
    ux[k] = Math.cos(a) * d;
    uy[k] = Math.sin(a) * d;
  }
  return (spiralTable = { ux, uy });
}

function pack(items: { id: string; weight: number }[], w: number, h: number): BubbleSpot[] {
  const gap = w < 500 ? 10 : 14; // > twice the drift, so drifting covers never touch
  const f = items.map(({ weight }) => 0.42 + 0.58 * Math.pow(weight, 0.9));
  const sumSq = f.reduce((a, v) => a + v * v, 0);
  let big = Math.min(w < 500 ? 120 : 170, h * 0.46, Math.sqrt((0.5 * w * h) / ((Math.PI / 4) * sumSq)));
  const { ux, uy } = spiral();
  for (let tries = 0; tries < 14; tries++, big *= 0.94) {
    const placed: BubbleSpot[] = [];
    let ok = true;
    for (let n = 0; n < items.length; n++) {
      const size = Math.round(big * f[n]);
      const r = size / 2;
      let spot: { x: number; y: number } | null = null;
      for (let k = 0; k < SPOTS && !spot; k++) {
        const cx = w / 2 + ux[k] * (w / 2 - r);
        const cy = h / 2 + uy[k] * (h / 2 - r);
        if (cx - r < 0 || cx + r > w || cy - r < 0 || cy + r > h) continue;
        let free = true;
        for (const p of placed) {
          const pr = p.size / 2;
          const dx = p.x + pr - cx;
          const dy = p.y + pr - cy;
          const min = pr + r + gap;
          if (dx * dx + dy * dy < min * min) {
            free = false;
            break;
          }
        }
        if (free) spot = { x: cx - r, y: cy - r };
      }
      if (!spot) {
        ok = false;
        break;
      }
      placed.push({ id: items[n].id, weight: items[n].weight, size, x: Math.round(spot.x), y: Math.round(spot.y) });
    }
    if (ok) return placed;
  }
  // never fits (a very small box): a plain grid of small covers, so every song is still there
  const size = Math.round(Math.max(28, big * 0.5));
  const cols = Math.max(1, Math.floor(w / (size + gap)));
  return items.map(({ id, weight }, i) => ({ id, weight, size, x: (i % cols) * (size + gap), y: Math.floor(i / cols) * (size + gap) }));
}
