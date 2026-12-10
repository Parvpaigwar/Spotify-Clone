// Offline downloads (playback/downloads/, 2026-12-05). App mode, real songs through the dev server's /__yt proxy
// (it stands in for the phone's own network). Checks: Download buttons on search rows + progress ring, a refused
// link (403) is resolved again and the download still finishes, the Downloads page (rows, sizes, total), the
// sidebar item + badges, OFFLINE (CDP): a downloaded song plays from a blob: URL, autoplay goes on to the next
// downloaded song, Home shows "You're offline", remove (inline confirm), reload keeps downloads, a queue that was
// waiting resumes after a reload, "Download" on Liked Songs, NO audio request ever reaches Django, and Web mode
// opens the "in the app" sheet without any catalog / server request. Screenshots: test/out/downloads/.
// Run: APP=http://localhost:4305/ API=http://localhost:8045/api/v1 node --experimental-websocket test/downloads.mjs
//      (MOBILE=1 for the phone at 390 px, WIDTH=360 for a narrow phone)
import { mkdirSync, writeFileSync } from "node:fs";
import { launch, openPage, sleep } from "./cdp.mjs";

const APP = process.env.APP || "http://localhost:4305/";
const API = process.env.API || "http://localhost:8045/api/v1";
const API_ORIGIN = new URL(API).origin;
const MOBILE = process.env.MOBILE === "1";
const WIDTH = Number(process.env.WIDTH || (MOBILE ? 390 : 1440));
const OUT = new URL("./out/downloads/", import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });
const tag = MOBILE ? `phone${WIDTH}` : "desktop";

const BLOCK = ["*googleapis.com/youtube*", "*itunes.apple.com*"];
const b = await launch(Number(process.env.CDP_PORT || (MOBILE ? 9512 : 9511)));
const p = await openPage(b.port, MOBILE ? { width: WIDTH, height: 844, mobile: true, block: BLOCK } : { width: WIDTH, height: 900, block: BLOCK });
let pass = 0, fail = 0;
const check = (name, ok, extra = "") => { ok ? pass++ : fail++; console.log(`${ok ? "PASS" : "FAIL"} ${name}${extra ? "  " + extra : ""}`); };
const js = (code) => p.evaluate(`(() => { ${code} })()`);
const waitFor = async (expr, ms = 30000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = await p.evaluate(expr).catch(() => null); if (v) return v; await sleep(250); }
  return null;
};
const shot = async (name) => writeFileSync(`${OUT}${tag}-${name}.png`, Buffer.from(await p.screenshot(), "base64"));
const hscroll = () => p.evaluate(`document.scrollingElement.scrollWidth > innerWidth + 1`);

// every request the page makes (to prove what does NOT happen)
const requests = [];
p.on((m) => { if (m.method === "Network.requestWillBeSent") requests.push(m.params.request.url); });
const djangoAudio = () => requests.filter((u) => u.startsWith(API_ORIGIN) && /\/stream|googlevideo|videoplayback/.test(u));

const AUDIO = `(() => { const a = document.getElementById('audioPlayer'); const h = JSON.parse(localStorage.getItem('playSongDataLS') || '[]');
  return { id: String(h[h.length - 1]), src: (a.currentSrc || a.src || '').slice(0, 60), t: +a.currentTime.toFixed(1), d: +(a.duration || 0).toFixed(0), paused: a.paused, err: a.error && a.error.code }; })()`;
const DL = `window.__marrowDownloads`;
const seekEnd = async () => {
  await waitFor(`(() => { const a = document.getElementById('audioPlayer'); return Number.isFinite(a.duration) && a.duration > 3; })()`, 15000);
  await js(`const a = document.getElementById('audioPlayer'); if (Number.isFinite(a.duration)) a.currentTime = Math.max(0, a.duration - 2);`);
};

