// Startup smoothness of the phone home (the first 10 s after the app opens), in headless Chrome:
// a FRESH profile per run (cold cache, HTTP cache disabled), phone emulation, CPU throttled from the very first byte,
// App mode, logged in. While the page starts, the main view is scrolled up and down every frame from second 1 to 8
// (like a listener scrolling right after launch), and the page records:
//  - long tasks (> 50 ms) in the first 10 s: count, total, longest;
//  - frame times while scrolling (seconds 1–8): median, p95, worst, share of dropped frames (> 25 ms);
//  - Angular change-detection passes in 10 s and their total time (window.__marrowPerf, counted by app.ts);
//  - time to the first online row's songs, to 8 songs, and to "every row answered";
//  - from a trace: main-thread CPU (thread time) of all tasks, tasks over 50 ms OF CPU, the longest, layout / style /
//    paint CPU (cpu* fields: the numbers to trust when the machine is busy);
//  - main-thread CPU time (Performance.getMetrics in thread ticks: script / layout / style / all tasks) and the number
//    of layouts / style recalcs over the 10 s. The CPU times and counts stay comparable when the machine is busy;
//    long tasks / frame times are wall clock (compare them only between runs on an idle machine).
// SCENARIO=like: a like + unlike on the loaded home (player bar heart); SIZE=1440x900 for desktop.
// SCENARIO=auth: the Log in / Sign up screen (production build, logged out): typing, tab switches, keyboard; see authRun.
// SCENARIO=fresh (first launch after installing: only the mode + login) or returning (a phone that has used the
// app for a while: big songsLS, play history, likes, taste). Headless Chrome renders in software: compare runs
// with each other (before / after), not with a real phone.
// Needs: the app (APP, dev server or `node test/serve-dist.mjs 4361` for the production build) and Django (API).
// Run: APP=http://localhost:4361/ API=http://localhost:8070/api/v1 node --experimental-websocket test/startup-perf.mjs
import { launch, openPage, sleep } from "./cdp.mjs";

const APP = process.env.APP || "http://localhost:4361/";
const API = process.env.API || "http://localhost:8070/api/v1";
const RUNS = Number(process.env.RUNS || 3);
const THROTTLE = Number(process.env.CPU_THROTTLE || 4);
const SCENARIOS = (process.env.SCENARIO || "fresh,returning").split(",");
const [W, H] = (process.env.SIZE || "393x852").split("x").map(Number);
const PORT = Number(process.env.CDP_PORT || 9561);
const WINDOW_MS = Number(process.env.WINDOW_MS || 10000);
const SCROLL_TO = Math.min(WINDOW_MS - 1000, Number(process.env.SCROLL_TO || 8000));

// one throwaway account for every run (production builds show the Log in screen without one)
const user = `perf_${Date.now().toString(36)}`;
const signup = await fetch(`${API}/auth/signup`, {
  method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ username: user, password: "perf-Pass-1234!" }),
}).then((r) => r.json());
const token = signup.token || signup.data?.token;
if (!token) throw new Error("signup failed: " + JSON.stringify(signup));

/** A phone that has used the app for a while: ~1500 saved songs, 300 plays, 60 likes, taste scores. */
const IMAGES = ["19-Thrift-Shop.png", "AasmanKoChukar.jpg", "AlanWalker-Faded.jpg", "AnarkaliDiscoChali128Kbps.jpg"];
const returningSeed = () => {
  const songs = [];
  for (let i = 0; i < 1500; i++)
    songs.push({ id: `yt:seed${i.toString().padStart(7, "0")}`, songName: `Seed song ${i}`, songImage: `/images/${IMAGES[i % IMAGES.length]}`,
      songSinger: `Seed artist ${i % 80}`, songAudio: "", videoId: `seed${i}`, duration: 200 + (i % 60),
      artists: [{ name: `Seed artist ${i % 80}`, id: `UCseed${i % 80}` }], album: { name: `Seed album ${i % 120}`, id: `MPREseed${i % 120}` }, genre: ["Pop", "Bollywood", "Hip-Hop/Rap", "Dance"][i % 4] });
  const history = songs.slice(0, 300).map((s) => s.id);
  const likes = songs.slice(0, 60).map((s) => s.id);
  const artists = Object.fromEntries([...Array(80)].map((_, i) => [`Seed artist ${i}`, 80 - i]));
  return { songsLS: songs, playSongDataLS: history, likedsongDataLS: likes, tasteLS: { artists, genres: { Pop: 30, Bollywood: 25, "Hip-Hop/Rap": 10, Dance: 5 } } };
};

