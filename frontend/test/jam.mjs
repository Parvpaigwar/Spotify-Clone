// Jam (listen together in real time), end to end in two Chromes with two throwaway accounts (e2e_jam_a/b_<t>),
// App mode (device engine through the dev server's /__yt proxy; no video API key used):
//  1. A plays a song, starts a Jam from the Now Playing ⋯ menu → Jam page (live, 1 listener), Invite copies the
//     /jam/<token> link.
//  2. B opens the link → invite page → Join → B plays the same song; B's drift vs the Jam's timeline and the
//     A ↔ B difference stay < 500 ms (sampled over a few seconds).
//  3. A pauses → B pauses; A plays → B plays; A seeks +40 s → B follows; A picks another song → B switches.
//  4. B (no song control) presses Next → refused, B stays on the Jam; B's Pause / Play reach A (every member may
//     play / pause). Host turns on "everyone controls" → B may control.
//  5. A song added to the Jam queue (API) → A's Next takes it → both play it.
//  6. A ends the Jam → B's banner / page goes, B keeps its player.
// Needs the dev server (APP, started after proxy.conf.mjs existed) and Django (API) on a COPY of the database:
//   SQLITE_PATH=<copy> venv/bin/python manage.py runserver 8012
//   MARROW_API_URL=http://localhost:8012/api/v1 npx ng serve --port 4298 --live-reload false --hmr false
//   APP=http://localhost:4298/ API=http://localhost:8012/api/v1 DB=<copy> node --experimental-websocket test/jam.mjs
// (DB = the SQLite copy: marks the accounts verified for the login gate; CDP=9361,9362 = the two Chromes' ports)
// Remove the users afterwards: venv/bin/python manage.py shell -c
//   "from accounts.models import User; User.objects.filter(username__startswith='e2e_jam_').delete()"
import { mkdirSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { launch, openPage, sleep } from "./cdp.mjs";

const APP = (process.env.APP || "http://localhost:4298/").replace(/\/?$/, "/");
const API = process.env.API || "http://localhost:8012/api/v1";
const OUT = new URL("./out/jam/", import.meta.url);
mkdirSync(OUT, { recursive: true });

const results = [];
const check = (name, ok, detail = "") => {
  results.push(!!ok);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`);
};
const waitFor = async (p, expr, ms = 30000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await p.evaluate(expr).catch(() => null);
    if (v) return v;
    await sleep(100);
  }
  return null;
};
const shot = async (p, name) => writeFileSync(new URL(name, OUT), Buffer.from(await p.screenshot(), "base64"));
const api = async (method, path, body, token) => {
  const r = await fetch(`${API}/${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Token ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, data: await r.json().catch(() => null) };
};
const INIT = `(() => {
  window.__copied = [];
  try { Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t) => { window.__copied.push(t); } }, configurable: true }); } catch {}
  // Share opens Marrow's share sheet on desktop (test/share-sheet.mjs covers it): pick "Copy link" at once
  new MutationObserver(() => { const b = document.querySelector('.sh-app[data-target="copy"]'); if (b && !b.__picked) { b.__picked = 1; b.click(); } }).observe(document, { childList: true, subtree: true });
  try { Object.defineProperty(navigator, 'share', { value: undefined, configurable: true }); } catch {}
})();`;
const NOW = `(() => { const h = JSON.parse(localStorage.getItem('playSongDataLS') || '[]'); const a = document.getElementById('audioPlayer'); return { id: String(h[h.length - 1]), t: a.currentTime, playing: !a.paused && !a.ended }; })()`;
const JAM = `window.__marrowJam && window.__marrowJam()`;
const click = (p, sel) => p.evaluate(`document.querySelector(${JSON.stringify(sel)}).click()`);
const login = async (p, token) => {
  await p.goto(APP);
  await sleep(500);
  await p.evaluate(`localStorage.clear(); localStorage.setItem('marrowModeLS', 'app'); localStorage.setItem('marrowTokenLS', '${token}')`);
  await p.goto(APP);
};
// Both devices' positions on the server clock at (nearly) the same moment → their difference
const pairDiff = async (pa, pb) => {
  const [a, b] = await Promise.all([pa.evaluate(JAM), pb.evaluate(JAM)]);
  return { a: a.drift, b: b.drift, diff: a.drift - b.drift, la: a.local, lb: b.local };
};
const sampleSync = async (pa, pb, n = 8, every = 500) => {
  let worst = { b: 0, diff: 0 };
  const all = [];
  for (let i = 0; i < n; i++) {
    const s = await pairDiff(pa, pb);
    all.push(s);
    worst = { b: Math.max(worst.b, Math.abs(s.b)), diff: Math.max(worst.diff, Math.abs(s.diff)) };
    await sleep(every);
  }
  return { worst, last: all[all.length - 1] };
};

const t = Date.now().toString(36);
const userA = `e2e_jam_a_${t}`;
const userB = `e2e_jam_b_${t}`;
const PASS = "bones-and-vinyl-42";
const [portA, portB] = (process.env.CDP || "9361,9362").split(",").map(Number);
const browserA = await launch(portA);
const browserB = await launch(portB);
try {
  const a = (await api("POST", "auth/signup", { username: userA, password: PASS })).data.token;
  const b = (await api("POST", "auth/signup", { username: userB, password: PASS })).data.token;
  check("two throwaway accounts", a && b);
  // the login gate asks for a verified email: DB = the SQLite copy Django runs on
  if (process.env.DB) for (const u of [userA, userB]) execFileSync("sqlite3", ["-cmd", ".timeout 8000", process.env.DB, `UPDATE accounts_user SET email_verified_at = datetime('now'), email = '${u}@example.com' WHERE username = '${u}'`]);

  // ================= 1. A starts a Jam =================
  console.log("\n== A starts a Jam ==");
  const pa = await openPage(browserA.port, { width: 1440, height: 900, init: INIT });
  await login(pa, a);
  await waitFor(pa, `document.querySelectorAll('#onlineRows .App__section-grid-item[data-song-id^="yt:"]').length > 6`, 60000);
  const cards = await pa.evaluate(`[...new Set([...document.querySelectorAll('#onlineRows .App__section-grid-item[data-song-id^="yt:"]')].map(e => e.dataset.songId))].slice(0, 6)`);
  const playCard = (p, id) => p.evaluate(`document.querySelector('#onlineRows .App__section-grid-item[data-song-id="${id}"]').click()`);
  await playCard(pa, cards[0]);
  const a1 = await waitFor(pa, `(() => { const s = ${NOW}; return s.id === ${JSON.stringify(cards[0])} && s.playing && s.t > 1 && s; })()`, 45000);
  check("A plays a song", !!a1, JSON.stringify(a1));
  await pa.evaluate(`document.querySelector('.App__song-dots, .App__np-more').click()`);
  check("Now Playing ⋯ menu has “Start a Jam”", await waitFor(pa, `document.querySelector('.App__song-menu-jam')?.textContent.includes('Start a Jam')`, 5000));
  await click(pa, ".App__song-menu-jam");
  check("Jam page opens (live, 1 listener)", await waitFor(pa, `document.querySelector('section[app-jam-page]')?.dataset.jam === 'member' && document.querySelectorAll('.jam-member').length === 1`, 10000));
  const jamA = await pa.evaluate(JAM);
  check("A's Jam carries the song, playing", jamA.song === cards[0] && jamA.jamPlaying && jamA.canControl, JSON.stringify(jamA));
  await click(pa, "#jamInvite");
  const link = await waitFor(pa, `window.__copied.find((u) => u.includes('/jam/')) || null`, 5000);
  check("Invite copies the /jam/<token> link", /\/jam\/[A-Za-z0-9_-]{16,}$/.test(link || ""), link);
  await shot(pa, "a-jam-page.png");

  // ================= 2. B joins =================
  console.log("\n== B joins ==");
  const pb = await openPage(browserB.port, { width: 1440, height: 900, init: INIT });
  await login(pb, b);
  await sleep(1500);
  await pb.goto(link.replace(/^https?:\/\/[^/]+\//, APP));
  check("invite page shows the host and Join", await waitFor(pb, `document.querySelector('section[app-jam-page]')?.dataset.jam === 'invite' && !!document.querySelector('#jamJoin')`, 15000));
  check("invite says who's inviting", (await pb.evaluate(`document.querySelector('section[app-jam-page] h1')?.textContent || ''`)).includes(userA));
  await click(pb, "#jamJoin");
  const bFollows = await waitFor(pb, `(() => { const s = ${NOW}; return s.id === ${JSON.stringify(cards[0])} && s.playing && s.t > 0.5 && s; })()`, 45000);
  check("B plays the Jam's song", !!bFollows, JSON.stringify(bFollows || (await pb.evaluate(NOW))));
  check("both pages show 2 listeners", await waitFor(pa, `document.querySelectorAll('.jam-member').length === 2`, 30000) && (await waitFor(pb, `document.querySelectorAll('.jam-member').length === 2`, 5000)));
  check("B may not control (host controls)", (await pb.evaluate(JAM)).canControl === false);
  const wantTransport = process.env.TRANSPORT || "socket";
  check(`both follow over the ${wantTransport === "socket" ? "WebSocket" : "long poll"}`, !!(await waitFor(pa, `(${JAM}).transport === '${wantTransport}'`, 8000)) && !!(await waitFor(pb, `(${JAM}).transport === '${wantTransport}'`, 8000)));
  await sleep(4000); // let the drift correction settle
  let s = await sampleSync(pa, pb);
  check("in sync: B's drift and A↔B difference < 500 ms", s.worst.b < 0.5 && s.worst.diff < 0.5, `worst B ${Math.round(s.worst.b * 1000)} ms, worst A↔B ${Math.round(s.worst.diff * 1000)} ms`);
  await shot(pb, "b-joined.png");

  // ================= 3. B follows A =================
  console.log("\n== B follows play / pause / seek / song ==");
  let t0 = Date.now();
  await click(pa, "#playingBar .pauseButton");
  const bPaused = await waitFor(pb, `!(${NOW}).playing`, 3000);
  check("A pauses → B pauses (≤ 3 s)", !!bPaused, `${Date.now() - t0} ms`);
  await sleep(1200);
  const [pA, pB] = await Promise.all([pa.evaluate(NOW), pb.evaluate(NOW)]);
  check("paused at the same second (< 500 ms apart)", !pA.playing && !pB.playing && Math.abs(pA.t - pB.t) < 0.5, `A ${pA.t.toFixed(2)} B ${pB.t.toFixed(2)}`);
  t0 = Date.now();
  await click(pa, "#playingBar .pauseButton");
  check("A plays → B plays", !!(await waitFor(pb, `(${NOW}).playing`, 5000)), `${Date.now() - t0} ms`);
  await sleep(3000);
  const before = (await pa.evaluate(NOW)).t;
  await pa.evaluate(`(() => { const el = document.getElementById('progress-container'); for (let i = 0; i < 8; i++) el.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })); })()`);
  const bSeeked = await waitFor(pb, `(${NOW}).t > ${before + 30}`, 8000);
  check("A seeks +40 s → B jumps there", !!bSeeked, `A was at ${before.toFixed(1)}, B now ${(await pb.evaluate(NOW)).t.toFixed(1)}`);
  await sleep(3000);
  s = await sampleSync(pa, pb);
  check("after the seek: still < 500 ms", s.worst.b < 0.5 && s.worst.diff < 0.5, `worst B ${Math.round(s.worst.b * 1000)} ms, A↔B ${Math.round(s.worst.diff * 1000)} ms`);
  await pa.evaluate(`document.querySelector('.ytm-back, .App__logo')?.click()`);
  await sleep(500);
  await playCard(pa, cards[1]);
  const bSong = await waitFor(pb, `(() => { const s = ${NOW}; return s.id === ${JSON.stringify(cards[1])} && s.playing && s.t > 0.3 && s; })()`, 45000);
  check("A picks another song → B switches to it", !!bSong, JSON.stringify(bSong || (await pb.evaluate(NOW))));
  await sleep(4000);
  s = await sampleSync(pa, pb);
  check("new song: < 500 ms", s.worst.b < 0.5 && s.worst.diff < 0.5, `worst B ${Math.round(s.worst.b * 1000)} ms, A↔B ${Math.round(s.worst.diff * 1000)} ms`);

  // ================= 4. control rules =================
  console.log("\n== who controls ==");
  await click(pb, "#playingBar .forwardButton");
  await sleep(2500);
  const bAfterNext = await pb.evaluate(NOW);
  check("B (no control) Next → refused, stays on the Jam's song", bAfterNext.id === cards[1] && bAfterNext.playing, JSON.stringify(bAfterNext));
  check("…with a toast naming the host", (await pb.evaluate(`document.querySelector('body > .toast')?.textContent || ''`)).includes("picks the songs"));
  // every member may Play / Pause for everyone (2026-12-31)
  await click(pb, "#playingBar .pauseButton");
  check("B (no song control) pauses → A pauses too", !!(await waitFor(pa, `!(${NOW}).playing`, 4000)));
  await sleep(1000);
  check("…and B stays paused (not pulled back)", !(await pb.evaluate(NOW)).playing);
  await click(pb, "#playingBar .pauseButton");
  check("B plays → A plays", !!(await waitFor(pa, `(${NOW}).playing`, 5000)));
  await sleep(2500);
  await pa.evaluate(`document.querySelector('#jamBanner')?.click()`);
  await waitFor(pa, `!!document.querySelector('#jamEveryone')`, 5000);
  await click(pa, "#jamEveryone");
  check("host: “everyone controls” on → B may control", !!(await waitFor(pb, `(${JAM}).canControl === true`, 5000)));
  await click(pb, "#playingBar .pauseButton");
  check("B pauses → A pauses", !!(await waitFor(pa, `!(${NOW}).playing`, 4000)));
  await click(pb, "#playingBar .pauseButton");
  check("B plays → A plays", !!(await waitFor(pa, `(${NOW}).playing`, 5000)));

  // ================= 5. Jam queue =================
  console.log("\n== Jam queue ==");
  const token = link.split("/jam/")[1];
  const qSong = await pa.evaluate(`(() => { const s = JSON.parse(localStorage.getItem('songsLS')).find((x) => x.id === ${JSON.stringify(cards[2])}); return { id: s.id, name: s.songName, singer: s.songSinger, image: s.songImage, song: s.songAudio || '', videoId: s.videoId, duration: s.duration }; })()`);
  const q = await api("POST", `jams/${token}/queue`, { song: qSong }, b);
  check("B adds a song to the Jam queue", q.status === 200 && q.data.queue.length === 1, q.status);
  await waitFor(pa, `document.querySelectorAll('.jam-queue li').length === 1`, 5000);
  await click(pa, "#playingBar .forwardButton");
  const qa = await waitFor(pa, `(() => { const s = ${NOW}; return s.id === ${JSON.stringify(cards[2])} && s.playing && s; })()`, 45000);
  const qb = await waitFor(pb, `(() => { const s = ${NOW}; return s.id === ${JSON.stringify(cards[2])} && s.playing && s; })()`, 45000);
  check("Next takes the Jam queue's song, on both", !!qa && !!qb);
  check("the queue is empty again", !!(await waitFor(pa, `(${JAM}) && document.querySelectorAll('.jam-queue li').length === 0`, 5000)));
  await sleep(4000);
  s = await sampleSync(pa, pb);
  check("queued song: < 500 ms", s.worst.b < 0.5 && s.worst.diff < 0.5, `worst B ${Math.round(s.worst.b * 1000)} ms, A↔B ${Math.round(s.worst.diff * 1000)} ms`);
  await shot(pa, "a-queue.png");

  // ================= phone size =================
  console.log("\n== phone ==");
  const pm = await openPage(browserB.port, { width: 390, height: 844, mobile: true, init: INIT });
  await pm.goto(APP);
  check("phone: the Jam pill shows", !!(await waitFor(pm, `!!document.querySelector('#jamBanner')`, 15000)));
  await shot(pm, "phone-banner.png");
  await click(pm, "#jamBanner");
  check("phone: pill opens the Jam page", !!(await waitFor(pm, `document.querySelector('section[app-jam-page]')?.dataset.jam === 'member'`, 5000)));
  await sleep(800);
  const wide = await pm.evaluate(`(() => { const r = document.querySelector('.App__main-view').getBoundingClientRect(); return [...document.querySelectorAll('section[app-jam-page] *')].filter((e) => { const b = e.getBoundingClientRect(); return b.width && b.right > r.right + 1; }).map((e) => e.className).slice(0, 3); })()`);
  check("phone: the Jam page fits (no sideways scroll)", !wide.length, wide.join(", "));
  await shot(pm, "phone-page.png");
  await Promise.race([pm.send("Page.close").catch(() => {}), sleep(1500)]); // (the answer can be lost with the page)
  await sleep(500);

  // ================= 6. End =================
  console.log("\n== End ==");
  await click(pa, "#jamEnd");
  await waitFor(pa, `!!document.querySelector('#jamEndYes')`, 3000);
  await click(pa, "#jamEndYes");
  check("A is out of the Jam", !!(await waitFor(pa, `!(${JAM}).token`, 3000)));
  check("B sees the Jam end (banner gone, toast)", !!(await waitFor(pb, `!(${JAM}).token && !document.querySelector('#jamBanner')`, 30000)));
  check("ended Jam answers 404 JAM_ENDED", (await api("GET", `jams/${token}`, undefined, b)).data?.error?.code === "JAM_ENDED");
  const errs = [...pa.logs, ...pb.logs].filter((l) => /^(error|EXC)/.test(l) && !/Failed to load resource|404|JAM_ENDED/.test(l));
  check("no errors in the console", !errs.length, errs.slice(0, 3).map((e) => e.slice(0, 160)).join(" | "));
} catch (e) {
  console.error(e);
  results.push(false);
} finally {
  browserA.close();
  browserB.close();
}
const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);
