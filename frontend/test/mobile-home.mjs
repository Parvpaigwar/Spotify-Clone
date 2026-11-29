// Phone home ("zoomed-out" layout, browse/m-home/*, src/mobile-home.css) in headless Chrome, both modes:
//  - screenshots of the home top / middle / bottom at 393×852 (iPhone 16) and 360×780 (small Android)
//    → test/out/mobile-home/<mode>-<w>-<top|mid|bottom>.png, plus desktop 1440×900 → <mode>-desktop.png
//  - songs visible on the first screens, no horizontal page overflow
//  - the → chip opens the Your Library drawer, "Play all" plays a row as a queue, ⋮ → Play next / Save to playlist
// Needs the Angular dev server (APP) and Django on :8000.
// Run: APP=http://localhost:4299/ node --experimental-websocket test/mobile-home.mjs [web|app]
import { mkdirSync, writeFileSync } from "node:fs";
import { launch, openPage, sleep } from "./cdp.mjs";

const APP = process.env.APP || "http://localhost:4299/";
const OUT = new URL("./out/mobile-home/", import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });
const MODES = process.argv.slice(2).length ? process.argv.slice(2) : ["web", "app"];
const SIZES = (process.env.SIZES || "393x852,360x780").split(",").map((s) => s.split("x").map(Number));
const ONLY_SHOTS = !!process.env.SHOTS_ONLY;

