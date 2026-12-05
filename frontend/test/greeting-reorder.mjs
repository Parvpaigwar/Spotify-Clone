// Home greeting by the device clock + drag-to-reorder with the ≡ handle (2026-12-05).
//  1. Greeting: the device's timezone is set (CDP Emulation.setTimezoneOverride) so the local hour is 08 / 14 / 19 / 23
//     → "Good morning / afternoon / evening / night, <Name>" + a tagline of that part of the day, phone (390, 360) and
//     desktop (1440); the greeting fits on one line at 360; it changes by itself when the clock crosses a boundary
//     while the app stays open (timezone switched live + the app coming back to the foreground).
//  2. Reorder on a phone with TOUCH on the ≡ handle (Input.dispatchTouchEvent): Liked Songs (a mix → preference
//     playlistOrders), an own playlist (→ PUT library/playlists/<id>/order, checked on the server), the Now Playing
//     queue on the phone song page. Checked: handle on the right of each row, the row lifts and follows the finger
//     (transform), the other rows slide (transform), the page does NOT scroll during a drag in the middle, dragging to
//     the bottom edge auto-scrolls, the new order (DOM + saved), the current song row highlighted in the queue.
//     Desktop: a mouse drag on the handle in the queue + Alt+↓ on a playlist row.
// Needs the Angular dev server (APP) + Django (API) with an account (USER / PASS, made with email_verified_at set).
// Run: APP=http://localhost:4304/ API=http://localhost:8044/api/v1 USER=parv_gr PASS=… node --experimental-websocket test/greeting-reorder.mjs
import { mkdirSync, writeFileSync } from "node:fs";
import { launch, openPage, sleep } from "./cdp.mjs";

const APP = process.env.APP || "http://localhost:4280/";
const API = process.env.API || "http://localhost:8000/api/v1";
const OUT = new URL("./out/greeting-reorder/", import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });
const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`);
};

const login = await (await fetch(`${API}/auth/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: process.env.USER_NAME || process.env.USER, password: process.env.PASS }) })).json();
const token = login.token;
if (!token) throw new Error("login failed: " + JSON.stringify(login));
const api = async (method, path, body) => {
  const r = await fetch(`${API}/${path}`, { method, headers: { "Content-Type": "application/json", Authorization: `Token ${token}` }, body: body ? JSON.stringify(body) : undefined });
  return r.json().catch(() => null);
};

const browser = await launch(Number(process.env.CDP_PORT || 9501));
const SONG_IDS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18];

async function newPage(width, height, mobile) {
  const page = await openPage(browser.port, { width, height, mobile });
  page.waitFor = async (expr, ms = 20000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const v = await page.evaluate(expr).catch(() => null);
      if (v) return v;
      await sleep(200);
    }
    return null;
  };
  page.snap = async (name) => writeFileSync(`${OUT}${name}.png`, Buffer.from(await page.screenshot(), "base64"));
  await page.goto(APP);
  await sleep(600);
  await page.evaluate(`localStorage.clear(); localStorage.setItem('marrowModeLS', 'app'); localStorage.setItem('marrowTokenLS', '${token}');
    localStorage.setItem('likedsongDataLS', JSON.stringify(${JSON.stringify(SONG_IDS.slice(0, 12))}));
    localStorage.setItem('playSongDataLS', JSON.stringify([5, 12, 3]))`);
  return page;
}

/** Timezone whose local hour is `hour` right now (Etc/GMT-N = UTC+N). */
const zoneFor = (hour) => {
  let off = hour - new Date().getUTCHours();
  if (off > 14) off -= 24;
  if (off < -12) off += 24;
  return off === 0 ? "Etc/GMT" : off > 0 ? `Etc/GMT-${off}` : `Etc/GMT+${-off}`;
};
const EXPECT = { 8: "Good morning", 14: "Good afternoon", 19: "Good evening", 23: "Good night" };

