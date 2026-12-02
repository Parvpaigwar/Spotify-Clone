// App icon picker (browse/app-icon-picker.component.ts, core/app-icons.ts) on the website, desktop + phone, with a
// THROWAWAY logged-in account per run (e2e_icon_*; the old version shared the guest's preferences, so a leftover
// "pink" broke the next run). appIcon is reset on the server before the checks start.
//  1. Profile → Settings → "App icon" row opens a grid of 6 icons + "Your picture" (default ticked + "Current").
//  2. Tapping a tile only SELECTS it: the tab icon doesn't change and Save is enabled; closing the grid drops it.
//  3. Save → tab icon (<link rel=icon> + apple-touch-icon) = pink, marrowAppIconLS + preference appIcon saved,
//     survives a reload (applied at startup, before the Profile page opens).
//  4. "Your picture": opens the cover picker in icon mode (rounded-square preview, no skull grid) → upload a picture
//     (made on a canvas) → Save in the picker selects it (nothing uploaded yet) → Apply icon uploads it
//     (POST me/app-icon; without Cloudinary keys the server keeps the data URL) → tab icon = the uploaded picture,
//     appIcon = "custom", survives a reload → "Remove your picture" → back to the default tab icons, appIconCustom gone.
//  5. Purple bones restores the original favicons.
// The Android launcher switch / pinned shortcut need a phone: not covered here.
// Run: APP=http://localhost:4390/ API=http://localhost:8098/api/v1 node --experimental-websocket test/app-icon.mjs
import { mkdirSync, writeFileSync } from "node:fs";
import { launch, openPage, sleep } from "./cdp.mjs";

const APP = process.env.APP || "http://localhost:4280/";
const API = process.env.API || "http://localhost:8000/api/v1";
const OUT = new URL("./out/app-icon/", import.meta.url);
mkdirSync(OUT, { recursive: true });

const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + String(detail).slice(0, 160) : ""}`);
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
const api = async (path, token, method = "GET", body) => {
  const r = await fetch(`${API}/${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Token ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};
const shot = async (p, name) => writeFileSync(new URL(name, OUT), Buffer.from(await p.screenshot(), "base64"));
const icons = `JSON.stringify(Array.from(document.querySelectorAll('link[rel="icon"], link[rel="apple-touch-icon"]')).map((l) => l.getAttribute('href')))`;
const ticked = `[...document.querySelectorAll('#appIconGrid .ai-tile[aria-checked="true"]')].map((b) => b.dataset.icon).join(',')`;
const current = `[...document.querySelectorAll('#appIconGrid .ai-tile')].filter((b) => b.querySelector('.ai-current')).map((b) => b.dataset.icon).join(',')`;
const saveDisabled = `document.querySelector('#appIconSave')?.disabled`;
const openGrid = async (p) => {
  await p.evaluate(`document.querySelector('.App__user').click()`);
  await waitFor(p, `!!document.querySelector('#appIconRow')`);
  await p.evaluate(`document.querySelector('#appIconRow').scrollIntoView({ block: 'center' })`);
  if (!(await p.evaluate(`!!document.querySelector('#appIconGrid')`))) await p.evaluate(`document.querySelector('#appIconRow').click()`);
  return waitFor(p, `document.querySelectorAll('#appIconGrid .ai-tile').length`);
};
const clickSave = (p) => p.evaluate(`document.querySelector('#appIconSave').click()`);
// a 700×500 picture drawn on a canvas, handed to the picker's file input like a real upload
const uploadPicture = `(async () => {
  const c = document.createElement('canvas'); c.width = 700; c.height = 500;
  const g = c.getContext('2d'); g.fillStyle = '#c0392b'; g.fillRect(0, 0, 700, 500); g.fillStyle = '#f1c40f'; g.beginPath(); g.arc(350, 250, 180, 0, 7); g.fill();
  const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
  const input = document.querySelector('app-cover-picker input[type=file]');
  const dt = new DataTransfer(); dt.items.add(new File([blob], 'me.png', { type: 'image/png' }));
  input.files = dt.files; input.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
})()`;

