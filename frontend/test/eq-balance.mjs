// Left / right balance + the friendlier Equalizer sheet (playback/equalizer/*, 2026-12-10). App mode only.
//  desktop 1440: neutral = player NOT routed; "Test left" without routing = a tone; dragging the Left ear routes the
//    player with the equalizer still off (bypass + balance); per-channel analysers prove the left ear really gets
//    quieter (L/R ratio vs even), one ear at 0 % = silence there; "Test right" on routed music mutes the left ear
//    for a moment; the balance slider moves both ears; > 100 % engages the guard limiter; equalizer on + balance;
//    "Saved" state + the account copy (preferences key eq with balance); reload restores it; Reset all → neutral →
//    after a reload the player is not routed any more.
//  phones 390 + 360: the sheet's sections, touch targets ≥ 40 px, touch drag an ear, no horizontal scroll, screenshots.
// Screenshots: test/out/eq-balance/. Needs Django (API) + the Angular dev server (APP, with the /__yt proxy).
// Run: APP=http://localhost:4373/ API=http://localhost:8073/api/v1 CDP_PORT=9579 node --experimental-websocket test/eq-balance.mjs
import { writeFileSync, mkdirSync } from "node:fs";
import { launch, openPage, sleep } from "./cdp.mjs";

const APP = process.env.APP || "http://localhost:4373/";
const API = process.env.API || "http://localhost:8073/api/v1";
const OUT = new URL("./out/eq-balance/", import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });
const browser = await launch(Number(process.env.CDP_PORT || 9579));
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
  page.eq = (expr) => page.evaluate(`(() => { const E = window.__marrowEq; return ${expr}; })()`);
  return page;
}

const boot = async (page) => {
  await page.goto(APP);
  await sleep(400);
  await page.evaluate(`fetch(${JSON.stringify(API)} + '/me/preferences', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ eq: null }) })`);
  await page.evaluate(`localStorage.clear(); localStorage.setItem('marrowModeLS', 'app');`);
  await page.goto(APP);
  await page.waitFor(`document.querySelector('#youtubeBox') && window.__marrowEq && JSON.parse(localStorage.getItem('playSongDataLS') || '[]').length`, 30000);
  await sleep(1200);
};
const reload = async (page) => {
  await page.goto(APP);
  await page.waitFor(`window.__marrowEq && document.querySelector('#youtubeBox')`, 30000);
  await sleep(1200);
};
const playStartup = async (page) => {
  await page.evaluate(`document.querySelector('.pauseButton').click()`);
  return page.waitFor(`(() => { const a = document.getElementById('audioPlayer'); return !a.paused && a.currentTime > 0.5 && a.currentSrc; })()`, 30000);
};
/** Summed RMS per ear over `n` samples (100 ms apart). */
const earSum = async (page, n = 15) => {
  let l = 0, r = 0, peak = 0;
  for (let i = 0; i < n; i++) {
    const e = await page.eq("E.ears()");
    if (!e) return null;
    l += e.left;
    r += e.right;
    peak = Math.max(peak, e.peak);
    await sleep(100);
  }
  return { l: +l.toFixed(4), r: +r.toFixed(4), ratio: r > 0 ? +(l / r).toFixed(3) : null, peak };
};
const sliderRect = (page, key) => page.evaluate(`(() => { const r = document.querySelector('.eq-slider[data-key="${key}"]').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`);
const mouseDrag = async (page, from, to) => {
  await page.send("Input.dispatchMouseEvent", { type: "mousePressed", x: from.x, y: from.y, button: "left", clickCount: 1 });
  for (let k = 1; k <= 8; k++) {
    await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: from.x + (to.x - from.x) * (k / 8), y: from.y + (to.y - from.y) * (k / 8), button: "left", buttons: 1 });
    await sleep(30);
  }
  await page.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: to.x, y: to.y, button: "left", clickCount: 1 });
};
const noOverflow = (page) => page.evaluate(`(() => { const s = document.querySelector('.eq-scroll'); const d = document.documentElement; return { doc: d.scrollWidth <= d.clientWidth, sheet: s.scrollWidth <= s.clientWidth, sw: s.scrollWidth, cw: s.clientWidth }; })()`);
const serverEq = (page) => page.evaluate(`fetch(${JSON.stringify(API)} + '/me/preferences').then(r => r.json()).then(j => j.preferences.eq || null).catch(e => 'ERR ' + e)`);
const saveLabel = (page) => page.evaluate(`document.getElementById('eqSave')?.textContent.trim()`);

