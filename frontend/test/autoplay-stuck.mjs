// Phone failure, reproduced in Chrome: the next song's audio request hangs (no answer). Checks that
//  1. the start watchdog doesn't leave the bar stuck at 0:00 forever (fresh link, then skip), and
//  2. once the network is back, pressing Play starts the current song (it used to do nothing at 0:00).
// Run: node --experimental-websocket test/autoplay-stuck.mjs   (App mode, dev server + Django running)
import { launch, openPage, sleep } from "./cdp.mjs";
const APP = process.env.APP || "http://localhost:4280/";
const browser = await launch(9391);
const init = `(() => { const P = HTMLMediaElement.prototype; const pause = P.pause, play = P.play;
  P.pause = function () { if (this.id === 'audioPlayer' && !this.paused) console.warn('PAUSE-CALL ' + new Error().stack.split('\\n').slice(2, 6).join(' | ')); return pause.call(this); };
  P.play = function () { const r = play.call(this); if (this.id === 'audioPlayer') r.catch((e) => console.warn('PLAY-REJECT ' + e.name + ': ' + e.message)); return r; }; })()`;
const page = await openPage(browser.port, { width: 400, height: 850, mobile: true, init });
let fails = 0;
const check = (name, ok, detail = "") => { if (!ok) fails++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`); };
const waitFor = async (expr, ms = 30000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await page.evaluate(expr).catch(() => null); if (v) return v; await sleep(300); } return null; };
const STATE = `(() => { const a = document.getElementById('audioPlayer'); const h = JSON.parse(localStorage.getItem('playSongDataLS') || '[]');
  return { id: String(h[h.length - 1]), src: (a.getAttribute('src') || '').slice(22, 60), t: +a.currentTime.toFixed(1), paused: a.paused, rs: a.readyState, err: a.error && a.error.code }; })()`;

await page.send("Network.setCacheDisabled", { cacheDisabled: true }); // the warmed next song must not come from cache
await page.goto(APP); await sleep(1500);
await page.evaluate(`localStorage.clear(); localStorage.setItem('marrowModeLS', 'app')`);
await page.goto(APP);
await waitFor(`document.querySelectorAll('#onlineRows .App__section-grid-item[data-song-id]').length`, 45000);
await page.evaluate(`document.querySelector('#onlineRows .App__section-grid-item[data-song-id]').click()`);
const first = await waitFor(`(() => { const s = ${STATE}; return !s.paused && s.t > 1 && s; })()`, 45000);
check("first song plays", !!first, JSON.stringify(first));

// Hang every NEW audio request (the playing song is already buffered)
// (requests of the song already playing go through, so seeking it to its end works)
const firstSrc = await page.evaluate(`document.getElementById('audioPlayer').getAttribute('src')`);
const key = (u) => { try { const x = new URL(u, "http://x"); return x.searchParams.get("id") || (x.pathname.match(/stream\/([^/?]+)/) || [])[1] || null; } catch { return null; } };
const firstKey = key(firstSrc);
const held = [];
let holding = true;
page.on((m) => {
  if (m.method !== "Fetch.requestPaused") return;
  if (!holding || key(m.params.request.url) === firstKey) page.send("Fetch.continueRequest", { requestId: m.params.requestId }).catch(() => {});
  else held.push(m.params.requestId);
});
await page.send("Fetch.enable", { patterns: [{ urlPattern: "*/__yt/gv/*" }, { urlPattern: "*/api/v1/stream/*" }] });
await page.evaluate(`(() => { const a = document.getElementById('audioPlayer'); a.currentTime = a.duration - 2; })()`);
const switched = await waitFor(`(() => { const s = ${STATE}; return s.id !== ${JSON.stringify(first.id)} && s; })()`, 30000);
if (!switched) { console.log("no switch", JSON.stringify(await page.evaluate(STATE))); process.exit(1); }
check("next song selected", !!switched, JSON.stringify(switched));
await sleep(5000);
const stuck = await page.evaluate(STATE);
check("…and it is stuck (audio request hangs)", stuck.t === 0, JSON.stringify(stuck));
// Watchdog: within ~35 s it should have moved on (fresh link, then next song) instead of sitting there
const moved = await waitFor(`(() => { const s = ${STATE}; return s.id !== ${JSON.stringify(switched.id)} && s; })()`, 45000);
check("watchdog moves on from a song that never starts", !!moved, JSON.stringify(moved || (await page.evaluate(STATE))));

// Network back: release held requests, stop intercepting, press Play
holding = false;
await page.send("Fetch.disable").catch(() => {});
for (const id of held) await page.send("Fetch.continueRequest", { requestId: id }).catch(() => {});
await page.evaluate(`(() => { const a = document.getElementById('audioPlayer'); a.pause(); })()`);
await sleep(500);
const before = await page.evaluate(STATE);
await page.evaluate(`document.querySelector('button.pauseButton').click()`);
const playsAgain = await waitFor(`(() => { const s = ${STATE}; return !s.paused && s.t > 1 && s; })()`, 30000);
check("Play button starts the song after a hang", !!playsAgain, `before ${JSON.stringify(before)} after ${JSON.stringify(playsAgain || (await page.evaluate(STATE)))}`);
console.log(page.logs.filter((l) => /did not start|failed to load|EXC|PAUSE-CALL|PLAY-REJECT/i.test(l)).slice(-14).map((l) => l.slice(0, 300)).join("\n"));
browser.close();
process.exit(fails ? 1 : 0);
