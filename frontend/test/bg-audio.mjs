// Background playback with the equalizer (phone report 2026-12-27: "while a song plays in the background and I
// switch apps the sound gets disturbed / breaks up; pause + play fixes it for a while, then it starts again";
// the developer's phone had the equalizer on). Chrome can't starve an audio thread the way Android does, so this
// checks what the app controls while it is hidden, on a phone-like profile:
//   - the page is made hidden (document.visibilityState / visibilitychange faked, like the app in the background)
//     with the CPU throttled (CPU=6×) and CapacitorHttp-like range fetches (window.__marrowNativeHttp);
//   - EQ=on (equalizer routed through Web Audio) | off; the song must keep playing without a 'waiting' (buffer ran
//     dry), the playhead must follow the wall clock, the byte stream must keep ≥ MIN_AHEAD s buffered while hidden,
//     the AudioContext must stay 'running', and the routed chain must only hold the stages that change the sound
//     (eq-graph.ts bypasses, window.__marrowEq.graph().edges).
// Also prints the AudioContext's playoutStats (dropouts) where Chrome has them.
// Run (Django + dev server with the /__yt proxy):
//   APP=http://localhost:4403/ CDP_PORT=9864 MOBILE=1 EQ=on [E8=1] node --experimental-websocket test/bg-audio.mjs
import { launch, openPage, sleep } from "./cdp.mjs";

const APP = process.env.APP || "http://localhost:4403/";
const MOBILE = process.env.MOBILE === "1";
const EQ = (process.env.EQ || "on") === "on";
const HIDE_S = Number(process.env.HIDE_S || 60);
const CPU = Number(process.env.CPU || 6);
const MIN_AHEAD = Number(process.env.MIN_AHEAD || 20);

const INIT = `(() => {
  window.__bgHidden = false;
  Object.defineProperty(Document.prototype, 'visibilityState', { configurable: true, get() { return window.__bgHidden ? 'hidden' : 'visible'; } });
  Object.defineProperty(Document.prototype, 'hidden', { configurable: true, get() { return window.__bgHidden; } });
  window.__bgSet = (h) => { window.__bgHidden = h; document.dispatchEvent(new Event('visibilitychange')); };
  const f = window.fetch;
  window.__marrowNativeHttp = async (req) => {
    await new Promise((r) => setTimeout(r, 150 + Math.random() * 150));
    const res = await f(req.url, { credentials: 'omit', headers: req.headers });
    const buf = new Uint8Array(await res.arrayBuffer());
    let s = ''; for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
    const headers = {}; res.headers.forEach((v, k) => (headers[k] = v));
    return { status: res.status, headers, data: btoa(s) };
  };
})()`;