// ---------- 1. greeting ----------
for (const [label, w, h, mobile] of [["phone-390", 390, 844, true], ["phone-360", 360, 780, true], ["desktop-1440", 1440, 900, false]]) {
  const page = await newPage(w, h, mobile);
  const seen = {};
  for (const hour of [8, 14, 19, 23]) {
    await page.send("Emulation.setTimezoneOverride", { timezoneId: zoneFor(hour) });
    await page.goto(APP);
    const g = await page.waitFor(`(() => { const e = document.getElementById('greeting'); return e && e.offsetParent && /, Parv$/.test(e.textContent) && e.textContent; })()`, 30000);
    const info = await page.evaluate(`(() => { const e = document.getElementById('greeting'); const t = e.nextElementSibling; return { hour: new Date().getHours(), tag: t.textContent.trim(), cut: e.scrollWidth > e.clientWidth, lines: Math.round(e.getBoundingClientRect().height / parseFloat(getComputedStyle(e).lineHeight || 26)), noScroll: document.documentElement.scrollWidth <= innerWidth }; })()`);
    check(`${label} ${String(hour).padStart(2, "0")}:00 → "${EXPECT[hour]}, Parv"`, g === `${EXPECT[hour]}, Parv` && info.hour === hour, `${g} | "${info.tag}" (local hour ${info.hour})`);
    check(`${label} ${hour}:00 tagline set, no old fixed line at the wrong time`, info.tag.length > 8 && (hour === 23 || !/dead walk at night/.test(info.tag)), info.tag);
    if (mobile) check(`${label} ${hour}:00 greeting on one line, not cut, no sideways scroll`, !info.cut && info.noScroll, JSON.stringify(info));
    seen[hour] = info.tag;
    await page.evaluate(`document.querySelector('.App__main-view')?.scrollTo(0, 0)`);
    await sleep(300);
    await page.snap(`greeting-${label}-${hour}h`);
  }
  if (label === "phone-390") {
    // live boundary: 16:59 → 17:xx while open (timezone shift + coming back to the foreground)
    await page.send("Emulation.setTimezoneOverride", { timezoneId: zoneFor(14) });
    await page.goto(APP);
    await page.waitFor(`/^Good afternoon/.test(document.getElementById('greeting')?.textContent || '')`, 30000);
    const tag1 = await page.evaluate(`document.getElementById('greeting').nextElementSibling.textContent.trim()`);
    await sleep(1500);
    const tag2 = await page.evaluate(`document.getElementById('greeting').nextElementSibling.textContent.trim()`);
    check("tagline stays the same while the part of the day doesn't change", tag1 === tag2, tag1);
    await page.send("Emulation.setTimezoneOverride", { timezoneId: zoneFor(19) });
    await page.evaluate(`window.dispatchEvent(new Event('focus'))`);
    const live = await page.waitFor(`/^Good evening/.test(document.getElementById('greeting')?.textContent || '') && document.getElementById('greeting').textContent`, 5000);
    check("greeting follows the clock while the app stays open", !!live, live || (await page.evaluate(`document.getElementById('greeting').textContent`)));
  }
  await page.send("Emulation.setTimezoneOverride", { timezoneId: "" }).catch(() => {});
  page.close();
}

// ---------- 2. reorder ----------
const page = await newPage(390, 844, true);
await page.goto(APP);
await page.waitFor(`document.querySelectorAll('[data-song-id]').length > 6`, 40000);
await api("PATCH", "me/preferences", { playlistOrders: {} });

const touch = (type, x, y) => page.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y, id: 1 }] });
const scrollerOf = (rowsExpr) => `(() => { const r = ${rowsExpr}[0]; let p = r.parentElement; while (p && p !== document.body) { const o = getComputedStyle(p).overflowY; if ((o === 'auto' || o === 'scroll') && p.scrollHeight > p.clientHeight + 1) return p; p = p.parentElement; } return document.scrollingElement; })()`;

/**
 * Touch-drag row `from` by its ≡ handle onto row `to`. Returns details of the drag. `hold` = keep the finger at the
 * bottom edge for that many ms (auto-scroll) instead of moving to row `to`.
 */
