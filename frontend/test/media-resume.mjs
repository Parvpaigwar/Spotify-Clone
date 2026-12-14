// Phone bug (v1.0.2), reproduced in Chrome: play a song, pause it, leave the phone ~1 min, press Play on the lock
// screen / notification → nothing happened. The system controls call the same JS handler the Android plugin's
// "action" event calls (window.__marrowMediaAction, dev builds). Each case pauses, kills the old stream the way a
// long pause can, presses Play through that handler and checks that the SAME song continues at the SAME second.
//   0. plain pause → Play (no regression), Play while playing does nothing
//   1. link expired while paused (clock moved past the link's expire=) → fresh link before trying
//   2. Play does nothing (the paused element never starts again) → resume watchdog → fresh link
//   3. the old link is refused (403) and the element has to fetch → stream error / stall → fresh link
//   4. pause action while paused keeps it paused; pause / play through the handler flip the bar's state
// Run: APP=http://localhost:4297/ node --experimental-websocket test/media-resume.mjs   (App mode, dev server with
// the /__yt proxy + a Django for the login gate in local dev)
import { launch, openPage, sleep } from "./cdp.mjs";
const APP = process.env.APP || "http://localhost:4297/";
const browser = await launch(Number(process.env.CDP_PORT || 9397));
// Test switches set from the outside: __deadPlay = play() on #audioPlayer does nothing (Chrome never starts it)
const init = `(() => { const P = HTMLMediaElement.prototype; const play = P.play;
  P.play = function () { if (this.id === 'audioPlayer' && window.__deadPlay && this.getAttribute('src') === window.__deadPlay) { console.warn('DEAD-PLAY'); return new Promise(() => {}); }
    const r = play.call(this); if (this.id === 'audioPlayer') r.catch((e) => console.warn('PLAY-REJECT ' + e.name + ': ' + e.message)); return r; };
  const now = Date.now; window.__clockShift = 0; Date.now = () => now() + window.__clockShift; })()`;
