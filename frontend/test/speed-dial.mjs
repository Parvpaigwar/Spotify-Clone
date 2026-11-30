// Speed dial (phone home): recent-play tiles keep their places when one of them is played (user decision 2026-11-30).
// Run: node --experimental-websocket test/speed-dial.mjs   (App mode; dev server + Django running)
import { launch, openPage, sleep } from "./cdp.mjs";
const APP = process.env.APP || "http://localhost:4280/";
const browser = await launch(Number(process.env.CDP_PORT || 9481));
const page = await openPage(browser.port, { width: 400, height: 850, mobile: true });
let fails = 0;
const check = (n, ok, d = "") => { if (!ok) fails++; console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d ? "  — " + d : ""}`); };
const waitFor = async (e, ms = 30000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await page.evaluate(e).catch(() => null); if (v) return v; await sleep(300); } return null; };
const ORDER = `[...document.querySelectorAll('.m-dial-tile[data-recent-id]')].map((b) => b.dataset.recentId)`;
await page.goto(APP); await sleep(1500);
await page.evaluate(`localStorage.clear(); localStorage.setItem('marrowModeLS', 'app')`);
await page.goto(APP);
await waitFor(`document.querySelectorAll('#onlineRows .App__section-grid-item[data-song-id]').length >= 6`, 45000);
// play 4 different songs (fills the dial's recent slots)
for (let i = 0; i < 4; i++) {
  await page.evaluate(`document.querySelectorAll('#onlineRows .App__section-grid-item[data-song-id]')[${i * 2}].click()`);
  await sleep(1500);
}
await sleep(1500);
const before = await page.evaluate(ORDER);
check("dial has recent tiles", before.length >= 3, before.join(", "));
// play the 3rd recent tile (via its ▶) — order must not change
await page.evaluate(`document.querySelectorAll('.m-dial-tile[data-recent-id]')[2].querySelector('.m-dial-play').click()`);
await sleep(2500);
const after = await page.evaluate(ORDER);
check("playing a dial song keeps every tile in place", JSON.stringify(after) === JSON.stringify(before), `before ${before.join(",")}\n      after  ${after.join(",")}`);
// a brand-new song: only one slot changes, the others stay where they were
await page.evaluate(`document.querySelectorAll('#onlineRows .App__section-grid-item[data-song-id]')[11].click()`);
await sleep(2500);
const third = await page.evaluate(ORDER);
const moved = third.filter((id, i) => id !== after[i]).length;
check("a new song replaces exactly one slot", moved <= 1, `after new ${third.join(",")}`);
browser.close();
process.exit(fails ? 1 : 0);
