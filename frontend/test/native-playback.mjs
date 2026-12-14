// Native playback path, simulated in Chrome (phone bug 2026-12-15, Realme / Android 14, APK 1.3.0: a 10-minute
// catalog song kept restarting in its first ~30 s: time 0:22 → 0:00 with duration 0:00 → back at 0:25…; more after
// seeking to the middle and back). The app feeds catalog songs through a MediaSource with bytes from CapacitorHttp;
// this test makes the browser's range fetches look like that path and then breaks it on purpose:
//   - every /__yt/gv range answer goes through a base64 round trip + bridge delay (like CapacitorHttp)
//   - FAILS="4,9,15": those range requests (1-based count) fail with a connection reset (CDP Fetch), like a phone
//     network / a 30 s read timeout; DROPALL=1 makes every range after the 6th fail (the stream can't go on)
//   - NETTYPE=wifi (default; navigator.connection.type faked): the whole song is read ahead, like the phone on Wi-Fi
//   - a long song (QUERY, default the reported one), played 40 s, then a seek to the middle, then back to 1 s
// Counts what the listener sees: reloads (#audioPlayer src set again after the first sound), backward jumps of the
// playhead that nobody asked for, element errors, and whether it keeps playing. Pass = 0 reloads / 0 unasked
// jumps / playing at the end of each phase (DROPALL=1: at most ONE switch to the direct link, then it plays).
// Run (Django + dev server with the /__yt proxy):
//   APP=http://localhost:4398/ CDP_PORT=9820 MOBILE=1 node --experimental-websocket test/native-playback.mjs
import { launch, openPage, sleep } from "./cdp.mjs";

const APP = process.env.APP || "http://localhost:4398/";
const MOBILE = process.env.MOBILE === "1";
const QUERY = process.env.QUERY || "Tajdar-e-Haram Atif Aslam";
const FAILS = (process.env.FAILS ?? "4,9,15").split(",").filter(Boolean).map(Number);
const DROPALL = process.env.DROPALL === "1";
const NETTYPE = process.env.NETTYPE || "wifi";
const PLAY_S = Number(process.env.PLAY_S || 40);

const INIT = `(() => {
  try { Object.defineProperty(navigator, 'connection', { configurable: true, value: { type: ${JSON.stringify(NETTYPE)}, saveData: false, addEventListener() {}, removeEventListener() {} } }); } catch {}
  const log = (window.__npLog = []);
  const now = () => Math.round(performance.now());
  const mine = (el) => el && el.id === 'audioPlayer';
  const P = HTMLMediaElement.prototype;
  const sd = Object.getOwnPropertyDescriptor(P, 'src');
  Object.defineProperty(P, 'src', { configurable: true, get() { return sd.get.call(this); }, set(v) { if (mine(this)) log.push({ t: now(), k: 'src', v: String(v).slice(0, 40), at: +this.currentTime.toFixed(1) }); sd.set.call(this, v); } });
  for (const ev of ['error', 'emptied', 'waiting', 'playing']) document.addEventListener(ev, (e) => { if (mine(e.target)) log.push({ t: now(), k: ev, at: +e.target.currentTime.toFixed(1), code: e.target.error && e.target.error.code }); }, true);
  // CapacitorHttp-like cost for every range request of the audio (bridge + base64 both ways)
  const f = window.fetch;
  window.fetch = async function (input, init) {
    const url = String(input && input.url || input);
    const res = await f.call(this, input, init);
    if (!/\\/__yt\\/gv\\//.test(url) || !(init && init.headers && JSON.stringify(init.headers).includes('Range'))) return res;
    const buf = new Uint8Array(await res.arrayBuffer());
    let s = ''; for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
    const b64 = btoa(s);
    await new Promise((r) => setTimeout(r, 80 + b64.length / 15000));
    const bin = atob(b64); const out = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return new Response(out, { status: res.status, headers: res.headers });
  };
})()`;

const browser = await launch(Number(process.env.CDP_PORT || 9820));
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

// fault injection on the audio range requests
let ranges = 0, failed = 0;
await page.send("Fetch.enable", { patterns: [{ urlPattern: "*__yt/gv/*", requestStage: "Request" }] });
page.on((m) => {
  if (m.method !== "Fetch.requestPaused") return;
  const { requestId, request } = m.params;
  // only the MediaSource's range fetches (the <audio> element's own request after a switch to the direct link is
  // left alone: resourceType Media)
  const isRange = !!(request.headers.Range || request.headers.range) && m.params.resourceType !== "Media";
  if (isRange && armed) {
    ranges++;
    if (FAILS.includes(ranges) || (DROPALL && ranges > 6)) {
      failed++;
      return void page.send("Fetch.failRequest", { requestId, errorReason: "ConnectionReset" }).catch(() => {});
    }
  }
  page.send("Fetch.continueRequest", { requestId }).catch(() => {});
});
let armed = false;

