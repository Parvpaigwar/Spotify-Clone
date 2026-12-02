// Playlist covers (browse/cover-picker.component.ts, backend LocalPlaylist.image) end to end in Chrome.
// Signs up a throwaway user "e2e_cover_<time>", creates a playlist (→ random skull), changes its cover to a skull
// and to an uploaded picture (both persist after a reload), creates one with a chosen cover from the "+" form,
// checks the sidebar covers, screenshots the picker at 1440×900 and 400×850 into test/out/covers/, then deletes
// the user's playlists. Needs the dev server (APP, default :4280) and Django on :8000.
// Run: APP=http://localhost:4296/ node --experimental-websocket test/covers-picker.mjs
// Remove the users afterwards: backend/venv/bin/python backend/manage.py shell -c
//   "from accounts.models import User; User.objects.filter(username__startswith='e2e_cover_').delete()"
import { mkdirSync, writeFileSync } from "node:fs";
import { launch, openPage, sleep } from "./cdp.mjs";

const APP = process.env.APP || "http://localhost:4280/";
const API = process.env.API || "http://localhost:8000/api/v1";
const OUT = new URL("./out/covers/", import.meta.url);
mkdirSync(OUT, { recursive: true });

const browser = await launch(9461);
const page = await openPage(browser.port, { width: 1440, height: 900 });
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
const short = (s) => (s || "").slice(0, 60);

await page.goto(APP);
await sleep(800);
await page.evaluate(`localStorage.clear(); localStorage.setItem('marrowModeLS', 'web')`);
await page.goto(APP);
await waitFor(page, `document.querySelector('.App__user')`);

// 1. sign up
const user = `e2e_cover_${Date.now().toString(36)}`;
await page.evaluate(`document.querySelector('.App__user').click()`);
await waitFor(page, `document.querySelector('.ytm-auth')`);
await page.evaluate(`[...document.querySelectorAll('.ytm-modes--page button')].find(b => b.textContent.trim().startsWith('Sign up'))?.click()`);
await sleep(200);
await typeInto(page, ".ytm-auth input[name=username]", user);
await typeInto(page, ".ytm-auth input[name=password]", "bones-and-beats-42");
await page.evaluate(`document.querySelector('.ytm-auth button[type=submit]').click()`);
check("sign up", !!(await waitFor(page, `!!localStorage.getItem('marrowTokenLS') && /Logged in as\\s*${user}/.test(document.body.innerText)`)), user);
const token = await page.evaluate(`localStorage.getItem('marrowTokenLS')`);
const api = async (path) => (await fetch(`${API}/${path}`, { headers: { Authorization: `Token ${token}` } })).json();

// 2. create a playlist from the sidebar "+" without a cover → random skull
await page.evaluate(`document.querySelector('.lib-create-button').click()`);
await waitFor(page, `document.querySelector('.cp-sheet #cpName')`);
await typeInto(page, ".cp-sheet #cpName", "Cover test one");
await page.evaluate(`document.querySelector('.cp-create').click()`);
await waitFor(page, `document.querySelector('.pl-cover--edit img')`);
let list = (await api("library/playlists")).playlists;
const one = list.find((p) => p.title === "Cover test one");
check("new playlist gets a random skull", !!one && /^\/theme\/(pins\/[a-z-]+\.webp|[a-z]+\.png)$/.test(one.image), one?.image);
const heroSrc = await page.evaluate(`document.querySelector('.pl-cover--edit img').getAttribute('src')`);
check("playlist page shows that skull", heroSrc === one?.image, heroSrc);
check("skull cover has the dark skull styling", await page.evaluate(`document.querySelector('.pl-cover--edit').classList.contains('cover--skull')`));

// 3. click the cover → pick a skull → Save → persists after reload
await page.evaluate(`document.querySelector('.pl-cover--edit').click()`);
const opened = await waitFor(page, `document.querySelector('body > app-cover-picker .cover-picker-grid') && document.querySelectorAll('.cover-picker-skull').length`);
check("cover picker opens with the skull library", opened >= 25, `${opened} skulls`);
await sleep(600); // lazy grid images
await shot(page, "picker-desktop.png");
const target = one?.image === "/theme/boombox.png" ? "/theme/walkman.png" : "/theme/boombox.png";
await page.evaluate(`document.querySelector('.cover-picker-skull img[src="${target}"]').parentElement.click()`);
check("preview follows the pick", (await page.evaluate(`document.querySelector('.cover-picker-preview img').getAttribute('src')`)) === target);
await page.evaluate(`document.querySelector('.cover-picker-save').click()`);
await waitFor(page, `!document.querySelector('app-cover-picker')`);
await sleep(500);
check("skull saved on the server", (await api(`library/playlists/${one.id}`)).image === target);
const openOne = async (p) => {
  await waitFor(p, `document.querySelector('[data-lib-key="local-playlist:${one.id}"]')`);
  await p.evaluate(`document.querySelector('[data-lib-key="local-playlist:${one.id}"]').click()`);
  return waitFor(p, `document.querySelector('.pl-cover--edit img')?.getAttribute('src')`);
};
await page.goto(APP);
check("skull persists after reload", (await openOne(page)) === target);

