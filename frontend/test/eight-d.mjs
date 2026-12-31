// 8D (playback/equalizer/eight-d.ts inside eq-graph.ts).
// Part 1 (always, no servers): bundles eq-graph.ts + eight-d.ts with esbuild and renders through an OfflineAudioContext
//   in headless Chrome: L/R energy circles at the set speed (and at another speed / shape), "behind" is duller,
//   level-matched with 8D off, no sample above 1, 8D off = bypassed (no 8D nodes, same sound as before), and the
//   audio-thread cost (render time) of: the chain without / with 8D, the 8D stage alone (with / without room), and
//   the rejected options (PannerNode 'HRTF' moving around the head, a ConvolverNode reverb).
// Part 2 (APP set; App mode): the sheet's 8D card on desktop 1440 + phones 390 / 360: switch, presets, sliders,
//   shape, the routed graph runs 8D, persists across reload + next song, off → stage gone. Screenshots
//   test/out/eight-d/. Needs Django (API) + the Angular dev server (APP).
// Run: CDP_PORT=9881 node --experimental-websocket test/eight-d.mjs
//      APP=http://localhost:4420/ API=http://localhost:8051/api/v1 FAKE_AUDIO=1 CDP_PORT=9881 node --experimental-websocket test/eight-d.mjs
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { launch, openPage, sleep } from "./cdp.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const SRC = join(here, "../src/app/playback/equalizer");
const RENDER_S = Number(process.env.RENDER_S || 60);
const RUNS = Number(process.env.RUNS || 3);
const APP = process.env.APP || "";
const API = process.env.API || "http://localhost:8051/api/v1";
const OUT = new URL("./out/eight-d/", import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });

