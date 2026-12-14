// Phone bottom tab bar (shell/bottom-nav/*, 2026-12-14): Home · Jam · Your Library · Friends · + under the player
// bar, on phones only (≤768px).
// - phone (390, and WIDTH=360): tabs in order, player bar directly above the tab bar and fully on screen, each tab
//   opens its page / sheet, Back closes sheets and returns, the Library page (Downloads + Your songs tiles, Liked
//   Songs + playlists, Import), the Friends sheet (3 options), the + sheet (7 actions, each opens its thing), the
//   Now Playing page covers the bar, the Profile page holds Report / My reports (+ Admin for admins), no
//   horizontal scroll;
// - desktop (1440): no tab bar, top bar unchanged.
// Needs two logged-in tokens on a COPY of the DB: USER_TOKEN (email-verified listener) and ADMIN_TOKEN (is_staff).
// Run: APP=http://localhost:4395/ API=http://localhost:8095/api/v1 USER_TOKEN=… ADMIN_TOKEN=… \
//      node --experimental-websocket test/bottom-nav.mjs            (phone 390 + 360 + desktop)
// Screenshots: test/out/bottom-nav/. App mode (no video API quota). Leaves a playlist, a Jam and a Bone Blend.
import { mkdirSync, writeFileSync } from "node:fs";
import { launch, openPage, sleep } from "./cdp.mjs";

const APP = process.env.APP || "http://localhost:4280/";
const API = process.env.API || "http://localhost:8000/api/v1";
const USER = process.env.USER_TOKEN;
const ADMIN = process.env.ADMIN_TOKEN;
if (!USER || !ADMIN) throw new Error("set USER_TOKEN and ADMIN_TOKEN");
const OUT = new URL("./out/bottom-nav/", import.meta.url);
mkdirSync(OUT, { recursive: true });
const PORT = Number(process.env.CDP_PORT || 9709);
const BLOCK = ["*googleapis.com/youtube*", "*itunes.apple.com*"];

let pass = 0, fail = 0;
const check = (name, ok, extra = "") => { ok ? pass++ : fail++; console.log(`${ok ? "PASS" : "FAIL"} ${name}${extra ? "  " + extra : ""}`); };

