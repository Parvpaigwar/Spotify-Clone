// Bubble clouds (browse/bubbles/*, 2026-12-02) in headless Chrome, App mode, phone 390×844 + desktop 1280×800:
//  - Home style Classic (default) = the same home section list as before (format + title, like mobile-home.mjs);
//  - Profile → Settings → Home style "Bubbles" turns every song section into a bubble cloud (clouds = song sections,
//    each song once, data-song-id markers), live (no reload), saved (survives a reload); back to Classic restores
//    the exact list;
//  - finger magnify: press-and-drag (phone) / hover (desktop) scales the bubble under the finger the most, the far
//    ones stay ≈ 1, the title floats by the finger; releasing eases every bubble back to 1;
//  - a quick vertical swipe over a cloud scrolls the page and doesn't magnify; a tap plays the song;
//  - frame time while magnifying on the phone at 4× CPU throttle (p95 < 16 ms);
//  - the song cloud "Your top bones" magnifies too.
// Screenshots: test/out/bubbles/.
// Run: APP=http://localhost:4395/ node --experimental-websocket test/bubbles.mjs
import { mkdirSync, writeFileSync } from "node:fs";
import { launch, openPage, sleep } from "./cdp.mjs";

const APP = process.env.APP || "http://localhost:4395/";
const OUT = new URL("./out/bubbles/", import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });
const ONLY = process.env.ONLY; // 'phone' | 'desktop'

const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`);
};

// same section list as test/mobile-home.mjs (+ the bubble format)
const FORMATS = ['hv-flow', 'hv-chart', 'hv-cloud', 'hv-bubbles', 'hv-grave', 'm-dial', 'App__lounge', 'm-community', 'm-banner-wrap', 'm-list', 'm-cards', 'App__quick-links', 'App__section-grid-container'];
const STRUCTURE = `(() => [...document.querySelectorAll('main.App__main-view section')]
  .filter((s) => !s.closest('[hidden]') && s.offsetParent !== null && !s.closest('.App__search, [app-ytm-view]'))
  .map((s) => {
    const f = ${JSON.stringify(FORMATS)}.find((c) => s.classList.contains(c) || s.querySelector('.' + c)) || '?';
    const t = s.classList.contains('mw-local-row') ? 'local' : (s.querySelector('h2')?.textContent || s.getAttribute('aria-label') || '').trim();
    return f + ':' + t;
  }))()`;
// song sections = the online / personal rows on screen that hold songs (not the graveyard, the time dial, the cloud)
const SONG_SECTIONS = `[...document.querySelectorAll('#tasteRow > section, #onlineRows > section')].filter((s) => !s.hidden && s.offsetParent !== null && !s.matches('.hv-grave, [app-time-dial], .m-community, .m-banner-wrap') && s.querySelector('[data-song-id]'))`;
const ONCE = `(() => { const ids = [...document.querySelectorAll('main .App__section-grid-item[data-song-id], main .m-song[data-song-id]')].map((e) => e.dataset.songId); return { n: ids.length, dups: ids.length - new Set(ids).size }; })()`;
const lastPlayed = `(() => { const h = JSON.parse(localStorage.getItem('playSongDataLS') || '[]'); return String(h[h.length - 1]); })()`;
const scaleOf = `(el) => { const t = getComputedStyle(el).transform; return t === 'none' ? 1 : Math.hypot(new DOMMatrix(t).a, new DOMMatrix(t).b); }`;

const browser = await launch(Number(process.env.CDP_PORT || 9497));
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
const main = `document.querySelector('main.App__main-view')`;
const scrollToEl = (sel, offset = 90) =>
  page.evaluate(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; const m = ${main}; m.scrollTo(0, m.scrollTop + el.getBoundingClientRect().top - m.getBoundingClientRect().top - ${offset}); return true; })()`);
const stop = () => page.evaluate(`document.querySelector('#audioPlayer')?.pause()`);

