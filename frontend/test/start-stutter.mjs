// Start stutter (user report 2026-12-14, Android app: "songs I have NOT played before play ~1 s, stop, play 1 s,
// stop… for the first 20–30 s"). Measures, for fresh (never played) catalog songs in App mode, what the listener
// hears in the first WINDOW seconds after tapping a song:
//   first  = ms from the tap until the playhead really moves
//   stalls = times the playhead stopped for > 250 ms while the song should be playing (sampled every 100 ms, so it
//            also catches stalls the element doesn't report as 'waiting')
//   stallMs = total time stopped after the first sound
//   pauses / seeks / loads = calls on #audioPlayer after the first sound (a pause/play or reload loop shows here)
//   gv = audio bytes requests in that window (who competes with the song: warmer, analysis, MediaSource, …)
// Cases: equalizer off (plain <audio>), equalizer on through the MediaSource (what the app does: marrowEqBytesLS=1
// forces it in the browser), balance only (MediaSource too). Network: CDP throttling (default 4G-ish 9 Mbps and a
// slow 1.6 Mbps, 150 ms latency) + CPU 4×. NATIVE=1 adds a CapacitorHttp-like cost to the MediaSource fetches
// (base64 round trip + bridge delay per range) by wrapping window.fetch for /__yt/gv range requests.
// Since 2026-12-14 every catalog song goes through the MediaSource (byte-stream.ts), so "off" = equalizer off.
// Fails if any case has more than MAX_STALLS stalls or more than MAX_STALL_MS stopped, or a pause/seek/load loop
// (more than one reload after the first sound, a pause that isn't part of a reload, more than one seek).
// Run (Django + dev server with the /__yt proxy):
//   APP=http://localhost:4391/ CDP_PORT=9691 node --experimental-websocket test/start-stutter.mjs
//   CASES=off,eq,balance NETS=4g,slow SONGS=2 WINDOW=30 node --experimental-websocket test/start-stutter.mjs
import { launch, openPage, sleep } from "./cdp.mjs";

const APP = process.env.APP || "http://localhost:4391/";
const WINDOW = Number(process.env.WINDOW || 30);
const SONGS = Number(process.env.SONGS || 2);
const CASES = (process.env.CASES || "off,eq,balance").split(",");
const NETS = (process.env.NETS || "4g,slow").split(",");
const CPU = Number(process.env.CPU || 4);
const MAX_STALLS = Number(process.env.MAX_STALLS ?? 1);
const MAX_STALL_MS = Number(process.env.MAX_STALL_MS ?? 1500);
const NET = {
  "4g": { latency: 150, downloadThroughput: (9e6 / 8), uploadThroughput: (3e6 / 8) },
  slow: { latency: 150, downloadThroughput: (1.6e6 / 8), uploadThroughput: (750e3 / 8) },
  none: null,
};
const browser = await launch(Number(process.env.CDP_PORT || 9691));

// Instrumentation injected before the app: every call that changes #audioPlayer's playback, with a short stack
const INIT = `(() => {
  const log = (window.__stLog = []);
  const now = () => Math.round(performance.now());
  const mine = (el) => el && el.id === 'audioPlayer';
  const where = () => (new Error().stack || '').split('\\n').slice(3, 6).map((s) => s.trim().replace(/^at /, '').replace(/https?:\\/\\/[^ )]+\\//g, '')).join(' < ');
  const P = HTMLMediaElement.prototype;
  for (const fn of ['pause', 'play', 'load']) {
    const orig = P[fn];
    P[fn] = function (...a) { if (mine(this)) log.push({ t: now(), k: fn, at: +this.currentTime.toFixed(2), why: where() }); return orig.apply(this, a); };
  }
  const ct = Object.getOwnPropertyDescriptor(P, 'currentTime');
  Object.defineProperty(P, 'currentTime', { configurable: true, get() { return ct.get.call(this); }, set(v) { if (mine(this)) log.push({ t: now(), k: 'seek', to: +Number(v).toFixed(2), at: +ct.get.call(this).toFixed(2), why: where() }); ct.set.call(this, v); } });
  const sd = Object.getOwnPropertyDescriptor(P, 'src');
  Object.defineProperty(P, 'src', { configurable: true, get() { return sd.get.call(this); }, set(v) { if (mine(this)) log.push({ t: now(), k: 'src', v: String(v).slice(0, 60) }); sd.set.call(this, v); } });
  for (const ev of ['waiting', 'stalled', 'playing', 'pause', 'seeking', 'emptied', 'error']) {
    document.addEventListener(ev, (e) => { if (mine(e.target)) { const b = e.target.buffered; log.push({ t: now(), k: 'ev:' + ev, at: +e.target.currentTime.toFixed(2), buf: b.length ? +(b.end(b.length - 1) - e.target.currentTime).toFixed(1) : 0, rs: e.target.readyState }); } }, true);
  }
  // NATIVE=1: what CapacitorHttp costs on a phone for one range (bridge + base64 encode/decode of the body)
  if (${process.env.NATIVE === "1"}) {
    const f = window.fetch;
    window.fetch = async function (input, init) {
      const url = String(input && input.url || input);
      const res = await f.call(this, input, init);
      if (!/\\/__yt\\/gv\\//.test(url) || !(init && init.headers && JSON.stringify(init.headers).includes('Range'))) return res;
      const buf = new Uint8Array(await res.arrayBuffer());
      let s = ''; for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
      const b64 = btoa(s);
      await new Promise((r) => setTimeout(r, 60 + b64.length / 20000)); // ~100 ms per 512 KB through the bridge
      const bin = atob(b64); const out = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return new Response(out, { status: res.status, headers: res.headers });
    };
  }
})()`;

