// Old app (vite :5180) vs Angular app (:4280): normalised DOM diff + pixel diff, desktop and phone.
// External APIs are blocked so both pages are deterministic (online rows removed, lyrics/YouTube idle).
import { writeFileSync } from "node:fs";
import { execSync } from "node:child_process";
import { launch, openPage, sleep, SEED_SCRIPT, DOM_SNAPSHOT, pixelDiff } from "./cdp.mjs";

const OLD = process.env.OLD || "http://localhost:5180/";
const NEW = process.env.NEW || "http://localhost:4280/";
const OUT = new URL("./out/", import.meta.url).pathname;
execSync(`mkdir -p ${OUT}`);
const BLOCK = ["*itunes.apple.com*", "*lrclib.net*", "*audius.co*", "*googleapis.com/youtube*", "*youtube.com*", "*ytimg.com*"];
const FREEZE = `(() => { const s = document.createElement('style'); s.textContent = '*,*::before,*::after{animation-play-state:paused!important;caret-color:transparent!important}'; document.head.append(s); document.getAnimations().forEach(a => { try { a.currentTime = 0; } catch {} }); return true; })()`;

const views = [
  { name: "desktop", width: 1440, height: 900 },
  { name: "phone", width: 400, height: 850, mobile: true },
];
const browser = await launch(9333);
const results = [];
try {
  for (const v of views) {
    const snaps = {};
    for (const [label, url] of [["old", OLD], ["new", NEW]]) {
      const page = await openPage(browser.port, { ...v, block: BLOCK, init: SEED_SCRIPT });
      await page.goto(url);
      await sleep(Number(process.env.WAIT || 3500));
      const dom = await page.evaluate(DOM_SNAPSHOT);
      writeFileSync(`${OUT}${v.name}-${label}.html`, dom);
      await page.evaluate(FREEZE); await sleep(300);
      const top = await page.screenshot();
      writeFileSync(`${OUT}${v.name}-${label}-top.png`, Buffer.from(top, "base64"));
      await page.evaluate(`(() => { const m = document.querySelector('.App__main-view'); m.scrollTop = m.scrollHeight; return 1; })()`); await sleep(400);
      const bottom = await page.screenshot();
      writeFileSync(`${OUT}${v.name}-${label}-bottom.png`, Buffer.from(bottom, "base64"));
      snaps[label] = { top, bottom, page, logs: page.logs };
    }
    let domDiff = "";
    try { execSync(`diff -u ${OUT}${v.name}-old.html ${OUT}${v.name}-new.html > ${OUT}${v.name}-dom.diff`); } catch { domDiff = execSync(`wc -l < ${OUT}${v.name}-dom.diff`).toString().trim() + " diff lines"; }
    const topDiff = await pixelDiff(snaps.new.page, snaps.old.top, snaps.new.top);
    const bottomDiff = await pixelDiff(snaps.new.page, snaps.old.bottom, snaps.new.bottom);
    results.push({ view: v.name, dom: domDiff || "identical", topDiff, bottomDiff, oldErrors: snaps.old.logs.filter((l) => /^(error|EXC)/.test(l)), newErrors: snaps.new.logs.filter((l) => /^(error|EXC)/.test(l)) });
    snaps.old.page.close(); snaps.new.page.close();
  }
} finally { browser.close(); }
console.log(JSON.stringify(results, null, 2));
