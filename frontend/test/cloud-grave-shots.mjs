// Screenshots of the merged home visuals (song cloud "Your top bones", graveyard "Back from the grave") and the
// Now Playing equalizer-bars menu, phone 393×852 + desktop 1440×900, Web and App mode → test/out/cloud-grave-v2/.
// Also prints the home's section list (the merged rows must be gone) and the autoplay-marker count.
// Run: APP=http://localhost:4307/ CDP_PORT=9552 node --experimental-websocket test/cloud-grave-shots.mjs [web|app]
import { mkdirSync, writeFileSync } from "node:fs";
import { launch, openPage, sleep } from "./cdp.mjs";

const APP = process.env.APP || "http://localhost:4307/";
const OUT = new URL("./out/cloud-grave-v2/", import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });
const MODES = process.argv.slice(2).length ? process.argv.slice(2) : ["web", "app"];
const SEED = `(() => { const songs = JSON.parse(localStorage.getItem('songsLS') || '[]').filter((s) => typeof s.id === 'number'); const names = [['Moonlit Bones','The Hollow Choir'],['Last Dance in the Crypt','Velvet Marrow'],['Dust & Echoes','Grave Static'],['Night Shift Waltz','Ossuary FM'],['Ribs of Rain','Candle Kids'],['Lantern Hymn','Sleepless Saints']]; const extra = names.map(([n, a], i) => ({ ...songs[i * 4], id: 'itunes:90' + i, songName: n, songSinger: a })); const all = JSON.parse(localStorage.getItem('songsLS') || '[]').filter((s) => !String(s.id).startsWith('itunes:90')); localStorage.setItem('songsLS', JSON.stringify([...all, ...extra])); localStorage.setItem('playSongDataLS', JSON.stringify([...extra.map((e) => e.id), 3,7,11,14,19,22,25,28,2,5,9,13,17,21,26,29,1])); })()`;
const browser = await launch(Number(process.env.CDP_PORT || 9552));
for (const mode of MODES) {
  for (const [w, h] of [[393, 852], [1440, 900]]) {
    const phone = w <= 768;
    const tag = `${mode}-${phone ? "phone" : "desktop"}`;
    const page = await openPage(browser.port, { width: w, height: h, mobile: phone });
    const waitFor = async (expr, ms = 45000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await page.evaluate(expr).catch(() => null); if (v) return v; await sleep(300); } return null; };
    const snap = async (name) => writeFileSync(`${OUT}${tag}-${name}.png`, Buffer.from(await page.screenshot(), "base64"));
    await page.goto(APP); await sleep(400);
    await page.evaluate(`localStorage.clear(); localStorage.setItem('marrowModeLS', '${mode}')`);
    await page.goto(APP); await sleep(2500);
    await page.evaluate(SEED);
    await page.goto(APP);
    await waitFor(`document.querySelector('.hv-cloud .hv-orb')`);
    await waitFor(`!document.querySelector('#onlineRows > section[hidden]') && document.querySelector('.hv-grave .hv-stone[data-song-id]')`);
    await sleep(2500);
    await page.evaluate(`document.getElementById('audioPlayer')?.pause()`);
    const info = await page.evaluate(`(() => {
      const secs = [...document.querySelectorAll('main.App__main-view section')].filter((s) => !s.closest('[hidden]') && s.offsetParent && !s.closest('.App__search, [app-ytm-view]')).map((s) => (s.querySelector('h2')?.textContent || s.getAttribute('aria-label') || '?').trim());
      const ids = [...document.querySelectorAll('main .App__section-grid-item[data-song-id]')].map((e) => e.dataset.songId);
      return { sections: secs, markers: ids.length, dups: ids.length - new Set(ids).size, orbs: document.querySelectorAll('.hv-orb').length, cloudMarkers: document.querySelectorAll('.hv-cloud .hv-marker').length, stones: document.querySelectorAll('.hv-stone').length, graveMarkers: document.querySelectorAll('.hv-grave [data-song-id]').length };
    })()`);
    console.log(tag, JSON.stringify(info));
    const to = (sel, dy = 70) => page.evaluate(`(() => { const el = document.querySelector('${sel}'); const m = document.querySelector('main.App__main-view'); m.scrollTo(0, m.scrollTop + el.getBoundingClientRect().top - m.getBoundingClientRect().top - ${dy}); })()`);
    await to('.hv-cloud-row'); await sleep(900); await snap("cloud");
    await to('.hv-grave'); await sleep(1200); await snap("grave");
    await page.evaluate(`(() => { const y = document.querySelector('.hv-g-yard'); y.scrollLeft = y.scrollWidth * 0.45; })()`); await sleep(700); await snap("grave-scrolled");
    // Now Playing: the equalizer-bars menu (desktop) / the bars open the one-page sheet (phone)
    await page.evaluate(`document.querySelector('.App__now-menu-toggle').click()`); await sleep(400); await snap("now-menu");
    if (!phone) { await page.evaluate(`document.querySelector('.App__now-menu-item[data-tab="queue"]').click()`); await sleep(900); await snap("now-queue"); }
    page.close();
  }
}
browser.close();
process.exit(0);
