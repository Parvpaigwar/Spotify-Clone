// Share sheet (browse/share/share.service.ts open() + ui/share-sheet.component.ts), App mode, guest (local dev):
//  Desktop (MOBILE unset, 1440): song page ⋯ → Share → Marrow's sheet (song cover + title); every app button gives
//    the right address (window.open / mailto: + sms: anchor clicks are recorded, nothing leaves the page): WhatsApp,
//    Telegram, X, Facebook, Email, SMS, Instagram (copies + opens instagram.com + "paste it in Instagram" toast),
//    Copy link (clipboard + toast), More… (navigator.share); the song link is a /p/<token> link that opens a shared
//    page with that song; Back / Escape / the backdrop close the sheet; a playlist page's ⋯ → Share opens it too.
//  MOBILE=1 (390, touch): an Android-app-like page with no navigator.share (= APK 1.1.1) → the Now Playing page's
//    share icon opens Marrow's bottom sheet (full width, nothing sticks out, Back closes it); with a mocked native
//    Share plugin (window.__marrowShareMock) the native sheet is used and Marrow's is not shown; a phone browser with
//    navigator.share → the system sheet.
// Screenshots: test/out/share-sheet/.
// Run: APP=http://localhost:4375/ CDP_PORT=9587 [MOBILE=1] node --experimental-websocket test/share-sheet.mjs
import { mkdirSync, writeFileSync } from "node:fs";
import { launch, openPage, sleep } from "./cdp.mjs";

const APP = process.env.APP || "http://localhost:4280/";
const MOBILE = !!process.env.MOBILE;
const WIDTH = Number(process.env.WIDTH || (MOBILE ? 390 : 1440));
const OUT = new URL("./out/share-sheet/", import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });
const browser = await launch(Number(process.env.CDP_PORT || 9587));
let fails = 0;
const check = (n, ok, d = "") => { if (!ok) fails++; console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d ? "  — " + d : ""}`); };

// Records every way out of the page: window.open, mailto: / sms: anchor clicks, the clipboard, navigator.share.
const INIT = ({ share = false, nativeMock = false } = {}) => `(() => {
  window.__opened = []; window.__copied = []; window.__shared = []; window.__native = [];
  window.open = (u) => { window.__opened.push(String(u)); return null; };
  document.addEventListener('click', (e) => { const a = e.target.closest && e.target.closest('a[href^="mailto:"], a[href^="sms:"]'); if (a) { e.preventDefault(); window.__opened.push(a.getAttribute('href')); } }, true);
  try { Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t) => { window.__copied.push(t); } }, configurable: true }); } catch {}
  try { Object.defineProperty(navigator, 'share', { value: ${share ? "async (d) => { window.__shared.push(d); }" : "undefined"}, configurable: true }); } catch {}
  ${nativeMock ? "window.__marrowShareMock = { share: async (o) => { window.__native.push(o); return {}; } };" : ""}
})();`;

async function setup(opts) {
  const page = await openPage(browser.port, { width: WIDTH, height: MOBILE ? 844 : 900, mobile: MOBILE, init: INIT(opts) });
  const waitFor = async (expr, ms = 45000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await page.evaluate(expr).catch(() => null); if (v) return v; await sleep(150); } return null; };
  const shot = async (name) => writeFileSync(OUT + (MOBILE ? `phone${WIDTH}-` : "desktop-") + name + ".png", Buffer.from(await page.screenshot(), "base64"));
  const click = (sel) => page.evaluate(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) throw new Error('no ' + ${JSON.stringify(sel)}); e.click(); })()`);
  await page.goto(APP); await sleep(800);
  await page.evaluate(`localStorage.clear(); localStorage.setItem('marrowModeLS', 'app')`);
  await page.goto(APP);
  await waitFor(`document.querySelectorAll('.App__section-grid-item[data-song-id^="yt:"]').length > 3`, 60000);
  const id = await page.evaluate(`document.querySelector('.App__section-grid-item[data-song-id^="yt:"]').dataset.songId`);
  await page.evaluate(`document.querySelector('.App__section-grid-item[data-song-id="${id}"]').click()`);
  await waitFor(`(() => { const h = JSON.parse(localStorage.getItem('playSongDataLS') || '[]'); return String(h[h.length - 1]) === ${JSON.stringify(id)} && !!document.querySelector('#playingBar .music'); })()`, 20000);
  await sleep(600);
  // pause it, so the song in the player stays the same for the whole test
  await waitFor(`!document.getElementById('audioPlayer').paused`, 20000);
  await page.evaluate(`document.querySelector('#playingBar .pauseButton').click()`);
  await sleep(500);
  const song = await page.evaluate(`(() => { const s = JSON.parse(localStorage.getItem('songsLS') || '[]').find((x) => String(x.id) === String(JSON.parse(localStorage.getItem('playSongDataLS') || '[]').at(-1))); return s && { name: s.songName, singer: s.songSinger }; })()`);
  return { page, waitFor, shot, click, id, song };
}
const SHEET = `!!document.querySelector('.sh-sheet')`;

