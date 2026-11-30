// Desktop home: the Bone Beats tile sits after the 5th online row (like the phone home), not under the Bone Lounge.
// Run: node --experimental-websocket test/beats-tile.mjs   (screenshot → test/out/beats-tile.png)
import { writeFileSync, mkdirSync } from "node:fs";
import { launch, openPage, sleep } from "./cdp.mjs";
const APP = process.env.APP || "http://localhost:4280/";
const OUT = new URL("./out/", import.meta.url).pathname; mkdirSync(OUT, { recursive: true });
const browser = await launch(Number(process.env.CDP_PORT || 9501));
const page = await openPage(browser.port, { width: 1440, height: 900 });
let fails = 0;
const check = (n, ok, d = "") => { if (!ok) fails++; console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d ? "  — " + d : ""}`); };
await page.goto(APP); await sleep(1500);
await page.evaluate(`localStorage.clear(); localStorage.setItem('marrowModeLS', ${JSON.stringify(process.env.MODE || "web")})`);
await page.goto(APP);
let info;
for (let i = 0; i < 90; i++) {
  await sleep(500);
  info = await page.evaluate(`(() => {
    const tile = document.querySelector('[app-bone-beats-tile]');
    const lounge = document.querySelector('.App__lounge');
    const rows = [...document.querySelectorAll('#onlineRows > section.App__your-shows:not([hidden])')];
    if (!tile || rows.length < 5) return { tile: !!tile, rows: rows.length };
    const prevRows = rows.filter((r) => r.compareDocumentPosition(tile) & Node.DOCUMENT_POSITION_FOLLOWING).length;
    return { tile: true, rows: rows.length, rowsBefore: prevRows, afterLounge: lounge.nextElementSibling === tile, inOnline: !!tile.closest('#onlineRows') };
  })()`);
  if (info.rowsBefore !== undefined) break;
}
check("tile is not right under the Bone Lounge", info.tile && !info.afterLounge, JSON.stringify(info));
check("tile comes after the 5th online row", info.rowsBefore === 5, JSON.stringify(info));
await page.evaluate(`document.querySelector('[app-bone-beats-tile]').scrollIntoView({ block: 'center' })`);
await sleep(1200);
writeFileSync(`${OUT}beats-tile.png`, Buffer.from(await page.screenshot(), "base64"));
browser.close();
process.exit(fails ? 1 : 0);
