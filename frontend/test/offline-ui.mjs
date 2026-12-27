// Offline cold start draws the whole UI (2026-12-27, live report from the Android app: "offline, I open Marrow and the
// player breaks: the buttons don't show at all"). Cause: Font Awesome (icons) + Figtree (text) came from CDNs; at an
// offline cold start the icon font was missing, so every icon button drew empty. They are bundled now (src/fonts/).
// Steps: (1) online: a logged-in listener (throwaway account on the DB copy) loads the app → key sizes + a player-bar
// screenshot saved; (2) browser cache cleared, then EVERY request that is not one of the app's own files fails
// (Fetch interception: other hosts, the Django server, /__yt) like a phone with no network opening the APK's files →
// reload: icons use the bundled font with real glyph widths, fonts loaded, player buttons visible + clickable, sizes
// = the online ones, no stylesheet / font asked from another host. BASELINE=<dir of an earlier run's out files> also
// compares the online look with that run (e.g. the build before this change: ONLINE_ONLY=1 on the old dist).
// Needs Django on a COPY of the database + a production build (or dev server):
//   cd backend && ALLOW_GUEST=false SQLITE_PATH=<copy> venv/bin/python manage.py runserver 8105
//   cd frontend && MARROW_API_URL=http://localhost:8105/api/v1 node scripts/env.mjs && npx ng build --configuration production
//   DIST=dist/frontend/browser node test/serve-dist.mjs 4405
// Run: APP=http://localhost:4405/ API=http://localhost:8105/api/v1 SQLITE_PATH=<copy> node --experimental-websocket test/offline-ui.mjs
//      (MOBILE=1 for the phone at 390 px). Screenshots + sizes in test/out/offline-ui/.
// Remove the users afterwards: manage.py shell -c "from accounts.models import User; User.objects.filter(username__startswith='e2e_offui_').delete()"
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { launch, openPage, pixelDiff, sleep } from "./cdp.mjs";

const APP = process.env.APP || "http://localhost:4405/";
const APP_ORIGIN = new URL(APP).origin;
const API = process.env.API || "http://localhost:8105/api/v1";
const MOBILE = process.env.MOBILE === "1";
const WIDTH = Number(process.env.WIDTH || (MOBILE ? 390 : 1440));
const ONLINE_ONLY = process.env.ONLINE_ONLY === "1";
const BASELINE = process.env.BASELINE || "";
const BACKEND = new URL("../../backend/", import.meta.url).pathname;
const PY = process.env.PY || `${BACKEND}venv/bin/python`;
const OUT = (process.env.OUT || new URL("./out/offline-ui/", import.meta.url).pathname).replace(/\/?$/, "/");
mkdirSync(OUT, { recursive: true });
const tag = MOBILE ? `phone${WIDTH}` : "desktop";

let pass = 0, fail = 0;
const check = (name, ok, extra = "") => { ok ? pass++ : fail++; console.log(`${ok ? "PASS" : "FAIL"} ${name}${extra ? "  " + extra : ""}`); };

// ---------- a throwaway, verified account ----------
const api = async (method, path, body, token) => {
  const r = await fetch(`${API}/${path}`, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Token ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, data: await r.json().catch(() => null) };
};
const username = `e2e_offui_${Date.now().toString(36)}${MOBILE ? "m" : "d"}`;
const signup = await api("POST", "auth/signup", { username, email: `${username}@example.com`, password: "bones-and-beats-42" });
if (!signup.data?.token) { console.log("signup failed", signup); process.exit(1); }
const token = signup.data.token;
execFileSync(PY, ["manage.py", "shell", "-c",
  `from django.utils import timezone; from accounts.models import User; User.objects.filter(username='${username}').update(email_verified_at=timezone.now())`],
  { cwd: BACKEND, env: { ...process.env }, stdio: "ignore" });