const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`);
};

const browser = await launch(Number(process.env.CDP_PORT || 9491));
let page;
const waitFor = async (expr, ms = 30000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await page.evaluate(expr).catch(() => null);
    if (v) return v;
    await sleep(300);
  }
  return null;
};
const snap = async (name) => writeFileSync(`${OUT}${name}.png`, Buffer.from(await page.screenshot(), "base64"));
const start = async (mode) => {
  await page.goto(APP);
  await sleep(400);
  await page.evaluate(`localStorage.clear(); localStorage.setItem('marrowModeLS', '${mode}')`);
  await page.goto(APP);
  await waitFor(`document.querySelector('.mw-local-row')`, 20000);
  await waitFor(`document.querySelectorAll('#onlineRows section:not([hidden]) [data-song-id]').length >= 8`, 45000);
  await sleep(2500);
};
const scrollMain = (y) => page.evaluate(`(() => { const m = document.querySelector('main.App__main-view'); m.scrollTo(0, ${y}); return m.scrollHeight; })()`);

for (const mode of MODES) {
  console.log(`\n== ${mode} mode ==`);
  for (const [w, h] of SIZES) {
    page = await openPage(browser.port, { width: w, height: h, mobile: true });
    await start(mode);
    await snap(`${mode}-${w}-top`);
    const height = await scrollMain(0);
    const info = await page.evaluate(`(() => {
      const m = document.querySelector('main.App__main-view').getBoundingClientRect();
      const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.top >= m.top && r.bottom <= m.bottom && r.left >= 0 && r.right <= innerWidth + 1; };
      return {
        songs: [...document.querySelectorAll('main [data-song-id]')].filter(vis).length,
        overflow: document.documentElement.scrollWidth - innerWidth,
        mainOverflow: (() => { const el = document.querySelector('main.App__main-view'); return el.scrollWidth - el.clientWidth; })(),
      };
    })()`);
    check(`${mode} ${w}: no horizontal page overflow`, info.overflow <= 0 && info.mainOverflow <= 0, JSON.stringify(info));
    // songs per screen while scrolling down a screen at a time
    const perScreen = [];
    for (let y = 0; y < Math.min(height, h * 4); y += h - 150) {
      await scrollMain(y);
      await sleep(250);
      perScreen.push(await page.evaluate(`(() => {
        const m = document.querySelector('main.App__main-view').getBoundingClientRect();
        return [...document.querySelectorAll('main [data-song-id], main [app-collection-card], main .m-dial-tile')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.top >= m.top - 1 && r.bottom <= m.bottom + 1 && r.left >= -1 && r.right <= innerWidth + 1; }).length;
      })()`));
    }
    check(`${mode} ${w}: many items per screen`, Math.max(...perScreen) >= 8, `items per screen: ${perScreen.join(", ")}`);
    // the community card + the Browse banner
    const comm = await page.evaluate(`(() => { const c = document.querySelector('.m-community'); if (!c) return null; const m = document.querySelector('main.App__main-view'); m.scrollTo(0, c.offsetTop - 60); return c.querySelectorAll('.m-ritual-list li').length; })()`);
    await sleep(900);
    await snap(`${mode}-${w}-community`);
    check(`${mode} ${w}: community card with its first songs`, comm >= 1, `${comm} songs listed`);
    await scrollMain(Math.round(height * 0.4));
    await sleep(900);
    await snap(`${mode}-${w}-mid`);
    await scrollMain(height);
    await sleep(900);
    await snap(`${mode}-${w}-bottom`);
    await scrollMain(0);

    if (!ONLY_SHOTS && w === SIZES[0][0]) {
      // → chip opens the drawer
      await page.evaluate(`document.querySelector('.m-lib-chip').click()`);
      await sleep(500);
      const drawer = await page.evaluate(`document.querySelector('.App__nav-bar').classList.contains('is-drawer-open')`);
      await snap(`${mode}-${w}-drawer`);
      check(`${mode}: → chip opens Your Library`, drawer && !(await page.evaluate(`!!document.querySelector('.App__top-bar .m-lib-open')?.offsetParent`)));
      await page.evaluate(`document.querySelector('.m-lib-close').click()`);
      await sleep(400);

      // Play all on the first song list row
      const rowTitle = await page.evaluate(`(() => { const b = document.querySelector('#onlineRows section:not([hidden]) .m-playall'); b.click(); return b.closest('section').querySelector('h2').textContent.trim(); })()`);
      const first = await page.evaluate(`document.querySelector('#onlineRows section:not([hidden]) .m-playall').closest('section').querySelector('[data-song-id]').dataset.songId`);
      const playing = await waitFor(`(() => { const h = JSON.parse(localStorage.getItem('playSongDataLS') || '[]'); return String(h[h.length - 1]) === ${JSON.stringify(first)} && document.querySelector('#audioPlayer')?.currentSrc; })()`, 30000);
      check(`${mode}: Play all plays the row from its first song`, !!playing, `${rowTitle}: ${first}`);
      await page.evaluate(`document.querySelector('#audioPlayer').pause()`);

      // ⋮ → Play next
      const second = await page.evaluate(`(() => { const row = document.querySelectorAll('#onlineRows section:not([hidden]) [data-song-id]')[1]; row.querySelector('.m-more').click(); return row.dataset.songId; })()`);
      await sleep(300);
      await snap(`${mode}-${w}-menu`);
      await page.evaluate(`[...document.querySelectorAll('.m-menu button')].find(b => b.textContent.includes('Play next')).click()`);
      await sleep(300);
      const queued = await page.evaluate(`(localStorage.getItem('upNextLS') || '') + '|' + document.body.innerText.slice(0, 0)`);
      const inQueue = await page.evaluate(`!!document.querySelector('.m-song[data-song-id=${JSON.stringify(second)}] .m-queued, .m-song[data-song-id=${JSON.stringify(second)}].is-queued')`);
      check(`${mode}: ⋮ → Play next queues the song`, inQueue, `${second} ${queued.slice(0, 60)}`);
      // ⋮ → Save to playlist opens the picker
      await page.evaluate(`document.querySelectorAll('#onlineRows section:not([hidden]) [data-song-id]')[2].querySelector('.m-more').click()`);
      await sleep(200);
      await page.evaluate(`[...document.querySelectorAll('.m-menu button')].find(b => b.textContent.includes('Save')).click()`);
      const picker = await waitFor(`!!document.querySelector('[app-playlist-picker] *')`, 5000);
      await snap(`${mode}-${w}-picker`);
      check(`${mode}: ⋮ → Save to playlist opens the picker`, picker);
      await page.evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); document.body.click()`);
      await sleep(300);

      // a mood chip runs its search / opens its mood page
      await page.evaluate(`document.querySelector('[data-mood-chip]').click()`);
      const mood = await waitFor(`document.querySelectorAll('#searchResults [data-song-id]').length || (document.querySelector('[app-browse-page]') && document.querySelectorAll('[app-browse-page] [app-collection-card]').length)`, 40000);
      await sleep(800);
      await snap(`${mode}-${w}-mood`);
      check(`${mode}: a mood chip shows its songs`, mood > 0, `${mood} items`);
    }
    page.close();
  }
  // desktop must stay as it was
  page = await openPage(browser.port, { width: 1440, height: 900 });
  await start(mode);
  await snap(`${mode}-desktop`);
  check(`${mode}: desktop has no phone home`, await page.evaluate(`!document.querySelector('.m-home-dial, .m-lib-chip') || !document.querySelector('.m-lib-chip').offsetParent`));
  page.close();
}

browser.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
