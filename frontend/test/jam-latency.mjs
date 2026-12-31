// Jam sync latency: how long a play / pause / seek / song change on one member takes to reach the other member's
// player, in two headless Chromes (App mode, Marrow's own Cloudinary songs: no catalog / video API at all).
// Both Chromes run on this Mac, so their Date.now() clocks are the same: latency = (the observer's <audio> event
// time) − (the moment the actor's button was pressed).
// Phone-like network: put test/latency-proxy.mjs between the browsers and Django (every byte delayed LAT ms each
// way, the same for HTTP and WebSocket), e.g.
//   node test/latency-proxy.mjs 8071 8070 70        (Django / uvicorn on 8070)
//   MARROW_API_URL=http://localhost:8071/api/v1 npx ng serve --port 4430 --live-reload false --hmr false
//   APP=http://localhost:4430/ API=http://localhost:8070/api/v1 DB=<sqlite copy> FAKE_AUDIO=1 \
//     node --experimental-websocket test/jam-latency.mjs
// Env: N = repetitions per action (default 8), CDP = two ports (default 9701,9702), BLOCK_WS=1 = the page can't open
// the Jam socket (measures the HTTP fallback), OUT = JSON file for the numbers.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { launch, openPage, sleep } from "./cdp.mjs";

const APP = (process.env.APP || "http://localhost:4430/").replace(/\/?$/, "/");
const API = process.env.API || "http://localhost:8070/api/v1";
const N = Number(process.env.N || 8);
const [portA, portB] = (process.env.CDP || "9701,9702").split(",").map(Number);
const SONGS = [
  { id: 1, name: "Night Changes", singer: "One Direction", image: "/images/Nightchanges.jpg", song: "/songs/Nightchanges.mp3" },
  { id: 2, name: "Dekha Hazaro Dafaa", singer: "Arijit Singh", image: "/images/DekhaHazaroDafaa.jpg", song: "/songs/DekhaHazaroDafaa.mp3" },
];

