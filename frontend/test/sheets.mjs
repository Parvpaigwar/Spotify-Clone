// Phone bottom sheets (ui/sheet-drag.ts) with REAL touch input (Input.dispatchTouchEvent), App mode, 390×844:
//  the "Save to playlist" sheet, the "New playlist" sheet and the song page's ⋮ menu, all opened over the phone
//  Now Playing song page (its own scroller, #youtubeBox). For each one:
//   - a vertical swipe inside the sheet / on its backdrop does NOT scroll the page behind (scrollTop unchanged);
//   - a short drag on the grip springs back (still open, transform cleared);
//   - a long drag on the grip closes it; a fast fling closes it; a drag on the list at its top closes it;
//   - a tap on the dimmed backdrop closes it;
//   - after every close the back stack is what it was before opening (only the song page 'sheet' entry) and the
//     browser history depth matches it; Back then closes the song page.
// Signs up a throwaway account "e2e_sh_<time>" with 12 playlists (the Save list scrolls) (deleted at the end). Screenshots: test/out/sheets/.
// Run: APP=http://localhost:4350/ API=http://localhost:8060/api/v1 node --experimental-websocket test/sheets.mjs
import { mkdirSync, writeFileSync } from "node:fs";
import { launch, openPage, sleep } from "./cdp.mjs";

const APP = process.env.APP || "http://localhost:4280/";
const API = process.env.API || "http://localhost:8000/api/v1";
const OUT = new URL("./out/sheets/", import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });

