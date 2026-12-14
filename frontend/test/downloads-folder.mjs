// Downloads as files on the phone (2026-12-14, playback/downloads/download-files.ts + plugin MarrowFiles) with the
// native plugin MOCKED (window.__marrowFilesMock, read by dev builds only). The mock keeps its "phone storage"
// (files + each folder's index) in its own IndexedDB database "mockPhone", which survives the "reinstall" below
// (the app's localStorage + IndexedDB "marrowDownloads" are wiped, like an uninstall), exactly like real files in
// Music/Marrow Music survive an uninstall. Checks:
//  1. no plugin (old APK + new live bundle / dev browser): downloads still go to IndexedDB, no location row,
//     navigator.storage.persist() asked at startup;
//  2. with the plugin: the old IndexedDB download is moved into the folder (commit), the IndexedDB audio copy is
//     dropped only after that; a new download is fetched by the "phone" and committed as "Artist - Title.mp3" in
//     Music/Marrow Music; unsafe characters are cleaned, a second song with the same name gets " (2)";
//  3. a stored file plays (blob: URL built from read() chunks) and seeks;
//  4. Remove deletes the file + its index line;
//  5. "Choose folder…" (picker cancelled = nothing changes; picked = label + new downloads go there), back to
//     Music/Marrow Music;
//  6. reinstall: list rebuilt from the default folder's index; the picked folder's permission is gone, choosing
//     it again brings its songs back ("Dug back up");
//  7. a file deleted outside Marrow disappears from the list at the next start.
// Own songs (Marrow's MP3s on Cloudinary) are used: no catalog / YouTube needed.
// Run: APP=http://localhost:4392/ node --experimental-websocket test/downloads-folder.mjs   (MOBILE=1 for 390 px)
import { mkdirSync, writeFileSync } from "node:fs";
import { launch, openPage, sleep } from "./cdp.mjs";

const APP = process.env.APP || "http://localhost:4392/";
const MOBILE = process.env.MOBILE === "1";
const WIDTH = Number(process.env.WIDTH || (MOBILE ? 390 : 1440));
const OUT = new URL("./out/downloads-folder/", import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });
const tag = MOBILE ? `phone${WIDTH}` : "desktop";
const BLOCK = ["*googleapis.com/youtube*", "*itunes.apple.com*"];

const PERSIST_SPY = `(() => { window.__persistCalls = 0; const s = navigator.storage; if (s && s.persist) { const o = s.persist.bind(s); s.persist = () => { window.__persistCalls++; return o(); }; } })();`;

