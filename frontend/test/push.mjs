// Push notifications (core/push.service.ts) end to end in Chrome with a stand-in for the native plugin
// (`window.__marrowPushMock`, set before the app starts), App mode, two throwaway accounts (e2e_push_a/b_<t>;
// A is made an admin through manage.py shell):
//  1. Website (no plugin): nothing registers, no primer, Settings → Notifications still edits the account's settings.
//  2. Phone: no primer at launch; a few seconds after the first song plays the primer card shows → Not now hides it
//     (snoozed) → next session Allow → the system prompt (mock) → register → the token reaches the server.
//  3. A push while the app is open = a Marrow toast with Open → opens Friends.
//  4. A tap on a notification opens what it is about: friends, what's new, stats, jam, admin, artist, album, playlist,
//     shared playlist, blend, home, a song (plays it); a tap that started the app (cold start) waits for the app.
//  5. Settings: the five kinds (song of the day … app news); switches (kind, quiet hours, master) saved on the server.
//  6. Admin → Push: tiles, "Send test to me" (server without Firebase: says so), the composer (Everyone → reach;
//     One listener found by name + a song found by search → "1 listener · 1 phone" → Send → in the history).
//  7. Log out → the plugin unregisters and the server forgets the phone.
// Needs Django (API) on a COPY of the database and a dev server (APP) pointing at it:
//   SQLITE_PATH=<copy> venv/bin/python manage.py runserver 8096
//   MARROW_API_URL=http://localhost:8096/api/v1 npx ng serve --port 4396 --live-reload false --hmr false
//   APP=http://localhost:4396/ API=http://localhost:8096/api/v1 node --experimental-websocket test/push.mjs   (MOBILE=1: 390 px)
// MANAGE = the python + manage.py to run (default: ../backend/venv/bin/python ../backend/manage.py), SQLITE_PATH = the copy.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { launch, openPage, sleep } from "./cdp.mjs";

const APP = (process.env.APP || "http://localhost:4396/").replace(/\/?$/, "/");
const API = process.env.API || "http://localhost:8096/api/v1";
const MOBILE = process.env.MOBILE === "1";
const PORT = Number(process.env.CDP_PORT || (MOBILE ? 9727 : 9726));
const OUT = new URL(`./out/push/${MOBILE ? "phone" : "desktop"}/`, import.meta.url);
mkdirSync(OUT, { recursive: true });
const PY = process.env.PYTHON || new URL("../../backend/venv/bin/python", import.meta.url).pathname;
const MANAGE = process.env.MANAGE_PY || new URL("../../backend/manage.py", import.meta.url).pathname;

const results = [];
let current = null; // the page under test: its console goes with a FAIL
const check = (name, ok, detail = "") => {
  results.push(!!ok);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`);
  if (!ok && current && process.env.VERBOSE) console.log(current.logs.slice(-12).map((l) => "      " + l).join("\n"));
};
const waitFor = async (p, expr, ms = 15000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await p.evaluate(expr).catch(() => null);
    if (v) return v;
    await sleep(100);
  }
  return null;
};
const until = async (fn, ms = 10000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn().catch(() => null);
    if (v) return v;
    await sleep(150);
  }
  return null;
};
const shot = async (p, name) => writeFileSync(new URL(name, OUT), Buffer.from(await p.screenshot(), "base64"));
const api = async (method, path, body, token) => {
  const r = await fetch(`${API}/${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Token ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, data: await r.json().catch(() => null) };
};

