// Phone home ("zoomed-out" layout, browse/m-home/*, src/mobile-home.css) in headless Chrome, both modes:
//  - screenshots of the home top / middle / bottom at 393×852 (iPhone 16) and 360×780 (small Android)
//    → test/out/mobile-home/<mode>-<w>-<top|mid|bottom>.png, plus desktop 1440×900 → <mode>-desktop.png
//  - songs visible on the first screens, no horizontal page overflow
//  - the → chip opens the Your Library drawer, "Play all" plays a row as a queue, ⋮ → Play next / Save to playlist
//  - the home visuals (browse/home-viz/, 2026-11-29 v3): cover flow (3D turn), bone chart, graveyard (seeded
//    history + 3 merged rows, parallax, long-press menu, no dots), song cloud "Your top bones" (Marrow's 5 rows merged,
//    ≤ 28 covers, no overlaps); the merged rows gone; tap plays; caption ⋮ opens the song menu; every song once per page;
//    reduced motion switches the loops / 3D off. Same checks on desktop.
// Needs the Angular dev server (APP) and Django on :8000.
// Run: APP=http://localhost:4299/ node --experimental-websocket test/mobile-home.mjs [web|app]
import { mkdirSync, writeFileSync } from "node:fs";
import { launch, openPage, sleep } from "./cdp.mjs";

const APP = process.env.APP || "http://localhost:4299/";
const OUT = new URL("./out/home-v3/", import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });
const MODES = process.argv.slice(2).length ? process.argv.slice(2) : ["web", "app"];
const SIZES = (process.env.SIZES || "393x852,360x780").split(",").map((s) => s.split("x").map(Number));
const ONLY_SHOTS = !!process.env.SHOTS_ONLY;

const SEED = `(() => { const songs = JSON.parse(localStorage.getItem('songsLS') || '[]').filter((s) => typeof s.id === 'number'); const names = [['Moonlit Bones','The Hollow Choir'],['Last Dance in the Crypt','Velvet Marrow'],['Dust & Echoes','Grave Static'],['Night Shift Waltz','Ossuary FM'],['Ribs of Rain','Candle Kids'],['Lantern Hymn','Sleepless Saints']]; const extra = names.map(([n, a], i) => ({ ...songs[i * 4], id: 'itunes:90' + i, songName: n, songSinger: a })); const all = JSON.parse(localStorage.getItem('songsLS') || '[]').filter((s) => !String(s.id).startsWith('itunes:90')); localStorage.setItem('songsLS', JSON.stringify([...all, ...extra])); localStorage.setItem('playSongDataLS', JSON.stringify([...extra.map((e) => e.id), 3,7,11,14,19,22,25,28,2,5,9,13,17,21,26,29,1])); })()`;

// The home's section list: visual format + title (Marrow's own rows are shuffled per load → "local"). Web and App
// mode must give the same list (user rule 2026-11-29: one UI, only the data source differs).
const FORMATS = ['hv-flow', 'hv-chart', 'hv-cloud', 'hv-grave', 'm-dial', 'App__lounge', 'm-community', 'm-banner-wrap', 'm-list', 'm-cards', 'App__quick-links', 'App__section-grid-container'];
const STRUCTURE = `(() => [...document.querySelectorAll('main.App__main-view section')]
  .filter((s) => !s.closest('[hidden]') && s.offsetParent !== null && !s.closest('.App__search, [app-ytm-view]'))
  .map((s) => {
    const f = ${JSON.stringify(FORMATS)}.find((c) => s.classList.contains(c) || s.querySelector('.' + c)) || '?';
    const t = s.classList.contains('mw-local-row') ? 'local' : (s.querySelector('h2')?.textContent || s.getAttribute('aria-label') || '').trim();
    return f + ':' + t;
  }))()`;
const structures = {};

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
  // listening history: 6 older songs in no row (→ graveyard) + Marrow's own songs lately
  await sleep(1500);
  await page.evaluate(SEED);
  await page.goto(APP);
  await waitFor(`document.querySelector('.mw-local-row')`, 20000);
  await waitFor(`document.querySelectorAll('#onlineRows section:not([hidden]) [data-song-id]').length >= 8`, 45000);
  await waitFor(`!document.querySelector('#onlineRows > section[hidden]')`, 45000); // every row answered
  await sleep(2500);
};
const scrollMain = (y) => page.evaluate(`(() => { const m = document.querySelector('main.App__main-view'); m.scrollTo(0, ${y}); return m.scrollHeight; })()`);