const user = `e2e_sh_${Date.now().toString(36)}`;
const r0 = await fetch(`${API}/auth/signup`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: user, password: "bones-and-vinyl-42" }) });
if (!r0.ok) throw new Error(`signup: ${r0.status} ${await r0.text()}`);
const token = (await r0.json()).token;
const api = async (method, path, body) => {
  const r = await fetch(`${API}/${path}`, { method, headers: { Authorization: `Token ${token}`, "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  return r.status === 204 ? null : r.json().catch(() => null);
};
for (let i = 1; i <= 12; i++) await api("POST", "library/playlists", { title: `Sheet test ${i}` });

const INIT = `try { localStorage.setItem('marrowModeLS', 'app'); localStorage.setItem('marrowTokenLS', ${JSON.stringify(token)}); } catch {}`;
const browser = await launch(Number(process.env.CDP_PORT || 9491));
const page = await openPage(browser.port, { width: 390, height: 844, mobile: true, init: INIT });
const results = [];
const check = (name, ok, detail = "") => {
  results.push(!!ok);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`);
};
const js = (e) => page.evaluate(e);
const waitFor = async (expr, ms = 15000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await js(expr).catch(() => null);
    if (v) return v;
    await sleep(100);
  }
  return null;
};
const shot = async (name) => writeFileSync(`${OUT}${name}.png`, Buffer.from(await page.screenshot(), "base64"));
const settle = () => js(`document.getAnimations().forEach((a) => { try { if (a.effect?.getTiming().iterations !== Infinity) a.finish(); } catch {} })`).then(() => sleep(60));

// ---- real touch input ----
// `ts` (seconds): the event's own time, so a fast fling stays fast however slow the CDP round trips are
const touch = (type, x, y, ts) => page.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y, id: 1 }], ...(ts ? { timestamp: ts } : {}) });
/** Finger down at (x, y), moves by dy in `steps` steps `gap` ms apart, then up. */
const drag = async (x, y, dy, { steps = 12, gap = 25, hold = 0 } = {}) => {
  const t0 = Date.now() / 1000;
  await touch("touchStart", x, y, t0);
  for (let i = 1; i <= steps; i++) {
    await sleep(gap);
    await touch("touchMove", x, y + (dy * i) / steps, t0 + (i * gap) / 1000);
  }
  if (hold) await sleep(hold);
  await touch("touchEnd", 0, 0, t0 + (steps * gap + hold) / 1000);
};
const tap = async (x, y) => {
  await touch("touchStart", x, y);
  await sleep(40);
  await touch("touchEnd");
};
const center = (sel) => js(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, top: r.top, h: r.height }; })()`);

const NAV = `JSON.stringify({ k: window.__marrowNav.kinds(), d: window.__marrowNav.depth, h: history.state?.marrowNav?.d ?? null })`;
const pageScroll = `[document.querySelector('#youtubeBox').scrollTop, document.scrollingElement.scrollTop].join(',')`;

await page.goto(APP);
check("app loads logged in (App mode)", !!(await waitFor(`document.querySelector('.function .music')?.textContent.trim() && localStorage.getItem('marrowModeLS') === 'app'`, 25000)));
await sleep(2500);
// the phone Now Playing song page
await js(`document.querySelector('.function .music').click()`);
check("song page opens", !!(await waitFor(`document.querySelector('#youtubeBox').classList.contains('is-expanded') && document.querySelector('.App__np-icon[aria-label="Save to a playlist"]')?.getBoundingClientRect().width > 0`, 8000)));
await sleep(800);
// scroll the song page a bit, so a bleed shows in both directions
await js(`document.querySelector('#youtubeBox').scrollTop = 120`);
await sleep(200);
const navBase = await js(NAV);
check("back stack: the song page entry only", JSON.parse(navBase).k.join() === "sheet" && JSON.parse(navBase).h === JSON.parse(navBase).d, navBase);

const navOk = async (label) => {
  await sleep(350); // the silent history.go of a closed overlay
  const now = await js(NAV);
  check(`${label}: back stack + history as before`, now === navBase, now);
};

/** One sheet: open(), its selectors, and whether the list can be dragged. */
async function suite(name, { open, sheet, grip, list, isOpen, scroller = null }) {
  const opened = async () => {
    await open();
    const ok = !!(await waitFor(isOpen, 4000));
    await settle();
    return ok;
  };
  check(`${name}: opens`, await opened());
  await shot(`${name}-open`);
  const s0 = await js(pageScroll);
  const sh = await center(sheet);
  // a vertical swipe inside the sheet (finger up, then down from the middle of the list) and on the backdrop
  const l = await center(list);
  await drag(l.x, l.y + 40, -220, { steps: 10, gap: 16 });
  await sleep(400);
  check(`${name}: swipe up inside it doesn't scroll the page behind`, (await js(pageScroll)) === s0 && (await js(isOpen)), `${s0} → ${await js(pageScroll)}`);
  await drag(195, Math.max(60, sh.top - 120), -200, { steps: 8, gap: 16 });
  await sleep(400);
  check(`${name}: swipe on the backdrop doesn't scroll the page behind`, (await js(pageScroll)) === s0 && (await js(isOpen)), `${s0} → ${await js(pageScroll)}`);

  if (scroller) {
    // the list scrolls by itself (it was swiped up above), a swipe down scrolls it back instead of closing
    const st = await js(`document.querySelector(${JSON.stringify(scroller)}).scrollTop`);
    check(`${name}: the swipe up scrolled its own list`, st > 50, `scrollTop ${st}`);
    await drag(l.x, l.y - 60, 200, { steps: 10, gap: 16 });
    await sleep(500);
    const st2 = await js(`document.querySelector(${JSON.stringify(scroller)}).scrollTop`);
    check(`${name}: a swipe down on the scrolled list scrolls it back (stays open)`, st2 < st && (await js(isOpen)) && (await js(pageScroll)) === s0, `scrollTop ${st} → ${st2}`);
    await js(`document.querySelector(${JSON.stringify(scroller)}).scrollTop = 0`);
    await sleep(100);
  }

  // short drag on the grip → springs back
  const g = await center(grip);
  await drag(g.x, g.y, 40, { steps: 8, gap: 40, hold: 120 });
  const mid = await js(`getComputedStyle(document.querySelector(${JSON.stringify(sheet)})).transform`);
  await sleep(500);
  const back = await js(`(() => { const e = document.querySelector(${JSON.stringify(sheet)}); return e ? (e.style.transform || 'none') + '|' + getComputedStyle(e).transform : null; })()`);
  check(`${name}: a short drag springs back`, (await js(isOpen)) && /^none\|(none|matrix\(1, 0, 0, 1, 0, 0\))$/.test(back || ""), `${mid} → ${back}`);

  // the grip follows the finger, then a long drag closes it
  await touch("touchStart", g.x, g.y);
  for (let i = 1; i <= 6; i++) {
    await sleep(30);
    await touch("touchMove", g.x, g.y + i * 20);
  }
  await sleep(80);
  const follow = await js(`(() => { const e = document.querySelector(${JSON.stringify(sheet)}); return e.getBoundingClientRect().top; })()`);
  check(`${name}: the sheet follows the finger`, Math.abs(follow - (sh.top + 120)) < 12, `top ${Math.round(sh.top)} → ${Math.round(follow)}`);
  await shot(`${name}-dragging`);
  for (let i = 7; i <= 14; i++) {
    await sleep(30);
    await touch("touchMove", g.x, g.y + i * 20);
  }
  await sleep(150); // slow at the end: closes by distance, not by fling
  await touch("touchEnd");
  check(`${name}: dragging the grip down closes it`, !!(await waitFor(`!(${isOpen})`, 2000)));
  check(`${name}: page behind kept its scroll`, (await js(pageScroll)) === s0, `${s0} → ${await js(pageScroll)}`);
  await navOk(`${name} (drag)`);

  // backdrop tap
  check(`${name}: opens again`, await opened());
  await tap(195, Math.max(40, (await center(sheet)).top - 80));
  check(`${name}: a tap on the backdrop closes it`, !!(await waitFor(`!(${isOpen})`, 2000)));
  await navOk(`${name} (backdrop)`);

  // fast fling on the header
  await opened();
  const g2 = await center(grip);
  await drag(g2.x, g2.y + 4, 120, { steps: 3, gap: 8 }); // ≈ 2 px/ms, well under 30% of the height
  check(`${name}: a fast fling down closes it`, !!(await waitFor(`!(${isOpen})`, 2000)), await js(`JSON.stringify(window.__marrowSheetDrag || null)`));
  await navOk(`${name} (fling)`);

  // a drag down on the list itself while it is at the top
  await opened();
  const l2 = await center(list);
  await drag(l2.x, l2.y - 20, 320, { steps: 14, gap: 25, hold: 150 });
  check(`${name}: dragging the list down at its top closes it`, !!(await waitFor(`!(${isOpen})`, 2000)));
  await navOk(`${name} (list drag)`);

  // ✕ / Escape / Back still close it through the same path
  await opened();
  await js(`history.back()`);
  check(`${name}: Back closes it`, !!(await waitFor(`!(${isOpen})`, 2000)));
  await navOk(`${name} (Back)`);
  check(`${name}: page behind kept its scroll after everything`, (await js(pageScroll)) === s0, `${s0} → ${await js(pageScroll)}`);
}

await suite("save-to-playlist", {
  open: () => js(`document.querySelector('.App__np-icon[aria-label="Save to a playlist"]').click()`),
  sheet: ".ytm-picker",
  scroller: ".ytm-picker ul",
  grip: ".ytm-picker .cp-grip",
  list: ".ytm-picker li:nth-child(3)",
  isOpen: `!!document.querySelector('.ytm-picker .ytm-picker-create') && !!document.querySelector('.ytm-picker-backdrop')`,
});

await suite("new-playlist", {
  open: async () => {
    await js(`document.querySelector('.App__np-icon[aria-label="Save to a playlist"]').click()`);
    await waitFor(`!!document.querySelector('.ytm-picker-create')`, 3000);
    await settle();
    await js(`document.querySelector('.ytm-picker-create').click()`);
    await waitFor(`!!document.querySelector('.cp-sheet')`, 3000);
    await js(`document.activeElement?.blur()`); // no phone keyboard in headless Chrome
  },
  sheet: ".cp-sheet",
  grip: ".cp-sheet .cp-grip",
  list: ".cp-body",
  isOpen: `!!document.querySelector('.cp-root .cp-sheet')`,
});

await suite("song-menu", {
  open: () => js(`document.querySelector('.App__np-more').click()`),
  sheet: ".App__song-menu",
  grip: ".App__song-menu .cp-grip",
  list: ".App__song-menu button:nth-of-type(2)",
  isOpen: `!!document.querySelector('.App__song-menu')`,
});

// prefers-reduced-motion: no slide-out, it closes the moment the finger lets go
await page.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
await js(`document.querySelector('.App__np-icon[aria-label="Save to a playlist"]').click()`);
await waitFor(`!!document.querySelector('.ytm-picker .ytm-picker-create')`, 3000);
const gr = await center(".ytm-picker .cp-grip");
await drag(gr.x, gr.y, 400, { steps: 10, gap: 25, hold: 150 });
check("reduced motion: closes at once, no slide-out", !(await js(`!!document.querySelector('.ytm-picker')`)));
await navOk("reduced motion");
await page.send("Emulation.setEmulatedMedia", { features: [] });

// finally: Back closes the song page (the stack is still in step)
await js(`history.back()`);
check("Back then closes the song page", !!(await waitFor(`!document.querySelector('#youtubeBox').classList.contains('is-expanded')`, 3000)));
await sleep(300);
const end = JSON.parse(await js(NAV));
check("back stack empty, history at the root", end.k.length === 0 && end.h === 0, JSON.stringify(end));

const errors = page.logs.filter((l) => l.startsWith("EXC") || /^error: .*(TypeError|ReferenceError|NG0)/.test(l));
check("no script errors", errors.length === 0, errors.slice(0, 3).join(" | "));

for (const p of (await api("GET", "library/playlists")).playlists || []) await api("DELETE", `library/playlists/${p.id}`);
page.close();
browser.close();
const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);
