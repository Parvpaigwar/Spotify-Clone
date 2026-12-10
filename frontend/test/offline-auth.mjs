// Offline never logs anyone out (2026-12-10, user report from the Android app: offline → "Not logged in", plain
// initial avatar, skeleton covers; still logged out after the network came back until a restart).
// Checks: a logged-in listener (throwaway account, signed up through the API + verified on the DB copy) reloads the
// app while the server can't be reached and the device is offline → still logged in (name, picture, profile, no Log
// in screen) + the "You're offline" banner; a like and a preference made offline; back online WITHOUT a reload → the
// login is re-checked, home rows load, the like + preference reach the server, skeleton covers load again; a server
// that is down without any offline event recovers through the backoff probe; a token revoked on the server (auth/logout
// from elsewhere) DOES log out at the next check.
// Needs Django on a COPY of the database with guests refused (so the Log in screen is real), and a dev server:
//   cd backend && ALLOW_GUEST=false SQLITE_PATH=<copy> venv/bin/python manage.py runserver 8072
//   cd frontend && MARROW_API_URL=http://localhost:8072/api/v1 node scripts/env.mjs && npx ng serve --port 4372 --live-reload false --hmr false
// Run: APP=http://localhost:4372/ API=http://localhost:8072/api/v1 SQLITE_PATH=<copy> node --experimental-websocket test/offline-auth.mjs
//      (MOBILE=1 for the phone at 390 px). PY = the backend venv's python (default ../backend/venv/bin/python).
// Remove the users afterwards: manage.py shell -c "from accounts.models import User; User.objects.filter(username__startswith='e2e_off_').delete()"
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { launch, openPage, sleep } from "./cdp.mjs";

const APP = process.env.APP || "http://localhost:4372/";
const API = process.env.API || "http://localhost:8072/api/v1";
const API_ORIGIN = new URL(API).origin;
const MOBILE = process.env.MOBILE === "1";
const WIDTH = Number(process.env.WIDTH || (MOBILE ? 390 : 1440));
const BACKEND = new URL("../../backend/", import.meta.url).pathname;
const PY = process.env.PY || `${BACKEND}venv/bin/python`;
const OUT = new URL("./out/offline-auth/", import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });
const tag = MOBILE ? `phone${WIDTH}` : "desktop";

let pass = 0, fail = 0;
const check = (name, ok, extra = "") => { ok ? pass++ : fail++; console.log(`${ok ? "PASS" : "FAIL"} ${name}${extra ? "  " + extra : ""}`); };

// ---------- a throwaway, verified account ----------
const api = async (method, path, body, token) => {
  const r = await fetch(`${API}/${path}`, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Token ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, data: await r.json().catch(() => null) };
};
const username = `e2e_off_${Date.now().toString(36)}${MOBILE ? "m" : "d"}`;
const signup = await api("POST", "auth/signup", { username, email: `${username}@example.com`, password: "bones-and-beats-42" });
if (!signup.data?.token) { console.log("signup failed", signup); process.exit(1); }
const token = signup.data.token;
execFileSync(PY, ["manage.py", "shell", "-c",
  `from django.utils import timezone; from accounts.models import User; User.objects.filter(username='${username}').update(email_verified_at=timezone.now())`],
  { cwd: BACKEND, env: { ...process.env }, stdio: "ignore" });
const AVATAR = "/theme/pins/red-headphones.webp";
await api("POST", "auth/avatar", { avatar: AVATAR }, token);
const me = await api("GET", "auth/me", null, token);
check("throwaway account verified, with a picture", me.status === 200 && me.data.user.needsVerification === false && me.data.user.avatar === AVATAR, JSON.stringify(me.data?.user || me));

// ---------- browser ----------
const BLOCK = ["*googleapis.com/youtube*", "*itunes.apple.com*"];
const b = await launch(Number(process.env.CDP_PORT || (MOBILE ? 9576 : 9575)));
const p = await openPage(b.port, MOBILE ? { width: WIDTH, height: 844, mobile: true, block: BLOCK } : { width: WIDTH, height: 900, block: BLOCK });
const js = (code) => p.evaluate(`(() => { ${code} })()`);
const waitFor = async (expr, ms = 30000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = await p.evaluate(expr).catch(() => null); if (v) return v; await sleep(250); }
  return null;
};
const shot = async (name) => writeFileSync(`${OUT}${tag}-${name}.png`, Buffer.from(await p.screenshot(), "base64"));
const requests = [];
p.on((m) => { if (m.method === "Network.requestWillBeSent") requests.push(m.params.request.url); });

