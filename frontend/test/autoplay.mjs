// Autoplay: when a song ends, the next one must actually PLAY (not just show in the bar).
// Run: node --experimental-websocket test/autoplay.mjs [app|web]   (MOBILE=1 for phone size)
import { launch, openPage, sleep } from "./cdp.mjs";

const APP = process.env.APP || "http://localhost:4280/";
const MODE = process.argv[2] || "app";
const MOBILE = process.env.MOBILE === "1";
const ROUNDS = Number(process.env.ROUNDS || 3);
const browser = await launch(Number(process.env.CDP_PORT || 9371) + (MODE === "web" ? 1 : 0) + (MOBILE ? 2 : 0));
// DEBUG_PAUSE=1: log who pauses the player (stack of every pause() on #audioPlayer)
const init = process.env.DEBUG_PAUSE ? `(() => { const p = HTMLMediaElement.prototype.pause; HTMLMediaElement.prototype.pause = function () { if (this.id === 'audioPlayer' && !this.paused) console.warn('PAUSE-CALL ' + new Error().stack.split('\\n').slice(2, 7).join(' | ')); return p.call(this); }; })()` : "";
const page = await openPage(browser.port, { ...(MOBILE ? { width: 400, height: 850, mobile: true } : { width: 1440, height: 900 }), init });
let fails = 0;
const check = (name, ok, detail = "") => { if (!ok) fails++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`); };
const waitFor = async (expr, ms = 30000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = await page.evaluate(expr).catch(() => null); if (v) return v; await sleep(300); }
  return null;
};
// What plays right now: <audio> or the web-mode video player
const STATE = `(() => {
  const a = document.getElementById('audioPlayer');
  const bar = document.querySelector('.App__player-song, [app-marquee], .App__song-name')?.textContent?.trim().slice(0, 60);
  const yt = window.YT && document.querySelector('#ytPlayer');
  const hist = JSON.parse(localStorage.getItem('playSongDataLS') || '[]');
  return { id: String(hist[hist.length - 1]), src: (a.currentSrc || '').slice(0, 90), t: +a.currentTime.toFixed(1), d: +(a.duration || 0).toFixed(0), paused: a.paused, rs: a.readyState, err: a.error && a.error.code, bar };
})()`;

await page.goto(APP);
await sleep(1500);
await page.evaluate(`localStorage.clear(); localStorage.setItem('marrowModeLS', ${JSON.stringify(MODE)})`);
await page.goto(APP);
const card = await waitFor(`document.querySelectorAll('#onlineRows [app-song-card], #onlineRows .App__section-grid-item[data-song-id]').length`, 45000);
check("home has online song cards", !!card, `${card}`);
await page.evaluate(`(document.querySelector('#onlineRows [app-song-card]') || document.querySelector('#onlineRows .App__section-grid-item[data-song-id]')).click()`);

const playingExpr = (notId) => `(() => { const s = ${STATE}; return s.id !== ${JSON.stringify(notId)} && !s.paused && s.t > 1 && s; })()`;
let cur = await waitFor(playingExpr("__none__"), 45000);
check("first song plays", !!cur, JSON.stringify(cur || (await page.evaluate(STATE))));
for (let i = 1; cur && i <= ROUNDS; i++) {
  await page.evaluate(`(() => { const a = document.getElementById('audioPlayer'); a.currentTime = Math.max(0, a.duration - 3); })()`);
  const next = await waitFor(playingExpr(cur.id), 45000);
  check(`round ${i}: next song plays after the end`, !!next, JSON.stringify(next || (await page.evaluate(STATE))));
  if (!next) {
    // Does the Play button help?
    await page.evaluate(`document.querySelector('#pauseButton, .App__play-button, [aria-label=\"Play\"]')?.click()`);
    await sleep(4000);
    console.log("   after Play click:", JSON.stringify(await page.evaluate(STATE)));
    break;
  }
  cur = next;
}
console.log(page.logs.filter((l) => /warn|error|EXC/i.test(l) && !/NG0913/.test(l)).slice(-25).map((l) => l.slice(0, 600)).join("\n"));
browser.close();
process.exit(fails ? 1 : 0);
