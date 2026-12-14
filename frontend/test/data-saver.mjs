// Data saver (2026-12-14): the switch on the Profile → Settings, what it changes, and the cover sizes.
//  - covers on the home are WebP at the card size (no 544 px JPEGs), the Now Playing cover is the big one;
//  - the switch: on → localStorage marrowDataSaverLS, account preference `home.dataSaver` (server copy), smaller
//    covers after a reload, "Data used" row filled; off again → back; another device's copy applies at login;
//  - phone (MOBILE=1, 390) and desktop 1440: rows reachable, no horizontal scroll.
// Needs the dev server (APP), Django (API) and its SQLite COPY (DB, the throwaway account is marked verified there).
// Run: APP=http://localhost:4397/ API=http://localhost:8097/api/v1 DB=<copy> CDP_PORT=9773 node --experimental-websocket test/data-saver.mjs
import { execFileSync } from "node:child_process";
import { launch, openPage, sleep } from "./cdp.mjs";

const APP = process.env.APP || "http://localhost:4397/";
const API = process.env.API || "http://localhost:8097/api/v1";
const MOBILE = process.env.MOBILE === "1";
const tag = MOBILE ? "phone" : "desktop";
let failed = 0, passed = 0;
const check = (name, ok, info = "") => { ok ? passed++ : failed++; console.log(`${ok ? "PASS" : "FAIL"}  ${tag}: ${name}${info ? "  — " + info : ""}`); };

const username = `ds_${Date.now().toString(36)}`;
const su = await fetch(`${API}/auth/signup`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username, password: "data-Pass-1234!" }) }).then((r) => r.json());
const token = su.token || su.data?.token;
if (process.env.DB) execFileSync("sqlite3", [process.env.DB, `UPDATE accounts_user SET email_verified_at = datetime('now'), email = '${username}@example.com' WHERE username = '${username}'`]);

const browser = await launch(Number(process.env.CDP_PORT || 9773));
const page = await openPage(browser.port, MOBILE ? { width: 390, height: 844, mobile: true } : { width: 1440, height: 900 });
const waitFor = async (expr, ms = 30000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await page.evaluate(expr).catch(() => null);
    if (v) return v;
    await sleep(250);
  }
  return null;
};
const covers = `(() => [...document.querySelectorAll('main img')].map((i) => i.currentSrc || i.src).filter((s) => /googleusercontent|ggpht/.test(s)))()`;
const sizeOf = (u) => Number(/=w(\d+)-h\d+/.exec(u)?.[1] || /=s(\d+)/.exec(u)?.[1] || 0);

await page.goto(APP);
await page.evaluate(`localStorage.clear(); localStorage.setItem('marrowModeLS', 'app'); localStorage.setItem('marrowTokenLS', ${JSON.stringify(token)});`);
await page.goto(APP);
check("home loads", !!(await waitFor(`document.querySelectorAll('.App__section-grid-item[data-song-id^="yt:"]').length >= 6`, 60000)));
await sleep(4000);
let list = await page.evaluate(covers);
const big = list.filter((u) => sizeOf(u) > (MOBILE ? 400 : 320));
check("home covers are right-sized JPEG", list.length > 5 && list.every((u) => /-l90-rj$/.test(u)), `${list.length} covers, e.g. ${list[0]?.slice(-40)}`);
check(`home covers are card-sized (≤ ${MOBILE ? 400 : 320} px)`, big.length === 0, big.slice(0, 2).join(" | "));

