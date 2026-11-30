// Now Playing checks: side panel / full view (toggle + persistence), lyrics in both, the equalizer-bars menu
// (Lyrics / Song / Queue / Visualizer; no tab row; new song / reopen → lyrics), no "via"/"YouTube" text,
// shuffle / repeat (one replays, all loops, shuffle changes the order), queue view (jump, reorder, remove),
// device picker, the web-mode video player staying ≥200×200 in both sizes; phone sheet with MOBILE=1.
// Needs the Angular dev server (APP, default :4280) + Django on :8000.
// Run: APP=http://localhost:4292/ node --experimental-websocket test/now-playing.mjs   (MOBILE=1 for the phone)
import { writeFileSync, mkdirSync } from "node:fs";
import { launch, openPage, sleep } from "./cdp.mjs";

const APP = process.env.APP || "http://localhost:4280/";
const MOBILE = process.env.MOBILE === "1";
const OUT = new URL("./out/now-playing/", import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });

const browser = await launch(Number(process.env.CDP_PORT || (MOBILE ? 9402 : 9401)));
const page = await openPage(browser.port, MOBILE ? { width: 400, height: 850, mobile: true } : { width: 1440, height: 900 });
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`);
};
const waitFor = async (expr, ms = 20000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await page.evaluate(expr).catch(() => null);
    if (v) return v;
    await sleep(250);
  }
  return null;
};
const snap = async (name) => (await page.evaluate(`document.querySelectorAll('vite-error-overlay').forEach((o) => o.remove())`), writeFileSync(`${OUT}${MOBILE ? "phone" : "desktop"}-${name}.png`, Buffer.from(await page.screenshot(), "base64")));
const js = (fn) => page.evaluate(`(${fn})()`);
const current = () => js(() => { const h = JSON.parse(localStorage.getItem("playSongDataLS") || "[]"); return String(h[h.length - 1]); });
const visible = (sel) => `(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return false; const r = e.getBoundingClientRect(); return r.width > 40 && r.height > 40 && getComputedStyle(e).display !== 'none' && getComputedStyle(e).visibility !== 'hidden' && r; })()`;
const click = (sel) => page.evaluate(`document.querySelector(${JSON.stringify(sel)}).click()`);
// The panel has no tab row: Lyrics / Song / Queue / Visualizer come from the player bar's equalizer-bars menu
const pick = async (tab) => {
  await click(".App__now-menu-toggle");
  await sleep(150);
  await click(`.App__now-menu-item[data-tab="${tab}"]`);
  await sleep(150);
};
const queueIds = (section = "context") => page.evaluate(`[...document.querySelectorAll('.App__queue-list[data-section="${section}"] > .App__queue-row')].map((r) => r.dataset.songId)`);
// Make the playing <audio> song end now (2 s before its end; waits until it plays)
const endSong = async () => {
  const ok = await waitFor(`(() => { const a = document.getElementById('audioPlayer'); return a.duration > 5 && !a.paused; })()`, 30000);
  if (!ok) console.log("  (audio not playing:", await page.evaluate(`(() => { const a = document.getElementById('audioPlayer'); return JSON.stringify({ src: a.src.slice(-50), d: a.duration, paused: a.paused, err: a.error?.code, rs: a.readyState }); })()`), ")");
  await page.evaluate(`(() => { const a = document.getElementById('audioPlayer'); a.currentTime = a.duration - 1.2; })()`);
};

// Fresh start in web mode (the website) with a few liked local songs for the context queue
// (not song 7: its 10 MB file with big artwork stalls at readyState 0 in phone emulation, unrelated to this view)
await page.goto(APP);
await sleep(600);
await page.evaluate(`localStorage.clear(); localStorage.setItem('marrowModeLS', 'web'); localStorage.setItem('likedsongDataLS', JSON.stringify([2, 3, 4, 5, 6, 8, 9, 10]))`);
await page.goto(APP);
await waitFor(`document.querySelector('#youtubeBox') && JSON.parse(localStorage.getItem('playSongDataLS') || '[]').length`);
await sleep(1500);
// Preferences also live on Marrow's server (per user): start from side panel, shuffle off, repeat off
await page.evaluate(`(() => {
  if (document.getElementById('youtubeBox').classList.contains('is-full')) document.querySelector('.App__now-size[data-size="half"]').click();
  if (document.querySelector('.shuffleButton').classList.contains('is-on')) document.querySelector('.shuffleButton').click();
})()`);
for (let i = 0; i < 3 && (await page.evaluate(`document.querySelector('.repeatButton').dataset.repeat`)) !== "off"; i++) await click(".repeatButton");
await sleep(300);

if (!MOBILE) {
  // ---------- sizes ----------
  check("panel opens as the side panel by default", await waitFor(`!document.getElementById('youtubeBox').hidden && !document.getElementById('youtubeBox').classList.contains('is-full')`));
  check("size buttons in the header", (await page.evaluate(`document.querySelectorAll('#youtubeBox .App__now-size').length`)) === 2);
  check("lyrics visible in the side panel", !!(await waitFor(visible("#youtubeBox .App__lyrics"))));
  await click('.App__now-size[data-size="full"]');
  await sleep(500);
  const full = await page.evaluate(`(() => { const b = document.getElementById('youtubeBox').getBoundingClientRect(); const m = document.querySelector('.App__main-view'); return { full: document.getElementById('youtubeBox').classList.contains('is-full'), w: b.width, mainHidden: getComputedStyle(m).visibility === 'hidden' }; })()`);
  check("song page covers the main area", full.full && full.w > 1000 && full.mainHidden, JSON.stringify(full));
  check("lyrics section on the song page", !!(await waitFor(visible("#youtubeBox .App__lyrics"))));
  check("song page header: Song label + big title + meta", !!(await page.evaluate(`(() => { const b = document.getElementById('youtubeBox'); const h = b.querySelector('#nowPanelName'); return b.querySelector('.App__song-label').offsetHeight > 0 && parseFloat(getComputedStyle(h).fontSize) >= 36 && b.querySelector('.App__song-meta').innerText.trim().length > 2; })()`)));
  check("song page action row (play, save, like, visualizer, more)", (await page.evaluate(`document.querySelectorAll('#youtubeBox .App__song-actions > button, #youtubeBox .App__song-dots').length`)) === 5);
  // Recommended / popular tracks (web mode: iTunes by the artist)
  const lists = await waitFor(`(() => { const n = document.querySelectorAll('#youtubeBox .App__song-track').length; return n >= 3 && n; })()`, 30000);
  check("song page lists recommended / popular tracks", !!lists, `${lists} tracks; ${await page.evaluate(`[...document.querySelectorAll('#youtubeBox .App__song-section h3')].map((h) => h.textContent).join(' | ')`)}`);
  check("web: no artist / album sections (no such pages on the website)", (await page.evaluate(`document.querySelectorAll('#youtubeBox .App__song-artist, #youtubeBox .App__song-cards').length`)) === 0);
  // Lyrics collapsed with Show more
  if (await waitFor(`getComputedStyle(document.querySelector('.App__lyrics-more')).display !== 'none'`, 20000)) {
    await click(".App__lyrics-more");
    check("lyrics Show more expands", await page.evaluate(`document.getElementById('youtubeBox').classList.contains('is-lyrics-open')`));
    await click(".App__lyrics-more");
  }
  // ⋯ menu
  await click(".App__song-dots");
  check("⋯ menu opens", !!(await page.evaluate(`document.querySelector('.App__song-menu')?.innerText.includes('Play next')`)));
  await click(".App__song-dots");
  await snap("full-top");
  // Compact sticky bar after scrolling past the header
  await page.evaluate(`(() => { const b = document.getElementById('youtubeBox'); b.scrollTop = 700; b.dispatchEvent(new Event('scroll')); })()`);
  await sleep(400);
  check("scrolled: compact bar with play + title", !!(await page.evaluate(`document.getElementById('youtubeBox').classList.contains('is-scrolled') && document.querySelector('.App__now-mini').getBoundingClientRect().height > 30`)));
  await snap("full-scrolled");
  await page.evaluate(`document.getElementById('youtubeBox').scrollTop = 0`);
  check("size saved in preferences", (await page.evaluate(`JSON.parse(localStorage.getItem('marrowPrefsLS')).nowPlayingSize`)) === "full");
  await snap("full-lyrics");
  await page.goto(APP);
  check("full view survives a reload", !!(await waitFor(`(() => { const b = document.getElementById('youtubeBox'); return !b.hidden && b.classList.contains('is-full'); })()`)));
  await click('.App__now-size[data-size="half"]');
  await sleep(300);
  check("back to the side panel", !(await page.evaluate(`document.getElementById('youtubeBox').classList.contains('is-full')`)));
  await click(".App__now-collapse");
  check("> chevron hides the side panel", !!(await waitFor(`document.getElementById('youtubeBox').hidden`, 2000))); // animated: applied on the next frame
  await click("#nowPanelToggle");
  check("player bar button brings it back", !!(await waitFor(`!document.getElementById('youtubeBox').hidden`, 2000)));
  await click("#nowPanelToggle");
  check("player bar button closes it", !!(await waitFor(`document.getElementById('youtubeBox').hidden`, 2000)));
  await click("#nowPanelToggle");
  await sleep(400); // open / close are animated (view transition): settled after a frame or two

  // The playing song in the player bar (cover / title / artist) opens the song page; again = back
  const wasHidden = await page.evaluate(`document.getElementById('youtubeBox').hidden`);
  await click(".function .music .details");
  await sleep(300);
  check("player bar song opens the song page", await page.evaluate(`document.getElementById('youtubeBox').classList.contains('is-full') && !document.getElementById('youtubeBox').hidden`));
  check("player bar song shows it's on", (await page.evaluate(`document.querySelector('.function .music').getAttribute('aria-pressed')`)) === "true");
  await click(".function .music img");
  await sleep(300);
  check("clicking it again goes back", await page.evaluate(`(() => { const b = document.getElementById('youtubeBox'); return !b.classList.contains('is-full') && b.hidden === ${wasHidden}; })()`));
  await page.evaluate(`document.querySelector('.function .music .likeButton').click()`);
  await sleep(200);
  check("the heart in that area doesn't open it", !(await page.evaluate(`document.getElementById('youtubeBox').classList.contains('is-full')`)));
  await page.evaluate(`document.querySelectorAll('.toast').forEach((t) => t.remove())`);
  await page.evaluate(`document.querySelector('.function .music').focus()`);
  await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await sleep(300);
  check("keyboard: Enter on the player bar song opens the song page", await page.evaluate(`document.getElementById('youtubeBox').classList.contains('is-full')`));
  await click('.App__now-size[data-size="half"]');
  await sleep(200);

  // Lyrics / Queue buttons in the player bar
  await click(".App__lyrics-button");
  await sleep(300);
  check("microphone opens the song page (lyrics)", await page.evaluate(`(() => { const b = document.getElementById('youtubeBox'); return b.classList.contains('is-full') && b.dataset.tab === 'lyrics'; })()`));
  await click(".App__lyrics-button");
  await sleep(300);
  check("microphone again goes back to the side panel", !(await page.evaluate(`document.getElementById('youtubeBox').classList.contains('is-full')`)));

  // ---------- the equalizer-bars menu (no tab row) ----------
  check("no Song | Lyrics | Queue | Visualizer row in the panel", !(await page.evaluate(`!!document.querySelector('#youtubeBox .App__now-tabs, #youtubeBox .App__now-tab')`)));
  check("the panel shows the lyrics by default", (await page.evaluate(`document.getElementById('youtubeBox').dataset.tab`)) === "lyrics");
  await click(".App__now-menu-toggle");
  await sleep(250);
  const items = await page.evaluate(`[...document.querySelectorAll('.App__now-menu-item')].map((b) => b.dataset.tab).join()`);
  check("the bars open the menu: Lyrics / Song / Queue / Visualizer", items === "lyrics,song,queue,viz", items);
  await snap("now-menu");
  await page.evaluate(`document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  await sleep(200);
  check("Escape closes the menu", !(await page.evaluate(`!!document.querySelector('.App__now-menu')`)));
  await click(".App__now-menu-toggle");
  await sleep(150);
  await click(".App__now-menu-toggle");
  await sleep(150);
  check("the bars again close the menu", !(await page.evaluate(`!!document.querySelector('.App__now-menu')`)));
  await click("#youtubeClose");
  await sleep(300);
  await pick("viz");
  await sleep(300);
  check("picking Visualizer opens the closed panel on it", await page.evaluate(`(() => { const b = document.getElementById('youtubeBox'); return !b.hidden && b.dataset.tab === 'viz'; })()`));
  await click("#youtubeClose");
  await sleep(300);
  await click("#nowPanelToggle");
  await sleep(300);
  check("reopening the panel goes back to the lyrics", (await page.evaluate(`document.getElementById('youtubeBox').dataset.tab`)) === "lyrics");
  await pick("song");
  await sleep(300);
  check("menu Song opens the song page", await page.evaluate(`document.getElementById('youtubeBox').classList.contains('is-full')`));
  await click('.App__now-size[data-size="half"]');
  await sleep(200);
}

