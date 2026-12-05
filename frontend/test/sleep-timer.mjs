// Sleep timer (playback/sleep-timer/*): fade + pause at the deadline (no next song, volume back), extend / turn off,
// presets, reload keeps it, "End of this song" (also with Repeat one), a deadline missed while the page was asleep,
// Back / Escape close the picker; screenshots desktop 1440 + phones 390 / 360 → test/out/sleep-timer/.
// Run (App mode: Marrow's dev proxy plays the songs, no video API key used):
//   APP=http://localhost:4302/ CDP_PORT=9481 node --experimental-websocket test/sleep-timer.mjs
import { mkdirSync, writeFileSync } from "node:fs";
import { launch, openPage, sleep } from "./cdp.mjs";

const APP = process.env.APP || "http://localhost:4280/";
const OUT = new URL("./out/sleep-timer/", import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });
const browser = await launch(Number(process.env.CDP_PORT || 9481));
let fails = 0;
const check = (n, ok, d = "") => { if (!ok) fails++; console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d ? "  — " + d : ""}`); };

async function setup(opts) {
  const page = await openPage(browser.port, opts);
  const waitFor = async (expr, ms = 45000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await page.evaluate(expr).catch(() => null); if (v) return v; await sleep(150); } return null; };
  const shot = async (name) => writeFileSync(OUT + name + ".png", Buffer.from(await page.screenshot(), "base64"));
  const click = (sel) => page.evaluate(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) throw new Error('no ' + ${JSON.stringify(sel)}); e.click(); })()`);
  await page.goto(APP); await sleep(800);
  await page.evaluate(`localStorage.clear(); localStorage.setItem('marrowModeLS', 'app')`);
  await page.goto(APP);
  await waitFor(`document.querySelectorAll('#onlineRows .App__section-grid-item[data-song-id^="yt:"], .App__section-grid-item[data-song-id^="yt:"]').length > 4`, 60000);
  const cards = await page.evaluate(`[...new Set([...document.querySelectorAll('.App__section-grid-item[data-song-id^="yt:"]')].map(e => e.dataset.songId))].slice(0, 6)`);
  return { page, waitFor, shot, click, cards };
}

const NOW = `(() => { const h = JSON.parse(localStorage.getItem('playSongDataLS') || '[]'); const a = document.getElementById('audioPlayer'); return { id: String(h[h.length - 1]), t: a.currentTime, d: a.duration, playing: !a.paused, vol: a.volume }; })()`;
const LS = `JSON.parse(localStorage.getItem('marrowSleepLS') || 'null')`;