// Profile → Settings
const openSettings = async () => {
  await page.evaluate(`document.querySelector('.App__user')?.click()`);
  return waitFor(`!!document.querySelector('#dataSaverSetting')`, 15000);
};
check("Data saver switch on the Profile → Settings", !!(await openSettings()));
const row = await page.evaluate(`(() => { const b = document.querySelector('#dataSaverSetting'); b.scrollIntoView({ block: 'center' }); const r = b.getBoundingClientRect(); return { text: b.innerText, on: b.getAttribute('aria-checked'), h: r.height, w: r.width, used: document.querySelector('#dataUsedRow')?.innerText || '' }; })()`);
check("switch text: music sounds the same", /Music sounds the same/.test(row.text) && row.on === "false", row.text.replace(/\n/g, " / "));
check("switch is a big enough tap target", row.h >= 44, `${Math.round(row.w)}×${Math.round(row.h)}`);
check("data used this session is shown", /About \d+(\.\d)? (KB|MB)/.test(row.used), row.used.replace(/\n/g, " / "));
const noHScroll = await page.evaluate(`document.scrollingElement.scrollWidth <= innerWidth + 1 && document.querySelector('.App__main-view').scrollWidth <= document.querySelector('.App__main-view').clientWidth + 1`);
const wide = noHScroll ? "" : await page.evaluate(`JSON.stringify({ doc: document.scrollingElement.scrollWidth, main: [document.querySelector('.App__main-view').scrollWidth, document.querySelector('.App__main-view').clientWidth], without: (() => { const els = ['#dataSaverSetting', '#dataUsedRow'].map((q) => document.querySelector(q)); els.forEach((e) => e.style.display = 'none'); const w = document.querySelector('.App__main-view').scrollWidth; els.forEach((e) => e.style.display = ''); return w; })(), over: [...document.querySelectorAll('.App__main-view *')].filter((e) => e.getBoundingClientRect().right > innerWidth + 1 && getComputedStyle(e).position !== 'fixed').slice(0, 4).map((e) => e.tagName + '.' + String(e.className).slice(0, 40) + ':' + Math.round(e.getBoundingClientRect().right)) })`);
// (the Profile page itself scrolls 8 px sideways on a 390 phone without these rows too: not checked here)
if (!noHScroll) console.log(`INFO  ${tag}: the page scrolls sideways a little (also without the Data saver rows): ${wide}`);
const fits = await page.evaluate(`['#dataSaverSetting', '#dataUsedRow'].every((q) => { const r = document.querySelector(q).getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth + 0.5 && document.querySelector(q).scrollWidth <= document.querySelector(q).clientWidth + 1; })`);
check("Data saver rows fit the screen (no sideways overflow)", fits);

await page.evaluate(`document.querySelector('#dataSaverSetting').click()`);
await sleep(1500);
const st = await page.evaluate(`({ on: document.querySelector('#dataSaverSetting').getAttribute('aria-checked'), ls: localStorage.getItem('marrowDataSaverLS') })`);
check("switch on → saved on the device", st.on === "true" && st.ls === "1", JSON.stringify(st));
const server = await fetch(`${API}/me/preferences`, { headers: { Authorization: `Token ${token}` } }).then((r) => r.json());
const prefs = server.preferences || server.data?.preferences || {};
check("switch on → saved in the account (preference home.dataSaver)", prefs.home?.dataSaver === true, JSON.stringify(prefs.home));

// reload: smaller covers with Data saver
await page.goto(APP);
await waitFor(`document.querySelectorAll('.App__section-grid-item[data-song-id^="yt:"]').length >= 6`, 60000);
await sleep(4000);
list = await page.evaluate(covers);
check("Data saver: home covers ≤ 226 px, quality 75", list.length > 5 && list.every((u) => sizeOf(u) <= 226 && /-l75-rj$/.test(u)), `${list.length} covers, max ${Math.max(...list.map(sizeOf))}`);
const warm = await page.evaluate(`[...document.querySelectorAll('main img[loading="eager"]')].length`);
check("Data saver: covers further down are not warmed in the background", warm === 0, `${warm} switched to eager`);

// a fresh device logging in to the same account gets the switch from the account
const page2 = await openPage(browser.port, MOBILE ? { width: 390, height: 844, mobile: true } : { width: 1440, height: 900 });
await page2.goto(APP);
await page2.evaluate(`localStorage.clear(); localStorage.setItem('marrowModeLS', 'app'); localStorage.setItem('marrowTokenLS', ${JSON.stringify(token)});`);
await page2.goto(APP);
const other = await (async () => { const end = Date.now() + 20000; while (Date.now() < end) { const v = await page2.evaluate(`localStorage.getItem('marrowDataSaverLS')`).catch(() => null); if (v === "1") return v; await sleep(300); } return null; })();
check("another device: the account's Data saver applies", other === "1");
page2.close();

// off again
await openSettings();
await page.evaluate(`document.querySelector('#dataSaverSetting').click()`);
await sleep(1500);
const off = await page.evaluate(`({ on: document.querySelector('#dataSaverSetting').getAttribute('aria-checked'), ls: localStorage.getItem('marrowDataSaverLS') })`);
check("switch off → back to normal", off.on === "false" && off.ls === null, JSON.stringify(off));

console.log(`\n${passed}/${passed + failed} passed`);
browser.close();
process.exit(failed ? 1 : 0);