// ======================= desktop =======================
{
  const page = await newPage({ width: 1440, height: 900 });
  await boot(page);
  const b0 = await page.eq("E.settings().balance");
  check("default balance = even (100 / 100)", b0.left === 100 && b0.right === 100, JSON.stringify(b0));
  check("startup song plays", !!(await playStartup(page)));
  check("neutral (equalizer off + even) → player NOT routed", (await page.eq("E.routed()")) === false);

  await page.eq("E.open()");
  await page.waitFor(`document.querySelector('.eq-sheet')`, 4000);
  await sleep(400);
  const sections = await page.evaluate(`[...document.querySelectorAll('.eq-scroll > .eq-card, .eq-scroll > .eq-pair > .eq-card')].map(c => c.className.match(/eq-(master|presets|bands-card|fx|limiter|balance|auto|backup)\\b/)?.[1]).filter(Boolean).join(',')`);
  check("sheet sections in order: master, presets, bands, effects, limiter, balance, auto, backup", sections === "master,presets,bands-card,fx,limiter,balance,auto,backup", sections);
  check("footer: Reset all + Saved", (await page.evaluate(`!!document.getElementById('eqResetAll')`)) && /^Saved/.test(await saveLabel(page)), await saveLabel(page));
  check("master card says off in plain words", /Equalizer is off/.test(await page.evaluate(`document.querySelector('.eq-master').textContent`)));
  await page.snap("desktop-top");

  // ear test without routing = a soft tone in that ear
  await page.evaluate(`document.getElementById('eqTestLeft').click()`);
  await sleep(200);
  const t1 = await page.eq("E.lastTest()");
  const playingLbl = await page.evaluate(`document.getElementById('eqTestLeft').textContent.trim()`);
  check("Test left (not routed) plays a tone, button says Playing…", t1?.via === "tone" && t1.side === "left" && /Playing/.test(playingLbl), `${JSON.stringify(t1)} ${playingLbl}`);
  check("the tone does not route the player", (await page.eq("E.routed()")) === false);
  await page.waitFor(`!document.querySelector('.eq-test.is-playing')`, 4000);

  // drag the Left ear to 50 % with the mouse
  await page.evaluate(`document.getElementById('eqBalance').scrollIntoView({ block: 'center' })`);
  await sleep(300);
  const rl = await sliderRect(page, "bal:left");
  const cx = rl.x + rl.w / 2;
  await mouseDrag(page, { x: cx, y: rl.y + rl.h * (1 - 100 / 150) }, { x: cx, y: rl.y + rl.h * (1 - 50 / 150) });
  await sleep(400);
  const s1 = await page.eq("E.settings()");
  check("drag Left ear → 50 %, equalizer stays off", Math.abs(s1.balance.left - 50) <= 2 && s1.balance.right === 100 && s1.on === false, JSON.stringify(s1.balance));
  check("Left label shows the new level", (await page.evaluate(`document.querySelector('[data-out="bal:left"]').textContent.trim()`)) === `${s1.balance.left}%`);
  const routed = await page.waitFor(`window.__marrowEq.routed() && window.__marrowEq.graph()`, 8000);
  const g1 = await page.eq("E.graph()");
  check("balance alone routes the player (chain bypassed, balance in the path)", !!routed && g1.wired === false && Math.abs(g1.balance.left - s1.balance.left / 100) < 0.02 && g1.balance.right === 1, JSON.stringify(g1.balance));
  check("balance slider follows the ears (Left louder? no: Right louder)", /Right louder/.test(await page.evaluate(`document.getElementById('eqPanText').textContent`)));
  const half = await earSum(page);
  // even again (stays routed: browsers can't undo it) for the baseline
  await page.eq("E.update({ balance: { left: 100, right: 100 } })");
  await sleep(300);
  const even = await earSum(page);
  const rel = half && even && even.ratio ? half.ratio / even.ratio : 0;
  check("per-channel: left ear at 50 % → L/R level ratio halves vs even", rel > 0.38 && rel < 0.62, `even ${JSON.stringify(even)} half ${JSON.stringify(half)} → ${rel.toFixed(3)}`);
  await page.eq("E.update({ balance: { left: 100, right: 0 } })");
  await sleep(300);
  const onlyL = await earSum(page, 8);
  await page.eq("E.update({ balance: { left: 0, right: 100 } })");
  await sleep(300);
  const onlyR = await earSum(page, 8);
  check("per-channel: right at 0 % → right ear silent, left plays", onlyL && onlyL.r < 0.002 && onlyL.l > 0.02, JSON.stringify(onlyL));
  check("per-channel: left at 0 % → left ear silent, right plays", onlyR && onlyR.l < 0.002 && onlyR.r > 0.02, JSON.stringify(onlyR));
  check("balance text: Right only", (await page.evaluate(`document.getElementById('eqPanText').textContent.trim()`)) === "Right only");

  // Test right on routed music → the left ear goes quiet for a moment, then comes back
  await page.eq("E.update({ balance: { left: 80, right: 100 } })");
  await sleep(300);
  await page.evaluate(`document.getElementById('eqTestRight').click()`);
  await sleep(500);
  const during = await earSum(page, 6);
  const t2 = await page.eq("E.lastTest()");
  check("Test right (music routed) = the music in the right ear only", t2?.via === "music" && during && during.l < 0.002 && during.r > 0.02, `${JSON.stringify(t2)} ${JSON.stringify(during)}`);
  await page.waitFor(`!window.__marrowEq.graph().balance.solo`, 4000);
  await sleep(300);
  const after = await earSum(page, 6);
  check("after the test both ears play again", after && after.l > 0.02 && after.r > 0.02, JSON.stringify(after));

  // the single balance slider: click at 25 % → −50 (left louder, right at half of the louder ear)
  const rp = await sliderRect(page, "bal:pan");
  await page.click(rp.x + rp.w * 0.25, rp.y + rp.h / 2);
  await sleep(400);
  const s2 = await page.eq("E.settings().balance");
  check("balance slider at 25 % → Left louder, right = half of left", s2.left === 100 && Math.abs(s2.right - 50) <= 2 && /Left louder/.test(await page.evaluate(`document.getElementById('eqPanText').textContent`)), JSON.stringify(s2));
  // keyboard: End on the Right ear → 150 % → guard limiter on
  await page.evaluate(`document.querySelector('.eq-slider[data-key="bal:right"]').focus()`);
  await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: "End", code: "End", windowsVirtualKeyCode: 35 });
  await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: "End", code: "End", windowsVirtualKeyCode: 35 });
  await sleep(300);
  const g2 = await page.eq("E.graph().balance");
  check("Right at 150 % (End key) → right gain 1.5 + guard limiter engaged", Math.abs(g2.right - 1.5) < 0.02 && g2.guard === 1, JSON.stringify(g2));
  const loud = await earSum(page, 20);
  check("no clipping above 100 %: peaks stay ≤ 1", loud && loud.peak <= 1 && loud.r > 0.02, JSON.stringify(loud));
  await page.eq("E.update({ balance: { left: 70, right: 100 } })");
  await sleep(300);
  check("guard off again when no ear is above 100 %", (await page.eq("E.graph().balance.guard")) === 0);

  // equalizer on + balance together
  await page.evaluate(`document.getElementById('eqMaster').click()`);
  await sleep(300);
  await page.evaluate(`document.querySelector('.eq-chip[data-preset="rock"]').click()`);
  await sleep(400);
  const g3 = await page.eq("E.graph()");
  check("equalizer on + balance: chain wired, rock bands + left 70 %", g3.wired === true && g3.bands[0].gain > 4 && Math.abs(g3.balance.left - 0.7) < 0.02, JSON.stringify(g3.balance));
  const both = await earSum(page, 6);
  check("equalizer + balance: both ears play", both && both.l > 0.01 && both.r > 0.01, JSON.stringify(both));
  check("master card says on", /Equalizer is on/.test(await page.evaluate(`document.querySelector('.eq-master').textContent`)));
  await page.evaluate(`document.getElementById('eqBalance').scrollIntoView({ block: 'center' })`);
  await sleep(300);
  await page.snap("desktop-balance");

  // saved: label + account copy
  const saved = await page.waitFor(`/^Saved/.test(document.getElementById('eqSave').textContent.trim()) && document.getElementById('eqSave').textContent.trim()`, 5000);
  check("footer shows Saved after the change", !!saved, saved);
  const srv = await serverEq(page);
  check("account copy (preferences eq) has the balance", srv && srv.balance?.left === 70 && srv.balance?.right === 100 && srv.on === true, JSON.stringify(srv?.balance));
  // a change shows Saving… then Saved
  await page.eq("E.update({ balance: { left: 65, right: 100 } })");
  const savingLbl = await saveLabel(page);
  await sleep(1500);
  check("a change: Saving… → Saved", /Saving/.test(savingLbl) && /^Saved/.test(await saveLabel(page)), `${savingLbl} → ${await saveLabel(page)}`);

  // reload: restored + applied
  await reload(page);
  const s3 = await page.eq("E.settings()");
  check("balance survives a reload", s3.balance.left === 65 && s3.balance.right === 100 && s3.on, JSON.stringify(s3.balance));
  await playStartup(page);
  const g4 = await page.waitFor(`(() => { const b = window.__marrowEq.routed() && window.__marrowEq.graph()?.balance; return b && Math.abs(b.left - 0.65) < 0.02 && b; })()`, 8000);
  check("after reload the music plays with the saved balance", g4 && Math.abs(g4.left - 0.65) < 0.02, JSON.stringify(g4));
  // another device of the account: no local copy, only the server's
  await page.evaluate(`localStorage.removeItem('marrowEqLS'); localStorage.removeItem('marrowPrefsLS');`);
  await reload(page);
  const s4 = await page.waitFor(`(() => { const b = window.__marrowEq.settings().balance; return b.left === 65 && b; })()`, 8000);
  check("a fresh device of the account loads the balance from the server", !!s4, JSON.stringify(s4));

  // Reset all (two taps) → everything neutral → after a reload the player is not routed
  await page.eq("E.open()");
  await page.waitFor(`document.querySelector('.eq-sheet')`, 4000);
  await page.evaluate(`document.getElementById('eqResetAll').click()`);
  await sleep(150);
  const confirm = await page.evaluate(`document.getElementById('eqResetAll').textContent.trim()`);
  await page.evaluate(`document.getElementById('eqResetAll').click()`);
  await sleep(1500);
  const s5 = await page.eq("E.settings()");
  check("Reset all asks once, then resets (off, flat, even; presets kept)", /Tap again/.test(confirm) && !s5.on && s5.balance.left === 100 && s5.balance.right === 100 && s5.gains.every((g) => g === 0), `${confirm} ${JSON.stringify({ on: s5.on, b: s5.balance })}`);
  await reload(page);
  await playStartup(page);
  await sleep(1000);
  check("after Reset all + reload: neutral → player NOT routed", (await page.eq("E.routed()")) === false);
  page.close();
}