// "offline" = the server and the catalog can't be reached (blocked) + the device says offline (navigator.onLine,
// 'offline' event). The app shell itself still loads, as it does from the APK's own files on a phone.
const SERVER_DOWN = [...BLOCK, `${API_ORIGIN}/*`, "*/__yt/*", "*googleusercontent.com*", "*ytimg.com*", "*res.cloudinary.com*"];
const goOffline = async () => {
  await p.send("Network.setBlockedURLs", { urls: SERVER_DOWN });
  await p.send("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
};
const goOnline = async () => {
  await p.send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await p.send("Network.setBlockedURLs", { urls: BLOCK });
};

const LOCKED = `!!document.querySelector('section[app-auth-screen]')`;
const NAME_IN_BAR = `(document.getElementById('profileButton')?.title || '').includes(${JSON.stringify(username)})`;
const AVATAR_SHOWN = `!!document.querySelector('#profileButton img[src="${AVATAR}"]')`;
const ONLINE_CARDS = `document.querySelectorAll('[data-song-id^="yt:"]').length`;
const openProfile = async () => {
  await js(`document.getElementById('profileButton').click()`);
  return waitFor(`document.querySelector('.pf-name')?.textContent.trim()`, 8000);
};
const goHome = async () => {
  await js(`(document.querySelector('.App__logo') || document.querySelector('[aria-label="Home"]'))?.click()`);
  await sleep(500);
};

// ---------- 1. logged in, online ----------
await p.goto(APP);
await js(`localStorage.clear(); localStorage.setItem('marrowModeLS', 'app'); localStorage.setItem('marrowTokenLS', ${JSON.stringify(token)});`);
await p.goto(APP);
check("online: logged in (name on the profile button, picture)", !!(await waitFor(`${NAME_IN_BAR} && ${AVATAR_SHOWN}`, 20000)));
check("the user is kept for this token (marrowUserLS)", await p.evaluate(`(JSON.parse(localStorage.getItem('marrowUserLS') || 'null')?.user?.username) === ${JSON.stringify(username)}`));
check("online: home rows from the catalog", !!(await waitFor(`${ONLINE_CARDS} >= 5`, 60000)), `${await p.evaluate(ONLINE_CARDS)}`);

// ---------- 2. reload while offline ----------
// (Chrome's offline emulation would also refuse the dev server's own files: the app shell loads with only the
// server + catalog blocked, then the device goes offline, as on a phone where the shell comes from the APK)
await p.send("Network.setBlockedURLs", { urls: SERVER_DOWN });
await p.goto(APP);
await goOffline();
await waitFor(`!!document.getElementById('profileButton')`, 20000);
await sleep(2500); // auth/me failed meanwhile
check("offline reload: the device knows it is offline", await p.evaluate(`navigator.onLine === false`));
check("offline reload: NOT the Log in screen", !(await p.evaluate(LOCKED)));
check("offline reload: still logged in (name + picture at once)", await p.evaluate(`${NAME_IN_BAR} && ${AVATAR_SHOWN}`));
check("offline reload: token kept", await p.evaluate(`localStorage.getItem('marrowTokenLS') === ${JSON.stringify(token)}`));
check("offline: the 'You're offline' banner on Home (one)", (await waitFor(`document.querySelectorAll('.dl-offline').length`, 8000)) === 1);
await shot("1-offline-home");
const offName = await openProfile();
check("offline: Profile shows the user, not 'Not logged in'", offName === username, offName || "");
await shot("2-offline-profile");
await goHome();

// a like + a preference made offline
const likedBefore = (await api("GET", "library/liked", null, token)).data?.tracks?.length ?? -1;
await js(`document.querySelector('.likeButton').click()`);
await sleep(300);
check("offline: the like waits in the outbox", await p.evaluate(`!!JSON.parse(localStorage.getItem('marrowLikeOutboxLS') || '{}')['u${me.data.user.id}']`));
await js(`document.querySelector('.repeatButton').click()`);
await sleep(1200);
const repeatNow = await p.evaluate(`document.querySelector('.repeatButton').dataset.repeat`);
check("offline: the preference waits (marrowPrefsUnsyncedLS)", await p.evaluate(`!!JSON.parse(localStorage.getItem('marrowPrefsUnsyncedLS') || '{}').playback`), repeatNow);
const offlineCards = await p.evaluate(ONLINE_CARDS);
check("offline: the catalog rows could not load", offlineCards < 5, `${offlineCards}`);
const fallen = await p.evaluate(`document.querySelectorAll('img.is-cover-fallback[data-cover-original]').length`);

// ---------- 3. back online, no reload ----------
const reqBefore = requests.length;
await goOnline();
const rechecked = await (async () => {
  const end = Date.now() + 15000;
  while (Date.now() < end) { if (requests.slice(reqBefore).some((u) => u.startsWith(`${API}/auth/me`))) return true; await sleep(250); }
  return false;
})();
check("online again: the login is re-checked (auth/me) without a reload", rechecked);
check("online again: still logged in", await p.evaluate(`${NAME_IN_BAR} && !(${LOCKED})`));
check("online again: the offline banner is gone", !!(await waitFor(`!document.querySelector('.dl-offline')`, 8000)));
const cards = await waitFor(`${ONLINE_CARDS} >= 5 && ${ONLINE_CARDS}`, 60000);
check("online again: home rows load again (no reload)", !!cards, `${cards || await p.evaluate(ONLINE_CARDS)}`);
let likedAfter = likedBefore;
for (let i = 0; i < 40 && likedAfter <= likedBefore; i++) { await sleep(500); likedAfter = (await api("GET", "library/liked", null, token)).data?.tracks?.length ?? -1; }
check("the like made offline reached the server", likedAfter === likedBefore + 1, `${likedBefore} → ${likedAfter}`);
check("the like outbox is empty", !!(await waitFor(`!localStorage.getItem('marrowLikeOutboxLS')`, 10000)));
let prefs = null;
for (let i = 0; i < 40; i++) { prefs = (await api("GET", "me/preferences", null, token)).data?.preferences; if (prefs?.playback?.repeat === repeatNow) break; await sleep(500); }
check("the preference made offline reached the server", prefs?.playback?.repeat === repeatNow, JSON.stringify(prefs?.playback));
const fallenAfter = await waitFor(`document.querySelectorAll('img.is-cover-fallback[data-cover-original]').length === 0`, 15000);
check("skeleton covers from the offline time load again", !!fallenAfter, `${fallen} before`);
const onName = await openProfile();
check("online again: Profile shows the user", onName === username, onName || "");
await goHome();
await shot("3-online-again");

// ---------- 4. server down without an 'offline' event: the backoff probe brings it back ----------
await p.send("Network.setBlockedURLs", { urls: [...BLOCK, `${API_ORIGIN}/*`] });
await js(`document.querySelector('.likeButton').click()`); // an unlike that can't reach the server
await sleep(4000);
check("server down: still logged in", await p.evaluate(`${NAME_IN_BAR} && !(${LOCKED})`));
const probeFrom = requests.length;
await p.send("Network.setBlockedURLs", { urls: BLOCK });
let likedBack = -1;
for (let i = 0; i < 60; i++) { likedBack = (await api("GET", "library/liked", null, token)).data?.tracks?.length ?? -1; if (likedBack === likedBefore) break; await sleep(500); }
check("server back: the backoff probe reconnects and the waiting unlike is sent", likedBack === likedBefore, `${likedBack} (probe requests: ${requests.slice(probeFrom).filter((u) => u.startsWith(`${API}/config`)).length})`);

// ---------- 5. a token revoked on the server logs out ----------
const out = await api("POST", "auth/logout", {}, token);
check("token revoked on the server", out.status === 200 || out.status === 204, `${out.status}`);
await p.goto(APP);
check("revoked token: the Log in screen shows", !!(await waitFor(LOCKED, 15000)));
check("revoked token: token + cached user forgotten", await p.evaluate(`!localStorage.getItem('marrowTokenLS') && !localStorage.getItem('marrowUserLS')`));
await shot("4-revoked");

const errors = p.logs.filter((l) => l.startsWith("EXC"));
check("no uncaught exceptions", errors.length === 0, errors.slice(0, 3).join(" | "));

console.log(`\n${pass} passed, ${fail} failed (${tag})`);
p.close();
b.close();
process.exit(fail ? 1 : 0);
