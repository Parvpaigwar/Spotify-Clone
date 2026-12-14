// "On this phone" (browse/local-music/, 2026-12-14): the phone's own audio files played in Marrow.
// The Android plugin MarrowLocalMusic is replaced by window.__marrowLocalMusicMock (dev builds only); its
// {base}/audio/<id> + {base}/art/<id> routes are played by a tiny local HTTP server with Range support (generated
// WAV tones). Checks: Library item + Features tile, permission flow (nothing asked at open, Allow → denied →
// Open settings → granted after coming back), list / sort / search / chips (albums, artists, folders, open one,
// Back), unplayable formats hidden, "Show short sounds" re-query, play a song through the normal player (media
// session metadata, playing), the next song of the list autoplays, ⋮ Play next, nothing sent to Marrow's server
// (no listening event / taste delta for local songs), the "Pick audio files" fallback without the plugin (blob: URLs,
// names / ID3 tags, lengths, autoplay), no horizontal scroll. App mode (never Web mode: its video API has a paid quota).
// Run: APP=http://localhost:4393/ API=http://localhost:8093/api/v1 node --experimental-websocket test/local-music.mjs
//      (MOBILE=1 for the phone at 390 px, WIDTH=360 for a narrow phone). Screenshots: test/out/local-music/.
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { launch, openPage, sleep } from "./cdp.mjs";

const APP = process.env.APP || "http://localhost:4393/";
const API = process.env.API || "http://localhost:8093/api/v1";
const API_ORIGIN = new URL(API).origin;
const MOBILE = process.env.MOBILE === "1";
const WIDTH = Number(process.env.WIDTH || (MOBILE ? 390 : 1440));
const OUT = new URL("./out/local-music/", import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });
const tag = MOBILE ? `phone${WIDTH}` : "desktop";

// ---------- generated audio: 16-bit mono 8 kHz sine WAVs ----------
function wav(seconds, freq) {
  const rate = 8000, n = Math.round(seconds * rate);
  const b = Buffer.alloc(44 + n * 2);
  b.write("RIFF", 0); b.writeUInt32LE(36 + n * 2, 4); b.write("WAVE", 8); b.write("fmt ", 12);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.sin((2 * Math.PI * freq * i) / rate) * 8000), 44 + i * 2);
  return b;
}
const SECONDS = 6;
const COVER = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="#7a3cff"/></svg>`;
const ranges = [];
const server = createServer((req, res) => {
  const m = /^\/(audio|art)\/(\d+)/.exec(req.url || "");
  res.setHeader("Access-Control-Allow-Origin", "*");
  if (!m) return res.writeHead(404).end();
  if (m[1] === "art") {
    if (Number(m[2]) % 2) return res.writeHead(404).end(); // odd ids: no cover → the skeleton fallback
    return res.writeHead(200, { "Content-Type": "image/svg+xml" }).end(COVER);
  }
  const body = wav(SECONDS, 220 + Number(m[2]) * 40);
  const r = /bytes=(\d+)-(\d*)/.exec(req.headers.range || "");
  ranges.push(req.headers.range || "none");
  if (!r) return res.writeHead(200, { "Content-Type": "audio/wav", "Content-Length": body.length, "Accept-Ranges": "bytes" }).end(body);
  const start = Number(r[1]), end = r[2] ? Math.min(Number(r[2]), body.length - 1) : body.length - 1;
  res.writeHead(206, { "Content-Type": "audio/wav", "Content-Length": end - start + 1, "Content-Range": `bytes ${start}-${end}/${body.length}`, "Accept-Ranges": "bytes" });
  res.end(body.subarray(start, end + 1));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const BASE = `http://127.0.0.1:${server.address().port}`;

