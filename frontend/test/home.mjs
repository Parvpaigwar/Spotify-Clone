// Home page + top bar checks (2026-11-28 batch), in both modes, in headless Chrome:
//  - online / personal rows come before Marrow's own rows; the order of the local rows changes between loads
//  - chips All / Music / Podcasts (podcast rows load, an episode plays through <audio>)
//  - quick links (Liked Songs + own playlists) open their playlist pages
//  - bell "What's new" page + the dot (cleared by opening the page)
//  - friends page: logged out message; with two throwaway users: A follows B, B plays a song, A sees it
//  - Browse page (tiles; app: catalog moods & genres, web: curated tiles that search)
//  - "Your style": fixes ride + colours across songs; "Automatic" brings back per-song vibes
// Screenshots: test/out/home/<mode>-<what>-<desktop|phone>.png
// Needs the Angular dev server (APP, default :4294) and Django on :8000 (API).
// Run: APP=http://localhost:4294/ node --experimental-websocket test/home.mjs [web|app]
// The throwaway users (mwtest_a_*, mwtest_b_*) are printed at the end; delete them with
//   backend/venv/bin/python backend/manage.py shell -c "from django.contrib.auth import get_user_model as U; U().objects.filter(username__in=[...]).delete()"
import { mkdirSync, writeFileSync } from "node:fs";
import { launch, openPage, sleep } from "./cdp.mjs";

const APP = process.env.APP || "http://localhost:4294/";
const API = (process.env.API || "http://localhost:8000/api/v1").replace(/\/$/, "");
const OUT = new URL("./out/home/", import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });
const MODES = process.argv.slice(2).length ? process.argv.slice(2) : ["web", "app"];

const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`);
};

// ---------- throwaway users ----------
const stamp = Date.now().toString(36);
const userA = `mwtest_a_${stamp}`;
const userB = `mwtest_b_${stamp}`;
const api = async (method, path, body, token) => {
  const res = await fetch(`${API}/${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Token ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return text ? JSON.parse(text) : null;
};
const signup = async (username) => (await api("POST", "auth/signup", { username, password: "Bones-and-beats-42" })).token;
const tokenA = await signup(userA);
const tokenB = await signup(userB);
console.log(`throwaway users: ${userA}, ${userB}`);

const browser = await launch(Number(process.env.CDP_PORT || 9424));
const desktop = await openPage(browser.port, { width: 1440, height: 900 });
const phone = await openPage(browser.port, { width: 400, height: 850, mobile: true });
let page = desktop;

const waitFor = async (expr, ms = 30000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await page.evaluate(expr).catch(() => null);
    if (v) return v;
    await sleep(300);
  }
  return null;
};
const snap = async (name, p = page) => writeFileSync(`${OUT}${name}.png`, Buffer.from(await p.screenshot(), "base64"));
const js = (s) => JSON.stringify(s);

// Fresh start in a mode (localStorage cleared), optionally logged in
const start = async (mode, token = null, extra = {}) => {
  await page.send("Page.bringToFront"); // background tabs defer media and rendering
  await page.goto(APP);
  await sleep(500);
  await page.evaluate(`localStorage.clear(); localStorage.setItem('marrowModeLS', '${mode}');
    ${token ? `localStorage.setItem('marrowTokenLS', ${js(token)});` : ""}
    ${Object.entries(extra).map(([k, v]) => `localStorage.setItem(${js(k)}, ${js(JSON.stringify(v))});`).join("\n")}`);
  await page.goto(APP);
  await waitFor(`document.querySelector('.mw-local-row')`);
};
const localOrder = () => page.evaluate(`[...document.querySelectorAll('.mw-local-row h2')].map(h => h.textContent.trim()).join(' > ')`);
// Home button: closes an open page (on the home page itself it would reload the page)
const goHome = async () => {
  await page.evaluate(`(() => { const v = document.querySelector('section.ytm-view'); if (v && !v.hidden) document.querySelector('#homebutton').click(); })()`);
  await waitFor(`!!document.querySelector('.likedSongsPlaylist')?.offsetParent`, 10000);
};
const visible = (sel) => `(() => { const e = document.querySelector(${js(sel)}); return !!e && !!e.offsetParent; })()`;

