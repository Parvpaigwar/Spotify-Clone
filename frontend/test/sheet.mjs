// Phone Now Playing sheet: open, scroll, collapse, reopen — compare classes/scroll at each step.
import { launch, openPage, sleep } from "./cdp.mjs";
const BLOCK = ["*audius.co*", "*googleapis.com/youtube*", "*itunes.apple.com*", "*lrclib.net*"];
const STATE = `JSON.stringify((() => { const b = document.querySelector('#youtubeBox'); return { cls: b.className, hidden: b.hidden, top: b.scrollTop, sh: b.scrollHeight, ch: b.clientHeight, disp: getComputedStyle(b).display, lyricsOverflow: getComputedStyle(document.querySelector('#lyricsBody')).overflowY }; })())`;
const steps = [["load", ""], ["toggle open", "document.querySelector('#nowPanelToggle').click()"], ["scroll half", "document.querySelector('#youtubeBox').scrollTop = 150"],
  ["scroll bottom", "(b => b.scrollTop = b.scrollHeight)(document.querySelector('#youtubeBox'))"], ["collapse via close", "document.querySelector('#youtubeClose').click()"],
  ["scroll collapsed", "(b => b.scrollTop = b.scrollHeight)(document.querySelector('#youtubeBox'))"], ["title tap open", "document.querySelector('.function .music').click()"], ["toggle close", "document.querySelector('#nowPanelToggle').click()"]];
let port = 9370; const out = {};
for (const [label, url] of [["old", "http://localhost:5180/"], ["new", "http://localhost:4280/"]]) {
  const b = await launch(port++); const p = await openPage(b.port, { width: 400, height: 850, mobile: true, block: BLOCK });
  await p.goto(url); await sleep(3500); out[label] = [];
  for (const [n, js] of steps) { if (js) await p.evaluate(js); await sleep(700); out[label].push([n, await p.evaluate(STATE)]); }
  p.close(); b.close(); await sleep(300);
}
out.old.forEach(([n, s], i) => console.log((s === out.new[i][1] ? "SAME " : "DIFF ") + n + "\n  old " + s + (s === out.new[i][1] ? "" : "\n  new " + out.new[i][1])));