// ---------- context queue: Liked Songs ----------
// (set the liked list again right before: the heart test above and the server's likes sync can add songs to it)
await sleep(1500);
await page.evaluate(`localStorage.setItem('likedsongDataLS', JSON.stringify([2, 3, 4, 5, 6, 8, 9, 10]))`);
await page.evaluate(`(document.querySelector('.likedSongsPlaylist .App__quick-link-play') || document.querySelector('.likedSongsPlaylist .m-dial-play')).click()`);
check("Liked Songs plays", !!(await waitFor(`(() => { const h = JSON.parse(localStorage.getItem('playSongDataLS')); return String(h[h.length - 1]) === '2'; })()`)));

if (MOBILE) {
  await page.evaluate(`document.querySelector('.function .music').click()`);
  check("phone: tapping the song opens the sheet", !!(await waitFor(`document.getElementById('youtubeBox').classList.contains('is-expanded')`)));
  check("phone: size buttons hidden", !(await page.evaluate(visible(".App__now-sizes"))));
  check("phone: the sheet opens on the lyrics", (await page.evaluate(`document.getElementById('youtubeBox').dataset.tab`)) === "lyrics");
  check("phone: no tab row in the sheet", !(await page.evaluate(`!!document.querySelector('#youtubeBox .App__now-tabs, #youtubeBox .App__now-tab')`)));
  // ONE scrolling sheet (user decision 2026-11-29): header → lyrics → more songs → artist → queue, no tabs
  const phoneDetails = await waitFor(`(() => { const n = document.querySelectorAll('#youtubeBox .App__song-track').length; return n >= 3 && document.querySelector('#youtubeBox .App__song-section[aria-label="Recommended"]') && n; })()`, 30000);
  check("phone: song details (recommended / popular) in the sheet", !!phoneDetails, `${phoneDetails} tracks`);
  await sleep(800);
  const order = await page.evaluate(`(() => {
    const box = document.getElementById('youtubeBox');
    const top = (sel) => { const e = box.querySelector(sel); if (!e) return null; const r = e.getBoundingClientRect(); return r.height > 20 && getComputedStyle(e).display !== 'none' ? Math.round(r.top + box.scrollTop) : null; };
    const artist = [...box.querySelectorAll('.App__song-section')].find((s) => s.getAttribute('aria-label') !== 'Recommended');
    return { header: top('.App__np-player'), lyrics: top('.App__lyrics'), recommended: top('.App__song-section[aria-label="Recommended"]'), artist: artist ? Math.round(artist.getBoundingClientRect().top + box.scrollTop) : null, queue: top('.App__queue') };
  })()`);
  const seq = [order.header, order.lyrics, order.recommended, order.artist, order.queue];
  check("phone: one page: header, lyrics, more songs, artist, queue (in that order)", seq.every((v, i) => v != null && (!i || v > seq[i - 1])), JSON.stringify(order));
  await sleep(600);
  await snap("sheet-top");
  await page.evaluate(`(() => { const b = document.getElementById('youtubeBox'); b.scrollTop = b.scrollHeight * 0.42; })()`);
  await sleep(600);
  await snap("sheet-middle");
  await page.evaluate(`document.getElementById('youtubeBox').scrollTop = 99999`);
  await sleep(600);
  await snap("sheet-bottom");
  check("phone: lyrics visible in the sheet", !!(await page.evaluate(`(() => { const e = document.querySelector('#youtubeBox .App__lyrics'); return e.getBoundingClientRect().height > 200; })()`)));
  // the header's visualizer button: a hero at the top of the sheet
  await click(".App__now-viz-btn");
  await sleep(700);
  const hero = await page.evaluate(`(() => { const v = document.querySelector('#youtubeBox .App__viz').getBoundingClientRect(); const s = document.querySelector('#youtubeBox .App__now-stage').getBoundingClientRect(); return { h: Math.round(v.height), above: v.top < s.top }; })()`);
  check("phone: the header's visualizer button shows the visualizer at the top", hero.h > 250 && hero.above, JSON.stringify(hero));
  await snap("sheet-viz");
  await click(".App__now-viz-btn");
  // the equalizer bars: open the sheet at the top (no menu on phones)
  await click("#youtubeClose");
  await sleep(400);
  await click(".App__now-menu-toggle");
  await sleep(500);
  check("phone: the bars open the sheet (no menu)", await page.evaluate(`document.getElementById('youtubeBox').classList.contains('is-expanded') && !document.querySelector('.App__now-menu')`));
  await page.evaluate(`document.querySelector('#youtubeBox .App__queue').scrollIntoView()`);
  await sleep(400);
} else {
  await click(".App__queue-button");
  await sleep(400);
  check("queue button shows the queue in the side panel", await page.evaluate(`(() => { const b = document.getElementById('youtubeBox'); return !b.hidden && !b.classList.contains('is-full') && b.dataset.tab === 'queue'; })()`));
}
check("queue view visible", !!(await page.evaluate(visible("#youtubeBox .App__queue"))));
const q0 = await queueIds();
check("queue lists the liked songs after the current one", q0.join() === "3,4,5,6,8,9,10", q0.join());
check("queue shows Now playing", !!(await page.evaluate(`document.querySelector('.App__queue-row.is-now b')?.textContent`)));
await snap("queue");