for (const mode of MODES) {
  console.log(`\n== ${mode} mode ==`);
  page = desktop;

  // ---------- order ----------
  // (logged in as a fresh user: the shared local "guest" may carry other tests' preferences, e.g. a full-screen
  // Now Playing that would cover the home page in the screenshots)
  await api("PATCH", "me/preferences", { whatsNewSeenAt: Date.now(), style: null }, tokenA);
  await start(mode, tokenA);
  const onlineCards = await waitFor(`document.querySelectorAll('#onlineRows section:not([hidden]) [data-song-id]').length >= 5`, 45000);
  const order = await page.evaluate(`(() => {
    const online = document.querySelector('#onlineRows section:not([hidden])');
    const local = document.querySelector('.mw-local-row');
    const taste = document.querySelector('#tasteRow');
    return { onlineFirst: !!(online && local && (online.compareDocumentPosition(local) & Node.DOCUMENT_POSITION_FOLLOWING)),
             tasteFirst: !!(taste && (taste.compareDocumentPosition(document.querySelector('#onlineRows')) & Node.DOCUMENT_POSITION_FOLLOWING)) };
  })()`);
  check(`${mode}: online rows come before Marrow's own rows`, onlineCards && order.onlineFirst && order.tasteFirst, JSON.stringify(order));
  const orders = new Set([await localOrder()]);
  for (let i = 0; i < 3 && orders.size < 2; i++) {
    await page.goto(APP);
    await waitFor(`document.querySelector('.mw-local-row')`);
    orders.add(await localOrder());
  }
  check(`${mode}: local rows come in a random order`, orders.size >= 2, [...orders][0]);
  await waitFor(`document.querySelectorAll('#onlineRows section:not([hidden]) [data-song-id]').length >= 5`, 45000);
  await sleep(1500);
  await snap(`${mode}-home-desktop`);

  // ---------- chips ----------
  await page.evaluate(`document.querySelector('[data-chip="music"]').click()`);
  await sleep(300);
  const music = await page.evaluate(`({
    local: [...document.querySelectorAll('.mw-local-row')].every(s => !s.hidden),
    podcasts: document.querySelector('#podcastRows').hidden,
    podcastShelves: [...document.querySelectorAll('[data-row-kind="podcast"]')].filter(s => s.offsetParent).length,
    selected: document.querySelector('.chip--selected')?.textContent.trim() })`);
  check(`${mode}: Music chip shows only music rows`, music.local && music.podcasts && music.podcastShelves === 0 && music.selected === "Music", JSON.stringify(music));

  await page.evaluate(`document.querySelector('[data-chip="podcasts"]').click()`);
  const episodes = await waitFor(`document.querySelectorAll('#podcastRows section:not([hidden]) [app-episode-card]').length`, 45000);
  const pod = await page.evaluate(`({
    localHidden: [...document.querySelectorAll('.mw-local-row')].every(s => s.hidden),
    musicHidden: [...document.querySelectorAll('#onlineRows section, #tasteRow section')].every(s => !s.offsetParent || s.dataset.rowKind === 'podcast'),
    shows: document.querySelectorAll('#podcastRows [app-collection-card]').length })`);
  check(`${mode}: Podcasts chip shows podcast rows only`, episodes > 0 && pod.localHidden && pod.musicHidden, `${episodes} episodes, ${pod.shows} shows`);
  await snap(`${mode}-podcasts-desktop`);
  // play the first episode
  const epId = await page.evaluate(`(() => { const c = document.querySelector('#podcastRows [app-episode-card]'); c.click(); return c.dataset.episodeId; })()`);
  const playing = await waitFor(`(() => { const a = document.querySelector('#audioPlayer'); return a && a.currentTime > 0.1 && !a.paused && a.currentSrc; })()`, 60000);
  check(`${mode}: an episode plays through <audio>`, !!playing && (mode === "web" ? epId.startsWith("pod:") : epId.startsWith("yt:")), `${epId} ${String(playing).slice(0, 70)}`);
  await page.evaluate(`document.querySelector('#audioPlayer').pause()`);
  if (mode === "app") {
    // a show opens as a playlist of episodes
    await waitFor(`!!document.querySelector('#podcastRows [app-collection-card]')`, 30000);
    const opened = await page.evaluate(`(() => { const c = document.querySelector('#podcastRows [app-collection-card]'); if (!c) return false; c.click(); return c.dataset.browseId; })()`);
    const showTracks = opened && (await waitFor(`document.querySelectorAll('.ytm-view [data-song-id], .ytm-view li').length`, 30000));
    check(`app: a podcast show opens with its episodes`, !!showTracks, `${opened} → ${showTracks} rows`);
    await goHome();
  }
  await page.evaluate(`document.querySelector('[data-chip="all"]').click()`);

  // ---------- quick links (Liked Songs + the listener's own playlists since 2026-11-29) ----------
  await page.evaluate(`document.querySelector('.likedSongsPlaylist').click()`);
  const mix = await waitFor(`(() => { const v = document.querySelector('section.ytm-view'); return v && !v.hidden && document.querySelector('[app-playlist-page]') && 'open'; })()`, 10000);
  check(`${mode}: Liked Songs tile opens its page`, !!mix);
  await goHome();
  const keys = await page.evaluate(`[...document.querySelectorAll('.App__quick-link[data-quick]')].map(e => e.dataset.quick)`);
  const allOpen = [];
  for (const key of keys.filter((k) => !['make', 'verify'].includes(k))) {
    await page.evaluate(`document.querySelector('.App__quick-link[data-quick="${key}"]').click()`);
    if (await waitFor(`!!document.querySelector('[app-playlist-page]')`, 5000)) allOpen.push(key);
    await goHome();
  }
  check(`${mode}: every quick link opens its playlist page`, allOpen.length === keys.filter((k) => !['make', 'verify'].includes(k)).length && allOpen.length >= 1, allOpen.join(", "));

  // ---------- browse ----------
  await page.evaluate(`document.querySelector('#searchNavButton').click()`);
  const tiles = await waitFor(`!document.querySelector('[app-browse-page] .App__search-status') && document.querySelectorAll('[app-browse-page] .mw-tile').length`, 30000);
  check(`${mode}: Browse page shows genre / mood tiles`, tiles >= 8, `${tiles} tiles`);
  await snap(`${mode}-browse-desktop`);
  await page.evaluate(`document.querySelector('[app-browse-page] .mw-tile').click()`);
  if (mode === "app") {
    const lists = await waitFor(`document.querySelectorAll('[app-browse-page] [app-collection-card]').length`, 50000);
    check(`app: a tile opens its playlists`, lists > 0, `${lists} cards`);
  } else {
    const found = await waitFor(`!document.querySelector('section.ytm-view:not([hidden])') && document.querySelectorAll('#searchResults [data-song-id]').length`, 30000);
    check(`web: a tile runs a search`, found > 0, `${found} results, box: ${await page.evaluate(`document.querySelector('#searchInput').value`)}`);
  }

  // ---------- friends (logged out) ----------
  await start(mode);
  await page.evaluate(`document.querySelector('#friendsButton').click()`);
  const loggedOut = await waitFor(`document.querySelector('[app-friends-page]')?.innerText.includes('Log in to see friends')`, 10000);
  check(`${mode}: friends page asks to log in`, !!loggedOut);

  // ---------- logged in as A: bell, friends, style ----------
  await api("PATCH", "me/preferences", { whatsNewSeenAt: 0, style: null }, tokenA);
  await start(mode, tokenA, { tasteLS: { artists: { "Arijit Singh": 12, "Diljit Dosanjh": 6 }, genres: {} } });
  const dot = await waitFor(`!!document.querySelector('#whatsNewButton .mw-dot')`, 60000);
  check(`${mode}: bell shows a dot for new releases`, dot);
  await page.evaluate(`document.querySelector('#whatsNewButton').click()`);
  const releases = await waitFor(`document.querySelectorAll('[app-whats-new-page] .mw-release').length`, 40000);
  const dotGone = await waitFor(`!document.querySelector('#whatsNewButton .mw-dot')`, 5000);
  check(`${mode}: What's new lists releases and clears the dot`, releases > 0 && dotGone, `${releases} releases`);
  await sleep(1200);
  await snap(`${mode}-whatsnew-desktop`);
  await page.evaluate(`document.querySelector('[app-whats-new-page] .mw-release').click()`);
  const releaseOpens = await waitFor(
    mode === "app" ? `document.querySelectorAll('.ytm-view [data-song-id], .ytm-view li').length` : `document.querySelectorAll('.mw-release-songs [data-song-id]').length`,
    30000,
  );
  check(`${mode}: a release opens its songs`, releaseOpens > 0, `${releaseOpens}`);
  await sleep(900); // whatsNewSeenAt is sent to the server shortly after
  const seen = await api("GET", "me/preferences", undefined, tokenA);
  check(`${mode}: whatsNewSeenAt saved for the user`, (seen?.preferences?.whatsNewSeenAt || 0) > Date.now() - 120000);

  // friends: A follows B through the page, B plays a song, A sees it
  await page.evaluate(`document.querySelector('#friendsButton').click()`);
  const searchBox = await waitFor(`!!document.querySelector('[app-friends-page] .mw-friends-search')`, 10000);
  if (!searchBox) console.log('friends page:', await page.evaluate(`document.querySelector('section.ytm-view')?.innerText.slice(0, 300)`));
  await page.evaluate(`(() => { const i = document.querySelector('.mw-friends-search'); i.value = ${js(userB)}; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  const found = await waitFor(`!!document.querySelector('.mw-people li[data-user=${js(userB)}] button')`, 10000);
  await page.evaluate(`document.querySelector('.mw-people li[data-user=${js(userB)}] button').click()`);
  const following = await waitFor(`[...document.querySelectorAll('[app-friends-page] .mw-people li')].filter(l => l.dataset.user === ${js(userB)}).length >= 2`, 10000);
  const fol = await api("GET", "social/following", undefined, tokenA);
  check(`${mode}: follow another listener`, found && following && fol.users.some((u) => u.username === userB));
  const song = { videoId: "hoNb6HuNmU0", title: "Tum Hi Ho", artists: [{ name: "Arijit Singh", browseId: null }], album: null, durationS: 262, thumbnails: [], videoType: "MUSIC_VIDEO_TYPE_ATV" };
  await api("POST", "events/playback", { track: song, startedAt: new Date().toISOString(), listenedS: 30, device: "web" }, tokenB);
  await goHome();
  await page.evaluate(`document.querySelector('#friendsButton').click()`);
  const act = await waitFor(`document.querySelector('.mw-activity-row[data-user=${js(userB)}]')?.innerText`, 40000);
  check(`${mode}: friend activity shows what they play`, act && act.includes("Tum Hi Ho"), act && act.replace(/\s+/g, " "));
  await snap(`${mode}-friends-desktop`);

  // ---------- style ----------
  await goHome();
  const playLocal = async (i) => {
    await waitFor(`document.querySelectorAll('.mw-local-row').length === 5`, 15000);
    await page.evaluate(`document.querySelectorAll('.mw-local-row')[${i % 5}].querySelector('[data-song-id]').click()`);
    await sleep(700);
    return page.evaluate(`({ mood: document.body.dataset.mood, vehicle: document.querySelector('#rideCar')?.dataset.vehicle, pill: document.querySelector('#nowVibe')?.textContent.trim() })`);
  };
  const autoMoods = new Set();
  for (let i = 0; i < 5; i++) autoMoods.add((await playLocal(i)).mood);
  check(`${mode}: Automatic: the vibe changes with the song`, autoMoods.size >= 2, [...autoMoods].join(", "));

  await page.evaluate(`document.querySelector('#settingsButton').click()`);
  await page.evaluate(`document.querySelector('#styleMenuRow').click()`);
  const picker = await waitFor(`!!document.querySelector('#styleSetting [data-style="auto"][aria-checked="true"]')`, 10000);
  await page.evaluate(`document.querySelector('#styleSetting [data-vehicle="party"]').click()`);
  await page.evaluate(`document.querySelector('#styleSetting [data-mood="rain"]').click()`);
  await sleep(300);
  await snap(`${mode}-style-desktop`);
  await goHome();
  const fixed = [];
  for (let i = 0; i < 4; i++) fixed.push(await playLocal(i));
  const allFixed = fixed.every((f) => f.mood === "rain" && f.vehicle === "party");
  check(`${mode}: My style stays the same across songs`, picker && allFixed && /Party Van/.test(fixed[0].pill || ""), `${fixed[0].vehicle} / ${fixed[0].mood} — ${fixed[0].pill}`);
  // the pill still cycles, and that becomes the saved style
  await page.evaluate(`document.querySelector('#nowVibe').click()`);
  await sleep(1600);
  const cycled = await page.evaluate(`({ prefs: JSON.parse(localStorage.getItem('marrowPrefsLS')).style, mood: document.body.dataset.mood })`);
  const server = await api("GET", "me/preferences", undefined, tokenA);
  check(`${mode}: the pill cycles and saves the style (also on the server)`, cycled.prefs?.mood === "hellfire" && cycled.mood === "hellfire" && server?.preferences?.style?.mood === "hellfire", JSON.stringify({ ...cycled, server: server?.preferences?.style }));
  // back to Automatic
  await page.evaluate(`document.querySelector('#settingsButton').click()`);
  await page.evaluate(`document.querySelector('#styleMenuRow').click()`);
  await waitFor(`!!document.querySelector('#styleSetting [data-style="auto"]')`, 5000);
  await page.evaluate(`document.querySelector('#styleSetting [data-style="auto"]').click()`);
  await goHome();
  const again = new Set();
  for (let i = 0; i < 5; i++) again.add((await playLocal(i)).mood);
  check(`${mode}: Automatic restores per-song vibes`, again.size >= 2, [...again].join(", "));
  await page.evaluate(`document.querySelector('#audioPlayer').pause()`);

  // no service names on any of the new pages
  const texts = [];
  for (const sel of ["#whatsNewButton", "#friendsButton", "#searchNavButton"]) {
    await page.evaluate(`document.querySelector('${sel}').click()`);
    await sleep(1500);
    texts.push(await page.evaluate(`document.body.innerText`));
  }
  const yt = texts.join("\n").match(/youtube[^\n]{0,30}/gi) || [];
  check(`${mode}: no "YouTube" text on the new pages`, yt.length === 0, yt.slice(0, 2).join(" / "));

  // ---------- phone screenshots ----------
  page = phone;
  await start(mode, tokenA);
  await waitFor(`document.querySelectorAll('#onlineRows section:not([hidden]) [data-song-id]').length >= 5`, 45000);
  await sleep(1200);
  await snap(`${mode}-home-phone`);
  await page.evaluate(`document.querySelector('[data-chip="podcasts"]').click()`);
  await waitFor(`document.querySelectorAll('#podcastRows section:not([hidden]) [app-episode-card]').length`, 30000);
  await sleep(800);
  await snap(`${mode}-podcasts-phone`);
  // on phones the top bar has no room for the bell / friends / browse buttons: the gear menu has them
  const reach = [];
  for (const [label, name, marker] of [["What's new", "whatsnew", "[app-whats-new-page]"], ["Friend activity", "friends", "[app-friends-page]"], ["Browse", "browse", "[app-browse-page]"]]) {
    await page.evaluate(`document.querySelector('#settingsButton').click()`);
    await sleep(300);
    await page.evaluate(`[...document.querySelectorAll('#settingsMenu .App__settings-row')].find(b => b.offsetParent && b.textContent.includes(${js(label)}))?.click()`);
    if (await waitFor(`!!document.querySelector('${marker}')`, 8000)) reach.push(name);
    await sleep(name === "browse" ? 4000 : 2500);
    await snap(`${mode}-${name}-phone`);
  }
  check(`${mode}: phone: What's new, friends and Browse are in the gear menu`, reach.length === 3, reach.join(", "));
  await page.evaluate(`document.querySelector('#settingsButton').click()`);
  await page.evaluate(`document.querySelector('#styleMenuRow').click()`);
  await sleep(1500);
  await snap(`${mode}-style-phone`);
  // unfollow for the next mode (follow is tested again)
  await api("DELETE", `social/following/${userB}`, undefined, tokenA);
}

desktop.close();
phone.close();
browser.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
console.log(`throwaway users to delete: ${userA}, ${userB}`);
process.exit(failed.length ? 1 : 0);
