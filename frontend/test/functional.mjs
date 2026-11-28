// Runs the same user actions on the old app and the Angular app; after each step compares
// normalised DOM + localStorage. iTunes is stubbed with fixed results; other external APIs are blocked.
import { writeFileSync } from "node:fs";
import { execSync } from "node:child_process";
import { launch, openPage, sleep, SEED_SCRIPT, DOM_SNAPSHOT } from "./cdp.mjs";

const OLD = process.env.OLD || "http://localhost:5180/";
const NEW = process.env.NEW || "http://localhost:4280/";
const OUT = new URL("./out/func/", import.meta.url).pathname;
execSync(`rm -rf ${OUT} && mkdir -p ${OUT}`);
const MOBILE = process.env.MOBILE === "1";
const BLOCK = ["*lrclib.net*", "*audius.co*", "*googleapis.com/youtube*", "*youtube.com*", "*ytimg.com*"];

const itunes = (term) => {
  const results = Array.from({ length: 8 }, (_, i) => ({
    wrapperType: "track", kind: "song", trackId: 1000 + i + term.length * 100, trackName: `${term} song ${i}`,
    artistName: i % 2 ? "Test Artist" : `${term} Singer`, artworkUrl100: "http://localhost:5180/images/Believer.jpg",
    previewUrl: "http://localhost:5180/songs/Believer.mp3", primaryGenreName: i % 3 ? "Pop" : "Bollywood", trackTimeMillis: 200000 + i * 1000,
  }));
  return JSON.stringify({ resultCount: results.length, results });
};

const NORMALISE = `(html) => html
  .replace(/(id="(?:current-time|song-duration)"[^>]*>)\\n?[^<]*/g, '$1')
  .replace(/ style="[^"]*"/g, (m, o, s) => m) `;
const SNAP = `(() => { const html = ${DOM_SNAPSHOT};
  return html
    .replace(/(<span id="current-time"[^>]*>)\\n?[^<]*/g, '$1T')
    .replace(/(<span id="song-duration"[^>]*>)\\n?[^<]*/g, '$1T')
    .replace(/<(div|span|p) ([^>]*?)style="[^"]*(?:width|left|--fill|transform)[^"]*"/g, '<$1 $2style="DYN"');
})()`;
const LS = `JSON.stringify(Object.fromEntries(Object.keys(localStorage).sort().filter(k => !/Cache|cache|resumeLS/.test(k)).map(k => [k, localStorage.getItem(k)])), null, 1)`;

const steps = [
  ["load", null],
  ["click 2nd card of first row", `document.querySelectorAll('#songContainer .App__section-grid-item')[1].click()`],
  ["pause", `document.querySelector('.pauseButton').click()`],
  ["play", `document.querySelector('.pauseButton').click()`],
  ["like", `document.querySelector('.likeButton').click()`],
  ["play-next on 4th card", `document.querySelectorAll('#songContainer .App__section-grid-item .cardNext')[3].click()`],
  ["right-click 5th card", `document.querySelectorAll('#songContainer .App__section-grid-item')[4].dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))`],
  ["forward (takes Play next)", `document.querySelector('.forwardButton').click()`],
  ["forward (picker)", `document.querySelector('.forwardButton').click()`],
  ["backward", `document.querySelector('.backwardButton').click()`],
  ["show all first row", `document.querySelector('.seeall').click()`],
  ["settings open", `document.querySelector('#settingsButton').click()`],
  ["light mode joke", `document.querySelector('#lightModeToggle').click()`],
  ["close settings by outside click", `document.querySelector('.App__greeting').click()`],
  ["coming soon (shuffle)", `document.querySelector('.shuffleButton').click()`],
  ["liked songs playlist", `document.querySelector('.likedSongsPlaylist').click()`],
  ["now panel toggle", `document.querySelector('#nowPanelToggle').click()`],
  ["now panel toggle again", `document.querySelector('#nowPanelToggle').click()`],
  ["search 'arijit'", `(() => { const i = document.querySelector('#searchInput'); i.focus(); i.value = 'arijit'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`],
  ["play first search result", `document.querySelector('#searchResults .App__section-grid-item')?.click()`],
  ["volume mute", `document.querySelector('.volumeToggle').click()`],
  ["clear search", `(() => { const i = document.querySelector('#searchInput'); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); })()`],
];

const run = {};
let port = 9340;
{
  for (const [label, url] of [["old", OLD], ["new", NEW]]) {
    const browser = await launch(port++);
    const page = await openPage(browser.port, { width: MOBILE ? 400 : 1440, height: MOBILE ? 850 : 900, mobile: MOBILE, block: BLOCK, init: SEED_SCRIPT });
    await page.send("Fetch.enable", { patterns: [{ urlPattern: "*itunes.apple.com/search*" }] });
    page.on(async (m) => {
      if (m.method !== "Fetch.requestPaused") return;
      const term = new URL(m.params.request.url).searchParams.get("term") || "x";
      await page.send("Fetch.fulfillRequest", { requestId: m.params.requestId, responseCode: 200,
        responseHeaders: [{ name: "Content-Type", value: "application/json" }, { name: "Access-Control-Allow-Origin", value: "*" }],
        body: Buffer.from(itunes(term)).toString("base64") });
    });
    await page.goto(url);
    await sleep(4000);
    run[label] = [];
    for (const [name, js] of steps) {
      let err = null;
      if (js) { try { await page.evaluate(js); } catch (e) { err = e.message.split("\n")[0]; } await sleep(name.startsWith("search") ? 2500 : 1500); }
      const dom = await page.evaluate(SNAP);
      const ls = await page.evaluate(LS);
      const extra = await page.evaluate(`JSON.stringify({ bodyClass: document.body.className, mood: document.body.dataset.mood, playing: (() => { const a = document.querySelector('#audioPlayer'); return a ? { paused: a.paused, src: a.src.replace(location.origin, ''), muted: a.muted, volume: a.volume } : null; })() })`);
      run[label].push({ name, dom, ls, extra, err });
    }
    run[label].logs = page.logs.filter((l) => /^(error|EXC)/.test(l));
    page.close(); browser.close(); await sleep(500);
  }
}

const report = [];
steps.forEach(([name], i) => {
  const o = run.old[i], n = run.new[i];
  const f = (s) => `${OUT}${String(i).padStart(2, "0")}-${s}`;
  writeFileSync(f("old.html"), o.dom); writeFileSync(f("new.html"), n.dom);
  let domDiff = 0; try { execSync(`diff -u ${f("old.html")} ${f("new.html")} > ${f("dom.diff")}`); } catch { domDiff = Number(execSync(`grep -c '^[-+][^-+]' ${f("dom.diff")} || true`).toString().trim()); }
  report.push({ step: name, domDiffLines: domDiff, lsSame: o.ls === n.ls, extraSame: o.extra === n.extra, ...(o.ls !== n.ls ? { lsOld: o.ls, lsNew: n.ls } : {}), ...(o.extra !== n.extra ? { extraOld: o.extra, extraNew: n.extra } : {}), ...(o.err || n.err ? { errOld: o.err, errNew: n.err } : {}) });
});
console.log(JSON.stringify({ report, oldErrors: run.old.logs, newErrors: run.new.logs }, null, 1));