// 4. upload a generated PNG → photo cover (JPEG data URL), persists
await page.evaluate(`document.querySelector('.pl-cover--edit').click()`);
await waitFor(page, `document.querySelector('.cover-picker-upload input')`);
await page.evaluate(`(async () => {
  const c = document.createElement('canvas'); c.width = 900; c.height = 600;
  const x = c.getContext('2d');
  const g = x.createLinearGradient(0, 0, 900, 600); g.addColorStop(0, '#ff3d7f'); g.addColorStop(1, '#3d8bff');
  x.fillStyle = g; x.fillRect(0, 0, 900, 600);
  x.fillStyle = '#fff'; x.font = 'bold 140px sans-serif'; x.fillText('BONES', 230, 350);
  const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
  const dt = new DataTransfer(); dt.items.add(new File([blob], 'cover.png', { type: 'image/png' }));
  const input = document.querySelector('.cover-picker-upload input');
  input.files = dt.files; input.dispatchEvent(new Event('change', { bubbles: true }));
})()`);
const preview = await waitFor(page, `(() => { const s = document.querySelector('.cover-picker-preview img').getAttribute('src'); return s.startsWith('data:image/jpeg') && s; })()`);
check("upload → 400×400 JPEG preview", !!preview, `${Math.round((preview?.length || 0) / 1024)} KB as data URL`);
const dims = await page.evaluate(`new Promise((r) => { const i = new Image(); i.onload = () => r(i.naturalWidth + 'x' + i.naturalHeight); i.src = document.querySelector('.cover-picker-preview img').src; })`);
check("upload is cropped to a square", dims === "400x400", dims);
await shot(page, "picker-upload-desktop.png");
await page.evaluate(`document.querySelector('.cover-picker-save').click()`);
await waitFor(page, `!document.querySelector('app-cover-picker')`);
await sleep(500);
const saved = (await api(`library/playlists/${one.id}`)).image;
check("photo saved on the server", saved === preview, short(saved));
check("photo cover fills the square", await page.evaluate(`document.querySelector('.pl-cover--edit').classList.contains('cover--photo') && getComputedStyle(document.querySelector('.pl-cover--edit img')).objectFit === 'cover'`));
await shot(page, "playlist-photo-desktop.png");
await page.goto(APP);
check("photo persists after reload", (await openOne(page)) === preview);

// 5. "+" form with a chosen cover
await page.evaluate(`document.querySelector('.lib-create-button').click()`);
await waitFor(page, `document.querySelector('.cp-sheet .cover-choose')`);
await page.evaluate(`document.querySelector('.cp-sheet .cover-choose').click()`);
await waitFor(page, `document.querySelector('.cover-picker-grid')`);
await page.evaluate(`document.querySelector('.cover-picker-skull img[src="/theme/pins/vinyl-skull.webp"]').parentElement.click()`);
await page.evaluate(`document.querySelector('.cover-picker-save').click()`);
check("create form shows the chosen cover", !!(await waitFor(page, `document.querySelector('.cp-sheet .cover-choose img')?.getAttribute('src') === '/theme/pins/vinyl-skull.webp'`)));
await shot(page, "create-form-desktop.png");
await typeInto(page, ".cp-sheet #cpName", "Cover test two");
await page.evaluate(`document.querySelector('.cp-create').click()`);
await waitFor(page, `document.querySelector('.pl-cover--edit img')?.getAttribute('src') === '/theme/pins/vinyl-skull.webp'`);
list = (await api("library/playlists")).playlists;
const two = list.find((p) => p.title === "Cover test two");
check("playlist created with the chosen cover", two?.image === "/theme/pins/vinyl-skull.webp", two?.image);

// 6. sidebar shows both covers
const side = await page.evaluate(`[${one.id}, ${two?.id}].map((id) => document.querySelector('[data-lib-key="local-playlist:' + id + '"] img')?.getAttribute('src'))`);
check("sidebar shows the covers", side[0] === preview && side[1] === "/theme/pins/vinyl-skull.webp", side.map(short).join(" | "));
await shot(page, "sidebar-desktop.png");