const browser = await launch(Number(process.env.CDP_PORT || 9864));
const page = await openPage(browser.port, MOBILE ? { width: 390, height: 844, mobile: true, init: INIT } : { width: 1440, height: 900, init: INIT });
const waitFor = async (expr, ms = 30000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await page.evaluate(expr).catch(() => null);
    if (v) return v;
    await sleep(250);
  }
  return null;
};
const results = [];
const check = (name, ok, info = "") => {
  results.push(ok);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${info ? "  " + info : ""}`);
};

const EQ_ON = { v: 1, on: true, eqOn: true, bands: 10, gains: [5, 4, 2, 0, -1, -1, 0, 2, 3, 4], preset: "custom", limiter: { on: true } };
// E8=1: 8D on as well (its movement = audio-thread automation curves: must keep turning while hidden)
if (process.env.E8 === "1") EQ_ON.e8 = { on: true, speed: 8, depth: 100, room: 35, shape: "circle" };
await page.goto(APP);
await sleep(500);
await page.evaluate(`localStorage.clear(); localStorage.setItem('marrowModeLS', 'app');` + (EQ ? `localStorage.setItem('marrowEqLS', ${JSON.stringify(JSON.stringify(EQ_ON))});` : ""));
await page.goto(APP);
if (!(await waitFor(`document.querySelectorAll('.App__section-grid-item[data-song-id^="yt:"]:not(.hv-marker)').length >= 4`, 60000))) throw new Error("no catalog songs");
await sleep(2500);
await page.evaluate(`[...document.querySelectorAll('.App__section-grid-item[data-song-id^="yt:"]:not(.hv-marker):not(.hv-flow-item)')].find((c) => { const r = c.getBoundingClientRect(); return r.width > 40 && r.height > 40; }).click()`);
check("song plays", !!(await waitFor(`(() => { const a = document.getElementById('audioPlayer'); return !a.paused && a.currentTime > 1; })()`, 30000)));
await sleep(8000);
if (EQ) check("equalizer routed", !!(await waitFor(`!!(window.__marrowEq && window.__marrowEq.graph())`, 10000)));

await page.send("Emulation.setCPUThrottlingRate", { rate: CPU });
const r = await page.evaluate(`new Promise((done) => {
  const a = document.getElementById('audioPlayer');
  const ctx = (window.__marrowEq && window.__marrowEq.context && window.__marrowEq.context()) || null;
  const ps = () => ctx && ctx.playoutStats ? { ev: ctx.playoutStats.fallbackFramesEvents, ms: ctx.playoutStats.fallbackFramesDuration } : null;
  const stats0 = ps();
  let waiting = 0, states = [], minAhead = 1e9, lagMax = 0, last = performance.now();
  const onW = () => waiting++;
  a.addEventListener('waiting', onW);
  if (ctx) ctx.addEventListener('statechange', () => states.push(ctx.state));
  window.__bgSet(true);
  const t0 = performance.now(), p0 = a.currentTime;
  const iv = setInterval(() => {
    const now = performance.now();
    lagMax = Math.max(lagMax, now - last - 250); last = now;
    const b = a.buffered; let ahead = 0;
    for (let i = 0; i < b.length; i++) if (b.start(i) <= a.currentTime + 0.3 && b.end(i) > a.currentTime) ahead = b.end(i) - a.currentTime;
    const left = (a.duration || 1e9) - a.currentTime;
    if (now - t0 > 5000 && left > ${MIN_AHEAD} + 1) minAhead = Math.min(minAhead, ahead); // (not at the song's end)
    if (now - t0 > ${HIDE_S * 1000} || a.ended) {
      clearInterval(iv);
      a.removeEventListener('waiting', onW);
      window.__bgSet(false);
      const wall = (now - t0) / 1000, played = a.currentTime - p0, st = ps();
      done({ waiting, states, ctxState: ctx ? ctx.state : null, minAhead: +minAhead.toFixed(1), lagMax: Math.round(lagMax), wall: +wall.toFixed(1), played: +played.toFixed(1), paused: a.paused,
        playout: st && stats0 ? { ev: st.ev - stats0.ev, ms: Math.round(st.ms - stats0.ms) } : null,
        graph: window.__marrowEq && window.__marrowEq.graph ? window.__marrowEq.graph() : null });
    }
  }, 250);
})`);
await page.send("Emulation.setCPUThrottlingRate", { rate: 1 });
console.log(JSON.stringify({ ...r, graph: r.graph ? { wired: r.graph.wired, edges: r.graph.edges, ctx: r.graph.ctx } : null }));
check("hidden: no buffer ran dry ('waiting')", r.waiting === 0, `${r.waiting}`);
check("hidden: the playhead followed the clock", r.played >= r.wall * 0.97, `played ${r.played} s in ${r.wall} s, paused ${r.paused}`);
check(`hidden: ≥ ${MIN_AHEAD} s buffered ahead`, r.minAhead >= MIN_AHEAD, `min ${r.minAhead} s`);
if (EQ) {
  check("hidden: AudioContext kept running", r.ctxState === "running" && !r.states.some((s) => s !== "running"), `${r.ctxState} ${JSON.stringify(r.states)}`);
  const e = r.graph?.edges;
  check("routed chain holds only what changes the sound", !!e && e.bands === true && e.bass === false && e.balance === false && !!e.comp && !e.dry && !e.guard && !e.sideL, JSON.stringify(e));
}
if (process.env.E8 === "1") {
  // after the hidden minute: the sound still circles (curves on the audio thread) → the L/R balance keeps swinging
  const vals = [];
  for (let i = 0; i < 70; i++) {
    const e = await page.evaluate(`window.__marrowEq.ears()`);
    if (e && e.left > 1e-4 && e.right > 1e-4) vals.push(20 * Math.log10(e.right / e.left));
    await sleep(120);
  }
  const sw = vals.length ? Math.max(...vals) - Math.min(...vals) : 0;
  check("8D: still turning after the hidden minute (L/R swing)", r.graph?.e8?.running && sw > 8, `running ${r.graph?.e8?.running}, swing ${sw.toFixed(1)} dB over ${vals.length} samples`);
}
console.log(`timer lag max ${r.lagMax} ms; playout dropouts: ${r.playout ? `${r.playout.ev} (${r.playout.ms} ms)` : "not reported by this Chrome"}`);
const log = await page.evaluate(`window.__marrowPlayLog ? window.__marrowPlayLog() : ''`);
console.log(log.split("\n").filter((l) => /\[(audio|recover|path)\]|failed|full/.test(l)).slice(-10).join("\n"));
await page.evaluate(`document.getElementById('audioPlayer').pause()`);
browser.close();
const bad = results.filter((x) => !x).length;
console.log(`\n${results.length - bad}/${results.length} passed`);
process.exit(bad ? 1 : 0);