const init = (scenario) => `(() => {
  if (location.origin !== ${JSON.stringify(new URL(APP).origin)}) return;
  // native references, taken before zone.js patches them: the measurement itself must not run change detection
  const raf = window.requestAnimationFrame.bind(window);
  const every = window.setInterval.bind(window);
  window.__perfRaf = raf;
  const P = (window.__marrowPerf = { cd: 0, cdMs: 0, long: [], frames: [], firstRow: null, rows8: null, allRows: null, fcp: null, appStart: null });
  // t = 0 is when the app first rendered (the first change detection), not when the page started loading: on a busy
  // machine the download / script start varies by seconds, and that part is the WebView's, not the home's
  const rel = (t) => (P.appStart === null ? -1 : t - P.appStart);
  if (!sessionStorage.getItem('perfSeeded')) {
    sessionStorage.setItem('perfSeeded', '1');
    localStorage.clear();
    localStorage.setItem('marrowModeLS', 'app');
    ${scenario === "auth" ? "" : `localStorage.setItem('marrowTokenLS', ${JSON.stringify(token)});`}
    ${scenario === "returning" ? `const seed = ${JSON.stringify(returningSeed())}; for (const k in seed) localStorage.setItem(k, JSON.stringify(seed[k]));` : ""}
  }
  try { new PerformanceObserver((l) => l.getEntries().forEach((e) => P.long.push([Math.round(e.startTime), Math.round(e.duration)]))).observe({ type: 'longtask', buffered: true }); } catch {}
  try { new PerformanceObserver((l) => l.getEntries().forEach((e) => { if (e.name === 'first-contentful-paint') P.fcp = Math.round(e.startTime); })).observe({ type: 'paint', buffered: true }); } catch {}
  const rowSongs = () => document.querySelectorAll('#tasteRow [data-song-id], #onlineRows [data-song-id]').length;
  const poll = every(() => {
    if (P.appStart === null && P.cd > 0) P.appStart = Math.round(performance.now());
    const t = Math.round(rel(performance.now()));
    if (t < 0) return;
    const n = rowSongs();
    if (n > 0 && P.firstRow === null) P.firstRow = t;
    if (n >= 8 && P.rows8 === null) P.rows8 = t;
    if (n >= 8 && P.allRows === null && !document.querySelector('#onlineRows > section[hidden]') && !document.querySelector('.mw-online-status')) P.allRows = t;
    if (t > ${WINDOW_MS}) clearInterval(poll);
  }, 50);
  // scroll the main view every frame from second 1 to 8 (down, then back up at the end), recording frame times
  let last = 0, dir = 1;
  const tick = (now) => {
    if (P.appStart === null && P.cd > 0) P.appStart = Math.round(now);
    const t = rel(now);
    if (t >= 1000 && t <= ${SCROLL_TO}) {
      if (last) P.frames.push(+(now - last).toFixed(1));
      last = now;
      const m = document.querySelector('main.App__main-view');
      if (m) {
        const max = m.scrollHeight - m.clientHeight;
        if (max > 0) {
          if (m.scrollTop >= max - 1) dir = -1; else if (m.scrollTop <= 0) dir = 1;
          m.scrollTop = Math.max(0, Math.min(max, m.scrollTop + dir * 14));
        }
      }
    }
    if (t <= ${SCROLL_TO}) raf(tick); // (t = -1 until the app started)
  };
  if (!['auth', 'like'].includes(${JSON.stringify(scenario)})) raf(tick);
})()`;

/** SCENARIO=auth (production build: logged out → the Log in / Sign up screen): after it shows, type a username,
 *  switch to Sign up, type email + password, open / close the phone keyboard (the viewport shrinks to 60 %), switch
 *  back to Log in, while recording every frame. Reports frame times / long tasks / change detection / CPU during
 *  the interaction. */
