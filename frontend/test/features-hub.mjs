// Features hub (browse/features/*, 2026-12-05): every extra feature as a grid of tiles.
// - phone (390, 360): the home "Features" chip opens a bottom sheet (4 / 3 columns), each tile opens its screen
//   (.ytm-view[data-view]), Back / Escape close it, the Your Library drawer's "Your tools" strip + the Your Library
//   page's tools row work, the Profile page reaches the hub, no horizontal scroll, the top bar stays uncluttered;
// - desktop (1440): the top bar's grid button opens a centred panel; the admin tile only for admins.
// Needs two logged-in accounts (tokens): USER_TOKEN (email-verified listener) and ADMIN_TOKEN (is_staff), e.g. made
// with manage.py shell on a COPY of the DB (see Claude.md "Features hub"). App mode (no video API quota).
// Run: APP=http://localhost:4303/ USER_TOKEN=… ADMIN_TOKEN=… node --experimental-websocket test/features-hub.mjs
// Screenshots: test/out/features-hub/. Leaves a Bone Blend + a Jam for the listener.
import { mkdirSync, writeFileSync } from "node:fs";
import { launch, openPage, sleep } from "./cdp.mjs";

const APP = process.env.APP || "http://localhost:4280/";
const USER = process.env.USER_TOKEN;
const ADMIN = process.env.ADMIN_TOKEN;
if (!USER || !ADMIN) throw new Error("set USER_TOKEN and ADMIN_TOKEN");
const OUT = new URL("./out/features-hub/", import.meta.url);
mkdirSync(OUT, { recursive: true });
const PORT = Number(process.env.CDP_PORT || 9492);
const BLOCK = ["*googleapis.com/youtube*", "*itunes.apple.com*"];

let pass = 0, fail = 0;
const check = (name, ok, extra = "") => { ok ? pass++ : fail++; console.log(`${ok ? "PASS" : "FAIL"} ${name}${extra ? "  " + extra : ""}`); };

async function session(p, token, mobile) {
  const waitFor = async (expr, ms = 10000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) { const v = await p.evaluate(expr).catch(() => null); if (v) return v; await sleep(150); }
    return null;
  };
  const js = (code) => p.evaluate(`(() => { ${code} })()`);
  const click = (sel) => js(`const el = document.querySelector(${JSON.stringify(sel)}); if (!el) throw new Error('no ${sel}'); el.click();`);
  const view = () => p.evaluate(`document.querySelector('.ytm-view')?.getAttribute('data-view') || 'home'`);
  const hubOpen = () => p.evaluate(`!!document.querySelector('#featuresHub')`);
  const shot = async (name) => { await sleep(500); writeFileSync(new URL(`${name}.png`, OUT), Buffer.from(await p.screenshot(), "base64")); };
  const home = async () => { await js(`document.querySelector('#logoHome').click()`); await waitFor(`!document.querySelector('.ytm-view')?.getAttribute('data-view')`, 4000); await sleep(300); };
  const noHScroll = () => p.evaluate(`(() => { const se = document.scrollingElement; const m = document.querySelector('.App__main-view'); return se.scrollWidth <= innerWidth + 1 && (!m || m.scrollWidth <= m.clientWidth + 1); })()`);
  await p.goto(APP);
  await sleep(400);
  await p.evaluate(`localStorage.clear(); localStorage.setItem('marrowModeLS', 'app'); localStorage.setItem('marrowTokenLS', ${JSON.stringify(token)})`);
  await p.goto(APP);
  await waitFor(`!!document.querySelector('.App__user')?.title?.includes('·')`, 20000); // logged in
  await waitFor(`document.querySelectorAll('[data-song-id]').length > 4`, 20000);
  if (!mobile) await p.evaluate(`document.querySelector('.App__now-size[data-size="half"]:not(.is-active)')?.click()`);
  await sleep(800);
  return { waitFor, js, click, view, hubOpen, shot, home, noHScroll };
}

// tile id → the page it opens
const EXPECT = { stats: "stats", import: "import", "whats-new": "whats-new", friends: "friends", report: "reports", "my-reports": "reports", blend: "blend", jam: "jam", admin: "admin" };