const MOCK = `(() => {
  const open = () => new Promise((res, rej) => { const r = indexedDB.open('mockPhone', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  const load = async () => { const db = await open(); return new Promise((res) => { const q = db.transaction('kv').objectStore('kv').get('state'); q.onsuccess = () => res(q.result || null); q.onerror = () => res(null); }); };
  const save = async () => { const db = await open(); return new Promise((res) => { const tx = db.transaction('kv', 'readwrite'); tx.objectStore('kv').put(st, 'state'); tx.oncomplete = res; tx.onerror = res; }); };
  let st = null;
  const ready = load().then((v) => (st = v || { folder: 'default', labels: {}, files: {}, index: { default: {} }, grants: [] }));
  const parts = {};
  const listeners = [];
  const m = (window.__mockFiles = { calls: [], pick: null });
  const err = (code, msg) => Object.assign(new Error(msg || code), { code });
  const label = (id) => (id === 'default' ? 'Music/Marrow Music' : st.labels[id] || id);
  const info = () => ({ kind: st.folder === 'default' ? 'default' : 'custom', id: st.folder, label: label(st.folder) });
  const b64 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
  const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  window.__marrowFilesMock = {
    async addListener(ev, cb) { listeners.push(cb); return { remove: async () => {} }; },
    async folder() { await ready; return info(); },
    async chooseFolder() {
      await ready; m.calls.push(['chooseFolder']);
      if (!m.pick) throw err('CANCELLED', 'No folder picked');
      st.folder = m.pick.id; st.labels[m.pick.id] = m.pick.label; st.index[m.pick.id] = st.index[m.pick.id] || {};
      if (!st.grants.includes(m.pick.id)) st.grants.push(m.pick.id);
      await save(); return info();
    },
    async useDefaultFolder() { await ready; m.calls.push(['useDefaultFolder']); st.folder = 'default'; await save(); return info(); },
    async ensureAccess() { return { granted: true }; },
    async fetch(o) {
      await ready; m.calls.push(['fetch', { key: o.key, url: o.url, restart: !!o.restart }]);
      const res = await fetch(o.url, { credentials: 'omit' });
      if (!res.ok) throw err('HTTP_' + res.status);
      const u8 = new Uint8Array(await res.arrayBuffer());
      parts[o.key] = [u8];
      listeners.forEach((cb) => cb({ key: o.key, received: u8.length, total: u8.length }));
      return { size: u8.length, total: u8.length };
    },
    async appendPart(o) { m.calls.push(['appendPart', o.key]); if (o.reset || !parts[o.key]) parts[o.key] = []; parts[o.key].push(unb64(o.data)); return { size: parts[o.key].reduce((n, p) => n + p.length, 0) }; },
    async discardPart(o) { delete parts[o.key]; },
    async cancel() {},
    async commit(o) {
      await ready;
      m.calls.push(['commit', { key: o.key, fileName: o.fileName, mime: o.mime, folder: st.folder, metaId: o.meta && o.meta.id, metaHasFile: !!(o.meta && o.meta.file) }]);
      if (!parts[o.key]) throw err('NO_PART');
      const blob = new Blob(parts[o.key], { type: o.mime }); delete parts[o.key];
      const taken = new Set(Object.values(st.files).filter((f) => f.folder === st.folder).map((f) => f.name.toLowerCase()));
      let name = o.fileName; const dot = name.lastIndexOf('.');
      for (let i = 2; taken.has(name.toLowerCase()); i++) name = o.fileName.slice(0, dot) + ' (' + i + ')' + o.fileName.slice(dot);
      const uri = 'mock://' + encodeURIComponent(st.folder) + '/' + encodeURIComponent(name);
      st.files[uri] = { name, folder: st.folder, mime: o.mime, blob };
      (st.index[st.folder] = st.index[st.folder] || {})[o.key] = { name, meta: o.meta };
      await save();
      return { key: o.key, uri, name, size: blob.size, folder: st.folder };
    },
    async list() {
      await ready; m.calls.push(['list']);
      const entries = [], scanned = [];
      for (const f of ['default', ...st.grants]) {
        const idx = st.index[f]; if (!idx) continue; scanned.push(f);
        for (const [key, e] of Object.entries(idx)) {
          const uri = Object.keys(st.files).find((u) => st.files[u].folder === f && st.files[u].name === e.name);
          if (!uri) { delete idx[key]; continue; }
          entries.push({ key, uri, name: e.name, size: st.files[uri].blob.size, folder: f, meta: e.meta });
        }
      }
      await save(); return { entries, scanned, folder: info() };
    },
    async read(o) {
      await ready; m.calls.push(['read', o.offset]);
      const f = st.files[o.uri]; if (!f) throw err('NOT_FOUND');
      const u8 = new Uint8Array(await f.blob.slice(o.offset, o.offset + o.length).arrayBuffer());
      return { data: b64(u8), read: u8.length };
    },
    async remove(o) {
      await ready; m.calls.push(['remove', { key: o.key, uri: o.uri, folder: o.folder }]);
      const had = !!st.files[o.uri]; delete st.files[o.uri];
      if (st.index[o.folder]) delete st.index[o.folder][o.key];
      await save(); return { deleted: had };
    },
  };
  // test helpers
  m.state = async () => { await ready; return { folder: st.folder, grants: st.grants.slice(), files: Object.entries(st.files).map(([uri, f]) => ({ uri, name: f.name, folder: f.folder, size: f.blob.size })), index: Object.fromEntries(Object.entries(st.index).map(([k, v]) => [k, Object.keys(v)])) }; };
  m.uninstall = async () => { await ready; st.grants = []; st.folder = 'default'; await save(); }; // persisted folder permissions die with the app
  m.deleteOutside = async (name) => { await ready; for (const u of Object.keys(st.files)) if (st.files[u].name === name) delete st.files[u]; await save(); };
})();`;

