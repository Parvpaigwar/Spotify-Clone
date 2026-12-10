// "Save to playlist" (+) on search result rows and in the player bar (2026-12-10).
// Search rows: + opens the same picker as the song page (pop-over on desktop, bottom sheet on phones), the old
// Download button is gone from the row but Download is in the row's ⋮ menu (also long-press / right-click).
// Player bar: + next to the heart saves the playing song (Marrow's own startup song and a catalog song).
// Back closes the picker. Songs really land in the playlist (checked through the API on a DB copy).
// App mode only (no video API quota). Leaves one throwaway user `atp_*` in the server's DB.
// Run: DB=<db copy> APP=http://localhost:4374/ API=http://localhost:8074/api/v1 node --experimental-websocket test/add-to-playlist.mjs
//      (MOBILE=1 for the phone at 390 px, WIDTH=360 to change its width). Screenshots: test/out/add-to-playlist/.
import { mkdirSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { launch, openPage, sleep } from "./cdp.mjs";

const APP = process.env.APP || "http://localhost:4280/";
const API = process.env.API || "http://localhost:8000/api/v1";
const MOBILE = process.env.MOBILE === "1";
const WIDTH = Number(process.env.WIDTH || (MOBILE ? 390 : 1440));
const CDP = Number(process.env.CDP || (MOBILE ? 9584 : 9583));
const OUT = new URL("./out/add-to-playlist/", import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });
const tag = MOBILE ? `phone${WIDTH}` : "desktop";

// ---- a throwaway account with one playlist ----
const stamp = Date.now().toString(36);
const r0 = await fetch(`${API}/auth/signup`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: `atp_${stamp}`, email: `atp_${stamp}@example.com`, password: "bones-and-vinyl-42" }) });
if (!r0.ok) throw new Error(`signup: ${r0.status} ${await r0.text()}`);
const TOKEN = (await r0.json()).token;
// every account must verify its email before the app opens: mark this one verified straight in the DB COPY
if (!process.env.DB) throw new Error("set DB=<path of the Django SQLite copy the API runs on>");
execFileSync("sqlite3", [process.env.DB, `UPDATE accounts_user SET email_verified_at = datetime('now') WHERE username = 'atp_${stamp}'`]);
const H = { Authorization: `Token ${TOKEN}`, "Content-Type": "application/json" };
const pl = await (await fetch(`${API}/library/playlists`, { method: "POST", headers: H, body: JSON.stringify({ title: "Crate of bones" }) })).json();
const items = async () => {
  const d = await (await fetch(`${API}/library/playlists/${pl.id}`, { headers: H })).json();
  return (d.items || d.tracks || []).map((t) => t.title || t.track?.title || t.name);
};

const BLOCK = ["*googleapis.com/youtube*", "*itunes.apple.com*"];
const INIT = `try { localStorage.setItem('marrowModeLS', 'app'); localStorage.setItem('marrowTokenLS', ${JSON.stringify(TOKEN)}); } catch {}`;

