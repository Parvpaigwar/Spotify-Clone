// Touch feel + play button feedback. Phone (touch emulation) and desktop runs.
// Run: node --experimental-websocket test/touch-feel.mjs   (DESKTOP=1 for the mouse run). App mode (device engine).
import { launch, openPage, sleep } from "./cdp.mjs";
const APP = process.env.APP || "http://localhost:4280/";
const DESKTOP = process.env.DESKTOP === "1";
const browser = await launch(9401 + (DESKTOP ? 1 : 0));
const page = await openPage(browser.port, DESKTOP ? { width: 1440, height: 900 } : { width: 400, height: 850, mobile: true });
let fails = 0;
const check = (n, ok, d = "") => { if (!ok) fails++; console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d ? "  — " + d : ""}`); };
const waitFor = async (expr, ms = 30000, every = 100) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await page.evaluate(expr).catch(() => null); if (v) return v; await sleep(every); } return null; };
const HOVERS = `(() => { let n = 0; const walk = (list) => { for (const r of list) { if (r.selectorText && r.selectorText.includes(':hover')) n++; if (r.cssRules) walk(r.cssRules); } };
  for (const s of document.styleSheets) { try { walk(s.cssRules); } catch {} } return n; })()`;
const BTN = `(() => { const b = document.querySelector('#playingBar .pauseButton'); return { loading: b.classList.contains('is-loading'), icon: b.querySelector('i').className, playing: !document.getElementById('audioPlayer').paused, t: document.getElementById('audioPlayer').currentTime }; })()`;

await page.goto(APP); await sleep(1200);
await page.evaluate(`localStorage.clear(); localStorage.setItem('marrowModeLS', 'app')`);
await page.goto(APP);
await waitFor(`document.querySelectorAll('#onlineRows .App__section-grid-item[data-song-id]').length > 3`, 45000);
await sleep(1500); // late component styles
const touchOnly = await page.evaluate(`matchMedia('(hover: none) and (pointer: coarse)').matches`);
const hovers = await page.evaluate(HOVERS);
if (DESKTOP) check("desktop keeps every hover effect", !touchOnly && hovers > 100, `${hovers} :hover rules`);
else {
  check("touch screen detected", touchOnly && (await page.evaluate(`document.documentElement.classList.contains('is-touch')`)));
  check("no :hover rules left on touch", hovers === 0, `${hovers} left`);
}
const tap = await page.evaluate(`getComputedStyle(document.querySelector('#playingBar .pauseButton')).webkitTapHighlightColor`);
check("no tap highlight rectangle", /rgba\(0, 0, 0, 0\)|transparent/.test(tap), tap);

// Play feedback: ring from the tap until the sound starts
await page.evaluate(`document.querySelectorAll('#onlineRows .App__section-grid-item[data-song-id]')[1].click()`);
const instant = await page.evaluate(BTN);
check("ring + pause icon right after the tap", instant.loading && instant.icon.includes("pause"), JSON.stringify(instant));
const started = await waitFor(`(() => { const s = ${BTN}; return s.playing && s.t > 0.3 && !s.loading && s; })()`, 45000);
check("ring goes away once the sound plays", !!started, JSON.stringify(started || (await page.evaluate(BTN))));

// Pause while the next song is still being found: it must NOT start later; Play then starts it properly
await page.evaluate(`document.querySelector('#playingBar .forwardButton').click()`);
const loadingNext = await waitFor(`${BTN}.loading`, 2000, 20);
await page.evaluate(`document.querySelector('#playingBar .pauseButton').click()`);
await sleep(6000);
const afterCancel = await page.evaluate(BTN);
check("pause during loading cancels it (stays silent)", !!loadingNext && !afterCancel.playing && !afterCancel.loading && afterCancel.icon.includes("play"), JSON.stringify(afterCancel));
const hist = await page.evaluate(`JSON.parse(localStorage.playSongDataLS).slice(-1)[0]`);
await page.evaluate(`document.querySelector('#playingBar .pauseButton').click()`);
const resumed = await waitFor(`(() => { const s = ${BTN}; return s.playing && s.t > 0.3 && s; })()`, 45000);
const histNow = await page.evaluate(`JSON.parse(localStorage.playSongDataLS).slice(-1)[0]`);
check("Play then starts that same song (not the old one, not stuck at 0:00)", !!resumed && histNow === hist, `${hist} → ${histNow} ${JSON.stringify(resumed)}`);
// Normal pause / play still just pauses and resumes
await page.evaluate(`document.querySelector('#playingBar .pauseButton').click()`); await sleep(500);
const t1 = await page.evaluate(BTN);
await page.evaluate(`document.querySelector('#playingBar .pauseButton').click()`);
const t2 = await waitFor(`(() => { const s = ${BTN}; return s.playing && s; })()`, 5000);
check("plain pause / resume keeps the position", !t1.playing && !!t2 && t2.t >= t1.t - 0.1, `${t1.t.toFixed(1)} → ${t2 && t2.t.toFixed(1)}`);
const errs = page.logs.filter((l) => /^(error|EXC)/.test(l));
check("no errors", !errs.length, errs.slice(0, 2).map((e) => e.slice(0, 150)).join(" | "));
browser.close();
process.exit(fails ? 1 : 0);
