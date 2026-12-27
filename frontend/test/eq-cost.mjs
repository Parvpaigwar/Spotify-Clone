// How much work the equalizer's Web Audio chain gives the audio thread (phone report 2026-12-27: "the sound breaks
// up while the app is in the background; pause / play fixes it for a while", equalizer on). Android starves a
// backgrounded app's audio thread, so a lighter chain glitches less. Bundles playback/equalizer/eq-graph.ts (this
// tree, and BASE=<git ref> for comparison, default origin/main) with esbuild, renders RENDER_S seconds of stereo
// noise through it in an OfflineAudioContext (48 kHz) in headless Chrome for typical settings, and reports the
// render time (ms, median of RUNS). Checks the lighter chain sounds the same (max sample difference vs the old one
// ≤ 1e-4) and that live settings changes stay audible (bypass swaps never leave the chain open).
// Run: CDP_PORT=9862 node --experimental-websocket test/eq-cost.mjs
import { execSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { launch, openPage } from "./cdp.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const SRC = join(here, "../src/app/playback/equalizer");
const BASE = process.env.BASE || "origin/main";
const RENDER_S = Number(process.env.RENDER_S || 60);
const RUNS = Number(process.env.RUNS || 3);

async function bundle(dir) {
  const r = await build({ entryPoints: [join(dir, "eq-graph.ts")], bundle: true, write: false, format: "iife", globalName: "EqMod", target: "es2022", logLevel: "silent" });
  return r.outputFiles[0].text;
}
const tmp = mkdtempSync(join(tmpdir(), "eqcost-"));
for (const f of ["eq-graph.ts", "eq-model.ts"]) {
  writeFileSync(join(tmp, f), execSync(`git show ${BASE}:frontend/src/app/playback/equalizer/${f}`, { cwd: join(here, "..", ".."), encoding: "utf8", maxBuffer: 1 << 24 }));
}
const NEW = await bundle(SRC);
const OLD = await bundle(tmp);

const browser = await launch(Number(process.env.CDP_PORT || 9862));
const page = await openPage(browser.port, { width: 800, height: 600 });
await page.goto("about:blank");

const BASE_S = `{ v: 1, on: true, eqOn: false, bands: 10, gains: [0,0,0,0,0,0,0,0,0,0], preset: 'flat', bassOn: false, bass: 0, virtOn: false, virt: 0, boostOn: false, boost: 0,
  limiter: { on: true, threshold: -3, ratio: 12, attack: 3, release: 250, postGain: 0 }, balance: { left: 100, right: 100 }, custom: [], auto: { on: false } }`;
const CASES = {
  "default (limiter on, flat bands)": {},
  "preset bands + limiter": { eqOn: true, gains: [5, 4, 2, 0, -1, -1, 0, 2, 3, 4] },
  "bands + bass + 3D + boost": { eqOn: true, gains: [5, 4, 2, 0, -1, -1, 0, 2, 3, 4], bassOn: true, bass: 50, virtOn: true, virt: 40, boostOn: true, boost: 30 },
  "balance only (master off)": { on: false, balance: { left: 70, right: 100 } },
  "balance hot (an ear above 100 %)": { eqOn: true, gains: [3, 2, 0, 0, 0, 0, 0, 0, 2, 3], balance: { left: 100, right: 130 } },
  "master off, balance even": { on: false },
};

const RUN = (code, settings) => `(async () => {
  ${code};
  const s = Object.assign(${BASE_S}, ${JSON.stringify(settings)});
  const make = (secs) => {
    const ctx = new OfflineAudioContext(2, 48000 * secs, 48000);
    const buf = ctx.createBuffer(2, 48000 * secs, 48000);
    let seed = 7; const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648) * 2 - 1;
    for (let c = 0; c < 2; c++) { const d = buf.getChannelData(c); for (let i = 0; i < d.length; i++) d[i] = rnd() * 0.3 * (0.6 + 0.4 * Math.sin(i / 4800)); }
    const src = ctx.createBufferSource(); src.buffer = buf;
    const input = ctx.createGain(), output = ctx.createGain();
    src.connect(input); output.connect(ctx.destination);
    new EqMod.EqGraph(ctx, input, output).apply(s);
    src.start();
    return ctx;
  };
  const times = [];
  for (let r = 0; r < ${RUNS}; r++) {
    const ctx = make(${RENDER_S});
    await new Promise((res) => setTimeout(res, 400)); // bypasses settle after 250 ms of wall time
    const t0 = performance.now();
    await ctx.startRendering();
    times.push(performance.now() - t0);
  }
  times.sort((a, b) => a - b);
  const ctx = make(3);
  await new Promise((res) => setTimeout(res, 400));
  const out = await ctx.startRendering();
  const sample = Array.from(out.getChannelData(0).subarray(48000, 96000)).concat(Array.from(out.getChannelData(1).subarray(48000, 96000)));
  return { ms: times[Math.floor(times.length / 2)], sample };
})()`;

let bad = 0;
console.log(`render ${RENDER_S} s of stereo noise at 48 kHz, median of ${RUNS} (ms; lower = less work for the audio thread)`);
for (const [name, settings] of Object.entries(CASES)) {
  const o = await page.evaluate(RUN(OLD, settings));
  const n = await page.evaluate(RUN(NEW, settings));
  let diff = 0, rms = 0;
  for (let i = 0; i < o.sample.length; i++) { diff = Math.max(diff, Math.abs(o.sample[i] - n.sample[i])); rms += n.sample[i] * n.sample[i]; }
  rms = Math.sqrt(rms / n.sample.length);
  const same = diff <= 1e-4 && rms > 0.01;
  if (!same) bad++;
  console.log(`${same ? "PASS" : "FAIL"}  ${name}: before ${o.ms.toFixed(0)} ms → after ${n.ms.toFixed(0)} ms (${((1 - n.ms / o.ms) * 100).toFixed(0)} % less); same sound: max diff ${diff.toExponential(1)}, rms ${rms.toFixed(3)}`);
}

const live = await page.evaluate(`(async () => {
  ${NEW};
  const ctx = new AudioContext();
  const osc = ctx.createOscillator(); osc.frequency.value = 220;
  const input = ctx.createGain(), output = ctx.createGain(), an = ctx.createAnalyser();
  osc.connect(input); output.connect(an); an.connect(ctx.destination);
  const g = new EqMod.EqGraph(ctx, input, output);
  const base = ${BASE_S};
  g.apply(base); osc.start(); await ctx.resume();
  const level = () => { const d = new Float32Array(2048); an.getFloatTimeDomainData(d); return Math.sqrt(d.reduce((a, x) => a + x * x, 0) / d.length); };
  const steps = [{ eqOn: true, gains: [6,5,3,0,0,0,0,2,3,4] }, { eqOn: false }, { bassOn: true, bass: 60 }, { bassOn: false }, { virtOn: true, virt: 50 }, { virtOn: false },
    { balance: { left: 60, right: 100 } }, { balance: { left: 100, right: 100 } }, { on: false }, { on: true }, { bands: 5, gains: [3,0,0,0,3] }, { limiter: Object.assign({}, base.limiter, { on: false }) }];
  const out = [];
  let s = base;
  for (const st of steps) { s = Object.assign({}, s, st); g.apply(s); await new Promise((r) => setTimeout(r, 120)); out.push(level()); await new Promise((r) => setTimeout(r, 300)); out.push(level()); }
  ctx.close();
  return { min: Math.min(...out.slice(1)), out: out.map((x) => +x.toFixed(3)) };
})()`);
const audible = live.min > 0.05;
if (!audible) bad++;
console.log(`${audible ? "PASS" : "FAIL"}  live settings changes stay audible (min level ${live.min.toFixed(3)}; ${live.out.join(" ")})`);
browser.close();
console.log(bad ? `${bad} failed` : "all passed");
process.exit(bad ? 1 : 0);
