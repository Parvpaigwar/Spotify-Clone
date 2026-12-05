// End-to-end run of the YouTube Music pipeline in the real app (no stubs): Angular app on :4280 +
// Django backend on :8000 + YouTube Music / googlevideo / lyrics providers live.
// Runs in app mode (core/mode.ts): YouTube Music fetched by the page itself through the dev server's /__yt proxy.
// Run: node --experimental-websocket test/ytmusic.mjs   (MOBILE=1 for phone size). Screenshots → test/out/ytm/.
import { writeFileSync, mkdirSync } from "node:fs";
import { launch, openPage, sleep } from "./cdp.mjs";

const APP = process.env.APP || "http://localhost:4280/";
const OUT = new URL("./out/ytm/", import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });
const MOBILE = process.env.MOBILE === "1";

const browser = await launch(Number(process.env.CDP_PORT || 9351) + (MOBILE ? 1 : 0));
const page = await openPage(browser.port, MOBILE ? { width: 400, height: 850, mobile: true } : { width: 1440, height: 900 });
const results = [];
let shot = 0;
const snap = async (name) => writeFileSync(`${OUT}${String(++shot).padStart(2, "0")}-${name}${MOBILE ? "-phone" : ""}.png`, Buffer.from(await page.screenshot(), "base64"));
const check = (name, ok, detail = "") => {
  results.push({ name, ok, detail });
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
const audio = `(() => { const a = document.getElementById('audioPlayer'); return { src: a.currentSrc, t: a.currentTime, paused: a.paused, d: a.duration, err: a.error && a.error.code }; })()`;

await page.goto(APP);
await sleep(1500);
await page.evaluate(`localStorage.clear(); localStorage.setItem('marrowModeLS', 'app')`);
await page.goto(APP);

// 1. Home: YouTube Music shelves arrive below the local rows
const shelves = await waitFor(`document.querySelectorAll('#onlineRows section:not([hidden])').length >= 5 && document.querySelectorAll('#onlineRows section:not([hidden])').length`);
check("home shows ≥5 YouTube Music rows", !!shelves, `${shelves} rows`);
// The Home shelves (fetched on the device, several pages) can arrive after the genre rows: wait for their cards
const collectionCards = (await waitFor(`document.querySelectorAll('#onlineRows [app-collection-card]').length`, 30000)) || 0;
const titles = await page.evaluate(`[...document.querySelectorAll('#onlineRows section:not([hidden]) h2 span')].map(e => e.textContent).slice(0, 6).join(' | ')`);
check("home row titles", !!titles, titles);
check("home has album/playlist cards", collectionCards > 0, `${collectionCards} cards`);

// 2. Search
await page.evaluate(`(() => { const i = document.querySelector('#searchInput'); i.focus(); i.value = 'Djo End of Beginning'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
const songCount = await waitFor(`(() => { const g = [...document.querySelectorAll('.App__search-group')].find(g => g.querySelector('h3')?.textContent === 'Songs'); const n = g?.querySelectorAll('[app-song-card]').length; return n > 0 && n; })()`);
check("search returns YouTube Music songs", !!songCount, `${songCount} songs`);
const groups = await waitFor(`(() => { const t = [...document.querySelectorAll('.App__search-group > .App__section-header h3')].map(e => e.textContent); return t.length > 2 && t.join(', '); })()`);
check("search groups", groups.includes("Artists") || groups.includes("Albums"), groups);
const sugg = await waitFor(`document.querySelectorAll('.sp-suggest .sp-row').length`);
check("type-ahead suggestions", !!sugg, `${sugg} suggestions`);
await snap("search");

// 3. Play the first YouTube Music song: audio comes from Marrow's backend
await page.evaluate(`[...document.querySelectorAll('.App__search-group')].find(g => g.querySelector('h3')?.textContent === 'Songs').querySelector('[app-song-card]').click()`);
const playing = await waitFor(`(() => { const a = document.getElementById('audioPlayer'); return a.currentTime > 1.5 && !a.paused && { src: a.currentSrc, t: a.currentTime, d: a.duration }; })()`, 45000);
check("YouTube Music song plays (device link, or local Django when the dev server has no proxy)", !!playing && /\/__yt\/gv\/|googlevideo|\/api\/v1\/stream\//.test(playing.src), playing ? `${playing.src} t=${playing.t.toFixed(1)} d=${playing.d.toFixed(0)}` : JSON.stringify(await page.evaluate(audio)));
const source = await page.evaluate(`document.querySelector('#nowSource')?.textContent.trim()`);
check("Now Playing shows no source pill (removed by user decision)", !source, source || "none");

// 4. Seek (Range request → 206)
await page.evaluate(`(() => { const a = document.getElementById('audioPlayer'); a.currentTime = a.duration * 0.6; })()`);
const seeked = await waitFor(`(() => { const a = document.getElementById('audioPlayer'); return a.currentTime > a.duration * 0.55 && !a.paused && a.readyState >= 3 && a.currentTime; })()`, 20000);
check("seeking works", !!seeked, seeked ? `t=${seeked.toFixed(1)}` : "");
await page.evaluate(`(() => { const a = document.getElementById('audioPlayer'); a.currentTime = 5; })()`);

// 5. Lyrics from the backend chain (synced, active line moves). The provider is no longer shown on screen;
//    #lyricsBody[data-provider] keeps it for research checks.
const lyr = await waitFor(`document.querySelectorAll('#lyricsBody .App__lyrics-line').length > 3 && { lines: document.querySelectorAll('#lyricsBody .App__lyrics-line').length, source: 'via ' + (document.querySelector('#lyricsBody').dataset.provider || '?') }`, 30000);
check("lyrics loaded", !!lyr, lyr ? `${lyr.lines} lines ${lyr.source}` : await page.evaluate(`document.querySelector('#lyricsBody').textContent.slice(0, 80)`));
const active = await waitFor(`document.querySelector('#lyricsBody .is-active')?.textContent`, 20000);
check("synced line highlighted", !!active, active || "");

// 6. Radio: Up next filled from YouTube Music `next`
const upnext = await waitFor(`document.querySelectorAll('.ytm-upnext-item').length > 0 && { n: document.querySelectorAll('.ytm-upnext-item').length, label: document.querySelector('.ytm-upnext-head small')?.textContent }`, 20000);
check("radio queue in Up next", !!upnext, upnext ? `${upnext.n} shown, ${upnext.label}` : "");
await snap("playing");

// 7. Forward plays the next radio song
const before = await page.evaluate(`document.getElementById('audioPlayer').currentSrc`);
const expectedNext = await page.evaluate(`document.querySelector('.ytm-upnext-item b')?.textContent`);
await page.evaluate(`document.querySelector('.forwardButton').click()`);
const next = await waitFor(`(() => { const a = document.getElementById('audioPlayer'); return a.currentSrc !== ${JSON.stringify(before)} && a.currentTime > 1 && !a.paused && a.currentSrc; })()`, 45000);
const nowName = await page.evaluate(`document.querySelector('#nowPanelName').textContent`);
check("forward plays the next radio song", !!next && nowName === expectedNext, `${nowName} (expected ${expectedNext})`);

// 8. Album page from the Now Playing link / search
const albumLink = await page.evaluate(`(() => { const b = [...document.querySelectorAll('.ytm-now-links .ytm-link')].pop(); if (!b) return null; b.click(); return b.textContent; })()`);
let albumOk = null;
if (albumLink) albumOk = await waitFor(`document.querySelectorAll('.ytm-view .ytm-track').length > 0 && { title: document.querySelector('.ytm-hero h1').textContent, n: document.querySelectorAll('.ytm-view .ytm-track').length }`, 20000);
check("album/artist page opens from Now Playing", !!albumOk, albumOk ? `${albumOk.title}: ${albumOk.n} tracks` : `link: ${albumLink}`);
await snap("album-or-artist");

// 9. Artist page from search
await page.evaluate(`document.querySelector('#homebutton').click()`);
await page.evaluate(`(() => { const i = document.querySelector('#searchInput'); i.value = 'arijit singh'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
await waitFor(`[...document.querySelectorAll('.App__search-group')].some(g => g.querySelector('h3')?.textContent === 'Artists' && g.querySelector('[app-collection-card]'))`);
await page.evaluate(`[...document.querySelectorAll('.App__search-group')].find(g => g.querySelector('h3')?.textContent === 'Artists').querySelector('[app-collection-card]').click()`);
const artist = await waitFor(`document.querySelector('.ytm-hero--artist h1')?.textContent && { name: document.querySelector('.ytm-hero--artist h1').textContent, shelves: document.querySelectorAll('.ytm-view .ytm-shelf').length }`, 20000);
check("artist page", !!artist && artist.shelves >= 3, artist ? `${artist.name}, ${artist.shelves} shelves` : "");
await snap("artist");

// 10. Album from the artist page → play it as a queue
await page.evaluate(`document.querySelector('.ytm-view [app-collection-card]')?.click()`);
const album = await waitFor(`document.querySelectorAll('.ytm-view .ytm-track').length > 0 && document.querySelector('.ytm-hero h1').textContent`, 20000);
check("album page from artist", !!album, album || "");
await page.evaluate(`document.querySelector('.ytm-view .ytm-play')?.click()`);
const albumPlay = await waitFor(`(() => { const a = document.getElementById('audioPlayer'); return a.currentTime > 1 && !a.paused && document.querySelector('.ytm-upnext-head small')?.textContent; })()`, 45000);
check("album plays as a queue", !!albumPlay, albumPlay || "");
await snap("album-playing");

// 11. Back / forward history
await page.evaluate(`document.querySelector('.App__song-navigation-prev').click()`);
const backTo = await waitFor(`document.querySelector('.ytm-hero--artist h1')?.textContent`, 15000);
check("back arrow returns to the artist", !!backTo, backTo || "");

// 12. Like + playlist + library
await page.evaluate(`document.querySelector('.likeButton').click()`);
await page.evaluate(`document.querySelector('.App__library-title').click()`);
await waitFor(`document.querySelector('.lib-page-new')`);
await page.evaluate(`document.querySelector('.lib-page-new').click()`);
await waitFor(`document.querySelector('.cp-sheet #cpName')`);
await page.evaluate(`(() => { const i = document.querySelector('.cp-sheet #cpName'); i.value = 'Test crypt ' + Date.now() % 1000; i.dispatchEvent(new Event('input', { bubbles: true })); i.form.requestSubmit(); })()`);
const plPage = await waitFor(`document.querySelector('.ytm-kicker')?.textContent === 'Your playlist' && document.querySelector('.ytm-hero h1').textContent`, 15000);
check("create a playlist (server)", !!plPage, plPage || "");
await page.evaluate(`document.querySelector('.ytm-save').click()`);
await waitFor(`document.querySelector('.ytm-picker')`);
await page.evaluate(`[...document.querySelectorAll('.ytm-picker .App__settings-row')].find(b => b.textContent.includes(${JSON.stringify(plPage || "")}))?.click()`);
const plCount = await waitFor(`document.querySelector('.ytm-kicker')?.textContent === 'Your playlist' && document.querySelector('.ytm-hero h1').textContent === ${JSON.stringify(plPage || "")} && document.querySelectorAll('.ytm-view .ytm-track').length`, 10000);
check("save the playing song to it", plCount === 1, `${plCount} songs`);
await page.evaluate(`document.querySelector('.App__library-title').click()`);
// Liked Songs is a card on the library page that opens its own playlist page (browse/playlist-page)
await waitFor(`document.querySelector('.lib-card[data-lib-key="mix:liked"]')`, 10000);
await page.evaluate(`document.querySelector('.lib-card[data-lib-key="mix:liked"]').click()`);
const liked = await waitFor(`document.querySelector('.ytm-hero h1')?.textContent === 'Liked Songs' && document.querySelectorAll('.ytm-view .ytm-track').length`, 10000);
check("liked song in Your Library", liked >= 1, `${liked} liked`);
await snap("library");

// 13. Stats (playback events reach the server after a song change)
await page.evaluate(`document.querySelector('.forwardButton').click()`);
await sleep(2500);
await page.evaluate(`document.querySelector('.App__user').click()`); // Profile page → More → Listening stats (2026-11-29)
await waitFor(`!!document.querySelector('#profileMore')`, 10000);
await page.evaluate(`(async () => { document.querySelector('#featuresProfileRow').click(); await new Promise((r) => setTimeout(r, 400)); document.querySelector('#featuresHub [data-feature="stats"]').click(); })()`); // Profile → All features → Stats
const stats = await waitFor(`document.querySelector('.ytm-tile b') && [...document.querySelectorAll('.ytm-tile b')].map(b => b.textContent).join('/')`, 15000);
check("stats page", !!stats, `minutes/plays/artists = ${stats}`);
await snap("stats");

// 14. Profile page (settings live there; no research things in the UI, user decision 2026-11-29)
await page.evaluate(`document.querySelector('.App__user').click()`);
const profile = await waitFor(`!!document.querySelector('#profileHero #changeAvatar, #profileHero #editProfileButton') && [...document.querySelectorAll('.pf-page > header, .pf-page > section')].map(e => e.id).join(',')`, 10000);
// logged in: no account card (it is the Edit profile page since 2026-12-02); logged out: the Log in form
check("profile page: picture first, then (account,) style, settings", /^profileHero,(accountSection,)?styleSetting,profileSettings/.test(profile || ""), profile || "");
const leak = await page.evaluate(`(document.body.innerText.match(/research|SimpMusic|itag|kbps|InnerTube|SponsorBlock|\\bPERF\\b|§/gi) || []).join(', ')`);
check("no research wording on screen", !leak, leak);
await snap("profile");

// Clean up: the playlists this run created on the server
await page.evaluate(`(async () => { const api = 'http://localhost:8000/api/v1/library/playlists'; const { playlists } = await (await fetch(api)).json();
  for (const p of playlists.filter((p) => p.title.startsWith('Test crypt '))) await fetch(api + '/' + p.id, { method: 'DELETE' }); })()`);

const errors = page.logs.filter((l) => l.startsWith("EXC") || l.startsWith("error"));
check("no uncaught errors", errors.length === 0, errors.slice(0, 3).join(" | "));
writeFileSync(`${OUT}results${MOBILE ? "-phone" : ""}.json`, JSON.stringify({ results, logs: page.logs.slice(-80) }, null, 1));
console.log(`\n${results.filter((r) => r.ok).length}/${results.length} passed`);
page.close();
browser.close();
process.exit(results.every((r) => r.ok) ? 0 : 1);
