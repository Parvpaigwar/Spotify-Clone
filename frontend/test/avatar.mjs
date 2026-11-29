// Profile pictures (ui/avatar.component.ts, browse/profile-picture.component.ts, backend POST auth/avatar) end to
// end in Chrome, desktop (1440×900) and phone (393×852), Web and App mode:
// guest/logged out → picker stores the choice in localStorage only (marrowAvatarLS) with the "Log in" hint;
// sign up "e2e_avatar_<time>" → initial; pick a skull → top bar + gear menu show it, saved on the account,
// persists after reload; upload a generated PNG → photo shown + persists; Remove → initial back.
// Screenshots into test/out/avatar/. Needs the dev server (APP, default :4280) and Django on :8000.
// Run: APP=http://localhost:4304/ node --experimental-websocket test/avatar.mjs
// Remove the users afterwards: backend/venv/bin/python backend/manage.py shell -c
//   "from accounts.models import User; User.objects.filter(username__startswith='e2e_avatar_').delete()"
import { mkdirSync, writeFileSync } from "node:fs";
import { launch, openPage, sleep } from "./cdp.mjs";

const APP = process.env.APP || "http://localhost:4280/";
const API = "http://localhost:8000/api/v1";
const OUT = new URL("./out/avatar/", import.meta.url);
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
const typeInto = (p, sel, value) =>
  p.evaluate(`(() => { const i = document.querySelector(${JSON.stringify(sel)}); i.value = ${JSON.stringify(value)}; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
const shot = async (p, name) => writeFileSync(new URL(name, OUT), Buffer.from(await p.screenshot(), "base64"));
const short = (s) => (s || "").slice(0, 48);
const topSrc = `document.querySelector('.App__user .mw-avatar-pic img')?.getAttribute('src') || null`;
const topText = `document.querySelector('.App__user .App__figure')?.textContent.trim()`;
const openSettings = (p) => p.evaluate(`document.querySelector('.App__user').click()`).then(() => waitFor(p, `document.querySelector('#changeAvatar')`));
const openPicker = async (p) => {
  // the settings page can re-render right after a login (per-user data reloads): retry the click
  for (let i = 0; i < 4; i++) {
    await waitFor(p, `document.querySelector('#changeAvatar:not([disabled])')`);
    await p.evaluate(`document.querySelector('#changeAvatar')?.click()`);
    if (await waitFor(p, `document.querySelector('body > app-cover-picker.is-avatar .cover-picker-grid')`, 4000)) break;
  }
  await sleep(500); // lazy grid images
};
const pickSkull = async (p, src) => {
  await p.evaluate(`document.querySelector('.cover-picker-skull img[src="${src}"]').parentElement.click()`);
  await p.evaluate(`document.querySelector('.cover-picker-save').click()`);
  await waitFor(p, `!document.querySelector('app-cover-picker')`);
  await sleep(400);
};
const uploadPng = (p) =>
  p.evaluate(`(async () => {
    const c = document.createElement('canvas'); c.width = 800; c.height = 600;
    const x = c.getContext('2d');
    const g = x.createLinearGradient(0, 0, 800, 600); g.addColorStop(0, '#20c997'); g.addColorStop(1, '#6f42c1');
    x.fillStyle = g; x.fillRect(0, 0, 800, 600);
    x.fillStyle = '#fff'; x.beginPath(); x.arc(400, 300, 150, 0, Math.PI * 2); x.fill();
    x.fillStyle = '#222'; x.font = 'bold 90px sans-serif'; x.fillText('ME', 330, 330);
    const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
    const dt = new DataTransfer(); dt.items.add(new File([blob], 'me.png', { type: 'image/png' }));
    const input = document.querySelector('.cover-picker-upload input');
    input.files = dt.files; input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);

const SKULL_A = "/theme/pins/vinyl-skull.webp";
const SKULL_B = "/theme/boombox.png";
const users = [];

async function run(mobile, mode, port) {
  const tag = `${mobile ? "phone" : "desktop"}-${mode}`;
  console.log(`\n== ${tag} ==`);
  const browser = await launch(port);
  const page = await openPage(browser.port, mobile ? { width: 393, height: 852, mobile: true } : { width: 1440, height: 900 });
  try {
    await page.goto(APP);
    await sleep(800);
    await page.evaluate(`localStorage.clear(); localStorage.setItem('marrowModeLS', '${mode}')`);
    await page.goto(APP);
    await waitFor(page, `document.querySelector('.App__user .App__figure')`);

    // 1. logged out / guest: local only
    check(`${tag}: logged out shows the initial`, (await page.evaluate(topText)) === "P" && !(await page.evaluate(topSrc)));
    await openSettings(page);
    await openPicker(page);
    const head = await page.evaluate(`[document.querySelector('#coverPickerTitle').textContent.trim(), document.querySelector('.cover-picker-hint')?.textContent.trim() || '', getComputedStyle(document.querySelector('.cover-picker-preview')).borderRadius]`);
    check(`${tag}: picker titled for profile pictures`, head[0] === "Choose your profile picture", head[0]);
    check(`${tag}: guest hint "Log in to keep it on every device"`, /Log in to keep it on every device/.test(head[1]), head[1]);
    check(`${tag}: round preview`, head[2] === "50%", head[2]);
    check(`${tag}: no Remove while none is set`, !(await page.evaluate(`!!document.querySelector('.cover-picker-remove')`)));
    await shot(page, `${tag}-picker-guest.png`);
    await pickSkull(page, SKULL_A);
    check(`${tag}: guest pick → top bar shows the skull`, (await page.evaluate(topSrc)) === SKULL_A);
    check(`${tag}: guest pick stored locally only`, (await page.evaluate(`localStorage.getItem('marrowAvatarLS')`)) === SKULL_A);
    await page.goto(APP);
    check(`${tag}: guest pick persists after reload`, (await waitFor(page, topSrc)) === SKULL_A);
    // the shared guest account never got it
    const guestMe = await fetch(`${API}/auth/avatar`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ avatar: SKULL_A }) });
    check(`${tag}: server refuses guests`, [401, 403].includes(guestMe.status), String(guestMe.status));

    // 2. sign up → the account's own picture (none yet → initial)
    const user = `e2e_avatar_${Date.now().toString(36)}${mobile ? "m" : "d"}`;
    users.push(user);
    await openSettings(page);
    await page.evaluate(`[...document.querySelectorAll('.ytm-modes--page button')].find(b => b.textContent.trim().startsWith('Sign up'))?.click()`);
    await sleep(200);
    await typeInto(page, ".ytm-auth input[name=username]", user);
    await typeInto(page, ".ytm-auth input[name=password]", "bones-and-beats-42");
    await page.evaluate(`document.querySelector('.ytm-auth button[type=submit]').click()`);
    check(`${tag}: sign up`, !!(await waitFor(page, `!!localStorage.getItem('marrowTokenLS') && /Logged in as\\s*${user}/.test(document.body.innerText)`, 30000)), user);
    const token = await page.evaluate(`localStorage.getItem('marrowTokenLS')`);
    const me = async () => (await (await fetch(`${API}/auth/me`, { headers: { Authorization: `Token ${token}` } })).json()).user;
    check(`${tag}: new account shows its initial`, (await waitFor(page, `${topText} === 'E'`)) === true, await page.evaluate(topText));

    // 3. skull → top bar, gear menu, server, reload
    await openPicker(page);
    check(`${tag}: logged in: no local-only hint`, !(await page.evaluate(`!!document.querySelector('.cover-picker-hint')`)));
    await pickSkull(page, SKULL_B);
    check(`${tag}: skull saved on the account`, (await me()).avatar === SKULL_B);
    check(`${tag}: top bar shows the skull`, (await page.evaluate(topSrc)) === SKULL_B);
    check(`${tag}: skull sits on the dark skull gradient`, await page.evaluate(`document.querySelector('.App__user .mw-avatar-pic').classList.contains('cover--skull')`));
    check(`${tag}: gear menu header shows it`, (await page.evaluate(`document.querySelector('.mw-menu-profile .mw-avatar-pic img')?.getAttribute('src')`)) === SKULL_B);
    await page.goto(APP);
    check(`${tag}: skull persists after reload`, (await waitFor(page, `(${topSrc}) === '${SKULL_B}'`)) === true);
    await shot(page, `${tag}-topbar-skull.png`);
    await page.evaluate(`document.querySelector('#settingsButton').click()`);
    await sleep(300);
    await shot(page, `${tag}-gear-menu.png`);
    await page.evaluate(`document.querySelector('#settingsButton').click()`);

    // 4. upload a PNG → JPEG data URL photo, persists
    await openSettings(page);
    await openPicker(page);
    check(`${tag}: Remove offered once one is set`, await page.evaluate(`!!document.querySelector('.cover-picker-remove')`));
    await uploadPng(page);
    const preview = await waitFor(page, `(() => { const s = document.querySelector('.cover-picker-preview img').getAttribute('src'); return s.startsWith('data:image/jpeg') && s; })()`);
    check(`${tag}: upload → JPEG preview`, !!preview, `${Math.round((preview?.length || 0) / 1024)} KB`);
    await shot(page, `${tag}-picker-upload.png`);
    await page.evaluate(`document.querySelector('.cover-picker-save').click()`);
    await waitFor(page, `!document.querySelector('app-cover-picker')`);
    await sleep(500);
    check(`${tag}: photo saved on the account`, (await me()).avatar === preview, short((await me()).avatar));
    check(`${tag}: top bar shows the photo (round, cover)`, await page.evaluate(`(() => { const i = document.querySelector('.App__user .mw-avatar-pic img'); return !!i && i.getAttribute('src').startsWith('data:image/jpeg') && getComputedStyle(i).objectFit === 'cover' && getComputedStyle(document.querySelector('.App__user .App__figure')).borderRadius === '50%'; })()`));
    await page.evaluate(`document.querySelector('#profilePicture').scrollIntoView({ block: 'center' })`);
    await sleep(400);
    await shot(page, `${tag}-settings-photo.png`);
    await page.goto(APP);
    check(`${tag}: photo persists after reload (no flash of the local picture)`, (await waitFor(page, `(() => { const s = ${topSrc}; if (s && s !== ${JSON.stringify(preview)}) return 'wrong:' + s.slice(0, 30); return s; })()`)) === preview);

    // 5. Remove → initial back
    await openSettings(page);
    await openPicker(page);
    await page.evaluate(`document.querySelector('.cover-picker-remove').click()`);
    await waitFor(page, `!document.querySelector('app-cover-picker')`);
    await sleep(400);
    check(`${tag}: removed on the account`, (await me()).avatar === null);
    check(`${tag}: initial back in the top bar`, !(await page.evaluate(topSrc)) && (await page.evaluate(topText)) === "E");

    // 6. log out → the browser's local picture shows again
    await page.evaluate(`[...document.querySelectorAll('.ytm-pill')].find(b => b.textContent.trim() === 'Log out')?.click()`);
    check(`${tag}: logged out → local picture again`, (await waitFor(page, `(${topSrc}) === '${SKULL_A}'`)) === true);
    const errs = page.logs.filter((l) => l.startsWith("EXC"));
    check(`${tag}: no exceptions`, errs.length === 0, errs.slice(0, 2).join(" | "));
  } finally {
    page.close();
    browser.close();
  }
}

await run(false, "web", 9520);
await run(true, "web", 9521);
await run(false, "app", 9522);
await run(true, "app", 9523);

console.log(`\n${results.filter(Boolean).length}/${results.length} passed; users: ${users.join(", ")}`);
process.exit(results.every(Boolean) ? 0 : 1);