// The native plugin's stand-in: permission state, register → 'registration' event, listeners, a cold-start tap
// (retained until a listener exists, like Capacitor's retainUntilConsumed).
const MOCK = (perm, coldTap = null) => `(() => {
  const L = {};
  const m = window.__marrowPushMock = {
    perm: ${JSON.stringify(perm)}, calls: [], channels: [], token: 'fcm-test-token-' + Math.random().toString(36).slice(2) + '-xxxxxxxxxxxx',
    async checkPermissions() { m.calls.push('check'); return { receive: m.perm }; },
    async requestPermissions() { m.calls.push('request'); if (m.perm !== 'denied') m.perm = 'granted'; return { receive: m.perm }; },
    async register() { m.calls.push('register'); setTimeout(() => m.fire('registration', { value: m.token }), 20); },
    async unregister() { m.calls.push('unregister'); },
    async createChannel(c) { m.channels.push(c.id); },
    async addListener(ev, cb) { (L[ev] ||= []).push(cb); if (ev === 'pushNotificationActionPerformed' && m.cold) { const d = m.cold; m.cold = null; setTimeout(() => cb({ actionId: 'tap', notification: { data: d } }), 0); } return { remove() {} }; },
    fire(ev, payload) { (L[ev] || []).forEach((cb) => cb(payload)); },
    tap(data) { m.fire('pushNotificationActionPerformed', { actionId: 'tap', notification: { id: '1', data } }); },
    cold: ${JSON.stringify(coldTap)},
  };
})();`;
const VIEW = `(document.querySelector('.ytm-view')?.getAttribute('data-view') || 'home')`;
const login = async (p, token, { primerSeen = null } = {}) => {
  await p.goto(APP);
  await sleep(300);
  await p.evaluate(`localStorage.clear(); localStorage.setItem('marrowModeLS', 'app'); localStorage.setItem('marrowTokenLS', '${token}')${primerSeen ? `; localStorage.setItem('marrowPushPrimerLS', '${JSON.stringify(primerSeen)}')` : ""}`);
  await p.goto(APP);
  await waitFor(p, `!!document.querySelector('.pauseButton') && !document.querySelector('[app-auth-screen]')`, 20000);
};
const play = (p) => p.evaluate(`document.querySelector('.pauseButton').click()`);