const b = await launch(CDP);
const p = await openPage(b.port, { width: WIDTH, height: MOBILE ? 844 : 900, mobile: MOBILE, block: BLOCK, init: INIT });
let pass = 0, fail = 0;
const check = (name, ok, extra = "") => { ok ? pass++ : fail++; console.log(`${ok ? "PASS" : "FAIL"} ${name}${extra ? "  " + extra : ""}`); };
const js = (code) => p.evaluate(`(() => { ${code} })()`);
const click = (sel) => js(`const el = document.querySelector(${JSON.stringify(sel)}); if (!el) throw new Error('no ${sel}'); el.click();`);
const waitFor = async (expr, ms = 20000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = await p.evaluate(expr).catch(() => null); if (v) return v; await sleep(250); }
  return null;
};
const shot = async (name) => writeFileSync(`${OUT}${tag}-${name}.png`, Buffer.from(await p.screenshot(), "base64"));
const PICKER = `JSON.stringify((() => {
  const el = document.querySelector('.ytm-picker'); if (!el) return null;
  const r = el.getBoundingClientRect(); const bar = document.getElementById('playingBar')?.getBoundingClientRect();
  const hit = document.elementFromPoint(r.left + r.width / 2, r.top + Math.min(60, r.height / 2));
  return { song: el.querySelector('.ytm-picker-song')?.textContent.trim(), top: r.top, bottom: r.bottom, left: r.left, right: r.right,
    onTop: !!hit && el.contains(hit), stack: window.__marrowNav?.kinds() || null, barTop: bar?.top ?? 0,
    names: [...el.querySelectorAll('.ytm-picker-name')].map((n) => n.textContent.trim()) };
})())`;
const picker = async () => JSON.parse(await p.evaluate(PICKER));
const pickerInWindow = (k) => k && k.left >= 0 && k.right <= WIDTH + 1 && k.top >= 0 && k.bottom <= (MOBILE ? 844 : 900) + 1;
const choose = async (title) => {
  await js(`const b = [...document.querySelectorAll('.ytm-picker .App__settings-row')].find((x) => x.querySelector('.ytm-picker-name')?.textContent.trim() === ${JSON.stringify(title)}); if (!b) throw new Error('no playlist row'); b.click();`);
};
const barSong = () => p.evaluate(`document.getElementById('playingBarName')?.textContent.trim() || ''`);

await p.goto(APP);
await waitFor(`document.querySelector('#searchInput') && document.querySelector('.App__bar-add') && document.getElementById('playingBarName')?.textContent.trim()`, 25000);
await sleep(2500);

// ---- player bar layout ----
const bar = JSON.parse(await p.evaluate(`JSON.stringify((() => {
  const r = (s) => document.querySelector(s)?.getBoundingClientRect();
  const add = r('#playingBar .App__bar-add'), heart = r('#playingBar .likeButton'), name = r('#playingBar .music .details'), bars = r('#playingBar .boneBars'), music = r('#playingBar .music');
  return { add, heart, name, bars, music, sw: document.scrollingElement.scrollWidth };
})())`));
check("player bar: + is there, next to the heart", !!bar.add && bar.add.width > 0 && Math.abs(bar.add.top - bar.heart.top) < 4 && bar.add.right <= bar.heart.left + 1, JSON.stringify({ add: bar.add?.left, heart: bar.heart?.left }));
check("player bar: + same size as the heart", Math.abs(bar.add.height - bar.heart.height) < 1 && Math.abs(bar.add.width - bar.heart.width) < 1, `${bar.add.width}x${bar.add.height} vs ${bar.heart.width}x${bar.heart.height}`);
check("player bar: inside the screen, title keeps its room", bar.heart.right <= WIDTH && bar.sw <= WIDTH + 1 && bar.music.width - (bar.name.left - bar.music.left) >= (MOBILE ? 80 : 120), `title room ${Math.round(bar.music.width - (bar.name.left - bar.music.left))}px, sw ${bar.sw}`);

// ---- player bar +: Marrow's own startup song ----
const own = await barSong();
await click("#playingBar .App__bar-add");
await sleep(600);
let k = await picker();
check("bar +: the picker opens for the playing song", !!k && k.song === own, JSON.stringify({ song: k?.song, own }));
check("picker: inside the window and on top", pickerInWindow(k) && k.onTop, JSON.stringify(k));
check("picker: lists the playlist", !!k && k.names.includes("Crate of bones"), JSON.stringify(k?.names));
check("picker: one 'menu' back-stack entry", JSON.stringify(k?.stack) === '["menu"]', JSON.stringify(k?.stack));
const view0 = await p.evaluate(`document.querySelector('.ytm-view')?.getAttribute('data-view') || 'home'`);
check("bar +: does not open the song page", view0 === "home" && !(await p.evaluate(`!!document.querySelector('.App__now-panel.is-expanded')`)));
await shot("1-bar-picker");
await js("history.back()");
await sleep(700);
check("Back closes the picker", !(await picker()));
await click("#playingBar .App__bar-add");
await sleep(500);
await choose("Crate of bones");
await sleep(1500);
let saved = await items();
check("bar +: Marrow's own song saved to the playlist", saved.length === 1 && saved[0] === own, JSON.stringify(saved));
check("picker closed after saving", !(await picker()));

