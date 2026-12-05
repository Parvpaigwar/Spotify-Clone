// Phone Now Playing page: the queue's "Now playing" row and the see-through sticky header (2026-12-02 fixes), App mode.
//  1. "Now playing" row: cover right of the equalizer slot, never over the title; title / artist not cut when they fit;
//     cover x = the "Next from …" rows' cover x (bars sit in the ≡ handle's column on the right, 2026-12-05); highlight accent left of the cover.
//     Checked while playing AND paused (the bars used to be display:none when paused, which shifted the grid).
//  2. Page scrolled past the hero: the header's backdrop is visible, and wherever a section heading sits under the
//     header's text, the header is on top (elementFromPoint) — the heading scrolls under it instead of colliding.
//  3. No text in the page's lists (Recommended, Popular tracks, releases / albums, queue) overflows its row, and no
//     cover overlaps its row's text.
// Needs the Angular dev server (APP) + Django (API). Uses a throwaway e2e_qui_* account.
// Run: APP=http://localhost:4380/ API=http://localhost:8090/api/v1 node --experimental-websocket test/queue-ui.mjs
//      (WIDTH=360 / 412 for other phones; TAG=before|after names the screenshots)
import { mkdirSync, writeFileSync } from "node:fs";
import { launch, openPage, sleep } from "./cdp.mjs";

const APP = process.env.APP || "http://localhost:4280/";
const API = process.env.API || "http://localhost:8000/api/v1";
const WIDTH = Number(process.env.WIDTH || 390);
const TAG = process.env.TAG || "after";
const OUT = new URL("./out/queue-ui/", import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });
const browser = await launch(Number(process.env.CDP_PORT || 9481));
const page = await openPage(browser.port, { width: WIDTH, height: 844, mobile: true });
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
const snap = async (name) => writeFileSync(`${OUT}${TAG}-${WIDTH}-${name}.png`, Buffer.from(await page.screenshot(), "base64"));
const box = `document.getElementById('youtubeBox')`;

const user = `e2e_qui_${Date.now().toString(36)}`;
const { token } = await (await fetch(`${API}/auth/signup`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: user, password: "bones-and-beats-42" }) })).json();

await page.goto(APP);
await sleep(800);
await page.evaluate(`localStorage.clear(); localStorage.setItem('marrowModeLS', 'app'); localStorage.setItem('marrowTokenLS', '${token}')`);
await page.goto(APP);
await waitFor(`document.querySelectorAll('[data-song-id^="yt:"]').length > 3`, 60000);
await sleep(1500);
// A catalog song → its radio fills the queue ("Next from Radio · …")
await page.evaluate(`document.querySelector('[data-song-id^="yt:"]').click()`);
await waitFor(`(() => { const a = document.getElementById('audioPlayer'); return !a.paused && a.currentTime > 0.3; })()`, 45000);
await page.evaluate(`document.querySelector('#playingBar .music img').click()`);
check("song page open", !!(await waitFor(`${box}.classList.contains('is-expanded')`)));
const nextRows = await waitFor(`document.querySelectorAll('#youtubeBox .App__queue-list .App__queue-row').length >= 2`, 45000);
check("queue has next rows", !!nextRows);
await waitFor(`document.querySelectorAll('#youtubeBox .App__song-section h3').length >= 2`, 30000);
await sleep(1500);
await snap("top");