// Shuffle changes the order; off restores it
await page.evaluate(`document.querySelector('.shuffleButton').click()`);
await sleep(300);
const q1 = await queueIds();
check("shuffle reorders the queue", q1.join() !== q0.join() && [...q1].sort().join() === [...q0].sort().join(), q1.join());
check("shuffle button shows it's on", await page.evaluate(`document.querySelector('.shuffleButton').classList.contains('is-on')`));
check("shuffle saved", (await page.evaluate(`JSON.parse(localStorage.getItem('marrowPrefsLS')).playback?.shuffle`)) === true);
await page.evaluate(`document.querySelector('.shuffleButton').click()`);
await sleep(300);
check("shuffle off restores the order", (await queueIds()).join() === q0.join(), (await queueIds()).join());

// Reorder: drag the first song below the third (pointer events). (Another engineer's half-saved file can put the
// dev server's error overlay on top: remove it so the mouse reaches the page.)
await page.evaluate(`document.querySelectorAll('vite-error-overlay').forEach((o) => o.remove())`);
const rect = await page.evaluate(`(() => { const rows = [...document.querySelectorAll('.App__queue-list[data-section="context"] > .App__queue-row')]; const g = rows[0].querySelector('.App__queue-grip').getBoundingClientRect(); const t = rows[2].getBoundingClientRect(); return { x: g.x + g.width / 2, y: g.y + g.height / 2, ty: t.y + t.height * 0.75 }; })()`);
await page.send("Input.dispatchMouseEvent", { type: "mousePressed", x: rect.x, y: rect.y, button: "left", buttons: 1, clickCount: 1 });
for (let i = 1; i <= 8; i++) await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: rect.x, y: rect.y + ((rect.ty - rect.y) * i) / 8, button: "left", buttons: 1 });
await snap("queue-drag");
await page.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: rect.x, y: rect.ty, button: "left", buttons: 0, clickCount: 1 });
await sleep(300);
const q2 = await queueIds();
check("drag reorders the queue", q2.join() === "4,5,3,6,8,9,10", q2.join());