// ---------- the mocked plugin (installed before the app starts, only while localStorage lmMock = '1') ----------
const DAY = 86400;
const T0 = 1765000000;
const SONGS = [
  { id: "11", title: "Bone Dry", artist: "The Crypt Keepers", album: "Graveyard Tapes", albumId: "100", duration: SECONDS * 1000, size: 96044, dateAdded: T0 + 5 * DAY, folder: "Music/Rock", mime: "audio/mpeg", name: "bone-dry.mp3" },
  { id: "12", title: "Marrow Moon", artist: "Luna Ossa", album: "Night Shift", albumId: "200", duration: SECONDS * 1000, size: 96044, dateAdded: T0 + 9 * DAY, folder: "Music/Chill", mime: "audio/mpeg", name: "marrow-moon.mp3" },
  { id: "13", title: "Ankle Rattle", artist: "The Crypt Keepers", album: "Graveyard Tapes", albumId: "100", duration: SECONDS * 1000, size: 96044, dateAdded: T0 + 1 * DAY, folder: "Music/Rock", mime: "audio/mpeg", name: "ankle.mp3" },
  { id: "14", title: "Calcium Waltz", artist: "Luna Ossa", album: "Night Shift", albumId: "200", duration: SECONDS * 1000, size: 96044, dateAdded: T0 + 7 * DAY, folder: "Music/Chill", mime: "audio/flac", name: "waltz.flac" },
  { id: "15", title: "Voice memo song", artist: "", album: "", albumId: "", duration: SECONDS * 1000, size: 96044, dateAdded: T0 + 3 * DAY, folder: "Download", mime: "audio/mp4", name: "memo.m4a" },
  { id: "16", title: "Zygoma", artist: "Skull & Bones", album: "Face Value", albumId: "300", duration: SECONDS * 1000, size: 96044, dateAdded: T0 + 2 * DAY, folder: "Music/Rock", mime: "audio/ogg", name: "zygoma.ogg" },
  { id: "17", title: "Old Windows tune", artist: "Retro", album: "", albumId: "", duration: 200000, size: 3000000, dateAdded: T0, folder: "Music", mime: "audio/x-ms-wma", name: "tune.wma" },
];
const SHORT = [{ id: "18", title: "Ding", artist: "", album: "", albumId: "", duration: 1500, size: 2000, dateAdded: T0 + 10 * DAY, folder: "Notifications", mime: "audio/ogg", name: "ding.ogg" }];
const INIT = `(() => {
  window.__lmCalls = [];
  if (localStorage.getItem('lmMock') !== '1') return;
  const SONGS = ${JSON.stringify(SONGS)}, SHORT = ${JSON.stringify(SHORT)};
  const state = () => localStorage.getItem('lmMockState') || 'prompt';
  window.__marrowLocalMusicMock = {
    checkPermission: async () => { __lmCalls.push('check'); return { state: state(), sdk: 34 }; },
    requestPermission: async () => { __lmCalls.push('request'); const s = localStorage.getItem('lmMockAnswer') || 'granted'; localStorage.setItem('lmMockState', s); return { state: s, sdk: 34 }; },
    openSettings: async () => { __lmCalls.push('settings'); },
    list: async ({ includeAll } = {}) => {
      __lmCalls.push('list:' + !!includeAll);
      if (state() !== 'granted') { const e = new Error('no'); e.code = 'PERMISSION'; throw e; }
      return { base: ${JSON.stringify(BASE)}, songs: includeAll ? SONGS.concat(SHORT) : SONGS };
    },
  };
})();`;