// ---------- 1. the "Now playing" row ----------
const nowRow = () => page.evaluate(`(() => {
  const row = document.querySelector('#youtubeBox .App__queue-row.is-now');
  if (!row) return null;
  const r = (e) => e && e.getBoundingClientRect();
  const img = r(row.querySelector('img')), b = row.querySelector('.App__queue-text b'), s = row.querySelector('.App__queue-text small');
  const next = row.closest('.App__queue').querySelector('.App__queue-list .App__queue-row img');
  const bars = r(row.querySelector('.App__queue-bars'));
  const accent = getComputedStyle(row).boxShadow;
  return { row: r(row).left, img: img.left, imgR: img.right, imgW: img.width, title: r(b).left, nextImg: next && r(next).left, nextW: next && r(next).width,
    titleCut: b.scrollWidth > b.clientWidth, titleW: b.clientWidth, singerCut: s.scrollWidth > s.clientWidth, name: b.textContent,
    bars: bars && bars.width > 0 && getComputedStyle(row.querySelector('.App__queue-bars')).display !== 'none', barsL: bars && bars.left, titleR: r(b).right, accent };
})()`);
const checkNow = async (when) => {
  await page.evaluate(`document.querySelector('#youtubeBox .App__queue-row.is-now').scrollIntoView({ block: 'center' })`);
  await sleep(400);
  const n = await nowRow();
  check(`${when}: now-playing row exists`, !!n);
  if (!n) return;
  check(`${when}: cover right edge < title left edge`, n.imgR < n.title, `cover ${n.img.toFixed(0)}–${n.imgR.toFixed(0)}, title ${n.title.toFixed(0)}`);
  check(`${when}: cover x = next rows' cover x, same size`, Math.abs(n.img - n.nextImg) < 1 && Math.abs(n.imgW - n.nextW) < 1, `now ${n.img.toFixed(1)} (${n.imgW}px), next ${n.nextImg?.toFixed(1)} (${n.nextW}px)`);
  check(`${when}: equalizer in the handle slot, right of the title`, n.bars && n.barsL >= n.titleR, `bars left ${n.barsL}, title right ${n.titleR}`);
  check(`${when}: accent stripe not under the cover`, n.img - n.row >= 8 && /inset/.test(n.accent), `row ${n.row.toFixed(0)}, cover ${n.img.toFixed(0)}`);
  check(`${when}: title not cut when it fits`, n.name.length > 24 || !n.titleCut, `"${n.name}" ${n.titleW}px`);
  check(`${when}: title gets the row's width`, n.titleW > WIDTH * 0.4 || !n.titleCut, `${n.titleW}px`);
};
await checkNow("playing");
await snap("queue-playing");
await page.evaluate(`document.getElementById('audioPlayer').pause()`);
await sleep(500);
await checkNow("paused");
await snap("queue-paused");

// ---------- 2. sticky header over scrolled content ----------
// Put each section heading right under the header's text and look at what is on top there
const head = await page.evaluate(`(() => {
  const sc = ${box};
  const hd = sc.querySelector('.App__now-panel-header');
  const from = sc.querySelector('.App__np-from');
  const out = [];
  const heads = [...sc.querySelectorAll('.App__song-section h3, .App__song-row-head, .App__queue-head, .App__lyrics-head')].filter((h) => h.offsetHeight);
  for (const h of heads) {
    const fr = from.getBoundingClientRect();
    sc.scrollTop += h.getBoundingClientRect().top - fr.top;
    const f = from.getBoundingClientRect(), r = h.getBoundingClientRect();
    const overlap = !(r.bottom <= f.top || r.top >= f.bottom || r.right <= f.left || r.left >= f.right);
    const x = Math.max(f.left, r.left) + 2, y = (Math.max(f.top, r.top) + Math.min(f.bottom, r.bottom)) / 2;
    const top = overlap ? document.elementFromPoint(x, y) : null;
    out.push({ text: h.textContent.trim().slice(0, 30), overlap, underHeader: !overlap || hd.contains(top), solid: sc.classList.contains('is-head-solid'),
      backdrop: +getComputedStyle(hd, '::before').opacity });
  }
  return out;
})()`);
check("headings measured", head.length >= 3, `${head.length}`);
for (const h of head) check(`heading "${h.text}" scrolls under the header`, h.underHeader && h.solid && h.backdrop > 0.9, JSON.stringify(h));
await sleep(400);
await snap("scrolled-heading");
await page.evaluate(`${box}.scrollTop = 0`);
await sleep(500);
check("at the top: header backdrop hidden (see-through)", await page.evaluate(`!${box}.classList.contains('is-head-solid') && +getComputedStyle(${box}.querySelector('.App__now-panel-header'), '::before').opacity < 0.1`));

// ---------- 3. lists on the page: nothing spills out of its row ----------
const lists = await page.evaluate(`(() => {
  const sc = ${box};
  const bad = [];
  const rows = [...sc.querySelectorAll('.App__song-track, .App__queue-row, .App__song-card, .App__song-artist, .App__song-row-head')];
  for (const row of rows) {
    const rr = row.getBoundingClientRect();
    if (!rr.width) continue;
    for (const e of row.querySelectorAll('b, small, h3, button, img, span')) {
      const r = e.getBoundingClientRect();
      if (!r.width) continue;
      if (r.right > rr.right + 1 || r.left < rr.left - 1) bad.push(row.className.split(' ')[0] + ' > ' + e.tagName + ' ' + (e.textContent || '').trim().slice(0, 20));
    }
    const img = row.querySelector(':scope img, :scope > button > img');
    const txt = row.querySelector('b');
    if (img && txt && !row.classList.contains('App__song-card')) {
      if (img.getBoundingClientRect().right > txt.getBoundingClientRect().left + 0.5) bad.push(row.className.split(' ')[0] + ' cover over text');
    }
  }
  const more = [...sc.querySelectorAll('.App__song-row-head .App__song-more-btn')].filter((b) => b.getBoundingClientRect().height > 30).length;
  const upnext = sc.querySelector('.ytm-upnext-head > span');
  if (upnext && upnext.getBoundingClientRect().height > 34) bad.push('"Up next" wraps');
  return { rows: rows.length, bad: [...new Set(bad)].slice(0, 8), wrappedShowAll: more, hScroll: sc.scrollWidth > sc.clientWidth };
})()`);
check("page lists: nothing spills out of its row", !lists.bad.length, `${lists.rows} rows ${JSON.stringify(lists.bad)}`);
check("\"Show all\" stays on one line", !lists.wrappedShowAll, `${lists.wrappedShowAll} wrapped`);
check("page has no sideways scroll", !lists.hScroll);