const b = await launch(Number(process.env.CDP_PORT || (MOBILE ? 9699 : 9697)));
let pass = 0, fail = 0;
const check = (name, ok, extra = "") => { ok ? pass++ : fail++; console.log(`${ok ? "PASS" : "FAIL"} ${name}${extra ? "  " + extra : ""}`); };
const metrics = MOBILE ? { width: WIDTH, height: 844, mobile: true, block: BLOCK } : { width: WIDTH, height: 900, block: BLOCK };
const DL = `window.__marrowDownloads`;
const mk = (p) => ({
  js: (code) => p.evaluate(`(async () => { ${code} })()`),
  waitFor: async (expr, ms = 30000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) { const v = await p.evaluate(expr).catch(() => null); if (v) return v; await sleep(250); }
    return null;
  },
  shot: async (name) => writeFileSync(`${OUT}${tag}-${name}.png`, Buffer.from(await p.screenshot(), "base64")),
});
// IndexedDB of the app, read from the page
const IDB = (code) => `new Promise((res) => { const r = indexedDB.open('marrowDownloads'); r.onsuccess = () => { const db = r.result; ${code} }; r.onerror = () => res(null); })`;
const idbAudioKeys = IDB(`const q = db.transaction('audio').objectStore('audio').getAllKeys(); q.onsuccess = () => res(q.result); q.onerror = () => res(null);`);
const idbMeta = IDB(`const q = db.transaction('meta').objectStore('meta').getAll(); q.onsuccess = () => res(q.result); q.onerror = () => res(null);`);
const ownSongs = `JSON.parse(localStorage.getItem('songsLS') || '[]').filter((s) => /^\\d+$/.test(String(s.id)) && s.songAudio)`;
const openDownloads = async (p, t) => {
  await t.js(`window.__marrowDownloads.open()`);
  return t.waitFor(`!!document.querySelector('.ytm-view[data-view="downloads"]')`, 8000);
};

// ---------- 1. no plugin (old APK with a new live bundle, dev browser): IndexedDB as before ----------
const a = await openPage(b.port, { ...metrics, init: PERSIST_SPY });
const ta = mk(a);
await a.goto(APP);
await ta.js(`localStorage.clear(); localStorage.setItem('marrowModeLS', 'app'); await new Promise((r) => { const q = indexedDB.deleteDatabase('marrowDownloads'); q.onsuccess = q.onerror = q.onblocked = r; }); await new Promise((r) => { const q = indexedDB.deleteDatabase('mockPhone'); q.onsuccess = q.onerror = q.onblocked = r; });`);
await a.goto(APP);
await ta.waitFor(`!!${DL} && ${DL}.ready() && ${ownSongs}.length >= 6`, 30000);
check("no plugin: downloads available in App mode, files mode off", await a.evaluate(`${DL}.available === true && ${DL}.onDevice === false`));
check("no plugin: navigator.storage.persist() asked at startup", (await a.evaluate(`window.__persistCalls`)) >= 1, `${await a.evaluate(`window.__persistCalls`)}`);
const own = await a.evaluate(`${ownSongs}.slice(0, 6)`);
await ta.js(`${DL}.download(${JSON.stringify(own[0])})`);
const idbDone = await ta.waitFor(`${DL}.isDownloaded(${JSON.stringify(own[0])})`, 60000);
check("no plugin: an own song downloads into IndexedDB", !!idbDone, JSON.stringify(await a.evaluate(`${DL}.failedSongs()`)));
const keysA = await a.evaluate(idbAudioKeys);
check("no plugin: the audio Blob is in IndexedDB, no file entry", keysA?.includes(`own:${own[0].id}`) && (await a.evaluate(`!${DL}.items()[0].file`)), JSON.stringify(keysA));
await openDownloads(a, ta);
check("no plugin: no Download location row", await a.evaluate(`!document.querySelector('#dlChooseFolder')`));
a.close();