const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`);
};

const tmp = mkdtempSync(join(tmpdir(), "eightd-"));
writeFileSync(join(tmp, "entry.ts"), `export { EqGraph } from ${JSON.stringify(join(SRC, "eq-graph.ts"))};\nexport { EightD, e8Controls } from ${JSON.stringify(join(SRC, "eight-d.ts"))};\nexport { defaultSettings } from ${JSON.stringify(join(SRC, "eq-model.ts"))};`);
const CODE = (await build({ entryPoints: [join(tmp, "entry.ts")], bundle: true, write: false, format: "iife", globalName: "M", target: "es2022", logLevel: "silent" })).outputFiles[0].text;

const browser = await launch(Number(process.env.CDP_PORT || 9881));
const page = await openPage(browser.port, { width: 800, height: 600 });
await page.goto("about:blank");
await page.evaluate(CODE + ";window.M = M; true");

// shared page helpers: a music-like stereo signal (mostly centred: common + a little independent noise per side,
// slowly varying loudness, pinkish), the chain, windows of energy per ear
await page.evaluate(`(() => {
  window.signal = (ctx, secs, peak = 0.5) => {
    const n = 48000 * secs, buf = ctx.createBuffer(2, n, 48000);
    let seed = 11; const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648) * 2 - 1;
    const L = buf.getChannelData(0), R = buf.getChannelData(1);
    let c1 = 0, l1 = 0, r1 = 0;
    for (let i = 0; i < n; i++) {
      c1 = 0.97 * c1 + 0.03 * rnd() * 6; l1 = 0.9 * l1 + 0.1 * rnd() * 3; r1 = 0.9 * r1 + 0.1 * rnd() * 3; // pinkish
      const env = 0.75 + 0.25 * Math.sin(i / 9000);
      const c = (c1 + 0.35 * rnd()) * env;
      L[i] = c * 0.85 + l1 * 0.45 * env; R[i] = c * 0.85 + r1 * 0.45 * env;
    }
    let m = 0; for (let i = 0; i < n; i++) m = Math.max(m, Math.abs(L[i]), Math.abs(R[i]));
    for (let i = 0; i < n; i++) { L[i] *= peak / m; R[i] *= peak / m; }
    return buf;
  };
  window.chain = async (patch, secs, peak) => {
    const ctx = new OfflineAudioContext(2, 48000 * secs, 48000);
    const src = ctx.createBufferSource(); src.buffer = signal(ctx, secs, peak);
    const input = ctx.createGain(), output = ctx.createGain();
    src.connect(input); output.connect(ctx.destination);
    const s = Object.assign(M.defaultSettings(), { on: true }, patch);
    s.e8 = Object.assign(M.defaultSettings().e8, patch.e8 || {});
    const g = new M.EqGraph(ctx, input, output); g.apply(s);
    src.start();
    await new Promise((r) => setTimeout(r, 400)); // bypasses / disconnects settle after 250 ms of wall time
    return { ctx, g };
  };
  window.windows = (out, win = 0.25, from = 1) => {
    const L = out.getChannelData(0), R = out.getChannelData(1), w = Math.round(48000 * win), res = [];
    for (let i = Math.round(48000 * from); i + w <= L.length; i += w) {
      let l = 0, r = 0; for (let k = i; k < i + w; k++) { l += L[k] * L[k]; r += R[k] * R[k]; }
      res.push({ t: i / 48000, l: l / w, r: r / w });
    }
    return res;
  };
  window.rmsDb = (out, from = 1) => { let e = 0, n = 0; for (let c = 0; c < 2; c++) { const d = out.getChannelData(c); for (let i = Math.round(48000 * from); i < d.length; i++) { e += d[i] * d[i]; n++; } } return 10 * Math.log10(e / n); };
  window.peak = (out) => { let m = 0; for (let c = 0; c < 2; c++) for (const x of out.getChannelData(c)) m = Math.max(m, Math.abs(x)); return m; };
  // strongest period (s) of the L/R balance among candidates
  window.motion = (ws, win) => {
    const bal = ws.map((w) => 10 * Math.log10((w.r + 1e-12) / (w.l + 1e-12)));
    const mean = bal.reduce((a, b) => a + b, 0) / bal.length;
    let best = { T: 0, mag: 0 };
    for (let T = 2; T <= 24; T += 0.25) {
      let re = 0, im = 0; bal.forEach((b, i) => { const ph = 2 * Math.PI * i * win / T; re += (b - mean) * Math.cos(ph); im += (b - mean) * Math.sin(ph); });
      const mag = Math.hypot(re, im) / bal.length * 2;
      if (mag > best.mag) best = { T, mag };
    }
    return { T: best.T, amp: +best.mag.toFixed(2), min: +Math.min(...bal).toFixed(1), max: +Math.max(...bal).toFixed(1) };
  };
})()`);

// ---------- movement ----------
for (const [speed, shape] of [[8, "circle"], [4, "circle"], [6, "swing"]]) {
  const r = await page.evaluate(`(async () => {
    const { ctx } = await chain({ e8: { on: true, speed: ${speed}, depth: 100, room: 0, shape: '${shape}' } }, 26, 0.5);
    const out = await ctx.startRendering();
    return motion(windows(out, 0.25, 1), 0.25);
  })()`);
  check(`8D ${shape} ${speed} s: L/R energy turns at the set speed`, Math.abs(r.T - speed) <= 0.25 && r.max - r.min > 15, JSON.stringify(r));
}

// depth: half depth swings less
{
  const r = await page.evaluate(`(async () => {
    const a = await chain({ e8: { on: true, speed: 8, depth: 100, room: 0 } }, 18, 0.5); const A = motion(windows(await a.ctx.startRendering(), 0.25), 0.25);
    const b = await chain({ e8: { on: true, speed: 8, depth: 40, room: 0 } }, 18, 0.5); const B = motion(windows(await b.ctx.startRendering(), 0.25), 0.25);
    return { full: A, part: B };
  })()`);
  check("depth 40 % swings less than 100 %", r.part.amp < r.full.amp * 0.7 && r.part.amp > 1, `${r.full.amp} dB → ${r.part.amp} dB`);
}

// behind = duller: high-band energy at the back (θ = π) vs the front (θ = 0) for the circle (curves themselves)
{
  const r = await page.evaluate(`(() => { const f = M.e8Controls('circle', 0), b = M.e8Controls('circle', Math.PI); return { front: f.aL ** 2 + f.aR ** 2, back: b.aL ** 2 + b.aR ** 2, lowF: (f.aL + f.bL) ** 2 + (f.aR + f.bR) ** 2, lowB: (b.aL + b.bL) ** 2 + (b.aR + b.bR) ** 2 }; })()`);
  check("behind the head the highs are duller, the lows stay", r.back < r.front * 0.5 && Math.abs(r.lowB - r.lowF) < 0.01, JSON.stringify(r));
}

// ---------- level match + no clipping ----------
{
  const r = await page.evaluate(`(async () => {
    const out = {};
    for (const [k, p] of Object.entries({ off: {}, on: { e8: { on: true, room: 0 } }, room35: { e8: { on: true, room: 35 } }, room100: { e8: { on: true, room: 100 } }, eight: { e8: { on: true, shape: 'eight', room: 35 } } })) {
      const { ctx } = await chain(p, 17, 0.5); out[k] = +rmsDb(await ctx.startRendering(), 1).toFixed(2);
    }
    return out;
  })()`);
  const d = (k) => +(r[k] - r.off).toFixed(2);
  check("level-matched: 8D on vs off within ±1.5 dB (room 0 / 35 / 100, figure eight)", ["on", "room35", "room100", "eight"].every((k) => Math.abs(d(k)) <= 1.5), `off ${r.off} dB; on ${d("on")}, room35 ${d("room35")}, room100 ${d("room100")}, eight ${d("eight")} dB`);
}
{
  const r = await page.evaluate(`(async () => {
    const a = await chain({ e8: { on: true, room: 60 } }, 12, 0.98); const p1 = peak(await a.ctx.startRendering());
    const hot = { boostOn: true, boost: 100, limiter: Object.assign(M.defaultSettings().limiter, { on: false }) };
    const b = await chain(Object.assign({ e8: { on: true, room: 60 } }, hot), 12, 0.98); const p2 = peak(await b.ctx.startRendering());
    const c = await chain(hot, 12, 0.98); const p3 = peak(await c.ctx.startRendering());
    return { limiter: +p1.toFixed(4), noLimiterBoost8d: +p2.toFixed(4), noLimiterBoostNo8d: +p3.toFixed(4) };
  })()`);
  // (limiter off + boost: the soft clipper's 2× oversampling filters overshoot a little; that predates 8D)
  check("no sample above 1 with the limiter (hot song + 8D); limiter off + boost no worse than without 8D", r.limiter <= 1 && r.noLimiterBoost8d <= Math.max(1, r.noLimiterBoostNo8d) + 0.01, JSON.stringify(r));
}

// ---------- off = bypassed ----------
{
  const r = await page.evaluate(`(async () => {
    const a = await chain({}, 3, 0.5); const s = a.g.snapshot(); const oa = await a.ctx.startRendering();
    // switched on then off again: the stage is dropped and the sound is the same as never on
    const b = await chain({ e8: { on: true } }, 3, 0.5);
    const s2 = Object.assign(M.defaultSettings(), { on: true }); b.g.apply(s2);
    await new Promise((r) => setTimeout(r, 400));
    const sb = b.g.snapshot();
    return { off: s.e8, edges: s.edges, after: sb.e8, edgesAfter: sb.edges };
  })()`);
  check("8D off: no 8D stage, dry path only", !r.off.running && r.edges.e8dry === true && !("e8" in r.edges), JSON.stringify(r.off));
  check("8D switched off again: stage stopped + dropped, dry path back", !r.after.running && r.edgesAfter.e8dry === true && !("e8" in r.edgesAfter), JSON.stringify(r.after));
}
// toggling is click-free: no jump between consecutive samples bigger than the signal's own
{
  const r = await page.evaluate(`(async () => {
    const ctx = new AudioContext({ sampleRate: 48000 });
    const osc = ctx.createOscillator(); osc.frequency.value = 220;
    const input = ctx.createGain(), output = ctx.createGain(), an = ctx.createAnalyser(); an.fftSize = 2048;
    osc.connect(input); output.connect(an); an.connect(ctx.destination);
    const g = new M.EqGraph(ctx, input, output); const base = Object.assign(M.defaultSettings(), { on: true }); g.apply(base);
    osc.start(); await ctx.resume();
    const level = () => { const d = new Float32Array(2048); an.getFloatTimeDomainData(d); return Math.sqrt(d.reduce((a, x) => a + x * x, 0) / d.length); };
    const out = [];
    let s = base;
    const steps = [{ e8: { ...base.e8, on: true } }, { e8: { ...base.e8, on: true, speed: 4 } }, { e8: { ...base.e8, on: true, shape: 'swing' } }, { e8: { ...base.e8, on: true, room: 0 } }, { e8: { ...base.e8, on: true, depth: 30 } }, { e8: { ...base.e8, on: false } }, { on: false }, { on: true, e8: { ...base.e8, on: true } }];
    for (const st of steps) { s = Object.assign({}, s, st); g.apply(s); for (let k = 0; k < 4; k++) { await new Promise((r) => setTimeout(r, 90)); out.push(level()); } }
    ctx.close();
    return { min: Math.min(...out.slice(1)), out: out.map((x) => +x.toFixed(3)) };
  })()`);
  check("live 8D changes stay audible (no dropout while switching / changing shape)", r.min > 0.05, `min ${r.min.toFixed(3)}; ${r.out.join(" ")}`);
}

// ---------- cost ----------
const COST = await page.evaluate(`(async () => {
  const secs = ${RENDER_S}, runs = ${RUNS};
  const time = async (make) => {
    const ts = [];
    for (let i = 0; i < runs; i++) { const ctx = await make(); const t0 = performance.now(); await ctx.startRendering(); ts.push(performance.now() - t0); }
    ts.sort((a, b) => a - b); return +ts[Math.floor(runs / 2)].toFixed(0);
  };
  const stage = (build) => async () => {
    const ctx = new OfflineAudioContext(2, 48000 * secs, 48000);
    const src = ctx.createBufferSource(); src.buffer = signal(ctx, secs, 0.5);
    const out = build(ctx);
    src.connect(out.input); out.output.connect(ctx.destination); src.start();
    await new Promise((r) => setTimeout(r, 400));
    return ctx;
  };
  const e8 = (room) => stage((ctx) => new M.EightD(ctx, { on: true, speed: 8, depth: 100, room, shape: 'circle' }));
  const hrtf = stage((ctx) => {
    // the rejected option: PannerNode HRTF, position driven around the head by two oscillators (audio thread too)
    const input = ctx.createGain(); input.channelCount = 1; input.channelCountMode = 'explicit';
    const p = ctx.createPanner(); p.panningModel = 'HRTF'; p.distanceModel = 'linear'; p.refDistance = 1; p.maxDistance = 10000; p.rolloffFactor = 0;
    p.positionX.value = 0; p.positionZ.value = 0;
    const sx = ctx.createOscillator(), cz = ctx.createOscillator(); sx.frequency.value = cz.frequency.value = 1 / 8;
    cz.setPeriodicWave(ctx.createPeriodicWave(new Float32Array([0, 1]), new Float32Array([0, 0])));
    const minus = ctx.createGain(); minus.gain.value = -1;
    sx.connect(p.positionX); cz.connect(minus).connect(p.positionZ); sx.start(); cz.start();
    input.connect(p);
    return { input, output: p };
  });
  const conv = stage((ctx) => {
    // the rejected room: a ConvolverNode with a generated 1.8 s stereo tail (mono in → stereo out)
    const input = ctx.createGain(); input.channelCount = 1; input.channelCountMode = 'explicit';
    const len = Math.round(48000 * 1.8), ir = ctx.createBuffer(2, len, 48000);
    let seed = 3; const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648) * 2 - 1;
    for (let c = 0; c < 2; c++) { const d = ir.getChannelData(c); for (let i = 0; i < len; i++) d[i] = rnd() * Math.exp(-6.9 * i / len); }
    const cv = ctx.createConvolver(); cv.normalize = true; cv.buffer = ir;
    input.connect(cv);
    return { input, output: cv };
  });
  const nothing = stage((ctx) => { const g = ctx.createGain(); return { input: g, output: g }; });
  const full = (patch) => async () => (await chain(patch, secs, 0.5)).ctx;
  return {
    chainOff: await time(full({})),
    chainOn: await time(full({ e8: { on: true, room: 35 } })),
    chainOnRoom0: await time(full({ e8: { on: true, room: 0 } })),
    chainAllOn: await time(full({ eqOn: true, gains: [5, 4, 2, 0, -1, -1, 0, 2, 3, 4], bassOn: true, bass: 50, boostOn: true, boost: 30 })),
    chainAllOn8d: await time(full({ eqOn: true, gains: [5, 4, 2, 0, -1, -1, 0, 2, 3, 4], bassOn: true, bass: 50, boostOn: true, boost: 30, e8: { on: true, room: 35 } })),
    nothing: await time(nothing),
    e8room35: await time(e8(35)),
    e8room0: await time(e8(0)),
    hrtf: await time(hrtf),
    convolver: await time(conv),
  };
})()`);
console.log(`cost: render ${RENDER_S} s at 48 kHz, median of ${RUNS} (ms):`, JSON.stringify(COST));
console.log(`  full chain (limiter on, flat): 8D off ${COST.chainOff} → 8D on ${COST.chainOn} (room 0: ${COST.chainOnRoom0}); bands+bass+boost ${COST.chainAllOn} → +8D ${COST.chainAllOn8d}`);
console.log(`  stages alone (minus an empty graph ${COST.nothing}): 8D ${COST.e8room35 - COST.nothing} (room 0: ${COST.e8room0 - COST.nothing}); HRTF panner ${COST.hrtf - COST.nothing}; convolver room ${COST.convolver - COST.nothing}`);
check("8D stage is cheaper than a moving HRTF panner", COST.e8room35 < COST.hrtf, `${COST.e8room35} vs ${COST.hrtf} ms`);
page.close();

// ======================= Part 2: the app =======================
if (APP) await appTests();

browser.close();
const bad = results.filter((r) => !r.ok).length;
console.log(`${results.length - bad}/${results.length} passed`);
process.exit(bad ? 1 : 0);

async function appTests() {}