// Remove
await page.evaluate(`document.querySelector('.App__queue-list[data-section="context"] .App__queue-row[data-song-id="9"] .App__queue-remove').click()`);
await sleep(200);
check("remove takes it out of the queue", !(await queueIds()).includes("9"), (await queueIds()).join());

// Jump
await page.evaluate(`document.querySelector('.App__queue-list[data-section="context"] .App__queue-row[data-song-id="6"] .App__queue-play').click()`);
check("click a queued song plays it", !!(await waitFor(`(() => { const h = JSON.parse(localStorage.getItem('playSongDataLS')); return String(h[h.length - 1]) === '6'; })()`)));
check("…and the queue continues after it", (await queueIds()).join() === "8,10", (await queueIds()).join());
check("a new song brings the panel back to the lyrics", (await page.evaluate(`document.getElementById('youtubeBox').dataset.tab`)) === "lyrics");

// Repeat: off → all → one
await page.evaluate(`document.querySelector('.repeatButton').click()`);
check("repeat all", (await page.evaluate(`document.querySelector('.repeatButton').dataset.repeat`)) === "all");
// Repeat all loops: 6 → 8 → 10 → back to the top of the queue
await endSong();
await waitFor(`(() => { const h = JSON.parse(localStorage.getItem('playSongDataLS')); return String(h[h.length - 1]) === '8'; })()`, 20000);
await endSong();
await waitFor(`(() => { const h = JSON.parse(localStorage.getItem('playSongDataLS')); return String(h[h.length - 1]) === '10'; })()`, 20000);
await endSong();
const looped = await waitFor(`(() => { const h = JSON.parse(localStorage.getItem('playSongDataLS')); const c = String(h[h.length - 1]); return c !== '10' && c; })()`, 20000);
// (the queue is 2, 6, 8, 10 now: jumping to 6 dropped the songs in between, as before)
check("repeat all starts the queue again", looped === "2", `after 10 → ${looped}`);
await page.evaluate(`document.querySelector('.repeatButton').click()`);
check("repeat one shows the 1 badge", await page.evaluate(`document.querySelector('.repeatButton').dataset.repeat === 'one' && !!document.querySelector('.repeatButton .repeatOne')`));
const before = await current();
const historyLen = await page.evaluate(`JSON.parse(localStorage.getItem('playSongDataLS')).length`);
await endSong();
await waitFor(`(() => { const a = document.getElementById('audioPlayer'); return a.currentTime < 5 && !a.paused; })()`, 10000);
const replay = await page.evaluate(`(() => { const a = document.getElementById('audioPlayer'); return { t: a.currentTime, playing: !a.paused }; })()`);
check("repeat one replays the same song", (await current()) === before && replay.playing && replay.t < 5, `${before} → ${await current()} t=${replay.t.toFixed(1)}`);
check("repeat saved", (await page.evaluate(`JSON.parse(localStorage.getItem('marrowPrefsLS')).playback?.repeat`)) === "one");
await page.evaluate(`document.querySelector('.repeatButton').click()`); // back to off
await sleep(200);
check("repeat back to off", (await page.evaluate(`document.querySelector('.repeatButton').dataset.repeat`)) === "off");
void historyLen;

