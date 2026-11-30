// Search page (browse/search-page.component.ts, 2026-11-30): SimpMusic-style search screen.
// Open → recent searches (empty first), type → suggestions + top results, Enter → results, open an artist (Back
// returns to the results), play a song → both show as recent thumbnails, recent queries, delete one query / one
// thumbnail, Clear all, Back closes the page, two accounts see different histories (server), logged out = this
// browser only. App mode only (no video API quota). Leaves two throwaway users `sp_*` in the server's DB.
// Run: APP=http://localhost:4293/ API=http://localhost:8012/api/v1 node --experimental-websocket test/search-page.mjs
//      (MOBILE=1 for the phone, WIDTH=360 to change its width). Screenshots: test/out/search-page/.
import { mkdirSync, writeFileSync } from "node:fs";
import { launch, openPage, sleep } from "./cdp.mjs";

const APP = process.env.APP || "http://localhost:4280/";
const API = process.env.API || "http://localhost:8000/api/v1";
const MOBILE = process.env.MOBILE === "1";
const WIDTH = Number(process.env.WIDTH || (MOBILE ? 390 : 1440));
const OUT = new URL("./out/search-page/", import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });
const tag = MOBILE ? `phone${WIDTH}` : "desktop";

// two throwaway accounts
const signup = async (name) => {
  const r = await fetch(`${API}/auth/signup`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: name, password: "bones-and-vinyl-42" }) });
  if (!r.ok) throw new Error(`signup ${name}: ${r.status} ${await r.text()}`);
  return (await r.json()).token;
};
const stamp = Date.now().toString(36);
const tokA = await signup(`sp_a_${stamp}`);
const tokB = await signup(`sp_b_${stamp}`);
const serverHistory = async (tok) => (await fetch(`${API}/search/history`, { headers: { Authorization: `Token ${tok}` } })).json();

const BLOCK = ["*googleapis.com/youtube*", "*itunes.apple.com*"];
const INIT = `try { localStorage.setItem('marrowModeLS', 'app'); if (!sessionStorage.getItem('spInit')) { sessionStorage.setItem('spInit', '1'); localStorage.setItem('marrowTokenLS', ${JSON.stringify(tokA)}); } } catch {}`;

const b = await launch(MOBILE ? 9432 : 9431);
const p = await openPage(b.port, MOBILE ? { width: WIDTH, height: 844, mobile: true, block: BLOCK, init: INIT } : { width: WIDTH, height: 900, block: BLOCK, init: INIT });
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
const S = `JSON.stringify({
  open: !!document.querySelector('.sp-page:not([hidden])'),
  phase: document.querySelector('.sp-page')?.getAttribute('data-phase'),
  stack: window.__marrowNav?.kinds() || null,
  view: document.querySelector('.ytm-view')?.getAttribute('data-view') || 'home',
  queries: [...document.querySelectorAll('.sp-list .sp-row--recent[data-query]')].map((r) => r.dataset.query),
  tiles: [...document.querySelectorAll('.sp-tile')].map((t) => t.dataset.kind + ':' + t.querySelector('.sp-tile-title').textContent.trim()),
  focus: document.activeElement?.id || '',
  hscroll: document.scrollingElement.scrollWidth > innerWidth + 1 || (document.querySelector('.sp-body')?.scrollWidth || 0) > (document.querySelector('.sp-body')?.clientWidth || 0) + 1,
})`;
const state = async () => JSON.parse(await p.evaluate(S));
const INPUT = MOBILE ? "#searchPageInput" : "#searchInput";
const type = async (text) => {
  await js(`const i = document.querySelector('${INPUT}'); i.focus(); i.select();`);
  await p.send("Input.insertText", { text });
};
const enter = () => js(`document.querySelector('${INPUT}').closest('form').requestSubmit();`);

await p.goto(APP);
await waitFor(`document.querySelector('#searchInput') && document.querySelector('.App__quick-links, [app-m-home]')`, 20000);
await sleep(2500);