async function authRun(page) {
  const end = Date.now() + 20000;
  while (Date.now() < end && !(await page.evaluate(`!!document.querySelector('section.auth input[name=username]')`).catch(() => false))) await sleep(200);
  const shownAt = await page.evaluate(`Math.round(performance.now())`);
  await sleep(1500);
  const before = Object.fromEntries((await page.send("Performance.getMetrics")).metrics.map((x) => [x.name, x.value]));
  await page.evaluate(`(() => { const P = window.__marrowPerf; P.cd = 0; P.cdMs = 0; P.long = []; P.frames = []; P.recording = true;
    let last = 0; const tick = (t) => { if (last) P.frames.push(+(t - last).toFixed(1)); last = t; if (P.recording) window.__perfRaf(tick); }; window.__perfRaf(tick); })()`);
  const t0 = await page.evaluate(`performance.now()`);
  const type = async (sel, text) => {
    await page.evaluate(`document.querySelector(${JSON.stringify(sel)}).focus()`);
    for (const ch of text) { await page.send("Input.insertText", { text: ch }); await sleep(70); }
  };
  const click = (sel) => page.evaluate(`document.querySelector(${JSON.stringify(sel)}).click()`);
  await type("section.auth input[name=username]", "nightcrawler_bones");
  await click("section.auth .auth-tabs button:nth-child(2)");
  await sleep(300);
  // the phone keyboard opens: the viewport gets shorter, then taller again
  await page.send("Emulation.setDeviceMetricsOverride", { width: W, height: Math.round(H * 0.6), deviceScaleFactor: 1, mobile: true });
  await type("section.auth input[name=email]", "bones@example.com");
  await type("section.auth input[name=password]", "rattle-rattle-1234");
  await page.send("Emulation.setDeviceMetricsOverride", { width: W, height: H, deviceScaleFactor: 1, mobile: true });
  await sleep(300);
  await click("section.auth .auth-tabs button:nth-child(1)");
  await sleep(300);
  await click("section.auth .auth-tabs button:nth-child(2)");
  await sleep(500);
  const p = await page.evaluate(`(() => { const P = window.__marrowPerf; P.recording = false; return P; })()`);
  const after = Object.fromEntries((await page.send("Performance.getMetrics")).metrics.map((x) => [x.name, x.value]));
  const d = (k) => Math.round((after[k] - before[k]) * 1000);
  const long = p.long.filter(([t]) => t >= t0);
  const f = p.frames;
  return {
    shownAt, frames: f.length, medianMs: pct(f, 0.5), p95Ms: pct(f, 0.95), worstMs: f.length ? Math.max(...f) : 0,
    droppedPct: f.length ? +(f.filter((x) => x > 25).length / f.length * 100).toFixed(1) : 0,
    longTasks: long.length, longestMs: long.length ? Math.max(...long.map(([, x]) => x)) : 0,
    cd: p.cd, cdMs: Math.round(p.cdMs), taskMs: d("TaskDuration"), scriptMs: d("ScriptDuration"), layoutMs: d("LayoutDuration"),
    styleMs: d("RecalcStyleDuration"), layouts: after.LayoutCount - before.LayoutCount, recalcs: after.RecalcStyleCount - before.RecalcStyleCount, nodes: after.Nodes,
  };
}

/** SCENARIO=like (logged in, home loaded): click the player bar's heart (like), wait, click again (unlike), while
 *  recording frames + a trace. The like must not stall the page (it used to re-run the song cloud's layout). */