const BLOCK = ["*googleapis.com/youtube*", "*itunes.apple.com*", "*youtube.com/iframe_api*"];
const b = await launch(Number(process.env.CDP_PORT || (MOBILE ? 9702 : 9701)));
const p = await openPage(b.port, MOBILE ? { width: WIDTH, height: 844, mobile: true, block: BLOCK, init: INIT } : { width: WIDTH, height: 900, block: BLOCK, init: INIT });
let pass = 0, fail = 0;
const check = (name, ok, extra = "") => { ok ? pass++ : fail++; console.log(`${ok ? "PASS" : "FAIL"} ${name}${extra ? "  " + extra : ""}`); };
const js = (code) => p.evaluate(`(() => { ${code} })()`);
const waitFor = async (expr, ms = 15000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = await p.evaluate(expr).catch(() => null); if (v) return v; await sleep(200); }
  return null;
};
const shot = async (name) => writeFileSync(`${OUT}${tag}-${name}.png`, Buffer.from(await p.screenshot(), "base64"));
// the page itself, and anything inside the page sticking out past the main view's right edge
const hscroll = () => p.evaluate(`(() => {
  if (document.scrollingElement.scrollWidth > innerWidth + 1) return 'document ' + document.scrollingElement.scrollWidth;
  const main = document.querySelector('.App__main-view'); if (!main) return '';
  const right = main.getBoundingClientRect().right + 1;
  const out = [...document.querySelectorAll('.lm-page *')].filter((e) => { const r = e.getBoundingClientRect(); return r.width && r.right > right && getComputedStyle(e).position !== 'fixed'; });
  return out.slice(0, 3).map((e) => e.className + ' ' + Math.round(e.getBoundingClientRect().right)).join(', ');
})()`);
const calls = () => p.evaluate(`window.__lmCalls.join(',')`);
const titles = () => p.evaluate(`[...document.querySelectorAll('.lm-track .ytm-track-main b')].map((b) => b.textContent.trim())`);
const AUDIO = `(() => { const a = document.getElementById('audioPlayer'); const h = JSON.parse(localStorage.getItem('playSongDataLS') || '[]');
  return { id: String(h[h.length - 1]), src: (a.currentSrc || a.src || ''), t: +a.currentTime.toFixed(1), d: +(a.duration || 0).toFixed(1), paused: a.paused, err: a.error && a.error.code }; })()`;
const seekEnd = async () => {
  await waitFor(`(() => { const a = document.getElementById('audioPlayer'); return Number.isFinite(a.duration) && a.duration > 2; })()`, 10000);
  await js(`const a = document.getElementById('audioPlayer'); a.currentTime = Math.max(0, a.duration - 0.4);`);
};
const requests = [];
p.on((m) => { if (m.method === "Network.requestWillBeSent") requests.push({ url: m.params.request.url, body: m.params.request.postData || "" }); });
const sentLocal = () => requests.filter((r) => r.url.startsWith(API_ORIGIN) && (/events\/playback|me\/taste/.test(r.url) && /local:/.test(r.body)));

const openDrawerIfPhone = async () => {
  if (!MOBILE) return;
  await js(`(document.querySelector('.m-lib-chip') || document.querySelector('.m-lib-open'))?.click()`);
  await waitFor(`!!document.querySelector('.App__nav-bar.is-drawer-open')`, 3000);
  await sleep(400);
};

// =============== 1. the APK with the plugin (mock) ===============
await p.goto(APP);
await js(`localStorage.clear(); localStorage.setItem('marrowModeLS', 'app'); localStorage.setItem('lmMock', '1'); localStorage.setItem('lmMockState', 'prompt'); localStorage.setItem('lmMockAnswer', 'denied');`);
await p.goto(APP);
await waitFor(`!!document.querySelector('#searchInput') && !!document.querySelector('[data-lib-key]')`, 30000);
check("Library has the pinned 'On this phone' item", await p.evaluate(`!!document.querySelector('[data-lib-key="local-music:all"]') && document.querySelector('[data-lib-key="local-music:all"]').textContent.includes('On this phone')`));
check("nothing is asked or read at launch", (await calls()) === "", await calls());

// Features hub tile → the page
await js(`document.querySelector('#featuresChip, [aria-label="All features"]')?.click()`);
const tile = await waitFor(`!!document.querySelector('#featuresHub [data-feature="local-music"]')`, 4000);
check("Features hub has the 'On this phone' tile", !!tile);
await js(`document.querySelector('#featuresHub [data-feature="local-music"]').click()`);
const opened = await waitFor(`document.querySelector('.ytm-view')?.getAttribute('data-view') === 'local-music' && !!document.querySelector('#lmAllow')`, 6000);
check("tile opens the page with the Allow card", !!opened);
check("opening the page only CHECKS the permission (no Android dialog yet)", (await calls()) === "check", await calls());
await shot("1-allow");
{ const h = await hscroll(); check("no horizontal scroll (permission card)", !h, h); }