// ======================= phones =======================
for (const width of [390, 360]) {
  const page = await newPage({ width, height: 844, mobile: true });
  await boot(page);
  await playStartup(page);
  await page.eq("E.open()");
  await page.waitFor(`document.querySelector('.eq-sheet')`, 4000);
  await sleep(500);
  await page.snap(`phone${width}-top`);
  const small = await page.evaluate(`(() => { const sel = ['#eqMaster', '.eq-chip', '.eq-seg button', '.eq-test', '#eqSave', '#eqResetAll', '.eq-close', '.eq-switch']; const bad = []; for (const s of sel) for (const e of document.querySelectorAll(s)) { const r = e.getBoundingClientRect(); if (r.height && r.height < (s === '.eq-seg button' ? 34 : s === '.eq-switch' ? 28 : 40)) bad.push(s + ':' + Math.round(r.height)); } return bad.slice(0, 6); })()`);
  check(`${width}: touch targets big enough`, small.length === 0, JSON.stringify(small));
  await page.evaluate(`document.getElementById('eqBalance').scrollIntoView({ block: 'center' })`);
  await sleep(400);
  const lay = await page.evaluate(`(() => { const e = [...document.querySelectorAll('.eq-ear')].map(x => x.getBoundingClientRect()); return { n: e.length, side: e.length === 2 && Math.abs(e[0].top - e[1].top) < 2 && e[1].right <= ${width} }; })()`);
  check(`${width}: Left and Right side by side`, lay.n === 2 && lay.side, JSON.stringify(lay));
  // touch drag the Right ear down to ~60 %
  const r = await sliderRect(page, "bal:right");
  const x = r.x + r.w / 2;
  const y0 = r.y + r.h * (1 - 100 / 150);
  await page.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y: y0 }] });
  for (let k = 1; k <= 6; k++) {
    await page.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: y0 + r.h * (40 / 150) * (k / 6) }] });
    await sleep(30);
  }
  await page.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await sleep(500);
  const b = await page.eq("E.settings().balance");
  check(`${width}: touch drag the Right ear → ~60 %`, Math.abs(b.right - 60) <= 4 && b.left === 100, JSON.stringify(b));
  check(`${width}: routed with the balance`, !!(await page.waitFor(`window.__marrowEq.routed() && window.__marrowEq.graph()?.balance.right < 0.7`, 8000)));
  const ov = await noOverflow(page);
  check(`${width}: no horizontal overflow`, ov.doc && ov.sheet, JSON.stringify(ov));
  await sleep(600);
  await page.snap(`phone${width}-balance`);
  await page.evaluate(`document.querySelector('.eq-scroll').scrollTo({ top: 99999 })`);
  await sleep(300);
  await page.snap(`phone${width}-bottom`);
  const foot = await page.evaluate(`(() => { const r = document.querySelector('.eq-foot').getBoundingClientRect(); return Math.round(r.bottom); })()`);
  check(`${width}: footer at the bottom of the screen`, foot === 844, String(foot));
  await page.evaluate(`history.back()`);
  check(`${width}: Back closes the sheet`, !!(await page.waitFor(`!document.querySelector('.eq-sheet')`, 3000)));
  page.close();
}

browser.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
