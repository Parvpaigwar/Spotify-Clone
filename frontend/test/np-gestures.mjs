// Phone Now Playing gestures + the player bar heart (2026-12-02 fixes), App mode, 390px touch emulation:
//  1. player bar heart on Home = a real toggle (like → unlike → like), in sync with the song page's heart, the
//     liked ids (likedsongDataLS) and the server's Liked Songs;
//  2. song page: swipe left = next song, swipe right = previous, a short sideways drag springs back, a vertical
//     drag scrolls the page and never changes the song;
//  3. song page: dragging the seek bar scrubs (currentTime follows the finger), a tap seeks too.
// Touch input goes through Input.dispatchTouchEvent, so the browser's real touch-action / pointercancel rules apply.
// Needs the Angular dev server (APP) + Django (API). Uses a throwaway e2e_npg_* account.
// Run: APP=http://localhost:4296/ API=http://localhost:8000/api/v1 node --experimental-websocket test/np-gestures.mjs
import { mkdirSync, writeFileSync } from "node:fs";
import { launch, openPage, sleep } from "./cdp.mjs";

const APP = process.env.APP || "http://localhost:4280/";
const API = process.env.API || "http://localhost:8000/api/v1";
const OUT = new URL("./out/np-gestures/", import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });
const browser = await launch(Number(process.env.CDP_PORT || 9473));
const page = await openPage(browser.port, { width: 390, height: 844, mobile: true });
const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`);
};
const waitFor = async (expr, ms = 20000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await page.evaluate(expr).catch(() => null);
    if (v) return v;
    await sleep(200);
  }
  return null;
};
const snap = async (name) => writeFileSync(`${OUT}${name}.png`, Buffer.from(await page.screenshot(), "base64"));
const current = () => page.evaluate(`String(JSON.parse(localStorage.getItem('playSongDataLS') || '[]').slice(-1)[0])`);
const liked = () => page.evaluate(`JSON.parse(localStorage.getItem('likedsongDataLS') || '[]').map(String)`);
const touch = (type, x, y) => page.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y, id: 1, radiusX: 4, radiusY: 4, force: 1 }] });
/** A finger drag from (x0, y0) to (x1, y1) in `steps` moves, `ms` apart. */
const drag = async (x0, y0, x1, y1, steps = 14, ms = 16) => {
  await touch("touchStart", x0, y0);
  for (let i = 1; i <= steps; i++) {
    await touch("touchMove", x0 + ((x1 - x0) * i) / steps, y0 + ((y1 - y0) * i) / steps);
    await sleep(ms);
  }
  await touch("touchEnd");
};
const rect = (sel) => page.evaluate(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`);
const audio = `document.getElementById('audioPlayer')`;
const playing = (min = 0.5) => waitFor(`(() => { const a = ${audio}; return a.duration > 5 && !a.paused && a.currentTime > ${min} && a.currentTime; })()`, 45000);

// Throwaway account (never the shared local "guest")
const user = `e2e_npg_${Date.now().toString(36)}`;
const { token } = await (await fetch(`${API}/auth/signup`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: user, password: "bones-and-beats-42" }) })).json();
const serverLiked = async () => ((await (await fetch(`${API}/library/liked`, { headers: { Authorization: `Token ${token}` } })).json()).tracks || []).length;

await page.goto(APP);
await sleep(800);
await page.evaluate(`localStorage.clear(); localStorage.setItem('marrowModeLS', 'app'); localStorage.setItem('marrowTokenLS', '${token}')`);
await page.goto(APP);
await waitFor(`document.querySelectorAll('[data-song-id]').length > 3`, 45000);
await sleep(1500);
// Marrow's own songs (Cloudinary files): quick and independent of the catalog. Not song 1 (startup) / 7 (big file).
await page.evaluate(`(() => { const c = [...document.querySelectorAll('[data-song-id]')].find((e) => /^\\d+$/.test(e.dataset.songId) && !['1', '7'].includes(e.dataset.songId)); c.click(); })()`);
check("a song plays", !!(await playing()));
const songA = await current();

