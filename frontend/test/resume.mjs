// Refresh → the last song comes back, paused at the second where the listener stopped (playback/resume.service.ts).
// App mode (catalog song + our own song) and web mode (video player: first Play continues at the saved second).
// Run: node --experimental-websocket test/resume.mjs   (APP=http://localhost:<port>/)
import { launch, openPage, sleep } from "./cdp.mjs";

const APP = process.env.APP || "http://localhost:4280/";
const browser = await launch(9431);
const page = await openPage(browser.port, { width: 1440, height: 900 });
const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`);
};
const waitFor = async (expr, ms = 30000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await page.evaluate(expr).catch(() => null);
    if (v) return v;
    await sleep(300);
  }
  return null;
};
const bar = `document.getElementById('playingBarName')?.textContent.trim()`;
const audio = `(() => { const a = document.getElementById('audioPlayer'); return { t: a.currentTime, paused: a.paused, d: a.duration }; })()`;
const search = async (q) => {
  await page.evaluate(`(() => { const i = document.querySelector('#searchInput'); i.value = ${JSON.stringify(q)}; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await waitFor(`document.querySelectorAll('.App__search-results [data-song-id]').length > 3`);
};
// A throwaway account, so the test never touches the shared local "guest" (= the developer's own browser)
const API = "http://localhost:8000/api/v1";
const user = `e2e_resume_${Date.now().toString(36)}`;
const { token } = await (await fetch(`${API}/auth/signup`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: user, password: "bones-and-beats-42" }) })).json();
const start = async (mode) => {
  await page.goto(APP);
  await sleep(800);
  await page.evaluate(`localStorage.clear(); localStorage.setItem('marrowModeLS', '${mode}'); localStorage.setItem('marrowTokenLS', '${token}')`);
  await page.goto(APP);
  await waitFor(`document.getElementById('audioPlayer')`);
  await sleep(1500);
};

// ---- App mode: a catalog song
await start("app");
check("first visit: song 1 ready (nothing to resume)", /Night Changes/i.test((await page.evaluate(bar)) || ""), await page.evaluate(bar));
await search("kesariya arijit");
const picked = await page.evaluate(`(() => { const c = [...document.querySelectorAll('.App__search-results [data-song-id]')].find(e => e.dataset.songId.startsWith('yt:')); c.click(); return { id: c.dataset.songId, name: c.querySelector('h3, .App__card-title, b')?.textContent.trim() }; })()`);
await waitFor(`document.getElementById('audioPlayer').currentTime > 14`, 60000);
const before = await page.evaluate(audio);
await page.goto(APP); // refresh
await waitFor(`document.getElementById('audioPlayer')`);
const nameAfter = await waitFor(`(() => { const t = ${bar}; return t && !/Night Changes/i.test(t) && t; })()`, 15000);
check("app: refresh shows the last song", !!nameAfter, `${picked.id} → bar "${nameAfter}"`);
const after = await waitFor(`(() => { const a = document.getElementById('audioPlayer'); return a.duration > 0 && a.currentTime > 5 && { t: a.currentTime, paused: a.paused }; })()`, 30000);
check("app: paused at the saved second", !!after && after.paused && Math.abs(after.t - before.t) < 5, after ? `saved ~${before.t.toFixed(1)} → ${after.t.toFixed(1)}, paused=${after.paused}` : "no position");
await page.evaluate(`document.querySelector('.pauseButton').click()`);
const resumed = await waitFor(`(() => { const a = document.getElementById('audioPlayer'); return !a.paused && a.currentTime > ${Math.max(0, before.t - 5)} && a.currentTime; })()`, 30000);
check("app: Play continues from there", !!resumed, resumed ? `t=${resumed.toFixed(1)}` : "");

// ---- App mode: our own song
const local = await page.evaluate(`(() => { const c = [...document.querySelectorAll('[data-song-id]')].find(e => /^\\d+$/.test(e.dataset.songId) && e.dataset.songId !== '1'); c.click(); return c.dataset.songId; })()`);
await waitFor(`document.getElementById('audioPlayer').currentTime > 9`, 30000);
const lb = await page.evaluate(audio);
await page.goto(APP);
const la = await waitFor(`(() => { const a = document.getElementById('audioPlayer'); return a.duration > 0 && a.currentTime > 4 && { t: a.currentTime, paused: a.paused }; })()`, 30000);
const lastId = await page.evaluate(`JSON.parse(localStorage.getItem('playSongDataLS')).slice(-1)[0]`);
check("app: own song resumes too", !!la && String(lastId) === local && Math.abs(la.t - lb.t) < 5, la ? `song ${local}: ${lb.t.toFixed(1)} → ${la.t.toFixed(1)}` : "");

// ---- server copy: the position is in the account's preferences
await sleep(1500); // the debounced PATCH
const prefs = await (await fetch(`${API}/me/preferences`, { headers: { Authorization: `Token ${token}` } })).json();
check("saved on the server (preferences.resume)", prefs.preferences?.resume?.id === local, JSON.stringify(prefs.preferences?.resume || {}).slice(0, 90));

// ---- Web mode: video player
await start("web");
await waitFor(`[...document.querySelectorAll('#onlineRows [data-song-id]')].some(e => e.dataset.songId.startsWith('itunes:'))`, 30000);
await page.evaluate(`(() => { const c = [...document.querySelectorAll('#onlineRows [data-song-id]')].find(e => e.dataset.songId.startsWith('itunes:')); c.click(); })()`);
const webPicked = await waitFor(`(() => { const t = ${bar}; return t && !/Night Changes/i.test(t) && t; })()`, 10000);
await waitFor(`(() => { const [m, s] = document.getElementById('current-time').textContent.split(':').map(Number); return m * 60 + s >= 12; })()`, 45000);
await page.goto(APP);
const webName = await waitFor(`(() => { const t = ${bar}; return t && !/Night Changes/i.test(t) && t; })()`, 15000);
check("web: refresh shows the last song", !!webName && webName === webPicked, `${webPicked} → ${webName}`);
await page.evaluate(`document.querySelector('.pauseButton').click()`);
const webT = await waitFor(`(() => { const [m, s] = document.getElementById('current-time').textContent.split(':').map(Number); return document.body.classList.contains('is-playing') && m * 60 + s >= 9 && document.getElementById('current-time').textContent; })()`, 30000);
check("web: Play continues at the saved second", !!webT, webT || "");

await fetch(`${API}/auth/logout`, { method: "POST", headers: { Authorization: `Token ${token}` } });
console.log(`\n${results.filter(Boolean).length}/${results.length} passed  (throwaway user ${user}; delete e2e_* users in admin)`);
await browser.close();
process.exit(results.every(Boolean) ? 0 : 1);