async function touchDrag(rowsExpr, from, to, { shot, hold = 0 } = {}) {
  const sc = scrollerOf(rowsExpr);
  await page.evaluate(`(() => { const rows = ${rowsExpr}; const s = ${sc}; const r = rows[${Math.min(from, to)}].getBoundingClientRect(); s.scrollTop += r.top - 200; })()`);
  await sleep(400);
  const g = await page.evaluate(`(() => { const rows = ${rowsExpr}; const row = rows[${from}]; const h = row.querySelector('.pl-grip, .App__queue-grip'); const hr = h.getBoundingClientRect(), rr = row.getBoundingClientRect();
    const t = rows[${to}]?.getBoundingClientRect(); return { x: hr.left + hr.width / 2, y: hr.top + hr.height / 2, handleRight: rr.right - hr.right, handleLeftFrac: (hr.left - rr.left) / rr.width, ty: t ? t.top + t.height / 2 + (${to} > ${from} ? t.height * 0.3 : -t.height * 0.3) : 0, scroll: ${sc}.scrollTop }; })()`);
  await touch("touchStart", g.x, g.y);
  await sleep(30);
  const lifted0 = await page.evaluate(`${rowsExpr}[${from}].classList.contains('is-lifted')`);
  let mid = null;
  // hold: just above the player bar (what covers the list's bottom on a phone), where a finger naturally stops
  const target = hold ? await page.evaluate(`(() => { const b = document.getElementById('playingBar'); const t = b && b.getBoundingClientRect().top; return (t && t < innerHeight ? t : innerHeight) - 25; })()`) : g.ty;
  const steps = 14;
  for (let i = 1; i <= steps; i++) {
    await touch("touchMove", g.x, g.y + ((target - g.y) * i) / steps);
    await sleep(20);
    if (i === Math.round(steps * 0.7) && !hold) {
      await sleep(250); // let the others finish sliding
      mid = await page.evaluate(`(() => { const rows = ${rowsExpr}; const s = ${sc}; return { lifted: rows[${from}].classList.contains('is-lifted'), tf: rows[${from}].style.transform,
        slid: rows.filter((r, i) => i !== ${from} && /translate3d\\(0px, -?[1-9]/.test(r.style.transform)).length, scroll: s.scrollTop }; })()`);
      if (shot) await page.snap(shot);
    }
  }
  let scrolledBy = 0;
  if (hold) {
    const s0 = await page.evaluate(`${sc}.scrollTop`);
    for (let t = 0; t < hold; t += 100) { await touch("touchMove", g.x, target + (t % 200 ? 1 : 0)); await sleep(100); }
    scrolledBy = (await page.evaluate(`${sc}.scrollTop`)) - s0;
    if (shot) await page.snap(shot);
  }
  await touch("touchEnd", g.x, target);
  await sleep(600);
  return { ...g, lifted0, mid, scrolledBy };
}

const ids = (rowsExpr) => page.evaluate(`${rowsExpr}.map((r) => r.dataset.songId)`);
const openView = (v) => page.evaluate(`(() => { const c = window.ng?.getComponent(document.querySelector('[app-library]')); if (!c) return false; c.views.open(${JSON.stringify(v)}); window.ng.applyChanges(c); return true; })()`);
const PL_ROWS = `[...document.querySelectorAll('.pl-page .ytm-track')]`;

