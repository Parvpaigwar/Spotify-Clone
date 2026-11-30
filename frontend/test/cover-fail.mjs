// A cover the image server refuses (429 / blocked) must show Marrow's skeleton cover, never a broken image + alt
// text — in the phone Now Playing sheet too. Run: node --experimental-websocket test/cover-fail.mjs  (App mode)
import { launch, openPage, sleep } from "./cdp.mjs";
const APP = process.env.APP || "http://localhost:4280/";
const browser = await launch(Number(process.env.CDP_PORT || 9521));
const page = await openPage(browser.port, { width: 393, height: 852, mobile: true });
let fails = 0;
const check = (n, ok, d = "") => { if (!ok) fails++; console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d ? "  — " + d : ""}`); };
const waitFor = async (e, ms = 30000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await page.evaluate(e).catch(() => null); if (v) return v; await sleep(300); } return null; };
await page.goto(APP); await sleep(1500);
await page.evaluate(`localStorage.clear(); localStorage.setItem('marrowModeLS', 'app')`);
await page.goto(APP);
await waitFor(`document.querySelectorAll('#onlineRows .App__section-grid-item[data-song-id]').length`, 45000);
// From now on the cover servers refuse everything (like a 429 burst)
await page.send("Network.setBlockedURLs", { urls: ["*googleusercontent.com*", "*ytimg.com*", "*ggpht.com*"] });
await page.evaluate(`document.querySelector('#onlineRows .App__section-grid-item[data-song-id]').click()`);
await sleep(4000);
const failing = await page.evaluate(`document.getElementById('playingBarImage').getAttribute('src')`);
await page.evaluate(`document.querySelector('footer[app-player-bar] .music').click()`); // phone: opens the sheet
await sleep(3000);
const STATE = `(() => { const c = document.getElementById('nowCover'); return { src: (c.getAttribute('src') || '').slice(0, 60), fallback: c.classList.contains('is-cover-fallback'), complete: c.complete, w: c.naturalWidth, alt: c.alt }; })()`;
const s = await page.evaluate(STATE);
check("Now Playing cover falls back to the skeleton (no broken image)", s.fallback && s.w > 0, JSON.stringify(s));
await sleep(6000); // re-renders (time updates, lyrics) must not put the broken URL back
const s2 = await page.evaluate(STATE);
check("…and stays on the skeleton", s2.fallback && s2.w > 0, JSON.stringify(s2));
// The app sets the same failing cover on the <img> again (re-render / song update): it must fall back again,
// not stay a broken image with the song name as alt text (the bug seen on the phone, 2026-11-30)
await page.evaluate(`document.getElementById('nowCover').src = ${JSON.stringify(failing)}`);
await sleep(2500);
const s3 = await page.evaluate(STATE);
check("cover set again after failing → skeleton again", s3.fallback && s3.w > 0 && /vinyl-skull/.test(s3.src), JSON.stringify(s3));
const broken = await page.evaluate(`[...document.querySelectorAll('img')].filter((i) => i.complete && i.naturalWidth === 0 && i.getAttribute('src') && i.offsetParent).map((i) => i.getAttribute('src').slice(0, 50))`);
check("no visible broken image anywhere on the page", broken.length === 0, broken.join(" | "));
browser.close();
process.exit(fails ? 1 : 0);