async function likeRun(page) {
  const end = Date.now() + 40000;
  while (Date.now() < end && !(await page.evaluate(`window.__marrowPerf.allRows !== null`).catch(() => false))) await sleep(300);
  await sleep(3000);
  const stop = await startTrace(page);
  await page.evaluate(`(() => { const P = window.__marrowPerf; P.cd = 0; P.cdMs = 0; P.long = []; P.frames = []; P.recording = true;
    let last = 0; const tick = (t) => { if (last) P.frames.push(+(t - last).toFixed(1)); last = t; if (P.recording) window.__perfRaf(tick); }; window.__perfRaf(tick); })()`);
  const t0 = await page.evaluate(`performance.now()`);
  await page.evaluate(`document.querySelector('footer .likeButton').click()`);
  await sleep(2500);
  const liked = await page.evaluate(`document.querySelector('footer .likeButton').classList.contains('is-liked')`);
  await page.evaluate(`document.querySelector('footer .likeButton').click()`);
  await sleep(2500);
  const p = await page.evaluate(`(() => { const P = window.__marrowPerf; P.recording = false; return P; })()`);
  const cpu = await stop();
  const f = p.frames;
  const long = p.long.filter(([t]) => t >= t0);
  return { liked, frames: f.length, p95Ms: pct(f, 0.95), worstMs: f.length ? Math.max(...f) : 0, longTasks: long.length,
    longestMs: long.length ? Math.max(...long.map(([, x]) => x)) : 0, cd: p.cd, cdMs: Math.round(p.cdMs), ...cpu };
}

// ---------- main-thread CPU from a trace (thread time, robust to a busy machine) ----------
const startTrace = async (page, fromAppStart = false) => {
  const events = [];
  page.on((m) => { if (m.method === "Tracing.dataCollected") events.push(...m.params.value); });
  await page.send("Tracing.start", { categories: "devtools.timeline,disabled-by-default-devtools.timeline", transferMode: "ReportEvents" });
  return async () => {
    const done = new Promise((res) => page.on((m) => m.method === "Tracing.tracingComplete" && res()));
    await page.send("Tracing.end");
    await done;
    // the page's renderer main thread = the CrRendererMain with the most task time
    const mains = events.filter((e) => e.name === "thread_name" && e.args?.name === "CrRendererMain");
    const tasksOf = (t) => events.filter((e) => e.pid === t.pid && e.tid === t.tid && e.ph === "X" && e.name === "RunTask");
    const sum = (list) => list.reduce((n, e) => n + (e.tdur || 0), 0);
    let best = null;
    for (const t of mains) { const list = tasksOf(t); if (!best || sum(list) > sum(best.list)) best = { t, list }; }
    if (!best) return {};
    let on = events.filter((e) => e.pid === best.t.pid && e.tid === best.t.tid && e.ph === "X");
    if (fromAppStart) {
      // from the start of the app's main script, for the window (+ 3 s for the bootstrap itself)
      const start = on.find((e) => /evaluateModule|EvaluateScript/.test(e.name) && /\/main[-.]/.test(e.args?.data?.url || ""))?.ts;
      if (start) on = on.filter((e) => e.ts >= start - 1000 && e.ts <= start + (WINDOW_MS + 3000) * 1000);
      best.list = on.filter((e) => e.name === "RunTask");
    }
    const cat = (names) => Math.round(on.filter((e) => names.includes(e.name)).reduce((n, e) => n + (e.tdur || 0), 0) / 1000);
    const cpu = best.list.map((e) => (e.tdur || 0) / 1000);
    return {
      cpuMs: Math.round(sum(best.list) / 1000), cpuLong: cpu.filter((d) => d > 50).length, cpuLongestMs: Math.round(Math.max(0, ...cpu)),
      cpuLayoutMs: cat(["Layout"]), cpuStyleMs: cat(["UpdateLayoutTree"]), cpuPaintMs: cat(["Paint", "PrePaint"]),
    };
  };
};