// ---------- start: App mode, empty device ----------
await p.goto(APP);
await js(`localStorage.clear(); localStorage.setItem('marrowModeLS', 'app'); indexedDB.deleteDatabase('marrowDownloads');`);
await p.goto(APP);
await waitFor(`!!${DL} && ${DL}.ready() && document.querySelector('#searchInput')`, 30000);
check("downloads service ready in App mode", await p.evaluate(`${DL}.available === true && ${DL}.count() === 0`));
check("sidebar / drawer has the pinned Downloads item", await p.evaluate(`!!document.querySelector('[data-lib-key="downloads:all"]')`));

// ---------- search → Download from the result rows' ⋮ menu (the row's own button is "Save to playlist" since 2026-12-10) ----------
const INPUT = MOBILE ? "#searchPageInput" : "#searchInput";
await js(`const i = document.querySelector('#searchInput'); i.focus(); i.click();`);
await sleep(500);
await js(`const i = document.querySelector('${INPUT}'); i.focus(); i.select();`);
await p.send("Input.insertText", { text: "arijit singh" });
await sleep(300);
await js(`document.querySelector('${INPUT}').closest('form').requestSubmit();`);
const rows = await waitFor(`document.querySelectorAll('#searchResults .sp-songs .cardMore').length >= 4 && document.querySelectorAll('#searchResults .sp-songs .cardMore').length`, 40000);
check("search result rows have a ⋮ menu (Download inside)", rows >= 4, `${rows}`);

// a refused link on the first range request of the FIRST download: must be resolved again (next client) and finish
await p.send("Fetch.enable", { patterns: [{ urlPattern: "*__yt/gv/*", requestStage: "Request" }] });
let refused = 0;
p.on(async (m) => {
  if (m.method !== "Fetch.requestPaused") return;
  const { requestId, request } = m.params;
  if (refused === 0 && /range|Range/.test(JSON.stringify(request.headers)) && !request.url.includes("&__seen")) {
    refused++;
    await p.send("Fetch.fulfillRequest", { requestId, responseCode: 403, responseHeaders: [{ name: "Content-Type", value: "text/plain" }], body: Buffer.from("refused").toString("base64") }).catch(() => {});
  } else await p.send("Fetch.continueRequest", { requestId }).catch(() => {});
});