// ---------- browser ----------
const BLOCK = ["*googleapis.com/youtube*", "*itunes.apple.com*"]; // never the paid / rate-limited APIs
const INIT = `try { if (!localStorage.getItem('marrowTokenLS')) { localStorage.setItem('marrowTokenLS', ${JSON.stringify(token)}); localStorage.setItem('marrowModeLS', 'app'); } } catch {}`;
const b = await launch(Number(process.env.CDP_PORT || (MOBILE ? 9873 : 9872)));
const p = await openPage(b.port, MOBILE ? { width: WIDTH, height: 844, mobile: true, block: BLOCK, init: INIT } : { width: WIDTH, height: 900, block: BLOCK, init: INIT });
const waitFor = async (expr, ms = 30000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = await p.evaluate(expr).catch(() => null); if (v) return v; await sleep(250); }
  return null;
};
const shot = async (name, clip) => {
  const data = clip ? (await p.send("Page.captureScreenshot", { format: "png", clip: { ...clip, scale: 1 } })).data : await p.screenshot();
  writeFileSync(`${OUT}${tag}-${name}.png`, Buffer.from(data, "base64"));
  return data;
};

// The buttons that must always draw: player bar (+ phone tab bar). Only the ones shown at this width are measured.
const BUTTONS = [
  ".App__now-playing-bar .shuffleButton", ".App__now-playing-bar .backwardButton", ".App__now-playing-bar .pauseButton",
  ".App__now-playing-bar .forwardButton", ".App__now-playing-bar .repeatButton", ".App__now-playing-bar .likeButton",
  ".App__now-playing-bar .App__bar-add", ".App__now-playing-bar #nowPanelToggle", ".App__now-playing-bar .App__lyrics-button",
  ".App__now-playing-bar .App__queue-button", ".App__now-playing-bar .App__device-button", ".App__now-playing-bar .volumeToggle",
  "nav[app-bottom-nav] .m-tab[data-tab=library]", "nav[app-bottom-nav] .m-tab[data-tab=jam]", "nav[app-bottom-nav] .m-tab[data-tab=home]",
  "nav[app-bottom-nav] .m-tab[data-tab=friends]", "nav[app-bottom-nav] .m-tab[data-tab=create]",
];
const MEASURE = `(() => {
  const out = {};
  for (const sel of ${JSON.stringify(BUTTONS)}) {
    const el = document.querySelector(sel); if (!el) continue;
    const r = el.getBoundingClientRect(); const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || !el.getClientRects().length) continue;
    const icon = el.querySelector('i[class*="fa-"]');
    const ir = icon?.getBoundingClientRect();
    const before = icon ? getComputedStyle(icon, '::before') : null;
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const hit = document.elementFromPoint(cx, cy);
    out[sel] = { w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10, x: Math.round(r.left), y: Math.round(r.top),
      iconW: ir ? Math.round(ir.width * 10) / 10 : null, iconH: ir ? Math.round(ir.height * 10) / 10 : null,
      iconFont: icon ? getComputedStyle(icon).fontFamily : null, glyph: before ? before.content : null,
      onScreen: cx >= 0 && cy >= 0 && cx <= innerWidth && cy <= innerHeight, hit: !!hit && (hit === el || el.contains(hit)) };
  }
  return out;
})()`;
const FONTS = `(async () => { await document.fonts.ready; return {
  solid: document.fonts.check('900 16px "Font Awesome 6 Free"'), regular: document.fonts.check('400 16px "Font Awesome 6 Free"'),
  figtree: document.fonts.check('700 16px Figtree'),
  loaded: [...document.fonts].filter((f) => f.status === 'loaded').map((f) => f.family.replace(/"/g, '') + ' ' + f.weight),
  bodyFont: getComputedStyle(document.body).fontFamily } })()`;
const READY = `!document.querySelector('section[app-auth-screen]') && !!document.querySelector('.App__now-playing-bar .pauseButton i')`;

// ---------- 1. online ----------
await p.goto(APP);
check("online: app drawn, logged in", !!(await waitFor(READY, 40000)));
await waitFor(`document.fonts.status === 'loaded'`, 15000);
await sleep(2500);
const online = await p.evaluate(MEASURE);
const onlineFonts = await p.evaluate(FONTS);
const onlineCover = await p.evaluate(`(() => { const i = document.getElementById('playingBarImage'); const r = i.getBoundingClientRect(); const bar = document.getElementById('playingBar').getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height), barH: Math.round(bar.height) }; })()`);
// The control icons' own box (the bar is see-through at its top on phones, so the page behind would differ).
const ICONS_RECT = `(() => { const rs = [...document.querySelectorAll('.App__now-playing-bar .playback .upper i')].map((i) => i.getBoundingClientRect()).filter((r) => r.width);
  if (!rs.length) return null; const x = Math.min(...rs.map((r) => r.left)) - 1, y = Math.min(...rs.map((r) => r.top)) - 1; // unrounded: same sub-pixel phase online / offline
  return { x, y, width: Math.ceil(Math.max(...rs.map((r) => r.right)) + 1 - x), height: Math.ceil(Math.max(...rs.map((r) => r.bottom)) + 1 - y) }; })()`;