// ---------- the home visuals ----------
async function vizChecks(label, shot) {
  const main = `document.querySelector('main.App__main-view')`;
  const scrollTo = (sel) => page.evaluate(`(() => { const el = document.querySelector('${sel}'); if (!el) return false; const m = ${main}; const sec = el.closest('section') || el; m.scrollTo(0, m.scrollTop + sec.getBoundingClientRect().top - m.getBoundingClientRect().top - 60); return true; })()`);
  const lastPlayed = `(() => { const h = JSON.parse(localStorage.getItem('playSongDataLS') || '[]'); return String(h[h.length - 1]); })()`;
  const stop = () => page.evaluate(`document.querySelector('#audioPlayer')?.pause()`);

  // every song card on the page is there once (autoplay order)
  const dup = await page.evaluate(`(() => { const ids = [...document.querySelectorAll('main .App__section-grid-item[data-song-id]')].map((e) => e.dataset.songId); return { n: ids.length, dups: ids.length - new Set(ids).size }; })()`);
  check(`${label}: each song once per page`, dup.dups === 0, JSON.stringify(dup));

  // cover flow: first song row, turns in 3D (scroll-driven) or falls back to flat
  const flow = await page.evaluate(`(() => { const f = document.querySelector('.hv-flow'); if (!f) return null; const first = [...document.querySelectorAll('main section:not([hidden]) .songRow')].find((r) => r.querySelector('[data-song-id]')); const it = f.querySelectorAll('.hv-flow-item'); return { first: first === f, items: it.length, anim: getComputedStyle(it[0]).animationName, caption: f.querySelector('.hv-caption-title')?.textContent.trim() }; })()`);
  check(`${label}: cover flow is the first song row`, flow && flow.first && flow.items >= 5 && /hv-flow/.test(flow.anim) && flow.caption, JSON.stringify(flow));
  await scrollTo('.hv-flow');
  await sleep(500);
  const flowPick = await page.evaluate(`(() => { const it = document.querySelectorAll('.hv-flow .hv-flow-item')[3]; it.click(); return it.dataset.songId; })()`);
  check(`${label}: tap a cover plays it`, !!(await waitFor(`${lastPlayed} === ${JSON.stringify(flowPick)}`, 15000)), flowPick);
  await stop();
  await sleep(700);
  await snap(`${shot}-flow`);
  check(`${label}: the tapped cover comes to the middle`, await page.evaluate(`document.querySelector('.hv-flow .hv-flow-item.is-focus')?.dataset.songId === ${JSON.stringify(flowPick)}`));

  // caption ⋮ → song menu
  await page.evaluate(`document.querySelector('.hv-flow .hv-more').click()`);
  await sleep(250);
  const menu = await page.evaluate(`[...document.querySelectorAll('.m-menu button')].map((b) => b.textContent.trim())`);
  check(`${label}: cover flow ⋮ opens the song menu`, menu.some((t) => t.includes('Play next')) && menu.some((t) => t.includes('Save')) && menu.some((t) => /Liked/.test(t)), menu.join(' | '));
  await page.evaluate(`document.body.click()`);
  await sleep(200);

  // bone chart
  const chart = await page.evaluate(`(() => { const c = document.querySelector('.hv-chart'); if (!c) return null; const bars = [...c.querySelectorAll('.hv-bar')]; const h = bars.map((b) => +b.style.getPropertyValue('--h')); return { bars: bars.length, falling: h.every((v, i) => !i || v <= h[i - 1]) }; })()`);
  check(`${label}: bone chart with its top 10, tallest first`, chart && chart.bars >= 5 && chart.bars <= 10 && chart.falling, JSON.stringify(chart));
  if (chart) {
    await scrollTo('.hv-chart');
    await sleep(1400);
    await snap(`${shot}-chart`);
    const risen = await page.evaluate(`document.querySelector('.hv-chart').classList.contains('is-seen')`);
    const pick = await page.evaluate(`(() => { const b = document.querySelectorAll('.hv-chart .hv-bar')[1]; b.click(); return b.dataset.songId; })()`);
    check(`${label}: tap a bar plays it (bars rose on screen)`, risen && !!(await waitFor(`${lastPlayed} === ${JSON.stringify(pick)}`, 15000)), pick);
    await stop();
  }

  // merged rows (v4): Lo-fi / EDM / Pop live in the graveyard, Marrow's five own rows in the song cloud
  const merged = await page.evaluate(`(() => { const titles = [...document.querySelectorAll('main section h2')].filter((h) => h.offsetParent).map((h) => h.textContent.trim()); return { gone: ['Lo-fi flips', 'EDM & Dance', 'Pop hits'].filter((t) => titles.includes(t)), local: document.querySelectorAll('main .mw-local-row').length, ownRows: ['Made for you', 'Your top mixes', 'Top Bollywood Songs', 'Hollywood x Bollywood Mash-Ups', 'Top Hollywood Songs'].filter((t) => titles.includes(t)) }; })()`);
  check(`${label}: the merged rows are gone from the page (3 online rows, 5 own rows)`, !merged.gone.length && merged.local === 1 && !merged.ownRows.length, JSON.stringify(merged));

  // graveyard: old plays (no autoplay markers) first, then the merged rows' songs (markers)
  const grave = await page.evaluate(`(() => { const g = document.querySelector('.hv-grave'); if (!g) return null; const stones = [...g.querySelectorAll('.hv-stone')]; const names = stones.map((e) => e.querySelector('.hv-stone-title').textContent.trim()); const old = stones.find((e) => e.querySelector('.hv-stone-title').textContent.trim() === 'Moonlit Bones'); const shapes = new Set(stones.map((e) => [...e.classList].find((c) => c.startsWith('hv-stone--')))); const more = g.querySelector('.hv-stone-more'); return { stones: names.length, markers: g.querySelectorAll('[data-song-id]').length, oldIsMarker: !!old?.dataset.songId, hasOld: !!old, shapes: shapes.size, back: g.querySelectorAll('.hv-stone.is-back').length, dots: more ? getComputedStyle(more).display !== 'none' && +getComputedStyle(more).opacity > 0 : false, wide: g.querySelector('.hv-g-yard').scrollWidth > g.querySelector('.hv-g-yard').clientWidth + 50 }; })()`);
  check(`${label}: graveyard = old plays + the merged rows (varied stones, two depths, scrolls sideways)`, grave && grave.stones >= 10 && grave.hasOld && !grave.oldIsMarker && grave.markers >= 6 && grave.shapes >= 5 && grave.back > 3 && grave.wide, JSON.stringify(grave));
  check(`${label}: no ⋮ dots on the stones`, grave && !grave.dots);
  if (grave) {
    await scrollTo('.hv-grave');
    await sleep(900);
    await snap(`${shot}-grave`);
    // parallax: trees move slower than the stones
    const para = await page.evaluate(`new Promise((done) => { const y = document.querySelector('.hv-g-yard'); y.scrollLeft = 400; setTimeout(() => { const t = new DOMMatrix(getComputedStyle(document.querySelector('.hv-g-trees')).transform).m41; const f = new DOMMatrix(getComputedStyle(document.querySelector('.hv-g-fence')).transform).m41; done({ x: y.scrollLeft, trees: Math.round(t), fence: Math.round(f) }); y.scrollLeft = 0; }, 300); })`);
    check(`${label}: graveyard parallax (trees and fence slower than the stones)`, para.trees < 0 && para.fence < para.trees && -para.fence < para.x, JSON.stringify(para));
    await sleep(300);
    await page.evaluate(`document.querySelector('.hv-grave .hv-stone-face').click()`);
    check(`${label}: tap a stone plays it`, !!(await waitFor(`${lastPlayed}.startsWith('itunes:90')`, 15000)));
    await stop();
    // long-press (touch) on a stone opens the song menu and doesn't play it
    if (label.match(/ \d+$/)) {
      const before = await page.evaluate(lastPlayed);
      const r = await page.evaluate(`(() => { const s = document.querySelectorAll('.hv-grave .hv-stone:not(.is-back) .hv-stone-face')[1]; const b = s.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height * 0.6 }; })()`);
      await page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: r.x, y: r.y }] });
      await sleep(750);
      await page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await sleep(400);
      const lp = await page.evaluate(`[...document.querySelectorAll('.m-menu button')].map((b) => b.textContent.trim()).join(' | ')`);
      check(`${label}: long-press a stone opens the song menu`, lp.includes('Play next') && (await page.evaluate(lastPlayed)) === before, lp);
      await page.evaluate(`document.body.click()`);
      await sleep(200);
    }
  }

  // song cloud "Your top bones": ≤ 28 covers + hidden markers for the rest, no two overlapping, bigger = more yours
  await scrollTo('.hv-cloud');
  await waitFor(`document.querySelector('.hv-cloud.is-live')`, 5000);
  await sleep(300);
  const cloud = await page.evaluate(`(() => { const c = document.querySelector('.hv-cloud'); if (!c) return null; const o = [...c.querySelectorAll('.hv-orb')].map((e) => ({ x: e.offsetLeft, y: e.offsetTop, s: e.offsetWidth })); let overlap = 0; o.forEach((a, i) => o.slice(i + 1).forEach((b) => { if (Math.hypot(a.x + a.s / 2 - b.x - b.s / 2, a.y + a.s / 2 - b.y - b.s / 2) < (a.s + b.s) / 2 - 1) overlap++; })); return { orbs: o.length, markers: c.querySelectorAll('.hv-marker[data-song-id]').length, title: c.closest('section').querySelector('h2').textContent.trim(), overlap, sizes: [...new Set(o.map((e) => e.s))].length, drift: getComputedStyle(c.querySelector('.hv-orb')).animationName }; })()`);
  check(`${label}: song cloud (≤ 28 + markers for all of Marrow's songs, no overlaps, sizes vary, drifting)`, cloud && cloud.title === 'Your top bones' && cloud.orbs >= 20 && cloud.orbs <= 28 && cloud.orbs + cloud.markers >= 28 && !cloud.overlap && cloud.sizes > 3 && /hv-drift/.test(cloud.drift), JSON.stringify(cloud));
  await snap(`${shot}-cloud`);
  const orb = await page.evaluate(`(() => { const o = document.querySelectorAll('.hv-cloud .hv-orb')[1]; o.click(); return o.dataset.songId; })()`);
  check(`${label}: tap a soul plays it`, !!(await waitFor(`${lastPlayed} === ${JSON.stringify(orb)}`, 15000)), orb);
  await stop();

  // "Dig through time": drag the record a third of a turn clockwise → the 2010s; its songs load; one plays
  const time = await page.evaluate(`!!document.querySelector('.hv-time')`);
  check(`${label}: "Dig through time" is on the home`, time);
  if (time) {
    await scrollTo('.hv-time');
    await waitFor(`document.querySelectorAll('.hv-time [data-time-song]').length > 0`, 30000);
    await sleep(600);
    const c = await page.evaluate(`(() => { const r = document.querySelector('.hv-time-canvas').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, rad: Math.min(r.width, r.height) * 0.38 }; })()`);
    const at = (deg) => ({ x: c.x + Math.cos((deg * Math.PI) / 180) * c.rad, y: c.y + Math.sin((deg * Math.PI) / 180) * c.rad });
    let p = at(-60);
    await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...p, button: 'left', clickCount: 1 });
    for (let d = -60; d <= 62; d += 6) { p = at(d); await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...p, button: 'left', buttons: 1 }); await sleep(16); }
    await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...p, button: 'left', clickCount: 1 });
    const year = await waitFor(`document.querySelector('.hv-time-year').textContent === '2010' && document.querySelector('.hv-time-bar .hv-caption-title').textContent.includes("'10s") && document.querySelectorAll('.hv-time [data-time-song]').length && document.querySelector('.hv-time-year').textContent`, 30000);
    await sleep(800);
    await snap(`${shot}-time`);
    check(`${label}: dragging the record travels to the 2010s`, year === '2010', String(year));
    const pick = await page.evaluate(`(() => { const all = document.querySelectorAll('.hv-time [data-time-song]'); const b = all[all.length > 1 ? 1 : 0]; b.click(); return b.dataset.timeSong; })()`);
    check(`${label}: a song of that decade plays`, !!(await waitFor(`${lastPlayed} === ${JSON.stringify(pick)}`, 15000)), pick);
    await stop();
    await page.evaluate(`document.querySelector('.hv-time-play').click()`);
    check(`${label}: "Play this decade" plays its songs`, !!(await waitFor(`${lastPlayed} === document.querySelector('.hv-time [data-time-song]').dataset.timeSong`, 15000)));
    await stop();
  }

  // off screen: loops stop (no .is-live)
  await page.evaluate(`${main}.scrollTo(0, 0)`);
  await sleep(500);
  check(`${label}: off-screen visuals are paused`, await page.evaluate(`!document.querySelector('.hv-cloud.is-live, .hv-grave.is-live, .hv-chart.is-live')`));

  // reduced motion: no 3D turn, no drift
  await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await sleep(200);
  const rm = await page.evaluate(`({ flow: getComputedStyle(document.querySelector('.hv-flow-item')).animationName, orb: getComputedStyle(document.querySelector('.hv-orb')).animationName })`);
  check(`${label}: reduced motion turns the motion off`, rm.flow === 'none' && rm.orb === 'none', JSON.stringify(rm));
  await page.send('Emulation.setEmulatedMedia', { features: [] });
}

