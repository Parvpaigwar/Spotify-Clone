// Profile / Edit profile / speed dial / home swipe (2026-12-02), phone 390, App mode, throwaway e2e_pe_* account:
//  - a new account that verifies its email gets NO starter playlists (code planted through manage.py shell);
//  - the speed dial holds only song tiles;
//  - a right swipe on Home pulls the Library drawer in, a left swipe pushes it out; a sideways scroll of a row
//    does not open it (touch input through Input.dispatchTouchEvent);
//  - the player bar slides away on the Profile page (playback goes on) and comes back after leaving it;
//  - Edit profile opens, changes the display name and the password (6 characters), Back closes it.
// Needs the dev server (APP) + Django (API) on the same database as `manage.py shell` here (pass SQLITE_PATH /
// SECRET_KEY like the server's; PY = the backend's python). Deletes its user. Screenshots in test/out/profile-edit/.
// Run: APP=http://localhost:4385/ API=http://localhost:8095/api/v1 PY=…/venv/bin/python node --experimental-websocket test/profile-edit.mjs
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { launch, openPage, sleep } from "./cdp.mjs";

const APP = process.env.APP || "http://localhost:4280/";
const API = process.env.API || "http://localhost:8000/api/v1";
const BACKEND = fileURLToPath(new URL("../../backend/", import.meta.url));
const OUT = fileURLToPath(new URL("./out/profile-edit/", import.meta.url));
mkdirSync(OUT, { recursive: true });
const djangoShell = (code) =>
  execFileSync(process.env.PY || `${BACKEND}venv/bin/python`, ["manage.py", "shell", "-c", code], { cwd: BACKEND, encoding: "utf8" }).trim();

const browser = await launch(Number(process.env.CDP_PORT || 9486));
const page = await openPage(browser.port, { width: 390, height: 844, mobile: true });
let fails = 0;
let total = 0;
const check = (n, ok, d = "") => { total++; if (!ok) fails++; console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d ? "  — " + d : ""}`); };
const waitFor = async (e, ms = 20000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await page.evaluate(e).catch(() => null); if (v) return v; await sleep(200); } return null; };
const shot = async (name) => writeFileSync(`${OUT}${name}.png`, Buffer.from(await page.screenshot(), "base64"));
const typeInto = (sel, value) =>
  page.evaluate(`(() => { const i = document.querySelector(${JSON.stringify(sel)}); i.value = ${JSON.stringify(value)}; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
const touch = (type, x, y) => page.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y, id: 1, radiusX: 4, radiusY: 4, force: 1 }] });
const drag = async (x0, y0, x1, y1, steps = 14, ms = 16) => {
  await touch("touchStart", x0, y0);
  for (let i = 1; i <= steps; i++) { await touch("touchMove", x0 + ((x1 - x0) * i) / steps, y0 + ((y1 - y0) * i) / steps); await sleep(ms); }
  await touch("touchEnd");
  await sleep(450);
};
const drawerOpen = () => page.evaluate(`document.querySelector('.App__nav-bar').classList.contains('is-drawer-open')`);
// (running slide transitions are finished first: a headless tab may not paint frames while the test waits)
const BAR = `(() => { const b = document.getElementById('playingBar'); b.getAnimations().forEach((a) => a.finish()); const r = b.getBoundingClientRect(); const cs = getComputedStyle(b);
  return { hiddenClass: document.querySelector('.App').classList.contains('is-bar-hidden'), onScreen: cs.visibility !== 'hidden' && r.top < innerHeight - 10 && r.height > 20 }; })()`;
const view = () => page.evaluate(`document.querySelector('.ytm-view')?.dataset.view || null`);