const t = Date.now().toString(36);
const userA = `e2e_push_a_${t}`;
const userB = `e2e_push_b_${t}`;
const PASS = "bones-and-vinyl-42";
const browser = await launch(PORT);
const size = MOBILE ? { width: 390, height: 844, mobile: true } : { width: 1440, height: 900 };
try {
  const a = (await api("POST", "auth/signup", { username: userA, password: PASS, email: `${userA}@example.com` })).data.token;
  const b = (await api("POST", "auth/signup", { username: userB, password: PASS, email: `${userB}@example.com` })).data.token;
  // verified (past the email-code gate); A is an admin
  execFileSync(PY, [MANAGE, "shell", "-c", `from django.utils import timezone; from accounts.models import User; User.objects.filter(username__in=['${userA}', '${userB}']).update(email_verified_at=timezone.now()); User.objects.filter(username='${userA}').update(is_staff=True)`],
    { env: { ...process.env }, stdio: "ignore" });
  // B shares a playlist + makes a blend, so the deep links have something real to open
  const pl = (await api("POST", "library/playlists", { title: "Push test bones" }, b)).data;
  const share = (await api("POST", `library/playlists/${pl.id}/share`, {}, b)).data;
  const blend = (await api("POST", "blends", {}, a)).data;

  // ---- 1. website: no plugin ----
  {
    const p = await openPage(PORT, size);
    await login(p, a);
    await sleep(1500);
    check("website: push not available, nothing registered", await p.evaluate(`window.__marrowPush && window.__marrowPush.available === false && !window.__marrowPush.registered()`));
    await p.evaluate(`window.__marrowPush.views.open({ kind: 'profile' })`);
    const note = await waitFor(p, `document.querySelector('#notifMaster small')?.textContent.includes('in the Marrow app on your phone') && document.querySelector('#notifMaster small').textContent`);
    check("website: Settings → Notifications shows (applies to the phone)", !!note, note || "");
    await p.evaluate(`document.querySelector('#notifCategories [data-cat="news"]').click()`);
    const off = await until(async () => (await api("GET", "me/notifications", undefined, a)).data.notifications.categories.news === false);
    check("website: a switch saves on the server", !!off);
    await api("PATCH", "me/notifications", { categories: { news: true } }, a);
    check("website: no primer", !(await p.evaluate(`!!document.querySelector('#pushPrimer')`)));
    p.close();
  }

  // ---- 2. phone: primer → Not now, then Allow → register ----
  const p = await openPage(PORT, { ...size, init: MOCK("prompt") });
  current = p;
  await login(p, a);
  await sleep(2500);
  check("app: channels created", (await p.evaluate(`window.__marrowPushMock.channels.join(',')`)) === "marrow_song_of_day,marrow_friends,marrow_recaps,marrow_news");
  check("app: no primer and no system prompt at launch", await p.evaluate(`!document.querySelector('#pushPrimer') && !window.__marrowPushMock.calls.includes('request') && !window.__marrowPushMock.calls.includes('register')`));
  await play(p);
  const primer = await waitFor(p, `!!document.querySelector('#pushPrimer')`, 20000);
  check("app: primer shows a few seconds after the first song starts", !!primer);
  await shot(p, "primer.png");
  if (primer) {
    await sleep(400); // its entry animation
    const box = await p.evaluate(`(() => { const r = document.querySelector('#pushPrimer').getBoundingClientRect(); const bar = document.querySelector('footer[app-player-bar]').getBoundingClientRect(); return { l: r.left, r: r.right, b: Math.round(r.bottom), w: innerWidth, bar: Math.round(bar.top) }; })()`);
    check("app: primer fits the screen, above the player bar", box.l >= 0 && box.r <= box.w && box.b <= box.bar, JSON.stringify(box));
    check("app: primer text", (await p.evaluate(`document.querySelector('#pushPrimerTitle').textContent`)) === "A song a day, picked from your bones");
  }
  await p.evaluate(`document.querySelector('#pushPrimerLater')?.click()`);
  const snooze = await p.evaluate(`JSON.parse(localStorage.getItem('marrowPushPrimerLS') || 'null')`);
  check("app: Not now hides it and snoozes", !(await p.evaluate(`!!document.querySelector('#pushPrimer')`)) && snooze?.n === 1 && !(await p.evaluate(`window.__marrowPushMock.calls.includes('request')`)));
  // a later session after the snooze ran out
  await p.evaluate(`localStorage.setItem('marrowPushPrimerLS', JSON.stringify({ at: Date.now() - 15 * 86400000, n: 1 }))`);
  await p.goto(APP);
  await waitFor(p, `!!document.querySelector('.pauseButton')`, 20000);
  await sleep(1500);
  await play(p);
  check("app: primer again after the snooze", !!(await waitFor(p, `!!document.querySelector('#pushPrimer')`, 20000)));
  await p.evaluate(`document.querySelector('#pushPrimerAllow').click()`);
  const reg = await waitFor(p, `window.__marrowPush.registered()`, 8000);
  check("app: Allow → system prompt → register", !!reg && (await p.evaluate(`['request', 'register'].every((c) => window.__marrowPushMock.calls.includes(c))`)));
  const dev = await api("GET", "me/notifications", undefined, a);
  check("app: the server has the phone", dev.data?.devices === 1, JSON.stringify(dev.data?.devices));
  check("app: primer gone after Allow", !(await p.evaluate(`!!document.querySelector('#pushPrimer')`)));
  // pause the song (keeps the deep-link checks calm)
  await p.evaluate(`(() => { const a = document.getElementById('audioPlayer'); if (a && !a.paused) document.querySelector('.pauseButton').click(); })()`);

  // ---- 3. foreground push → toast with Open ----
  await p.evaluate(`window.__marrowPushMock.fire('pushNotificationReceived', { title: '${userB} followed you', body: 'See what they are digging up.', data: { type: 'friends' } })`);
  const toast = await waitFor(p, `(() => { const t = document.querySelector('body > .toast[data-kind="push"]'); return t && t.textContent; })()`, 4000);
  check("foreground push = a Marrow toast with its text", !!toast && toast.includes(`${userB} followed you`), toast || "");
  await shot(p, "foreground-toast.png");
  await p.evaluate(`document.querySelector('body > .toast[data-kind="push"] .toast__action').click()`);
  check("toast Open → Friends", (await waitFor(p, `${VIEW} === 'friends'`, 4000)) === true, await p.evaluate(`JSON.stringify({ v: ${VIEW}, cur: window.__marrowPush.views.current(), toasts: document.querySelectorAll('body > .toast').length })`));

  // ---- 4. taps → deep links ----
  const links = [
    [{ type: "whats-new" }, "whats-new"],
    [{ type: "stats" }, "stats"],
    [{ type: "jam" }, "jam"],
    [{ type: "admin" }, "admin"],
    [{ type: "artist", id: "UCmMsD9-lYjCKalfqZsc1JWg" }, "artist"],
    [{ type: "album", id: "MPREb_test" }, "album"],
    [{ type: "playlist", id: "PLtest" }, "playlist"],
    [{ type: "shared-playlist", id: share.token }, "shared-playlist"],
    [{ type: "blend", id: String(blend.id) }, "blend"],
    [{ type: "friends" }, "friends"],
    [{ type: "home" }, "home"],
    [{ type: "unknown-thing" }, "home"],
  ];
  for (const [data, want] of links) {
    await p.evaluate(`window.__marrowPushMock.tap(${JSON.stringify(data)})`);
    const got = await waitFor(p, `(${VIEW}) === ${JSON.stringify(want)} && ${VIEW}`, 5000);
    check(`tap ${data.type}${data.id ? " " + data.id : ""} → ${want}`, got === want, `got ${await p.evaluate(VIEW)}`);
  }
  // the shared playlist really loaded
  await p.evaluate(`window.__marrowPushMock.tap(${JSON.stringify({ type: "shared-playlist", id: share.token })})`);
  check("shared playlist page shows its title", !!(await waitFor(p, `document.querySelector('.ytm-view')?.textContent.includes('Push test bones')`, 8000)));
  // a song: plays it
  await p.evaluate(`window.__marrowPushMock.tap({ type: 'song', id: 'Kf5pXDhx5Vc', title: 'End of Beginning', artist: 'Djo' })`);
  const songId = await waitFor(p, `(() => { const h = JSON.parse(localStorage.getItem('playSongDataLS') || '[]'); return String(h[h.length - 1]) === 'yt:Kf5pXDhx5Vc' && document.getElementById('playingBarName')?.textContent.includes('End of Beginning'); })()`, 8000);
  check("tap song → it is the song in the player bar", !!songId);
  await p.evaluate(`(() => { const a = document.getElementById('audioPlayer'); if (a) a.pause(); })()`);

  // ---- 5. Settings ----
  await p.evaluate(`window.__marrowPush.views.open({ kind: 'profile' })`);
  await waitFor(p, `!!document.querySelector('#notifCategories [data-cat="recap"]')`, 6000);
  await p.evaluate(`document.querySelector('#notifMaster').scrollIntoView({ block: 'center' })`);
  await sleep(300);
  await shot(p, "settings.png");
  await p.evaluate(`document.querySelector('#notifCategories [data-cat="recap"]').click()`);
  check("setting: the five kinds (song of the day, no new releases)", (await p.evaluate(`[...document.querySelectorAll('#notifCategories [data-cat]')].map((b) => b.dataset.cat).join(',')`)) === "song_of_day,friends,recap,reminders,news");
  check("setting: Weekly recap off saved", !!(await until(async () => (await api("GET", "me/notifications", undefined, a)).data.notifications.categories.recap === false)));
  await p.evaluate(`document.querySelector('#notifQuiet').click()`);
  check("setting: quiet hours off saved", !!(await until(async () => (await api("GET", "me/notifications", undefined, a)).data.notifications.quietHours.enabled === false)));
  await p.evaluate(`document.querySelector('#notifQuiet').click()`);
  await waitFor(p, `!!document.querySelector('#notifQuietStart')`, 3000);
  await p.evaluate(`(() => { const i = document.querySelector('#notifQuietStart'); i.value = '23:15'; i.dispatchEvent(new Event('change')); })()`);
  const q = await until(async () => { const n = (await api("GET", "me/notifications", undefined, a)).data.notifications; return n.quietHours.enabled && n.quietHours.start === "23:15" && n; });
  check("setting: quiet hours start time + phone time zone saved", !!q && !!q.tz, q ? `${q.quietHours.start} ${q.tz}` : "");
  await p.evaluate(`document.querySelector('#notifMaster').click()`);
  check("setting: master off saved and the kinds hide", !!(await until(async () => (await api("GET", "me/notifications", undefined, a)).data.notifications.enabled === false)) && !(await p.evaluate(`!!document.querySelector('#notifCategories')`)));
  await p.evaluate(`document.querySelector('#notifMaster').click()`);
  await until(async () => (await api("GET", "me/notifications", undefined, a)).data.notifications.enabled === true);

  // ---- 6. Admin → Push ----
  await p.evaluate(`window.__marrowPush.views.open({ kind: 'admin', id: 'tab:push' })`);
  const tiles = await waitFor(p, `document.querySelector('[data-push="devices"] b')?.textContent`, 8000);
  check("admin: Push tab with the phones count", Number(tiles) >= 1, tiles || "");
  check("admin: says Firebase is not connected yet", await p.evaluate(`!!document.querySelector('#pushNotConfigured')`));
  await p.evaluate(`document.querySelector('#pushTestButton').click()`);
  const test = await waitFor(p, `document.querySelector('#pushTestResult')?.textContent`, 6000);
  check("admin: Send test to me answers", !!test && test.includes("isn't connected"), test || "");
  await p.evaluate(`(() => { const i = document.querySelector('#pushTitle'); i.value = 'Fresh bones'; i.dispatchEvent(new Event('input')); const b = document.querySelector('#pushBody'); b.value = 'Jams got better'; b.dispatchEvent(new Event('input')); })()`);
  check("admin: preview follows the form", (await p.evaluate(`document.querySelector('#pushPreview').textContent`)).includes("Fresh bones"));
  await p.evaluate(`document.querySelector('#pushCount').click()`);
  const reach = await waitFor(p, `document.querySelector('#pushSend') && document.querySelector('#pushReach')?.textContent.trim()`, 6000);
  check("admin: Everyone → reach counted before Send", !!reach && /\d+ listeners? · \d+ phones?/.test(reach), reach || "");
  // one listener: B gets a (fake) phone, found by name, a song found by search
  await api("POST", "me/devices", { token: "fcm-test-token-for-listener-b-xxxxxxxx", platform: "android", appVersion: "1.3.0" }, b);
  await p.evaluate(`document.querySelector('#pushToOne').click()`);
  await waitFor(p, `!!document.querySelector('#pushUserSearch')`, 3000);
  await p.evaluate(`(() => { const i = document.querySelector('#pushUserSearch'); i.value = '${userB}'; i.dispatchEvent(new Event('input')); })()`);
  const found = await waitFor(p, `!!document.querySelector('#pushUserResults [data-user="${userB}"]')`, 6000);
  check("admin: finds one listener by name (with their phones)", !!found && (await p.evaluate(`document.querySelector('#pushUserResults [data-user="${userB}"]').textContent`)).includes("1 phone"));
  await p.evaluate(`document.querySelector('#pushUserResults [data-user="${userB}"]').click()`);
  await p.evaluate(`document.querySelector('[data-open="song"]').click()`);
  await waitFor(p, `!!document.querySelector('#pushSongSearch')`, 3000);
  await p.evaluate(`(() => { const i = document.querySelector('#pushSongSearch'); i.value = 'Night'; i.dispatchEvent(new Event('input')); })()`);
  const songBtn = await waitFor(p, `document.querySelector('#pushSongResults [data-song]')?.getAttribute('data-song')`, 6000);
  check("admin: finds a song for the link", !!songBtn, songBtn || "");
  if (songBtn) await p.evaluate(`document.querySelector('#pushSongResults [data-song]').click()`);
  await p.evaluate(`document.querySelector('#pushCount').click()`);
  const reach1 = await waitFor(p, `document.querySelector('#pushReach')?.textContent.trim()`, 6000);
  check("admin: one listener → 1 listener · 1 phone", reach1 === "1 listener · 1 phone", reach1 || "");
  await shot(p, "admin-push.png");
  await p.evaluate(`document.querySelector('#pushSend').click()`);
  await p.evaluate(`document.querySelector('#pushSend').click()`); // tap again to send
  const note = await waitFor(p, `document.querySelector('#pushSentNote')?.textContent`, 6000);
  check("admin: sent to the one listener", !!note && note.includes("1 listener"), note || "");
  const row = await waitFor(p, `[...document.querySelectorAll('#pushSends li')].map((l) => l.textContent).find((t) => t.includes('${userB}'))`, 6000);
  check("admin: history lists it with its counts", !!row && row.includes("Fresh bones") && /\d+ sent · \d+ failed/.test(row), row || "");
  await shot(p, "admin-push.png");

  // ---- 4b. cold start: a tap that launched the app ----
  {
    const c = await openPage(PORT, { ...size, init: MOCK("granted", { type: "jam" }) });
    current = c;
    await login(c, a);
    check("cold start tap → opens after the app is ready", (await waitFor(c, `${VIEW} === 'jam'`, 10000)) === true, await c.evaluate(`JSON.stringify({ v: ${VIEW}, cur: window.__marrowPush.views.current(), pending: window.__marrowPush.pending(), user: !!window.__marrowPush.account.user(), locked: window.__marrowPush.account.locked(), cold: window.__marrowPushMock.cold })`));
    current = p;
    c.close();
  }

  // ---- 7. logout ----
  await p.evaluate(`window.__marrowPush.views.open({ kind: 'profile' })`);
  await waitFor(p, `!!document.querySelector('#profileLogout')`, 5000);
  await p.evaluate(`document.querySelector('#profileLogout').click()`);
  check("logout → the plugin unregisters", !!(await waitFor(p, `window.__marrowPushMock.calls.includes('unregister')`, 6000)));
  const again = (await api("POST", "auth/login", { username: userA, password: PASS })).data.token;
  const st = await api("GET", "admin/push", undefined, again);
  const mine = (await api("GET", "me/notifications", undefined, again)).data.devices;
  check("logout → the server forgot the phone", mine === 0, `devices ${mine} (all ${st.data?.devices})`);
  p.close();
} catch (e) {
  check("no crash", false, e.stack || String(e));
} finally {
  browser.close();
  try {
    execFileSync(PY, [MANAGE, "shell", "-c", `from accounts.models import User; User.objects.filter(username__startswith='e2e_push_').delete()`], { stdio: "ignore" });
  } catch {}
}
const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} passed${MOBILE ? " (phone)" : ""}`);
process.exit(passed === results.length ? 0 : 1);