async function start() {
  await page.goto(APP);
  await sleep(400);
  // the shared local "guest" may have kept another run's style on the server: start from Classic (an unsent local
  // change wins over the server's copy, preferences.service.ts)
  await page.evaluate(`localStorage.clear(); localStorage.setItem('marrowModeLS', 'app'); localStorage.setItem('marrowPrefsUnsyncedLS', JSON.stringify({ homeStyle: 'classic' }))`);
  await page.goto(APP);
  await waitFor(`document.querySelector('.mw-local-row')`, 30000);
  await waitFor(`document.querySelectorAll('#onlineRows section:not([hidden]) [data-song-id]').length >= 8`, 60000);
  await waitFor(`!document.querySelector('#onlineRows > section[hidden]')`, 45000);
  await sleep(2500);
}

async function setStyle(style, label) {
  await page.evaluate(`document.querySelector('.App__user').click()`);
  const row = await waitFor(`document.querySelector('#homeStyleSetting')`, 10000);
  if (!row) return false;
  await page.evaluate(`(() => { const r = document.querySelector('#homeStyleSetting'); r.scrollIntoView({ block: 'center' }); })()`);
  await sleep(300);
  if (label) await snap(`${label}-setting`);
  await page.evaluate(`document.querySelector('[data-home-style="${style}"]').click()`);
  await sleep(150);
  if (label) await snap(`${label}-setting-${style}`);
  await page.evaluate(`document.querySelector('#logoHome').click()`);
  await waitFor(`!document.querySelector('.ytm-view[data-view]') || !document.querySelector('.ytm-view[data-view]').offsetParent`, 5000);
  await sleep(900);
  return true;
}

/** The centre of a bubble (client coordinates) and the cloud it is in. */
const bubbleAt = (cloudSel, index) =>
  page.evaluate(`(() => { const c = document.querySelector(${JSON.stringify(cloudSel)}); const orbs = [...c.querySelectorAll('.hv-orb')]; const sky = c.querySelector('.hv-bubble-sky').getBoundingClientRect();
    const o = orbs.sort((a, b) => b.offsetWidth - a.offsetWidth)[${index}]; const r = o.getBoundingClientRect();
    return { id: o.dataset.songId, x: r.left + r.width / 2, y: r.top + r.height / 2, size: r.width, sky: { l: sky.left, t: sky.top, w: sky.width, h: sky.height } }; })()`);

/** Scales of every bubble in a cloud vs the distance of its centre from (x, y) (centres from layout, not transforms). */
const scalesAround = (cloudSel, x, y) =>
  page.evaluate(`(() => { const scale = ${scaleOf}; const c = document.querySelector(${JSON.stringify(cloudSel)}); const sky = c.querySelector('.hv-bubble-sky').getBoundingClientRect();
    return [...c.querySelectorAll('.hv-orb')].map((o) => { const cx = sky.left + o.offsetLeft + o.offsetWidth / 2; const cy = sky.top + o.offsetTop + o.offsetHeight / 2;
      return { id: o.dataset.songId, d: Math.round(Math.hypot(cx - ${x}, cy - ${y})), s: +scale(o).toFixed(3) }; }).sort((a, b) => a.d - b.d); })()`);

const touch = (type, x, y) => page.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });

async function run(kind) {
  const phone = kind === "phone";
  page = await openPage(browser.port, phone ? { width: 390, height: 844, mobile: true } : { width: 1280, height: 800 });
  await start();
  const off = await page.evaluate(STRUCTURE);
  const songSections = await page.evaluate(`${SONG_SECTIONS}.map((s) => s.querySelector('h2').textContent.trim())`);
  check(`${kind}: Classic home has no bubble rows (only the song cloud)`, !(await page.evaluate(`!!document.querySelector('#onlineRows .hv-bubbles, #tasteRow .hv-bubbles')`)) && off.some((s) => s.startsWith('hv-cloud:')), `${off.length} sections, ${songSections.length} song sections`);
  await snap(`${kind}-classic`);

  // ---------- switch to Bubbles (live, no reload) ----------
  await page.evaluate(`window.__noReload = 1`);
  const ok = await setStyle("bubbles", kind);
  check(`${kind}: Home style setting in Profile → Settings`, ok);
  await waitFor(`document.querySelectorAll('#onlineRows .hv-bubbles').length > 0`, 10000);
  await sleep(600);
  const on = await page.evaluate(`(() => { const secs = ${SONG_SECTIONS}; return { sections: secs.length, clouds: secs.filter((s) => s.querySelector('.hv-bubbles .hv-orb')).length, lists: secs.filter((s) => s.querySelector('.m-list, .hv-flow, .hv-chart, [app-song-card]')).length, titles: secs.map((s) => s.querySelector('h2').textContent.trim()), maxOrbs: Math.max(...secs.map((s) => s.querySelectorAll('.hv-orb').length)) }; })()`);
  check(`${kind}: switched live (no reload)`, (await page.evaluate(`window.__noReload`)) === 1);
  check(`${kind}: every song section is a bubble cloud`, on.sections === songSections.length && on.clouds === on.sections && on.lists === 0 && on.maxOrbs <= 24, JSON.stringify({ ...on, titles: on.titles.length }));
  check(`${kind}: same song sections, same titles`, JSON.stringify(on.titles) === JSON.stringify(songSections), on.titles.join(" | "));
  const once = await page.evaluate(ONCE);
  check(`${kind}: each song once on the page (autoplay markers)`, once.dups === 0 && once.n > 30, JSON.stringify(once));
  const nonSong = await page.evaluate(`({ grave: !!document.querySelector('.hv-grave .hv-stone'), time: !!document.querySelector('.hv-time'), lounge: !!document.querySelector('.App__lounge'), cloud: !!document.querySelector('.hv-cloud .hv-orb') })`);
  check(`${kind}: non-song sections keep their look`, nonSong.grave && nonSong.time && nonSong.lounge && nonSong.cloud, JSON.stringify(nonSong));
  check(`${kind}: saved (preference + localStorage)`, await page.evaluate(`localStorage.getItem('marrowHomeStyleLS') === 'bubbles' && JSON.parse(localStorage.getItem('marrowPrefsLS') || '{}').homeStyle === 'bubbles'`));
  const overlap = await page.evaluate(`(() => { let bad = 0; for (const c of document.querySelectorAll('#onlineRows .hv-bubbles')) { const o = [...c.querySelectorAll('.hv-orb')].map((e) => ({ x: e.offsetLeft, y: e.offsetTop, s: e.offsetWidth })); o.forEach((a, i) => o.slice(i + 1).forEach((b) => { if (Math.hypot(a.x + a.s / 2 - b.x - b.s / 2, a.y + a.s / 2 - b.y - b.s / 2) < (a.s + b.s) / 2 - 1) bad++; })); } return bad; })()`);
  check(`${kind}: no overlapping bubbles`, overlap === 0, String(overlap));
  await page.evaluate(`${main}.scrollTo(0, 0)`);
  await sleep(500);
  await snap(`${kind}-bubbles-top`);
  await scrollToEl(`#onlineRows > section:not([hidden]) .hv-bubbles`, 120);
  await sleep(600);
  await snap(`${kind}-bubbles-rows`);

  // ---------- back to Classic (before anything is played, so the rows can't change): exactly the old list ----------
  await setStyle("classic");
  await sleep(600);
  const back = await page.evaluate(STRUCTURE);
  check(`${kind}: back to Classic = the same section list as before`, JSON.stringify(back) === JSON.stringify(off) && !(await page.evaluate(`!!document.querySelector('#onlineRows .hv-bubbles')`)), JSON.stringify(back) === JSON.stringify(off) ? `${back.length} sections` : `\n  before: ${off.join(' | ')}\n  after:  ${back.join(' | ')}`);
  await setStyle("bubbles");
  await waitFor(`document.querySelectorAll('#onlineRows .hv-bubbles').length > 0`, 10000);
  await sleep(600);

  // "Show all" expands a cloud past 24 bubbles; markers become bubbles, still once each
  const moreSel = `#onlineRows .hv-bubbles .hv-bubble-more`;
  if (await page.evaluate(`!!document.querySelector('${moreSel}')`)) {
    const before = await page.evaluate(`document.querySelector('${moreSel}').closest('.hv-bubbles').querySelectorAll('.hv-orb').length`);
    await page.evaluate(`document.querySelector('${moreSel}').click()`);
    await sleep(400);
    const after = await page.evaluate(`(() => { const c = document.querySelector('#onlineRows .hv-bubbles.is-expanded'); return c ? { orbs: c.querySelectorAll('.hv-orb').length, markers: c.querySelectorAll('.hv-marker').length } : null; })()`);
    const onceX = await page.evaluate(ONCE);
    check(`${kind}: Show all expands the cloud`, after && after.orbs > before && after.markers === 0 && onceX.dups === 0, `${before} → ${JSON.stringify(after)}`);
    await scrollToEl('#onlineRows .hv-bubbles.is-expanded');
    await sleep(500);
    await snap(`${kind}-bubbles-expanded`);
    await page.evaluate(`document.querySelector('#onlineRows .hv-bubbles.is-expanded .hv-bubble-more').click()`);
    await sleep(300);
  }

  // ---------- magnify ----------
  const cloud = `#onlineRows > section:not([hidden]) .hv-bubbles`;
  await page.evaluate(`document.querySelector('${cloud}').closest('section').id = 'bubbleTest'`);
  const sel = `#bubbleTest .hv-bubbles`;
  await scrollToEl(`#bubbleTest`, phone ? 70 : 90);
  await sleep(700);
  const b = await bubbleAt(sel, 2);
  if (phone) {
    // press-and-hold starts the magnify (150 ms) …
    await touch("touchStart", b.x, b.y);
    const held = await waitFor(`document.querySelector('${sel} .hv-bubble-sky').classList.contains('is-magnifying')`, 400);
    check(`${kind}: press-and-hold starts the magnify`, !!held);
    await touch("touchEnd");
    await sleep(500);
    // … and so does a sideways move (used below: a still press of 480 ms would be the song menu, and this machine's
    // CDP timing is too loose to hold-then-move reliably)
    await touch("touchStart", b.x, b.y);
    await touch("touchMove", b.x + 12, b.y);
    for (let i = 5; i <= 6; i++) { await touch("touchMove", b.x + i * 3, b.y); await sleep(20); }
  } else {
    for (let i = 0; i <= 6; i++) { await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: b.x - 18 + i * 3, y: b.y }); await sleep(20); }
  }
  await sleep(450);
  const fx = phone ? b.x + 18 : b.x;
  const sc = await scalesAround(sel, fx, b.y);
  const under = sc.find((s) => s.id === b.id);
  const far = sc.filter((s) => s.d > 260);
  const label = await page.evaluate(`(() => { const l = document.querySelector('${sel} .hv-bubble-label'); return { on: getComputedStyle(l).opacity > 0.5, text: l.textContent.trim() }; })()`);
  const maxS = Math.max(...sc.map((s) => s.s));
  check(`${kind}: the bubble under the finger grows the most`, under && under.s >= 1.4 && under.s === maxS, JSON.stringify({ under, max: maxS }));
  check(`${kind}: far bubbles stay ≈ 1`, far.length > 0 && far.every((s) => s.s < 1.02), `${far.length} far, max ${Math.max(...far.map((s) => s.s))}`);
  const neighbour = sc.find((s) => s.id !== b.id && s.d < 140);
  check(`${kind}: neighbours grow a little (falloff)`, !neighbour || (neighbour.s > 1.01 && neighbour.s < under.s), JSON.stringify(neighbour || null));
  check(`${kind}: the title floats by the finger`, label.on && label.text.length > 0, JSON.stringify(label));
  await snap(`${kind}-magnify`);
  if (phone) await touch("touchEnd");
  else await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 5, y: 5 });
  await sleep(900);
  const rest = await page.evaluate(`(() => { const scale = ${scaleOf}; return [...document.querySelectorAll('${sel} .hv-orb')].map(scale).filter((s) => Math.abs(s - 1) > 0.005).length; })()`);
  const labelOff = await page.evaluate(`getComputedStyle(document.querySelector('${sel} .hv-bubble-label')).opacity < 0.1`);
  check(`${kind}: releasing returns every bubble to 1`, rest === 0 && labelOff, `${rest} not at rest`);

  if (phone) {
    // a drag that ends on a bubble doesn't play it (only a tap does)
    const before = await page.evaluate(lastPlayed);
    await touch("touchStart", b.x - 30, b.y);
    for (let i = 1; i <= 10; i++) { await touch("touchMove", b.x - 30 + i * 6, b.y); await sleep(16); }
    await touch("touchEnd");
    await sleep(600);
    check(`${kind}: a sideways drag magnifies but doesn't play`, (await page.evaluate(lastPlayed)) === before);

    await page.evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`);
    // a quick vertical swipe scrolls the page and doesn't magnify
    await page.evaluate(`(() => { window.__magnified = 0; const sky = document.querySelector('${sel} .hv-bubble-sky'); new MutationObserver(() => { if (sky.classList.contains('is-magnifying')) window.__magnified++; }).observe(sky, { attributes: true, attributeFilter: ['class'] }); })()`);
    const y0 = await page.evaluate(`${main}.scrollTop`);
    const p = await bubbleAt(sel, 4);
    await page.send("Input.synthesizeScrollGesture", { x: Math.round(p.x), y: Math.round(p.y), yDistance: -260, xDistance: 0, speed: 1600, gestureSourceType: "touch", repeatCount: 1 });
    await sleep(500);
    const y1 = await page.evaluate(`${main}.scrollTop`);
    const mag = await page.evaluate(`window.__magnified`);
    check(`${kind}: a quick vertical swipe scrolls the page, no magnify`, y1 - y0 > 100 && mag === 0, `scrolled ${y1 - y0}px, magnified ${mag}`);
    await scrollToEl(`#bubbleTest`, 70);
    await sleep(600);
  }

  // tap plays
  const t = await bubbleAt(sel, 1);
  if (phone) {
    await touch("touchStart", t.x, t.y);
    await sleep(40);
    await touch("touchEnd");
  } else {
    await page.click(t.x, t.y);
  }
  check(`${kind}: a tap plays the song`, !!(await waitFor(`${lastPlayed} === ${JSON.stringify(t.id)}`, 15000)), t.id);
  await stop();
  await sleep(300);

  if (phone) {
    // Frame time while magnifying at 4× CPU throttle. Whole-page frame times in this headless Chrome are noisy at 4×
    // even with nobody touching the page (image decodes, timers: see "idle" below), so the check is on what the
    // magnify adds: its own frame callback (p95) + the extra main-thread time per frame vs the same drag over a row
    // title (style / layout / paint included, Performance.getMetrics TaskDuration).
    await page.send("Performance.enable");
    await page.send("Emulation.setCPUThrottlingRate", { rate: 4 });
    const m = await bubbleAt(sel, 0);
    const hdr = await page.evaluate(`(() => { const r = document.querySelector('#bubbleTest h2').getBoundingClientRect(); return { x: r.left + 12, y: r.top + r.height / 2 }; })()`);
    const FT = `(() => { window.__ft = []; window.__frames = 0; let begin = 0; const ch = new MessageChannel(); ch.port1.onmessage = () => window.__ft.push(performance.now() - begin);
      const loop = () => { if (!window.__ftOn) return; window.__frames++; begin = performance.now(); ch.port2.postMessage(0); requestAnimationFrame(loop); }; window.__ftOn = true; requestAnimationFrame(loop); })()`;
    const p95 = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? +s[Math.min(s.length - 1, Math.floor(s.length * 0.95))].toFixed(1) : 0; };
    const task = async () => (await page.send("Performance.getMetrics")).metrics.find((x) => x.name === "TaskDuration").value * 1000;
    const drag = async (x, y, wiggle) => {
      await page.evaluate(FT);
      const t0 = await task();
      await touch("touchStart", x, y);
      await touch("touchMove", x + 14, y);
      for (let i = 0; i < 80; i++) { await touch("touchMove", x + 14 + (i % 40) * 4, y + (wiggle ? Math.sin(i / 6) * 30 : 0)); await sleep(16); }
      await touch("touchEnd");
      await sleep(400);
      const busy = (await task()) - t0;
      const r = await page.evaluate(`(() => { window.__ftOn = false; return { frames: window.__frames, ft: window.__ft }; })()`);
      return { busy, frames: r.frames, p95: p95(r.ft) };
    };
    await page.evaluate(FT);
    await sleep(1500);
    const idle = await page.evaluate(`(() => { window.__ftOn = false; return window.__ft; })()`);
    const base = await drag(hdr.x, hdr.y, false);
    await page.evaluate(`window.__bubbleStats = []`);
    const mag = await drag(m.x - 80, m.y, true);
    const js = await page.evaluate(`window.__bubbleStats`);
    await page.send("Emulation.setCPUThrottlingRate", { rate: 1 });
    const extra = +((mag.busy / Math.max(1, mag.frames)) - (base.busy / Math.max(1, base.frames))).toFixed(1);
    const ft = { magnifyJsP95: p95(js), magnifyFrames: js.length, extraMainPerFrame: extra, wholeFrameP95: mag.p95, baselineDragP95: base.p95, idleP95: p95(idle) };
    check(`${kind}: frame time while magnifying at 4× CPU, p95 < 16 ms (magnify JS p95 + extra main-thread per frame)`, js.length > 30 && ft.magnifyJsP95 + Math.max(0, extra) < 16, JSON.stringify(ft));
  }

  // the song cloud "Your top bones" magnifies too
  await scrollToEl(`.hv-cloud`, 60);
  await sleep(700);
  const c = await bubbleAt(`.hv-cloud .hv-bubbles`, 0);
  if (phone) {
    await touch("touchStart", c.x - 15, c.y);
    await touch("touchMove", c.x - 1, c.y);
    await touch("touchMove", c.x, c.y);
  } else {
    await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: c.x, y: c.y });
    await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: c.x + 2, y: c.y });
  }
  await sleep(450);
  const cs = await scalesAround(`.hv-cloud .hv-bubbles`, c.x, c.y);
  check(`${kind}: "Your top bones" magnifies under the finger`, cs.find((s) => s.id === c.id)?.s >= 1.4, JSON.stringify(cs.slice(0, 3)));
  await snap(`${kind}-topbones-magnify`);
  if (phone) await touch("touchEnd");
  else await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 5, y: 5 });
  await sleep(600);

  // reload keeps Bubbles
  await page.goto(APP);
  const kept = await waitFor(`document.querySelectorAll('#onlineRows .hv-bubbles .hv-orb').length > 0`, 60000);
  check(`${kind}: Bubbles survives a reload`, !!kept);
  await waitFor(`!document.querySelector('#onlineRows > section[hidden]')`, 45000);
  await sleep(2000);

  // ---------- back to Classic once more after a reload ----------
  await setStyle("classic");
  check(`${kind}: Classic again after a reload`, !(await page.evaluate(`!!document.querySelector('#onlineRows .hv-bubbles')`)) && (await page.evaluate(`localStorage.getItem('marrowHomeStyleLS')`)) === 'classic');
  check(`${kind}: no errors in the console`, !page.logs.some((l) => l.startsWith("EXC") || /^error: (?!.*(Failed to load resource|net::|429|403|404))/i.test(l)), page.logs.filter((l) => l.startsWith("EXC") || l.startsWith("error")).slice(0, 3).join(" / "));
  page.close();
}

for (const kind of ["phone", "desktop"]) if (!ONLY || ONLY === kind) await run(kind);

browser.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