// ---------- 1. player bar heart on Home (song page closed) ----------
const barHeart = `(() => { const b = document.querySelector('#playingBar .likeButton'); return { on: b.classList.contains('is-liked'), pressed: b.getAttribute('aria-pressed'), icon: b.querySelector('i').className }; })()`;
const pageHeart = `(() => { const b = document.querySelector('#youtubeBox .App__np-title .App__np-icon[aria-pressed]'); return b && b.getAttribute('aria-pressed') === 'true'; })()`;
check("song page closed (Home)", !(await page.evaluate(`document.getElementById('youtubeBox').classList.contains('is-expanded')`)));
const h0 = await page.evaluate(barHeart);
check("heart starts empty", !h0.on && /fa-regular/.test(h0.icon), JSON.stringify(h0));
const states = [];
for (const want of [true, false, true]) {
  await page.evaluate(`document.querySelector('#playingBar .likeButton').click()`);
  await sleep(150);
  const h = await page.evaluate(barHeart);
  const ids = await liked();
  const pageOn = await page.evaluate(pageHeart);
  await sleep(500); // the server call
  const server = await serverLiked();
  states.push(`${want ? "like" : "unlike"}: bar=${h.on} page=${pageOn} local=${ids.includes(songA)} server=${server}`);
  check(`player bar ${want ? "like" : "unlike"}: bar + song page + Liked Songs + server agree`,
    h.on === want && /fa-solid/.test(h.icon) === want && h.pressed === String(want) && pageOn === want && ids.includes(songA) === want && server === (want ? 1 : 0),
    states[states.length - 1]);
}
// And the other way round: the song page's heart changes the bar's
await page.evaluate(`document.querySelector('#youtubeBox .App__np-title .App__np-icon[aria-pressed]').click()`);
await sleep(150);
check("song page unlike → bar heart empties", !(await page.evaluate(barHeart)).on && !(await liked()).includes(songA));

// ---------- open the song page ----------
await page.evaluate(`document.querySelector('#playingBar .music img').click()`);
check("song page open", !!(await waitFor(`document.getElementById('youtubeBox').classList.contains('is-expanded')`)));
await sleep(800);
await snap("song-page");
const W = 390;

// ---------- 3. seek bar drag (first: song A is playing) ----------
const seek = await rect("#youtubeBox .App__seek-track");
const top = await page.evaluate(`(() => { const r = document.querySelector('#youtubeBox .App__seek-track').getBoundingClientRect(); const e = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return e && e.closest('.App__seek-track') ? 'track' : (e?.className || 'nothing'); })()`);
check("seek bar is on top (nothing covers it)", top === "track", top);
check("seek bar takes the touch (touch-action: none)", (await page.evaluate(`getComputedStyle(document.querySelector('#youtubeBox .App__seek-track')).touchAction`)) === "none");
const dur = await page.evaluate(`${audio}.duration`);
const y = seek.y + seek.h / 2;
await touch("touchStart", seek.x + seek.w * 0.1, y);
for (let i = 1; i <= 12; i++) {
  await touch("touchMove", seek.x + seek.w * (0.1 + (0.6 * i) / 12), y);
  await sleep(16);
}
const midDrag = await page.evaluate(`(() => { const t = document.querySelector('#youtubeBox .App__seek-track'); return { dragging: t.classList.contains('is-dragging'), knob: parseFloat(document.querySelector('#youtubeBox .App__seek-knob').style.left) }; })()`);
check("knob follows the finger while dragging", midDrag.dragging && Math.abs(midDrag.knob - 70) < 3, JSON.stringify(midDrag));
await touch("touchEnd");
await sleep(400);
const t1 = await page.evaluate(`${audio}.currentTime`);
check("drag forward seeks (≈70%)", Math.abs(t1 / dur - 0.7) < 0.03, `${t1.toFixed(1)} of ${dur.toFixed(1)}`);
await drag(seek.x + seek.w * 0.7, y, seek.x + seek.w * 0.25, y, 10);
await sleep(400);
const t2 = await page.evaluate(`${audio}.currentTime`);
check("drag back seeks (≈25%)", Math.abs(t2 / dur - 0.25) < 0.03, `${t2.toFixed(1)}`);
await touch("touchStart", seek.x + seek.w * 0.5, y);
await touch("touchEnd");
await sleep(400);
const t3 = await page.evaluate(`${audio}.currentTime`);
check("tap on the seek bar seeks (≈50%)", Math.abs(t3 / dur - 0.5) < 0.03, `${t3.toFixed(1)}`);
check("seeking never changed the song", (await current()) === songA);