const barRect = await p.evaluate(ICONS_RECT);
const onlineBar = barRect ? await shot("online-controls", barRect) : null;
await shot("online");
writeFileSync(`${OUT}${tag}-online.json`, JSON.stringify({ online, fonts: onlineFonts, barRect }, null, 1));
check("online: play icon has a glyph", (online[".App__now-playing-bar .pauseButton"]?.iconW || 0) > 0, JSON.stringify(online[".App__now-playing-bar .pauseButton"]));
check("online: icon + text fonts loaded", onlineFonts.solid && onlineFonts.figtree, JSON.stringify(onlineFonts));

if (BASELINE) {
  const base = JSON.parse(readFileSync(`${BASELINE.replace(/\/?$/, "/")}${tag}-online.json`, "utf8"));
  const diffs = Object.keys({ ...base.online, ...online }).filter((s) => {
    const a = base.online[s], c = online[s];
    if (!a || !c) return true;
    const keys = a.iconW === 0 && c.iconW > 0 ? ["w", "h", "x", "y"] : ["w", "h", "x", "y", "iconW", "iconH"]; // an icon that drew nothing before (name missing in FA 6.0) may draw now
    return keys.some((k) => Math.abs((a[k] ?? 0) - (c[k] ?? 0)) > 1);
  });
  check("online look unchanged vs the baseline: same buttons, sizes, positions, glyph sizes (±1 px)", diffs.length === 0, diffs.map((s) => `${s}: ${JSON.stringify(base.online[s])} → ${JSON.stringify(online[s])}`).join(" | "));
  check("online: same body font as the baseline", base.fonts.bodyFont === onlineFonts.bodyFont, `${base.fonts.bodyFont} / ${onlineFonts.bodyFont}`);
  const basePng = `${BASELINE.replace(/\/?$/, "/")}${tag}-online-controls.png`;
  if (onlineBar && existsSync(basePng)) {
    const d = await pixelDiff(p, readFileSync(basePng).toString("base64"), onlineBar);
    check("online: player controls look the same as the baseline (pixels)", d.ratio < 0.01, JSON.stringify(d));
  }
}

// ---------- a missing glyph never collapses a button ----------
// Every visible icon-only button on Home + the Now Playing view, measured, then again with every icon glyph removed
// (what a missing icon font looks like): no button may shrink.
const ICON_BUTTONS = `(() => { const out = {}; let n = 0;
  for (const el of document.querySelectorAll('button, a[role=button], [role=tab]')) {
    const icon = el.querySelector('i[class*="fa-"]'); if (!icon || el.textContent.trim()) continue;
    const r = el.getBoundingClientRect(); if (!r.width || !el.getClientRects().length || r.bottom < 0 || r.top > innerHeight) continue;
    const cs = getComputedStyle(el); if (cs.visibility === 'hidden' || cs.display === 'none') continue;
    el.dataset.offuiKey ||= 'b' + (n++) + '_' + (el.className || el.tagName).toString().replace(/\\s+/g, '.').slice(0, 60);
    out[el.dataset.offuiKey] = { w: Math.round(r.width), h: Math.round(r.height) };
  } return out; })()`;
