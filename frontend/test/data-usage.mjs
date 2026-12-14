// Data usage (user report 2026-12-14, Android app: "the app eats too much internet"). Measures the bytes the app
// moves over the network (CDP Network: encodedDataLength per request = headers + body as sent on the wire, also
// for requests cut short), grouped by kind, for four scenarios in App mode:
//   a) cold start → home fully loaded, scroll the home to the end
//   b) play 3 songs for PLAY_S seconds each, skipping to the next (Next button) after each
//   c) open an artist (from search), an album (from the artist page), a search
//   d) idle IDLE_S seconds on the home with the song paused
// Kinds: audio (googlevideo via /__yt/gv, Cloudinary, previews), images (covers), catalog (/__yt/music + /__yt/www),
// api (Django), lyrics (Django /lyrics + lrclib), cdn (fonts / icon CSS from a CDN), github (recipe, update checks,
// bundle manifest), other. "app files" (the JS / CSS / art served by the dev server) are listed apart and NOT in the
// totals: in the Android app they are inside the APK / OTA bundle (no internet).
// Env: APP (dev server with the /__yt proxy), CDP_PORT, MOBILE=1 (390×844 phone), SAVER=1 (Data saver on),
// NETTYPE=cellular|wifi|unknown (what navigator.connection.type says; default cellular), SCEN=a,b,c,d,
// PLAY_S=60, IDLE_S=300, JSON=<file> (writes the per-kind numbers), VERBOSE=1 (biggest requests per scenario).
// Uses a throwaway du_* account (API = the Django the app talks to, DB = its SQLite COPY: the account is marked
// verified there).
// Run: APP=http://localhost:4397/ API=http://localhost:8097/api/v1 CDP_PORT=9771 node --experimental-websocket test/data-usage.mjs
import { writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { execFileSync } from "node:child_process";
import { launch, openPage, sleep } from "./cdp.mjs";

const APP = process.env.APP || "http://localhost:4397/";
const MOBILE = process.env.MOBILE === "1";
const SAVER = process.env.SAVER === "1";
const NETTYPE = process.env.NETTYPE || "cellular";
const SCEN = (process.env.SCEN || "a,b,c,d,e").split(",");
const PLAY_S = Number(process.env.PLAY_S || 60);
const IDLE_S = Number(process.env.IDLE_S || 300);
const appOrigin = new URL(APP).origin;
const API = process.env.API || "http://localhost:8097/api/v1";
// a throwaway account (production builds show the Log in screen without one)
const username = `du_${Date.now().toString(36)}`;
const signup = await fetch(`${API}/auth/signup`, {
  method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ username, password: "data-Pass-1234!" }),
}).then((r) => r.json());
// every account must verify its email before the app opens: mark this one verified in the DB COPY (DB=…)
if (process.env.DB) execFileSync("sqlite3", [process.env.DB, `UPDATE accounts_user SET email_verified_at = datetime('now'), email = '${username}@example.com' WHERE username = '${username}'`]);
const token = signup.token || signup.data?.token;
if (!token) throw new Error("signup failed: " + JSON.stringify(signup));

// navigator.connection.type as on a phone (desktop Chrome has no type)
const INIT = `(() => {
  try {
    const c = navigator.connection;
    if (c && ${JSON.stringify(NETTYPE)} !== 'unknown') Object.defineProperty(c, 'type', { configurable: true, get: () => ${JSON.stringify(NETTYPE)} });
  } catch {}
})()`;

const browser = await launch(Number(process.env.CDP_PORT || 9771));
const page = await openPage(browser.port, MOBILE ? { width: 390, height: 844, mobile: true, init: INIT } : { width: 1440, height: 900, init: INIT });
await page.send("Network.setCacheDisabled", { cacheDisabled: false });
// a real phone's pixel ratio (covers are sized by it; cdp.mjs opens pages at 1×). Before 2026-12-14 covers were 544 px
// whatever the ratio, so the "before" numbers don't depend on it.
const DPR = Number(process.env.DPR || (MOBILE ? 2.75 : 1));
if (DPR !== 1) await page.send("Emulation.setDeviceMetricsOverride", MOBILE ? { width: 390, height: 844, deviceScaleFactor: DPR, mobile: true } : { width: 1440, height: 900, deviceScaleFactor: DPR, mobile: false });
const waitFor = async (expr, ms = 30000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await page.evaluate(expr).catch(() => null);
    if (v) return v;
    await sleep(250);
  }
  return null;
};