const page = await openPage(browser.port, { width: 1440, height: 900, init: INIT });
const waitFor = async (expr, ms = 30000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await page.evaluate(expr).catch(() => null);
    if (v) return v;
    await sleep(250);
  }
  return null;
};
// audio byte requests (dev proxy /__yt/gv/…): who fetches what, while the song starts
let gv = [];
page.on((m) => {
  if (m.method === "Network.requestWillBeSent" && /\/__yt\/gv\//.test(m.params.request.url)) {
    const u = m.params.request.url;
    gv.push({ id: m.params.requestId, t: Date.now(), kb: [], bytes: 0, vid: /[?&]id=([^&]+)/.exec(u)?.[1]?.slice(0, 10) || "?", range: m.params.request.headers.Range || m.params.request.headers.range || (/[?&]range=([^&]+)/.exec(u)?.[1] ?? "none"), init: m.params.initiator?.type });
  }
});

// bytes per audio request over time (who gets the bandwidth while the song starts)
page.on((m) => {
  if (m.method === "Network.responseReceived") { const g = gv.find((x) => x.id === m.params.requestId); if (g) g.status = m.params.response.status; return; }
  if (m.method !== "Network.dataReceived") return;
  const g = gv.find((x) => x.id === m.params.requestId);
  if (g) { g.bytes += m.params.encodedDataLength || m.params.dataLength || 0; g.kb.push([Date.now(), g.bytes]); }
});
const kbBy = (g, t0, s) => { let b = 0; for (const [t, n] of g.kb) if (t - t0 <= s * 1000) b = n; return b >> 10; };

// REFUSE=1: googlevideo's "refused after ~900 KB" links (seen for ~1 in 8 VISIONOS links, 2026-12-14): the first
// range of each song starting at ≥ 900 KB answers 403, so the fresh-link path runs (it must not stall the song)
let refused = 0;
if (process.env.REFUSE === "1") {
  await page.send("Fetch.enable", { patterns: [{ urlPattern: "*__yt/gv/*", requestStage: "Request" }] });
  page.on((m) => {
    if (m.method !== "Fetch.requestPaused") return;
    const { requestId, request } = m.params;
    const from = Number(/bytes=(\d+)-/.exec(request.headers.Range || request.headers.range || "")?.[1] ?? -1);
    if (from >= 900000 && refused === 0) {
      refused++;
      page.send("Fetch.fulfillRequest", { requestId, responseCode: 403, body: "" }).catch(() => {});
    } else page.send("Fetch.continueRequest", { requestId }).catch(() => {});
  });
}