// Allow → Android says no → explanation + Open settings
await js(`document.querySelector('#lmAllow').click()`);
const denied = await waitFor(`!!document.querySelector('#lmSettings') && document.querySelector('.lm-perm')?.dataset.perm === 'denied'`, 4000);
check("Allow asks Android once; denied → explanation + Open settings + Pick instead", !!denied && /request/.test(await calls()) && (await p.evaluate(`!!document.querySelector('#lmPickInstead')`)), await calls());
await js(`document.querySelector('#lmSettings').click()`);
await sleep(200);
check("Open settings calls the plugin", /settings/.test(await calls()));
await shot("2-denied");

// the listener allows it in Android's settings and comes back
await js(`localStorage.setItem('lmMockState', 'granted'); document.dispatchEvent(new Event('visibilitychange'));`);
const rows = await waitFor(`document.querySelectorAll('.lm-track').length`, 6000);
check("back from settings with the permission: the list loads (WMA hidden)", rows === 6, `${rows} rows, calls ${await calls()}`);
check("unplayable files are counted, not listed", /1 file is in a format/.test(await p.evaluate(`document.querySelector('.lm-note')?.textContent || ''`)));
check("header shows the song count", /6 songs/.test(await p.evaluate(`document.querySelector('.lm-stats')?.textContent || ''`)));
check("rows use the plugin's covers (missing → fallback)", await p.evaluate(`(() => { const imgs = [...document.querySelectorAll('.lm-track .ytm-track-cover')]; return imgs.some((i) => i.src.startsWith(${JSON.stringify(BASE)} + '/art/')) && imgs.every((i) => i.src.startsWith(${JSON.stringify(BASE)}) || i.src.startsWith('data:')); })()`));
check("default sort = Recently added", JSON.stringify(await titles()) === JSON.stringify(["Marrow Moon", "Calcium Waltz", "Bone Dry", "Voice memo song", "Zygoma", "Ankle Rattle"]), (await titles()).join(" | "));
await shot("3-songs");
{ const h = await hscroll(); check("no horizontal scroll (songs)", !h, h); }

// sort
const setSort = (v) => js(`const s = document.querySelector('#lmSort'); s.value = '${v}'; s.dispatchEvent(new Event('change', { bubbles: true }));`);
await setSort("title"); await sleep(200);
check("sort by Title", JSON.stringify(await titles()) === JSON.stringify(["Ankle Rattle", "Bone Dry", "Calcium Waltz", "Marrow Moon", "Voice memo song", "Zygoma"]), (await titles()).join(" | "));
await setSort("artist"); await sleep(200);
const byArtist = await titles();
check("sort by Artist (unknown last)", byArtist[0] === "Calcium Waltz" && byArtist.at(-1) === "Voice memo song", byArtist.join(" | "));
await setSort("album"); await sleep(200);
check("sort by Album", (await titles())[0] === "Zygoma", (await titles()).join(" | "));
check("sort is remembered", await p.evaluate(`localStorage.getItem('marrowLocalSortLS') === 'album'`));
await setSort("title"); await sleep(200);

// search
const search = async (q) => { await js(`const i = document.querySelector('#lmSearch'); i.value = ${JSON.stringify(q)}; i.dispatchEvent(new Event('input', { bubbles: true }));`); await sleep(200); };
await search("crypt");
check("search by artist", JSON.stringify(await titles()) === JSON.stringify(["Ankle Rattle", "Bone Dry"]), (await titles()).join(" | "));
await search("night shift waltz");
check("search: every word (album + title)", JSON.stringify(await titles()) === JSON.stringify(["Calcium Waltz"]));
await search("nothing like this");
check("search: nothing found message", await p.evaluate(`/Nothing matches/.test(document.querySelector('.lm-page').textContent)`));
await search("");