// ---- search rows ----
const INPUT = MOBILE ? "#searchPageInput" : "#searchInput";
await js(`const i = document.querySelector('#searchInput'); i.focus(); i.click();`);
await sleep(600);
await js(`const i = document.querySelector('${INPUT}'); i.focus(); i.select();`);
await p.send("Input.insertText", { text: "arijit" });
await js(`document.querySelector('${INPUT}').closest('form').requestSubmit();`);
const rows = await waitFor(`!document.querySelector('#searchResults').hidden && document.querySelectorAll('#searchResults .sp-songs [data-song-id]').length`, 30000);
check("search: song rows", rows > 0, `${rows} rows`);
await sleep(1500);
const rowInfo = JSON.parse(await p.evaluate(`JSON.stringify((() => {
  const rows = [...document.querySelectorAll('.sp-songs > [app-song-card]')];
  const first = rows[0]; const r = (el) => el?.getBoundingClientRect();
  return { n: rows.length, withAdd: rows.filter((x) => x.querySelector('.cardAdd')).length, withMore: rows.filter((x) => x.querySelector('.cardMore')).length,
    dl: document.querySelectorAll('.sp-songs .cardDl, .sp-songs [app-download-button]').length,
    title: r(first.querySelector('h3')), add: r(first.querySelector('.cardAdd')), more: r(first.querySelector('.cardMore')), row: r(first),
    hscroll: document.scrollingElement.scrollWidth > innerWidth + 1 || (document.querySelector('.sp-body')?.scrollWidth || 0) > (document.querySelector('.sp-body')?.clientWidth || 0) + 1 };
})())`));
check("search rows: every song row has + and ⋮", rowInfo.withAdd === rowInfo.n && rowInfo.withMore === rowInfo.n, JSON.stringify({ n: rowInfo.n, add: rowInfo.withAdd, more: rowInfo.withMore }));
check("search rows: no Download button in the row", rowInfo.dl === 0, `${rowInfo.dl}`);
check("search rows: + and ⋮ inside the row, title keeps its room", rowInfo.add.right <= rowInfo.more.left + 1 && rowInfo.more.right <= rowInfo.row.right + 1 && rowInfo.title.width >= (MOBILE ? 120 : 160) && rowInfo.title.right <= rowInfo.add.left + 1,
  JSON.stringify({ title: Math.round(rowInfo.title.width), add: rowInfo.add.width, more: rowInfo.more.width }));
check("search rows: no sideways scroll", !rowInfo.hscroll);
await shot("2-search-rows");

// + on a row: the picker, nothing starts playing
const rowSong = await p.evaluate(`document.querySelector('.sp-songs > [app-song-card] h3').textContent.trim()`);
const before = await barSong();
await click(".sp-songs > [app-song-card] .cardAdd");
await sleep(700);
k = await picker();
check("row +: the picker opens for that song", !!k && k.song === rowSong, JSON.stringify({ song: k?.song, rowSong }));
check("row +: inside the window and on top (above the search page)", pickerInWindow(k) && k.onTop, JSON.stringify(k));
check("row +: the song did not start", (await barSong()) === before);
if (MOBILE) check("phone: the picker is a bottom sheet", !!k && k.bottom >= 844 - 2 && k.left <= 1 && k.right >= WIDTH - 1, JSON.stringify(k));
await shot("3-row-picker");
await js("history.back()");
await sleep(700);
let s = JSON.parse(await p.evaluate(`JSON.stringify({ picker: !!document.querySelector('.ytm-picker'), search: !!document.querySelector('.sp-page:not([hidden])'), stack: window.__marrowNav?.kinds() })`));
check("Back closes the picker, the search page stays", !s.picker && s.search, JSON.stringify(s));
await click(".sp-songs > [app-song-card] .cardAdd");
await sleep(500);
await choose("Crate of bones");
await sleep(1500);
saved = await items();
check("row +: the song is saved to the playlist", saved.length === 2 && saved.includes(rowSong), JSON.stringify(saved));

