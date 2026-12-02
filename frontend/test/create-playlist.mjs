// The ONE "New playlist" sheet (browse/create-playlist.*) from every entry point, in a real browser:
//  A. Your Library "+" (desktop sidebar / phone drawer): opens the sheet (name focused), looks like Marrow (dark
//     purple, Figtree, no browser-default controls, inside the screen; phone = bottom sheet, desktop = centred),
//     Escape and Back close it, the cover picker works on top of it (also inside the phone drawer), Enter creates →
//     the playlist page opens with the chosen cover and the library lists it at once.
//  B. Song page / Now Playing "+" → "Save to playlist" (phone = bottom sheet) → "New playlist" → the same sheet with
//     the song → Create and add → toast, the song is in it, the listener stays on the song page.
//  C. The Your Library page's "New playlist" button opens the same sheet; Cancel closes it.
// Signs up a throwaway account "e2e_cp_<time>" (deletes its playlists at the end). Screenshots: test/out/create-playlist/.
// Run (App mode; Django + a dev server pointing at it):
//   APP=http://localhost:4301/ API=http://localhost:8013/api/v1 node --experimental-websocket test/create-playlist.mjs
//   MOBILE=1 … (390×844 phone)
import { mkdirSync, writeFileSync } from "node:fs";
import { launch, openPage, sleep } from "./cdp.mjs";

const APP = process.env.APP || "http://localhost:4280/";
const API = process.env.API || "http://localhost:8000/api/v1";
const MOBILE = !!process.env.MOBILE;
const PREFIX = process.env.PREFIX || "after";
const OUT = new URL("./out/create-playlist/", import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });
const tag = MOBILE ? "phone" : "desktop";