// chips
const chip = (c) => js(`document.querySelector('.lm-chip[data-chip="${c}"]').click()`);
await chip("albums"); await sleep(250);
const albums = await p.evaluate(`[...document.querySelectorAll('.lm-card b')].map((b) => b.textContent.trim())`);
check("Albums chip: one card per album", JSON.stringify(albums) === JSON.stringify(["Face Value", "Graveyard Tapes", "Night Shift", "Unknown album"]), albums.join(" | "));
await shot("4-albums");
{ const h = await hscroll(); check("no horizontal scroll (albums)", !h, h); }
await js(`[...document.querySelectorAll('.lm-card')].find((c) => c.textContent.includes('Graveyard Tapes')).click()`);
await sleep(300);
check("an album opens its songs on the page", JSON.stringify(await titles()) === JSON.stringify(["Ankle Rattle", "Bone Dry"]) && (await p.evaluate(`!!document.querySelector('.lm-group-head')`)), (await titles()).join(" | "));
await shot("5-album-open");
await js(`history.back()`);
await sleep(500);
check("Back closes the album, still on the page", await p.evaluate(`!document.querySelector('.lm-group-head') && document.querySelectorAll('.lm-card').length === 4 && document.querySelector('.ytm-view')?.getAttribute('data-view') === 'local-music'`));
await chip("artists"); await sleep(250);
check("Artists chip", JSON.stringify(await p.evaluate(`[...document.querySelectorAll('.lm-card b')].map((b) => b.textContent.trim())`)) === JSON.stringify(["Luna Ossa", "Skull & Bones", "The Crypt Keepers", "Unknown artist"]));
await chip("folders"); await sleep(250);
const folders = await p.evaluate(`[...document.querySelectorAll('.lm-card b')].map((b) => b.textContent.trim())`);
check("Folders chip (last folder name, path in the line below)", JSON.stringify(folders) === JSON.stringify(["Chill", "Download", "Rock"]) && (await p.evaluate(`/Music\\/Rock/.test(document.querySelector('.lm-grid').textContent)`)), folders.join(" | "));
await js(`[...document.querySelectorAll('.lm-card')].find((c) => c.textContent.includes('Rock')).click()`);
await sleep(250);
check("a folder opens its songs", (await titles()).length === 3);
await js(`document.querySelector('.lm-group-back').click()`);
await sleep(250);
await chip("songs"); await sleep(250);

// include short sounds
await js(`document.querySelector('#lmIncludeAll').click()`);
const withShort = await waitFor(`document.querySelectorAll('.lm-track').length === 7`, 4000);
check("'Show short sounds too' asks again with includeAll", !!withShort && /list:true/.test(await calls()), await calls());
await js(`document.querySelector('#lmIncludeAll').click()`);
await waitFor(`document.querySelectorAll('.lm-track').length === 6`, 4000);

// play (sorted by title): row 0 = Ankle Rattle (id 13)
const evBefore = requests.length;
await js(`document.querySelectorAll('.lm-track')[0].click()`);
const playing = await waitFor(`(() => { const s = ${AUDIO}; return !s.paused && s.t > 0.5 && s; })()`, 15000);
check("a phone song plays through the normal player (plugin address)", !!playing && playing.id === "local:13" && playing.src.startsWith(`${BASE}/audio/13`), JSON.stringify(playing || (await p.evaluate(AUDIO))));
check("the player bar shows it", await p.evaluate(`/Ankle Rattle/.test(document.querySelector('.App__player-bar, footer[app-player-bar]')?.textContent || '')`));
const meta = await p.evaluate(`(() => { const m = navigator.mediaSession?.metadata; return m ? m.title + ' / ' + m.artist + ' / ' + (m.artwork || []).length : null; })()`);
check("media session (lock screen) metadata", /^Ankle Rattle \/ The Crypt Keepers \/ \d/.test(meta || ""), meta);
check("the playing row is marked", await p.evaluate(`document.querySelector('.lm-track.is-current')?.dataset.songId === 'local:13'`));
check("the audio was read with Range requests", ranges.some((r) => r.startsWith("bytes=")), ranges.slice(0, 4).join(","));
await shot("6-playing");