if (!MOBILE) {
  await page.evaluate(`document.querySelector('.App__device-button').click()`);
  const dev = await waitFor(`(() => { const d = document.querySelector('.App__devices'); return d && d.getBoundingClientRect().height > 60 && d.innerText; })()`, 5000);
  check("device picker opens", !!dev, (dev || "").replace(/\s+/g, " ").slice(0, 80));
  await snap("devices");
  await page.evaluate(`document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  await sleep(200);
  check("device picker closes on Escape", !(await page.evaluate(`!!document.querySelector('.App__devices')`)));
  await pick("lyrics");
}

// No "via <provider>" / "YouTube" text on screen
const lyr = await waitFor(`document.querySelectorAll('#lyricsBody .App__lyrics-line, #lyricsBody .App__lyrics-message').length > 0`, 30000);
check("lyrics shown", !!lyr);
const words = await page.evaluate(`(() => { const t = document.body.innerText; return [...(t.match(/youtube[^\\n]{0,30}/gi) || []), ...(document.getElementById('youtubeBox').innerText.match(/\\bvia\\b[^\\n]{0,20}/gi) || [])]; })()`);
check('no "YouTube" / "via" text', words.length === 0, words.join(" / "));
await snap(MOBILE ? "sheet-end" : "full-end");

// Web mode: a full song in the video player stays visible ≥200×200 in both sizes
if (!MOBILE) {
  await click('.App__now-size[data-size="full"]');
  await page.evaluate(`(() => { const i = document.querySelector('#searchInput, input[type=search]'); i.value = 'arijit singh'; i.dispatchEvent(new Event('input', { bubbles: true })); i.form ? i.form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })) : i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
  await sleep(300);
  check("searching from the song page brings the main view back", !(await page.evaluate(`document.getElementById('youtubeBox').classList.contains('is-full')`)));
  const found = await waitFor(`document.querySelectorAll('.App__search-results [data-song-id^="itunes:"]').length > 0`, 30000);
  if (found) {
    await page.evaluate(`document.querySelector('.App__search-results [data-song-id^="itunes:"]').click()`);
    const ok = await waitFor(`(() => { const f = document.querySelector('iframe#ytPlayer'); return f && document.getElementById('youtubeBox').dataset.mode === 'youtube' && document.body.classList.contains('is-playing'); })()`, 30000);
    const size = async () => page.evaluate(`(() => { const f = document.querySelector('iframe#ytPlayer'); const r = f.getBoundingClientRect(); const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return { w: Math.round(r.width), h: Math.round(r.height), top: hit === f }; })()`);
    if (ok) {
      const half = await size();
      check("video ≥200×200 and uncovered in the side panel", half.w >= 200 && half.h >= 200 && half.top, JSON.stringify(half));
      await click('.App__now-size[data-size="full"]');
      await sleep(600);
      const fullSize = await size();
      const still = await page.evaluate(`document.body.classList.contains('is-playing')`);
      check("video ≥200×200, uncovered and still playing in the full view", fullSize.w >= 200 && fullSize.h >= 200 && fullSize.top && still, JSON.stringify(fullSize));
      await snap("full-video");
      await page.evaluate(`(() => { const b = document.getElementById('youtubeBox'); b.scrollTop = 99999; b.dispatchEvent(new Event('scroll')); })()`);
      await sleep(500);
      const floating = await size();
      check("scrolled song page: the video floats, ≥200×200 and uncovered", floating.w >= 200 && floating.h >= 200 && floating.top, JSON.stringify(floating));
      await snap("full-video-scrolled");
      await page.evaluate(`document.getElementById('youtubeBox').scrollTop = 0`);
      await page.evaluate(`document.querySelector('.App__device-button').click()`);
      const note = await waitFor(`document.querySelector('.App__devices')?.innerText`, 5000);
      check("device picker explains video songs", /video player/i.test(note || ""));
      await page.evaluate(`document.querySelector('.App__device-button').click()`);
      await click('.App__now-size[data-size="half"]');
    } else check("web: online song plays in the video player", false, "no video (API key / quota?)");
  } else check("web: search found online songs", false);
}