// ---------- 4. playlist page: a triple tap on Shuffle shuffles once ----------
// A playlist of catalog songs (their links take a moment, like on the phone), opened as the user's own playlist page
const auth = { "Content-Type": "application/json", Authorization: `Token ${token}` };
const pl = await (await fetch(`${API}/library/playlists`, { method: "POST", headers: auth, body: JSON.stringify({ title: "Triple tap crypt" }) })).json();
const ids = await page.evaluate(`[...document.querySelectorAll('#youtubeBox .App__queue-list .App__queue-row')].slice(0, 6).map((r) => r.dataset.songId.replace(/^yt:/, ''))`);
await fetch(`${API}/library/playlists/${pl.id}/items`, { method: "POST", headers: auth, body: JSON.stringify({ tracks: ids.map((v, n) => ({ videoId: v, title: `Song ${n}`, artists: [{ name: "Someone", browseId: null }], album: null, durationS: 200, thumbnails: [], videoType: null })) }) });
await page.evaluate(`document.querySelector('#youtubeBox .App__now-panel-close, #youtubeClose')?.click()`);
await page.evaluate(`(() => { const c = window.ng.getComponent(document.querySelector('[app-library]')); c.views.open({ kind: 'local-playlist', id: ${pl.id} }); window.ng.applyChanges(c); })()`);
const shuffleBtn = `document.querySelector('.pl-page .pl-action[aria-label^="Shuffle"]')`;
check("playlist page open with its songs", !!(await waitFor(`document.querySelectorAll('.pl-page .ytm-track').length >= 3 && ${shuffleBtn} && !${shuffleBtn}.disabled`, 20000)));
// count the starts: wrap the page's LibraryActionsService → PlaySongService.playSong / RadioService.playSongs
await page.evaluate(`(() => {
  const a = window.ng.getComponent(document.querySelector('.pl-page')).actions;
  window.__starts = { playSong: 0, queue: 0 };
  const ps = a.songs.playSong; a.songs.playSong = (...x) => (window.__starts.playSong++, ps(...x));
  const q = a.radio.playSongs.bind(a.radio); a.radio.playSongs = (...x) => (window.__starts.queue++, q(...x));
})()`);
await page.evaluate(`(() => { const b = ${shuffleBtn}; b.click(); b.click(); })()`); // two taps in the same instant: the service ignores the 2nd
await sleep(60);
const busy = await page.evaluate(`(() => { const b = ${shuffleBtn}; return { busy: b.getAttribute('aria-busy'), disabled: b.disabled, spin: !!b.querySelector('.fa-spin') }; })()`);
await page.evaluate(`${shuffleBtn}.click()`); // a 3rd tap a moment later: the button is disabled
await sleep(120);
check("Shuffle shows a loading state at once (aria-busy, disabled, spinner)", busy.busy === "true" && busy.disabled && busy.spin, JSON.stringify(busy));
const starts = await page.evaluate(`window.__starts`);
check("triple tap on Shuffle → the queue is set once, playSong called once", starts.queue === 1 && starts.playSong === 1, JSON.stringify(starts));
check("Shuffle back to normal once the first song plays", !!(await waitFor(`(() => { const b = ${shuffleBtn}; return !document.getElementById('audioPlayer').paused && !b.disabled && b.getAttribute('aria-busy') !== 'true' && !b.querySelector('.fa-spin'); })()`, 45000)));
await fetch(`${API}/library/playlists/${pl.id}`, { method: "DELETE", headers: auth });

const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} passed (width ${WIDTH})`);
await browser.close();
process.exit(passed === results.length ? 0 : 1);