function kindOf(url, type) {
  let u;
  try { u = new URL(url); } catch { return "other"; }
  const p = u.pathname;
  if (u.origin === appOrigin) {
    if (p.startsWith("/__yt/gv/")) return "audio";
    if (p.startsWith("/__yt/")) return "catalog";
    return "app files";
  }
  if (/:(8\d{3})$/.test(u.host) && u.hostname === "localhost" || /fly\.dev$/.test(u.hostname)) return /\/lyrics/.test(p) ? "lyrics" : "api";
  if (/lrclib|lyrics/.test(u.hostname)) return "lyrics";
  if (/googlevideo\.com$/.test(u.hostname) || /\/video\/upload\//.test(p) || /\.(mp3|m4a|aac|ogg|opus)$/i.test(p) || type === "Media") return "audio";
  if (/github/.test(u.hostname)) return "github";
  if (/fonts\.(googleapis|gstatic)\.com|cdnjs|jsdelivr|unpkg|fontawesome/.test(u.hostname)) return "cdn";
  if (type === "Image" || /ytimg|ggpht|googleusercontent|mzstatic|cloudinary/.test(u.hostname)) return "images";
  if (/youtube\.com$/.test(u.hostname)) return "catalog";
  return "other";
}

// requestId → {url, kind, bytes}
const reqs = new Map();
let current = null; // the scenario being measured
page.on((m) => {
  const p = m.params || {};
  if (m.method === "Network.requestWillBeSent") {
    if (p.request.url.startsWith("data:") || p.request.url.startsWith("blob:")) return;
    // a redirect reuses the id: count the first leg's bytes too
    const old = reqs.get(p.requestId);
    reqs.set(p.requestId, { url: p.request.url, kind: kindOf(p.request.url, p.type), bytes: old?.bytes || 0, data: old?.data || 0, scen: current, done: false });
  } else if (m.method === "Network.dataReceived") {
    const r = reqs.get(p.requestId);
    if (r) r.data += p.encodedDataLength || 0;
  } else if (m.method === "Network.loadingFinished" || m.method === "Network.loadingFailed") {
    const r = reqs.get(p.requestId);
    if (r) {
      r.bytes += Math.max(p.encodedDataLength || 0, r.data); r.done = true; r.data = 0;
      // the dev proxy asks the catalog for uncompressed answers; the phone (CapacitorHttp) gets them gzipped:
      // count what the phone would get (body gzipped + ~600 B headers)
      if (r.kind === "catalog" && m.method === "Network.loadingFinished") {
        r.pending = page.send("Network.getResponseBody", { requestId: p.requestId }).then((b) => {
          const body = b.base64Encoded ? Buffer.from(b.body, "base64") : Buffer.from(b.body);
          r.bytes = gzipSync(body).length + 600;
        }, () => {});
      }
    }
  } else if (m.method === "Network.requestServedFromCache") {
    const r = reqs.get(p.requestId);
    if (r) r.cached = true;
  }
});
const KINDS = ["audio", "images", "catalog", "api", "lyrics", "cdn", "github", "other"];
const totals = {};
async function close(scen) {
  await Promise.all([...reqs.values()].map((r) => r.pending));
  const t = Object.fromEntries([...KINDS, "app files"].map((k) => [k, { bytes: 0, n: 0 }]));
  for (const r of reqs.values()) {
    if (r.scen !== scen) continue;
    const b = r.bytes + (r.done ? 0 : r.data); // still running: what came so far
    t[r.kind].bytes += b;
    t[r.kind].n++;
  }
  t.total = { bytes: KINDS.reduce((a, k) => a + t[k].bytes, 0), n: KINDS.reduce((a, k) => a + t[k].n, 0) };
  t.cacheHits = [...reqs.values()].filter((r) => r.scen === scen && r.cached && r.kind !== "app files").length;
  totals[scen] = t;
  if (process.env.VERBOSE) {
    const big = [...reqs.values()].filter((r) => r.scen === scen && r.kind !== "app files").sort((a, b) => (b.bytes + b.data) - (a.bytes + a.data)).slice(0, 12);
    for (const r of big) console.log(`      ${((r.bytes + r.data) / 1024).toFixed(0).padStart(6)} KB  ${r.kind.padEnd(8)} ${r.url.slice(0, 130)}`);
    const counts = {};
    for (const r of reqs.values()) if (r.scen === scen && r.kind !== "app files") { const k = r.url.replace(/\?.*/, "").replace(/\/gv\/[^/]+.*/, "/gv/…").slice(0, 90); counts[k] = (counts[k] || 0) + 1; }
    console.log("      most asked: " + Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, n]) => `${n}× ${k}`).join(" | "));
  }
  const kb = (b) => (b / 1024 / 1024).toFixed(2) + " MB";
  console.log(`${scen.padEnd(14)} total ${kb(t.total.bytes).padStart(9)} (${t.total.n} req)  ` + KINDS.filter((k) => t[k].n).map((k) => `${k} ${kb(t[k].bytes)}/${t[k].n}`).join("  ") + `   [app files ${kb(t["app files"].bytes)}; ${t.cacheHits} from the HTTP cache]`);
}
const begin = (s) => { current = s; };