const api = async (method, path, body, token) => {
  const r = await fetch(`${API}/${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Token ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, data: await r.json().catch(() => null) };
};
const waitFor = async (p, expr, ms = 20000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await p.evaluate(expr).catch(() => null);
    if (v) return v;
    await sleep(50);
  }
  return null;
};
// every <audio> event with the wall-clock time it fired
const INIT = `(() => {
  window.__ev = [];
  ${process.env.BLOCK_WS === "1" ? "window.WebSocket = function () { throw new Error('blocked by test'); };" : ""}
  document.addEventListener('DOMContentLoaded', () => {
    const a = document.getElementById('audioPlayer');
    if (!a) return;
    for (const type of ['play', 'playing', 'pause', 'seeked', 'loadstart']) a.addEventListener(type, () => window.__ev.push({ type, t: Date.now(), ct: a.currentTime, src: a.currentSrc }));
  });
})();`;
const JAM = `window.__marrowJam && window.__marrowJam()`;
const NOW = `(() => { const a = document.getElementById('audioPlayer'); return { t: a.currentTime, playing: !a.paused && !a.ended, src: a.currentSrc }; })()`;
const evAfter = (p, type, t0, extra = "true") =>
  waitFor(p, `(() => { const e = window.__ev.find((e) => e.type === ${JSON.stringify(type)} && e.t >= ${t0} && (${extra})); return e || null; })()`, 8000);
const pressPause = (p) => p.evaluate(`(() => { const t = Date.now(); document.querySelector('button.pauseButton').click(); return t; })()`);
const pressSeek = (p) => p.evaluate(`(() => { const c = document.getElementById('progress-container'); const t = Date.now(); c.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })); return t; })()`);
const playRecord = (p, rec) => p.evaluate(`(() => { const t = Date.now(); window.__marrowJamPlayRecord(${JSON.stringify(rec)}); return t; })()`);
const stats = (xs) => {
  const s = xs.filter((x) => x != null).sort((a, b) => a - b);
  if (!s.length) return { n: 0 };
  const q = (f) => s[Math.min(s.length - 1, Math.ceil(f * s.length) - 1)];
  return { n: s.length, missed: xs.length - s.length, median: q(0.5), p95: q(0.95), max: s[s.length - 1] };
};

const t = Date.now().toString(36);
const users = [`e2e_jamlat_a_${t}`, `e2e_jamlat_b_${t}`];
const PASS = "bones-and-vinyl-42";
const bA = await launch(portA);
const bB = await launch(portB);
const out = { app: APP, n: N, blockWs: process.env.BLOCK_WS === "1", actions: {} };
try {
  const tokens = [];
  for (const u of users) tokens.push((await api("POST", "auth/signup", { username: u, password: PASS })).data.token);
  if (process.env.DB) for (const u of users) execFileSync("sqlite3", ["-cmd", ".timeout 8000", process.env.DB, `UPDATE accounts_user SET email_verified_at = datetime('now'), email = '${u}@example.com' WHERE username = '${u}'`]);
  // A starts a Jam (song 1, paused at 0) and lets everyone control (so the old build's guest pause isn't pulled back)
  const jam = (await api("POST", "jams", { song: SONGS[0], positionMs: 0, playing: false, everyoneControls: true }, tokens[0])).data;
  await api("POST", `jams/${jam.token}/join`, {}, tokens[1]);
  const pages = [];
  for (const [i, b] of [bA, bB].entries()) {
    const p = await openPage(b.port, { width: 1280, height: 800, init: INIT, block: ["*/__yt/*", "*googlevideo.com*", "*youtube.com*"] });
    await p.goto(APP);
    await sleep(300);
    await p.evaluate(`localStorage.clear(); localStorage.setItem('marrowModeLS', 'app'); localStorage.setItem('marrowTokenLS', '${tokens[i]}')`);
    await p.goto(APP);
    pages.push(p);
  }
  const [pa, pb] = pages;
  for (const p of pages) if (!(await waitFor(p, `(() => { const j = ${JAM}; return j && j.token === ${JSON.stringify(jam.token)} && String(j.now) === '1'; })()`, 30000))) throw new Error("a page did not enter the Jam");
  console.log("both pages are in the Jam", jam.token, "transport:", await pa.evaluate(`${JAM}.transport || 'poll'`), await pb.evaluate(`${JAM}.transport || 'poll'`));
  // start playing (A) and let both settle
  await waitFor(pa, `document.getElementById('audioPlayer').readyState >= 2`, 20000);
  await pressPause(pa);
  await waitFor(pb, `(() => { const s = ${NOW}; return s.playing && s.t > 1; })()`, 20000);
  await sleep(2500);

  const record = (name, v) => ((out.actions[name] ||= []).push(v), v);
  const round = async (actor, observer, dir) => {
    // pause
    let t0 = await pressPause(actor);
    let e = await evAfter(observer, "pause", t0);
    console.log(`${dir} pause  ${record(`${dir} pause`, e ? e.t - t0 : null)} ms`);
    await sleep(900);
    // play: reach time + how far apart the two players started
    t0 = await pressPause(actor);
    e = await evAfter(observer, "playing", t0);
    const own = await evAfter(actor, "playing", t0);
    record(`${dir} play`, e ? e.t - t0 : null);
    await sleep(1500);
    const [ja, jb] = await Promise.all([pa.evaluate(JAM), pb.evaluate(JAM)]);
    const apart = Math.abs((ja.local - jb.local) * 1000);
    if (process.env.DEBUG) console.log("  A", JSON.stringify(ja), "\n  B", JSON.stringify(jb), "\n  events B", JSON.stringify(await observer.evaluate("window.__ev.slice(-6)")));
    record(`${dir} play → apart after 1.5 s`, Math.round(apart));
    console.log(`${dir} play   ${e ? e.t - t0 : null} ms (start gap ${e && own ? Math.abs(e.t - own.t) : "?"} ms, apart after 1.5 s ${Math.round(apart)} ms)`);
    // seek (+5 s while playing)
    t0 = await pressSeek(actor);
    e = await evAfter(observer, "seeked", t0);
    console.log(`${dir} seek   ${record(`${dir} seek`, e ? e.t - t0 : null)} ms`);
    await sleep(1500);
  };
  for (let i = 0; i < N; i++) {
    await round(pa, pb, "host→guest");
    await round(pb, pa, "guest→host");
  }
  // song change (host): until the guest's player starts the new song
  for (let i = 0; i < Math.min(N, 4); i++) {
    const rec = SONGS[(i + 1) % 2];
    const t0 = await playRecord(pa, rec);
    const e = await evAfter(pb, "playing", t0, `e.src.includes(${JSON.stringify(rec.song.split("/").pop().replace(".mp3", ""))})`);
    const own = await evAfter(pa, "playing", t0, `e.src.includes(${JSON.stringify(rec.song.split("/").pop().replace(".mp3", ""))})`);
    console.log(`song change  guest starts ${record("host→guest song change", e ? e.t - t0 : null)} ms after the tap (host itself ${own ? own.t - t0 : "?"} ms)`);
    await sleep(3000);
  }
  // after a quiet spell (COLD = how many, COLD_GAP s each; with the proxy's IDLE close the HTTP connection is gone)
  for (let i = 0; i < Number(process.env.COLD || 0); i++) {
    for (const [actor, observer, dir] of [[pa, pb, "host→guest"], [pb, pa, "guest→host"]]) {
      await sleep(Number(process.env.COLD_GAP || 30) * 1000);
      const wasPlaying = (await actor.evaluate(NOW)).playing;
      const t0 = await pressPause(actor);
      const e = await evAfter(observer, wasPlaying ? "pause" : "playing", t0);
      console.log(`${dir} ${wasPlaying ? "pause" : "play"} after ${process.env.COLD_GAP || 30} s quiet  ${record(`${dir} ${wasPlaying ? "pause" : "play"} after quiet`, e ? e.t - t0 : null)} ms`);
    }
  }
  const summary = Object.fromEntries(Object.entries(out.actions).map(([k, v]) => [k, stats(v)]));
  out.summary = summary;
  console.log("\nSUMMARY (ms)");
  for (const [k, s] of Object.entries(summary)) console.log(`${k.padEnd(32)} median ${s.median}  p95 ${s.p95}  max ${s.max}  (n ${s.n}${s.missed ? `, missed ${s.missed}` : ""})`);
  if (process.env.OUT) writeFileSync(process.env.OUT, JSON.stringify(out, null, 2));
  await api("POST", `jams/${jam.token}/end`, {}, tokens[0]);
} finally {
  bA.close();
  bB.close();
}