// ---------- 2. the plugin appears (APK 1.3.0): migration + new downloads as files ----------
const p = await openPage(b.port, { ...metrics, init: MOCK });
const t = mk(p);
await p.goto(APP);
await t.waitFor(`!!${DL} && ${DL}.ready()`, 30000);
check("plugin: files mode on", await p.evaluate(`${DL}.onDevice === true`));
const migrated = await t.waitFor(`${DL}.items().length === 1 && !!${DL}.items()[0].file && ${DL}.items()[0]`, 20000);
const st1 = await p.evaluate(`window.__mockFiles.state()`);
const c1 = (await p.evaluate(`window.__mockFiles.calls`)).filter((c) => c[0] === "commit");
const want0 = `${own[0].songSinger} - ${own[0].songName}`.replace(/[\\/]/g, "-").replace(/[:*?"<>|]/g, "").replace(/\s+/g, " ").trim() + ".mp3";
check("migration: the old IndexedDB download was committed into Music/Marrow Music", c1.length === 1 && c1[0][1].folder === "default" && st1.files.length === 1, JSON.stringify(c1));
check("migration: file named 'Artist - Title.mp3'", st1.files[0]?.name === want0, `${st1.files[0]?.name} vs ${want0}`);
check("migration: index metadata carries the song, not the file", c1[0]?.[1].metaId === `own:${own[0].id}` && !c1[0]?.[1].metaHasFile);
const keysB = await p.evaluate(idbAudioKeys);
check("migration: IndexedDB audio copy dropped after the file was confirmed", !!migrated && Array.isArray(keysB) && !keysB.includes(`own:${own[0].id}`), JSON.stringify(keysB));

// a new download: fetched by the phone, committed
await t.js(`${DL}.download(${JSON.stringify(own[1])})`);
const done2 = await t.waitFor(`${DL}.isDownloaded(${JSON.stringify(own[1])})`, 60000);
const calls2 = await p.evaluate(`window.__mockFiles.calls`);
const f2 = calls2.find((c) => c[0] === "fetch" && c[1].key === `own:${own[1].id}`);
const k2 = calls2.find((c) => c[0] === "commit" && c[1].key === `own:${own[1].id}`);
check("download: the phone fetched the song's own file (no JS bytes)", !!done2 && !!f2 && /^https:/.test(f2[1].url), JSON.stringify(f2 || (await p.evaluate(`${DL}.failedSongs()`))));
check("download: committed to Music/Marrow Music as Artist - Title.mp3 (audio/mpeg)", k2?.[1].folder === "default" && /\.mp3$/.test(k2?.[1].fileName) && k2?.[1].mime === "audio/mpeg" && k2[1].fileName.startsWith(`${own[1].songSinger.replace(/[\\/]/g, "-").replace(/[:*?"<>|]/g, "")} - `), JSON.stringify(k2));
check("download: nothing big left in IndexedDB", !(await p.evaluate(idbAudioKeys)).includes(`own:${own[1].id}`));

// unsafe name + same name twice
const nasty = (s) => ({ ...s, songName: 'Live: AC/DC? "Bones"', songSinger: "Skull*Band" });
await t.js(`${DL}.download(${JSON.stringify(nasty(own[2]))})`);
await t.waitFor(`${DL}.isDownloaded(${JSON.stringify(own[2])})`, 60000);
await t.js(`${DL}.download(${JSON.stringify(nasty(own[3]))})`);
await t.waitFor(`${DL}.isDownloaded(${JSON.stringify(own[3])})`, 60000);
const names = (await p.evaluate(`window.__mockFiles.state()`)).files.map((f) => f.name);
check("file names: unsafe characters cleaned", names.includes("SkullBand - Live AC-DC Bones.mp3"), JSON.stringify(names));
check("file names: same name again gets ' (2)'", names.includes("SkullBand - Live AC-DC Bones (2).mp3"), JSON.stringify(names));

// ---------- 3. playback from the file ----------
await openDownloads(p, t);
await t.waitFor(`document.querySelectorAll('.dl-track').length === 4`, 8000);
check("location row shows Music/Marrow Music", (await p.evaluate(`document.querySelector('#dlFolderLabel')?.textContent.trim()`)) === "Music/Marrow Music");
await t.shot("1-downloads-files");
const readsBefore = (await p.evaluate(`window.__mockFiles.calls`)).filter((c) => c[0] === "read").length;
await t.js(`[...document.querySelectorAll('.dl-track')].find((r) => r.dataset.songId === 'own:${own[1].id}').click()`);
const playing = await t.waitFor(`(() => { const a = document.getElementById('audioPlayer'); return (a.currentSrc || a.src).startsWith('blob:') && !a.paused && a.currentTime > 1 && { t: a.currentTime, d: a.duration }; })()`, 20000);
const reads = (await p.evaluate(`window.__mockFiles.calls`)).filter((c) => c[0] === "read").length - readsBefore;
check("playback: the stored file plays from a blob: URL built from read() chunks", !!playing && reads >= 1, JSON.stringify({ playing, reads }));
const seeked = await t.js(`const a = document.getElementById('audioPlayer'); const to = Math.max(5, a.duration - 20); a.currentTime = to; await new Promise((r) => setTimeout(r, 1500)); return { ok: Math.abs(a.currentTime - to) < 4 && !a.error, t: a.currentTime, to };`);
check("playback: seeking inside the stored file works", seeked?.ok, JSON.stringify(seeked));
await t.js(`document.getElementById('audioPlayer').pause()`);

// ---------- 4. Remove deletes the file ----------
const dupName = "SkullBand - Live AC-DC Bones (2).mp3";
await t.js(`[...document.querySelectorAll('.dl-track')].find((r) => r.dataset.songId === 'own:${own[3].id}').querySelector('.dl-remove').click()`);
await sleep(200);
await t.js(`document.querySelector('.dl-remove-yes').click()`);
await t.waitFor(`!${DL}.isDownloaded(${JSON.stringify(own[3])})`, 5000);
const st4 = await p.evaluate(`window.__mockFiles.state()`);
const rm = (await p.evaluate(`window.__mockFiles.calls`)).find((c) => c[0] === "remove");
check("remove: plugin.remove got the file", rm?.[1].key === `own:${own[3].id}` && rm[1].folder === "default" && /^mock:/.test(rm[1].uri), JSON.stringify(rm));
check("remove: the file and its index line are gone", !st4.files.some((f) => f.name === dupName) && !st4.index.default.includes(`own:${own[3].id}`), JSON.stringify(st4.index));

// ---------- 5. Choose folder… ----------
await t.js(`document.querySelector('#dlChooseFolder').click()`); // picker cancelled (mock.pick = null)
await sleep(600);
check("choose folder: cancelled picker changes nothing", (await p.evaluate(`document.querySelector('#dlFolderLabel').textContent.trim()`)) === "Music/Marrow Music" && (await p.evaluate(`!document.querySelector('#dlDefaultFolder')`)));
await t.js(`window.__mockFiles.pick = { id: 'mock-tree:sd', label: 'SD card/Songs' }; document.querySelector('#dlChooseFolder').click();`);
const picked = await t.waitFor(`document.querySelector('#dlFolderLabel')?.textContent.trim() === 'SD card/Songs' && !!document.querySelector('#dlDefaultFolder')`, 5000);
check("choose folder: picked folder shown + 'Use Music/Marrow Music' offered", !!picked);
await t.shot("2-folder-picked");
await t.js(`${DL}.download(${JSON.stringify(own[4])})`);
await t.waitFor(`${DL}.isDownloaded(${JSON.stringify(own[4])})`, 60000);
const k5 = (await p.evaluate(`window.__mockFiles.calls`)).find((c) => c[0] === "commit" && c[1].key === `own:${own[4].id}`);
check("choose folder: new downloads go to the picked folder", k5?.[1].folder === "mock-tree:sd", JSON.stringify(k5));
await t.js(`document.querySelector('#dlDefaultFolder').click()`);
check("choose folder: back to Music/Marrow Music", !!(await t.waitFor(`document.querySelector('#dlFolderLabel')?.textContent.trim() === 'Music/Marrow Music' && !document.querySelector('#dlDefaultFolder')`, 5000)));
const before = await p.evaluate(`${DL}.count()`);
// the Profile → Settings place shows the same control
check("downloads count before reinstall", before === 4, `${before}`);

// ---------- 6. reinstall: app data wiped, files stay ----------
await t.js(`await window.__mockFiles.uninstall(); localStorage.clear(); localStorage.setItem('marrowModeLS', 'app'); await new Promise((r) => { const q = indexedDB.deleteDatabase('marrowDownloads'); q.onsuccess = q.onerror = q.onblocked = r; });`);
await p.goto(APP);
await t.waitFor(`!!${DL} && ${DL}.ready()`, 30000);
const rebuilt = await t.waitFor(`${DL}.count() === 3 && ${DL}.items().every((m) => m.file && m.name)`, 10000);
const metaR = await p.evaluate(idbMeta);
check("reinstall: list rebuilt from Music/Marrow Music's index (3 songs)", !!rebuilt, `count=${await p.evaluate(`${DL}.count()`)}`);
check("reinstall: rebuilt entries saved back into IndexedDB with name / singer", metaR?.length === 3 && metaR.every((m) => m.file && m.name && m.id.startsWith("own:")), JSON.stringify(metaR?.map((m) => m.name)));
await openDownloads(p, t);
await t.waitFor(`document.querySelectorAll('.dl-track').length === 3`, 8000);
await t.js(`window.__mockFiles.pick = { id: 'mock-tree:sd', label: 'SD card/Songs' }; document.querySelector('#dlChooseFolder').click();`);
const back = await t.waitFor(`${DL}.count() === 4`, 8000);
const toast = await p.evaluate(`document.querySelector('.toast')?.textContent || ''`);
check("reinstall: choosing the picked folder again brings its songs back", !!back && /Dug back up|Found/.test(toast), toast.trim().slice(0, 80));
await t.shot("3-after-reinstall");
await t.js(`document.querySelector('#dlDefaultFolder')?.click()`);
await sleep(400);
// playback still works after the rebuild
await t.js(`[...document.querySelectorAll('.dl-track')].find((r) => r.dataset.songId === 'own:${own[0].id}').click()`);
check("reinstall: a rebuilt download plays", !!(await t.waitFor(`(() => { const a = document.getElementById('audioPlayer'); return (a.currentSrc || a.src).startsWith('blob:') && !a.paused && a.currentTime > 0.5; })()`, 20000)));
await t.js(`document.getElementById('audioPlayer').pause()`);

// ---------- 7. a file deleted outside Marrow ----------
await t.js(`await window.__mockFiles.deleteOutside(${JSON.stringify(want0)})`);
await p.goto(APP);
await t.waitFor(`!!${DL} && ${DL}.ready()`, 30000);
check("a file deleted outside Marrow leaves the list", !!(await t.waitFor(`${DL}.count() === 3 && !${DL}.isDownloaded(${JSON.stringify(own[0])})`, 8000)), `count=${await p.evaluate(`${DL}.count()`)}`);

// Profile → Settings has the same control
check("no horizontal scroll", !(await p.evaluate(`document.scrollingElement.scrollWidth > innerWidth + 1`)));

const errs = p.logs.filter((l) => /EXC/.test(l));
if (errs.length) console.log("console errors:\n" + errs.slice(-10).map((l) => l.slice(0, 300)).join("\n"));
console.log(`\n${pass} passed, ${fail} failed (${tag})`);
b.close();
process.exit(fail ? 1 : 0);
