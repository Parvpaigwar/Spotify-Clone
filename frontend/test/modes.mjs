// Web / App mode checks in the real app (core/mode.ts). Needs the Angular dev server (APP, default :4280);
// Both need Django on :8000; app mode needs a dev server started with proxy.conf.mjs. Run: node --experimental-websocket test/modes.mjs [web|app]
import { writeFileSync, mkdirSync } from "node:fs";
import { launch, openPage, sleep } from "./cdp.mjs";

const APP = process.env.APP || "http://localhost:4280/";
const OUT = new URL("./out/modes/", import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });
const MODES = process.argv.slice(2).length ? process.argv.slice(2) : ["web", "app"];

const browser = await launch(Number(process.env.CDP_PORT || 9361));
const page = await openPage(browser.port, { width: 1440, height: 900 });
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`);
};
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
const visibleText = `document.body.innerText`;

for (const mode of MODES) {
  console.log(`\n== ${mode} mode ==`);
  await page.goto(APP);
  await sleep(800);
  await page.evaluate(`localStorage.clear(); localStorage.setItem('marrowModeLS', '${mode}')`);
  await page.goto(APP);

  // Mode switch on the Profile page (avatar, top right) shows the active mode
  await waitFor(`document.querySelector('.App__user')`);
  await page.evaluate(`document.querySelector('.App__user').click()`);
  const active = await waitFor(`document.querySelector('#modeSetting .ytm-modes button.is-active')?.textContent.trim()`, 5000);
  check(`${mode}: Mode switch shows it`, active?.toLowerCase() === mode, active);
  await page.evaluate(`document.querySelector('#logoHome').click()`); // the skull logo = Home

  const rows = await waitFor(`(() => { const n = document.querySelectorAll('#onlineRows section:not([hidden]) [data-song-id]').length; return n >= 10 && n; })()`, 40000);
  check(`${mode}: home online rows have songs`, !!rows, `${rows} cards`);
  const ids = await page.evaluate(`[...document.querySelectorAll('#onlineRows [data-song-id]')].slice(0, 40).map(e => e.dataset.songId)`);
  const prefix = mode === "web" ? "itunes:" : "yt:";
  check(`${mode}: online songs are ${prefix}`, ids.length > 0 && ids.every((id) => id.startsWith(prefix)), ids.slice(0, 2).join(", "));

  // Search
  await page.evaluate(`(() => { const i = document.querySelector('#searchInput, input[type=search]'); i.value = 'arijit singh'; i.dispatchEvent(new Event('input', { bubbles: true })); i.form ? i.form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })) : i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
  const groups = await waitFor(`(() => { const g = [...document.querySelectorAll('.App__search-group > .App__section-header h3')].map(e => e.textContent.trim()); return document.querySelectorAll('.App__search-results [data-song-id]').length > 3 && g.join(' | '); })()`, 30000);
  check(`${mode}: search groups`, mode === "web" ? !!groups && !/Artists|Albums|Playlists/.test(groups) : !!groups, groups);
  await snap(`${mode}-search`);

  // No "YouTube" anywhere on screen
  const yt = await page.evaluate(`(${visibleText}.match(/youtube[^\\n]{0,40}/gi) || []).slice(0, 3)`);
  check(`${mode}: no "YouTube" text on the page`, yt.length === 0, yt.join(" / "));

  // Play the first online search result
  const playId = await page.evaluate(`(() => { const c = [...document.querySelectorAll('.App__search-results [data-song-id]')].find(e => !/^\\d+$/.test(e.dataset.songId)); c.click(); return c.dataset.songId; })()`);
  if (mode === "web") {
    const iframe = await waitFor(`(() => { const f = document.querySelector('#ytPlayer, iframe#ytPlayer'); return f && f.tagName === 'IFRAME' && document.getElementById('youtubeBox').dataset.mode === 'youtube' && f.src.split('?')[0]; })()`, 20000);
    check("web: iTunes song plays in the video player", !!iframe, `${playId} → ${iframe}`);
    const playing = await waitFor(`document.body.classList.contains('is-playing')`, 20000);
    check("web: it is playing", !!playing);
  } else {
    const st = await waitFor(`(() => { const a = document.getElementById('audioPlayer'); return a.currentTime > 1 && !a.paused && { src: a.currentSrc.slice(0, 70), t: a.currentTime }; })()`, 45000);
    const want = /\/__yt\/gv\/|googlevideo|\/api\/v1\/stream\//; // device, or the local Django pipeline when the dev server has no proxy
    check(`${mode}: song plays through <audio> from the right place`, !!st && want.test(st.src), st ? `${playId} ${st.src}… t=${st.t.toFixed(1)}` : playId);
  }
  const lyr = await waitFor(`document.querySelectorAll('#lyricsBody p, #lyricsBody li, #lyricsBody .App__lyrics-line').length > 3`, 30000);
  check(`${mode}: lyrics shown`, !!lyr);
  await snap(`${mode}-playing`);
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
await browser.close();
process.exit(failed.length ? 1 : 0);
