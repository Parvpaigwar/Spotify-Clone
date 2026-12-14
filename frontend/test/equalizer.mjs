// Equalizer (playback/equalizer/*): App mode in headless Chrome (never Web mode: video API quota).
//  desktop 1440: EQ off = player NOT routed; open from the player-bar menu; master on → routed, the routed output is
//    not silent and time advances; presets / band drag / band count / effects / limiter reach the Web Audio graph;
//    save a custom preset; persistence after reload (device + account preferences); a catalog song with EQ on;
//    the MediaSource path (what the native app uses: marrowEqBytesLS=1 forces it here) plays, is routed, seeks;
//    master off → bypass, playback goes on; Back closes the sheet.
//  phones 390 + 360: open from the song page ⋯ menu, no horizontal overflow, screenshots.
// Screenshots: test/out/equalizer/. Needs Django (API) + the Angular dev server (APP, with the /__yt proxy).
// Run: APP=http://localhost:4301/ API=http://localhost:8041/api/v1 CDP_PORT=9471 node --experimental-websocket test/equalizer.mjs
import { writeFileSync, mkdirSync } from "node:fs";
import { launch, openPage, sleep } from "./cdp.mjs";

const APP = process.env.APP || "http://localhost:4301/";
const API = process.env.API || "http://localhost:8041/api/v1";
const OUT = new URL("./out/equalizer/", import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });
const browser = await launch(Number(process.env.CDP_PORT || 9471));
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`);
};

async function newPage(opts) {
  const page = await openPage(browser.port, opts);
  page.waitFor = async (expr, ms = 20000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const v = await page.evaluate(expr).catch(() => null);
      if (v) return v;
      await sleep(250);
    }
    return null;
  };
  page.snap = async (name) => writeFileSync(`${OUT}${name}.png`, Buffer.from(await page.screenshot(), "base64"));
  page.audio = () => page.evaluate(`(() => { const a = document.getElementById('audioPlayer'); return { t: +a.currentTime.toFixed(2), paused: a.paused, muted: a.muted, src: a.currentSrc.slice(0, 60), d: a.duration, err: a.error && a.error.code }; })()`);
  page.eq = (expr) => page.evaluate(`(() => { const E = window.__marrowEq; return ${expr}; })()`);
  return page;
}

const boot = async (page, extra = "") => {
  await page.goto(APP);
  await sleep(400);
  // the local guest account keeps preferences on the server too: start every run from "no equalizer settings"
  await page.evaluate(`fetch(${JSON.stringify(API)} + '/me/preferences', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ eq: null }) })`);
  await page.evaluate(`localStorage.clear(); localStorage.setItem('marrowModeLS', 'app'); ${extra}`);
  await page.goto(APP);
  await page.waitFor(`document.querySelector('#youtubeBox') && window.__marrowEq && JSON.parse(localStorage.getItem('playSongDataLS') || '[]').length`, 30000);
  await sleep(1200);
};
const playStartup = async (page) => {
  await page.evaluate(`document.querySelector('.pauseButton').click()`);
  return page.waitFor(`(() => { const a = document.getElementById('audioPlayer'); return !a.paused && a.currentTime > 0.5 && a.currentSrc; })()`, 30000);
};
const advancing = async (page, ms = 1500) => {
  const a = await page.audio();
  await sleep(ms);
  const b = await page.audio();
  return { ok: b.t - a.t > (ms / 1000) * 0.5 && !b.paused && !b.muted, a, b };
};
const levelSoon = (page) => page.waitFor(`(() => { const l = window.__marrowEq.level(); return l > 0.003 && +l.toFixed(4); })()`, 8000);
const playCatalog = async (page, q) => {
  await page.evaluate(`(() => { const i = document.querySelector('#searchInput'); i.focus(); i.value = ${JSON.stringify(q)}; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  const n = await page.waitFor(`(() => { const g = [...document.querySelectorAll('.App__search-group')].find(g => g.querySelector('h3')?.textContent === 'Songs'); return g?.querySelectorAll('[app-song-card]').length; })()`, 45000);
  if (!n) return null;
  await page.evaluate(`[...document.querySelectorAll('.App__search-group')].find(g => g.querySelector('h3')?.textContent === 'Songs').querySelector('[app-song-card]').click()`);
  return page.waitFor(`(() => { const a = document.getElementById('audioPlayer'); const h = JSON.parse(localStorage.getItem('playSongDataLS')); return String(h[h.length - 1]).startsWith('yt:') && !a.paused && a.currentTime > 1 && a.currentSrc; })()`, 45000);
};
const noOverflow = (page) => page.evaluate(`(() => { const s = document.querySelector('.eq-scroll'); const d = document.documentElement; return { doc: d.scrollWidth <= d.clientWidth, sheet: s.scrollWidth <= s.clientWidth, sw: s.scrollWidth, cw: s.clientWidth }; })()`);

// ======================= desktop =======================
{
  const page = await newPage({ width: 1440, height: 900 });
  await boot(page);
  check("EQ is off by default", (await page.eq("E.settings().on")) === false);
  const src = await playStartup(page);
  check("startup song plays", !!src, String(src).slice(0, 70));
  check("EQ off → the player is NOT routed through Web Audio", (await page.eq("E.routed()")) === false);

  // open from the player bar's equalizer-bars menu
  await page.evaluate(`document.querySelector('.App__now-menu-toggle').click()`);
  await sleep(150);
  const item = await page.evaluate(`!!document.querySelector('.App__now-menu-item[data-tab="equalizer"]')`);
  check("player-bar menu has Equalizer", item);
  await page.evaluate(`document.querySelector('.App__now-menu-item[data-tab="equalizer"]').click()`);
  const open = await page.waitFor(`document.querySelector('.eq-sheet') && document.querySelectorAll('.eq-band').length`, 5000);
  check("Equalizer sheet opens with 10 bands", open === 10, `${open} bands`);
  await sleep(300);
  await page.snap("desktop-off");

  // master on
  await page.evaluate(`document.getElementById('eqMaster').click()`);
  const routed = await page.waitFor(`window.__marrowEq.routed() && window.__marrowEq.graph()?.wired`, 6000);
  check("master on → routed + chain wired", !!routed);
  const lv = await levelSoon(page);
  check("routed output is not silent", !!lv, `rms ${lv}`);
  const adv = await advancing(page);
  check("playback goes on after routing", adv.ok, JSON.stringify(adv.b));
  check("status says On", /^On/.test(await page.evaluate(`document.getElementById('eqStatus').textContent`)));

  // presets
  await page.evaluate(`document.querySelector('.eq-chip[data-preset="rock"]').click()`);
  await sleep(400);
  const rock = await page.eq("({ s: E.settings().gains, g: E.graph().bands.map(b => b.gain) })");
  check("Rock preset reaches the filters", rock.s[0] === 5 && rock.g.every((g, i) => Math.abs(g - rock.s[i]) < 0.15), JSON.stringify(rock.g));
  const types = await page.eq("E.graph().bands.map(b => b.type).join(',')");
  check("bands = lowshelf, peaking…, highshelf", types.startsWith("lowshelf,peaking") && types.endsWith("highshelf"), types);
  await page.snap("desktop-rock");

  // drag band 4 (500 Hz) to the top with real mouse events
  const r = await page.evaluate(`(() => { const r = document.querySelector('.eq-slider[data-key="band:4"]').getBoundingClientRect(); return { x: r.left + r.width / 2, top: r.top, bottom: r.bottom }; })()`);
  await page.send("Input.dispatchMouseEvent", { type: "mousePressed", x: r.x, y: (r.top + r.bottom) / 2, button: "left", clickCount: 1 });
  for (let k = 1; k <= 8; k++) {
    await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: r.x, y: (r.top + r.bottom) / 2 - ((r.bottom - r.top) / 2) * (k / 8) - 4, button: "left", buttons: 1 });
    await sleep(30);
  }
  const mid = await page.eq("E.graph().bands[4].gain");
  await page.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: r.x, y: r.top - 4, button: "left", clickCount: 1 });
  await sleep(300);
  const dragged = await page.eq("({ s: E.settings().gains[4], p: E.settings().preset, g: E.graph().bands[4].gain })");
  const label = await page.evaluate(`document.querySelector('[data-out="band:4"]').textContent.trim()`);
  check("dragging a band changes the sound while dragging", mid > 6, `gain mid-drag ${mid}`);
  check("drag end: +12 dB saved, preset = custom, label updated", dragged.s === 12 && dragged.p === "custom" && Math.abs(dragged.g - 12) < 0.2 && label === "+12", `${JSON.stringify(dragged)} label ${label}`);
  // keyboard
  await page.evaluate(`document.querySelector('.eq-slider[data-key="band:4"]').focus()`);
  await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40 });
  await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40 });
  await sleep(200);
  check("arrow key steps a band by 0.5 dB", (await page.eq("E.settings().gains[4]")) === 11.5);

  // band counts
  await page.evaluate(`document.querySelector('.eq-seg [data-bands="5"]').click()`);
  await sleep(300);
  const five = await page.eq("E.graph().bands.map(b => b.hz).join(',')");
  check("5 bands", five === "60,230,910,3600,14000" && (await page.evaluate(`document.querySelectorAll('.eq-band').length`)) === 5, five);
  await page.evaluate(`document.querySelector('.eq-seg [data-bands="12"]').click()`);
  await sleep(300);
  check("12 bands", (await page.eq("E.graph().bands.length")) === 12 && (await page.evaluate(`document.querySelectorAll('.eq-band').length`)) === 12);
  await page.snap("desktop-12");
  await page.evaluate(`document.querySelector('.eq-seg [data-bands="10"]').click()`);
  await sleep(200);

  // effects
  const before = await page.eq("E.graph()");
  await page.evaluate(`document.getElementById('eqFx-bass').click(); document.getElementById('eqFx-virt').click(); document.getElementById('eqFx-boost').click();`);
  await sleep(400);
  const fx = await page.eq("E.graph()");
  check("bass boost on → low shelf boosted", before.bass === 0 && fx.bass > 3, `${before.bass} → ${fx.bass}`);
  check("virtualizer on → side widened", before.virt === 0 && fx.virt > 0.3, `${before.virt} → ${fx.virt}`);
  check("volume boost on → more gain", fx.boost > before.boost, `${before.boost} → ${fx.boost}`);
  // a horizontal slider: click at 90 %
  const hb = await page.evaluate(`(() => { const r = document.querySelector('.eq-slider[data-key="bass"]').getBoundingClientRect(); return { x: r.left + r.width * 0.9, y: r.top + r.height / 2 }; })()`);
  await page.click(hb.x, hb.y);
  await sleep(300);
  check("bass slider click → 90 %", Math.abs((await page.eq("E.settings().bass")) - 90) <= 1, String(await page.eq("E.settings().bass")));
  // limiter
  await page.evaluate(`document.getElementById('eqLimiterOn').click()`);
  await sleep(300);
  const limOff = await page.eq("E.graph().limiter.wet");
  await page.evaluate(`document.getElementById('eqLimiterOn').click()`);
  await page.evaluate(`document.querySelector('.eq-tune').click()`);
  await sleep(300);
  const limOn = await page.eq("E.graph().limiter");
  check("limiter switch: dry ↔ compressed", limOff === 0 && limOn.wet === 1 && limOn.threshold === -3, `${limOff} / ${JSON.stringify(limOn)}`);
  check("limiter fine-tune shows 5 sliders", (await page.evaluate(`document.querySelectorAll('.eq-tune-row').length`)) === 5);
  const adv2 = await advancing(page);
  check("playback still goes on with every effect", adv2.ok && !!(await levelSoon(page)), JSON.stringify(adv2.b));
  await page.snap("desktop-effects");

  // save a preset
  await page.evaluate(`document.getElementById('eqSaveOpen').click()`);
  await sleep(150);
  await page.evaluate(`(() => { const i = document.getElementById('eqPresetName'); i.value = 'Night bus'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await sleep(100);
  await page.evaluate(`document.querySelector('.eq-name button[type=submit]').click()`);
  await sleep(300);
  const mine = await page.evaluate(`[...document.querySelectorAll('.eq-chip.is-mine')].map(c => c.textContent.trim())`);
  check("custom preset saved + selected", mine.includes("Night bus") && (await page.eq("E.settings().custom.find(p => p.id === E.settings().preset)?.name")) === "Night bus", JSON.stringify(mine));
  await page.evaluate(`document.querySelector('.eq-chip[data-preset="flat"]').click()`);
  await sleep(200);
  await page.evaluate(`document.querySelector('.eq-chip.is-mine').click()`);
  await sleep(300);
  check("custom preset applies its bands again", (await page.eq("E.settings().gains[4]")) === 11.5);
  // backup text round trip
  const restored = await page.eq("(() => { const t = E.backupText(); E.deleteCustom(E.settings().custom[0].id); const gone = E.settings().custom.length; const n = E.restore(t); return { gone, n, after: E.settings().custom.map(p => p.name) }; })()");
  check("backup → delete → restore brings the preset back", restored.gone === 0 && restored.n === 1 && restored.after[0] === "Night bus", JSON.stringify(restored));

  // Back closes the sheet
  await page.evaluate(`history.back()`);
  const closed = await page.waitFor(`!document.querySelector('.eq-sheet')`, 3000);
  check("Back closes the Equalizer", !!closed);
  await sleep(800); // preferences are sent 600 ms after the last change
  const server = await page.evaluate(`fetch(${JSON.stringify(API)} + '/me/preferences').then(r => r.json()).then(j => j.preferences.eq || null).catch(e => 'ERR ' + e)`);
  check("settings reached the account (preferences key eq)", server && server.on === true && server.custom?.[0]?.name === "Night bus", JSON.stringify(server)?.slice(0, 80));

  // reload: settings + routing come back
  await page.goto(APP);
  await page.waitFor(`window.__marrowEq && document.querySelector('#youtubeBox')`, 30000);
  await sleep(1200);
  const s2 = await page.eq("E.settings()");
  check("settings survive a reload", s2.on && s2.gains[4] === 11.5 && s2.bassOn && s2.custom.length === 1, `on ${s2.on} g4 ${s2.gains[4]}`);
  await playStartup(page);
  const routed2 = await page.waitFor(`window.__marrowEq.routed() && window.__marrowEq.graph()?.bands[4].gain > 11`, 8000);
  check("after reload the first song is equalized", !!routed2);

  // a catalog song with the EQ on (dev proxy: same-origin, routed directly)
  const cat = await playCatalog(page, "Djo End of Beginning");
  check("catalog song plays with EQ on", !!cat, String(cat).slice(0, 70));
  if (cat) {
    const l = await levelSoon(page);
    const adv3 = await advancing(page);
    check("catalog song: routed output not silent, time advances", !!l && adv3.ok, `rms ${l} ${JSON.stringify(adv3.b)}`);
  }

  // master off → bypass, playback continues
  await page.eq("E.update({ on: false })");
  await sleep(300);
  const off = await page.eq("E.graph().wired");
  const adv4 = await advancing(page);
  check("master off → chain bypassed, playback goes on", off === false && adv4.ok && !!(await levelSoon(page)), JSON.stringify(adv4.b));
  page.close();
}

// ======================= the MediaSource path (native app's way) =======================
{
  const page = await newPage({ width: 1440, height: 900 });
  await boot(page, `localStorage.setItem('marrowEqBytesLS', '1'); localStorage.setItem('marrowEqLS', JSON.stringify({ v: 1, on: true, eqOn: true, bands: 10, gains: [6,5,3,1,0,0,1,2,3,3], preset: 'custom', limiter: { on: true } }));`);
  await page.evaluate(`document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))`);
  const cat = await playCatalog(page, "arijit singh tum hi ho");
  check("MediaSource: catalog song plays", !!cat, String(cat).slice(0, 40));
  if (cat) {
    const st = await page.waitFor(`(() => { const s = window.__marrowEq.stream(); return s && s.appended > 0 && s; })()`, 15000);
    check("MediaSource: element plays a blob: URL fed by ranges", String(cat).startsWith("blob:") && !!st, JSON.stringify(st && { mime: st.mime, bytes: st.bytes, appended: st.appended, state: st.state, fetchMs: st.fetchMs.slice(0, 4) }));
    const routed = await page.waitFor(`window.__marrowEq.routed() && window.__marrowEq.graph()?.wired`, 8000);
    const l = await levelSoon(page);
    const adv = await advancing(page);
    check("MediaSource: routed, not silent, time advances", !!routed && !!l && adv.ok, `routed ${!!routed} rms ${l} ${JSON.stringify(adv.a)} → ${JSON.stringify(adv.b)}`);
    // Wi-Fi / screen off: the whole song; otherwise (this headless browser has no connection type = "not Wi-Fi",
    // since 2026-12-14 data use) the read-ahead window: 90 s ahead of the playhead or up to the end
    const done = await page.waitFor(`window.__marrowEq.stream()?.state === 'complete' || (() => { const a = document.getElementById('audioPlayer'); const b = a.buffered; return b.length > 0 && b.end(b.length - 1) - a.currentTime >= Math.min(85, a.duration - a.currentTime - 1); })()`, 30000);
    check("MediaSource: the song is downloaded ahead (whole on Wi-Fi, 90 s window otherwise)", !!done, JSON.stringify(await page.eq("E.stream()"))?.slice(0, 160));
    const d = (await page.audio()).d;
    await page.evaluate(`document.getElementById('audioPlayer').currentTime = ${d} * 0.7`);
    const seeked = await page.waitFor(`(() => { const a = document.getElementById('audioPlayer'); return a.currentTime > ${d} * 0.7 + 1 && !a.paused && a.currentTime; })()`, 15000);
    check("MediaSource: seek to 70 % plays on", !!seeked, `t=${seeked} of ${d}`);
    check("MediaSource: duration known", d > 30 && Number.isFinite(d), String(d));
  }
  // next song through the MediaSource too, old stream stopped
  await page.evaluate(`document.querySelector('.forwardButton, #forwardButton, [aria-label="Next"]')?.click()`);
  const next = await page.waitFor(`(() => { const a = document.getElementById('audioPlayer'); return a.currentSrc.startsWith('blob:') && !a.paused && a.currentTime > 1 && a.currentSrc; })()`, 45000);
  check("MediaSource: next song plays (autoplay path)", !!next);
  page.close();
}

// ======================= phones =======================
for (const width of [390, 360]) {
  const page = await newPage({ width, height: 844, mobile: true });
  await boot(page);
  await playStartup(page);
  // open the phone song page, then ⋯ → Equalizer
  await page.evaluate(`document.querySelector('.function .music, .App__player-song, .App__now-song')?.click()`);
  await page.waitFor(`document.getElementById('youtubeBox').classList.contains('is-expanded')`, 5000);
  await sleep(500);
  await page.evaluate(`document.querySelector('.App__song-dots').click()`);
  await sleep(300);
  const has = await page.evaluate(`!!document.querySelector('.App__song-menu-eq')`);
  check(`${width}: song ⋯ menu has Equalizer`, has);
  if (has) await page.evaluate(`document.querySelector('.App__song-menu-eq').click()`);
  else await page.eq("E.open()");
  await page.waitFor(`document.querySelector('.eq-sheet')`, 4000);
  await sleep(500);
  await page.evaluate(`document.getElementById('eqMaster').click()`);
  await page.evaluate(`document.querySelector('.eq-chip[data-preset="bass"]').click()`);
  await sleep(500);
  const ov = await noOverflow(page);
  check(`${width}: no horizontal overflow`, ov.doc && ov.sheet, JSON.stringify(ov));
  const sheet = await page.evaluate(`(() => { const r = document.querySelector('.eq-sheet').getBoundingClientRect(); const b = [...document.querySelectorAll('.eq-band')].map(e => e.getBoundingClientRect()); return { w: Math.round(r.width), bottom: Math.round(r.bottom), bands: b.length, last: Math.round(b[b.length - 1].right) }; })()`);
  check(`${width}: sheet is full width at the bottom, bands fit`, sheet.w === width && sheet.bottom === 844 && sheet.last <= width, JSON.stringify(sheet));
  await page.snap(`phone${width}-top`);
  // touch drag a band
  const r = await page.evaluate(`(() => { const r = document.querySelector('.eq-slider[data-key="band:7"]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, h: r.height }; })()`);
  await page.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: r.x, y: r.y }] });
  for (let k = 1; k <= 6; k++) {
    await page.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: r.x, y: r.y + (r.h / 2) * (k / 6) + 4 }] });
    await sleep(30);
  }
  await page.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await sleep(300);
  check(`${width}: touch drag a band down to −12`, (await page.eq("E.settings().gains[7]")) === -12, String(await page.eq("E.settings().gains[7]")));
  await page.evaluate(`document.querySelector('.eq-seg [data-bands="12"]').click()`);
  await sleep(300);
  const sync12 = await page.evaluate(`(() => { const g = window.__marrowEq.settings().gains; const lab = [...document.querySelectorAll('.eq-db')].map(e => parseFloat(e.textContent)); const p = [...document.querySelectorAll('.eq-slider.is-v')].map(s => +s.style.getPropertyValue('--p')); return g.every((v, i) => Math.abs(lab[i] - v) < 0.05 && Math.abs(p[i] - (v + 12) / 24) < 0.002) || JSON.stringify({ g, lab, p }); })()`);
  check(`${width}: after a drag + 5→12 switch every label and thumb matches its band`, sync12 === true, String(sync12));
  const ov12 = await noOverflow(page);
  check(`${width}: 12 bands fit`, ov12.doc && ov12.sheet, JSON.stringify(ov12));
  await page.snap(`phone${width}-12`);
  await page.evaluate(`document.querySelector('.eq-scroll').scrollTo({ top: 99999 })`);
  await page.evaluate(`document.querySelector('.eq-tune')?.click()`);
  await sleep(300);
  await page.evaluate(`document.querySelector('.eq-scroll').scrollTo({ top: 99999 })`);
  await sleep(200);
  await page.snap(`phone${width}-bottom`);
  const adv = await advancing(page);
  check(`${width}: playback goes on`, adv.ok, JSON.stringify(adv.b));
  await page.evaluate(`history.back()`);
  check(`${width}: Back closes the sheet`, !!(await page.waitFor(`!document.querySelector('.eq-sheet')`, 3000)));
  page.close();
}

browser.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
