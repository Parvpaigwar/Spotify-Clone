// Next song on a phone-like profile (user report 2026-12-27, Android app 1.3.1 + OTA, App mode: "when the song
// changes it doesn't play at once — the next song takes 10–18 seconds", Now Playing at 0:00 / 0:00 with the loading
// ring, Up next from a playlist). Desktop Next is ~0.2 s; this test makes Chrome behave like the app:
//   - every audio range goes through window.__marrowNativeHttp (byte-stream.ts uses it instead of fetch): a
//     CapacitorHttp-like call = NOT cancellable, a bridge delay of 150–300 ms, base64 both ways (size cost);
//   - every catalog / player call (/__yt/music, /__yt/www) gets the same 150–300 ms bridge delay;
//   - CDP network throttling (NET=4g 9 Mbps / slow 1.6 Mbps, 150 ms latency / weak 1 Mbps, 300 ms) + CPU 4×;
//     NETTYPE=unknown (default: the Android WebView may not report Wi-Fi) | cellular | wifi.
// Measures time to first sound (playhead really moving on the NEW song) after: tap a song (radio queue; informational:
// it also pays the app's first lookups), Next after 25 s, a quick Next after 4 s, a tap on a later Up next row (its
// link not resolved yet; +1.5 s allowed), autoplay (song ends). Pass = each ≤ MAX_MS (4g 2500, slow 3000, weak 4000).
// Run (Django + dev server with the /__yt proxy):
//   APP=http://localhost:4403/ CDP_PORT=9860 MOBILE=1 NET=weak NETTYPE=wifi node --experimental-websocket test/next-song.mjs
import { launch, openPage, sleep } from "./cdp.mjs";

const APP = process.env.APP || "http://localhost:4403/";
const MOBILE = process.env.MOBILE === "1";
const NETTYPE = process.env.NETTYPE || "unknown";
const MAX_MS = Number(process.env.MAX_MS || ({ slow: 3000, weak: 4000 }[process.env.NET] ?? 2500));
const CPU = Number(process.env.CPU || 4);
const ROUNDS = Number(process.env.ROUNDS || 1);
const NET = {
  "4g": { latency: 150, downloadThroughput: 9e6 / 8, uploadThroughput: 3e6 / 8 },
  slow: { latency: 150, downloadThroughput: 1.6e6 / 8, uploadThroughput: 750e3 / 8 },
  weak: { latency: 300, downloadThroughput: 1e6 / 8, uploadThroughput: 500e3 / 8 }, // weak Wi-Fi / one bar
  none: null,
}[process.env.NET || "4g"];

const INIT = `(() => {
  try { Object.defineProperty(navigator, 'connection', { configurable: true, value: { type: ${JSON.stringify(NETTYPE)}, saveData: false, addEventListener() {}, removeEventListener() {} } }); } catch {}
  const bridge = () => new Promise((r) => setTimeout(r, 150 + Math.random() * 150));
  const f = window.fetch;
  window.__nsCalls = 0;
  // CapacitorHttp for the audio ranges: never cancelled, bridge delay, base64 round trip
  window.__marrowNativeHttp = async (req) => {
    window.__nsCalls++;
    await bridge();
    const res = await f(req.url, { credentials: 'omit', headers: req.headers });
    const buf = new Uint8Array(await res.arrayBuffer());
    let s = ''; for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
    const b64 = btoa(s);
    await new Promise((r) => setTimeout(r, b64.length / 15000)); // evaluateJavascript of a big string
    const headers = {}; res.headers.forEach((v, k) => (headers[k] = v));
    return { status: res.status, headers, data: b64 };
  };
  // catalog / player calls through CapacitorHttp: the same bridge delay
  window.fetch = async function (input, init) {
    const url = String((input && input.url) || input);
    if (/\\/__yt\\/(music|www)\\//.test(url)) await bridge();
    return f.call(this, input, init);
  };
})()`;

const browser = await launch(Number(process.env.CDP_PORT || 9860));
const page = await openPage(browser.port, MOBILE ? { width: 390, height: 844, mobile: true, init: INIT } : { width: 1440, height: 900, init: INIT });
const waitFor = async (expr, ms = 30000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await page.evaluate(expr).catch(() => null);
    if (v) return v;
    await sleep(250);
  }
  return null;
};