// ---- a) cold start → home loaded → scroll to the end ----
await page.goto(APP);
await sleep(500);
await page.evaluate(`localStorage.clear(); localStorage.setItem('marrowModeLS', 'app'); localStorage.setItem('marrowTokenLS', ${JSON.stringify(token)});` + (SAVER ? `localStorage.setItem('marrowDataSaverLS', '1');` : ""));
await page.send("Network.clearBrowserCache");
reqs.clear();
begin("a cold start");
const t0 = Date.now();
await page.goto(APP);
const cards = await waitFor(`document.querySelectorAll('#onlineRows [data-song-id^="yt:"], .App__section-grid-item[data-song-id^="yt:"]').length >= 6`, 60000);
if (!cards) { console.log("FAIL: no catalog songs on the home"); browser.close(); process.exit(1); }
await sleep(4000);
// scroll the home to the end, a screen at a time (the main view scrolls, not the document)
for (let i = 0; i < 60; i++) {
  const end = await page.evaluate(`(() => { const s = document.querySelector('.App__main-view') || document.scrollingElement; const before = s.scrollTop; s.scrollBy(0, innerHeight * 0.8); return s.scrollTop === before; })()`);
  await sleep(700);
  if (end) break;
}
await sleep(6000);
console.log(`(home loaded + scrolled in ${((Date.now() - t0) / 1000).toFixed(0)} s)`);
await close("a cold start");
await page.evaluate(`(document.querySelector('.App__main-view') || document.scrollingElement).scrollTo(0, 0)`);

// ---- b) play 3 songs, PLAY_S s each, Next after each; then autoplay (the 4th song runs to its end) ----
// Smoothness guard (user rule: saving data must never make playback worse): time to first sound after the tap,
// after each Next and after the autoplay, on the 4g profile (THROTTLE=none to switch off).
const NETS = { "4g": { latency: 150, downloadThroughput: 9e6 / 8, uploadThroughput: 3e6 / 8 }, none: null };
const THROTTLE = NETS[process.env.THROTTLE || "4g"];
// resolves with ms from now until #audioPlayer plays a NEW song (src changed or restarted) and its playhead moves
const SOUND = (trigger) => `new Promise((done) => {
  const a = document.getElementById('audioPlayer');
  let t0 = performance.now(); const before = a.currentSrc; let last = -1;
  a.addEventListener('ended', () => { t0 = performance.now(); }, { once: true }); // autoplay: from the end of the song
  ${trigger};
  const iv = setInterval(() => {
    const t = a.currentTime;
    if (!a.paused && a.currentSrc !== before && t > 0.05 && last >= 0 && t > last) { clearInterval(iv); done(Math.round(performance.now() - t0)); }
    last = a.currentSrc !== before ? t : -1;
    if (performance.now() - t0 > 40000) { clearInterval(iv); done(null); }
  }, 50);
})`;
const startTimes = [];
if (SCEN.includes("b")) {
  begin("b play 3×" + PLAY_S + "s");
  if (THROTTLE) await page.send("Network.emulateNetworkConditions", { offline: false, ...THROTTLE });
  startTimes.push(["tap", await page.evaluate(SOUND(`[...document.querySelectorAll('.App__section-grid-item[data-song-id^="yt:"]:not(.hv-marker):not(.hv-flow-item)')].find((c) => { const r = c.getBoundingClientRect(); return r.width > 40 && r.height > 40; }).click()`))]);
  for (let i = 0; i < 3; i++) {
    await sleep(PLAY_S * 1000);
    startTimes.push(["next" + (i + 1), await page.evaluate(SOUND(`document.querySelector('.forwardButton').click()`))]);
  }
  // autoplay: let the 4th song play 20 s, jump to 3 s before its end and time ended → next song's first sound
  await sleep(20000);
  startTimes.push(["autoplay", await page.evaluate(SOUND(`(() => { const a = document.getElementById('audioPlayer'); a.currentTime = Math.max(0, a.duration - 3); })()`))]);
  await sleep(5000);
  await page.evaluate(`document.getElementById('audioPlayer').pause()`);
  await sleep(2000);
  await page.send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  console.log(`(time to first sound, ms: ${startTimes.map(([k, v]) => `${k} ${v}`).join(", ")})`);
  await close("b play 3×" + PLAY_S + "s");
}