const collapseCheck = async (where) => {
  const withGlyphs = await p.evaluate(ICON_BUTTONS);
  await p.evaluate(`(() => { const s = document.createElement('style'); s.id = 'offuiNoGlyph'; s.textContent = 'i[class*="fa-"]::before, i[class*="fa-"]::after { content: none !important; }'; document.head.append(s); })()`);
  await sleep(200);
  const without = await p.evaluate(ICON_BUTTONS);
  await p.evaluate(`document.getElementById('offuiNoGlyph')?.remove()`);
  const shrunk = Object.keys(withGlyphs).filter((k) => without[k] && (without[k].w < withGlyphs[k].w - 1 || without[k].h < withGlyphs[k].h - 1));
  check(`${where}: no icon-only button shrinks without its glyph (${Object.keys(withGlyphs).length} buttons)`, Object.keys(withGlyphs).length > 3 && shrunk.length === 0,
    shrunk.map((k) => `${k} ${withGlyphs[k].w}x${withGlyphs[k].h}→${without[k].w}x${without[k].h}`).join(" | "));
};
await collapseCheck("home");
// Now Playing: phones = the full page (tap the song in the bar), desktop = the side panel (already open) + its song page
await p.evaluate(`document.querySelector('.App__now-playing-bar .music')?.click()`);
await sleep(1500);
await shot("online-nowplaying");
await collapseCheck("now playing");
await p.evaluate(`history.back()`); await sleep(800);