// one playlist so the Library page has something besides Liked Songs
await fetch(`${API}/library/playlists`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Token ${USER}` }, body: JSON.stringify({ title: "Bottom nav bones" }) }).catch(() => {});

async function session(p, token, mobile) {
  const waitFor = async (expr, ms = 10000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) { const v = await p.evaluate(expr).catch(() => null); if (v) return v; await sleep(150); }
    return null;
  };
  const js = (code) => p.evaluate(`(() => { ${code} })()`);
  const click = (sel) => js(`const el = document.querySelector(${JSON.stringify(sel)}); if (!el) throw new Error('no ${sel}'); el.click();`);
  const view = () => p.evaluate(`document.querySelector('.ytm-view')?.getAttribute('data-view') || 'home'`);
  const kinds = () => p.evaluate(`window.__marrowNav.kinds().join(',')`);
  const shot = async (name) => { await sleep(500); writeFileSync(new URL(`${name}.png`, OUT), Buffer.from(await p.screenshot(), "base64")); };
  const back = async () => { await js("history.back()"); await sleep(700); };
  const tab = async (id) => { await click(`.m-tab[data-tab="${id}"]`); await sleep(500); };
  const home = async () => { await tab("home"); await waitFor(`!document.querySelector('.ytm-view')?.getAttribute('data-view') && !window.__marrowNav.kinds().length`, 4000); await sleep(300); };
  const noHScroll = () => p.evaluate(`(() => { const se = document.scrollingElement; const m = document.querySelector('.App__main-view'); return se.scrollWidth <= innerWidth + 1 && (!m || m.scrollWidth <= m.clientWidth + 1); })()`);
  await p.goto(APP);
  await sleep(400);
  await p.evaluate(`localStorage.clear(); localStorage.setItem('marrowModeLS', 'app'); localStorage.setItem('marrowTokenLS', ${JSON.stringify(token)})`);
  await p.goto(APP);
  await waitFor(`!!document.querySelector('.App__user')?.title?.includes('·')`, 20000);
  await waitFor(`document.querySelectorAll('[data-song-id]').length > 4`, 20000);
  if (!mobile) await p.evaluate(`document.querySelector('.App__now-size[data-size="half"]:not(.is-active)')?.click()`);
  await sleep(800);
  return { waitFor, js, click, view, kinds, shot, back, tab, home, noHScroll };
}

const geometry = `(() => {
  const r = (s) => { const e = document.querySelector(s); if (!e) return null; const b = e.getBoundingClientRect(); return { top: Math.round(b.top), bottom: Math.round(b.bottom), h: Math.round(b.height), vis: getComputedStyle(e).visibility, disp: getComputedStyle(e).display }; };
  return { tabs: r('.m-tabs-host'), bar: r('#playingBar'), h: innerHeight, labels: [...document.querySelectorAll('.m-tab')].map((t) => t.dataset.tab + ':' + t.querySelector('.m-tab-label').textContent.trim()) };
})()`;
const tabOnTop = `(() => { const t = document.querySelector('.m-tab[data-tab="jam"]').getBoundingClientRect(); const el = document.elementFromPoint(t.left + t.width / 2, t.top + t.height / 2); return !!el?.closest('.m-tabs-host'); })()`;

async function phone(width, tag) {
  const b = await launch(PORT);
  const p = await openPage(b.port, { width, height: 844, mobile: true, block: BLOCK });
  try {
    const s = await session(p, USER, true);
    // ---------- layout ----------
    const g = await p.evaluate(geometry);
    check(`${tag}: 5 tabs in order Your Library · Jam · Home · Friends · Create`, g.labels.join("|") === "library:Your Library|jam:Jam|home:Home|friends:Friends|create:Create", g.labels.join("|"));
    check(`${tag}: tab bar at the bottom edge`, g.tabs && g.tabs.bottom === g.h && g.tabs.h >= 56 && g.tabs.vis === "visible", JSON.stringify(g.tabs));
    check(`${tag}: player bar directly above the tab bar, fully on screen`, g.bar && Math.abs(g.bar.bottom - g.tabs.top) <= 1 && g.bar.top >= 0 && g.bar.vis === "visible", JSON.stringify(g.bar));
    check(`${tag}: player bar compact (≤ 170px)`, g.bar && g.bar.h <= 170, `h=${g.bar?.h}`);
    check(`${tag}: Home lit`, await p.evaluate(`document.querySelector('.m-tab.is-active')?.dataset.tab === 'home'`));
    check(`${tag}: no horizontal scroll (home)`, await s.noHScroll());
    const top = await p.evaluate(`(() => { const u = document.querySelector('#profileButton').getBoundingClientRect(); const v = (s) => { const e = document.querySelector(s); return !!e && getComputedStyle(e).display !== 'none' && e.getBoundingClientRect().width > 0; }; return { avatarLeft: u.right > innerWidth - 40, logo: v('#logoHome'), libChip: v('.m-lib-chip'), featChip: v('#featuresChip') }; })()`);
    check(`${tag}: picture top-right (search box beside it), no logo / drawer chip / Features chip on the phone home`, top.avatarLeft && !top.logo && !top.libChip && !top.featChip, JSON.stringify(top));
    await s.shot(`${tag}-home`);

    // ---------- Search = the header box (no Search tab since 2026-12-14) ----------
    await p.evaluate(`document.getElementById("searchInput").click()`);
    const sp = await s.waitFor(`!!document.querySelector('.sp-page') && getComputedStyle(document.querySelector('.sp-page')).display !== 'none'`, 4000);
    check(`${tag}: header search box opens the search page, tab bar still on top`, !!sp && (await p.evaluate(tabOnTop)));
    check(`${tag}: search page on the back stack`, (await s.kinds()).includes("search"));
    await s.shot(`${tag}-search`);
    await s.back();
    check(`${tag}: Back closes the search page`, !!(await s.waitFor(`!window.__marrowNav.kinds().includes('search')`, 3000)) && (await s.view()) === "home");

    // ---------- Jam tab ----------
    await s.tab("jam");
    check(`${tag}: Jam tab opens the Jam page, Jam lit`, !!(await s.waitFor(`document.querySelector('.ytm-view')?.dataset.view === 'jam'`, 4000)) && (await p.evaluate(`document.querySelector('.m-tab.is-active')?.dataset.tab`)) === "jam");
    await s.shot(`${tag}-jam`);
    await s.back();

    // ---------- Your Library ----------
    await s.tab("library");
    await s.waitFor(`!!document.querySelector('#phoneLibrary .plib-item')`, 8000);
    await s.waitFor(`document.querySelectorAll('#phoneLibrary .plib-item').length >= 2`, 6000);
    const lib = await p.evaluate(`(() => { const q = (s) => document.querySelector(s); const vis = (s) => { const e = q(s); return !!e && e.getBoundingClientRect().height > 0; }; return { view: q('.ytm-view')?.dataset.view, dl: vis('#plibDownloads'), local: vis('#plibLocal'), imp: vis('#plibImport'), liked: vis('#phoneLibrary [data-lib-key="mix:liked"]'), pls: document.querySelectorAll('#phoneLibrary [data-lib-key^="local-playlist:"]').length, grid: vis('.lib-grid'), active: q('.m-tab.is-active')?.dataset.tab }; })()`);
    check(`${tag}: Library tab = Your Library page (Downloads + Your songs tiles, Import, Liked Songs, playlists)`, lib.view === "library" && lib.dl && lib.local && lib.imp && lib.liked && lib.pls >= 1 && !lib.grid && lib.active === "library", JSON.stringify(lib));
    check(`${tag}: no horizontal scroll (library)`, await s.noHScroll());
    await s.shot(`${tag}-library`);
    await s.click("#plibImport");
    check(`${tag}: Import → import page`, !!(await s.waitFor(`document.querySelector('.ytm-view')?.dataset.view === 'import'`, 4000)));
    await s.back();
    check(`${tag}: Back → Your Library again`, (await s.view()) === "library");
    await s.click("#plibDownloads");
    check(`${tag}: Downloads tile → Downloads page`, !!(await s.waitFor(`document.querySelector('.ytm-view')?.dataset.view === 'downloads'`, 4000)));
    await s.back();
    await s.click("#plibLocal");
    await sleep(400);
    check(`${tag}: Your songs tile answers (hook / coming soon)`, await p.evaluate(`!!document.querySelector('body > .toast') || document.querySelector('.ytm-view')?.dataset.view === 'local-music'`));
    if ((await s.view()) === "local-music") await s.back(); // the tile now opens "On this phone"
    await s.click('#phoneLibrary [data-lib-key="mix:liked"]');
    check(`${tag}: Liked Songs row opens it`, !!(await s.waitFor(`document.querySelector('.ytm-view')?.dataset.view === 'mix'`, 4000)));
    await s.back(); await s.back();
    check(`${tag}: Back from Your Library → Home, stack empty`, (await s.view()) === "home" && (await s.kinds()) === "", await s.kinds());

    // ---------- Friends sheet ----------
    await s.tab("friends");
    const fr = await p.evaluate(`[...document.querySelectorAll('#friendsSheet .m-tsheet-row')].map((r) => r.dataset.action).join(',')`);
    check(`${tag}: Friends tab opens a sheet with Friends · Jam · Bone Blend`, fr === "friends,jam,blend", fr);
    check(`${tag}: Friends sheet on the back stack`, (await s.kinds()).includes("tab-friends"));
    await s.shot(`${tag}-friends-sheet`);
    await s.back();
    check(`${tag}: Back closes the Friends sheet`, !(await p.evaluate(`!!document.querySelector('#friendsSheet')`)));
    for (const [id, page] of [["friends", "friends"], ["jam", "jam"], ["blend", "blend"]]) {
      await s.tab("friends");
      await s.click(`#friendsSheet [data-action="${id}"]`);
      const ok = await s.waitFor(`document.querySelector('.ytm-view')?.dataset.view === ${JSON.stringify(page)}`, 10000);
      check(`${tag}: Friends sheet → ${id} page, sheet closed`, !!ok && !(await p.evaluate(`!!document.querySelector('#friendsSheet')`)), `view=${await s.view()}`);
      if (id === "friends") check(`${tag}: Friends tab lit on the friends page`, (await p.evaluate(`document.querySelector('.m-tab.is-active')?.dataset.tab`)) === "friends");
      await s.home();
    }

    // ---------- + (Create) sheet ----------
    await s.tab("create");
    const cr = await p.evaluate(`(() => ({ rows: [...document.querySelectorAll('#createSheet .m-tsheet-row')].map((r) => r.dataset.action), label: document.querySelector('.m-tab[data-tab="create"] .m-tab-label').textContent.trim(), rot: getComputedStyle(document.querySelector('.m-tab[data-tab="create"] .m-tab-icon i')).transform, inView: [...document.querySelectorAll('#createSheet .m-tsheet-row')].every((r) => { const b = r.getBoundingClientRect(); return b.left >= 0 && b.right <= innerWidth && b.bottom <= innerHeight; }) }))()`);
    check(`${tag}: + opens the Create sheet with 7 actions, all on screen`, cr.rows.join(",") === "playlist,equalizer,sleep,stats,vibe,app-icon,whats-new" && cr.inView, cr.rows.join(","));
    check(`${tag}: the + turns into ✕ (Close) while open`, cr.label === "Close" && cr.rot !== "none", `${cr.label} ${cr.rot}`);
    const cover = await p.evaluate(`(() => { const b = document.querySelector('.m-tsheet-backdrop').getBoundingClientRect(); const bar = document.querySelector('#playingBar').getBoundingClientRect(); const el = document.elementFromPoint(bar.left + bar.width / 2, bar.top + 20); return { full: Math.round(b.top) === 0 && Math.round(b.bottom) === innerHeight, barCovered: !el?.closest('#playingBar') }; })()`);
    check(`${tag}: Create sheet dims the whole page incl. the player bar, tab bar stays on top`, cover.full && cover.barCovered && (await p.evaluate(tabOnTop)), JSON.stringify(cover));
    await s.shot(`${tag}-create-sheet`);
    await s.click(".m-tsheet-backdrop");
    check(`${tag}: a tap on the backdrop closes it`, !!(await s.waitFor(`!document.querySelector('#createSheet')`, 3000)));
    await s.tab("create");
    await s.js(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    check(`${tag}: Escape closes it`, !!(await s.waitFor(`!document.querySelector('#createSheet')`, 3000)));
    await sleep(500);
    check(`${tag}: closed sheet left nothing on the back stack`, (await s.kinds()) === "", await s.kinds());
    const ACTIONS = [
      ["playlist", `!!document.querySelector('#cpTitle')`, "sheet"],
      ["equalizer", `!!document.querySelector('#eqTitle')`, "sheet"],
      ["sleep", `!!document.querySelector('#stTitle')`, "sheet"],
      ["stats", `document.querySelector('.ytm-view')?.dataset.view === 'stats'`, "page"],
      ["vibe", `document.querySelector('.ytm-view')?.dataset.view === 'profile' && !!document.querySelector('#styleSetting')`, "page"],
      ["app-icon", `document.querySelector('.ytm-view')?.dataset.view === 'profile' && !!document.querySelector('#appIconSetting')`, "page"],
      ["whats-new", `document.querySelector('.ytm-view')?.dataset.view === 'whats-new'`, "page"],
    ];
    for (const [id, expr, kind] of ACTIONS) {
      await s.tab("create");
      await s.click(`#createSheet [data-action="${id}"]`);
      const ok = await s.waitFor(expr, 6000);
      check(`${tag}: + → ${id} opens`, !!ok && !(await p.evaluate(`!!document.querySelector('#createSheet')`)));
      if (id === "playlist") await s.shot(`${tag}-create-playlist`);
      if (kind === "sheet") { await s.js(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`); await sleep(600); if (!(await p.evaluate(`!${expr}`))) await s.back(); }
      await s.home();
    }
    check(`${tag}: after the actions: Home, stack empty`, (await s.view()) === "home" && (await s.kinds()) === "", await s.kinds());

    // ---------- Now Playing covers the bar ----------
    await s.click("#playingBar .music");
    await s.waitFor(`!!document.querySelector('.App__now-panel.is-expanded:not([hidden])')`, 4000);
    await sleep(600);
    check(`${tag}: Now Playing page covers the tab bar`, await p.evaluate(`getComputedStyle(document.querySelector('.m-tabs-host')).visibility === 'hidden' && !${tabOnTop}`));
    await s.tab("library").catch(() => {}); // (hidden: a scripted click still works, but a finger can't reach it)
    await s.home();
    await sleep(500);
    check(`${tag}: Home tab closes the Now Playing page, bar back`, await p.evaluate(`!document.querySelector('.App__now-panel.is-expanded') && getComputedStyle(document.querySelector('.m-tabs-host')).visibility === 'visible'`));

    // ---------- Profile / Settings ----------
    await s.click("#profileButton");
    await s.waitFor(`document.querySelector('.ytm-view')?.dataset.view === 'profile'`, 4000);
    await sleep(500);
    const pf = await p.evaluate(`({ report: !!document.querySelector('#reportProfileRow'), mine: !!document.querySelector('#myReportsProfileRow'), admin: !!document.querySelector('#adminProfileRow') })`);
    check(`${tag}: Profile holds Report a bug + My reports, no Admin for a listener`, pf.report && pf.mine && !pf.admin, JSON.stringify(pf));
    const pg = await p.evaluate(geometry);
    check(`${tag}: Profile (no player bar): tabs still there`, pg.tabs.vis === "visible" && pg.tabs.bottom === pg.h);
    await s.click("#reportProfileRow");
    check(`${tag}: Report a bug → report form`, !!(await s.waitFor(`document.querySelector('.ytm-view')?.dataset.view === 'reports'`, 4000)));
    await s.home();
    await s.click("#profileButton"); await sleep(600);
    await s.click("#myReportsProfileRow");
    check(`${tag}: My reports → reports page`, !!(await s.waitFor(`document.querySelector('.ytm-view')?.dataset.view === 'reports'`, 4000)));
    await s.home();
    const errs = p.logs.filter((l) => /^EXC/.test(l));
    check(`${tag}: no uncaught errors`, !errs.length, errs.slice(0, 3).join(" | "));
  } finally {
    p.close();
    b.close();
  }
}

// ---------------- admin: Admin row on the Profile page (phone) ----------------
async function admin() {
  const b = await launch(PORT + 1);
  const p = await openPage(b.port, { width: 390, height: 844, mobile: true, block: BLOCK });
  try {
    const s = await session(p, ADMIN, true);
    await s.click("#profileButton");
    await s.waitFor(`!!document.querySelector('#adminProfileRow')`, 5000);
    check(`admin: Profile has Report + My reports + Admin`, await p.evaluate(`!!document.querySelector('#reportProfileRow') && !!document.querySelector('#myReportsProfileRow') && !!document.querySelector('#adminProfileRow')`));
    await s.click("#adminProfileRow");
    check(`admin: Admin row → admin page`, !!(await s.waitFor(`document.querySelector('.ytm-view')?.dataset.view === 'admin'`, 5000)));
    await s.shot("admin-profile-admin");
  } finally {
    p.close();
    b.close();
  }
}

// ---------------- desktop: unchanged ----------------
async function desktop() {
  const b = await launch(PORT + 2);
  const p = await openPage(b.port, { width: 1440, height: 900, block: BLOCK });
  try {
    await session(p, USER, false);
    const d = await p.evaluate(`(() => { const v = (s) => { const e = document.querySelector(s); return !!e && getComputedStyle(e).display !== 'none' && e.getBoundingClientRect().width > 0; }; const bar = document.querySelector('#playingBar').getBoundingClientRect(); return { tabs: v('.m-tabs-host'), logo: v('#logoHome'), features: v('#featuresButton'), sidebar: v('.App__nav-bar'), barBottom: Math.round(bar.bottom), h: innerHeight }; })()`);
    check(`desktop: no tab bar, logo + features button + sidebar as before, player bar at the bottom`, !d.tabs && d.logo && d.features && d.sidebar && Math.abs(d.barBottom - d.h) <= 10, JSON.stringify(d));
    await p.evaluate(`document.querySelector('.lib-open-page').click()`);
    await sleep(1200);
    const lp = await p.evaluate(`({ view: document.querySelector('.ytm-view')?.dataset.view, grid: !!document.querySelector('.lib-grid') && document.querySelector('.lib-grid').getBoundingClientRect().height > 0, phone: !!document.querySelector('#phoneLibrary .plib-head') })`);
    check(`desktop: Your Library page = the grid (no phone page)`, lp.view === "library" && lp.grid && !lp.phone, JSON.stringify(lp));
    writeFileSync(new URL(`desktop-1440.png`, OUT), Buffer.from(await p.screenshot(), "base64"));
  } finally {
    p.close();
    b.close();
  }
}

const only = process.env.ONLY;
if (!only || only === "390") await phone(Number(process.env.WIDTH || 390), `phone${process.env.WIDTH || 390}`);
if (!only || only === "360") await phone(360, "phone360");
if (!only || only === "admin") await admin();
if (!only || only === "desktop") await desktop();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
