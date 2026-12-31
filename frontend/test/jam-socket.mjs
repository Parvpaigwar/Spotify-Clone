// Jam over WebSockets (2026-12-31), end to end: three Chromes + one HTTP-only member, App mode, Marrow's own
// Cloudinary songs (no catalog / video API). Needs Django served by uvicorn (backend/start.sh's command, see
// backend/README.md "Jam") on a COPY of the database, and a dev server pointing at it:
//   SQLITE_PATH=<copy> DEBUG=1 venv/bin/uvicorn marrow.asgi_app:application --port 8070 --ws websockets-sansio …
//   MARROW_API_URL=http://localhost:8070/api/v1 npx ng serve --port 4430 --live-reload false --hmr false
//   APP=http://localhost:4430/ API=http://localhost:8070/api/v1 DB=<copy> FAKE_AUDIO=1 \
//     node --experimental-websocket test/jam-socket.mjs
// (an API URL through test/latency-proxy.mjs works too: phone-like delays)
// Members: A = host (socket), B = guest (socket), D = guest whose page can't open WebSockets (long-poll fallback),
// C = an "old app bundle": plain HTTP long-poll + POST state from Node.
// Checks: transports; guest Pause / Play reach everyone (no "everyone controls"); Play starts A and B together;
// HTTP-made changes reach socket members and socket-made changes reach the long poll; a dropped socket and a
// stalled one reconnect and miss nothing; a guest's song pick is refused; leaving closes the socket; End.
import { execFileSync } from "node:child_process";
import { launch, openPage, sleep } from "./cdp.mjs";

const APP = (process.env.APP || "http://localhost:4430/").replace(/\/?$/, "/");
const API = process.env.API || "http://localhost:8070/api/v1";
const [pA, pB, pD] = (process.env.CDP || "9721,9722,9723").split(",").map(Number);
const SONGS = [
  { id: 1, name: "Night Changes", singer: "One Direction", image: "/images/Nightchanges.jpg", song: "/songs/Nightchanges.mp3" },
  { id: 2, name: "Dekha Hazaro Dafaa", singer: "Arijit Singh", image: "/images/DekhaHazaroDafaa.jpg", song: "/songs/DekhaHazaroDafaa.mp3" },
];
const results = [];
const check = (name, ok, detail = "") => {
  results.push(!!ok);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`);
};
const api = async (method, path, body, token) => {
  const r = await fetch(`${API}/${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Token ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, data: await r.json().catch(() => null) };
};
const waitFor = async (p, expr, ms = 10000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await p.evaluate(expr).catch(() => null);
    if (v) return v;
    await sleep(50);
  }
  return null;
};
const INIT = (blockWs) => `(() => { ${blockWs ? "window.WebSocket = function () { throw new Error('blocked by test'); };" : ""} })();`;
const JAM = `window.__marrowJam && window.__marrowJam()`;
const NOW = `(() => { const a = document.getElementById('audioPlayer'); return { t: a.currentTime, playing: !a.paused && !a.ended, src: a.currentSrc }; })()`;
const press = (p) => p.evaluate(`document.querySelector('button.pauseButton').click()`);
const playing = (p, want) => waitFor(p, `(${NOW}).playing === ${want}`, 5000);