const EQ_ON = { v: 1, on: true, eqOn: true, bands: 10, gains: [6, 5, 3, 1, 0, 0, 1, 2, 3, 3], preset: "custom", limiter: { on: true } };
const BAL = { v: 1, on: false, balance: { left: 70, right: 100 } };
async function boot(kind) {
  await page.send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await page.send("Emulation.setCPUThrottlingRate", { rate: 1 });
  await page.goto(APP);
  await sleep(500);
  const eq = kind === "eq" ? EQ_ON : kind === "balance" ? BAL : null;
  await page.evaluate(`localStorage.clear(); localStorage.setItem('marrowModeLS', 'app');` +
    (eq ? `localStorage.setItem('marrowEqBytesLS', '1'); localStorage.setItem('marrowEqLS', ${JSON.stringify(JSON.stringify(eq))});` : ""));
  await page.goto(APP);
  const n = await waitFor(`document.querySelectorAll('#onlineRows .App__section-grid-item[data-song-id^="yt:"]').length >= ${SONGS * 3}`, 60000);
  if (!n) throw new Error("no catalog song cards");
  await sleep(2500); // let the home settle (covers, rows)
}

const used = new Set();
// QUERIES="title artist|other title": play the first search result of each instead of home cards (e.g. a long song)
const QUERIES = (process.env.QUERIES || "").split("|").filter(Boolean);
async function searchFor(q) {
  await page.evaluate(`(() => { const i = document.querySelector('#searchInput'); i.focus(); i.click(); })()`);
  await sleep(500);
  await page.evaluate(`(() => { const i = document.querySelector('#searchInput'); i.focus(); i.select(); })()`);
  await page.send("Input.insertText", { text: q });
  await page.evaluate(`document.querySelector('#searchInput').closest('form').requestSubmit()`);
  const ok = await waitFor(`!document.querySelector('#searchResults').hidden && document.querySelectorAll('#searchResults .sp-songs [data-song-id^="yt:"]').length`, 30000);
  if (!ok) throw new Error("no search results for " + q);
  return page.evaluate(`document.querySelector('#searchResults .sp-songs [data-song-id^="yt:"]').dataset.songId`);
}
async function measure(kind, net, idx) {
  // a song this browser has never played (each case boots with empty storage; the id is new for this run too)
  const q = QUERIES.length ? QUERIES[idx % QUERIES.length] : null;
  const id = q ? await searchFor(q) : await page.evaluate(`(() => { const used = ${JSON.stringify([...used])}; const c = [...document.querySelectorAll('#onlineRows .App__section-grid-item[data-song-id^="yt:"]')].map(e => e.dataset.songId).filter(x => !used.includes(x)); return c[${idx}] || c[0]; })()`);
  const sel = q ? `#searchResults .sp-songs [data-song-id="${id}"]` : `#onlineRows .App__section-grid-item[data-song-id="${id}"]`;
  used.add(id);
  if (NET[net]) await page.send("Network.emulateNetworkConditions", { offline: false, ...NET[net] });
  await page.send("Emulation.setCPUThrottlingRate", { rate: CPU });
  gv = [];
  refused = 0;
  const t0 = Date.now();
  await page.evaluate(`(() => { window.__stLog.length = 0; window.__stT0 = performance.now(); document.querySelector('${sel}').click(); })()`);
  // sample the playhead every 100 ms inside the page
  const res = await page.evaluate(`new Promise((done) => {
    const a = document.getElementById('audioPlayer');
    const t0 = window.__stT0; let first = 0, last = -1, lastMove = 0, stalled = 0, stalls = 0, stallMs = 0, stallStart = 0, maxStall = 0;
    const iv = setInterval(() => {
      const now = performance.now();
      const t = a.currentTime;
      const moving = !a.paused && t > last + 0.01 && last >= 0;
      if (!first && moving && t > 0.05) { first = now; lastMove = now; }
      if (first) {
        if (moving) {
          if (stallStart) { const d = now - stallStart; if (d > 250) { stalls++; stallMs += d; maxStall = Math.max(maxStall, d); } stallStart = 0; }
          lastMove = now;
        } else if (!stallStart) stallStart = lastMove;
      }
      last = t;
      if (now - t0 > ${WINDOW * 1000}) {
        clearInterval(iv);
        if (stallStart) { const d = now - stallStart; if (d > 250) { stalls++; stallMs += d; maxStall = Math.max(maxStall, d); } }
        const log = window.__stLog;
        const after = log.filter((e) => first && e.t > first);
        done({ first: first ? Math.round(first - t0) : null, stalls, stallMs: Math.round(stallMs), maxStall: Math.round(maxStall), at: +t.toFixed(1),
          paused: a.paused, src: (a.currentSrc || '').slice(0, 30), gvId: ((window.__marrowEq && window.__marrowEq.stream && window.__marrowEq.stream() && window.__marrowEq.stream().id) || (/[?&]id=([^&]+)/.exec(a.currentSrc || '') || [])[1] || '').slice(0, 10),
          pauses: after.filter((e) => e.k === 'pause').length, seeks: after.filter((e) => e.k === 'seek').length, loads: after.filter((e) => e.k === 'load' || e.k === 'src').length, reloads: after.filter((e) => e.k === 'src').length,
          waiting: log.filter((e) => e.k === 'ev:waiting').length,
          stream: window.__marrowEq && window.__marrowEq.stream && window.__marrowEq.stream(),
          log: log.map((e) => ({ ...e, t: Math.round(e.t - t0) })) });
      }
    }, 100);
  })`);
  await page.send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await page.send("Emulation.setCPUThrottlingRate", { rate: 1 });
  const vid = res.gvId;
  const reqs = gv.filter((g) => g.t - t0 < WINDOW * 1000);
  res.gvSame = reqs.filter((g) => g.vid === vid).length;
  res.gvOther = reqs.filter((g) => g.vid !== vid).map((g) => `${g.vid}:${g.range}${g.status && g.status !== 206 ? " HTTP " + g.status : ""}:${g.init}:@${((g.t - t0) / 1000).toFixed(1)}s:${kbBy(g, t0, 5)}/${kbBy(g, t0, 15)}/${kbBy(g, t0, WINDOW)}KB`);
  res.kbSame = [2, 5, 10, 15, 30].map((s) => reqs.filter((g) => g.vid === vid).reduce((a, g) => a + kbBy(g, t0, s), 0));
  res.kbOther = [2, 5, 10, 15, 30].map((s) => reqs.filter((g) => g.vid !== vid).reduce((a, g) => a + kbBy(g, t0, s), 0));
  res.gvRanges = reqs.filter((g) => g.vid === vid).map((g) => `${g.range}${g.status && g.status !== 206 ? " HTTP " + g.status : ""}`).slice(0, 8);
  res.id = id;
  // pause before the next case
  await page.evaluate(`document.getElementById('audioPlayer').pause()`);
  return res;
}

