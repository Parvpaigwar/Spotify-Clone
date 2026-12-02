// Playlist pages + Your Library (browse/playlist-page, browse/mixes.service.ts, shell/library.*) in a real browser.
// Needs the Angular dev server (APP, default :4280) and Django on :8000 (API, default http://localhost:8000/api/v1).
// Run: APP=http://localhost:4293/ node --experimental-websocket test/playlists.mjs [app] [web]   (MOBILE=1: phone size)
// Cleans up what it creates on the server (its playlist, saved artist / album / episode).
import { writeFileSync, mkdirSync } from "node:fs";
import { launch, openPage, sleep } from "./cdp.mjs";

const APP = process.env.APP || "http://localhost:4280/";
const API = process.env.API || "http://localhost:8000/api/v1";
const MOBILE = !!process.env.MOBILE;
const OUT = new URL("./out/playlists/", import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });
const MODES = process.argv.slice(2).length ? process.argv.slice(2) : ["app", "web"];
const MIXES = ["liked", "daily-mix", "discover-weekly", "for-you", "bollywood-trending", "lofi", "graveyard-shift", "episodes"];

const browser = await launch(Number(process.env.CDP_PORT || 9411));
const size = MOBILE ? { width: 400, height: 850, mobile: true } : { width: 1440, height: 900 };
const page = await openPage(browser.port, size);
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`);
};
const waitFor = async (expr, ms = 30000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await page.evaluate(expr).catch(() => null);
    if (v) return v;
    await sleep(300);
  }
  return null;
};
const tag = MOBILE ? "phone" : "desktop";
const snap = async (name) => writeFileSync(`${OUT}${tag}-${name}.png`, Buffer.from(await page.screenshot(), "base64"));
const api = (method, path, body) =>
  page.evaluate(`fetch(${JSON.stringify(API + "/" + path)}, { method: ${JSON.stringify(method)}, headers: { 'Content-Type': 'application/json' }, body: ${body ? JSON.stringify(JSON.stringify(body)) : "undefined"} }).then(async r => ({ status: r.status, body: await r.json().catch(() => null) }))`);
const ids = () => page.evaluate(`[...document.querySelectorAll('.pl-page .ytm-track')].map(e => e.dataset.songId)`);
const mouse = (type, x, y, extra = {}) => page.send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1, ...extra });
const rowPoint = (i, grip = false) =>
  page.evaluate(`(() => { const row = document.querySelectorAll('.pl-page .ytm-track')[${i}]; if (!${MOBILE}) row.scrollIntoView({ block: 'center' }); const el = ${grip} ? row.querySelector('.pl-grip') : row.querySelector('.ytm-track-main b'); const r = el.getBoundingClientRect(); return { x: r.left + Math.min(r.width / 2, 30), y: r.top + r.height / 2, h: row.getBoundingClientRect().height }; })()`);

// The sidebar holds only the listener's own things (Liked Songs, their playlists, saved items); Marrow's mixes are
// opened from the Home quick links (user decision 2026-11-28).
const openSidebar = async (key) => {
  const mix = key.startsWith('mix:') && key !== 'mix:liked' && key !== 'mix:episodes' ? key.slice(4) : null;
  if (mix) {
    // Home's quick links no longer have mix tiles (user decision: Liked Songs + own playlists only), so the mix
    // page is opened through the app's ViewService (dev builds expose `ng.getComponent`)
    return page.evaluate(`(() => { const c = window.ng?.getComponent(document.querySelector('[app-library]')); if (!c) return false; c.views.open({ kind: 'mix', id: '${mix}' }); window.ng.applyChanges(c); return true; })()`);
  }
  const ok = await waitFor(`!!document.querySelector('[app-library] [data-lib-key="${key}"]')`, 15000);
  await page.evaluate(`document.querySelector('[app-library] [data-lib-key="${key}"]').click()`);
  return ok;
};

/** Drag row `from` onto row `to` with the mouse (desktop) or a finger on the grip (phone). */
const drag = async (from, to, shot) => {
  // phone: the top row of the move at the top of the page (the floating video player sits lower down)
  if (MOBILE) await page.evaluate(`(() => { const row = document.querySelectorAll('.pl-page .ytm-track')[${Math.min(from, to)}]; const s = row.closest('.App__main-view'); s.scrollTop += row.getBoundingClientRect().top - s.getBoundingClientRect().top - 140; })()`);
  const a = await rowPoint(from, MOBILE);
  await sleep(250);
  const a2 = await rowPoint(from, MOBILE); // after scrollIntoView settled
  const b = await page.evaluate(`(() => { const r = document.querySelectorAll('.pl-page .ytm-track')[${to}].getBoundingClientRect(); return { y: r.top + r.height / 2 + (${to} > ${from} ? r.height * 0.3 : -r.height * 0.3) }; })()`);
  const steps = 14;
  if (MOBILE) {
    const touch = (type, y) => page.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x: a2.x, y, id: 1 }] });
    await touch("touchStart", a2.y);
    for (let i = 1; i <= steps; i++) { await touch("touchMove", a2.y + ((b.y - a2.y) * i) / steps); await sleep(16); }
    if (shot) await snap(shot);
    await touch("touchEnd", b.y);
  } else {
    await mouse("mouseMoved", a2.x, a2.y, { buttons: 0 });
    await mouse("mousePressed", a2.x, a2.y);
    for (let i = 1; i <= steps; i++) { await mouse("mouseMoved", a2.x, a2.y + ((b.y - a2.y) * i) / steps); await sleep(16); }
    if (shot) await snap(shot);
    await mouse("mouseReleased", a2.x, b.y);
  }
  await sleep(400);
  void a;
};

const created = { playlists: [], saved: [] };

for (const mode of MODES) {
  console.log(`\n== ${mode} mode (${tag}) ==`);
  await page.goto(APP);
  await sleep(800);
  // A listener with some history, taste and likes (local songs 1-30 are saved to songsLS by the home rows)
  await page.evaluate(`(() => {
    const keep = localStorage.getItem('marrowTokenLS');
    localStorage.clear();
    if (keep) localStorage.setItem('marrowTokenLS', keep);
    localStorage.setItem('marrowModeLS', '${mode}');
    localStorage.setItem('playSongDataLS', JSON.stringify([5, 12, 3, 9, 17, 2]));
    localStorage.setItem('likedsongDataLS', JSON.stringify([2, 9, 17, 25]));
    localStorage.setItem('tasteLS', JSON.stringify({ artists: { 'Arijit Singh': 7, 'Ed Sheeran': 5, 'Imagine Dragons': 3 }, genres: { Bollywood: 4, Pop: 3 } }));
  })()`);
  // forget earlier custom orders on the server copy of the preferences too; Now Playing at its normal size
  await api("PATCH", "me/preferences", { playlistOrders: {}, nowPlayingSize: "half" });
  await page.goto(APP);
  await waitFor(`document.querySelectorAll('[data-song-id]').length > 10`, 30000);

  // ---------- every mix opens its own page with songs ----------
  for (const id of MIXES) {
    if (id === "episodes") continue; // below, after saving one
    await openSidebar(`mix:${id}`);
    const n = await waitFor(`document.querySelector('.pl-page h1') && !document.querySelector('.pl-page .ytm-status') && document.querySelectorAll('.pl-page .ytm-track').length`, 90000);
    const head = await page.evaluate(`({ title: document.querySelector('.pl-page h1')?.textContent, stats: document.querySelector('.pl-stats')?.textContent.replace(/\\s+/g, ' ').trim(), view: document.querySelector('.ytm-view')?.innerText.slice(0, 80) })`);
    check(`${mode}: ${id} page has songs`, n > 0, head.title ? `${head.title}: ${head.stats}` : `page: ${head.view}`);
    if (["daily-mix", "liked", "bollywood-trending"].includes(id)) await snap(`${mode}-${id}`);
  }

  // ---------- Liked Songs: total time read from the files, heart removes ----------
  await openSidebar("mix:liked");
  await waitFor(`document.querySelectorAll('.pl-page .ytm-track').length === 4`, 10000);
  const total = await waitFor(`/min/.test(document.querySelector('.pl-stats')?.textContent || '') && document.querySelector('.pl-stats').textContent.replace(/\\s+/g, ' ').trim()`, 40000);
  check(`${mode}: liked songs show their total time`, !!total, total || "");

  // ---------- drag to reorder a mix, persists after reload ----------
  await openSidebar("mix:bollywood-trending");
  await waitFor(`document.querySelectorAll('.pl-page .ytm-track').length >= 4`, 60000);
  const before = await ids();
  await drag(0, 2, `${mode}-dragging`);
  const after = await ids();
  check(`${mode}: drag moves a song in a mix`, after[2] === before[0] && after[0] === before[1], `${before.slice(0, 3)} → ${after.slice(0, 3)}`);
  const badge = await page.evaluate(`!!document.querySelector('.pl-badge')`);
  check(`${mode}: "your order" badge`, badge);
  // keyboard: Alt+↓ on the first row
  await page.evaluate(`document.querySelectorAll('.pl-page .ytm-track')[0].focus()`);
  await page.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40, modifiers: 1 });
  await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40, modifiers: 1 });
  await sleep(300);
  const afterKey = await ids();
  check(`${mode}: Alt+↓ moves a song down`, afterKey[1] === after[0] && afterKey[0] === after[1], `${afterKey.slice(0, 3)}`);
  // ⋯ menu → Move up puts it back
  await page.evaluate(`document.querySelectorAll('.pl-page .ytm-track')[1].querySelector('.pl-more').click()`);
  await waitFor(`document.querySelector('.pl-menu')`, 3000);
  await snap(`${mode}-song-menu`);
  await page.evaluate(`[...document.querySelectorAll('.pl-menu button')].find(b => b.textContent.includes('Move up')).click()`);
  await sleep(300);
  const afterMenu = await ids();
  check(`${mode}: menu Move up`, afterMenu.join() === after.join(), `${afterMenu.slice(0, 3)}`);
  await sleep(1500); // preferences PATCH (600 ms debounce)
  await page.goto(APP);
  await waitFor(`document.querySelectorAll('[data-song-id]').length > 10`, 30000);
  await openSidebar("mix:bollywood-trending");
  await waitFor(`document.querySelectorAll('.pl-page .ytm-track').length >= 4`, 60000);
  const reloaded = await ids();
  check(`${mode}: mix order persists after reload`, reloaded.slice(0, after.length).join() === after.join(), `${reloaded.slice(0, 3)}`);

  // ---------- search inside the playlist ----------
  const rows = () => page.evaluate(`[...document.querySelectorAll('.pl-page .ytm-track')].map(e => ({ id: e.dataset.songId, n: e.querySelector('.pl-num')?.textContent.trim(), text: e.querySelector('.ytm-track-main').textContent.replace(/\\s+/g, ' ').trim(), grip: !!e.querySelector('.pl-grip') }))`);
  const full = await rows();
  await page.evaluate(`document.querySelector('.pl-page h1').click()`);
  await page.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "f", code: "KeyF", windowsVirtualKeyCode: 70, modifiers: 2 });
  await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: "f", code: "KeyF", windowsVirtualKeyCode: 70, modifiers: 2 });
  const focused = await waitFor(`document.activeElement === document.querySelector('.pl-search input')`, 3000);
  check(`${mode}: Ctrl+F focuses the playlist search`, !!focused);
  // a word from the 5th song's artist (so the match isn't just the first rows)
  const target = full[4];
  const word = target.text.split(" ").find((w) => w.length > 3) || target.text.split(" ")[0];
  const type = (q) => page.evaluate(`(() => { const i = document.querySelector('.pl-search input'); i.value = ${JSON.stringify("")} + ${JSON.stringify(q)}; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await type(word.toUpperCase());
  await sleep(300);
  const hits = await rows();
  const note = await page.evaluate(`document.querySelector('.pl-filter-note')?.textContent.trim()`);
  const hint = await page.evaluate(`document.querySelector('.pl-hint')?.textContent.trim()`);
  const keptNumbers = hits.every((h) => String(full.findIndex((f) => f.id === h.id) + 1) === h.n);
  check(`${mode}: search narrows the list (case-insensitive)`, hits.length > 0 && hits.length < full.length && hits.some((h) => h.id === target.id), `"${word}": ${note}`);
  check(`${mode}: filtered songs keep their numbers`, keptNumbers, hits.map((h) => h.n).join(","));
  check(`${mode}: reorder is off while filtering`, hits.every((h) => !h.grip) && /Clear the search/.test(hint || ""), hint || "");
  await snap(`${mode}-playlist-search`);
  if (!MOBILE && hits.length > 1) {
    // a mouse drag does nothing while filtered
    const p0 = await rowPoint(0);
    const p1 = await rowPoint(1);
    await mouse("mouseMoved", p0.x, p0.y, { buttons: 0 });
    await mouse("mousePressed", p0.x, p0.y);
    for (let i = 1; i <= 8; i++) await mouse("mouseMoved", p0.x, p0.y + ((p1.y - p0.y + 20) * i) / 8);
    await mouse("mouseReleased", p0.x, p1.y + 20);
    await sleep(300);
    const still = await rows();
    check(`${mode}: dragging while filtered changes nothing`, still.map((r) => r.id).join() === hits.map((r) => r.id).join());
  }
  // clicking a filtered song plays it with the whole playlist as the queue
  const pick = hits.find((h) => h.id === target.id);
  const pos = full.findIndex((f) => f.id === pick.id);
  await page.evaluate(`[...document.querySelectorAll('.pl-page .ytm-track')].find(e => e.dataset.songId === ${JSON.stringify(pick.id)}).querySelector('.ytm-track-main b').click()`);
  const nextName = full[pos + 1]?.text;
  const queued = await waitFor(`(() => { const h = JSON.parse(localStorage.getItem('playSongDataLS') || '[]'); const up = document.querySelector('.ytm-upnext-item b')?.textContent.trim(); return String(h[h.length - 1]) === ${JSON.stringify(pick.id)} && up && up; })()`, 15000);
  check(`${mode}: a filtered song plays with the full playlist as its queue`, !!queued && !!nextName && nextName.startsWith(queued), `next: ${queued} (want ${nextName?.slice(0, 30)})`);
  await type("zzqx no such bone");
  const none = await waitFor(`document.querySelector('.pl-empty--search')?.textContent.trim()`, 3000);
  check(`${mode}: no matches message`, !!none, none || "");
  await page.evaluate(`document.querySelector('.pl-search input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  await sleep(300);
  const back = await rows();
  const closed = await page.evaluate(`!document.querySelector('.pl-search') && !!document.querySelector('.pl-search-button')`);
  check(`${mode}: Esc clears the search and restores the list`, closed && back.map((r) => r.id).join() === full.map((r) => r.id).join() && back.every((r) => r.grip), `${back.length} songs`);
  await page.evaluate(`document.querySelector('.pauseButton, #pauseButton')?.click()`);

  // ---------- play in order + shuffle ----------
  await page.evaluate(`document.querySelector('.pl-actions .ytm-play').click()`);
  const playing = await waitFor(`(() => { const h = JSON.parse(localStorage.getItem('playSongDataLS') || '[]'); return String(h[h.length - 1]) === ${JSON.stringify(String(after[0]))} && document.querySelector('.pl-page .ytm-track.is-current') && h[h.length - 1]; })()`, 15000);
  check(`${mode}: Play starts the first song`, !!playing, String(playing));
  await page.evaluate(`document.querySelector('.pl-actions .pl-action[aria-label^="Shuffle"]').click()`);
  const shuffled = await waitFor(`(() => { const h = JSON.parse(localStorage.getItem('playSongDataLS') || '[]'); const list = [...document.querySelectorAll('.pl-page .ytm-track')].map(e => e.dataset.songId); return list.includes(String(h[h.length - 1])) && document.querySelector('.ytm-upnext-head small, .App__now-name, #songName')?.textContent; })()`, 15000);
  check(`${mode}: Shuffle plays a song from the list`, !!shuffled, String(shuffled || ""));
  await page.evaluate(`document.querySelector('.pauseButton, #pauseButton')?.click()`);

  // ---------- sidebar: chips, search, sort, → ----------
  if (MOBILE) await page.evaluate(`document.querySelector('.App__library-title')?.scrollIntoView()`);
  await page.evaluate(`[...document.querySelectorAll('[app-library] .lib-chips .chip')].find(c => c.textContent.trim() === 'Playlists').click()`);
  const chipList = await waitFor(`[...document.querySelectorAll('[app-library] .lib-item .App__library-meta')].map(m => m.textContent.trim().split(' • ')[0])`, 3000);
  check(`${mode}: Playlists chip shows only playlists`, chipList?.length >= 1 && chipList.every((m) => m === "Playlist"), `${chipList?.length} items`);
  await page.evaluate(`[...document.querySelectorAll('[app-library] .lib-chips .chip')].find(c => c.textContent.trim() === 'Podcasts').click()`);
  const pods = await page.evaluate(`[...document.querySelectorAll('[app-library] .lib-item .App__library-name')].map(m => m.textContent.trim())`);
  check(`${mode}: Podcasts chip has no mixes`, !pods.includes("Daily Mix"), pods.join(", ") || "(none saved)");
  await page.evaluate(`document.querySelector('[app-library] .lib-chip-clear').click()`);
  await page.evaluate(`document.querySelector('[app-library] .lib-search-button').click()`);
  await waitFor(`document.querySelector('[app-library] .lib-search input')`, 3000);
  await page.evaluate(`(() => { const i = document.querySelector('[app-library] .lib-search input'); i.value = 'liked'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await sleep(200);
  const found = await page.evaluate(`[...document.querySelectorAll('[app-library] .lib-item .App__library-name')].map(m => m.textContent.trim())`);
  check(`${mode}: sidebar search filters by text`, found.length === 1 && found[0] === "Liked Songs", found.join(", "));
  await snap(`${mode}-sidebar-search`);
  await page.evaluate(`document.querySelector('[app-library] .lib-search button').click()`);
  const sorts = [];
  for (let i = 0; i < 3; i++) {
    await page.evaluate(`document.querySelector('[app-library] .App__sort').click()`);
    await sleep(100);
    sorts.push(await page.evaluate(`({ label: document.querySelector('[app-library] .App__sort').textContent.trim(), names: [...document.querySelectorAll('[app-library] .lib-item .App__library-name')].map(m => m.textContent.trim()) })`));
  }
  const alpha = sorts.find((s) => s.label === "Alphabetical");
  const rest = alpha?.names.slice(1) || []; // Liked Songs stays pinned on top
  check(`${mode}: sort cycles Recents / Alphabetical / Creator`, sorts.map((s) => s.label).sort().join() === "Alphabetical,Creator,Recents" && rest.join() === [...rest].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" })).join(), sorts.map((s) => s.label).join(" → "));
  const recentsFirst = sorts.find((s) => s.label === "Recents")?.names;
  // (the sidebar holds only the listener's own items since 2026-11-28: Liked Songs stays pinned on top)
  check(`${mode}: Recents keeps Liked Songs pinned first, no mixes listed`, recentsFirst?.[0] === "Liked Songs" && !recentsFirst.includes("Daily Mix"), recentsFirst?.slice(0, 3).join(", "));
  await page.evaluate(`document.querySelector('[app-library] .lib-open-page').click()`);
  const cards = await waitFor(`document.querySelectorAll('.lib-card').length >= 1 && document.querySelectorAll('.lib-card').length`, 10000);
  check(`${mode}: → opens the full library grid`, !!cards, `${cards} cards`);
  await snap(`${mode}-library-page`);

  // ---------- your own playlist: create (+), add, reorder, rename, remove, delete ----------
  // (the dev server may live-reload while other files change: try the + button again if the sheet isn't there)
  for (let i = 0; i < 3 && !(await page.evaluate(`!!document.querySelector('.cp-sheet #cpName')`)); i++) {
    await page.evaluate(`document.querySelector('[app-library] .lib-create-button')?.click()`);
    await waitFor(`document.querySelector('.cp-sheet #cpName')`, 3000);
  }
  const plName = `Test crypt ${mode} ${Date.now() % 10000}`;
  await page.evaluate(`(() => { const i = document.querySelector('.cp-sheet #cpName'); i.value = ${JSON.stringify(plName)}; i.dispatchEvent(new Event('input', { bubbles: true })); i.form.requestSubmit(); })()`);
  const plTitle = await waitFor(`document.querySelector('.pl-page .ytm-kicker')?.textContent === 'Your playlist' && document.querySelector('.pl-page h1')?.textContent`, 15000);
  check(`${mode}: + creates a playlist and opens it`, plTitle === plName, plTitle || "");
  const plId = (await api("GET", "library/playlists")).body?.playlists?.find((p) => p.title === plName)?.id;
  if (plId) created.playlists.push(plId);
  // three of Marrow's own songs
  const track = (n, title, artist) => ({ videoId: `local:${n}`, title, artists: [{ name: artist, browseId: null }], album: null, durationS: null, thumbnails: [], videoType: null });
  await api("POST", `library/playlists/${plId}/items`, { tracks: [track(1, "Night Changes", "One Direction"), track(3, "Shape of You", "Ed Sheeran"), track(8, "Believer", "Imagine Dragons")] });
  await page.evaluate(`document.querySelector('.pl-actions .pl-action[aria-label^="More"]').click()`);
  await page.evaluate(`[...document.querySelectorAll('.pl-menu--header button')].find(b => b.textContent.includes('Reload')).click()`);
  await waitFor(`document.querySelectorAll('.pl-page .ytm-track').length === 3`, 10000);
  const plBefore = await ids();
  check(`${mode}: server playlist plays Marrow's own songs`, plBefore.join() === "1,3,8", plBefore.join());
  // Phone + web mode: the floating video player can cover a short list (now-playing, not this page); then the
  // same move is made with the keyboard (Alt+↑ twice) and the test says so.
  const covered = MOBILE && (await page.evaluate(`(() => { const r = document.querySelectorAll('.pl-page .ytm-track')[2].getBoundingClientRect(); const el = document.elementFromPoint(r.left + 30, r.top + r.height / 2); return !el?.closest('.pl-page'); })()`));
  if (covered) {
    for (let i = 0; i < 2; i++) {
      await page.evaluate(`document.querySelectorAll('.pl-page .ytm-track')[${2 - i}].focus()`);
      await page.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "ArrowUp", code: "ArrowUp", windowsVirtualKeyCode: 38, modifiers: 1 });
      await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: "ArrowUp", code: "ArrowUp", windowsVirtualKeyCode: 38, modifiers: 1 });
      await sleep(600);
    }
  } else await drag(2, 0, null);
  const plAfter = await ids();
  check(`${mode}: ${covered ? "Alt+↑ (list covered by the floating video)" : "drag"} reorders the server playlist`, plAfter.join() === "8,1,3", plAfter.join());
  await sleep(800);
  const server = (await api("GET", `library/playlists/${plId}`)).body;
  check(`${mode}: new order saved on the server`, server?.tracks?.map((t) => t.videoId).join() === "local:8,local:1,local:3", server?.tracks?.map((t) => t.videoId).join() || JSON.stringify(server).slice(0, 80));
  // rename
  await page.evaluate(`document.querySelector('.pl-actions .pl-action[aria-label^="More"]').click()`);
  await page.evaluate(`[...document.querySelectorAll('.pl-menu--header button')].find(b => b.textContent.includes('Rename')).click()`);
  await waitFor(`document.querySelector('.pl-rename input')`, 3000);
  const newName = `${plName} (renamed)`;
  await page.evaluate(`(() => { const i = document.querySelector('.pl-rename input'); i.value = ${JSON.stringify(newName)}; i.dispatchEvent(new Event('input', { bubbles: true })); i.form.requestSubmit(); })()`);
  const renamed = await waitFor(`document.querySelector('.pl-page h1')?.textContent === ${JSON.stringify(newName)} && [...document.querySelectorAll('[app-library] .App__library-name')].some(n => n.textContent.trim() === ${JSON.stringify(newName)})`, 10000);
  const serverName = (await api("GET", `library/playlists/${plId}`)).body?.title;
  check(`${mode}: rename (page, sidebar, server)`, !!renamed && serverName === newName, serverName);
  // remove one song through its menu
  await page.evaluate(`document.querySelectorAll('.pl-page .ytm-track')[1].querySelector('.pl-more').click()`);
  await page.evaluate(`[...document.querySelectorAll('.pl-menu button')].find(b => b.textContent.includes('Remove')).click()`);
  const left = await waitFor(`document.querySelectorAll('.pl-page .ytm-track').length === 2 && [...document.querySelectorAll('.pl-page .ytm-track')].map(e => e.dataset.songId).join()`, 8000);
  check(`${mode}: remove a song`, left === "8,3", String(left));
  await snap(`${mode}-own-playlist`);
  // reload: order + contents persist
  await page.goto(APP);
  await openSidebar(`local-playlist:${plId}`);
  const persisted = await waitFor(`document.querySelectorAll('.pl-page .ytm-track').length === 2 && [...document.querySelectorAll('.pl-page .ytm-track')].map(e => e.dataset.songId).join()`, 10000);
  check(`${mode}: playlist order persists after reload`, persisted === "8,3", String(persisted));
  // delete (inline confirm, no browser dialog)
  await page.evaluate(`document.querySelector('.pl-actions .pl-action[aria-label^="More"]').click()`);
  await page.evaluate(`[...document.querySelectorAll('.pl-menu--header button')].find(b => b.textContent.includes('Delete playlist')).click()`);
  await waitFor(`document.querySelector('.pl-confirm')`, 3000);
  await snap(`${mode}-delete-confirm`);
  await page.evaluate(`document.querySelector('.pl-confirm .pl-danger').click()`);
  const gone = await waitFor(`![...document.querySelectorAll('[app-library] .App__library-name')].some(n => n.textContent.includes(${JSON.stringify(plName)}))`, 10000);
  const still = (await api("GET", "library/playlists")).body?.playlists?.some((p) => p.id === plId);
  check(`${mode}: delete playlist`, !!gone && !still);
  if (!still) created.playlists = created.playlists.filter((id) => id !== plId);

  // ---------- saved artist + album (app: Follow / Save buttons; web: shown under the chips) ----------
  if (mode === "app") {
    await page.evaluate(`document.querySelector('#homebutton').click()`);
    await waitFor(`document.querySelector('#searchInput') && !document.querySelector('.App__main-view.is-detail')`, 15000);
    await page.evaluate(`(() => { const i = document.querySelector('#searchInput, input[type=search]'); i.value = 'arijit singh'; i.dispatchEvent(new Event('input', { bubbles: true })); i.form ? i.form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })) : i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
    await waitFor(`[...document.querySelectorAll('.App__search-group')].find(g => g.querySelector('h3')?.textContent === 'Artists')?.querySelector('[app-collection-card]')`, 30000);
    await page.evaluate(`[...document.querySelectorAll('.App__search-group')].find(g => g.querySelector('h3')?.textContent === 'Artists').querySelector('[app-collection-card]').click()`);
    const artist = await waitFor(`document.querySelector('.ytm-hero--artist h1')?.textContent && document.querySelector('.ytm-follow') && document.querySelector('.ytm-hero--artist h1').textContent`, 30000);
    if (artist) await page.evaluate(`document.querySelector('.ytm-follow').click()`);
    const following = await waitFor(`document.querySelector('.ytm-follow.is-on')?.textContent.trim()`, 5000);
    await snap(`app-artist-follow`);
    await page.evaluate(`document.querySelector('.ytm-view [app-collection-card]')?.click()`);
    const album = await waitFor(`document.querySelectorAll('.ytm-view .ytm-track').length > 0 && document.querySelector('.ytm-follow') && document.querySelector('.ytm-hero h1').textContent`, 30000);
    if (album) await page.evaluate(`document.querySelector('.ytm-follow').click()`);
    await waitFor(`document.querySelector('.ytm-follow.is-on')`, 5000);
    await snap(`app-album-saved`);
    await sleep(800);
    const saved = (await api("GET", "library/saved")).body?.items || [];
    created.saved.push(...saved.filter((s) => s.title === artist || s.title === album).map((s) => [s.kind, s.id]));
    check("app: Follow an artist + Save an album (server)", saved.some((s) => s.kind === "artist" && s.title === artist) && saved.some((s) => s.kind === "album" && s.title === album), `${following}: ${artist} / ${album}`);
    // an episode, saved through the API (a podcast episode the listener would save from a show page)
    const ep = { kind: "episode", id: "pl-test-episode", title: "Bones & Beats (test episode)", subtitle: "Marrow test show", thumbnails: [], data: { track: { videoId: "pl-test-episode", title: "Bones & Beats (test episode)", artists: [{ name: "Marrow test show", browseId: null }], album: null, durationS: 1800, thumbnails: [], videoType: "MUSIC_VIDEO_TYPE_PODCAST_EPISODE" } } };
    await api("POST", "library/saved", ep);
    created.saved.push(["episode", ep.id]);
    await page.goto(APP); // sidebar reloads the saved items
  }
  // saved artist / album show under their chips (saved in the app run; the server is shared by both modes)
  const savedNow = (await api("GET", "library/saved")).body?.items || [];
  for (const [chip, kind] of [["Artists", "artist"], ["Albums", "album"]]) {
    const want = savedNow.find((s) => s.kind === kind)?.title;
    await waitFor(`document.querySelector('[app-library] .lib-chips')`, 10000);
    await page.evaluate(`[...document.querySelectorAll('[app-library] .lib-chips .chip')].find(c => c.textContent.trim() === '${chip}').click()`);
    const names = await waitFor(`(() => { const n = [...document.querySelectorAll('[app-library] .lib-item .App__library-name')].map(m => m.textContent.trim()); return n.length && n; })()`, 10000);
    check(`${mode}: ${chip} chip lists the saved ${kind}`, !!want && names?.includes(want), `${want} in [${names}]`);
    if (chip === "Artists") await snap(`${mode}-sidebar-artists`);
    await page.evaluate(`document.querySelector('[app-library] .lib-chip-clear')?.click()`);
  }
  // Web mode: a website episode ("pod:<n>", its own audio file, no catalog video) saved the way the home
  // episode cards save it (data.song = the card). Here its audio is one of Marrow's own files.
  if (mode === "web") {
    const card = { id: "pod:9990001", name: "Crypt Talk (test web episode)", singer: "Marrow test podcast", image: "/images/Nightchanges.jpg", song: "/songs/Nightchanges.mp3", duration: 240 };
    await api("POST", "library/saved", { kind: "episode", id: card.id, title: card.name, subtitle: card.singer, thumbnails: [card.image], data: { track: { videoId: card.id, title: card.name, artists: [{ name: card.singer, browseId: null }], album: null, durationS: 240, thumbnails: [card.image], videoType: "MUSIC_VIDEO_TYPE_PODCAST_EPISODE" }, song: card } });
    created.saved.push(["episode", card.id]);
    await page.evaluate(`document.querySelector('#homebutton').click()`); // leave any open page so Your Episodes reloads
    await sleep(1500);
  }
  // Your Episodes
  await openSidebar("mix:episodes");
  if (mode === "web") {
    const row = await waitFor(`document.querySelector('.pl-page .ytm-track[data-song-id="pod:9990001"]')?.textContent.replace(/\\s+/g, ' ').trim()`, 15000);
    check("web: a saved website episode (pod:) is listed as itself", !!row, row || "");
    await page.evaluate(`document.querySelector('.pl-page .ytm-track[data-song-id="pod:9990001"] .ytm-track-main b').click()`);
    const played = await waitFor(`(() => { const h = JSON.parse(localStorage.getItem('playSongDataLS') || '[]'); const a = document.getElementById('audioPlayer'); return h[h.length - 1] === 'pod:9990001' && /Nightchanges/.test(a.currentSrc || a.src) && (a.currentSrc || a.src); })()`, 20000);
    check("web: the website episode plays its own audio file", !!played, String(played || "").slice(-60));
    await page.evaluate(`document.querySelector('.pauseButton, #pauseButton')?.click()`);
    await page.evaluate(`document.querySelector('.pl-page .ytm-track[data-song-id="pod:9990001"] .pl-more').click()`);
    await page.evaluate(`[...document.querySelectorAll('.pl-menu button')].find(b => b.textContent.includes('Remove from Your Episodes')).click()`);
    await waitFor(`!document.querySelector('.pl-page .ytm-track[data-song-id="pod:9990001"]')`, 8000);
    await sleep(500);
    const left = ((await api("GET", "library/saved?kind=episode")).body?.items || []).some((i) => i.id === "pod:9990001");
    check("web: removing the website episode unsaves it on the server", !left);
  }
  const eps = await waitFor(`document.querySelectorAll('.pl-page .ytm-track').length`, 15000);
  check(`${mode}: Your Episodes lists the saved episode`, eps >= 1, `${eps}`);
  await snap(`${mode}-episodes`);
  if (mode === MODES[MODES.length - 1]) {
    await page.evaluate(`[...document.querySelectorAll('.pl-page .ytm-track')].find(r => r.textContent.includes('Bones & Beats')).querySelector('.pl-more').click()`);
    await page.evaluate(`[...document.querySelectorAll('.pl-menu button')].find(b => b.textContent.includes('Remove from Your Episodes')).click()`);
    const epGone = await waitFor(`![...document.querySelectorAll('.pl-page .ytm-track')].some(r => r.textContent.includes('Bones & Beats'))`, 8000);
    check(`${mode}: remove an episode from Your Episodes`, !!epGone);
  }

  // no streaming-service names on screen
  const yt = await page.evaluate(`(document.body.innerText.match(/youtube[^\\n]{0,40}/gi) || []).slice(0, 3)`);
  check(`${mode}: no "YouTube" text on the page`, yt.length === 0, yt.join(" / "));
  const exc = page.logs.filter((l) => l.startsWith("EXC"));
  check(`${mode}: no page exceptions`, exc.length === 0, exc.slice(0, 2).join(" | "));
  page.logs.length = 0;
}

// ---------- clean up ----------
for (const id of created.playlists) await api("DELETE", `library/playlists/${id}`);
for (const [kind, id] of created.saved) await api("DELETE", `library/saved/${kind}/${encodeURIComponent(id)}`);
await api("PATCH", "me/preferences", { playlistOrders: {} });

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
await browser.close();
process.exit(failed.length ? 1 : 0);