await page.goto(APP);
await sleep(500);
await page.evaluate(`localStorage.clear(); localStorage.setItem('marrowModeLS', 'app');`);
await page.goto(APP);
const cards = await waitFor(`document.querySelectorAll('.App__section-grid-item[data-song-id^="yt:"]:not(.hv-marker)').length >= 6`, 60000);
if (!cards) throw new Error("no catalog songs on the home");
await sleep(3000);
if (NET) await page.send("Network.emulateNetworkConditions", { offline: false, ...NET });
await page.send("Emulation.setCPUThrottlingRate", { rate: CPU });

// ms from the trigger until #audioPlayer plays a NEW song and its playhead moves (autoplay: from 'ended')
const SOUND = (trigger) => `new Promise((done) => {
  const a = document.getElementById('audioPlayer');
  let t0 = performance.now(); const before = a.currentSrc; let last = -1;
  const logFrom = (window.__marrowPlayLog ? window.__marrowPlayLog() : '').split('\\n').length;
  a.addEventListener('ended', () => { t0 = performance.now(); }, { once: true });
  ${trigger};
  const iv = setInterval(() => {
    const t = a.currentTime;
    const fin = (ms) => { clearInterval(iv); const log = (window.__marrowPlayLog ? window.__marrowPlayLog() : '').split('\\n').slice(Math.max(0, logFrom - 1), logFrom + 16); done({ ms, log }); };
    if (!a.paused && a.currentSrc !== before && t > 0.05 && last >= 0 && t > last) return fin(Math.round(performance.now() - t0));
    last = a.currentSrc !== before ? t : -1;
    if (performance.now() - t0 > 40000) fin(null);
  }, 50);
})`;

const results = [];
const times = [];
async function measure(name, trigger) {
  const r = await page.evaluate(SOUND(trigger));
  times.push([name, r.ms]);
  // (an Up next row further down also needs its /player lookup: 1.5 s more)
  const ok = r.ms !== null && (r.ms <= MAX_MS + (name.startsWith("tap the") ? 1500 : 0) || name === "tap a song");
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}: ${r.ms === null ? "no sound in 40 s" : r.ms + " ms"}`);
  if (!ok || process.env.VERBOSE) console.log("   " + r.log.join("\n   "));
  if (r.ms === null) console.log(page.logs.filter((l) => /No audio|failed|error/i.test(l)).slice(-8).join("\n"));
}
const NEXT = `document.querySelector('.forwardButton').click()`;
const ROW = `.App__queue-list .App__queue-row[data-song-id] .App__queue-play`;

await measure("tap a song", `[...document.querySelectorAll('.App__section-grid-item[data-song-id^="yt:"]:not(.hv-marker):not(.hv-flow-item)')].find((c) => { const r = c.getBoundingClientRect(); return r.width > 40 && r.height > 40; }).click()`);
for (let round = 0; round < ROUNDS; round++) {
  const tag = ROUNDS > 1 ? ` #${round + 1}` : "";
  await sleep(25000);
  await measure("Next after 25 s" + tag, NEXT);
  await sleep(4000);
  await measure("quick Next after 4 s" + tag, NEXT);
  await sleep(6000);
  // a later Up next row: its link is not resolved ahead
  if (!(await page.evaluate(`!!document.querySelector('${ROW}')`))) {
    await page.evaluate(`(document.querySelector('.function .music') || document.querySelector('.App__now-menu-toggle')).click()`);
    await sleep(800);
    await page.evaluate(`(() => { const b = [...document.querySelectorAll('.App__now-menu button')].find((x) => /queue/i.test(x.textContent)); b && b.click(); })()`);
    await waitFor(`!!document.querySelector('${ROW}')`, 8000);
  }
  const has = await page.evaluate(`document.querySelectorAll('${ROW}').length`);
  if (has >= 4) await measure("tap the 4th Up next row" + tag, `document.querySelectorAll('${ROW}')[3].click()`);
  else console.log(`(skipped the Up next tap: ${has} rows)`);
  await sleep(20000);
  await measure("autoplay (song ends)" + tag, `(() => { const a = document.getElementById('audioPlayer'); if (a.duration) a.currentTime = Math.max(0, a.duration - 3); })()`);
}
await sleep(3000);
const calls = await page.evaluate(`window.__nsCalls`);
await page.evaluate(`document.getElementById('audioPlayer').pause()`);
console.log(`\ntime to first sound (ms, NET=${process.env.NET || "4g"} NETTYPE=${NETTYPE} CPU ${CPU}×): ${times.map(([k, v]) => `${k} ${v}`).join(", ")}`);
console.log(`native range calls: ${calls}`);
const bad = results.filter((r) => !r.ok);
console.log(`${results.length - bad.length}/${results.length} passed`);
browser.close();
process.exit(bad.length ? 1 : 0);