// ---- open ----
await js(`const i = document.querySelector('#searchInput'); i.focus(); i.click();`);
await sleep(600);
let s = await state();
check("tap the box: the search page opens", s.open && s.phase === "recent", JSON.stringify(s));
check("one back-stack entry", JSON.stringify(s.stack) === '["search"]', `stack=${s.stack}`);
if (MOBILE) check("phone: the page's own box has the focus", s.focus === "searchPageInput", `focus=${s.focus}`);
const emptyShown = await waitFor(`!!document.querySelector('.sp-empty')`, 5000);
check("new account: nothing searched yet", !!emptyShown && !s.queries.length && !s.tiles.length);
await shot("1-empty");

// ---- typing ----
await type("arijit");
const sugg = await waitFor(`document.querySelectorAll('.sp-suggest .sp-row').length`, 15000);
check("typing: suggestion rows", sugg > 0, `${sugg} rows`);
const top = await waitFor(`document.querySelectorAll('.sp-top [data-song-id]').length`, 25000);
check("typing: top results with covers", top > 0, `${top} songs`);
await shot("2-typing");

// ---- results ----
await enter();
const results = await waitFor(`!document.querySelector('#searchResults').hidden && document.querySelectorAll('#searchResults [data-song-id]').length`, 25000);
check("Enter: results", results > 0, `${results} songs`);
const groups = await p.evaluate(`[...document.querySelectorAll('#searchResults .sp-group')].map((g) => g.dataset.group)`);
check("result groups", groups.includes("Songs"), groups.join(", "));
await sleep(1500);
await shot("3-results");
s = await state();
check("phone: no sideways scroll", !s.hscroll);

// ---- open an artist from the results, Back returns to the results ----
const artist = await waitFor(`document.querySelector('#searchResults [data-group="Artists"] [app-collection-card]') ? 1 : 0`, 8000);
if (artist) {
  await click('#searchResults [data-group="Artists"] [app-collection-card]');
  await sleep(1200);
  s = await state();
  check("artist page covers the search page", !s.open && s.view === "artist", JSON.stringify({ open: s.open, view: s.view, stack: s.stack }));
  await js("history.back()");
  await sleep(1000);
  s = await state();
  check("Back: the results again", s.open && s.phase === "results" && s.view === "home", JSON.stringify({ open: s.open, phase: s.phase, view: s.view, stack: s.stack }));
} else check("an artist in the results", false);

// ---- play a song from the results ----
await click("#searchResults .sp-songs [data-song-id]");
await sleep(1500);

// ---- a second query ----
await type("lofi beats");
await enter();
await waitFor(`!document.querySelector('#searchResults').hidden`, 5000);
await sleep(800);
await click(MOBILE ? ".sp-clear" : ".App__search-clear");
await sleep(800);
s = await state();
check("✕ clears the box: recent searches", s.phase === "recent" && s.open, JSON.stringify({ phase: s.phase }));
check("recent queries, newest first", JSON.stringify(s.queries.slice(0, 2)) === '["lofi beats","arijit"]', JSON.stringify(s.queries));
check("recent thumbnails: the song played and the artist opened", s.tiles.length >= (artist ? 2 : 1) && s.tiles[0].startsWith("song:") && (!artist || s.tiles.some((t) => t.startsWith("artist:"))), JSON.stringify(s.tiles));
await shot("4-recent");
let srv = await serverHistory(tokA);
check("server keeps account A's history", srv.history[0] === "lofi beats" && srv.items.length === s.tiles.length, JSON.stringify({ h: srv.history, n: srv.items.length }));

// ---- ↖ fills the box ----
await click('.sp-row--recent[data-query="arijit"] .sp-row-fill');
await sleep(500);
const filled = await p.evaluate(`document.querySelector('${INPUT}').value`);
check("↖ puts the query in the box", filled === "arijit", filled);
await click(MOBILE ? ".sp-clear" : ".App__search-clear");
await sleep(500);

