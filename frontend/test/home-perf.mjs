// Home scroll smoothness (phone + desktop) in headless Chrome:
//  - loads the home, waits for the online rows, then scrolls the main view from top to bottom with
//    requestAnimationFrame (fixed px per frame) while recording every frame's duration and the long tasks
//    (PerformanceObserver 'longtask', > 50 ms) — before and after a change, same script;
//  - Performance.getMetrics deltas over the scroll (script / layout / style recalc time, layouts, recalcs).
// "Dropped" = a frame that took > 1.5 × 16.7 ms. CPU_THROTTLE (default 4 for phones, 1 for desktop) mimics a
// mid-range Android phone. Headless Chrome renders in software, so compare runs with each other, not with a device.
// Run: APP=http://localhost:4303/ CDP_PORT=9512 node --experimental-websocket test/home-perf.mjs [web|app]
import { launch, openPage, sleep } from "./cdp.mjs";

const APP = process.env.APP || "http://localhost:4303/";
const MODES = process.argv.slice(2).length ? process.argv.slice(2) : ["web"];
const SIZES = (process.env.SIZES || "393x852,1440x900").split(",").map((s) => s.split("x").map(Number));
const browser = await launch(Number(process.env.CDP_PORT || 9512));

const SEED_HISTORY = process.env.SEED_HISTORY !== "0";
// listening history: 6 older songs that are in no row (→ the graveyard) + Marrow's own songs played lately
const SEED = `(() => { const songs = JSON.parse(localStorage.getItem('songsLS') || '[]').filter((s) => typeof s.id === 'number'); const names = [['Moonlit Bones','The Hollow Choir'],['Last Dance in the Crypt','Velvet Marrow'],['Dust & Echoes','Grave Static'],['Night Shift Waltz','Ossuary FM'],['Ribs of Rain','Candle Kids'],['Lantern Hymn','Sleepless Saints']]; const extra = names.map(([n, a], i) => ({ ...songs[i * 4], id: 'itunes:90' + i, songName: n, songSinger: a })); const all = JSON.parse(localStorage.getItem('songsLS') || '[]').filter((s) => !String(s.id).startsWith('itunes:90')); localStorage.setItem('songsLS', JSON.stringify([...all, ...extra])); localStorage.setItem('playSongDataLS', JSON.stringify([...extra.map((e) => e.id), 3,7,11,14,19,22,25,28,2,5,9,13,17,21,26,29,1])); })()`;