const ids = await p.evaluate(`[...document.querySelectorAll('#searchResults .sp-songs [data-song-id^="yt:"]')].filter((c) => c.querySelector('.cardMore')).slice(0, 3).map((c) => c.dataset.songId)`);
for (const id of ids) {
  await js(`document.querySelector('#searchResults .sp-songs [data-song-id="${id}"] .cardMore').click()`);
  await sleep(250);
  await js(`document.querySelector('.pl-menu.m-menu .dl-menuitem').click()`);
  await sleep(150);
}
const ringSeen = await waitFor(`(() => { const st = ${JSON.stringify(ids)}.map((id) => ${DL}.state(id)?.status || 'none').join(','); return /downloading/.test(st) && st; })()`, 20000);
check("downloading from the ⋮ menu (2 at a time, 3rd queued)", !!ringSeen, ringSeen || "");
const activeNow = await p.evaluate(`${DL}.queue().filter((s) => ${DL}.state(s.id)?.status === 'downloading').length`);
check("at most 2 downloads at a time", activeNow <= 2, `${activeNow}`);
check("queue is persisted (marrowDlQueueLS)", await p.evaluate(`(JSON.parse(localStorage.getItem('marrowDlQueueLS') || '[]')).length >= 1`));
await shot("1-search-progress");
const all3 = await waitFor(`${DL}.count() >= 3`, 120000);
check("3 songs downloaded", !!all3, `count=${await p.evaluate(`${DL}.count()`)} failed=${await p.evaluate(`JSON.stringify(${DL}.failedSongs())`)}`);
check("a refused link (403) was resolved again and the download finished", refused === 1 && !!all3, `refused=${refused}`);
await p.send("Fetch.disable");
check("downloaded rows show the badge on the cover", await p.evaluate(`document.querySelectorAll('#searchResults .sp-songs .cardDlBadge').length >= 3`));
const metas = await p.evaluate(`${DL}.items().map((m) => ({ id: m.id, size: m.size, mime: m.mime, itag: m.itag, cover: m.coverSize }))`);
check("stored as audio files of real size (AAC/m4a first)", metas.every((m) => m.size > 500000 && /^audio\//.test(m.mime)), JSON.stringify(metas));
const refused429 = p.logs.some((l) => l.includes("cover not stored: cover 429"));
check("small covers stored for offline (or the image host said 429: backfilled later)", metas.filter((m) => m.cover > 0).length >= 1 || refused429, metas.map((m) => m.cover).join(",") + (refused429 ? " (429 seen)" : ""));
check("queue empty after finishing", await p.evaluate(`!localStorage.getItem('marrowDlQueueLS')`));
await shot("2-search-done");

// close the search page and open Downloads from the sidebar / drawer
await js(`history.back()`);
await sleep(600);
if (MOBILE) { await js(`document.querySelector('.m-lib-open')?.click()`); await sleep(600); await shot("3-drawer"); }
await js(`document.querySelector('[data-lib-key="downloads:all"]').click()`);
const page = await waitFor(`document.querySelector('.ytm-view[data-view="downloads"] .dl-tracks') && document.querySelectorAll('.dl-track').length`, 10000);
check("Downloads page lists the songs", page === 3, `${page}`);
const sizes = await p.evaluate(`[...document.querySelectorAll('.dl-track')].map((r) => (r.querySelector('${MOBILE ? ".dl-size-inline" : ".dl-size"}')?.textContent || '').trim())`);
check("size per song", sizes.every((s) => /\d+(\.\d)? MB/.test(s)), sizes.join(" | "));
const stats = await p.evaluate(`document.querySelector('.dl-stats')?.textContent.replace(/\\s+/g, ' ').trim()`);
check("total + space left in the header", /3 songs/.test(stats) && /MB/.test(stats) && /free/.test(stats), stats);
check("no horizontal scroll on the Downloads page", !(await hscroll()));
await shot("4-downloads-page");

// ---------- offline ----------
await p.send("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
await waitFor(`navigator.onLine === false`, 5000);
check("offline note on the Downloads page", !!(await waitFor(`!!document.querySelector('.dl-note--offline')`, 5000)));
const before = requests.length;
await js(`document.querySelectorAll('.dl-track')[0].click()`);
const playing = await waitFor(`(() => { const s = ${AUDIO}; return s.src.startsWith('blob:') && !s.paused && s.t > 1 && s; })()`, 20000);
check("offline: a downloaded song plays from a blob: URL", !!playing, JSON.stringify(playing || (await p.evaluate(AUDIO))));
await shot("5-offline-playing");
const blobRange = await p.evaluate(`(async () => { const a = document.getElementById('audioPlayer'); const r = await fetch(a.currentSrc, { headers: { Range: 'bytes=0-1023' } }); const n = (await r.arrayBuffer()).byteLength; return r.status + ':' + n; })()`);
check("the visualizer can read a stored song (ranged blob: fetch, offline)", /^(206:1024|200:\d{6,})$/.test(blobRange), blobRange);
const first = playing?.id;
await seekEnd();
const next = await waitFor(`(() => { const s = ${AUDIO}; return s.id !== ${JSON.stringify(first)} && s.src.startsWith('blob:') && !s.paused && s.t > 0.5 && s; })()`, 25000);
check("offline: autoplay goes on to the next downloaded song", !!next, JSON.stringify(next || (await p.evaluate(AUDIO))));
// past the end of the Downloads queue: the next downloaded song still comes (nextOffline), never a song that isn't
await seekEnd();
const third = await waitFor(`(() => { const s = ${AUDIO}; return s.id !== ${JSON.stringify(next?.id)} && s.src.startsWith('blob:') && !s.paused && s; })()`, 25000);
check("offline: and the one after that", !!third, JSON.stringify(third || (await p.evaluate(AUDIO))));
await seekEnd();
const wrap = await waitFor(`(() => { const s = ${AUDIO}; return s.id !== ${JSON.stringify(third?.id)} && s.src.startsWith('blob:') && !s.paused && s; })()`, 25000);
const wrapDownloaded = wrap && (await p.evaluate(`${DL}.isDownloaded(${JSON.stringify(wrap.id)})`));
check("offline: at the end of the list it keeps to downloaded songs", !!wrapDownloaded, JSON.stringify(wrap));
const offlineAudioRequests = requests.slice(before).filter((u) => /__yt\/gv|googlevideo|\/stream/.test(u));
check("offline playback made no audio request", offlineAudioRequests.length === 0, offlineAudioRequests.slice(0, 3).join(" "));
// Home shows the offline banner
await js(`document.querySelector('.App__logo, .App__logo-mark, [aria-label="Home"]')?.closest('a,button')?.click()`);
await sleep(300);
if (await p.evaluate(`!!document.querySelector('.ytm-view[data-view="downloads"]')`)) await js(`history.back()`);
const banner = await waitFor(`!!document.querySelector('.dl-offline #offlineDownloads')`, 6000);
check("Home: You're offline + Downloads", !!banner);
await shot("6-home-offline");
await js(`document.querySelector('#offlineDownloads').click()`);
check("the banner opens Downloads", !!(await waitFor(`!!document.querySelector('.ytm-view[data-view="downloads"]')`, 5000)));
await p.send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
await waitFor(`navigator.onLine === true`, 5000);

// ---------- remove (inline confirm) ----------
await js(`document.querySelector('.ytm-view[data-view="downloads"] .dl-track:last-child .dl-remove').click()`);
await sleep(200);
check("remove asks inline first", await p.evaluate(`!!document.querySelector('.dl-remove-yes')`));
await shot("7-remove-confirm");
await js(`document.querySelector('.dl-remove-yes').click()`);
check("remove works", !!(await waitFor(`${DL}.count() === 2 && document.querySelectorAll('.dl-track').length === 2`, 5000)));

// ---------- reload keeps downloads; a waiting queue resumes after a reload ----------
const extra = await p.evaluate(`(() => { const s = JSON.parse(localStorage.getItem('songsLS') || '[]').find((x) => x.videoId && !${DL}.isDownloaded(x)); return s ? { id: s.id, name: s.songName, singer: s.songSinger, image: s.songImage, song: '', videoId: s.videoId } : null; })()`);
check("found a song to queue", !!extra, JSON.stringify(extra));
// queue it while "offline" so it can't finish before the reload
await p.send("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
await waitFor(`navigator.onLine === false`, 5000);
await js(`${DL}.download(${JSON.stringify(extra)})`);
await sleep(300);
check("queued while offline (waits)", await p.evaluate(`${DL}.state(${JSON.stringify(extra?.id)})?.status === 'queued' && JSON.parse(localStorage.getItem('marrowDlQueueLS') || '[]').length === 1`));
await p.send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
await p.goto(APP); // reload before it could start
await waitFor(`!!${DL} && ${DL}.ready()`, 20000);
check("reload keeps the downloads", await p.evaluate(`${DL}.count() >= 2`), `${await p.evaluate(`${DL}.count()`)}`);
const resumed = await waitFor(`${DL}.isDownloaded(${JSON.stringify(extra?.id)})`, 90000);
check("the queue resumes after a reload", !!resumed);

// ---------- "Download" on Liked Songs ----------
const toLike = await p.evaluate(`(() => JSON.parse(localStorage.getItem('songsLS') || '[]').filter((x) => x.videoId && !${DL}.isDownloaded(x)).slice(0, 1).map((s) => s.id))()`);
await js(`localStorage.setItem('likedsongDataLS', JSON.stringify(${JSON.stringify([...metas.slice(0, 1).map((m) => m.id), ...toLike])}))`);
await p.goto(APP);
await waitFor(`!!${DL} && ${DL}.ready()`, 20000);
await js(`document.querySelector('[data-lib-key="mix:liked"]').click()`);
const pill = await waitFor(`document.querySelector('.ytm-view[data-view="mix"] [app-download-all]')?.dataset.dlAll`, 15000);
check("Liked Songs has a Download pill", !!pill, pill || "");
await js(`document.querySelector('.ytm-view[data-view="mix"] [app-download-all]').click()`);
const allDone = await waitFor(`document.querySelector('.ytm-view[data-view="mix"] [app-download-all]')?.dataset.dlAll === 'done'`, 120000);
check("Download all on a playlist page finishes (Downloaded)", !!allDone, await p.evaluate(`document.querySelector('[app-download-all]')?.textContent.trim()`));
const badges = await p.evaluate(`document.querySelectorAll('.ytm-view[data-view="mix"] .dl-badge').length`);
check("downloaded badge on the playlist's rows", badges >= 1, `${badges}`);
await shot("8-liked-downloaded");
// track-list ⋮ menu: Remove download
await js(`document.querySelector('.ytm-view[data-view="mix"] .pl-more').click()`);
await sleep(200);
const item = await p.evaluate(`document.querySelector('.pl-menu .dl-menuitem')?.textContent.trim()`);
check("song ⋮ menu has the download item", /Remove download|Download/.test(item || ""), item || "");
await js(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`);

// ---------- Now Playing: the download button next to + / like ----------
await js(`document.querySelector('.ytm-view[data-view="mix"] .ytm-track').click()`);
await waitFor(`(() => { const s = ${AUDIO}; return !s.paused && s.t > 0.5; })()`, 30000);
const npBtn = await p.evaluate(`[...document.querySelectorAll('[app-download-button].App__song-dl, [app-download-button].App__np-dl')].map((b) => b.dataset.dl).join(',')`);
check("Now Playing has the download button (downloaded = check)", /done/.test(npBtn), npBtn);
check("a downloaded song plays from the device even online", (await p.evaluate(AUDIO)).src.startsWith("blob:"));
if (MOBILE) {
  await js(`document.querySelector('.function .music').click()`);
  await waitFor(`document.getElementById('youtubeBox').classList.contains('is-expanded')`, 5000);
  await sleep(900);
  check("phone page: the download button next to + / like", await p.evaluate(`(() => { const b = document.querySelector('.App__np-title [app-download-button]'); const r = b?.getBoundingClientRect(); return !!r && r.width > 20 && b.dataset.dl === 'done'; })()`));
  await shot("9-now-playing-sheet");
  await js(`history.back()`);
  await sleep(500);
} else {
  await js(`document.querySelector('.App__now-size[data-size="full"]')?.click()`);
  await sleep(900);
  await shot("9-song-page");
  await js(`document.querySelector('.App__now-size[data-size="half"]')?.click()`);
}

// ---------- settings ----------
await js(`window.__marrowDownloads.open()`);
await waitFor(`!!document.querySelector('.dl-wifi')`, 5000);
await js(`document.querySelector('.dl-wifi').click()`);
check("Wi-Fi only switch saves", await p.evaluate(`localStorage.getItem('marrowDlWifiLS') === 'true' && document.querySelector('.dl-wifi').getAttribute('aria-checked') === 'true'`));
await js(`document.querySelector('.dl-wifi').click()`);
await js(`document.querySelector('.App__main-view')?.scrollTo({ top: 99999 })`);
await sleep(300);
await shot("10-downloads-settings");

// ---------- Marrow's own songs (numeric id, a file on Cloudinary / public/songs) ----------
const own = await p.evaluate(`(() => { const s = JSON.parse(localStorage.getItem('songsLS') || '[]').find((x) => String(x.id) === '1'); return s && { id: s.id, audio: s.songAudio }; })()`);
check("startup library has song 1", !!own?.audio, JSON.stringify(own));
check("own songs are downloadable, iTunes previews are not", await p.evaluate(`${DL}.canDownload(JSON.parse(localStorage.getItem('songsLS')).find((x) => String(x.id) === '1')) && !${DL}.canDownload({ id: 'itunes:123', name: 'x', singer: 'y', image: '', song: 'https://audio-ssl.itunes.apple.com/x.m4a' })`));
// the real button: play song 1 (from Liked Songs), then the Now Playing download button
await js(`localStorage.setItem('likedsongDataLS', JSON.stringify([1]))`);
await p.goto(APP);
await waitFor(`!!${DL} && ${DL}.ready()`, 20000);
if (MOBILE) { await js(`document.querySelector('.m-lib-open')?.click()`); await sleep(500); }
await js(`document.querySelector('[data-lib-key="mix:liked"]').click()`);
await waitFor(`!!document.querySelector('.ytm-view[data-view="mix"] .ytm-track[data-song-id="1"]')`, 15000);
await js(`document.querySelector('.ytm-view[data-view="mix"] .ytm-track[data-song-id="1"]').click()`);
await waitFor(`(() => { const s = ${AUDIO}; return s.id === '1' && !s.paused && s.t > 0.3; })()`, 20000);
const BTN = `document.querySelector('${MOBILE ? "[app-download-button].App__np-dl" : "[app-download-button].App__song-dl"}')`;
const ownBtn = await p.evaluate(`(() => { const b = ${BTN}; return b && !b.classList.contains('is-na') && b.dataset.dl; })()`);
check("Now Playing shows the download button for an own song", ownBtn === "none", String(ownBtn));
check("the Liked Songs Download pill counts the own song", await p.evaluate(`!!document.querySelector('.ytm-view[data-view="mix"] [app-download-all]')`));
await js(`${BTN}.click()`);
const ownDone = await waitFor(`${DL}.isDownloaded(1)`, 60000);
const ownMeta = await p.evaluate(`JSON.stringify(${DL}.items().find((m) => m.id === 'own:1') || null)`);
check("own song downloaded (own:1, mp3 file)", !!ownDone && /"mime":"audio\/mpeg"/.test(ownMeta) && JSON.parse(ownMeta).size > 300000, ownMeta.slice(0, 220));
check("the own song's file came from the CDN / own files, not Django", requests.some((u) => u === own.audio || u.startsWith(own.audio.split('?')[0])) && !requests.some((u) => u.startsWith(API_ORIGIN) && /\.mp3/.test(u)));
await js(`window.__marrowDownloads.open()`);
const ownRow = await waitFor(`!!document.querySelector('.dl-track[data-song-id="own:1"]')`, 8000);
check("own song on the Downloads page", !!ownRow);
await p.send("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
await waitFor(`navigator.onLine === false`, 5000);
await js(`document.querySelector('.dl-track[data-song-id="own:1"]').click()`);
const ownPlay = await waitFor(`(() => { const s = ${AUDIO}; return s.id === '1' && s.src.startsWith('blob:') && !s.paused && s.t > 1 && s; })()`, 20000);
check("offline: the own song plays from blob: under its own id (1)", !!ownPlay, JSON.stringify(ownPlay || (await p.evaluate(AUDIO))));
check("its row shows as playing", await p.evaluate(`!!document.querySelector('.dl-track.is-current[data-song-id="own:1"]')`));
await shot("10b-own-song-offline");
await p.send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
await waitFor(`navigator.onLine === true`, 5000);

check("no audio request ever went to Django", djangoAudio().length === 0, djangoAudio().slice(0, 3).join(" "));
check("downloads came through the local proxy (this device)", requests.some((u) => u.includes("/__yt/gv/")));

// ---------- Web mode: the "in the app" sheet, nothing fetched ----------
const w = await openPage(b.port, MOBILE ? { width: WIDTH, height: 844, mobile: true, block: BLOCK } : { width: WIDTH, height: 900, block: BLOCK });
const wreq = [];
w.on((m) => { if (m.method === "Network.requestWillBeSent") wreq.push(m.params.request.url); });
await w.goto(APP);
await w.evaluate(`localStorage.setItem('marrowModeLS', 'web')`);
await w.goto(APP);
const wWait = async (expr, ms = 20000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await w.evaluate(expr).catch(() => null); if (v) return v; await sleep(250); } return null; };
await wWait(`!!window.__marrowDownloads && document.querySelector('[data-lib-key="downloads:all"]')`);
check("web: the Downloads item is there too (one UI)", await w.evaluate(`window.__marrowDownloads.available === false && !!document.querySelector('[data-lib-key="downloads:all"]')`));
await w.evaluate(`document.querySelector('[data-lib-key="downloads:all"]').click()`);
check("web: the Downloads page explains the app", !!(await wWait(`!!document.querySelector('.dl-app-pitch .dl-apk[href="/download/marrow.apk"]')`, 5000)));
writeFileSync(`${OUT}${tag}-11-web-page.png`, Buffer.from(await w.screenshot(), "base64"));
// a real Download button: Liked Songs → a song's ⋮ menu → Download (the "Download" pill is checked below)
if (MOBILE) { await w.evaluate(`document.querySelector('.m-lib-open')?.click()`); await sleep(500); }
await w.evaluate(`document.querySelector('[data-lib-key="mix:liked"]').click()`);
await wWait(`!!document.querySelector('.ytm-view[data-view="mix"] .pl-more')`, 15000);
check("web: the Download pill is on playlist pages too", await w.evaluate(`!!document.querySelector('.ytm-view[data-view="mix"] [app-download-all]')`));
const wBefore = wreq.length;
await w.evaluate(`document.querySelector('.ytm-view[data-view="mix"] .pl-more').click()`);
await sleep(200);
await w.evaluate(`document.querySelector('.pl-menu .dl-menuitem').click()`);
const sheet = await wWait(`!!document.querySelector('.dl-sheet')`, 3000);
check("web: Download opens 'Downloads live in the Marrow app'", !!sheet && /Marrow app/.test(await w.evaluate(`document.querySelector('.dl-sheet h2')?.textContent || ''`)));
await sleep(800);
writeFileSync(`${OUT}${tag}-12-web-sheet.png`, Buffer.from(await w.screenshot(), "base64"));
const wAfter = wreq.slice(wBefore).filter((u) => /googlevideo|__yt|\/stream|youtubei|8045/.test(u));
check("web: the sheet made no catalog / server request", wAfter.length === 0, wAfter.slice(0, 3).join(" "));
await w.evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`);
check("web: Escape closes the sheet", !!(await wWait(`!document.querySelector('.dl-sheet')`, 3000)));
check("web: no IndexedDB downloads opened", await w.evaluate(`window.__marrowDownloads.count() === 0`));
w.close();

const dlLogs = p.logs.filter((l) => l.includes('[downloads]'));
if (dlLogs.length) console.log("downloads log:\n" + dlLogs.slice(-8).map((l) => l.slice(0, 200)).join("\n"));
const errs = p.logs.filter((l) => /EXC|error/i.test(l) && !/NG0913|favicon|ERR_INTERNET_DISCONNECTED|Failed to load resource|net::/.test(l));
if (errs.length) console.log("console errors:\n" + errs.slice(-10).map((l) => l.slice(0, 300)).join("\n"));
console.log(`\n${pass} passed, ${fail} failed (${tag})`);
b.close();
process.exit(fail ? 1 : 0);