// ---- c) search → artist → album ----
if (SCEN.includes("c")) {
  begin("c browse");
  await page.evaluate(`document.getElementById('audioPlayer').pause()`);
  await page.evaluate(`(() => { const i = document.querySelector('#searchInput'); i && (i.focus(), i.click()); })()`);
  await sleep(700);
  const INPUT = MOBILE ? "#searchPageInput" : "#searchInput";
  await page.evaluate(`(() => { const i = document.querySelector('${INPUT}') || document.querySelector('#searchInput'); i.focus(); i.value = ''; })()`);
  await page.send("Input.insertText", { text: "arijit singh" });
  await sleep(300);
  await page.evaluate(`(() => { const i = document.querySelector('${INPUT}') || document.querySelector('#searchInput'); i.closest('form').requestSubmit(); })()`);
  const res = await waitFor(`document.querySelector('#searchResults [data-group="Artists"] [app-collection-card]') ? true : null`, 30000);
  await sleep(2500);
  let artist = null, album = null;
  if (res) {
    await page.evaluate(`document.querySelector('#searchResults [data-group="Artists"] [app-collection-card]').click()`);
    artist = await waitFor(`document.querySelector('.ytm-hero--artist h1')?.textContent`, 20000);
    await sleep(3000);
    await page.evaluate(`(() => { const v = document.querySelector('.ytm-view'); v && v.scrollBy && v.scrollBy(0, 2000); })()`);
    await sleep(1500);
    await page.evaluate(`document.querySelector('.ytm-view [app-collection-card]')?.click()`);
    album = await waitFor(`document.querySelectorAll('.ytm-view .ytm-track').length > 0 && document.querySelector('.ytm-hero h1')?.textContent`, 20000);
    await sleep(3000);
  }
  console.log(`(search ${!!res}, artist ${artist}, album ${album})`);
  await close("c browse");
  await page.evaluate(`document.querySelector('#homebutton')?.click()`);
}

// ---- d) idle on the home, paused ----
if (SCEN.includes("d")) {
  await page.evaluate(`document.querySelector('#homebutton')?.click(); document.getElementById('audioPlayer').pause()`);
  await sleep(2000);
  begin("d idle " + IDLE_S + "s");
  await sleep(IDLE_S * 1000);
  await close("d idle " + IDLE_S + "s");
}

// ---- e) reopen the app (a new launch a few minutes later: same storage + HTTP cache) ----
if (SCEN.includes("e")) {
  begin("e reopen");
  await page.goto(APP);
  await waitFor(`document.querySelectorAll('.App__section-grid-item[data-song-id^="yt:"]').length >= 6`, 60000);
  await sleep(8000);
  await close("e reopen");
}

const all = Object.values(totals).reduce((a, t) => a + t.total.bytes, 0);
console.log(`ALL ${(all / 1024 / 1024).toFixed(2)} MB  (${MOBILE ? "phone 390" : "desktop 1440"} @${DPR}x, net ${NETTYPE}, data saver ${SAVER ? "on" : "off"})`);
const used = await page.evaluate(`window.__marrowDataUsed ? window.__marrowDataUsed() : null`).catch(() => null);
if (used) console.log(`app's own counter: ${JSON.stringify(used)}`);
console.log(page.logs.filter((l) => /EXC|error/i.test(l)).slice(-8).join("\n"));
if (process.env.JSON) writeFileSync(process.env.JSON, JSON.stringify({ mobile: MOBILE, saver: SAVER, net: NETTYPE, totals, startTimes }, null, 1));
browser.close();
process.exit(0);