const page = await openPage(browser.port, { width: 400, height: 850, mobile: true, init });
let fails = 0;
const check = (name, ok, detail = "") => { if (!ok) fails++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`); };
const waitFor = async (expr, ms = 30000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await page.evaluate(expr).catch(() => null); if (v) return v; await sleep(300); } return null; };
const STATE = `(() => { const a = document.getElementById('audioPlayer'); const h = JSON.parse(localStorage.getItem('playSongDataLS') || '[]');
  return { id: String(h[h.length - 1]), src: a.getAttribute('src') || '', t: +a.currentTime.toFixed(1), paused: a.paused, rs: a.readyState, err: a.error && a.error.code,
    bar: document.body.classList.contains('is-playing') }; })()`;
const short = (s) => s && JSON.stringify({ ...s, src: (s.src || "").slice(0, 40) + "…" + ((/[?&]id=([^&]+)/.exec(s.src) || [])[1] || "") });
const action = (a) => page.evaluate(`window.__marrowMediaAction(${JSON.stringify(a)})`);
const playingFrom = (id, minT) => `(() => { const s = ${STATE}; return s.id === ${JSON.stringify(id)} && !s.paused && s.t > ${minT} && s.bar && s; })()`;

await page.send("Network.setCacheDisabled", { cacheDisabled: true });
await page.goto(APP); await sleep(1500);
await page.evaluate(`localStorage.clear(); localStorage.setItem('marrowModeLS', 'app')`);
await page.goto(APP);
check("dev hook present", await waitFor(`typeof window.__marrowMediaAction === 'function'`, 20000));
await waitFor(`document.querySelectorAll('#onlineRows .App__section-grid-item[data-song-id]').length`, 45000);
await page.evaluate(`document.querySelector('#onlineRows .App__section-grid-item[data-song-id]').click()`);
const first = await waitFor(`(() => { const s = ${STATE}; return !s.paused && s.t > 3 && s; })()`, 45000);
check("song plays", !!first, short(first));
if (!first) { console.log(page.logs.slice(-20).join("\n")); browser.close(); process.exit(1); }
const song = first.id;

// Pause through the system controls, remember the second
const pauseHere = async (label) => {
  await action("pause");
  const p = await waitFor(`(() => { const s = ${STATE}; return s.paused && !s.bar && s; })()`, 5000);
  check(`${label}: pause from the lock screen pauses`, !!p, short(p || (await page.evaluate(STATE))));
  await sleep(1200);
  return await page.evaluate(STATE);
};

// ---- 0. plain resume ----
let paused = await pauseHere("0");
await action("play");
let resumed = await waitFor(playingFrom(song, paused.t + 0.3), 10000);
check("0: Play continues the same song at the same second", !!resumed && Math.abs(resumed.t - paused.t) < 3 && resumed.src === paused.src, `paused ${paused.t} → ${short(resumed || (await page.evaluate(STATE)))}`);
await action("play"); // already playing: must not pause
await sleep(800);
const still = await page.evaluate(STATE);
check("0: Play while playing changes nothing", !still.paused && still.bar, short(still));

// ---- 1. link expired while paused ----
paused = await pauseHere("1");
await page.evaluate(`window.__clockShift = 7 * 3600e3`); // the link's expire= is ~6 h ahead
const t1 = Date.now();
await action("play");
resumed = await waitFor(playingFrom(song, paused.t - 0.5), 30000);
check("1: expired link → fresh link, same song, same second", !!resumed && resumed.src !== paused.src && Math.abs(resumed.t - paused.t) < 4,
  `paused ${paused.t} → ${short(resumed || (await page.evaluate(STATE)))} in ${((Date.now() - t1) / 1000).toFixed(1)} s`);
await page.evaluate(`window.__clockShift = 0`);

// ---- 2. Play does nothing (the paused element never starts again) ----
paused = await pauseHere("2");
await page.evaluate(`window.__deadPlay = ${JSON.stringify(paused.src)}`);
const t2 = Date.now();
await action("play");
resumed = await waitFor(playingFrom(song, paused.t - 0.5), 35000);
check("2: dead Play → watchdog → fresh link, same song, same second", !!resumed && resumed.src !== paused.src && Math.abs(resumed.t - paused.t) < 4,
  `paused ${paused.t} → ${short(resumed || (await page.evaluate(STATE)))} in ${((Date.now() - t2) / 1000).toFixed(1)} s`);
await page.evaluate(`window.__deadPlay = null`);

// ---- 3. the old link is refused (403) and the element has to fetch again ----
paused = await pauseHere("3");
const deadId = (/[?&]id=([^&]+)/.exec(paused.src) || [])[1];
const deadExpire = (/[?&]expire=(\d+)/.exec(paused.src) || [])[1];
let refused = 0;
page.on((m) => {
  if (m.method !== "Fetch.requestPaused") return;
  const u = m.params.request.url;
  if (u.includes(`expire=${deadExpire}`) && u.includes(`id=${deadId}`)) {
    refused++;
    page.send("Fetch.fulfillRequest", { requestId: m.params.requestId, responseCode: 403, body: "" }).catch(() => {});
  } else page.send("Fetch.continueRequest", { requestId: m.params.requestId }).catch(() => {});
});
await page.send("Fetch.enable", { patterns: [{ urlPattern: "*/__yt/gv/*" }] });
// Drop what the element buffered (as a long background pause can): reload the same address at the same second
await page.evaluate(`(() => { const a = document.getElementById('audioPlayer'); const t = a.currentTime; a.load(); a.addEventListener('loadedmetadata', () => (a.currentTime = t), { once: true }); })()`);
await sleep(1500);
const t3 = Date.now();
await action("play");
resumed = await waitFor(playingFrom(song, paused.t - 0.5), 40000);
check("3: refused link → fresh link, same song, same second", !!resumed && resumed.src !== paused.src && Math.abs(resumed.t - paused.t) < 4,
  `paused ${paused.t} → ${short(resumed || (await page.evaluate(STATE)))} in ${((Date.now() - t3) / 1000).toFixed(1)} s, ${refused} old-link requests refused`);
await page.send("Fetch.disable").catch(() => {});

// ---- 4. pause while paused stays paused ----
await pauseHere("4");
await action("pause");
await sleep(1000);
const s4 = await page.evaluate(STATE);
check("4: pause while paused stays paused", s4.paused && !s4.bar, short(s4));

const errors = page.logs.filter((l) => /^(error|EXC)/.test(l) && !/favicon|net::ERR|Failed to load resource/i.test(l));
check("no page errors", errors.length === 0, errors.slice(0, 3).join(" | "));
console.log(page.logs.filter((l) => /\[media\]|\[marrow\]|DEAD-PLAY|PLAY-REJECT|EXC/.test(l)).slice(-30).map((l) => l.slice(0, 220)).join("\n"));
browser.close();
process.exit(fails ? 1 : 0);