async function run(mobile, port) {
  const tag = mobile ? "phone" : "desktop";
  console.log(`\n== ${tag} ==`);
  const user = `e2e_icon_${Date.now().toString(36)}${mobile ? "p" : "d"}`;
  const su = await api("auth/signup", null, "POST", { username: user, password: "bones-and-vinyl-42" });
  const token = su.body.token;
  check(`${tag}: throwaway account`, !!token, su.status);
  // reset: no leftover choice / picture on the account
  await api("me/preferences", token, "PATCH", { appIcon: "default" });
  await api("me/app-icon", token, "POST", { image: null });
  const guest = await api("me/app-icon", null, "POST", { image: null });
  check(`${tag}: guest can't upload an icon picture`, guest.status === 403 || guest.status === 401, guest.status);

  const browser = await launch(port);
  const page = await openPage(browser.port, mobile ? { width: 393, height: 852, mobile: true } : { width: 1440, height: 900 });
  try {
    await page.goto(APP);
    await sleep(800);
    await page.evaluate(`localStorage.clear(); localStorage.setItem('marrowModeLS', 'web'); localStorage.setItem('marrowTokenLS', ${JSON.stringify(token)})`);
    await page.goto(APP);
    await waitFor(page, `!!document.querySelector('.App__user')`);
    const original = JSON.parse(await page.evaluate(icons));
    check(`${tag}: original tab icons`, original.length >= 2 && original.every((h) => h.startsWith("/icons/nocturne-")), original.join(" "));

    const count = await openGrid(page);
    check(`${tag}: grid shows 6 icons + Your picture`, count === 7, String(count));
    check(`${tag}: default ticked + current`, (await page.evaluate(ticked)) === "default" && (await page.evaluate(current)) === "default", await page.evaluate(ticked));
    check(`${tag}: Save disabled while nothing changed`, (await page.evaluate(saveDisabled)) === true);
    const row = await page.evaluate(`document.querySelector('#appIconRow').textContent.replace(/\\s+/g, ' ').trim()`);
    check(`${tag}: row says App icon / browser tab`, /App icon/.test(row) && /browser tab/.test(row), row);
    const imgs = await page.evaluate(`Promise.all([...document.querySelectorAll('#appIconGrid .ai-tile:not(.ai-tile--custom) img')].map((i) => i.decode().then(() => i.naturalWidth).catch(() => 0)))`);
    check(`${tag}: every icon image loads`, imgs.length === 6 && imgs.every((w) => w > 0), JSON.stringify(imgs));
    await shot(page, `${tag}-grid.png`);

    // select only: nothing changes until Save
    await page.evaluate(`document.querySelector('#appIconGrid .ai-tile[data-icon="pink"]').click()`);
    await sleep(300);
    check(`${tag}: tap selects pink (tick), default stays Current`, (await page.evaluate(ticked)) === "pink" && (await page.evaluate(current)) === "default");
    check(`${tag}: tab icon unchanged before Save`, JSON.stringify(JSON.parse(await page.evaluate(icons))) === JSON.stringify(original));
    check(`${tag}: Save enabled`, (await page.evaluate(saveDisabled)) === false);
    // closing the grid drops the selection
    await page.evaluate(`document.querySelector('#appIconRow').click()`);
    await sleep(200);
    await page.evaluate(`document.querySelector('#appIconRow').click()`);
    await waitFor(page, `!!document.querySelector('#appIconGrid')`);
    check(`${tag}: reopening drops the unsaved pick`, (await page.evaluate(ticked)) === "default");

    await page.evaluate(`document.querySelector('#appIconGrid .ai-tile[data-icon="pink"]').click()`);
    await sleep(100);
    await clickSave(page);
    await sleep(400);
    const pink = JSON.parse(await page.evaluate(icons));
    check(`${tag}: Save → tab icon pink`, pink.every((h) => /^\/icons\/app\/pink-(64|192)\.png$/.test(h)), pink.join(" "));
    check(`${tag}: pink ticked + Current, Save disabled`, (await page.evaluate(ticked)) === "pink" && (await page.evaluate(current)) === "pink" && (await page.evaluate(saveDisabled)) === true);
    check(`${tag}: saved locally`, (await page.evaluate(`localStorage.getItem('marrowAppIconLS')`)) === "pink");
    const onServer = async () => (await api("me/preferences", token)).body.preferences || {};
    let prefs = {};
    for (let i = 0; i < 12 && prefs.appIcon !== "pink"; i++) (await sleep(250), (prefs = await onServer()));
    check(`${tag}: saved on the account`, prefs.appIcon === "pink", JSON.stringify(prefs.appIcon));
    await shot(page, `${tag}-pink.png`);

    await page.goto(APP);
    await waitFor(page, `!!document.querySelector('.App__user')`);
    await sleep(500);
    const after = JSON.parse(await page.evaluate(icons));
    check(`${tag}: pink tab icon after reload (before opening Profile)`, after.every((h) => h.includes("/icons/app/pink-")), after.join(" "));

    // ---- Your picture ----
    await openGrid(page);
    check(`${tag}: pink still Current after reload`, (await page.evaluate(current)) === "pink");
    await page.evaluate(`document.querySelector('#appIconGrid .ai-tile[data-icon="custom"]').click()`);
    check(`${tag}: Your picture opens the picker in icon mode`, !!(await waitFor(page, `document.querySelector('app-cover-picker.is-icon .cp-icon-mask')`)));
    check(`${tag}: icon mode has no skull grid`, (await page.evaluate(`document.querySelectorAll('app-cover-picker .cover-picker-skull').length`)) === 0);
    await page.evaluate(uploadPicture);
    const draft = await waitFor(page, `document.querySelector('app-cover-picker .cp-icon-mask img')?.getAttribute('src')`);
    check(`${tag}: picture previewed in the rounded mask`, /^data:image\/jpeg;base64,/.test(draft || ""));
    const dims = await page.evaluate(`(() => { const i = new Image(); i.src = document.querySelector('app-cover-picker .cp-icon-mask img').src; return i.decode().then(() => i.naturalWidth + 'x' + i.naturalHeight); })()`);
    check(`${tag}: cropped to 512×512`, dims === "512x512", dims);
    await shot(page, `${tag}-picker.png`);
    await page.evaluate(`document.querySelector('app-cover-picker .cover-picker-save').click()`);
    await sleep(300);
    check(`${tag}: picker closed, Your picture selected`, (await page.evaluate(`!document.querySelector('app-cover-picker')`)) && (await page.evaluate(ticked)) === "custom");
    check(`${tag}: nothing uploaded before Apply`, !(await onServer()).appIconCustom);
    check(`${tag}: tab icon still pink before Apply`, JSON.parse(await page.evaluate(icons)).every((h) => h.includes("/icons/app/pink-")));
    await clickSave(page);
    const uploaded = await waitFor(page, `(() => { const h = document.querySelector('link[rel="icon"]').getAttribute('href'); return h.startsWith('data:') || h.startsWith('https://') ? h : null; })()`);
    prefs = await onServer();
    check(`${tag}: uploaded (POST me/app-icon)`, typeof prefs.appIconCustom === "string" && prefs.appIconCustom.length > 100, (prefs.appIconCustom || "").slice(0, 40));
    check(`${tag}: tab icon = the uploaded picture`, !!uploaded && uploaded === prefs.appIconCustom && JSON.parse(await page.evaluate(icons)).every((h) => h === uploaded));
    for (let i = 0; i < 12 && prefs.appIcon !== "custom"; i++) (await sleep(250), (prefs = await onServer()));
    check(`${tag}: appIcon = custom on the account`, prefs.appIcon === "custom", prefs.appIcon);
    check(`${tag}: Your picture is Current`, (await page.evaluate(current)) === "custom", await page.evaluate(current));
    await shot(page, `${tag}-custom.png`);

    await page.goto(APP);
    await waitFor(page, `!!document.querySelector('.App__user')`);
    await sleep(600);
    const reloaded = JSON.parse(await page.evaluate(icons));
    check(`${tag}: uploaded tab icon after reload`, reloaded.every((h) => h === prefs.appIconCustom), reloaded.map((h) => h.slice(0, 30)).join(" "));

    await openGrid(page);
    check(`${tag}: Remove button shown`, (await page.evaluate(`!!document.querySelector('#appIconRemovePicture')`)));
    await page.evaluate(`document.querySelector('#appIconRemovePicture').click()`);
    const restored = await waitFor(page, `(() => { const l = ${icons}; return JSON.parse(l).every((h) => h.startsWith('/icons/nocturne-')) ? l : null; })()`);
    check(`${tag}: remove → original tab icons`, !!restored && restored === JSON.stringify(original), restored);
    prefs = await onServer();
    check(`${tag}: picture gone from the account, appIcon default`, !prefs.appIconCustom && prefs.appIcon === "default", JSON.stringify({ c: !!prefs.appIconCustom, a: prefs.appIcon }));
    check(`${tag}: local custom keys cleared`, (await page.evaluate(`localStorage.getItem('marrowAppIconLS') === null && localStorage.getItem('marrowAppIconCustomLS') === null`)) === true);
    check(`${tag}: Your picture tile is empty again`, (await page.evaluate(`!!document.querySelector('#appIconGrid .ai-tile--custom .ai-plus')`)) === true);

    // pink, then Purple bones restores the original files
    await page.evaluate(`document.querySelector('#appIconGrid .ai-tile[data-icon="pink"]').click()`);
    await clickSave(page);
    await sleep(300);
    await page.evaluate(`document.querySelector('#appIconGrid .ai-tile[data-icon="default"]').click()`);
    await clickSave(page);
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

const P = Number(process.env.CDP_PORT || 9471);
await run(false, P);
await run(true, P + 1);
const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);