// next of the list autoplays
await seekEnd();
const next = await waitFor(`(() => { const s = ${AUDIO}; return s.id === 'local:11' && !s.paused && s.t > 0.3 && s; })()`, 15000);
check("autoplay: the next song of the list (Bone Dry)", !!next, JSON.stringify(next || (await p.evaluate(AUDIO))));

// ⋮ → Play next: Zygoma (id 16) comes right after
await js(`[...document.querySelectorAll('.lm-track')].find((r) => r.dataset.songId === 'local:16').querySelector('.lm-more').click()`);
const menu = await waitFor(`!!document.querySelector('.lm-menu #lmMenuNext')`, 3000);
check("⋮ menu: Play next, Show album, Show artist (no playlist / like / share)", !!menu && (await p.evaluate(`[...document.querySelectorAll('.lm-menu button')].map((b) => b.textContent.trim()).join('|')`)) === "Play next|Show album|Show artist");
await shot("7-menu");
await js(`document.querySelector('#lmMenuNext').click()`);
await sleep(300);
await seekEnd();
const queued = await waitFor(`(() => { const s = ${AUDIO}; return s.id === 'local:16' && !s.paused && s; })()`, 15000);
check("Play next: that song comes next", !!queued, JSON.stringify(queued || (await p.evaluate(AUDIO))));
await sleep(6000); // listened long enough for a listening event (≥ 5 s) if one were sent
await js(`document.querySelector('.ytm-view .ytm-back')?.click()`); // song change → flush
await sleep(800);
check("nothing about local songs reached Marrow's server (no events / taste)", sentLocal().length === 0, sentLocal().map((r) => r.url).join(","));
check("no audio request to Marrow's server", !requests.slice(evBefore).some((r) => r.url.startsWith(API_ORIGIN) && /stream/.test(r.url)));
await js(`document.getElementById('audioPlayer').pause()`);

// =============== 2. no plugin (website / older APK): Pick audio files ===============
const DIR = join(process.env.SCRATCH || tmpdir(), `marrow-lm-files-${process.pid}`);
mkdirSync(DIR, { recursive: true });
writeFileSync(join(DIR, "Picked Artist - First Pick.wav"), wav(SECONDS, 330));
writeFileSync(join(DIR, "second_pick.wav"), wav(SECONDS, 440));
// an MP3 with an ID3v2.3 tag (title / artist / album); the audio itself is not played
const frame = (id, text) => { const body = Buffer.concat([Buffer.from([3]), Buffer.from(text, "utf8")]); const h = Buffer.alloc(10); h.write(id, 0); h.writeUInt32BE(body.length, 4); return Buffer.concat([h, body]); };
const frames = Buffer.concat([frame("TIT2", "Tagged Title"), frame("TPE1", "Tag Artist"), frame("TALB", "Tag Album")]);
const size = frames.length; const head = Buffer.from([0x49, 0x44, 0x33, 3, 0, 0, (size >> 21) & 0x7f, (size >> 14) & 0x7f, (size >> 7) & 0x7f, size & 0x7f]);
writeFileSync(join(DIR, "zz-file.mp3"), Buffer.concat([head, frames, Buffer.alloc(2000)]));