for (const mode of MODES) {
  for (const [w, h] of SIZES) {
    const phone = w <= 768;
    const page = await openPage(browser.port, { width: w, height: h, mobile: phone });
    await page.goto(APP);
    await sleep(400);
    await page.evaluate(`localStorage.clear(); localStorage.setItem('marrowModeLS', '${mode}')`);
    await page.goto(APP);
    if (SEED_HISTORY) {
      await sleep(3000);
      await page.evaluate(SEED);
      await page.goto(APP);
    }
    const waitFor = async (expr, ms = 45000) => {
      const end = Date.now() + ms;
      while (Date.now() < end) { if (await page.evaluate(expr).catch(() => null)) return true; await sleep(300); }
      return false;
    };
    await waitFor(`document.querySelector('.mw-local-row')`);
    await waitFor(`document.querySelectorAll('#onlineRows section:not([hidden]) [data-song-id]').length >= 8`);
    await sleep(Number(process.env.SETTLE_MS || 3000));
    // experiments: EXTRA_CSS is added to the page before the scroll (e.g. to switch one technique off)
    if (process.env.EXTRA_CSS) await page.evaluate(`document.head.insertAdjacentHTML('beforeend', '<style>' + ${JSON.stringify(process.env.EXTRA_CSS)} + '</style>')`);
    const throttle = Number(process.env.CPU_THROTTLE || (phone ? 4 : 1));
    await page.send("Emulation.setCPUThrottlingRate", { rate: throttle });
    await page.send("Performance.enable");
    if (process.env.PROFILE) { await page.send("Profiler.enable"); await page.send("Profiler.setSamplingInterval", { interval: 200 }); await page.send("Profiler.start"); }
    const before = Object.fromEntries((await page.send("Performance.getMetrics")).metrics.map((m) => [m.name, m.value]));
    const r = await page.evaluate(`new Promise((done) => {
      const main = document.querySelector('main.App__main-view');
      main.scrollTo(0, 0);
      const long = [];
      let obs;
      try { obs = new PerformanceObserver((l) => l.getEntries().forEach((e) => long.push(Math.round(e.duration)))); obs.observe({ type: 'longtask' }); } catch {}
      const frames = [];
      let last = performance.now();
      const step = ${phone ? 14 : 18};
      const tick = (t) => {
        frames.push(t - last); last = t;
        const max = main.scrollHeight - main.clientHeight;
        if (main.scrollTop >= max - 1) { obs && obs.disconnect(); return done({ frames, long, height: main.scrollHeight }); }
        main.scrollTop = Math.min(max, main.scrollTop + step);
        requestAnimationFrame(tick);
      };
      requestAnimationFrame((t) => { last = t; requestAnimationFrame(tick); });
    })`);
    const after = Object.fromEntries((await page.send("Performance.getMetrics")).metrics.map((m) => [m.name, m.value]));
    await page.send("Emulation.setCPUThrottlingRate", { rate: 1 });
    if (process.env.PROFILE) {
      // where the main thread's script time went during the scroll (self time per function)
      const { profile } = await page.send("Profiler.stop");
      const self = new Map();
      const dt = new Map();
      profile.samples.forEach((id, i) => dt.set(id, (dt.get(id) || 0) + (profile.timeDeltas[i] || 0)));
      for (const n of profile.nodes) {
        const f = n.callFrame;
        const key = `${f.functionName || "(anon)"} ${f.url.split("/").pop()}:${f.lineNumber}`;
        self.set(key, (self.get(key) || 0) + (dt.get(n.id) || 0) / 1000);
      }
      console.log([...self].sort((a, b) => b[1] - a[1]).slice(0, 18).map(([k, v]) => `${v.toFixed(0)}ms ${k}`).join("\n"));
      // who starts Angular's change detection (ApplicationRef.tick): the call chain above it, by inclusive time
      const byId = new Map(profile.nodes.map((n) => [n.id, n]));
      const parent = new Map();
      profile.nodes.forEach((n) => (n.children || []).forEach((c) => parent.set(c, n.id)));
      const incl = new Map();
      const add = (id, t) => { for (let x = id; x != null; x = parent.get(x)) incl.set(x, (incl.get(x) || 0) + t); };
      dt.forEach((t, id) => add(id, t / 1000));
      const chains = new Map();
      for (const n of profile.nodes) {
        if (n.callFrame.functionName !== "refreshView") continue;
        const up = [];
        for (let x = parent.get(n.id); x != null; x = parent.get(x)) up.push(byId.get(x).callFrame.functionName || "(anon)");
        if (up.includes("refreshView")) continue; // only the outermost refresh
        const k = up.reverse().filter((f) => f !== "(root)" && f !== "(anon)").slice(0, 7).join(" > ");
        chains.set(k, (chains.get(k) || 0) + (incl.get(n.id) || 0));
      }
      console.log("CD callers:\n" + [...chains].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k, v]) => `${v.toFixed(0)}ms ${k}`).join("\n"));
    }
    const f = r.frames.slice(1);
    const sorted = [...f].sort((a, b) => a - b);
    const pct = (p) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))].toFixed(1);
    const dropped = f.filter((d) => d > 25).length;
    const d = (k) => (after[k] - before[k]);
    console.log(JSON.stringify({
      mode, size: `${w}x${h}`, cpuThrottle: throttle, pageHeight: r.height, frames: f.length,
      droppedShare: +(dropped / f.length * 100).toFixed(1), medianMs: pct(0.5), p95Ms: pct(0.95), worstMs: sorted[sorted.length - 1].toFixed(1),
      longTasks: r.long.length, longestTaskMs: r.long.length ? Math.max(...r.long) : 0,
      scriptMs: Math.round(d("ScriptDuration") * 1000), layoutMs: Math.round(d("LayoutDuration") * 1000),
      styleMs: Math.round(d("RecalcStyleDuration") * 1000), layouts: d("LayoutCount"), recalcs: d("RecalcStyleCount"),
      nodes: after.Nodes,
    }));
    page.close();
  }
}
browser.close();
process.exit(0);