for (const mode of MODES) {
  console.log(`\n== ${mode} mode ==`);
  for (const [w, h] of SIZES) {
    page = await openPage(browser.port, { width: w, height: h, mobile: true });
    await start(mode);
    await snap(`${mode}-${w}-top`);
    (structures[`${w}`] ||= {})[mode] = await page.evaluate(STRUCTURE);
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
    const comm = await page.evaluate(`(() => { const c = document.querySelector('.m-community'); if (!c) return null; const m = document.querySelector('main.App__main-view'); m.scrollTo(0, c.offsetTop - 60); return c.querySelectorAll('.m-comm-list li').length; })()`);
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

    if (!ONLY_SHOTS) await vizChecks(`${mode} ${w}`, `${mode}-${w}`);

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
      const second = await page.evaluate(`(() => { const row = document.querySelectorAll('#onlineRows section:not([hidden]) .m-song')[1]; row.querySelector('.m-more').click(); return row.dataset.songId; })()`);
      await sleep(300);
      await snap(`${mode}-${w}-menu`);
      await page.evaluate(`[...document.querySelectorAll('.m-menu button')].find(b => b.textContent.includes('Play next')).click()`);
      await sleep(300);
      const queued = await page.evaluate(`(localStorage.getItem('upNextLS') || '') + '|' + document.body.innerText.slice(0, 0)`);
      const inQueue = await page.evaluate(`!!document.querySelector('.m-song[data-song-id=${JSON.stringify(second)}] .m-queued, .m-song[data-song-id=${JSON.stringify(second)}].is-queued')`);
      check(`${mode}: ⋮ → Play next queues the song`, inQueue, `${second} ${queued.slice(0, 60)}`);
      // ⋮ → Save to playlist opens the picker
      await page.evaluate(`document.querySelectorAll('#onlineRows section:not([hidden]) .m-song')[2].querySelector('.m-more').click()`);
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
  (structures.desktop ||= {})[mode] = await page.evaluate(STRUCTURE);
  if (!ONLY_SHOTS) await vizChecks(`${mode} desktop`, `${mode}-desktop`);
  check(`${mode}: desktop has no phone home`, await page.evaluate(`!document.querySelector('.m-home-dial, .m-lib-chip') || !document.querySelector('.m-lib-chip').offsetParent`));
  page.close();
}

// one UI: the same sections (format + title) in Web and App mode
for (const [size, byMode] of Object.entries(structures)) {
  if (!byMode.web || !byMode.app) continue;
  const same = JSON.stringify(byMode.web) === JSON.stringify(byMode.app);
  check(`${size}: same home sections in Web and App mode`, same, same ? `${byMode.web.length} sections` : `\n  web: ${byMode.web.join(' | ')}\n  app: ${byMode.app.join(' | ')}`);
}

browser.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