// 6b. Your Library page grid
await page.evaluate(`document.querySelector('.lib-open-page').click()`);
const grid = await waitFor(page, `(() => { const i = document.querySelector('.lib-card[data-lib-key="local-playlist:${one.id}"] img'); return i && i.getAttribute('src'); })()`);
check("Your Library grid shows the photo cover", grid === preview, short(grid));
await sleep(400);
await shot(page, "library-grid-desktop.png");

// 6c. "Save to playlist" pop-over: covers next to each playlist + a cover for a new one (picker must not close it)
await page.evaluate(`document.querySelector('.ytm-save')?.click()`);
const pop = await waitFor(page, `document.querySelectorAll('.ytm-picker .ytm-picker-cover img').length`);
check("save pop-over shows playlist covers", pop >= 2, `${pop} covers`);
await shot(page, "save-popover-desktop.png");
// "New playlist" in the pop-over → the shared create sheet; its cover picker keeps the sheet open
await page.evaluate(`document.querySelector('.ytm-picker .ytm-picker-create').click()`);
await waitFor(page, `document.querySelector('.cp-sheet .cover-choose')`);
await page.evaluate(`document.querySelector('.cp-sheet .cover-choose').click()`);
await waitFor(page, `document.querySelector('.cover-picker-grid')`);
await page.evaluate(`document.querySelector('.cover-picker-skull img[src="/theme/pinkskull.png"]').parentElement.click()`);
await page.evaluate(`document.querySelector('.cover-picker-save').click()`);
const kept = await waitFor(page, `document.querySelector('.cp-sheet .cover-choose img')?.getAttribute('src') === '/theme/pinkskull.png'`);
check("create sheet stays open with the chosen cover", !!kept);
await page.evaluate(`document.querySelector('.cp-cancel').click()`);

// 7. phone: playlist page + picker
const phone = await openPage(browser.port, { width: 400, height: 850, mobile: true });
await phone.goto(APP);
await waitFor(phone, `document.querySelector('.App__user')`);
await phone.evaluate(`window.dispatchEvent(new Event('resize'))`);
await phone.evaluate(`document.querySelector('[data-lib-key="local-playlist:${two.id}"]')?.click() || [...document.querySelectorAll('nav button')].find(b => /library/i.test(b.textContent))?.click()`);
await sleep(800);
if (!(await phone.evaluate(`!!document.querySelector('.pl-cover--edit')`))) {
  await waitFor(phone, `document.querySelector('.lib-card[data-lib-key="local-playlist:${two.id}"]')`);
  await phone.evaluate(`document.querySelector('.lib-card[data-lib-key="local-playlist:${two.id}"]').click()`);
}
check("phone: playlist page with cover", !!(await waitFor(phone, `document.querySelector('.pl-cover--edit img')?.getAttribute('src') === '/theme/pins/vinyl-skull.webp'`)));
await sleep(500);
await shot(phone, "playlist-phone.png");
await phone.evaluate(`document.querySelector('.pl-cover--edit').click()`);
await waitFor(phone, `document.querySelector('.cover-picker-grid')`);
await sleep(700);
const fits = await phone.evaluate(`(() => { const r = document.querySelector('.cover-picker-box').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; })()`);
check("phone: picker fits the screen", fits);
await shot(phone, "picker-phone.png");
await phone.evaluate(`[...document.querySelectorAll('.cover-picker-foot .ytm-pill')].find(b => b.textContent.trim() === 'Cancel').click()`);
check("phone: Cancel closes without saving", !!(await waitFor(phone, `!document.querySelector('app-cover-picker')`)) && (await api(`library/playlists/${two.id}`)).image === "/theme/pins/vinyl-skull.webp");

const errors = [...page.logs, ...phone.logs].filter((l) => /^(EXC|error)/.test(l) && !/favicon|Failed to load resource/.test(l));
check("no page errors", !errors.length, errors.slice(0, 3).join(" | "));

// clean up this user's playlists (the user itself: see the header)
for (const p of (await api("library/playlists")).playlists)
  await fetch(`${API}/library/playlists/${p.id}`, { method: "DELETE", headers: { Authorization: `Token ${token}` } });

console.log(`\n${results.filter(Boolean).length}/${results.length} passed  (screenshots in test/out/covers/)`);
await browser.close();
process.exit(results.every(Boolean) ? 0 : 1);
