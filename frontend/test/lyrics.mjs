// Live lyrics + phone sheet check: plays "Shape of You" (local song with synced LRCLIB lyrics) in both apps.
import { writeFileSync } from "node:fs";
import { launch, openPage, sleep } from "./cdp.mjs";
const OUT = new URL("./out/", import.meta.url).pathname;
const BLOCK = ["*audius.co*", "*googleapis.com/youtube*", "*itunes.apple.com*"];
const res = {};
let port = 9360;
for (const mobile of [false, true]) for (const [label, url] of [["old", "http://localhost:5180/"], ["new", "http://localhost:4280/"]]) {
  const b = await launch(port++);
  const p = await openPage(b.port, mobile ? { width: 400, height: 850, mobile: true, block: BLOCK } : { block: BLOCK });
  await p.goto(url); await sleep(3500);
  await p.evaluate(`[...document.querySelectorAll('.App__section-grid-item')].find(c => c.querySelector('.songName')?.textContent.trim() === 'Shape of You').click()`);
  await sleep(2500);
  await p.evaluate(`(() => { const a = document.querySelector('#audioPlayer'); a.currentTime = 60; return 1; })()`);
  await sleep(4000);
  if (mobile) { await p.evaluate(`document.querySelector('#nowPanelToggle')?.click() ?? document.querySelector('.function .music').click()`); await sleep(1500);
    await p.evaluate(`(() => { const b = document.querySelector('#youtubeBox'); b.scrollTop = b.scrollHeight; return 1; })()`); await sleep(1500); }
  const info = await p.evaluate(`JSON.stringify({
    lines: document.querySelectorAll('#lyricsBody p').length,
    active: document.querySelector('#lyricsBody .is-active')?.textContent,
    past: document.querySelectorAll('#lyricsBody .is-past').length,
    scrolled: document.querySelector('#lyricsBody').scrollTop > 0,
    fill: document.querySelector('#lyricsBody .is-active')?.style.getPropertyValue('--fill'),
    panel: document.querySelector('#youtubeBox').className, hidden: document.querySelector('#youtubeBox').hidden,
    time: document.querySelector('#audioPlayer').currentTime.toFixed(1), mood: document.body.dataset.mood,
    car: document.querySelector('#rideCar').style.left, errors: 0 })`);
  writeFileSync(`${OUT}lyrics-${mobile ? "phone" : "desktop"}-${label}.png`, Buffer.from(await p.screenshot(), "base64"));
  res[`${mobile ? "phone" : "desktop"} ${label}`] = { ...JSON.parse(info), errors: p.logs.filter((l) => /^(error|EXC)/.test(l)) };
  p.close(); b.close(); await sleep(400);
}
console.log(JSON.stringify(res, null, 1));