// ⋮ on a row: Download is there
await click(".sp-songs > [app-song-card] .cardMore");
await sleep(500);
let menu = JSON.parse(await p.evaluate(`JSON.stringify((() => { const m = document.querySelector('.pl-menu.m-menu'); if (!m) return null; const r = m.getBoundingClientRect();
  return { items: [...m.querySelectorAll('[role=menuitem]')].map((b) => b.textContent.trim()), dl: !!m.querySelector('.dl-menuitem'), left: r.left, right: r.right, top: r.top, bottom: r.bottom, barTop: document.getElementById('playingBar').getBoundingClientRect().top, stack: window.__marrowNav?.kinds() }; })())`));
check("⋮: the row's menu opens", !!menu && menu.items.length >= 3, JSON.stringify(menu?.items));
check("⋮: Download is in the menu", !!menu?.dl, JSON.stringify(menu?.items));
check("⋮: inside the window, above the player bar", !!menu && menu.left >= 0 && menu.right <= WIDTH + 1 && menu.top >= 0 && menu.bottom <= menu.barTop + 1, JSON.stringify(menu));
await shot("4-row-menu");
await js("history.back()");
await sleep(600);
check("Back closes the ⋮ menu", !(await p.evaluate(`!!document.querySelector('.pl-menu.m-menu')`)));
// long-press (contextmenu) opens the same menu
await js(`document.querySelector('.sp-songs > [app-song-card]').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))`);
await sleep(500);
check("long-press / right-click: the same menu", await p.evaluate(`!!document.querySelector('.pl-menu.m-menu .dl-menuitem')`));
// Save to playlist from the ⋮ menu opens the picker too
await js(`[...document.querySelectorAll('.pl-menu.m-menu [role=menuitem]')].find((b) => b.textContent.includes('Save to playlist')).click()`);
await sleep(600);
k = await picker();
check("⋮ Save to playlist: the picker", !!k && k.song === rowSong);
await js("history.back()");
await sleep(600);

// ---- player bar +: a catalog song ----
await click(".sp-songs > [app-song-card]:nth-child(2)");
const second = await p.evaluate(`document.querySelector('.sp-songs > [app-song-card]:nth-child(2) h3').textContent.trim()`);
const changed = await waitFor(`document.getElementById('playingBarName')?.textContent.trim() === ${JSON.stringify(second)}`, 15000);
check("tap a row: it plays (bar shows it)", !!changed, second);
await sleep(800);
await click("#playingBar .App__bar-add");
await sleep(600);
k = await picker();
check("bar +: picker for the catalog song", !!k && k.song === second, JSON.stringify({ song: k?.song, second }));
check("bar +: on top of the search page too", !!k && k.onTop && pickerInWindow(k));
await shot("5-bar-picker-catalog");
await choose("Crate of bones");
await sleep(1500);
saved = await items();
check("bar +: the catalog song is saved", saved.length === 3 && saved.includes(second), JSON.stringify(saved));

const errors = p.logs.filter((l) => l.startsWith("EXC"));
check("no exceptions", !errors.length, errors.slice(0, 3).join(" | "));

console.log(`\n${pass} passed, ${fail} failed (${tag})`);
p.close();
b.close();
process.exit(fail ? 1 : 0);