const stamp = Date.now().toString(36);
const names = ["a", "b", "c", "d"].map((x) => `e2e_jamsock_${x}_${stamp}`);
const browsers = [await launch(pA), await launch(pB), await launch(pD)];
let jamToken = null;
const tokens = {};
try {
  for (const [i, u] of names.entries()) tokens["abcd"[i]] = (await api("POST", "auth/signup", { username: u, password: "bones-and-vinyl-42" })).data.token;
  if (process.env.DB) for (const u of names) execFileSync("sqlite3", ["-cmd", ".timeout 8000", process.env.DB, `UPDATE accounts_user SET email_verified_at = datetime('now'), email = '${u}@example.com' WHERE username = '${u}'`]);
  const jam = (await api("POST", "jams", { song: SONGS[0], positionMs: 0, playing: false }, tokens.a)).data;
  jamToken = jam.token;
  for (const k of ["b", "c", "d"]) await api("POST", `jams/${jam.token}/join`, {}, tokens[k]);

  const pages = {};
  const sockets = { a: [], b: [], d: [] };
  for (const [i, k] of ["a", "b", "d"].entries()) {
    const p = await openPage(browsers[i].port, { width: 1280, height: 800, init: INIT(k === "d"), block: ["*/__yt/*", "*googlevideo.com*", "*youtube.com*"] });
    p.on((m) => {
      if (m.method === "Network.webSocketCreated" && m.params.url.includes("/ws/jam/")) sockets[k].push({ id: m.params.requestId, open: true });
      if (m.method === "Network.webSocketClosed") for (const s of sockets[k]) if (s.id === m.params.requestId) s.open = false;
    });
    await p.goto(APP);
    await sleep(300);
    await p.evaluate(`localStorage.clear(); localStorage.setItem('marrowModeLS', 'app'); localStorage.setItem('marrowTokenLS', '${tokens[k]}')`);
    await p.goto(APP);
    pages[k] = p;
  }
  const { a: A, b: B, d: D } = pages;
  for (const k of ["a", "b", "d"]) await waitFor(pages[k], `(() => { const j = ${JAM}; return j && j.token === ${JSON.stringify(jam.token)} && String(j.now) === '1'; })()`, 30000);
  check("A and B follow over the WebSocket", !!(await waitFor(A, `(${JAM}).transport === 'socket'`)) && !!(await waitFor(B, `(${JAM}).transport === 'socket'`)));
  check("the socket URL is /ws/jam/<token> and carries no login", sockets.b.length >= 1 && !(await B.evaluate(`performance.getEntries().some((e) => e.name.includes('/ws/jam/') && e.name.includes('auth'))`)));
  await sleep(1500);
  check("D (WebSockets blocked) falls back to the long poll", (await D.evaluate(JAM)).transport === "poll");

  // C = an old app bundle: HTTP long poll from Node
  let cState = (await api("GET", `jams/${jam.token}`, undefined, tokens.c)).data;
  let cPolling = true;
  const cSeen = [];
  (async () => {
    while (cPolling) {
      const r = await api("GET", `jams/${jam.token}?since=${cState.version}&wait=25`, undefined, tokens.c).catch(() => null);
      if (!r || r.status !== 200 || !r.data.joined) break;
      if (r.data.version !== cState.version) cSeen.push({ at: Date.now(), state: r.data.state, version: r.data.version });
      cState = r.data;
    }
  })();

  // start: A plays
  await waitFor(A, `document.getElementById('audioPlayer').readyState >= 2`, 20000);
  await press(A);
  check("A plays → B and D play", !!(await playing(B, true)) && !!(await playing(D, true)));
  await sleep(2500);

  // guest pause / play without "everyone controls"
  let t0 = Date.now();
  await press(B);
  const aPaused = await playing(A, false);
  check("B (guest) pauses → A pauses", !!aPaused, `${Date.now() - t0} ms incl. polling`);
  check("…and D (long poll) pauses", !!(await playing(D, false)));
  check("…and the old HTTP member sees it paused", !!(await (async () => { for (let i = 0; i < 40; i++) { if (cState.state.playing === false) return true; await sleep(100); } return false; })()));
  await sleep(700);
  const [pa, pb] = [await A.evaluate(NOW), await B.evaluate(NOW)];
  check("paused at the same spot (A↔B < 60 ms)", Math.abs(pa.t - pb.t) < 0.06, `A ${pa.t.toFixed(3)} B ${pb.t.toFixed(3)}`);
  await press(B);
  check("B (guest) plays → A plays", !!(await playing(A, true)));
  await sleep(1500);
  const [ja, jb, jd] = [await A.evaluate(JAM), await B.evaluate(JAM), await D.evaluate(JAM)];
  check("started together: A↔B < 50 ms", Math.abs(ja.local - jb.local) < 0.05, `${Math.round(Math.abs(ja.local - jb.local) * 1000)} ms`);
  check("D (fallback) within 300 ms", Math.abs(ja.local - jd.local) < 0.3, `${Math.round(Math.abs(ja.local - jd.local) * 1000)} ms`);

  // HTTP member (old bundle) pauses and plays: socket members follow
  t0 = Date.now();
  let r = await api("POST", `jams/${jam.token}/state`, { playing: false, positionMs: Math.round(ja.expected * 1000 + 1500) }, tokens.c);
  check("old HTTP member may pause (every member may)", r.status === 200, r.status);
  check("…A and B (sockets) pause", !!(await playing(A, false)) && !!(await playing(B, false)), `${Date.now() - t0} ms`);
  r = await api("POST", `jams/${jam.token}/state`, { playing: true }, tokens.c);
  check("old HTTP member plays → A and B play", !!(await playing(A, true)) && !!(await playing(B, true)));
  await sleep(1500);
  // socket member seeks: the long poll hears it
  const seen0 = cSeen.length;
  t0 = Date.now();
  await A.evaluate(`document.getElementById('progress-container').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))`);
  const heard = await (async () => { for (let i = 0; i < 40; i++) { if (cSeen.length > seen0) return cSeen[cSeen.length - 1]; await sleep(50); } return null; })();
  check("A seeks (socket) → the old HTTP member's long poll answers", !!heard, heard ? `${heard.at - t0} ms` : "");
  await sleep(1500);

  // dropped socket: back by itself, nothing lost
  const before = sockets.b.length;
  await B.evaluate(`window.__marrowJamSocket('drop')`);
  await press(A); // a change while B's socket is down
  check("B's socket dropped: B still pauses (reconnect / fallback)", !!(await playing(B, false)));
  check("…and B is back on a new socket", !!(await waitFor(B, `(${JAM}).transport === 'socket'`, 5000)) && sockets.b.length > before);
  await press(A);
  check("…and follows the next change", !!(await playing(B, true)));
  await sleep(1500);
  // stalled socket (open but silent, like a dead mobile connection): the heartbeat notices
  const before2 = sockets.b.length;
  await B.evaluate(`window.__marrowJamSocket('stall')`);
  const until = async (fn, ms = 6000) => { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return true; await sleep(50); } return false; };
  check("stalled socket → B reconnects on a new one", (await until(() => sockets.b.length > before2)) && !!(await waitFor(B, `(${JAM}).transport === 'socket'`, 5000)));
  await press(A);
  check("…and follows the next change", !!(await playing(B, false)));
  await press(A);
  await playing(B, true);
  await sleep(1500);

  // a silent socket and a change right away: the missing ack drops it, the change goes over HTTP
  const before3 = sockets.b.length;
  await B.evaluate(`window.__marrowJamSocket('mute')`);
  t0 = Date.now();
  await press(B);
  check("silent socket (no answers) + B pauses → A pauses, nothing lost", !!(await waitFor(A, `!(${NOW}).playing`, 6000)), `${Date.now() - t0} ms`);
  check("…the missing ack drops it and B reconnects", (await until(() => sockets.b.length > before3)) && !!(await waitFor(B, `(${JAM}).transport === 'socket'`, 5000)));
  await press(A);
  await playing(B, true);
  await sleep(1500);

  // a guest may not change the song
  await B.evaluate(`window.__marrowJamPlayRecord(${JSON.stringify(SONGS[1])})`);
  await sleep(3000);
  const nowB = await B.evaluate(JAM);
  check("B (guest) picks another song → refused, back on the Jam's song", String(nowB.now) === "1" && String((await A.evaluate(JAM)).now) === "1", JSON.stringify({ b: nowB.now, a: (await A.evaluate(JAM)).now }));
  check("…with a toast", (await B.evaluate(`document.querySelector('body > .toast')?.textContent || ''`)).includes("picks the songs"));

  // B leaves: its socket closes, the others see 3 members
  await B.evaluate(`document.querySelector('#jamBanner')?.click()`);
  await waitFor(B, `!!document.querySelector('#jamLeave')`, 5000);
  await B.evaluate(`document.querySelector('#jamLeave').click()`);
  check("B leaves → B's socket is closed", !!(await (async () => { for (let i = 0; i < 40; i++) { if (sockets.b.every((s) => !s.open)) return true; await sleep(100); } return false; })()), JSON.stringify(sockets.b));
  let left = 0;
  for (let i = 0; i < 40 && left !== 3; i++) left = (await api("GET", `jams/${jam.token}`, undefined, tokens.a)).data.members.length, await sleep(100);
  check("…the Jam has 3 members left", left === 3, left);

  // End: everyone out, A's socket closed
  cPolling = false;
  await api("POST", `jams/${jam.token}/end`, {}, tokens.a);
  jamToken = null;
  check("End → D (long poll) leaves the Jam", !!(await waitFor(D, `(${JAM}).token === null`, 30000)));
  check("End → A's socket is closed", !!(await (async () => { for (let i = 0; i < 40; i++) { if (sockets.a.every((s) => !s.open)) return true; await sleep(100); } return false; })()));
} finally {
  if (jamToken) await api("POST", `jams/${jamToken}/end`, {}, tokens.a).catch(() => {});
  browsers.forEach((b) => b.close());
}
const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);