const stamp = Date.now().toString(36);
const user = `e2e_pe_${stamp}`;
const PASS = "bones-and-beats-42";
try {
  // ---------- a new account that verifies: no starter playlists ----------
  const su = await (await fetch(`${API}/auth/signup`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: user, password: PASS, email: `${user}@example.com` }) })).json();
  const token = su.token;
  const auth = { Authorization: `Token ${token}`, "Content-Type": "application/json" };
  const planted = djangoShell(`from accounts.models import User; from ytmusic.models import EmailCode; from services.email_verification import _code_hash
u = User.objects.get(username=${JSON.stringify(user)})
print(EmailCode.objects.filter(user=u).update(code_hash=_code_hash(u, u.email, "246810")))`).split("\n").pop();
  const ver = await (await fetch(`${API}/auth/verify-code`, { method: "POST", headers: auth, body: JSON.stringify({ code: "246810" }) })).json();
  const lists = await (await fetch(`${API}/library/playlists`, { headers: auth })).json();
  const n = (lists.playlists || lists).length;
  check("verified new account: 0 starter playlists", planted === "1" && ver.user?.emailVerified === true && (ver.starterPlaylists || []).length === 0 && n === 0, `verified=${ver.user?.emailVerified}, ${n} playlists`);

  // ---------- App mode, phone, logged in ----------
  await page.goto(APP);
  await sleep(800);
  await page.evaluate(`localStorage.clear(); localStorage.setItem('marrowModeLS', 'app'); localStorage.setItem('marrowTokenLS', '${token}')`);
  await page.goto(APP);
  await waitFor(`document.querySelectorAll('.m-dial-tile').length >= 3 && document.querySelectorAll('[data-song-id]').length > 3`, 45000);
  await sleep(1500);

  // ---------- speed dial: only songs ----------
  const dial = await page.evaluate(`(() => { const t = [...document.querySelectorAll('.m-dial .m-dial-tile')]; const songs = JSON.parse(localStorage.getItem('songsLS') || '[]').map(s => String(s.id));
    return { n: t.length, songs: t.filter(e => e.dataset.recentId).length, links: document.querySelectorAll('.m-dial [data-quick], .m-dial .likedSongsPlaylist, .m-dial [data-starter]').length,
             names: t.map(e => e.querySelector('.m-dial-name').textContent.trim()) }; })()`);
  check("speed dial: only song tiles", dial.n >= 3 && dial.songs === dial.n && dial.links === 0 && !dial.names.includes("Liked Songs"), JSON.stringify(dial));

  // play one of Marrow's own songs (Cloudinary: quick, no catalog needed)
  await page.evaluate(`(() => { const c = [...document.querySelectorAll('[data-song-id]')].find((e) => /^\\d+$/.test(e.dataset.songId) && !['1', '7'].includes(e.dataset.songId)); c && c.click(); })()`);
  const playing = await waitFor(`(() => { const a = document.getElementById('audioPlayer'); return a && !a.paused && a.currentTime > 0.3; })()`, 30000);
  check("a song plays", !!playing);
  await page.evaluate(`document.querySelector('.App__main-view').scrollTo({ top: 0 })`);
  await sleep(400);

  // ---------- swipe right on Home → drawer, swipe left → closed ----------
  const hello = await page.evaluate(`(() => { const r = document.querySelector('.m-hello').getBoundingClientRect(); return { y: r.top + r.height / 2 }; })()`);
  await drag(70, hello.y, 330, hello.y + 6);
  check("right swipe on Home opens the Library drawer", await drawerOpen());
  const drawerItems = await page.evaluate(`[...document.querySelectorAll('.App__nav-bar .App__library-name')].map(e => e.textContent.trim())`);
  check("drawer: Liked Songs, no starter / system playlists", drawerItems.includes("Liked Songs") && !drawerItems.some((t) => /Graveyard Shift|Bone Lounge|Skeleton Party|Daily Mix|Discover Weekly/.test(t)), JSON.stringify(drawerItems));
  await shot("1-drawer-open");
  await drag(300, 500, 40, 495);
  check("left swipe closes the drawer", !(await drawerOpen()));
  // from the very left edge (24px zone) it opens too, then Back closes it
  await drag(8, 600, 300, 600);
  check("edge swipe opens the drawer", await drawerOpen());
  await page.evaluate(`history.back()`);
  await waitFor(`!document.querySelector('.App__nav-bar').classList.contains('is-drawer-open')`, 3000);
  check("Back closes the drawer", !(await drawerOpen()));

  // a sideways scroll of a row does not open it
  const row = await page.evaluate(`(() => {
    const els = [...document.querySelectorAll('.App__main-view *')].filter((e) => { const cs = getComputedStyle(e); return (cs.overflowX === 'auto' || cs.overflowX === 'scroll') && e.scrollWidth > e.clientWidth + 20 && e.clientHeight > 60 && !e.closest('.m-chips, .App__main-chips'); });
    const el = els[0]; if (!el) return null; el.scrollIntoView({ block: 'center' }); el.scrollLeft = 0;
    const r = el.getBoundingClientRect(); el.dataset.peRow = '1'; return { y: r.top + r.height / 2, cls: el.className }; })()`);
  await sleep(500);
  const rowY = await page.evaluate(`(() => { const r = document.querySelector('[data-pe-row]').getBoundingClientRect(); return r.top + Math.min(r.height / 2, 60); })()`);
  await drag(330, rowY, 60, rowY + 4);
  await drag(60, rowY, 330, rowY + 4); // and back (a right swipe on the row scrolls it, it doesn't open the drawer)
  check("swiping a scrolling row does not open the drawer", !!row && !(await drawerOpen()), row?.cls);

  // ---------- player bar hidden on Profile ----------
  await page.evaluate(`document.querySelector('.App__main-view').scrollTo({ top: 0 })`);
  const b0 = await page.evaluate(BAR);
  check("player bar shown on Home", !b0.hiddenClass && b0.onScreen, JSON.stringify(b0));
  await page.evaluate(`document.querySelector('.App__user').click()`);
  await waitFor(`document.querySelector('#editProfileButton')`, 8000);
  const b1 = (await waitFor(`(() => { const b = ${BAR}; return b.hiddenClass && !b.onScreen && b; })()`, 4000)) || (await page.evaluate(BAR));
  check("player bar hidden on Profile", b1.hiddenClass && !b1.onScreen, JSON.stringify(b1));
  const still = await page.evaluate(`(() => { const a = document.getElementById('audioPlayer'); return !a.paused; })()`);
  check("playback goes on while the bar is hidden", still);
  const hero = await page.evaluate(`(() => { const h = document.querySelector('#profileHero'); return { name: h.querySelector('.pf-name').textContent.trim(), edit: !!h.querySelector('#editProfileButton'), change: !!h.querySelector('#changeAvatar'), verified: !!h.querySelector('[data-verified=true]'), account: !!document.querySelector('#accountSection') }; })()`);
  check("profile hero: name, Verified, one Edit profile button (no inline account card)", hero.name === user && hero.edit && !hero.change && hero.verified && !hero.account, JSON.stringify(hero));
  await shot("2-profile");

  // ---------- Edit profile ----------
  await page.evaluate(`document.querySelector('#editProfileButton').click()`);
  check("Edit profile opens", (await waitFor(`document.querySelector('.ytm-view')?.dataset.view === 'edit-profile' && !!document.querySelector('#epNameInput')`, 5000)) === true);
  const sections = await page.evaluate(`['epPicture', 'epName', 'accountEmail', 'epPassword', 'logoutButton'].filter(id => document.getElementById(id))`);
  check("edit page sections: picture, name, email, password, log out", sections.length === 5, sections.join(","));
  check("player bar hidden on Edit profile", (await page.evaluate(BAR)).hiddenClass);
  await shot("3-edit-profile");
  await typeInto("#epNameInput", "Rattle Bones");
  await page.evaluate(`document.querySelector('#epNameSave').click()`);
  await sleep(1200);
  const me = await (await fetch(`${API}/auth/me`, { headers: auth })).json();
  check("display name saved", me.user?.displayName === "Rattle Bones", me.user?.displayName);

  await page.evaluate(`document.querySelector('#epPwOpen').click()`);
  await waitFor(`document.querySelector('#epPwNew')`, 3000);
  await typeInto("#epPwCurrent", PASS);
  await typeInto("#epPwNew", "abc123");
  await page.evaluate(`document.querySelector('#epPwSave').click()`);
  await waitFor(`!document.querySelector('#epPwNew') || !!document.querySelector('#epPassword .ytm-bad-text')`, 30000);
  const err = await page.evaluate(`document.querySelector('#epPassword .ytm-bad-text')?.textContent || ''`);
  const login = await fetch(`${API}/auth/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: user, password: "abc123" }) });
  const stillIn = await fetch(`${API}/auth/me`, { headers: auth });
  check("password changed (6 characters), this device stays logged in", !err && login.status === 200 && stillIn.status === 200, `${err} login=${login.status} me=${stillIn.status}`);

  // ---------- Back closes Edit profile; leaving Profile brings the bar back ----------
  await page.evaluate(`history.back()`);
  const back = await waitFor(`document.querySelector('.ytm-view')?.dataset.view === 'profile' && document.querySelector('#profileHero .pf-name').textContent.trim()`, 5000);
  check("Back closes Edit profile (Profile shows the new name)", back === "Rattle Bones", String(back));
  check("bar still hidden on Profile", (await page.evaluate(BAR)).hiddenClass);
  await page.evaluate(`history.back()`);
  await waitFor(`!document.querySelector('.ytm-view[data-view]')`, 5000);
  const b2 = (await waitFor(`(() => { const b = ${BAR}; return !b.hiddenClass && b.onScreen && b; })()`, 4000)) || (await page.evaluate(BAR));
  check("player bar back after leaving the Profile", !b2.hiddenClass && b2.onScreen, JSON.stringify(b2));
  await shot("4-home-again");
  const exc = page.logs.filter((l) => l.startsWith("EXC"));
  check("no page exceptions", !exc.length, exc.join(" | "));
} catch (e) {
  fails++;
  console.log("FAIL  crashed:", e.message);
} finally {
  const out = djangoShell(`from accounts.models import User; print(User.objects.filter(username=${JSON.stringify(user)}).delete()[0])`);
  console.log(`cleanup: deleted ${user} (${out.split("\n").pop()} rows)`);
  console.log(`\n${total - fails}/${total} passed  (screenshots in ${OUT})`);
  browser.close();
  process.exit(fails ? 1 : 0);
}