if (!MOBILE) {
  const { page, waitFor, shot, click } = await setup({ share: true });
  const song = await page.evaluate(`(() => { const h = JSON.parse(localStorage.getItem('playSongDataLS') || '[]'); const id = String(h[h.length - 1]); const s = JSON.parse(localStorage.getItem('songsLS') || '[]').find((x) => String(x.id) === id); return s && { name: s.songName, singer: s.songSinger }; })()`);
  check("a song is in the player", !!song?.name, JSON.stringify(song));
  // song page → ⋯ → Share
  const openFromSongPage = async () => {
    if (!(await page.evaluate(`!!document.querySelector('.App__song-dots') && document.querySelector('.App__song-dots').getBoundingClientRect().width > 0`))) {
      await click(".App__now-menu-toggle"); await sleep(150); await click(`.App__now-menu-item[data-tab="song"]`); await sleep(400);
    }
    await click(".App__song-dots");
    await waitFor(`!!document.querySelector('.App__song-menu-share')`, 3000);
    await click(".App__song-menu-share");
    return waitFor(SHEET, 10000);
  };
  check("song page ⋯ → Share opens Marrow's share sheet", !!(await openFromSongPage()));
  await sleep(300);
  const head = await page.evaluate(`(() => ({ kicker: document.querySelector('.sh-what small')?.textContent.trim(), title: document.querySelector('.sh-what b')?.textContent.trim(), sub: document.querySelector('.sh-what span')?.textContent.trim(), img: !!document.querySelector('.sh-cover img'), url: document.querySelector('.sh-link span')?.textContent.trim(), apps: [...document.querySelectorAll('.sh-app')].map((b) => b.dataset.target) }))()`);
  check("sheet shows the song: “Share song”, title, artist, cover", head.kicker === "Share song" && head.title === song.name && head.sub === song.singer && head.img, JSON.stringify(head));
  check("app buttons: WhatsApp, Instagram, Telegram, X, Facebook, Messages, Email, Copy link, More…", head.apps.join(",") === "whatsapp,instagram,telegram,x,facebook,sms,email,copy,more", head.apps.join(","));
  const url = head.url;
  check("song link = a Marrow /p/<token> link", /^http:\/\/localhost:\d+\/p\/[A-Za-z0-9_-]{8,32}$/.test(url || ""), url);
  const desk = await page.evaluate(`(() => { const r = document.querySelector('.sh-sheet').getBoundingClientRect(); return { w: Math.round(r.width), cx: Math.round(r.left + r.width / 2), cy: Math.round(r.top + r.height / 2) }; })()`);
  check("desktop: a small centred dialog", desk.w <= 440 && Math.abs(desk.cx - WIDTH / 2) < 3 && Math.abs(desk.cy - 450) < 60, JSON.stringify(desk));
  await page.evaluate(`document.fonts.ready`); await sleep(400);
  await shot("sheet");
  const E = encodeURIComponent;
  const text = `${song.name} – ${song.singer}`;
  const expect = {
    whatsapp: `https://wa.me/?text=${E(`${text} ${url}`)}`,
    telegram: `https://t.me/share/url?url=${E(url)}&text=${E(text)}`,
    x: `https://twitter.com/intent/tweet?text=${E(text)}&url=${E(url)}`,
    facebook: `https://www.facebook.com/sharer/sharer.php?u=${E(url)}`,
    email: `mailto:?subject=${E(song.name)}&body=${E(`${text}\n\n${url}`)}`,
    sms: `sms:?&body=${E(`${text} ${url}`)}`,
  };
  for (const [target, want] of Object.entries(expect)) {
    if (!(await page.evaluate(SHEET))) await openFromSongPage();
    const n = await page.evaluate(`window.__opened.length`);
    await click(`.sh-app[data-target="${target}"]`);
    const got = await waitFor(`window.__opened.length > ${n} ? window.__opened.at(-1) : null`, 3000);
    const closed = await waitFor(`!document.querySelector('.sh-sheet')`, 2000);
    check(`${target}: opens ${want.slice(0, 48)}…, sheet closes, page stays`, got === want && !!closed && (await page.evaluate(`location.href`)).startsWith(APP.replace(/\/$/, "")), got);
  }
  // Instagram: copy + open the app + toast
  await openFromSongPage();
  let n = await page.evaluate(`window.__opened.length`);
  await click(`.sh-app[data-target="instagram"]`);
  const insta = await waitFor(`window.__opened.length > ${n} ? window.__opened.at(-1) : null`, 3000);
  const toastI = await waitFor(`document.querySelector('body > .toast')?.dataset.kind === 'linkCopiedInsta' && document.querySelector('body > .toast').textContent`, 3000);
  check("instagram: link copied, Instagram opened, “paste it in Instagram”", insta === "https://www.instagram.com/" && (await page.evaluate(`window.__copied.at(-1)`)) === url && /Instagram/.test(toastI || ""), `${insta} | ${toastI}`);
  // Copy link
  await openFromSongPage();
  const c0 = await page.evaluate(`window.__copied.length`);
  await click(`.sh-app[data-target="copy"]`);
  const copied = await waitFor(`window.__copied.length > ${c0} ? window.__copied.at(-1) : null`, 3000);
  const toastC = await waitFor(`document.querySelector('body > .toast')?.dataset.kind === 'linkCopied'`, 3000);
  check("Copy link: clipboard = the link, “Link copied” toast, sheet closes", copied === url && !!toastC && !(await page.evaluate(SHEET)), copied);
  // the link row's Copy too
  await openFromSongPage();
  await click(".sh-link");
  check("the link row copies too", (await waitFor(`window.__copied.length > ${c0 + 1}`, 3000)) && !(await page.evaluate(SHEET)));
  // More… → navigator.share
  await openFromSongPage();
  await click(`.sh-app[data-target="more"]`);
  const more = await waitFor(`window.__shared.at(-1) || null`, 3000);
  check("More… hands it to the system sheet (navigator.share)", more && more.url === url && more.title === song.name, JSON.stringify(more));
  // Back / Escape / backdrop close it
  await openFromSongPage();
  await page.evaluate(`history.back()`);
  check("Back closes the sheet", !!(await waitFor(`!document.querySelector('.sh-sheet')`, 3000)));
  check("…and leaves the song page open", await page.evaluate(`!!document.querySelector('.App__song-dots') && document.querySelector('.App__song-dots').getBoundingClientRect().width > 0`));
  await openFromSongPage();
  await page.evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  check("Escape closes the sheet", !!(await waitFor(`!document.querySelector('.sh-sheet')`, 3000)));
  await openFromSongPage();
  await click(".sh-root .cp-backdrop");
  check("the backdrop closes the sheet", !!(await waitFor(`!document.querySelector('.sh-sheet')`, 3000)));
  check("nothing navigated away", (await page.evaluate(`location.href`)).startsWith(APP.replace(/\/$/, "")));

  // the song link opens a shared page with that song
  const p2 = await openPage(browser.port, { width: 1440, height: 900, init: INIT({}) });
  await p2.goto(url);
  const end = Date.now() + 30000;
  let opened = null;
  while (Date.now() < end && !opened) { opened = await p2.evaluate(`(() => { const k = document.querySelector('.pl-page .ytm-kicker')?.textContent.trim(); const rows = [...document.querySelectorAll('.pl-page .ytm-track')].map((r) => r.textContent); return k === 'Shared playlist' && rows.length ? { rows: rows.length, first: rows[0] } : null; })()`).catch(() => null); if (!opened) await sleep(200); }
  check("the song link opens in Marrow: a shared page with that one song", opened && opened.rows === 1 && opened.first.includes(song.name), JSON.stringify(opened));

  // the shared page: its ⋯ → Share ("Share playlist"), a song row's ⋮ → Share ("Share song")
  await p2.evaluate(`document.querySelector('.pl-page .pl-more-wrap > button').click()`);
  await sleep(300);
  await p2.evaluate(`document.querySelector('.pl-menu .pl-share')?.click()`);
  let plSheet = null;
  for (let i = 0; i < 60 && !plSheet; i++) { plSheet = await p2.evaluate(`document.querySelector('.sh-what small')?.textContent.trim() === 'Share playlist' && document.querySelector('.sh-link span').textContent`); if (!plSheet) await sleep(150); }
  check("playlist ⋯ → Share opens the sheet (“Share playlist”, the same /p/ link)", plSheet === url, plSheet);
  writeFileSync(OUT + "desktop-playlist-sheet.png", Buffer.from(await p2.screenshot(), "base64"));
  await p2.evaluate(`history.back()`);
  await sleep(400);
  await p2.evaluate(`document.querySelector('.pl-page .ytm-track .pl-more').click()`);
  await sleep(300);
  await p2.evaluate(`document.querySelector('.pl-menu .pl-menu-share')?.click()`);
  let rowSheet = null;
  for (let i = 0; i < 60 && !rowSheet; i++) { rowSheet = await p2.evaluate(`document.querySelector('.sh-what small')?.textContent.trim() === 'Share song' && document.querySelector('.sh-what b').textContent.trim()`); if (!rowSheet) await sleep(150); }
  check("a song row's ⋮ → Share opens the sheet for that song", rowSheet === song.name, rowSheet);
  p2.close();

  page.close();
} else {
  // ---------- old APK / Android WebView: no native plugin, no navigator.share → Marrow's bottom sheet ----------
  {
    const { page, waitFor, shot, click, song } = await setup({});
    await page.evaluate(`document.querySelector('#playingBar .music').click()`);
    await waitFor(`document.getElementById('youtubeBox').classList.contains('is-expanded')`, 5000);
    await sleep(900);
    await page.evaluate(`document.querySelector('.App__np-tools').scrollIntoView({ block: 'center' })`);
    await click(".App__np-share");
    check(`${WIDTH}px: Now Playing share icon opens Marrow's sheet`, !!(await waitFor(SHEET, 10000)));
    await waitFor(`Math.abs(document.querySelector('.sh-sheet').getBoundingClientRect().bottom - innerHeight) < 2`, 3000);
    await sleep(250);
    const geo = await page.evaluate(`(() => { const r = document.querySelector('.sh-sheet').getBoundingClientRect(); const apps = [...document.querySelectorAll('.sh-app .sh-icon')].map((e) => e.getBoundingClientRect()); return { left: r.left, right: r.right, bottom: r.bottom, h: innerHeight, sw: document.documentElement.scrollWidth, over: [...document.querySelectorAll('.sh-sheet *')].filter((e) => { const b = e.getBoundingClientRect(); return b.right > innerWidth + 0.5 || b.left < -0.5; }).length, icon: Math.round(apps[0].width), cols: new Set(apps.slice(0, 4).map((a) => Math.round(a.top))).size, title: document.querySelector('.sh-what b').textContent.trim() }; })()`);
    check(`${WIDTH}px: bottom sheet, full width, nothing sticks out, big round buttons 4 a row`, geo.left === 0 && Math.round(geo.right) === WIDTH && Math.abs(geo.bottom - geo.h) < 2 && geo.over === 0 && geo.sw <= WIDTH && geo.icon >= 50 && geo.cols === 1, JSON.stringify(geo));
    check(`${WIDTH}px: the sheet names the song`, geo.title === song.name, geo.title);
    check(`${WIDTH}px: no “More…” without a system sheet`, !(await page.evaluate(`!!document.querySelector('.sh-app[data-target="more"]')`)));
    await page.evaluate(`document.fonts.ready`); await sleep(400);
    await shot("sheet");
    const n = await page.evaluate(`window.__opened.length`);
    await click(`.sh-app[data-target="whatsapp"]`);
    const wa = await waitFor(`window.__opened.length > ${n} ? window.__opened.at(-1) : null`, 3000);
    check(`${WIDTH}px: WhatsApp → wa.me with the song and its link`, /^https:\/\/wa\.me\/\?text=.*%2Fp%2F[A-Za-z0-9_-]{8,}$/.test(wa || ""), wa);
    check(`${WIDTH}px: the Now Playing page is still open`, await page.evaluate(`document.getElementById('youtubeBox').classList.contains('is-expanded')`));
    await click(".App__np-share");
    await waitFor(SHEET, 10000);
    await page.evaluate(`history.back()`);
    check(`${WIDTH}px: Back closes the sheet, not the Now Playing page`, !!(await waitFor(`!document.querySelector('.sh-sheet')`, 3000)) && (await page.evaluate(`document.getElementById('youtubeBox').classList.contains('is-expanded')`)));
    // song ⋯ menu on the phone page → Share
    await click(".App__np-more");
    await waitFor(`!!document.querySelector('.App__song-menu-share')`, 3000);
    await sleep(300);
    await click(".App__song-menu-share");
    check(`${WIDTH}px: ⋯ menu → Share opens the sheet`, !!(await waitFor(SHEET, 10000)));
    await page.evaluate(`history.back()`);
    await waitFor(`!document.querySelector('.sh-sheet')`, 3000);
    page.close();
  }
  // ---------- new APK: the native Share plugin (mocked) → Android's sheet, not Marrow's ----------
  {
    const { page, waitFor, click, song } = await setup({ nativeMock: true });
    await page.evaluate(`document.querySelector('#playingBar .music').click()`);
    await waitFor(`document.getElementById('youtubeBox').classList.contains('is-expanded')`, 5000);
    await sleep(700);
    await click(".App__np-share");
    const nat = await waitFor(`window.__native.at(-1) || null`, 10000);
    await sleep(400);
    check(`${WIDTH}px: native Share plugin gets title, text, link and a dialog title`, nat && nat.title === song.name && nat.text === `${song.name} – ${song.singer}` && /\/p\/[A-Za-z0-9_-]{8,}$/.test(nat.url) && nat.dialogTitle === "Share song", JSON.stringify(nat));
    check(`${WIDTH}px: …and Marrow's sheet stays closed`, !(await page.evaluate(SHEET)));
    page.close();
  }
  // ---------- a phone browser with a system sheet (navigator.share) ----------
  {
    const { page, waitFor, click } = await setup({ share: true });
    await page.evaluate(`document.querySelector('#playingBar .music').click()`);
    await waitFor(`document.getElementById('youtubeBox').classList.contains('is-expanded')`, 5000);
    await sleep(700);
    await click(".App__np-share");
    const sys = await waitFor(`window.__shared.at(-1) || null`, 10000);
    await sleep(300);
    check(`${WIDTH}px: phone browser → the system sheet (navigator.share), not Marrow's`, sys && /\/p\//.test(sys.url) && !(await page.evaluate(SHEET)), JSON.stringify(sys));
    page.close();
  }
}

browser.close();
console.log(fails ? `\n${fails} FAILED` : "\nALL PASSED");
process.exit(fails ? 1 : 0);