// ================= desktop =================
{
  const { page, waitFor, shot, click, cards } = await setup({ width: 1440, height: 900 });
  check("home has playable songs", cards.length >= 3, cards.join(","));
  const playCard = async (id) => {
    await page.evaluate(`document.querySelector('.App__section-grid-item[data-song-id="${id}"]').click()`);
    return waitFor(`(() => { const s = ${NOW}; return s.id === ${JSON.stringify(id)} && s.playing && s.t > 0.3 && s; })()`);
  };
  // the listener's volume: 0.8 (the fade must never move it)
  await page.evaluate(`(() => { const s = document.getElementById('volumeSlider'); s.value = '0.8'; s.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  const p1 = await playCard(cards[0]);
  check("a song plays", !!p1, JSON.stringify(p1));

  // ---- short timer: fade, then pause at the deadline
  const t0 = Date.now();
  await page.evaluate(`__marrowSleep(8)`);
  await sleep(400);
  const badge = await page.evaluate(`(() => { const b = document.querySelector('#playingBar .App__sleep-badge'); return b && b.textContent.trim(); })()`);
  check("player bar shows the moon badge with the countdown", /^0:0[78]$/.test(badge || ""), badge);
  const ls = await page.evaluate(LS);
  check("deadline saved in marrowSleepLS (wall clock)", ls && ls.mode === "timer" && Math.abs(ls.deadline - (t0 + 8000)) < 1500, JSON.stringify(ls));
  await shot("desktop-badge");
  await sleep(Math.max(0, t0 + 6200 - Date.now()));
  const mid = await page.evaluate(NOW);
  const slider = await page.evaluate(`document.getElementById('volumeSlider').value`);
  check("last seconds: the volume fades (slider untouched)", mid.playing && mid.vol < 0.6 && mid.vol > 0 && slider === "0.8", `vol ${mid.vol.toFixed(3)} slider ${slider}`);
  const fadingBadge = await page.evaluate(`!!document.querySelector('#playingBar .App__sleep-badge.is-fading')`);
  check("badge breathes while fading", fadingBadge);
  const paused = await waitFor(`(() => { const s = ${NOW}; return !s.playing && s; })()`, 5000);
  const at = Date.now() - t0;
  check("paused at the deadline (≈8 s)", !!paused && at > 7500 && at < 9800, `${at} ms`);
  check("same song, not cleared (position kept)", paused && paused.id === cards[0] && paused.t > 5, JSON.stringify(paused));
  await sleep(600);
  const after = await page.evaluate(NOW);
  check("volume back to the listener's 0.8 for the next Play", Math.abs(after.vol - 0.8) < 0.01, String(after.vol));
  const toast = await page.evaluate(`(() => { const t = document.querySelector('body > .toast'); return t && { kind: t.dataset.kind, text: t.textContent }; })()`);
  check("soft toast: Sleep tight / lights out", toast && toast.kind === "sleep", JSON.stringify(toast));
  check("timer cleared (no badge, no saved deadline)", !(await page.evaluate(`!!document.querySelector('#playingBar .App__sleep-badge')`)) && !(await page.evaluate(LS)));
  await sleep(3000);
  const still = await page.evaluate(NOW);
  check("nothing starts afterwards (no next song)", !still.playing && still.id === cards[0], JSON.stringify(still));
  check("player bar shows Play", await page.evaluate(`document.getElementById('runPauseButton').className.includes('fa-play')`));
  // Play continues the same song at its position
  await click("#playingBar .pauseButton");
  const resumed = await waitFor(`(() => { const s = ${NOW}; return s.playing && s.id === ${JSON.stringify(cards[0])} && s.t > 5 && s; })()`, 15000);
  check("Play continues the same song where it paused, full volume", resumed && Math.abs(resumed.vol - 0.8) < 0.01, JSON.stringify(resumed));

  // ---- picker from the equalizer-bars menu: presets, extend, turn off
  await click("#playingBar .App__now-menu-toggle");
  await waitFor(`!!document.querySelector('.App__now-menu-sleep')`, 3000);
  await shot("desktop-menu");
  await click(".App__now-menu-sleep");
  const open1 = await waitFor(`!!document.querySelector('.st-sheet')`, 3000);
  check("menu → Sleep timer opens the picker", !!open1);
  const chips = await page.evaluate(`[...document.querySelectorAll('.st-chip')].map(b => b.textContent.trim())`);
  check("presets 5/10/15/30/45 min, 1 h, 2 h, Custom, End of this song", chips.join("|") === "5 min|10 min|15 min|30 min|45 min|1 hour|2 hours|Custom|End of this song", chips.join("|"));
  await shot("desktop-picker");
  await click('.st-chip[data-min="15"]');
  await sleep(300);
  const l15 = await page.evaluate(LS);
  check("15 min preset → timer of 15:00, picker closes", l15 && Math.abs(l15.deadline - Date.now() - 15 * 60000) < 2000 && !(await page.evaluate(`!!document.querySelector('.st-sheet')`)), JSON.stringify(l15));
  await click("#playingBar .App__sleep-badge");
  await waitFor(`!!document.querySelector('.st-now')`, 3000);
  await shot("desktop-picker-active");
  const before = (await page.evaluate(LS)).deadline;
  await click('.st-pill[data-extend="5"]');
  await sleep(200);
  const plus5 = (await page.evaluate(LS)).deadline - before;
  await click('.st-pill[data-extend="15"]');
  await sleep(200);
  const plus15 = (await page.evaluate(LS)).deadline - before - plus5;
  check("+5 min / +15 min extend the deadline", Math.abs(plus5 - 300000) < 1500 && Math.abs(plus15 - 900000) < 1500, `${plus5} / ${plus15}`);
  const ring = await page.evaluate(`document.querySelector('.st-now-copy b').textContent`);
  check("countdown shows 35 minutes", /Pausing in 3[45]:\d\d/.test(ring), ring);
  // reload keeps it
  const keep = (await page.evaluate(LS)).deadline;
  await page.goto(APP);
  await waitFor(`!!document.querySelector('#playingBar')`, 20000);
  await sleep(1500);
  const afterReload = await page.evaluate(LS);
  check("a reload keeps the timer (same deadline)", afterReload && afterReload.deadline === keep, JSON.stringify(afterReload));
  // Back closes the picker, Escape too
  await page.evaluate(`document.querySelector('.App__sleep-badge') ? document.querySelector('.App__sleep-badge').click() : null`);
  await sleep(300);
  // (the badge only shows with a song in the bar: open from the API if needed)
  if (!(await page.evaluate(`!!document.querySelector('.st-sheet')`))) await page.evaluate(`document.querySelector('#playingBar .App__now-menu-toggle').click(); document.querySelector('.App__now-menu-sleep').click()`);
  await waitFor(`!!document.querySelector('.st-sheet')`, 3000);
  await page.evaluate(`history.back()`);
  check("Back closes the picker", !!(await waitFor(`!document.querySelector('.st-sheet')`, 3000)));
  await page.evaluate(`document.querySelector('#playingBar .App__sleep-badge').click()`);
  await waitFor(`!!document.querySelector('.st-sheet')`, 3000);
  await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  check("Escape closes the picker", !!(await waitFor(`!document.querySelector('.st-sheet')`, 3000)));
  await page.evaluate(`document.querySelector('#playingBar .App__sleep-badge').click()`);
  await waitFor(`!!document.querySelector('.st-off')`, 3000);
  await click(".st-off");
  await sleep(200);
  check("Turn off cancels it (nothing saved, no badge)", !(await page.evaluate(LS)) && !(await page.evaluate(`!!document.querySelector('#playingBar .App__sleep-badge')`)));
  // custom time
  await click(".st-custom-toggle");
  await waitFor(`!!document.querySelector('.st-custom')`, 2000);
  await page.evaluate(`[...document.querySelectorAll('.st-step button[aria-label="More hours"]')][0].click()`);
  await sleep(100);
  await shot("desktop-picker-custom");
  const startTxt = await page.evaluate(`document.querySelector('.st-start').textContent.trim()`);
  await click(".st-start");
  await sleep(200);
  const lc = await page.evaluate(LS);
  check("custom 1 h 20 min starts that timer", startTxt === "Start · 1 h 20 min" && lc && Math.abs(lc.deadline - Date.now() - 80 * 60000) < 2000, `${startTxt} ${JSON.stringify(lc)}`);
  await page.evaluate(`__marrowSleep(0)`);

  // ---- End of this song (with Repeat one on: it must still stop)
  const p2 = await playCard(cards[1]);
  check("second song plays", !!p2);
  for (let i = 0; i < 3 && (await page.evaluate(`document.querySelector('#playingBar .repeatButton').dataset.repeat`)) !== "one"; i++) { await click("#playingBar .repeatButton"); await sleep(150); }
  await click("#playingBar .App__now-menu-toggle");
  await waitFor(`!!document.querySelector('.App__now-menu-sleep')`, 3000);
  await click(".App__now-menu-sleep");
  await waitFor(`!!document.querySelector('.st-chip[data-min="end"]')`, 3000);
  await click('.st-chip[data-min="end"]');
  await sleep(300);
  const badgeEnd = await page.evaluate(`document.querySelector('#playingBar .App__sleep-badge')?.textContent.trim()`);
  check("End of this song: badge says so, saved", badgeEnd === "End of song" && (await page.evaluate(LS))?.mode === "end", badgeEnd);
  await page.evaluate(`(() => { const x = document.getElementById('audioPlayer'); x.currentTime = x.duration - 2.5; })()`);
  const ended = await waitFor(`(() => { const s = ${NOW}; return !s.playing && s.t > s.d - 1 && s; })()`, 12000);
  await sleep(3500);
  const afterEnd = await page.evaluate(NOW);
  check("song ends → paused, no repeat-one replay, no next song", !!ended && !afterEnd.playing && afterEnd.id === cards[1], JSON.stringify(afterEnd));
  check("end-of-song timer cleared + toast", !(await page.evaluate(LS)) && (await page.evaluate(`document.querySelector('body > .toast')?.dataset.kind`)) === "sleep");
  for (let i = 0; i < 3 && (await page.evaluate(`document.querySelector('#playingBar .repeatButton').dataset.repeat`)) !== "off"; i++) { await click("#playingBar .repeatButton"); await sleep(150); }

  // ---- the deadline passes while the page is asleep → paused as soon as JS runs again (no fade)
  const p3 = await playCard(cards[2]);
  check("third song plays", !!p3);
  await page.evaluate(`__marrowSleep(90)`);
  await page.send("Page.setWebLifecycleState", { state: "frozen" }).catch(() => {});
  await sleep(1500);
  await page.send("Page.setWebLifecycleState", { state: "active" }).catch(() => {});
  // the wall clock jumped 2 minutes while the page slept (laptop lid / phone screen off): shift Date.now, then wake
  await page.evaluate(`(() => { const real = Date.now; Date.now = () => real() + 120000; document.dispatchEvent(new Event('visibilitychange')); })()`);
  const lateNow = await waitFor(`(() => { const s = ${NOW}; return !s.playing && s; })()`, 1500);
  check("missed deadline → paused right away on wake", !!lateNow && lateNow.id === cards[2], JSON.stringify(lateNow));
  check("…logged as late, volume intact", page.logs.some((l) => /\[sleep\] timer ended \(late/.test(l)) && Math.abs((await page.evaluate(NOW)).vol - Number(await page.evaluate(`document.getElementById('volumeSlider').value`))) < 0.01);
  check("…timer gone", !(await page.evaluate(LS)));

  const errs = page.logs.filter((l) => /^(error|EXC)/.test(l) && !/Failed to load resource|ERR_|net::|status of 4|status of 5/.test(l));
  check("no errors (desktop)", !errs.length, errs.slice(0, 2).map((e) => e.slice(0, 160)).join(" | "));
  page.close();
}

// ================= phones =================
for (const width of [390, 360]) {
  const { page, waitFor, shot, click, cards } = await setup({ width, height: 844, mobile: true });
  await page.evaluate(`document.querySelector('.App__section-grid-item[data-song-id="${cards[0]}"]').click()`);
  await waitFor(`(() => { const s = ${NOW}; return s.playing && s; })()`);
  await page.evaluate(`__marrowSleep(1800)`);
  // open the Now Playing page (tap the song in the player bar)
  await page.evaluate(`document.querySelector('#playingBar .music').click()`);
  await waitFor(`document.getElementById('youtubeBox').classList.contains('is-expanded')`, 5000);
  await sleep(900);
  const moon = await page.evaluate(`(() => { const b = document.querySelector('.App__np-sleep'); if (!b) return null; const r = b.getBoundingClientRect(); return { text: b.textContent.trim(), on: b.classList.contains('is-on'), w: r.width, vis: r.width > 0 && r.height > 0 }; })()`);
  check(`${width}px: Now Playing page shows the moon + countdown`, moon && moon.vis && moon.on && /^(29:5\d|30:00)$/.test(moon.text), JSON.stringify(moon));
  // scroll the tools row into view for the shot
  await page.evaluate(`document.querySelector('.App__np-tools').scrollIntoView({ block: 'center' })`);
  await sleep(300);
  await shot(`phone${width}-nowplaying`);
  // ⋯ menu → Sleep timer
  await click(".App__np-more");
  await waitFor(`!!document.querySelector('.App__song-menu-sleep')`, 3000);
  await sleep(350);
  const item = await page.evaluate(`document.querySelector('.App__song-menu-sleep').textContent.trim()`);
  check(`${width}px: ⋯ menu has "Sleep timer" with the time left`, /^Sleep timer\s*(29:5\d|30:00)$/.test(item), item);
  await shot(`phone${width}-menu`);
  await click(".App__song-menu-sleep");
  await waitFor(`!!document.querySelector('.st-sheet')`, 3000);
  await waitFor(`Math.abs(document.querySelector('.st-sheet').getBoundingClientRect().bottom - innerHeight) < 2`, 3000);
  await sleep(200);
  const geo = await page.evaluate(`(() => { const r = document.querySelector('.st-sheet').getBoundingClientRect(); return { left: r.left, right: r.right, bottom: r.bottom, h: innerHeight, w: innerWidth, sw: document.documentElement.scrollWidth, over: [...document.querySelectorAll('.st-sheet *')].filter(e => { const b = e.getBoundingClientRect(); return b.right > innerWidth + 0.5 || b.left < -0.5; }).length }; })()`);
  check(`${width}px: picker = bottom sheet, full width, nothing sticks out`, geo.left === 0 && Math.round(geo.right) === width && Math.abs(geo.bottom - geo.h) < 2 && geo.over === 0 && geo.sw <= width, JSON.stringify(geo));
  await shot(`phone${width}-picker`);
  await click(".st-custom-toggle");
  await sleep(300);
  const geo2 = await page.evaluate(`[...document.querySelectorAll('.st-sheet *')].filter(e => { const b = e.getBoundingClientRect(); return b.right > innerWidth + 0.5 || b.left < -0.5; }).length`);
  check(`${width}px: custom time fits`, geo2 === 0, String(geo2));
  await shot(`phone${width}-picker-custom`);
  await page.evaluate(`history.back()`);
  check(`${width}px: Back closes the sheet, Now Playing stays open`, !!(await waitFor(`!document.querySelector('.st-sheet') && document.getElementById('youtubeBox').classList.contains('is-expanded')`, 3000)));
  const errs = page.logs.filter((l) => /^(error|EXC)/.test(l) && !/Failed to load resource|ERR_|net::|status of 4|status of 5/.test(l));
  check(`${width}px: no errors`, !errs.length, errs.slice(0, 2).map((e) => e.slice(0, 160)).join(" | "));
  await page.evaluate(`__marrowSleep(0)`);
  page.close();
}

browser.close();
console.log(fails ? `${fails} FAILED` : "all passed");
process.exit(fails ? 1 : 0);
