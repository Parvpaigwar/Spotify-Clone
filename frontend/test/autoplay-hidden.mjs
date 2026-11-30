// Autoplay while the page is hidden (phone locked / app in background), App mode.
// Run: node --experimental-websocket test/autoplay-hidden.mjs
import { launch, openPage, sleep } from "./cdp.mjs";
const APP = process.env.APP || "http://localhost:4280/";
const browser = await launch(9381);
const page = await openPage(browser.port, { width: 400, height: 850, mobile: true });
const waitFor = async (expr, ms = 30000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await page.evaluate(expr).catch(() => null); if (v) return v; await sleep(300); } return null; };
const STATE = `(() => { const a = document.getElementById('audioPlayer'); const h = JSON.parse(localStorage.getItem('playSongDataLS') || '[]');
  return { vis: document.visibilityState, id: String(h[h.length - 1]), src: (a.currentSrc || '').slice(22, 70), t: +a.currentTime.toFixed(1), d: +(a.duration||0).toFixed(0), paused: a.paused, rs: a.readyState, err: a.error && a.error.code }; })()`;
await page.goto(APP); await sleep(1500);
await page.evaluate(`localStorage.clear(); localStorage.setItem('marrowModeLS', 'app')`);
await page.goto(APP);
await waitFor(`document.querySelectorAll('#onlineRows .App__section-grid-item[data-song-id]').length`, 45000);
await page.evaluate(`document.querySelector('#onlineRows .App__section-grid-item[data-song-id]').click()`);
const first = await waitFor(`(() => { const s = ${STATE}; return !s.paused && s.t > 1 && s; })()`, 45000);
console.log("playing:", JSON.stringify(first));
await page.evaluate(`(() => { const a = document.getElementById('audioPlayer'); a.currentTime = a.duration - 8; })()`);
// hide the page: open + focus another tab
const other = await (await fetch(`http://127.0.0.1:${browser.port}/json/new?about:blank`, { method: "PUT" })).json();
await fetch(`http://127.0.0.1:${browser.port}/json/activate/${other.id}`);
for (let i = 0; i < 12; i++) { await sleep(2500); console.log("hidden", JSON.stringify(await page.evaluate(STATE))); }
await page.send("Page.bringToFront");
await sleep(2000);
console.log("visible again", JSON.stringify(await page.evaluate(STATE)));
console.log(page.logs.filter((l) => /warn|error|EXC/i.test(l)).slice(-15).join("\n"));
browser.close();