// ---------- 2. swipes on the song page ----------
const cover = await rect("#youtubeBox .App__now-stage");
const cy = cover.y + cover.h / 2;
// a vertical drag scrolls the page, same song
const scroll0 = await page.evaluate(`document.getElementById('youtubeBox').scrollTop`);
await drag(W / 2, cy + 60, W / 2 + 6, cy - 220, 14);
await sleep(600);
const scroll1 = await page.evaluate(`document.getElementById('youtubeBox').scrollTop`);
check("vertical drag scrolls the page, song unchanged", scroll1 > scroll0 + 50 && (await current()) === songA, `scrollTop ${scroll0} → ${scroll1}`);
await page.evaluate(`document.getElementById('youtubeBox').scrollTo({ top: 0 })`);
await sleep(400);
// a short sideways drag springs back
await touch("touchStart", W / 2, cy);
for (let i = 1; i <= 6; i++) {
  await touch("touchMove", W / 2 - i * 10, cy);
  await sleep(40);
}
await sleep(30);
const springing = await page.evaluate(`document.querySelector('#youtubeBox .App__now-stage').style.transform`);
await touch("touchEnd");
await sleep(500);
const settled = await page.evaluate(`document.querySelector('#youtubeBox .App__now-stage').style.transform`);
check("short drag springs back, song unchanged", (await current()) === songA && /translate3d/.test(springing) && settled === "", `during "${springing}" → after "${settled}"`);
// the cover follows the finger during a swipe
await touch("touchStart", W * 0.8, cy);
for (let i = 1; i <= 8; i++) {
  await touch("touchMove", W * 0.8 - i * 15, cy);
  await sleep(20);
}
await sleep(40);
const following = await page.evaluate(`document.querySelector('#youtubeBox .App__now-stage').style.transform`);
const m = /translate3d\((-?[\d.]+)px/.exec(following);
check("cover follows the finger (transform)", !!m && Number(m[1]) < -80, following);
// ... and past 30% it becomes Next
for (let i = 9; i <= 16; i++) {
  await touch("touchMove", W * 0.8 - i * 15, cy);
  await sleep(16);
}
await touch("touchEnd");
const songB = await waitFor(`(() => { const id = String(JSON.parse(localStorage.getItem('playSongDataLS')).slice(-1)[0]); return id !== ${JSON.stringify(songA)} && id; })()`, 5000);
check("swipe left = next song", !!songB, `${songA} → ${songB}`);
await sleep(700);
check("cover back in place after the slide", (await page.evaluate(`document.querySelector('#youtubeBox .App__now-stage').style.transform`)) === "");
await snap("after-next");
// swipe right = previous (right away, so Previous steps back instead of restarting the song)
await page.evaluate(`(() => { const a = ${audio}; if (a.currentTime > 1) a.currentTime = 0; })()`);
await drag(W * 0.2, cy, W * 0.85, cy, 10, 16);
const back = await waitFor(`String(JSON.parse(localStorage.getItem('playSongDataLS')).slice(-1)[0]) === ${JSON.stringify(songA)}`, 5000);
check("swipe right = previous song", !!back, `${songB} → ${await current()}`);
await sleep(700);
// a fast short fling counts too
await drag(W * 0.6, cy, W * 0.6 - 70, cy, 3, 16);
const flung = await waitFor(`String(JSON.parse(localStorage.getItem('playSongDataLS')).slice(-1)[0]) !== ${JSON.stringify(songA)}`, 5000);
check("fast short fling = next", !!flung, await current());
await sleep(700);
// a sideways drag that starts on the seek bar seeks, it never changes the song
const before = await current();
const s2 = await rect("#youtubeBox .App__seek-track");
if (s2.y > 0 && s2.y < 800) {
  await drag(s2.x + s2.w * 0.8, s2.y + s2.h / 2, s2.x + s2.w * 0.1, s2.y + s2.h / 2, 12);
  await sleep(600);
  check("sideways drag on the seek bar is a seek, not a swipe", (await current()) === before);
}

const errs = page.logs.filter((l) => /^(error|EXC)/.test(l) && !/Failed to load resource|net::|404|429/.test(l));
check("no errors", !errs.length, errs.slice(0, 3).map((e) => e.slice(0, 160)).join(" | "));
await fetch(`${API}/auth/logout`, { method: "POST", headers: { Authorization: `Token ${token}` } });
console.log(`\n${results.filter(Boolean).length}/${results.length} passed  (throwaway user ${user})`);
browser.close();
process.exit(results.every(Boolean) ? 0 : 1);