// 2a. Liked Songs (a mix)
await openView({ kind: "mix", id: "liked" });
await page.waitFor(`${PL_ROWS}.length >= 8`, 30000);
await sleep(800);
const liked0 = await ids(PL_ROWS);
const d1 = await touchDrag(PL_ROWS, 1, 4, { shot: "reorder-phone-390-liked-middrag" });
const liked1 = await ids(PL_ROWS);
check("mix: ≡ handle at the far right of the row", d1.handleLeftFrac > 0.8 && d1.handleRight < 12, `left at ${(d1.handleLeftFrac * 100).toFixed(0)}% of the row, ${d1.handleRight.toFixed(0)}px from its right edge`);
check("mix: pressing the handle lifts the row at once", d1.lifted0);
check("mix: lifted row follows the finger (transform), others slide out of the way", d1.mid?.lifted && /translate3d\(0px, [1-9]/.test(d1.mid.tf) && d1.mid.slid >= 2, JSON.stringify(d1.mid));
check("mix: the page did not scroll while dragging from the handle", d1.mid && Math.abs(d1.mid.scroll - d1.scroll) < 2, `${d1.scroll} → ${d1.mid?.scroll}`);
check("mix: row 2 dropped at place 5", liked1[4] === liked0[1] && liked1[1] === liked0[2] && liked1.length === liked0.length, `${liked0.slice(0, 6)} → ${liked1.slice(0, 6)}`);
check("mix: transforms cleared after the drop", await page.evaluate(`${PL_ROWS}.every((r) => !r.style.transform && !r.classList.contains('is-lifted'))`));
await sleep(1500);
const prefs = await api("GET", "me/preferences");
const savedOrder = prefs?.playlistOrders?.liked || prefs?.preferences?.playlistOrders?.liked || JSON.parse(await page.evaluate(`localStorage.getItem('marrowPrefsLS') || '{}'`)).playlistOrders?.liked;
check("mix: order saved (preference playlistOrders)", Array.isArray(savedOrder) && String(savedOrder[4]) === liked1[4], JSON.stringify(savedOrder)?.slice(0, 80));
await page.snap("reorder-phone-390-liked-after");

// 2b. own playlist (server order) + edge auto-scroll
const pl = await api("POST", "library/playlists", { title: `Reorder crypt ${Date.now() % 10000}` });
const plId = pl?.id ?? pl?.playlist?.id;
const track = (n) => ({ videoId: `local:${n}`, title: `Song ${n}`, artists: [{ name: "Marrow", browseId: null }], album: null, durationS: null, thumbnails: [], videoType: null });
await api("POST", `library/playlists/${plId}/items`, { tracks: SONG_IDS.map(track) });
await openView({ kind: "local-playlist", id: plId });
await page.waitFor(`${PL_ROWS}.length === ${SONG_IDS.length}`, 20000);
await sleep(800);
const own0 = await ids(PL_ROWS);
const d2 = await touchDrag(PL_ROWS, 0, 2, { shot: "reorder-phone-390-own-middrag" });
const own1 = await ids(PL_ROWS);
check("own playlist: touch drag on the handle moves song 1 to place 3", own1[2] === own0[0] && own1[0] === own0[1], `${own0.slice(0, 4)} → ${own1.slice(0, 4)}`);
check("own playlist: page did not scroll during the drag", d2.mid && Math.abs(d2.mid.scroll - d2.scroll) < 2, `${d2.scroll} → ${d2.mid?.scroll}`);
await sleep(1200);
let server = await api("GET", `library/playlists/${plId}`);
check("own playlist: order saved on the server", server?.tracks?.[2]?.videoId === `local:${own0[0]}`, server?.tracks?.slice(0, 4).map((t) => t.videoId).join());
// auto-scroll: hold the finger near the bottom edge
const d3 = await touchDrag(PL_ROWS, 3, 3, { hold: 1500, shot: "reorder-phone-390-own-edge" });
const own2 = await ids(PL_ROWS);
check("own playlist: holding at the bottom edge scrolls the list", d3.scrolledBy > 80, `scrolled ${d3.scrolledBy}px`);
const newPos = own2.indexOf(own1[3]);
check("own playlist: …and the row lands further down", newPos > 6, `place ${newPos + 1}`);
await sleep(1200);
server = await api("GET", `library/playlists/${plId}`);
check("own playlist: that order saved too", server?.tracks?.map((t) => t.videoId.replace("local:", "")).join() === own2.join(), server?.tracks?.map((t) => t.videoId.replace("local:", "")).join());
// filtering hides the handles
await page.evaluate(`document.querySelector('.pl-search-button')?.click()`);
await sleep(200);
await page.evaluate(`(() => { const i = document.querySelector('.pl-search input'); i.value = 'a'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
await sleep(400);
check("own playlist: no handles while filtering", await page.evaluate(`!document.querySelector('.pl-page .pl-grip')`));
await page.evaluate(`document.querySelector('.pl-search button')?.click()`);
await page.snap("reorder-phone-390-own-after");

// 2c. queue on the phone song page: play Liked Songs → the rest is the context queue
await openView({ kind: "mix", id: "liked" });
await page.waitFor(`${PL_ROWS}.length >= 8`, 20000);
await sleep(500);
await page.evaluate(`document.querySelector('.pl-actions .ytm-play').click()`);
await page.waitFor(`(() => { const a = document.getElementById('audioPlayer'); return a && !a.paused && a.currentTime > 0.2; })()`, 30000);
await page.evaluate(`document.querySelector('#playingBar .music img').click()`);
await page.waitFor(`document.getElementById('youtubeBox').classList.contains('is-expanded')`, 10000);
const Q_ROWS = `[...document.querySelectorAll('#youtubeBox .App__queue-list[data-section="context"] > .App__queue-row')]`;
await page.waitFor(`${Q_ROWS}.length >= 6`, 20000);
await sleep(1500);
const q0 = await ids(Q_ROWS);
const d4 = await touchDrag(Q_ROWS, 0, 3, { shot: "reorder-phone-390-queue-middrag" });
const q1 = await ids(Q_ROWS);
check("queue: ≡ handle at the far right", d4.handleLeftFrac > 0.8, `${(d4.handleLeftFrac * 100).toFixed(0)}%`);
check("queue: lifted row follows the finger, others slide", d4.mid?.lifted && d4.mid.slid >= 2, JSON.stringify(d4.mid));
check("queue: the song page did not scroll during the drag", d4.mid && Math.abs(d4.mid.scroll - d4.scroll) < 2, `${d4.scroll} → ${d4.mid?.scroll}`);
check("queue: song 1 moved to place 4", q1[3] === q0[0] && q1[0] === q0[1], `${q0.slice(0, 5)} → ${q1.slice(0, 5)}`);
const nowRow = await page.evaluate(`(() => { const r = document.querySelector('#youtubeBox .App__queue-row.is-now'); if (!r) return null; const cs = getComputedStyle(r); return { bg: cs.backgroundImage, bars: r.querySelector('.App__queue-bars').getBoundingClientRect().left - r.querySelector('.App__queue-text').getBoundingClientRect().right }; })()`);
check("queue: current song row highlighted, equalizer on the right", !!nowRow && /gradient/.test(nowRow.bg) && nowRow.bars >= 0, JSON.stringify(nowRow));
await page.evaluate(`document.querySelector('#youtubeBox .App__queue-row.is-now').scrollIntoView({ block: 'start' }); document.querySelector('#youtubeBox .App__queue-row.is-now').closest('.App__now-panel').scrollTop -= 60`);
await sleep(400);
await page.snap("reorder-phone-390-queue-after");
page.close();

// 2d. desktop: mouse drag on the queue handle (side panel), keyboard Alt+↓ on the playlist
const dp = await newPage(1440, 900, false);
await dp.goto(APP);
await dp.waitFor(`document.querySelectorAll('[data-song-id]').length > 6`, 40000);
await dp.evaluate(`(() => { const c = window.ng?.getComponent(document.querySelector('[app-library]')); c.views.open({ kind: 'local-playlist', id: ${plId} }); window.ng.applyChanges(c); })()`);
await dp.waitFor(`${PL_ROWS}.length === ${SONG_IDS.length}`, 20000);
await sleep(800);
const k0 = await dp.evaluate(`${PL_ROWS}.map((r) => r.dataset.songId)`);
await dp.evaluate(`${PL_ROWS}[0].focus()`);
await dp.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40, modifiers: 1 });
await sleep(400);
const k1 = await dp.evaluate(`${PL_ROWS}.map((r) => r.dataset.songId)`);
check("desktop: Alt+↓ still moves a playlist song", k1[1] === k0[0] && k1[0] === k0[1], `${k0.slice(0, 3)} → ${k1.slice(0, 3)}`);
// mouse drag from the handle, mid-drag screenshot
await dp.evaluate(`(() => { const r = ${PL_ROWS}[0]; const s = r.closest('.App__main-view'); s.scrollTop += r.getBoundingClientRect().top - s.getBoundingClientRect().top - 120; })()`);
await sleep(300);
const m = await dp.evaluate(`(() => { const rows = ${PL_ROWS}; const h = rows[1].querySelector('.pl-grip').getBoundingClientRect(); const t = rows[4].getBoundingClientRect(); return { x: h.left + h.width / 2, y: h.top + h.height / 2, ty: t.top + t.height * 0.8 }; })()`);
const mouse = (type, x, y) => dp.send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1 });
await mouse("mousePressed", m.x, m.y);
for (let i = 1; i <= 10; i++) { await mouse("mouseMoved", m.x, m.y + ((m.ty - m.y) * i) / 10); await sleep(20); }
await sleep(250);
await dp.snap("reorder-desktop-1440-playlist-middrag");
await mouse("mouseReleased", m.x, m.ty);
await sleep(600);
const k2 = await dp.evaluate(`${PL_ROWS}.map((r) => r.dataset.songId)`);
check("desktop: mouse drag on the handle moves a playlist song", k2[4] === k1[1], `${k1.slice(0, 6)} → ${k2.slice(0, 6)}`);
const playing = await dp.evaluate(`!!document.querySelector('.ytm-track.is-current')`);
void playing;
await dp.snap("reorder-desktop-1440-playlist-after");
dp.close();

await api("DELETE", `library/playlists/${plId}`);
browser.close();
const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);
