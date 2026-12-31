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
const RENDER_S = Number(process.env.RENDER_S || 30);
const RUNS = Number(process.env.RUNS || 5);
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

if (process.env.ONLY_APP !== "1") await offlineTests();
page.close();

// ======================= Part 2: the app =======================
if (APP) await appTests();

browser.close();
const bad = results.filter((r) => !r.ok).length;
console.log(`${results.length - bad}/${results.length} passed`);
process.exit(bad ? 1 : 0);

async function offlineTests() {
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
    // wait for the context to actually run (a busy machine can take a moment)
    for (let k = 0; k < 50; k++) { const d = new Float32Array(2048); an.getFloatTimeDomainData(d); if (d.some((x) => Math.abs(x) > 0.05)) break; await new Promise((r) => setTimeout(r, 100)); }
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
  const makers = {
    chainOff: full({}),
    chainOn: full({ e8: { on: true, room: 35 } }),
    chainOnRoom0: full({ e8: { on: true, room: 0 } }),
    chainAllOn: full({ eqOn: true, gains: [5, 4, 2, 0, -1, -1, 0, 2, 3, 4], bassOn: true, bass: 50, boostOn: true, boost: 30 }),
    chainAllOn8d: full({ eqOn: true, gains: [5, 4, 2, 0, -1, -1, 0, 2, 3, 4], bassOn: true, bass: 50, boostOn: true, boost: 30, e8: { on: true, room: 35 } }),
    nothing,
    e8room35: e8(35),
    e8room0: e8(0),
    hrtf,
    convolver: conv,
  };
  // round-robin, fastest of the runs: other work on the machine only ever makes a run slower
  const best = {};
  for (let i = 0; i < runs; i++) for (const [k, make] of Object.entries(makers)) {
    const ctx = await make(); const t0 = performance.now(); await ctx.startRendering();
    best[k] = Math.min(best[k] ?? Infinity, Math.round(performance.now() - t0));
  }
  return best;
})()`);
console.log(`cost: render ${RENDER_S} s at 48 kHz, fastest of ${RUNS} interleaved runs (ms):`, JSON.stringify(COST));
console.log(`  full chain (limiter on, flat): 8D off ${COST.chainOff} → 8D on ${COST.chainOn} (room 0: ${COST.chainOnRoom0}); bands+bass+boost ${COST.chainAllOn} → +8D ${COST.chainAllOn8d}`);
console.log(`  stages alone (minus an empty graph ${COST.nothing}): 8D ${COST.e8room35 - COST.nothing} (room 0: ${COST.e8room0 - COST.nothing}); HRTF panner ${COST.hrtf - COST.nothing}; convolver room ${COST.convolver - COST.nothing}`);
check("8D stage is cheaper than a moving HRTF panner", COST.e8room35 < COST.hrtf, `${COST.e8room35} vs ${COST.hrtf} ms`);
}

async function appTests() {
  const newPage = async (opts) => {
    const page = await openPage(browser.port, opts);
    page.waitFor = async (expr, ms = 20000) => {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        const v = await page.evaluate(expr).catch(() => null);
        if (v) return v;
        await sleep(250);
      }
      return null;
    };
    page.snap = async (name) => writeFileSync(`${OUT}${name}.png`, Buffer.from(await page.screenshot(), "base64"));
    page.eq = (expr) => page.evaluate(`(() => { const E = window.__marrowEq; return ${expr}; })()`);
    return page;
  };
  const ready = (page) => page.waitFor(`document.querySelector('#youtubeBox') && window.__marrowEq && JSON.parse(localStorage.getItem('playSongDataLS') || '[]').length`, 30000);
  const boot = async (page) => {
    await page.goto(APP);
    await sleep(400);
    await page.evaluate(`fetch(${JSON.stringify(API)} + '/me/preferences', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ eq: null }) })`);
    await page.evaluate(`localStorage.clear(); localStorage.setItem('marrowModeLS', 'app')`);
    await page.goto(APP);
    await ready(page);
    await sleep(1200);
  };
  const playing = (page) => page.waitFor(`(() => { const a = document.getElementById('audioPlayer'); return !a.paused && a.currentTime > 0.5 && a.currentSrc; })()`, 30000);
  const play = async (page) => {
    await page.evaluate(`document.querySelector('.pauseButton').click()`);
    return playing(page);
  };
  const openSheet = async (page) => {
    await page.eq("E.open()");
    await page.waitFor(`document.querySelector('#eq8d')`, 5000);
    await page.evaluate(`document.getElementById('eq8d').scrollIntoView({ block: 'center' })`);
    await sleep(400);
  };
  const rect = (page, sel) => page.evaluate(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`);
  // L/R balance (dB) of what leaves the graph, sampled over `ms`
  const swing = async (page, ms) => {
    const vals = [];
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const e = await page.eq("E.ears()");
      if (e && e.left > 1e-4 && e.right > 1e-4) vals.push(20 * Math.log10(e.right / e.left));
      await sleep(120);
    }
    return { n: vals.length, min: +Math.min(...vals).toFixed(1), max: +Math.max(...vals).toFixed(1) };
  };

  // ---------- desktop ----------
  {
    const page = await newPage({ width: 1440, height: 900 });
    await boot(page);
    check("app: startup song plays", !!(await play(page)));
    check("app: 8D off by default, player not routed", (await page.eq("!E.settings().e8.on && !E.routed()")) === true);
    await openSheet(page);
    const card = await page.evaluate(`(() => { const c = document.getElementById('eq8d'); return { title: c.querySelector('.eq-fx-text b')?.textContent, hint: c.querySelector('.eq-fx-text small')?.textContent, presets: c.querySelectorAll('[data-e8preset]').length, shapes: c.querySelectorAll('[data-e8shape]').length, sliders: [...c.querySelectorAll('.eq-slider')].map(s => s.dataset.key) }; })()`);
    check("app: 8D card with switch, presets, movement and sliders", card.title === "8D sound" && /headphones/.test(card.hint) && card.presets >= 4 && card.shapes === 3 && card.sliders.join() === "e8:pace,e8:depth,e8:room", JSON.stringify(card));
    await page.snap("desktop-off");

    await page.evaluate(`document.getElementById('eq8dOn').click()`);
    const on = await page.waitFor(`(() => { const E = window.__marrowEq, g = E.graph(); return E.settings().e8.on && E.settings().on && E.routed() && g?.e8.running && g.e8.wet > 0.99 && g.e8.dry < 0.01 && !g.edges.e8dry; })()`, 8000);
    check("app: switch on → equalizer on, routed, 8D stage running (dry path dropped)", !!on, JSON.stringify(await page.eq("E.graph()?.e8")));
    check("app: status says 8D", /8D/.test(await page.evaluate(`document.getElementById('eqStatus').textContent`)));
    // a faster turn so a few seconds show the whole circle
    await page.evaluate(`document.querySelector('[data-e8preset="spin"]').click()`);
    await sleep(300);
    const sp = await page.eq("E.settings().e8");
    check("app: Fast spin preset sets speed 4 s, circle", sp.speed === 4 && sp.shape === "circle" && sp.depth === 100, JSON.stringify(sp));
    check("app: preset chip shows as active", await page.evaluate(`document.querySelector('[data-e8preset="spin"]').classList.contains('is-active')`));
    const sw = await swing(page, 4600);
    check("app: the music moves between the ears (live L/R balance swings)", sw.n > 10 && sw.max - sw.min > 10 && sw.max > 3 && sw.min < -3, JSON.stringify(sw));
    const ph1 = await page.eq("E.e8Phase()");
    await sleep(1000);
    const ph2 = await page.eq("E.e8Phase()");
    const dph = (((ph2 - ph1) % 1) + 1) % 1;
    check("app: the turn advances at the set speed (≈ 1/4 turn per second)", Math.abs(dph - 0.25) < 0.08, `${ph1?.toFixed(3)} → ${ph2?.toFixed(3)} (Δ ${dph.toFixed(3)})`);
    const dot = await page.evaluate(`document.querySelector('.eq-orbit-dot').style.transform`);
    await sleep(500);
    const dot2 = await page.evaluate(`document.querySelector('.eq-orbit-dot').style.transform`);
    check("app: orbit picture follows the sound", dot && dot !== dot2, `${dot} → ${dot2}`);
    // movement shape
    await page.evaluate(`document.querySelector('[data-e8shape="swing"]').click()`);
    await sleep(300);
    check("app: movement 'Side to side' saved", (await page.eq("E.settings().e8.shape")) === "swing" && (await page.evaluate(`document.querySelector('[data-e8shape="swing"]').getAttribute('aria-checked')`)) === "true");
    // keyboard on Speed: → = faster (one step = 0.5 s shorter)
    await page.evaluate(`document.querySelector('.eq-slider[data-key="e8:pace"]').focus()`);
    await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 });
    await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 });
    await sleep(200);
    const sp2 = await page.eq("E.settings().e8.speed");
    const txt = await page.evaluate(`document.querySelector('[data-out="e8:pace"]').textContent.trim()`);
    check("app: Speed slider → faster with the arrow key, shows seconds a turn", sp2 === 3.5 && txt === "3.5 s a turn", `4 → ${sp2} "${txt}"`);
    // mouse drag Room to ~80 %
    const r = await rect(page, '.eq-slider[data-key="e8:room"]');
    const y = r.y + r.h / 2;
    await page.send("Input.dispatchMouseEvent", { type: "mousePressed", x: r.x + r.w * 0.3, y, button: "left", clickCount: 1 });
    for (let k = 1; k <= 6; k++) {
      await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: r.x + r.w * (0.3 + 0.5 * (k / 6)), y, button: "left", buttons: 1 });
      await sleep(30);
    }
    await page.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: r.x + r.w * 0.8, y, button: "left", clickCount: 1 });
    await sleep(300);
    const room = await page.eq("E.settings().e8.room");
    check("app: drag Room → ~80 %", Math.abs(room - 80) <= 3, `${room}`);
    const lv = await page.waitFor(`(() => { const l = window.__marrowEq.level(); return l > 0.003 && l; })()`, 6000);
    check("app: routed output not silent with 8D", lv > 0.003, `rms ${lv?.toFixed(4)}`);
    await page.snap("desktop-on");
    await sleep(1500); // saved to the account (400 ms debounce)
    const saved = await page.evaluate(`(async () => { const r = await fetch(${JSON.stringify(API)} + '/me/preferences'); const j = await r.json(); return (j.preferences || j).eq?.e8; })()`);
    check("app: 8D settings saved on the account", saved?.on === true && saved.shape === "swing" && saved.speed === 3.5, JSON.stringify(saved));

    // reload: settings come back, the song is routed through 8D again
    await page.goto(APP);
    await ready(page);
    await sleep(1000);
    const back = await page.eq("E.settings().e8");
    check("app: after reload 8D settings kept", back.on && back.shape === "swing" && back.speed === 3.5 && Math.abs(back.room - 80) <= 3, JSON.stringify(back));
    await play(page);
    check("app: after reload the song plays through 8D", !!(await page.waitFor(`window.__marrowEq.graph()?.e8.running && window.__marrowEq.graph().e8.wet > 0.99`, 10000)));
    // next song: still 8D
    const before = await page.evaluate(`document.getElementById('audioPlayer').currentSrc`);
    await page.evaluate(`document.querySelector('#playingBar .forwardButton').click()`);
    const next = await page.waitFor(`(() => { const a = document.getElementById('audioPlayer'); return a.currentSrc !== ${JSON.stringify(before)} && !a.paused && a.currentTime > 0.5 && a.currentSrc; })()`, 30000);
    const ns = await page.eq("E.graph()?.e8");
    check("app: next song plays through 8D too", !!next && ns?.running && ns.wet > 0.99, JSON.stringify(ns));
    const sw2 = await swing(page, 3000);
    check("app: next song still moves between the ears", sw2.max - sw2.min > 6, JSON.stringify(sw2));

    // own preset keeps 8D: save it, switch 8D off, pick the preset → 8D back as saved
    await openSheet(page);
    await page.evaluate(`document.getElementById('eqSaveOpen').click()`);
    await page.waitFor(`document.getElementById('eqPresetName')`, 3000);
    await page.evaluate(`(() => { const i = document.getElementById('eqPresetName'); i.value = 'Spin mix'; i.dispatchEvent(new Event('input', { bubbles: true })); i.form.requestSubmit(); })()`);
    await sleep(300);
    await page.eq("E.setE8({ on: false })");
    await sleep(500);
    const id = await page.eq("E.settings().custom.find(p => p.name === 'Spin mix')?.id");
    await page.evaluate(`document.querySelector('[data-preset="${id}"]').click()`);
    await sleep(400);
    const cp = await page.eq("({ e8: E.settings().e8, running: E.graph()?.e8.running })");
    check("app: own preset saves 8D with it and brings it back", !!id && cp.e8.on && cp.e8.shape === "swing" && cp.e8.speed === 3.5 && cp.running, JSON.stringify(cp));
    await page.evaluate(`document.getElementById('eq8d').scrollIntoView({ block: 'center' })`);

    // off → stage gone, music goes on
    await page.evaluate(`document.getElementById('eq8dOn').click()`);
    await sleep(700);
    const off = await page.eq("({ g: E.graph(), s: E.settings() })");
    check("app: switch off → 8D stage stopped + dropped, dry path back, equalizer stays on", !off.s.e8.on && off.s.on && !off.g.e8.running && off.g.edges.e8dry === true && !("e8" in off.g.edges), JSON.stringify(off.g.e8));
    // (the song's own stereo may differ between the ears, so no L/R check here: the offline part proves off = as before)
    const adv = await page.evaluate(`(async () => { const a = document.getElementById('audioPlayer'); const t = a.currentTime; await new Promise(r => setTimeout(r, 1200)); return a.currentTime - t; })()`);
    check("app: off → no turn, music goes on", (await page.eq("E.e8Phase()")) === null && adv > 0.6, `advanced ${adv.toFixed(2)} s`);
    page.close();
  }

  // ---------- phones ----------
  for (const width of [390, 360]) {
    const page = await newPage({ width, height: 844, mobile: true });
    await boot(page);
    await play(page);
    await openSheet(page);
    await page.snap(`phone${width}-off`);
    const t = await rect(page, "#eq8dOn");
    await page.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: t.x + t.w / 2, y: t.y + t.h / 2 }] });
    await page.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    check(`${width}: tap the 8D switch → on + running`, !!(await page.waitFor(`window.__marrowEq.settings().e8.on && window.__marrowEq.graph()?.e8.running`, 8000)));
    const s1 = await rect(page, '[data-e8shape="eight"]');
    await page.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: s1.x + s1.w / 2, y: s1.y + s1.h / 2 }] });
    await page.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await sleep(300);
    check(`${width}: tap 'Figure eight'`, (await page.eq("E.settings().e8.shape")) === "eight");
    const small = await page.evaluate(`(() => { const bad = []; for (const [s, min] of [['#eq8d .eq-chip', 40], ['#eq8d .eq-seg button', 34], ['#eq8dOn', 28], ['#eq8d .eq-slider', 34]]) for (const e of document.querySelectorAll(s)) { const r = e.getBoundingClientRect(); if (r.height < min) bad.push(s + ':' + Math.round(r.height)); } return bad; })()`);
    check(`${width}: 8D touch targets big enough`, small.length === 0, JSON.stringify(small));
    const fit = await page.evaluate(`(() => { const c = document.getElementById('eq8d').getBoundingClientRect(); const seg = document.querySelector('#eq8d .eq-8d-shape').getBoundingClientRect(); const o = document.querySelector('.eq-orbit').getBoundingClientRect(); const s = document.querySelector('.eq-scroll'); const d = document.documentElement; return { seg: seg.right <= c.right + 0.5 && seg.left >= c.left - 0.5, orbit: o.width >= 140 && o.right <= c.right, doc: d.scrollWidth <= d.clientWidth, sheet: s.scrollWidth <= s.clientWidth }; })()`);
    check(`${width}: 8D card fits (movement buttons, orbit), no horizontal overflow`, fit.seg && fit.orbit && fit.doc && fit.sheet, JSON.stringify(fit));
    await sleep(600);
    await page.evaluate(`document.getElementById('eq8d').scrollIntoView({ block: 'center' })`);
    await sleep(300);
    await page.snap(`phone${width}-on`);
    // leave the shared guest account clean
    await page.evaluate(`fetch(${JSON.stringify(API)} + '/me/preferences', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ eq: null }) })`);
    page.close();
  }
}