// ---- delete one query, one thumbnail ----
await click('.sp-row--recent[data-query="lofi beats"] .sp-row-x');
await sleep(500);
s = await state();
check("✕ on a query forgets it", !s.queries.includes("lofi beats") && s.queries.includes("arijit"), JSON.stringify(s.queries));
const tilesBefore = s.tiles.length;
await click(".sp-tile:last-child .sp-tile-x");
await sleep(500);
s = await state();
check("✕ on a thumbnail removes it", s.tiles.length === tilesBefore - 1, JSON.stringify(s.tiles));
await sleep(600);
srv = await serverHistory(tokA);
check("server agrees", !srv.history.includes("lofi beats") && srv.items.length === s.tiles.length, JSON.stringify({ h: srv.history, n: srv.items.length }));

// ---- Back closes the page ----
await js("history.back()");
await sleep(800);
s = await state();
check("Back closes the search page", !s.open && JSON.stringify(s.stack) === "[]", JSON.stringify({ open: s.open, stack: s.stack }));

// ---- account B sees nothing of A's ----
await js(`localStorage.setItem('marrowTokenLS', ${JSON.stringify(tokB)});`);
await p.goto(APP);
await sleep(3500);
await js(`const i = document.querySelector('#searchInput'); i.focus(); i.click();`);
await sleep(1500);
s = await state();
check("account B: own (empty) history", s.open && !s.queries.length && !s.tiles.length, JSON.stringify({ q: s.queries, t: s.tiles }));
await type("djo");
await enter();
await sleep(1000);
await js("history.back()");
await sleep(600);

// ---- back to A: history still there; Clear all ----
await js(`localStorage.setItem('marrowTokenLS', ${JSON.stringify(tokA)});`);
await p.goto(APP);
await sleep(3500);
await js(`const i = document.querySelector('#searchInput'); i.focus(); i.click();`);
await waitFor(`document.querySelectorAll('.sp-row--recent').length`, 8000);
s = await state();
check("account A again: its history, not B's", s.queries.includes("arijit") && !s.queries.includes("djo"), JSON.stringify(s.queries));
await click(".sp-clear-all");
await sleep(300);
const armed = await p.evaluate(`document.querySelector('.sp-clear-all')?.textContent.trim()`);
check("Clear all asks once more", /again/i.test(armed || ""), armed);
await click(".sp-clear-all");
await sleep(800);
s = await state();
check("Clear all empties both lists", !s.queries.length && !s.tiles.length && !!(await p.evaluate(`!!document.querySelector('.sp-empty')`)));
srv = await serverHistory(tokA);
check("server: A cleared, B untouched", !srv.history.length && !srv.items.length && (await serverHistory(tokB)).history[0] === "djo", JSON.stringify(srv));

// ---- logged out: this browser only ----
await js(`localStorage.removeItem('marrowTokenLS'); localStorage.removeItem('marrowSearchLS');`);
await p.goto(APP);
await sleep(3500);
const gated = await p.evaluate(`!!document.querySelector('[app-auth-screen]')`);
if (!gated) {
  await js(`const i = document.querySelector('#searchInput'); i.focus(); i.click();`);
  await sleep(800);
  await type("bone lounge");
  await enter();
  await sleep(800);
  const local = await p.evaluate(`JSON.parse(localStorage.getItem('marrowSearchLS') || '{}').queries || []`);
  check("logged out: kept in this browser", local[0] === "bone lounge", JSON.stringify(local));
  check("logged out: not on A's server list", !(await serverHistory(tokA)).history.includes("bone lounge"));
} else console.log("(skipped logged-out check: the server needs a login)");

const errors = p.logs.filter((l) => l.startsWith("EXC"));
check("no uncaught errors", !errors.length, errors.slice(0, 3).join(" | "));
console.log(`\n${pass} passed, ${fail} failed (${tag})`);
p.close();
b.close();
process.exit(fail ? 1 : 0);
