// Generates the home graveyard's scenery SVGs (original procedural drawings, no outside art): bare trees with
// perched crows, an iron fence, grass tufts, stone grain, a flying crow. Output: public/theme/graveyard/*.svg
// Run: node scripts/theme-art/graveyard-svg.mjs public/theme/graveyard
import { writeFileSync } from "node:fs";
const OUT = process.argv[2];
let seed = 23;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const r2 = (n) => Math.round(n * 10) / 10;

// ---- bare trees: recursive tapered, bent branches as filled shapes; gnarled and lopsided ----
function tree(x, y, len, ang, w, depth, out, lean) {
  const x2 = x + Math.cos(ang) * len, y2 = y + Math.sin(ang) * len;
  const w2 = Math.max(0.5, w * 0.62);
  const nx = Math.cos(ang + Math.PI / 2), ny = Math.sin(ang + Math.PI / 2);
  const bend = (rnd() - 0.5) * len * 0.35;
  const cx = (x + x2) / 2 + nx * bend, cy = (y + y2) / 2 + ny * bend;
  out.push(`M${r2(x + nx * w / 2)} ${r2(y + ny * w / 2)}Q${r2(cx + nx * (w + w2) / 4)} ${r2(cy + ny * (w + w2) / 4)} ${r2(x2 + nx * w2 / 2)} ${r2(y2 + ny * w2 / 2)}L${r2(x2 - nx * w2 / 2)} ${r2(y2 - ny * w2 / 2)}Q${r2(cx - nx * (w + w2) / 4)} ${r2(cy - ny * (w + w2) / 4)} ${r2(x - nx * w / 2)} ${r2(y - ny * w / 2)}Z`);
  if (depth <= 0) return [[x2, y2, ang, depth]];
  let tips = [[x2, y2, ang, depth]];
  const kids = rnd() < 0.25 && depth < 5 ? 1 : 2;
  for (let k = 0; k < kids; k++) {
    const side = kids === 1 ? (rnd() - 0.5) : k === 0 ? -1 : 1;
    const spread = side * (0.35 + rnd() * 0.55);
    // limbs drift towards the lean side and a little up
    let a = ang + spread + lean * 0.12 + (rnd() - 0.5) * 0.25;
    if (Math.sin(a) > -0.1) a -= 0.5; // never droop below the horizontal
    tips = tips.concat(tree(x2, y2, len * (0.6 + rnd() * 0.14), a, w2, depth - 1, out, lean));
  }
  return tips;
}
const CROW = "M1 13C3 8 8 6 12 6.5C13 3.5 16 2.4 18.5 3.6L22 4.6L18.8 5.8C19 8.4 17.6 10.6 15.4 11.8C13.4 13.4 10.4 14.4 7.6 14.4L1.4 18.6L2.6 14.6Z";
const crow = (x, y, s, flip) =>
  `<g transform="translate(${r2(x)} ${r2(y)}) scale(${flip ? -s : s} ${s})${flip ? " translate(-22 0)" : ""}"><path d="${CROW}"/><path d="M10 14l-.6 4M13 13.6l.4 4.4" stroke="#0b0614" stroke-width="1.1" fill="none"/></g>`;
{
  const W = 1200, H = 320, paths = [], crows = [];
  const trunks = [
    [230, H - 18, 92, 14, 7, -0.6],
    [640, H - 22, 64, 9, 6, 0.8],
    [960, H - 16, 100, 16, 7, 0.5],
  ];
  for (const [x, y, len, w, d, lean] of trunks) {
    const tips = tree(x, y, len, -Math.PI / 2 + lean * 0.18, w, d, paths, lean);
    // a few crows perched on outer branches (pointing roughly sideways, high up)
    const perches = tips.filter(([, ty, a, dd]) => dd >= 2 && dd <= 3 && ty < H - len * 1.3 && ty > 20 && Math.abs(Math.cos(a)) > 0.45);
    perches.sort(() => rnd() - 0.5).slice(0, d > 6 ? 2 : 1).forEach(([tx, ty], i) => crows.push(crow(tx - 11, ty - 16, 0.95, (i + d) % 2 === 0)));
  }
  // distant mounds + far headstones / crosses at the horizon
  let far = `<path d="M0 ${H}V${H - 26}C120 ${H - 40} 220 ${H - 22} 340 ${H - 30}S600 ${H - 44} 720 ${H - 28}S900 ${H - 36} 1000 ${H - 30}S1150 ${H - 24} 1200 ${H - 26}V${H}Z"/>`;
  for (let i = 0; i < 17; i++) {
    const x = 30 + i * 68 + rnd() * 30, h = 10 + rnd() * 10, y = H - 28 - rnd() * 6;
    far += rnd() < 0.3
      ? `<path d="M${r2(x + 2)} ${r2(y)}v-${r2(h + 6)}h-4v-3h4v-4h3v4h4v3h-4v${r2(h + 6)}z"/>`
      : `<path d="M${r2(x)} ${r2(y)}v-${r2(h)}a${r2(5)} ${r2(5)} 0 0 1 ${r2(10)} 0v${r2(h)}z"/>`;
  }
  writeFileSync(`${OUT}/trees.svg`, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}"><g fill="#160d26">${far}</g><g fill="#0b0614">${paths.map((d) => `<path d="${d}"/>`).join("")}${crows.join("")}</g></svg>`);
  writeFileSync(`${OUT}/crow.svg`, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 20" width="40" height="20"><path fill="#0b0614" d="M20 12c-3-1-6-6-14-6 4 2 6 4 8 6-3 0-5 1-6 2 4-1 8-1 12 0 4-1 8-1 12 0-1-1-3-2-6-2 2-2 4-4 8-6-8 0-11 5-14 6z"/></svg>`);
}

// ---- iron fence: posts with spear tips, two rails, a finial post every 4 ----
{
  const W = 168, H = 92;
  let d = "";
  for (let i = 0; i < 8; i++) {
    const x = 8 + i * 21;
    d += `M${x - 1.4} ${H}V20h2.8V${H}z`; // bar
    d += `M${x} 9l4 9-4 3-4-3z`; // spear tip
  }
  d += `M0 28h${W}v3H0z M0 74h${W}v3H0z`; // rails
  d += `M0 ${H - 4}h${W}v4H0z`;
  // scroll curls between rails
  let curls = "";
  for (let i = 0; i < 8; i++) { const x = 18.5 + i * 21; curls += `<path d="M${x - 8} 40c4 0 8 3 8 8s4 8 8 8" fill="none" stroke="#0a0612" stroke-width="1.4"/>`; }
  writeFileSync(`${OUT}/fence.svg`, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}"><path fill="#0a0612" d="${d}"/>${curls}</svg>`);
}

// ---- grass tufts (two tones), a strip that repeats sideways ----
function grass(file, W, H, color, tip, n) {
  let blades = "";
  for (let i = 0; i < n; i++) {
    const x = rnd() * W, h = H * (0.35 + rnd() * 0.65), lean = (rnd() - 0.5) * 10, w = 1.6 + rnd() * 2.2;
    blades += `<path d="M${r2(x - w)} ${H}Q${r2(x + lean * 0.3)} ${r2(H - h * 0.6)} ${r2(x + lean)} ${r2(H - h)}Q${r2(x + lean * 0.4 + w * 0.4)} ${r2(H - h * 0.5)} ${r2(x + w)} ${H}z" fill="${rnd() < 0.25 ? tip : color}"/>`;
  }
  writeFileSync(`${OUT}/${file}`, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" preserveAspectRatio="none">${blades}</svg>`);
}
grass("grass-back.svg", 240, 22, "#141c1a", "#1d2a26", 120);
grass("grass-front.svg", 240, 30, "#18221e", "#2a3a32", 140);

// ---- stone grain: fine speckle + soft weathering stains (alpha only, laid over the stone colour) ----
writeFileSync(`${OUT}/stone-grain.svg`, `<svg xmlns="http://www.w3.org/2000/svg" width="180" height="180"><filter id="f" x="0" y="0"><feTurbulence type="fractalNoise" baseFrequency="0.85" numOctaves="3" seed="4" stitchTiles="stitch"/><feColorMatrix values="0 0 0 0 0.08  0 0 0 0 0.06  0 0 0 0 0.1  0 0 0 1.1 -0.45"/></filter><filter id="s" x="0" y="0"><feTurbulence type="fractalNoise" baseFrequency="0.035" numOctaves="2" seed="9" stitchTiles="stitch"/><feColorMatrix values="0 0 0 0 0.12  0 0 0 0 0.1  0 0 0 0 0.12  0 0 0 1.6 -0.75"/></filter><rect width="180" height="180" filter="url(#s)"/><rect width="180" height="180" filter="url(#f)"/></svg>`);
console.log("ok");