// Phone, web mode: a video song keeps only a small floating mini video (≥200×200) so the page stays usable
if (MOBILE) {
  if (await page.evaluate(`document.getElementById('youtubeBox').classList.contains('is-expanded')`)) await click("#youtubeClose");
  await page.evaluate(`(() => { const i = document.querySelector('#searchInput, input[type=search]'); i.value = 'arijit singh'; i.dispatchEvent(new Event('input', { bubbles: true })); i.form ? i.form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })) : i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
  if (await waitFor(`document.querySelectorAll('.App__search-results [data-song-id^="itunes:"]').length > 0`, 30000)) {
    await page.evaluate(`document.querySelector('.App__search-results [data-song-id^="itunes:"]').click()`);
    const ok = await waitFor(`(() => { const f = document.querySelector('iframe#ytPlayer'); return f && document.getElementById('youtubeBox').dataset.mode === 'youtube' && document.body.classList.contains('is-playing'); })()`, 30000);
    await sleep(800);
    const mini = await page.evaluate(`(() => { const b = document.getElementById('youtubeBox').getBoundingClientRect(); const f = document.querySelector('iframe#ytPlayer'); const r = f ? f.getBoundingClientRect() : { width: 0, height: 0, x: 0, y: 0 }; const hit = f && document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === f; return { panelW: Math.round(b.width), panelH: Math.round(b.height), w: Math.round(r.width), h: Math.round(r.height), top: hit }; })()`);
    check("phone web: collapsed video panel is a small mini player (≥200×200 video)", !!ok && mini.panelW <= 240 && mini.panelH <= 260 && mini.w >= 200 && mini.h >= 200 && mini.top, JSON.stringify(mini));
    await snap("mini-video");
  } else check("phone web: search found online songs", false);
}

// App mode: the song page filled from the music catalog (artist card, recommended, popular tracks, releases / albums)
if (!MOBILE && process.env.APPMODE !== "0") {
  await page.evaluate(`localStorage.setItem('marrowModeLS', 'app')`);
  await page.goto(APP);
  await waitFor(`document.querySelector('#youtubeBox')`);
  await sleep(1500);
  await page.evaluate(`(() => { const i = document.querySelector('#searchInput, input[type=search]'); i.value = 'arijit singh tum hi ho'; i.dispatchEvent(new Event('input', { bubbles: true })); i.form ? i.form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })) : i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
  const yt = await waitFor(`document.querySelector('.App__search-results [data-song-id^="yt:"]')?.dataset.songId`, 40000);
  if (yt) {
    await page.evaluate(`document.querySelector('.App__search-results [data-song-id^="yt:"]').click()`);
    await waitFor(`(() => { const h = JSON.parse(localStorage.getItem('playSongDataLS')); return String(h[h.length - 1]) === ${JSON.stringify(yt)}; })()`, 20000);
    await click('.App__now-size[data-size="full"]');
    const filled = await waitFor(`(() => { const b = document.getElementById('youtubeBox'); return b.querySelector('.App__song-artist') && b.querySelectorAll('.App__song-track').length >= 5 && !b.querySelector('.App__song-loading') && [...b.querySelectorAll('.App__song-section h3')].map((h) => h.textContent).join(' | '); })()`, 60000);
    check("app: song page has artist + recommended + popular", !!filled, filled || "");
    check("app: releases / albums rows", (await page.evaluate(`document.querySelectorAll('#youtubeBox .App__song-card').length`)) > 0);
    check("app: meta line has the artist avatar", await page.evaluate(`!!document.querySelector('#youtubeBox .App__song-meta-avatar')`));
    await snap("app-full-top");
    await page.evaluate(`(() => { const b = document.getElementById('youtubeBox'); b.scrollTop = 1100; b.dispatchEvent(new Event('scroll')); })()`);
    await sleep(800);
    await page.evaluate(`document.querySelector('#youtubeBox .App__song-card')?.scrollIntoView({ block: 'center' })`);
    const imgs = await waitFor(`(() => { const all = [...document.querySelectorAll('#youtubeBox .App__song-card img')].slice(0, 4); return all.length && all.every((i) => i.complete && i.naturalWidth > 0) && all.length; })()`, 15000);
    check("app: release / album covers load", !!imgs);
    await snap("app-full-sections");
    await page.evaluate(`(() => { const b = document.getElementById('youtubeBox'); b.scrollTop = 99999; b.dispatchEvent(new Event('scroll')); })()`);
    await sleep(2500);
    await snap("app-full-bottom");
    // A recommended track plays
    await page.evaluate(`document.getElementById('youtubeBox').scrollTop = 0`);
    const rec = await waitFor(`(() => { const t = document.querySelector('#youtubeBox .App__song-section[aria-label="Recommended"] .App__song-track'); if (!t) return null; t.click(); return true; })()`, 20000);
    check("app: a recommended track plays", !!rec && !!(await waitFor(`(() => { const h = JSON.parse(localStorage.getItem('playSongDataLS')); return String(h[h.length - 1]) !== ${JSON.stringify(yt)}; })()`, 10000)));
    // Artist card → the artist page in the main view (side panel again)
    await waitFor(`(() => { const a = document.querySelector('#youtubeBox .App__song-artist'); if (!a) return null; a.click(); return true; })()`, 40000);
    check("app: artist card opens the artist page", !!(await waitFor(`!document.getElementById('youtubeBox').classList.contains('is-full') && getComputedStyle(document.querySelector('.App__main-view')).visibility !== 'hidden'`, 5000)));
  } else check("app: search found catalog songs", false);
  await page.evaluate(`localStorage.setItem('marrowModeLS', 'web')`);
}

const errors = page.logs.filter((l) => /^EXC|NG0/.test(l));
check("no exceptions in the console", errors.length === 0, errors.slice(0, 3).join(" | "));

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
await browser.close();
process.exit(failed.length ? 1 : 0);