// a pause / reload loop = more than one reload after the first sound (one fresh link after a refused one may happen)
const isBad = (r) => r.first === null || r.stalls > MAX_STALLS || r.stallMs > MAX_STALL_MS || r.reloads > 1 || r.pauses > r.reloads || r.seeks > 1;
const rows = [];
for (const kind of CASES) {
  await boot(kind);
  for (const net of NETS) {
    for (let i = 0; i < SONGS; i++) {
      const r = await measure(kind, net, i);
      rows.push({ kind, net, ...r });
      const bad = isBad(r);
      console.log(`${bad ? "FAIL" : "PASS"}  ${kind.padEnd(7)} ${net.padEnd(4)} ${r.id}  first ${r.first} ms  stalls ${r.stalls} (${r.stallMs} ms, max ${r.maxStall})  waiting ${r.waiting}  pauses ${r.pauses} seeks ${r.seeks} loads ${r.loads} reloads ${r.reloads}  at ${r.at}s  KB same@2/5/10/15/30s ${r.kbSame.join('/')} other ${r.kbOther.join('/')}  same-song reqs ${r.gvSame} ${JSON.stringify(r.gvRanges)}  others ${JSON.stringify(r.gvOther)}`);
      if (process.env.REFUSE === "1") console.log(`        refused ranges: ${refused}`);
      if (r.stream) console.log(`        stream ${JSON.stringify({ ...r.stream, fetchMs: r.stream.fetchMs.slice(0, 12) })}`);
      if (process.env.VERBOSE || bad) console.log("        " + r.log.filter((e) => !/^ev:(pause)$/.test(e.k)).slice(0, 40).map((e) => `${e.t}:${e.k}${e.at !== undefined ? "@" + e.at : ""}${e.buf !== undefined ? " buf" + e.buf : ""}${e.to !== undefined ? "→" + e.to : ""}${e.why && /pause|seek|load/.test(e.k) ? " [" + e.why.slice(0, 140) + "]" : ""}`).join("\n        "));
    }
  }
}
const failed = rows.filter(isBad);
console.log(`\n${rows.length - failed.length}/${rows.length} passed${failed.length ? `, ${failed.length} FAILED` : ""}`);
console.log(page.logs.filter((l) => process.env.VERBOSE === "2" || /\[eq\]|\[media\]|did not start|failed/i.test(l)).slice(process.env.VERBOSE === "2" ? -200 : -15).join("\n"));
browser.close();
process.exit(failed.length ? 1 : 0);