async function tiles(s, tag, openHub, ids) {
  for (const id of ids) {
    await openHub();
    if (!(await s.waitFor(`!!document.querySelector('#featuresHub [data-feature="${id}"]')`, 4000))) { check(`${tag}: tile ${id} shown`, false); continue; }
    await s.click(`#featuresHub [data-feature="${id}"]`);
    const ok = await s.waitFor(`document.querySelector('.ytm-view')?.getAttribute('data-view') === ${JSON.stringify(EXPECT[id])}`, 8000);
    check(`${tag}: tile ${id} → ${EXPECT[id]} page, hub closed`, !!ok && !(await s.hubOpen()), `view=${await s.view()}`);
    await s.home();
  }
}

// ---------------- phone 390 (listener) ----------------
{
  const b = await launch(PORT);
  const p = await openPage(b.port, { width: 390, height: 844, mobile: true, block: BLOCK });
  const tag = "phone390";
  try {
    const s = await session(p, USER, true);
    const bar = await p.evaluate(`(() => { const v = (sel) => { const e = document.querySelector(sel); if (!e) return false; const r = e.getBoundingClientRect(); return r.width > 0 && getComputedStyle(e).visibility !== 'hidden' && !!e.offsetParent; }; return { chip: v('#featuresChip'), topBtn: v('#featuresButton') }; })()`);
    check(`${tag}: Features chip on the home chips row, no extra top-bar button`, bar.chip && !bar.topBtn, JSON.stringify(bar));
    check(`${tag}: no horizontal scroll (home)`, await s.noHScroll());
    await s.shot("phone-390-home");

    await s.click("#featuresChip");
    await s.waitFor(`!!document.querySelector('#featuresHub')`, 3000);
    await sleep(600);
    const g = await p.evaluate(`(() => { const sh = document.querySelector('#featuresHub').getBoundingClientRect(); const t = [...document.querySelectorAll('#featuresHub .fh-tile')]; const cols = getComputedStyle(document.querySelector('.fh-grid')).gridTemplateColumns.split(' ').length; return { n: t.length, ids: t.map((x) => x.dataset.feature), cols, bottom: Math.round(sh.bottom), h: innerHeight, inView: t.every((x) => { const r = x.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; }) }; })()`);
    check(`${tag}: hub = bottom sheet with 13 tiles (no admin), 4 columns, all on screen`, g.n === 13 && !g.ids.includes("admin") && g.cols === 4 && g.bottom === g.h && g.inView, JSON.stringify(g));
    check(`${tag}: hub on the back stack`, await p.evaluate(`window.__marrowNav.kinds().includes('features')`));
    await s.shot("phone-390-hub");
    await s.js("history.back()");
    check(`${tag}: Back closes the hub`, !!(await s.waitFor(`!document.querySelector('#featuresHub')`, 3000)));
    await s.click("#featuresChip");
    await s.waitFor(`!!document.querySelector('#featuresHub')`, 3000);
    await s.js(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    check(`${tag}: Escape closes the hub`, !!(await s.waitFor(`!document.querySelector('#featuresHub')`, 3000)));
    await s.click("#featuresChip");
    await s.waitFor(`!!document.querySelector('#featuresHub .fh-backdrop')`, 3000);
    await sleep(400);
    await s.click(".fh-backdrop");
    check(`${tag}: a tap on the backdrop closes it`, !!(await s.waitFor(`!document.querySelector('#featuresHub')`, 3000)));
    await sleep(500);

    await tiles(s, tag, async () => { await s.click("#featuresChip"); await sleep(350); }, ["stats", "import", "whats-new", "friends", "report", "my-reports", "blend", "jam"]);

    // after a tile: Back from the feature page = Home with nothing left on the stack
    await s.click("#featuresChip"); await sleep(350);
    await s.click('#featuresHub [data-feature="stats"]');
    await s.waitFor(`document.querySelector('.ytm-view')?.getAttribute('data-view') === 'stats'`, 5000);
    await sleep(500);
    await s.js("history.back()");
    await sleep(1200);
    const after = await p.evaluate(`JSON.stringify({ v: document.querySelector('.ytm-view')?.getAttribute('data-view') || 'home', k: window.__marrowNav.kinds(), hub: !!document.querySelector('#featuresHub') })`);
    check(`${tag}: Back from a feature page → Home, stack empty`, after === JSON.stringify({ v: "home", k: [], hub: false }), after);

    // Your Library drawer: "Your tools" strip
    await s.click(".m-lib-chip");
    await s.waitFor(`!!document.querySelector('.App__nav-bar.is-drawer-open')`, 3000);
    await sleep(500);
    const strip = await p.evaluate(`[...document.querySelectorAll('.App__nav-bar .fs-tile')].map((t) => t.dataset.feature)`);
    check(`${tag}: drawer has the Your tools strip (All + quick tiles)`, strip[0] === "all" && ["stats", "import", "blend", "jam", "friends"].every((x) => strip.includes(x)), strip.join(","));
    await s.shot("phone-390-drawer");
    await s.click('.App__nav-bar .fs-tile[data-feature="stats"]');
    const viaStrip = await s.waitFor(`document.querySelector('.ytm-view')?.getAttribute('data-view') === 'stats' && !document.querySelector('.App__nav-bar.is-drawer-open')`, 5000);
    check(`${tag}: strip tile → stats page, drawer closed`, !!viaStrip);
    await s.home();
    await s.click(".m-lib-chip");
    await s.waitFor(`!!document.querySelector('.App__nav-bar.is-drawer-open')`, 3000);
    await sleep(400);
    await s.click('.App__nav-bar .fs-tile[data-feature="all"]');
    check(`${tag}: strip "All" → hub, drawer closed`, !!(await s.waitFor(`!!document.querySelector('#featuresHub') && !document.querySelector('.App__nav-bar.is-drawer-open')`, 3000)));
    await s.js("history.back()");
    await s.waitFor(`!document.querySelector('#featuresHub')`, 3000);
    await sleep(500);

    // Your Library page: tools row with every tile
    await s.click(".m-lib-chip");
    await s.waitFor(`!!document.querySelector('.App__nav-bar.is-drawer-open')`, 3000);
    await sleep(400);
    await s.click(".App__nav-bar .lib-open-page");
    await s.waitFor(`document.querySelector('.ytm-view')?.getAttribute('data-view') === 'library'`, 5000);
    await sleep(500);
    const pageTiles = await p.evaluate(`[...document.querySelectorAll('#libraryTools .fs-tile')].map((t) => t.dataset.feature)`);
    check(`${tag}: Your Library page has the tools row (All + 13 tiles)`, pageTiles.length === 14 && pageTiles[0] === "all", pageTiles.join(","));
    check(`${tag}: no horizontal scroll (library page)`, await s.noHScroll());
    await s.shot("phone-390-library-page");
    await s.click('#libraryTools .fs-tile[data-feature="friends"]');
    check(`${tag}: library page tile → friends page`, !!(await s.waitFor(`document.querySelector('.ytm-view')?.getAttribute('data-view') === 'friends'`, 5000)));
    await s.home();

    // Profile: short More list, "All features" opens the hub, no admin row for a listener
    await s.click(".App__user");
    await s.waitFor(`!!document.querySelector('#profileMore')`, 5000);
    await sleep(500);
    const pf = await p.evaluate(`JSON.stringify({ all: !!document.querySelector('#featuresProfileRow'), report: !!document.querySelector('#reportProfileRow'), mine: !!document.querySelector('#myReportsProfileRow'), admin: !!document.querySelector('#adminProfileRow'), rows: document.querySelectorAll('#profileMore .pf-row').length })`);
    check(`${tag}: Profile More = All features + Report + My reports (no Admin)`, pf === JSON.stringify({ all: true, report: true, mine: true, admin: false, rows: 3 }), pf);
    await p.evaluate(`document.querySelector('#profileMore').scrollIntoView({ block: 'center' })`);
    await s.shot("phone-390-profile");
    await s.click("#featuresProfileRow");
    check(`${tag}: Profile "All features" → hub`, !!(await s.waitFor(`!!document.querySelector('#featuresHub')`, 3000)));
    await s.click('#featuresHub [data-feature="import"]');
    check(`${tag}: …and a tile from there opens its page`, !!(await s.waitFor(`document.querySelector('.ytm-view')?.getAttribute('data-view') === 'import'`, 5000)));
    const exc = p.logs.filter((l) => l.startsWith("EXC"));
    check(`${tag}: no exceptions`, !exc.length, exc.slice(0, 3).join(" | "));
  } finally { p.close(); b.close(); }
}

// ---------------- phone 360 ----------------
{
  const b = await launch(PORT + 1);
  const p = await openPage(b.port, { width: 360, height: 780, mobile: true, block: BLOCK });
  const tag = "phone360";
  try {
    const s = await session(p, USER, true);
    check(`${tag}: no horizontal scroll (home)`, await s.noHScroll());
    await s.shot("phone-360-home");
    await s.click("#featuresChip");
    await s.waitFor(`!!document.querySelector('#featuresHub')`, 3000);
    await sleep(600);
    const g = await p.evaluate(`(() => { const t = [...document.querySelectorAll('#featuresHub .fh-tile')]; return { cols: getComputedStyle(document.querySelector('.fh-grid')).gridTemplateColumns.split(' ').length, inView: t.every((x) => { const r = x.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; }), labelsFit: t.every((x) => { const l = x.querySelector('.fh-label'); return l.scrollWidth <= l.clientWidth + 1; }) }; })()`);
    check(`${tag}: 3 columns, every tile + label fits`, g.cols === 3 && g.inView && g.labelsFit, JSON.stringify(g));
    await s.shot("phone-360-hub");
  } finally { p.close(); b.close(); }
}

// ---------------- desktop 1440 (admin) ----------------
{
  const b = await launch(PORT + 2);
  const p = await openPage(b.port, { width: 1440, height: 900, block: BLOCK });
  const tag = "desktop";
  try {
    const s = await session(p, ADMIN, false);
    check(`${tag}: grid button in the top bar`, await p.evaluate(`!!document.querySelector('#featuresButton')?.offsetParent`));
    check(`${tag}: sidebar shows the Your tools strip`, await p.evaluate(`!!document.querySelector('.App__nav-bar .fs-strip')?.offsetParent`));
    await s.shot("desktop-1440-home");
    await s.click("#featuresButton");
    await s.waitFor(`!!document.querySelector('#featuresHub')`, 3000);
    await sleep(600);
    const g = await p.evaluate(`(() => { const r = document.querySelector('#featuresHub').getBoundingClientRect(); const ids = [...document.querySelectorAll('#featuresHub .fh-tile')].map((t) => t.dataset.feature); return { ids, centred: Math.abs((r.left + r.right) / 2 - innerWidth / 2) < 4 && Math.abs((r.top + r.bottom) / 2 - innerHeight / 2) < 4, cols: getComputedStyle(document.querySelector('.fh-grid')).gridTemplateColumns.split(' ').length }; })()`);
    check(`${tag}: centred panel, 14 tiles incl. Admin, 5 columns`, g.ids.length === 14 && g.ids.includes("admin") && g.centred && g.cols === 5, JSON.stringify(g));
    await s.shot("desktop-1440-hub");
    await s.click("#featuresButton");
    check(`${tag}: the grid button toggles it closed`, !!(await s.waitFor(`!document.querySelector('#featuresHub')`, 3000)));
    await sleep(400);
    await tiles(s, tag, async () => { await s.click("#featuresButton"); await sleep(350); }, ["admin", "stats", "friends", "whats-new"]);
    // the Your Library page
    await s.click(".App__nav-bar .lib-open-page");
    await s.waitFor(`document.querySelector('.ytm-view')?.getAttribute('data-view') === 'library'`, 5000);
    await sleep(500);
    check(`${tag}: Your Library page tools row has every tile (+ All)`, (await p.evaluate(`document.querySelectorAll('#libraryTools .fs-tile').length`)) === 15);
    await s.shot("desktop-1440-library-page");
    await s.home();
    await s.click(".App__user");
    await s.waitFor(`!!document.querySelector('#profileMore')`, 5000);
    check(`${tag}: admin keeps the Admin row on Profile`, !!(await s.waitFor(`!!document.querySelector('#adminProfileRow')`, 4000)));
    check(`${tag}: no horizontal scroll`, await s.noHScroll());
    const exc = p.logs.filter((l) => l.startsWith("EXC"));
    check(`${tag}: no exceptions`, !exc.length, exc.slice(0, 3).join(" | "));
  } finally { p.close(); b.close(); }
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