const signup = async (name) => {
  const r = await fetch(`${API}/auth/signup`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: name, password: "bones-and-vinyl-42" }) });
  if (!r.ok) throw new Error(`signup ${name}: ${r.status} ${await r.text()}`);
  return (await r.json()).token;
};
const user = `e2e_cp_${Date.now().toString(36)}`;
const token = await signup(user);
const api = async (method, path, body) => {
  const r = await fetch(`${API}/${path}`, { method, headers: { Authorization: `Token ${token}`, "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  return r.status === 204 ? null : r.json().catch(() => null);
};

const INIT = `try { localStorage.setItem('marrowModeLS', 'app'); localStorage.setItem('marrowTokenLS', ${JSON.stringify(token)}); } catch {}`;
const browser = await launch(Number(process.env.CDP_PORT || (MOBILE ? 9483 : 9482)));
const size = MOBILE ? { width: 390, height: 844, mobile: true } : { width: 1280, height: 800 };
const page = await openPage(browser.port, { ...size, init: INIT });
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
    await sleep(200);
  }
  return null;
};
const shot = async (name) => writeFileSync(`${OUT}${PREFIX}-${tag}-${name}.png`, Buffer.from(await page.screenshot(), "base64"));
const key = async (k, code = k, keyCode = 0) => {
  for (const type of ["keyDown", "keyUp"]) await page.send("Input.dispatchKeyEvent", { type, key: k, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode, ...(type === "keyDown" && k === "Enter" ? { text: "\r" } : {}) });
};
const typeText = (t) => page.send("Input.insertText", { text: t });
const sheetOpen = `!!document.querySelector('.cp-root .cp-sheet')`;

// How the sheet looks: Marrow's colours, not the browser's defaults; inside the screen; the right shape per device
const LOOK = `(() => {
  const s = document.querySelector('.cp-sheet'), i = document.querySelector('#cpName'), c = document.querySelector('.cp-create'), x = document.querySelector('.cp-cancel');
  const r = s.getBoundingClientRect(), cs = getComputedStyle(s), is = getComputedStyle(i), bs = getComputedStyle(c), xs = getComputedStyle(x);
  const rgb = (v) => (v.match(/[\\d.]+/g) || []).map(Number);
  const light = (v) => { const [r, g, b, a = 1] = rgb(v); return a > 0.3 && (r + g + b) / 3 > 180; };
  return {
    gradient: cs.backgroundImage.includes('gradient'),
    font: is.fontFamily.includes('Figtree') && bs.fontFamily.includes('Figtree'),
    inputDark: !light(is.backgroundColor) && rgb(is.color)[0] > 200,
    inputRound: parseFloat(is.borderRadius) >= 8,
    inputFont: parseFloat(is.fontSize),
    createAccent: bs.backgroundColor !== 'rgb(239, 239, 239)' && bs.backgroundColor !== 'rgba(0, 0, 0, 0)' && parseFloat(bs.borderRadius) > 15,
    cancelDark: !light(xs.backgroundColor),
    left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, vw: innerWidth, vh: innerHeight,
    overflowX: [...s.querySelectorAll('*')].some((e) => e.getBoundingClientRect().right > r.right + 1),
    focused: document.activeElement === i,
  };
})()`;
// open animations: finish them (a headless tab without frames would leave them at their first keyframe)
const settle = () => js(`document.getAnimations().filter((a) => a.effect?.target?.closest?.('.cp-root, .ytm-picker, .ytm-picker-backdrop')).forEach((a) => a.finish())`).then(() => sleep(50));
const lookChecks = async (where) => {
  await settle();
  const focusAt = Date.now();
  await waitFor(`document.activeElement?.id === 'cpName'`, 2000);
  const focusMs = Date.now() - focusAt;
  const l = await js(LOOK);
  check(`${where}: Marrow look (purple gradient, Figtree, dark round field, accent Create, no browser defaults)`, l.gradient && l.font && l.inputDark && l.inputRound && l.createAccent && l.cancelDark, JSON.stringify({ g: l.gradient, f: l.font, i: l.inputDark, r: l.inputRound, c: l.createAccent, x: l.cancelDark }));
  check(`${where}: inside the screen, nothing overflows`, l.left >= 0 && l.right <= l.vw + 0.5 && l.top >= 0 && l.bottom <= l.vh + 0.5 && !l.overflowX, `${Math.round(l.left)}..${Math.round(l.right)} × ${Math.round(l.top)}..${Math.round(l.bottom)}`);
  if (MOBILE) check(`${where}: bottom sheet, full width, 16px field (no zoom)`, Math.abs(l.bottom - l.vh) < 1 && Math.abs(l.width - l.vw) < 1 && l.inputFont >= 16, `w ${l.width} bottom ${l.bottom}`);
  else check(`${where}: centred dialog`, Math.abs((l.left + l.right) / 2 - l.vw / 2) < 2 && Math.abs((l.top + l.bottom) / 2 - l.vh / 2) < 2 && l.width <= 470, `w ${l.width}`);
  check(`${where}: the name field has the focus`, l.focused, `after ${focusMs} ms`);
};
const openFromLibrary = async () => {
  if (MOBILE && !(await js(`document.querySelector('[app-library]').classList.contains('is-drawer-open')`))) {
    await js(`document.querySelector('.m-lib-open').click()`);
    await waitFor(`document.querySelector('[app-library]').classList.contains('is-drawer-open')`, 3000);
    await sleep(400);
  }
  await js(`document.querySelector('[app-library] .lib-create-button').click()`);
  return waitFor(sheetOpen, 3000);
};

await page.goto(APP);
check("app loads logged in (App mode)", !!(await waitFor(`document.querySelector('[app-library] .lib-create-button') && localStorage.getItem('marrowModeLS') === 'app'`, 20000)));
await sleep(2500);

// ---------------- A. Your Library "+" ----------------
check("A: library + opens the sheet", await openFromLibrary());
await sleep(350); // the open animation
await lookChecks("A");
check("A: Bone Blend link is in the library sheet", await js(`!!document.querySelector('.cp-blend')`));
await shot("library-sheet");

await key("Escape", "Escape", 27);
check("A: Escape closes it", !!(await waitFor(`!document.querySelector('.cp-root')`, 3000)));
if (MOBILE) check("A: … and only the sheet (the drawer stays open)", await js(`document.querySelector('[app-library]').classList.contains('is-drawer-open')`));
await openFromLibrary();
await sleep(300);
await js(`history.back()`);
check("A: Back closes it", !!(await waitFor(`!document.querySelector('.cp-root')`, 3000)));
await openFromLibrary();
await js(`document.querySelector('.cp-backdrop').click()`);
check("A: a tap on the backdrop closes it", !!(await waitFor(`!document.querySelector('.cp-root')`, 3000)));

// cover picker on top of the sheet (inside the phone drawer too)
await openFromLibrary();
await js(`document.querySelector('.cp-cover').click()`);
check("A: cover picker opens above the sheet", !!(await waitFor(`document.querySelectorAll('.cover-picker-skull').length > 10 && +getComputedStyle(document.querySelector('app-cover-picker')).zIndex > +getComputedStyle(document.querySelector('.cp-root')).zIndex`, 5000)));
await sleep(500);
await shot("library-cover-picker");
const SKULL = "/theme/pins/vinyl-skull.webp";
await js(`document.querySelector('.cover-picker-skull img[src="${SKULL}"]').parentElement.click()`);
await js(`document.querySelector('.cover-picker-save').click()`);
check("A: picked cover shows in the sheet (sheet + drawer stay open)", !!(await waitFor(`!document.querySelector('app-cover-picker') && document.querySelector('.cp-cover img')?.getAttribute('src') === '${SKULL}' && ${MOBILE ? "document.querySelector('[app-library]').classList.contains('is-drawer-open')" : "true"}`, 4000)));
await js(`document.querySelector('#cpName').focus()`);
const nameA = `Crypt mix ${Date.now() % 10000}`;
await typeText(nameA);
await sleep(200);
await shot("library-sheet-filled");
await key("Enter", "Enter", 13);
const pageTitle = await waitFor(`!document.querySelector('.cp-root') && document.querySelector('.pl-page h1, .ytm-hero h1')?.textContent.trim()`, 8000);
check("A: Enter creates it and opens its page", pageTitle === nameA, pageTitle || "");
let mine = (await api("GET", "library/playlists")).playlists;
const plA = mine.find((p) => p.title === nameA);
check("A: saved on the server with the chosen cover", plA?.image === SKULL, plA?.image);
check("A: the library lists it at once", !!(await waitFor(`!!document.querySelector('[app-library] [data-lib-key="local-playlist:${plA?.id}"]')`, 3000)));
check("A: toast says it's ready", !!(await waitFor(`document.querySelector('body > .toast')?.textContent.includes(${JSON.stringify(nameA)})`, 3000)));
await sleep(400);
await shot("library-created");

// ---------------- C. Your Library page "New playlist" ----------------
await js(`document.querySelector('[app-library] .lib-open-page').click()`);
await waitFor(`document.querySelector('.lib-page-new')`, 5000);
await js(`document.querySelector('[app-library]').classList.contains('is-drawer-open') && document.querySelector('.m-lib-close')?.click()`);
await sleep(300);
await shot("library-page");
await js(`document.querySelector('.lib-page-new').click()`);
check("C: Your Library page opens the same sheet", !!(await waitFor(`${sheetOpen} && !document.querySelector('.cp-blend')`, 3000)));
await sleep(300);
await shot("library-page-sheet");
await js(`document.querySelector('.cp-cancel').click()`);
check("C: Cancel closes it", !!(await waitFor(`!document.querySelector('.cp-root')`, 3000)));

// ---------------- B. Song page "+" → Save to playlist → New playlist ----------------
const song = await js(`document.querySelector('.function .music')?.textContent.trim().slice(0, 40)`);
if (MOBILE) {
  await js(`document.querySelector('.function .music').click()`);
  await waitFor(`document.querySelector('.App__np-icon[aria-label="Save to a playlist"]')?.getBoundingClientRect().width > 0`, 5000);
  await sleep(600);
  await js(`document.querySelector('.App__np-icon[aria-label="Save to a playlist"]').click()`);
} else {
  await js(`document.querySelector('.App__now-size[data-size="full"]')?.click()`);
  await waitFor(`document.querySelector('.App__song-save')?.getBoundingClientRect().width > 0`, 5000);
  await sleep(600);
  await js(`document.querySelector('.App__song-save').click()`);
}
check("B: Save to playlist opens", !!(await waitFor(`!!document.querySelector('.ytm-picker .ytm-picker-create')`, 3000)), song);
await settle();
const pick = await js(`(() => { const r = document.querySelector('.ytm-picker').getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom, w: r.width, vw: innerWidth, vh: innerHeight, bg: getComputedStyle(document.querySelector('.ytm-picker')).backgroundImage.includes('gradient') }; })()`);
check("B: pop-over inside the screen, Marrow purple", pick.l >= 0 && pick.r <= pick.vw + 0.5 && pick.t >= 0 && pick.b <= pick.vh + 0.5 && pick.bg, JSON.stringify(pick));
if (MOBILE) check("B: phone = bottom sheet", Math.abs(pick.b - pick.vh) < 1 && Math.abs(pick.w - pick.vw) < 1);
await shot("song-picker");
await js(`document.querySelector('.ytm-picker-create').click()`);
check("B: New playlist → the same sheet, with the song", !!(await waitFor(`!document.querySelector('.ytm-picker') && ${sheetOpen} && document.querySelector('.cp-sub b')?.textContent.length > 0 && /Create and add/.test(document.querySelector('.cp-create').textContent) && !document.querySelector('.cp-blend')`, 3000)));
await sleep(350);
await lookChecks("B");
await shot("song-sheet");
const nameB = `Bones for later ${Date.now() % 10000}`;
await typeText(nameB);
await js(`document.querySelector('.cp-create').click()`);
check("B: closes, toast names the playlist", !!(await waitFor(`!document.querySelector('.cp-root') && document.querySelector('body > .toast')?.textContent.includes(${JSON.stringify(nameB)})`, 8000)));
await sleep(300);
await shot("song-added");
mine = (await api("GET", "library/playlists")).playlists;
const plB = mine.find((p) => p.title === nameB);
check("B: the song is in the new playlist", plB?.count === 1, `count ${plB?.count}`);
check("B: still on the song page", await js(MOBILE ? `document.querySelector('#youtubeBox').classList.contains('is-expanded')` : `document.querySelector('#youtubeBox').classList.contains('is-full')`));
check("B: the library lists it", !!(await waitFor(`!!document.querySelector('[app-library] [data-lib-key="local-playlist:${plB?.id}"]')`, 3000)));
// the picker now offers it with 1 song
await js(MOBILE ? `document.querySelector('.App__np-icon[aria-label="Save to a playlist"]').click()` : `document.querySelector('.App__song-save').click()`);
check("B: Save to playlist lists it with 1 song", !!(await waitFor(`[...document.querySelectorAll('.ytm-picker .App__settings-row')].some((b) => b.textContent.includes(${JSON.stringify(nameB)}) && b.querySelector('small')?.textContent.trim() === '1')`, 4000)));
await key("Escape", "Escape", 27);
check("B: Escape closes Save to playlist", !!(await waitFor(`!document.querySelector('.ytm-picker')`, 3000)));

const errors = page.logs.filter((l) => l.startsWith("EXC"));
check("no exceptions", !errors.length, errors.slice(0, 2).join(" | "));

// clean up the account's playlists
for (const p of (await api("GET", "library/playlists")).playlists || []) await api("DELETE", `library/playlists/${p.id}`);

const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} passed (${tag})`);
page.close();
browser.close();
process.exit(passed === results.length ? 0 : 1);