const results = [];
const check = (name, ok, info = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${info ? "  " + info : ""}`);
};

await page.goto(APP);
await sleep(500);
await page.evaluate(`localStorage.clear(); localStorage.setItem('marrowModeLS', 'app');`);
await page.goto(APP);
await waitFor(`document.querySelector('#searchInput')`, 60000);
await sleep(2500);

// search the long song and play the first result
await page.evaluate(`(() => { const i = document.querySelector('#searchInput'); i.focus(); i.click(); })()`);
await sleep(500);
const INPUT = MOBILE ? "#searchPageInput" : "#searchInput";
await page.evaluate(`(() => { const i = document.querySelector('${INPUT}'); i.focus(); i.select(); })()`);
await page.send("Input.insertText", { text: QUERY });
await page.evaluate(`document.querySelector('${INPUT}').closest('form').requestSubmit()`);
// LONG=1 (default): the first result that is 9+ minutes long (the reported song is 10:16), else the first
const id = await waitFor(`(() => { const all = [...document.querySelectorAll('#searchResults .sp-songs [data-song-id^="yt:"]')]; const long = ${process.env.LONG !== "0"} && all.find((e) => /\\b(9|[1-5]\\d):\\d\\d\\b/.test(e.textContent)); const e = long || all[0]; return e && e.dataset.songId; })()`, 30000);
if (!id) throw new Error("no search result for " + QUERY);
armed = true;
await page.evaluate(`(() => { window.__npLog.length = 0; window.__npT0 = performance.now(); document.querySelector('#searchResults .sp-songs [data-song-id="${id}"]').click(); })()`);

// watch the playhead: unasked backward jumps, reloads, time playing
const watch = (seconds, label) => page.evaluate(`new Promise((done) => {
  const a = document.getElementById('audioPlayer');
  let last = a.currentTime, back = [], played = 0, first = 0;
  const t0 = performance.now(); const logFrom = window.__npLog.length;
  const iv = setInterval(() => {
    const t = a.currentTime;
    if (!a.paused && t > last && t - last < 1.5) { played += t - last; if (!first && t > 0.05) first = performance.now(); }
    if (t < last - 1.5 && !window.__npSeeking) back.push(+last.toFixed(1) + '→' + t.toFixed(1));
    window.__npSeeking = false;
    last = t;
    if (performance.now() - t0 > ${seconds * 1000}) {
      clearInterval(iv);
      const log = window.__npLog.slice(logFrom);
      done({ label: ${JSON.stringify(label)}, at: +t.toFixed(1), dur: +(a.duration || 0).toFixed(0), paused: a.paused, played: +played.toFixed(1), firstMs: first ? Math.round(first - t0) : null, back,
        srcSets: log.filter((e) => e.k === 'src').length, srcs: log.filter((e) => e.k === 'src').map((e) => e.v.slice(0, 12) + '@' + e.at),
        errors: log.filter((e) => e.k === 'error').map((e) => 'code ' + e.code + '@' + e.at), waiting: log.filter((e) => e.k === 'waiting').length,
        path: (a.currentSrc || '').startsWith('blob:') ? 'mediasource' : 'direct' });
    }
  }, 100);
})`);

const p1 = await watch(PLAY_S, "start");
console.log(JSON.stringify(p1));
// the first src set is the song itself (once); every later one is a reload
const okDirect = (p) => DROPALL ? p.srcSets <= 1 : p.srcSets === 0;
check("start: playing", !p1.paused && p1.played > PLAY_S * 0.6, `played ${p1.played} s of ${PLAY_S}, at ${p1.at} s, path ${p1.path}`);
check("start: no reload after the first load", p1.srcSets <= (DROPALL ? 2 : 1), `src sets ${p1.srcSets} ${JSON.stringify(p1.srcs)}`);
// (DROPALL: the one switch to the direct link shows 0 for a moment before the new element seeks to the second)
check("start: no unasked jump back", p1.back.length <= (DROPALL ? 1 : 0), JSON.stringify(p1.back));
check("start: no element error", p1.errors.length === 0, JSON.stringify(p1.errors));
check("duration known (not 0:00)", p1.dur > 60, `duration ${p1.dur} s`);

// seek to the middle, then back to the start (the developer's second video)
await page.evaluate(`(() => { const a = document.getElementById('audioPlayer'); window.__npSeeking = true; a.currentTime = a.duration / 2; })()`);
const p2 = await watch(15, "middle");
console.log(JSON.stringify(p2));
check("middle: playing there", !p2.paused && p2.at > p1.dur / 2 && p2.played > 5, `at ${p2.at} s, played ${p2.played} s`);
check("middle: no reload", okDirect(p2), `src sets ${p2.srcSets} ${JSON.stringify(p2.srcs)}`);
check("middle: no unasked jump back", p2.back.length === 0, JSON.stringify(p2.back));
await page.evaluate(`(() => { const a = document.getElementById('audioPlayer'); window.__npSeeking = true; a.currentTime = 1; })()`);
const p3 = await watch(PLAY_S, "back to start");
console.log(JSON.stringify(p3));
check("back: playing from the start", !p3.paused && p3.at < 1 + PLAY_S + 2 && p3.played > PLAY_S * 0.6, `at ${p3.at} s, played ${p3.played} s`);
check("back: no reload", okDirect(p3), `src sets ${p3.srcSets} ${JSON.stringify(p3.srcs)}`);
check("back: no unasked jump back", p3.back.length === 0, JSON.stringify(p3.back));
check("no element error after seeking", p2.errors.length + p3.errors.length === 0, JSON.stringify([...p2.errors, ...p3.errors]));

// the playback log (new code only; the old app has none)
const log = await page.evaluate(`window.__marrowPlayLog ? window.__marrowPlayLog() : ''`);
console.log(`\nrange requests ${ranges}, failed on purpose ${failed}`);
if (log) {
  const lines = log.split("\n");
  check("playback log records ranges, src and media events", /\[range\]/.test(log) && /\[src\]/.test(log) && /\[media\]/.test(log), `${lines.length - 1} lines`);
  if (process.env.VERBOSE) console.log(lines.slice(-60).join("\n"));
  else console.log(lines.filter((l) => /\[(src|recover|path)\]|failed|retry|moved|full/.test(l)).slice(-25).join("\n"));
} else console.log("(no playback log: old code)");
console.log(page.logs.filter((l) => /\[eq\]|\[media\]|failed/i.test(l)).slice(-12).join("\n"));
const bad = results.filter((r) => !r.ok);
console.log(`\n${results.length - bad.length}/${results.length} passed`);
browser.close();
process.exit(bad.length ? 1 : 0);