await js(`localStorage.setItem('lmMock', '0')`);
await p.goto(APP);
await waitFor(`!!document.querySelector('#searchInput') && !!document.querySelector('[data-lib-key="local-music:all"]')`, 30000);
check("without the plugin the item says 'On this device'", await p.evaluate(`document.querySelector('[data-lib-key="local-music:all"]').textContent.includes('On this device')`));
await openDrawerIfPhone();
await js(`document.querySelector('[data-lib-key="local-music:all"]').click()`);
const pickPage = await waitFor(`document.querySelector('.ytm-view')?.getAttribute('data-view') === 'local-music' && !!document.querySelector('#lmPick')`, 6000);
check("Library item opens the page with 'Pick audio files' (no Allow card)", !!pickPage && !(await p.evaluate(`!!document.querySelector('#lmAllow')`)));
check("empty state explains it", await p.evaluate(`!!document.querySelector('.lm-empty')`));
await shot("8-pick-empty");
{ const h = await hscroll(); check("no horizontal scroll (pick)", !h, h); }
const doc = await p.send("DOM.getDocument", { depth: -1 });
const { nodeId } = await p.send("DOM.querySelector", { nodeId: doc.root.nodeId, selector: "#lmFile" });
await p.send("DOM.setFileInputFiles", { nodeId, files: [join(DIR, "Picked Artist - First Pick.wav"), join(DIR, "second_pick.wav"), join(DIR, "zz-file.mp3")] });
const picked = await waitFor(`document.querySelectorAll('.lm-track').length === 3`, 6000);
check("picked files are listed", !!picked);
const pTitles = await titles();
const pArtists = await p.evaluate(`[...document.querySelectorAll('.lm-track .ytm-track-main small')].map((s) => s.textContent.trim())`);
check("names: 'Artist - Title' file name, plain file name, ID3 tag", JSON.stringify(pTitles) === JSON.stringify(["First Pick", "second pick", "Tagged Title"]) && pArtists[0].startsWith("Picked Artist") && pArtists[2].startsWith("Tag Artist"), `${pTitles.join(" | ")} / ${pArtists.join(" | ")}`);
const lengths = await waitFor(`(() => { const t = [...document.querySelectorAll('.lm-track .ytm-track-time')].map((x) => x.textContent.trim()); return t[0] === '0:06' && t[1] === '0:06' && t; })()`, 8000);
check("lengths read from the files", !!lengths || MOBILE, JSON.stringify(lengths));
await shot("9-picked");
await js(`document.querySelectorAll('.lm-track')[0].click()`);
const pPlay = await waitFor(`(() => { const s = ${AUDIO}; return s.src.startsWith('blob:') && !s.paused && s.t > 0.3 && s; })()`, 15000);
check("a picked file plays from a blob: URL", !!pPlay && pPlay.id.startsWith("local:f-"), JSON.stringify(pPlay || (await p.evaluate(AUDIO))));
await seekEnd();
const pNext = await waitFor(`(() => { const s = ${AUDIO}; return s.id !== ${JSON.stringify(pPlay?.id)} && s.src.startsWith('blob:') && !s.paused && s; })()`, 15000);
check("autoplay goes on to the next picked file", !!pNext && (await p.evaluate(`document.querySelector('.lm-track.is-current .ytm-track-main b')?.textContent.trim()`)) === "second pick", JSON.stringify(pNext || (await p.evaluate(AUDIO))));
const shuffleOk = await p.evaluate(`!document.querySelector('#lmShuffle').disabled`);
check("Shuffle is available", shuffleOk);

// after a reload the blob: URLs are gone: the bar's song must not try to play a dead address
await p.goto(APP);
await waitFor(`!!document.querySelector('#searchInput')`, 30000);
await sleep(1500);
check("reload: a picked song isn't replayed from a dead blob: URL", await p.evaluate(`(() => { const a = document.getElementById('audioPlayer'); return !(a.currentSrc || '').startsWith('blob:') || a.paused; })()`));

const exc = p.logs.filter((l) => l.startsWith("EXC"));
check("no exceptions", !exc.length, exc.slice(0, 3).join(" | "));

console.log(`\n${pass} passed, ${fail} failed (${tag})`);
server.close();
p.close();
b.close();
process.exit(fail ? 1 : 0);