const pct = (arr, p) => { const s = [...arr].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * p))] : 0; };
const all = {};
for (const scenario of SCENARIOS) {
  all[scenario] = [];
  for (let run = 1; run <= RUNS; run++) {
    const browser = await launch(PORT + run);
    process.once("exit", () => browser.close()); // never leave a headless Chrome behind (errors included)
    const page = await openPage(browser.port, { width: W, height: H, mobile: W <= 768, init: init(scenario) });
    await page.send("Network.setCacheDisabled", { cacheDisabled: process.env.CACHE_OFF !== "0" });
    await page.send("Emulation.setCPUThrottlingRate", { rate: THROTTLE });
    // thread time (CPU time of the page's main thread), not wall time: comparable even on a busy machine
    await page.send("Performance.enable", { timeDomain: "threadTicks" });
    const stopTrace = scenario === "auth" || scenario === "like" ? null : await startTrace(page, true);
    page.goto(APP).catch(() => {});
    if (scenario === "auth" || scenario === "like") {
      const r = { scenario, run, ...(await (scenario === "auth" ? authRun(page) : likeRun(page))) };
      console.log(JSON.stringify(r));
      all[scenario].push(r);
      page.close();
      browser.close();
      await sleep(500);
      continue;
    }
    // until the window after the app's first render is over (at most 90 s)
    const until = Date.now() + 90000;
    while (Date.now() < until && !(await page.evaluate(`(() => { const P = window.__marrowPerf; return !!P && P.appStart !== null && performance.now() > P.appStart + ${WINDOW_MS} + 500; })()`).catch(() => false))) await sleep(500);
    const p = await page.evaluate(`window.__marrowPerf`);
    const cpu = await stopTrace();
    const m = Object.fromEntries((await page.send("Performance.getMetrics")).metrics.map((x) => [x.name, x.value]));
    const long = p.long.map(([t, d]) => [t - (p.appStart ?? 0), d]).filter(([t]) => t >= -2000 && t < WINDOW_MS); // incl. the first render's task
    const f = p.frames;
    const r = {
      scenario, run,
      longTasks: long.length, longTotalMs: long.reduce((n, [, d]) => n + d, 0), longestMs: long.length ? Math.max(...long.map(([, d]) => d)) : 0,
      longAfter1s: long.filter(([t]) => t >= 1000 && t <= SCROLL_TO).length,
      frames: f.length, medianMs: pct(f, 0.5), p95Ms: pct(f, 0.95), worstMs: f.length ? Math.max(...f) : 0,
      droppedPct: f.length ? +(f.filter((d) => d > 25).length / f.length * 100).toFixed(1) : 0,
      cd: p.cd, cdMs: Math.round(p.cdMs), fcp: p.fcp, firstRow: p.firstRow, rows8: p.rows8, allRows: p.allRows,
      scriptMs: Math.round(m.ScriptDuration * 1000), layoutMs: Math.round(m.LayoutDuration * 1000), styleMs: Math.round(m.RecalcStyleDuration * 1000),
      taskMs: Math.round(m.TaskDuration * 1000), layouts: m.LayoutCount, recalcs: m.RecalcStyleCount, nodes: m.Nodes, ...cpu,
    };
    if (process.env.VERBOSE) console.log("long tasks", JSON.stringify(long), page.logs.filter((l) => /error|EXC/i.test(l)).slice(0, 5));
    console.log(JSON.stringify(r));
    all[scenario].push(r);
    page.close();
    browser.close();
    await sleep(500);
  }
}
// medians over the runs
for (const [scenario, rs] of Object.entries(all)) {
  const med = (k) => pct(rs.map((r) => r[k] ?? 99999), 0.5);
  if (scenario === "like") {
    console.log(`MEDIAN like: ` + ["p95Ms", "worstMs", "longTasks", "longestMs", "cd", "cdMs", "cpuMs", "cpuLong", "cpuLongestMs", "cpuLayoutMs", "cpuStyleMs"].map((k) => `${k}=${med(k)}`).join(" "));
    continue;
  }
  if (scenario === "auth") {
    console.log(`MEDIAN auth: ` + ["shownAt", "p95Ms", "medianMs", "worstMs", "droppedPct", "longTasks", "longestMs", "cd", "cdMs", "taskMs", "scriptMs", "layoutMs", "styleMs", "layouts", "recalcs", "nodes"].map((k) => `${k}=${med(k)}`).join(" "));
    continue;
  }
  console.log(`MEDIAN ${scenario}: ` + ["longTasks", "longTotalMs", "longestMs", "longAfter1s", "p95Ms", "medianMs", "worstMs", "droppedPct", "cd", "cdMs", "fcp", "firstRow", "rows8", "allRows", "scriptMs", "layoutMs", "styleMs", "taskMs", "layouts", "recalcs", "cpuMs", "cpuLong", "cpuLongestMs", "cpuLayoutMs", "cpuStyleMs", "cpuPaintMs"].map((k) => `${k}=${med(k)}`).join(" "));
}
process.exit(0);