if (!ONLINE_ONLY) {
  // ---------- 2. offline cold start ----------
  await p.send("Network.clearBrowserCache");
  const external = []; // requests that would have needed the network
  await p.send("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
  p.on((m) => {
    if (m.method !== "Fetch.requestPaused") return;
    const { requestId, request, resourceType } = m.params;
    const own = new URL(request.url).origin === APP_ORIGIN && !new URL(request.url).pathname.startsWith("/__yt");
    if (own || request.url.startsWith("data:") || request.url.startsWith("blob:")) p.send("Fetch.continueRequest", { requestId }).catch(() => {});
    else { external.push({ url: request.url, type: resourceType }); p.send("Fetch.failRequest", { requestId, errorReason: "InternetDisconnected" }).catch(() => {}); }
  });
  await p.goto(APP);
  check("offline: app drawn, still logged in", !!(await waitFor(READY, 40000)));
  await waitFor(`document.fonts.status === 'loaded'`, 15000);
  await sleep(2500);
  const offline = await p.evaluate(MEASURE);
  const offFonts = await p.evaluate(FONTS);
  writeFileSync(`${OUT}${tag}-offline.json`, JSON.stringify({ offline, fonts: offFonts, external }, null, 1));
  await shot("offline");

  // The bar's cover can't load offline (skeleton fallback): it must keep the online size and not push the bar down.
  const cover = await p.evaluate(`(() => { const i = document.getElementById('playingBarImage'); const r = i.getBoundingClientRect(); const bar = document.getElementById('playingBar').getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height), fallback: i.classList.contains('is-cover-fallback'), barBottom: Math.round(bar.bottom), barH: Math.round(bar.height), vh: innerHeight }; })()`);
  check("offline: the bar's cover keeps its size (skeleton fallback), the player bar fits on screen", cover.w === onlineCover.w && cover.h === onlineCover.h && cover.barH === onlineCover.barH && cover.barBottom <= cover.vh, `${JSON.stringify(onlineCover)} → ${JSON.stringify(cover)}`);
  const uiExternal = external.filter((r) => /Stylesheet|Font|Script/.test(r.type));
  check("offline: no stylesheet / font / script asked from another host", uiExternal.length === 0, uiExternal.map((r) => `${r.type} ${r.url}`).join(" | "));
  check("offline: icon fonts (solid + regular) and Figtree loaded from the app", offFonts.solid && offFonts.regular && offFonts.figtree, JSON.stringify(offFonts));
  const play = offline[".App__now-playing-bar .pauseButton"];
  check("offline: play icon uses the bundled Font Awesome with a real glyph", !!play && /Font Awesome 6 Free/.test(play.iconFont) && play.iconW > 4 && play.glyph && play.glyph !== "none" && play.glyph !== "normal", JSON.stringify(play));
  const shown = Object.entries(offline);
  const expected = MOBILE ? 5 : 12; // phone: play + like + add + 5 tabs at least; desktop: the whole bar
  check(`offline: player${MOBILE ? " + tab bar" : ""} buttons shown (${shown.length})`, shown.length >= expected, shown.map(([s]) => s.split(" ").pop()).join(", "));
  // (a button whose <i> draws nothing online too, e.g. one with its own picture, is not counted as a missing glyph)
  const broken = shown.filter(([s, v]) => !(v.w >= 20 && v.h >= 20 && ((v.iconW ?? 1) > 0 || online[s]?.iconW === 0) && v.onScreen && v.hit));
  check("offline: every shown button ≥ 20×20, on screen, glyph width > 0, nothing covers it", broken.length === 0, broken.map(([s, v]) => `${s} ${JSON.stringify(v)}`).join(" | "));
  // Sizes, not positions: offline the page around the bar legitimately differs (offline banner, no duration…).
  const moved = Object.keys({ ...online, ...offline }).filter((s) => {
    const a = online[s], c = offline[s];
    if (!a || !c) return true;
    return ["w", "h", "iconW", "iconH"].some((k) => Math.abs((a[k] ?? 0) - (c[k] ?? 0)) > 1) || a.glyph !== c.glyph;
  });
  check("offline: buttons identical to the online ones (button + glyph sizes ±1 px, same glyphs)", moved.length === 0, moved.map((s) => `${s}: ${JSON.stringify(online[s])} → ${JSON.stringify(offline[s])}`).join(" | "));
  const offAt = await p.evaluate(ICONS_RECT);
  const offRect = offAt && barRect && { ...barRect, x: offAt.x, y: offAt.y }; // same box size as the online shot
  if (onlineBar && offRect) {
    const offBar = await shot("offline-controls", offRect);
    const d = await pixelDiff(p, onlineBar, offBar);
    check("offline: player control icons look the same as online (pixels)", d.size[0] === d.size[2] && d.size[1] === d.size[3] && d.ratio < 0.01, JSON.stringify(d));
  }

  // Clickable: shuffle flips its state from a real click at the button's centre (and back).
  const sh = offline[".App__now-playing-bar .shuffleButton"];
  if (sh) {
    const before = await p.evaluate(`document.querySelector('.App__now-playing-bar .shuffleButton').getAttribute('aria-pressed')`);
    await p.click(sh.x + sh.w / 2, sh.y + sh.h / 2); await sleep(300);
    const after = await p.evaluate(`document.querySelector('.App__now-playing-bar .shuffleButton').getAttribute('aria-pressed')`);
    await p.click(sh.x + sh.w / 2, sh.y + sh.h / 2); await sleep(300);
    check("offline: shuffle button reacts to a click", before !== after, `${before} → ${after}`);
  }
  const like = offline[".App__now-playing-bar .likeButton"];
  if (like) {
    const before = await p.evaluate(`document.querySelector('.App__now-playing-bar .likeButton').getAttribute('aria-pressed')`);
    await p.click(like.x + like.w / 2, like.y + like.h / 2); await sleep(400);
    const after = await p.evaluate(`document.querySelector('.App__now-playing-bar .likeButton').getAttribute('aria-pressed')`);
    await p.click(like.x + like.w / 2, like.y + like.h / 2); await sleep(400);
    check("offline: like button reacts to a click", before !== after, `${before} → ${after}`);
  }
  if (MOBILE) {
    const lib = offline["nav[app-bottom-nav] .m-tab[data-tab=library]"];
    if (lib) {
      await p.click(lib.x + lib.w / 2, lib.y + lib.h / 2); await sleep(600);
      check("offline: Library tab opens from a click", !!(await p.evaluate(`document.querySelector('nav[app-bottom-nav] .m-tab[data-tab=library]').classList.contains('is-active')`)));
      await shot("offline-library");
    }
  }
  // The brand icons (share sheet) are bundled too: the font loads from the app with no network.
  const brands = await p.evaluate(`document.fonts.load('400 16px "Font Awesome 6 Brands"').then((f) => f.length > 0 && document.fonts.check('400 16px "Font Awesome 6 Brands"'))`).catch(() => false);
  check("offline: brand icons font (share sheet) loads from the app", brands);
  console.log(`external requests while offline (failed, not needed to draw): ${[...new Set(external.map((r) => new URL(r.url).host))].join(", ") || "none"}`);
}

const errs = p.logs.filter((l) => l.startsWith("EXC"));
if (errs.length) console.log("page exceptions:", errs.slice(0, 5).join(" | "));
console.log(`\n${tag}: ${pass} passed, ${fail} failed`);
p.close(); b.close();
process.exit(fail ? 1 : 0);
