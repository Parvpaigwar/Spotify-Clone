// App icon picker (browse/app-icon-picker.component.ts, core/app-icons.ts) on the website, desktop + phone:
// Profile → Settings → "App icon" row opens a grid of the 6 icons (default ticked) → picking one changes the tab
// icon (<link rel=icon> + apple-touch-icon), saves marrowAppIconLS + preference appIcon, survives a reload (applied
// at startup, before the Profile page opens) → picking "Purple bones" again restores the original favicons.
// The Android launcher switch (MarrowIcon plugin) needs a phone: not covered here.
// Run: APP=http://localhost:4280/ node --experimental-websocket test/app-icon.mjs
// (needs a dev server + Django that allows guests, or a logged-in session; nothing is written to the account
//  unless logged in)
import { mkdirSync, writeFileSync } from "node:fs";
import { launch, openPage, sleep } from "./cdp.mjs";

const APP = process.env.APP || "http://localhost:4280/";
const OUT = new URL("./out/app-icon/", import.meta.url);
mkdirSync(OUT, { recursive: true });

const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`);
};
const waitFor = async (p, expr, ms = 15000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await p.evaluate(expr).catch(() => null);
    if (v) return v;
    await sleep(250);
  }
  return null;
};
const shot = async (p, name) => writeFileSync(new URL(name, OUT), Buffer.from(await p.screenshot(), "base64"));
const icons = `JSON.stringify(Array.from(document.querySelectorAll('link[rel="icon"], link[rel="apple-touch-icon"]')).map((l) => l.getAttribute('href')))`;
const ticked = `[...document.querySelectorAll('#appIconGrid .ai-tile[aria-checked="true"]')].map((b) => b.dataset.icon).join(',')`;
const openGrid = async (p) => {
  await p.evaluate(`document.querySelector('.App__user').click()`);
  await waitFor(p, `document.querySelector('#appIconRow')`);
  await p.evaluate(`document.querySelector('#appIconRow').scrollIntoView({ block: 'center' })`);
  if (!(await p.evaluate(`!!document.querySelector('#appIconGrid')`))) await p.evaluate(`document.querySelector('#appIconRow').click()`);
  return waitFor(p, `document.querySelectorAll('#appIconGrid .ai-tile').length`);
};

async function run(mobile, port) {
  const tag = mobile ? "phone" : "desktop";
  console.log(`\n== ${tag} ==`);
  const browser = await launch(port);
  const page = await openPage(browser.port, mobile ? { width: 393, height: 852, mobile: true } : { width: 1440, height: 900 });
  try {
    await page.goto(APP);
    await sleep(800);
    await page.evaluate(`localStorage.clear(); localStorage.setItem('marrowModeLS', 'web')`);
    await page.goto(APP);
    await waitFor(page, `document.querySelector('.App__user')`);
    const original = JSON.parse(await page.evaluate(icons));
    check(`${tag}: original tab icons`, original.length >= 2 && original.every((h) => h.startsWith("/icons/nocturne-")), original.join(" "));

    const count = await openGrid(page);
    check(`${tag}: grid shows 6 icons`, count === 6, String(count));
    check(`${tag}: default ticked`, (await page.evaluate(ticked)) === "default", await page.evaluate(ticked));
    const row = await page.evaluate(`document.querySelector('#appIconRow').textContent.replace(/\\s+/g, ' ').trim()`);
    check(`${tag}: row says App icon / browser tab`, /App icon/.test(row) && /browser tab/.test(row), row);
    const imgs = await page.evaluate(`Promise.all([...document.querySelectorAll('#appIconGrid img')].map((i) => i.decode().then(() => i.naturalWidth).catch(() => 0)))`);
    check(`${tag}: every icon image loads`, imgs.every((w) => w > 0), JSON.stringify(imgs));
    const note = await page.evaluate(`document.querySelector('#appIconNote')?.textContent.trim()`);
    check(`${tag}: web note`, /browser tab/.test(note || ""), note);
    await shot(page, `${tag}-grid.png`);

    await page.evaluate(`document.querySelector('#appIconGrid .ai-tile[data-icon="pink"]').click()`);
    await sleep(300);
    const pink = JSON.parse(await page.evaluate(icons));
    check(`${tag}: tab icon → pink`, pink.every((h) => /^\/icons\/app\/pink-(64|192)\.png$/.test(h)), pink.join(" "));
    check(`${tag}: pink ticked`, (await page.evaluate(ticked)) === "pink");
    check(`${tag}: saved locally`, (await page.evaluate(`localStorage.getItem('marrowAppIconLS')`)) === "pink");
    check(`${tag}: saved as preference`, (await page.evaluate(`JSON.parse(localStorage.getItem('marrowPrefsLS') || '{}').appIcon`)) === "pink");
    const status = await page.evaluate(`fetch('/icons/app/pink-64.png').then((r) => r.status + ' ' + r.headers.get('content-type'))`);
    check(`${tag}: favicon file is served`, /^200 image\/png/.test(status), status);
    const tile = await page.evaluate(`getComputedStyle(document.querySelector('#appIconGrid .ai-tile.is-active .ai-img')).boxShadow`);
    check(`${tag}: ticked tile has the ring`, /rgb\(30, 215, 96\)/.test(tile), tile);
    await shot(page, `${tag}-pink.png`);

    await page.goto(APP);
    await waitFor(page, `document.querySelector('.App__user')`);
    await sleep(500);
    const after = JSON.parse(await page.evaluate(icons));
    check(`${tag}: pink tab icon after reload (before opening Profile)`, after.every((h) => h.includes("/icons/app/pink-")), after.join(" "));

    await openGrid(page);
    check(`${tag}: pink still ticked after reload`, (await page.evaluate(ticked)) === "pink");
    await page.evaluate(`document.querySelector('#appIconGrid .ai-tile[data-icon="default"]').click()`);
    await sleep(300);
    const back = JSON.parse(await page.evaluate(icons));
    check(`${tag}: default restores the original tab icons`, JSON.stringify(back) === JSON.stringify(original), back.join(" "));
    check(`${tag}: local choice cleared`, (await page.evaluate(`localStorage.getItem('marrowAppIconLS')`)) === null);
  } catch (e) {
    check(`${tag}: no crash`, false, e.message);
  } finally {
    page.close();
    browser.close();
  }
}

const P = 9471;
await run(false, P);
await run(true, P + 1);
const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);
