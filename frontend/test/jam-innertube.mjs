// Jam in App mode runs on the device catalog ONLY (InnerTube → googlevideo → <audio>/MediaSource), never the
// official video API / IFrame player (developer's rule, 2026-12-27). Two Chromes, two throwaway App-mode accounts
// (e2e_jit_a/b_<t>) + a third account that only talks to the API (stands in for a website member):
//  1. A (desktop 1440) plays a catalog card, starts a Jam (API, then the page).
//  2. B (phone 390) taps the Jam tab → "Join a friend's Jam" → a wrong link is refused → pastes the invite link →
//     invite page → Join → plays the same yt: song through the device path.
//  3. Sync: pause / play / seek / Next (A's own pick) reach B.
//  4. A taps an old itunes: card (record without a video id): the device matches it, the Jam then carries the
//     CATALOG record (yt:<videoId>) and B plays that same video.
//  5. A "website member" (API only) shares an itunes: record: both app members match it on their device.
//  Throughout: no request from either page to googleapis.com/youtube/v3, youtube.com/iframe_api|embed, the widget
//  API; both pages' engine stays 'audio'; the player call goes through the dev proxy (/__yt/…/youtubei/v1/player)
//  and the audio comes from googlevideo through /__yt/gv (or a blob: MediaSource).
// Needs Django on a COPY of the DB (API; DB = that SQLite copy: the accounts are marked verified there, the login
// gate asks for a verified email) and a dev server started after proxy.conf.mjs existed (APP):
//   APP=http://localhost:4406/ API=http://localhost:8106/api/v1 DB=<copy> node --experimental-websocket test/jam-innertube.mjs
// Clean up: manage.py shell -c "from accounts.models import User; User.objects.filter(username__startswith='e2e_jit_').delete()"
import { mkdirSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { launch, openPage, sleep } from "./cdp.mjs";

const APP = (process.env.APP || "http://localhost:4406/").replace(/\/?$/, "/");
const API = process.env.API || "http://localhost:8106/api/v1";
const PORTS = (process.env.CDP || "9877,9878").split(",").map(Number);
const OUT = new URL("./out/jam-innertube/", import.meta.url);
mkdirSync(OUT, { recursive: true });

const results = [];
const check = (name, ok, detail = "") => {
  results.push(!!ok);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`);
};
const waitFor = async (p, expr, ms = 30000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await p.evaluate(expr).catch(() => null);
    if (v) return v;
    await sleep(150);
  }
  return null;
};
const shot = async (p, name) => writeFileSync(new URL(name, OUT), Buffer.from(await p.screenshot(), "base64"));
const api = async (method, path, body, token) => {
  const r = await fetch(`${API}/${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Token ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, data: await r.json().catch(() => null) };
};
const INIT = `(() => {
  window.__copied = [];
  try { Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t) => { window.__copied.push(t); } }, configurable: true }); } catch {}
  new MutationObserver(() => { const b = document.querySelector('.sh-app[data-target="copy"]'); if (b && !b.__picked) { b.__picked = 1; b.click(); } }).observe(document, { childList: true, subtree: true });
  try { Object.defineProperty(navigator, 'share', { value: undefined, configurable: true }); } catch {}
})();`;
const NOW = `(() => { const h = JSON.parse(localStorage.getItem('playSongDataLS') || '[]'); const a = document.getElementById('audioPlayer'); const id = String(h[h.length - 1]); const s = JSON.parse(localStorage.getItem('songsLS') || '[]').find((x) => String(x.id) === id); return { id, videoId: s?.videoId || null, t: a.currentTime, playing: !a.paused && !a.ended, src: a.currentSrc || a.src || '' }; })()`;
const JAM = `window.__marrowJam && window.__marrowJam()`;
const click = (p, sel) => p.evaluate(`document.querySelector(${JSON.stringify(sel)}).click()`);
const typeInto = (p, sel, text) => p.evaluate(`(() => { const i = document.querySelector(${JSON.stringify(sel)}); i.value = ${JSON.stringify(text)}; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
const login = async (p, token) => {
  await p.goto(APP);
  await sleep(500);
  await p.evaluate(`localStorage.clear(); localStorage.setItem('marrowModeLS', 'app'); localStorage.setItem('marrowTokenLS', '${token}')`);
  await p.goto(APP);
};

// Network watch: what each page asked for
const FORBIDDEN = /googleapis\.com\/youtube|youtube\.com\/(iframe_api|embed|youtubei|s\/player)|www-widgetapi|youtube-nocookie\.com|ytimg\.com\/.*widget/i;
const watch = (p, tag) => {
  const w = { tag, forbidden: [], player: 0, gv: 0, blob: 0 };
  p.on((m) => {
    if (m.method !== "Network.requestWillBeSent") return;
    const u = m.params.request.url;
    if (FORBIDDEN.test(u)) w.forbidden.push(u.slice(0, 120));
    if (/\/__yt\/(music|www)\/youtubei\/v1\/player/.test(u)) w.player++;
    if (/\/__yt\/gv\//.test(u)) w.gv++;
  });
  return w;
};
const devicePath = (n) => /^blob:/.test(n.src) || /\/__yt\/gv\//.test(n.src);

const pairDiff = async (pa, pb) => {
  const [a, b] = await Promise.all([pa.evaluate(JAM), pb.evaluate(JAM)]);
  return { b: b.drift, diff: a.drift - b.drift };
};
const sampleSync = async (pa, pb, n = 6) => {
  let worst = { b: 0, diff: 0 };
  for (let i = 0; i < n; i++) {
    const s = await pairDiff(pa, pb);
    worst = { b: Math.max(worst.b, Math.abs(s.b)), diff: Math.max(worst.diff, Math.abs(s.diff)) };
    await sleep(500);
  }
  return worst;
};
const ms = (x) => `${Math.round(x * 1000)} ms`;

const t = Date.now().toString(36);
const PASS = "bones-and-vinyl-42";
const browserA = await launch(PORTS[0]);
const browserB = await launch(PORTS[1]);
try {
  const a = (await api("POST", "auth/signup", { username: `e2e_jit_a_${t}`, password: PASS })).data?.token;
  const b = (await api("POST", "auth/signup", { username: `e2e_jit_b_${t}`, password: PASS })).data?.token;
  const c = (await api("POST", "auth/signup", { username: `e2e_jit_c_${t}`, password: PASS })).data?.token;
  check("three throwaway accounts", a && b && c);
  if (process.env.DB) for (const u of ["a", "b", "c"]) execFileSync("sqlite3", ["-cmd", ".timeout 8000", process.env.DB, `UPDATE accounts_user SET email_verified_at = datetime('now'), email = 'e2e_jit_${u}_${t}@example.com' WHERE username = 'e2e_jit_${u}_${t}'`]);
  else console.log("(no DB= given: the accounts stay unverified and the login gate may block them)");

  // ================= 1. A plays a catalog song and starts a Jam =================
  console.log("\n== A: catalog song + Jam ==");
  const pa = await openPage(browserA.port, { width: 1440, height: 900, init: INIT });
  const wa = watch(pa, "A");
  await login(pa, a);
  await waitFor(pa, `document.querySelectorAll('#onlineRows .App__section-grid-item[data-song-id^="yt:"]').length > 6`, 60000);
  const cards = await pa.evaluate(`[...new Set([...document.querySelectorAll('#onlineRows .App__section-grid-item[data-song-id^="yt:"]')].map(e => e.dataset.songId))].slice(0, 6)`);
  await pa.evaluate(`document.querySelector('#onlineRows .App__section-grid-item[data-song-id="${cards[0]}"]').click()`);
  const a1 = await waitFor(pa, `(() => { const s = ${NOW}; return s.id === ${JSON.stringify(cards[0])} && s.playing && s.t > 1 && s; })()`, 45000);
  check("A plays a catalog (yt:) song", !!a1, a1 ? a1.id : JSON.stringify(await pa.evaluate(NOW)));
  check("A's audio comes through the device path (googlevideo via /__yt/gv or a blob: stream)", a1 && devicePath(a1) && wa.player > 0, `src ${a1?.src.slice(0, 60)}, /player calls ${wa.player}`);
  await pa.evaluate(`document.querySelector('.App__song-dots, .App__np-more').click()`);
  await waitFor(pa, `!!document.querySelector('.App__song-menu-jam')`, 5000);
  await click(pa, ".App__song-menu-jam");
  const jamA = await waitFor(pa, `(() => { const j = ${JAM}; return j && j.token && j; })()`, 10000);
  check("A's Jam carries the catalog record (yt:, videoId)", jamA && jamA.jamSongId === cards[0] && jamA.jamVideoId === cards[0].slice(3), JSON.stringify(jamA && { id: jamA.jamSongId, v: jamA.jamVideoId }));
  await click(pa, "#jamInvite");
  const link = await waitFor(pa, `window.__copied.find((u) => u.includes('/jam/')) || null`, 5000);
  check("Invite copies the link", !!link, link);
  const token = (link || "").split("/jam/")[1];

  // ================= 2. B joins from inside the app =================
  console.log("\n== B (phone) joins from the Jam tab ==");
  const pb = await openPage(browserB.port, { width: 390, height: 844, mobile: true, init: INIT });
  const wb = watch(pb, "B");
  await login(pb, b);
  await waitFor(pb, `!!document.querySelector('.m-tab[data-tab="jam"]')`, 20000);
  await sleep(1000);
  await click(pb, '.m-tab[data-tab="jam"]');
  check("Jam tab (not in a Jam) → Jam page with Start + “Join a friend's Jam”", !!(await waitFor(pb, `document.querySelector('section[app-jam-page]')?.dataset.jam === 'none' && !!document.querySelector('#jamLinkInput') && !!document.querySelector('#jamStart')`, 8000)));
  check("…and did NOT start a Jam by itself", !(await pb.evaluate(JAM))?.token);
  await shot(pb, "b-jam-landing.png");
  await typeInto(pb, "#jamLinkInput", "hello there");
  await click(pb, "#jamLinkOpen");
  check("a wrong link is refused with a message", !!(await waitFor(pb, `!!document.querySelector('#jamLinkError')`, 3000)));
  await typeInto(pb, "#jamLinkInput", `Join my Jam on Marrow: ${link}`);
  await click(pb, "#jamLinkOpen");
  check("pasted link → the invite page (Join), still inside the app", !!(await waitFor(pb, `document.querySelector('section[app-jam-page]')?.dataset.jam === 'invite' && !!document.querySelector('#jamJoin')`, 15000)));
  check("no website-only tip in App mode", !(await pb.evaluate(`!!document.querySelector('#jamAppTip')`)));
  await click(pb, "#jamJoin");
  const b1 = await waitFor(pb, `(() => { const s = ${NOW}; return s.id === ${JSON.stringify(cards[0])} && s.playing && s.t > 0.5 && s; })()`, 45000);
  check("B plays the Jam's yt: song", !!b1, JSON.stringify(b1 || (await pb.evaluate(NOW))));
  check("B's audio: device path (/player via the proxy + googlevideo / blob:)", b1 && devicePath(b1) && wb.player > 0, `src ${b1?.src.slice(0, 60)}, /player calls ${wb.player}, gv ${wb.gv}`);
  check("B's engine is the audio element (not the video player)", (await pb.evaluate(JAM)).engine === "audio");
  await sleep(4000);
  let s = await sampleSync(pa, pb);
  check("in sync (< 500 ms)", s.b < 0.5 && s.diff < 0.5, `B ${ms(s.b)}, A↔B ${ms(s.diff)}`);
  await shot(pb, "b-joined.png");

  // ================= 3. play / pause / seek / next =================
  console.log("\n== sync ==");
  await click(pa, "#playingBar .pauseButton");
  check("A pauses → B pauses", !!(await waitFor(pb, `!(${NOW}).playing`, 4000)));
  await click(pa, "#playingBar .pauseButton");
  check("A plays → B plays", !!(await waitFor(pb, `(${NOW}).playing`, 6000)));
  await sleep(2500);
  const before = (await pa.evaluate(NOW)).t;
  await pa.evaluate(`(() => { const el = document.getElementById('progress-container'); for (let i = 0; i < 8; i++) el.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })); })()`);
  check("A seeks +40 s → B follows", !!(await waitFor(pb, `(${NOW}).t > ${before + 30}`, 10000)), `A was ${before.toFixed(1)}, B ${(await pb.evaluate(NOW)).t.toFixed(1)}`);
  await click(pa, "#playingBar .forwardButton");
  const aNext = await waitFor(pa, `(() => { const s = ${NOW}; return s.id !== ${JSON.stringify(cards[0])} && s.playing && s.t > 0.3 && s; })()`, 45000);
  check("A's Next picks a catalog song", aNext && aNext.id.startsWith("yt:"), aNext?.id);
  const bNext = aNext && (await waitFor(pb, `(() => { const s = ${NOW}; return s.id === ${JSON.stringify(aNext.id)} && s.playing && s.t > 0.3 && s; })()`, 45000));
  check("…B follows to it on the device path", bNext && devicePath(bNext), JSON.stringify(bNext ? { id: bNext.id, src: bNext.src.slice(0, 40) } : await pb.evaluate(NOW)));
  await sleep(4000);
  s = await sampleSync(pa, pb);
  check("next song in sync (< 500 ms)", s.b < 0.5 && s.diff < 0.5, `B ${ms(s.b)}, A↔B ${ms(s.diff)}`);

  // ================= 4. A taps an old itunes: card =================
  console.log("\n== itunes: card → catalog record ==");
  const rec = { id: `itunes:9${Date.now() % 1e8}`, name: "Blinding Lights", singer: "The Weeknd", image: "", song: "", youtubeQuery: "Blinding Lights The Weeknd", duration: 200 };
  await pa.evaluate(`window.__marrowJamPlayRecord(${JSON.stringify(rec)})`);
  const aI = await waitFor(pa, `(() => { const s = ${NOW}; return s.id === ${JSON.stringify(rec.id)} && s.videoId && s.playing && s.t > 0.3 && s; })()`, 45000);
  check("A: the itunes: card is matched on the device and plays", !!aI && devicePath(aI), JSON.stringify(aI ? { v: aI.videoId, src: aI.src.slice(0, 40) } : await pa.evaluate(NOW)));
  const canon = aI && (await waitFor(pa, `(() => { const j = ${JAM}; return j.jamSongId === 'yt:${aI.videoId}' && j.jamVideoId === '${aI.videoId}' && j; })()`, 8000));
  check("the Jam now carries the catalog record yt:<videoId> (not itunes:)", !!canon, JSON.stringify(await pa.evaluate(`(() => { const j = ${JAM}; return { id: j.jamSongId, v: j.jamVideoId }; })()`)));
  const srv = await api("GET", `jams/${token}`, undefined, a);
  check("…on the server too", srv.data?.state?.song?.id === `yt:${aI?.videoId}`, srv.data?.state?.song?.id);
  const bI = aI && (await waitFor(pb, `(() => { const s = ${NOW}; return s.videoId === '${aI.videoId}' && s.playing && s.t > 0.3 && s; })()`, 45000));
  // (B may have started matching the itunes: record itself before the catalog record arrived: same video, no restart)
  check("B plays that same catalog video on the device path", bI && devicePath(bI) && [`yt:${aI.videoId}`, rec.id].includes(bI.id), JSON.stringify(bI ? { id: bI.id, v: bI.videoId } : await pb.evaluate(NOW)));
  await sleep(4000);
  s = await sampleSync(pa, pb);
  check("itunes card → in sync (< 500 ms)", s.b < 0.5 && s.diff < 0.5, `B ${ms(s.b)}, A↔B ${ms(s.diff)}`);

  // ================= 5. a website member shares an itunes: record =================
  console.log("\n== website member (API) shares an itunes: record ==");
  await api("PATCH", `jams/${token}`, { everyoneControls: true }, a);
  const jc = await api("POST", `jams/${token}/join`, undefined, c);
  check("the website member joins (API)", jc.status === 200, jc.status);
  const webRec = { id: `itunes:8${Date.now() % 1e8}`, name: "Levitating", singer: "Dua Lipa", image: "", song: "", youtubeQuery: "Levitating Dua Lipa", duration: 203 };
  const st = await api("POST", `jams/${token}/state`, { song: webRec, positionMs: 0, playing: true }, c);
  check("…and shares an itunes: song", st.status === 200, st.status);
  const [aW, bW] = await Promise.all([
    waitFor(pa, `(() => { const s = ${NOW}; return s.id === ${JSON.stringify(webRec.id)} && s.videoId && s.playing && s.t > 0.3 && s; })()`, 45000),
    waitFor(pb, `(() => { const s = ${NOW}; return s.id === ${JSON.stringify(webRec.id)} && s.videoId && s.playing && s.t > 0.3 && s; })()`, 45000),
  ]);
  check("both app members match it on their device and play it (device path)", aW && bW && devicePath(aW) && devicePath(bW), JSON.stringify({ a: aW?.videoId, b: bW?.videoId }));
  check("…the same catalog video on both", aW && bW && aW.videoId === bW.videoId, `${aW?.videoId} / ${bW?.videoId}`);

  // ================= the rule =================
  console.log("\n== no official video API ==");
  check("A: no request to the official video API / IFrame player", !wa.forbidden.length, wa.forbidden.slice(0, 3).join(" | "));
  check("B: no request to the official video API / IFrame player", !wb.forbidden.length, wb.forbidden.slice(0, 3).join(" | "));
  const engines = await Promise.all([pa.evaluate(JAM), pb.evaluate(JAM)]);
  check("both engines stayed 'audio', no #ytPlayer iframe", engines.every((e) => e.engine === "audio") && !(await pa.evaluate(`!!document.querySelector('#ytPlayer iframe, iframe[src*="youtube"]')`)) && !(await pb.evaluate(`!!document.querySelector('#ytPlayer iframe, iframe[src*="youtube"]')`)));
  check("no Data API cache written", !(await pa.evaluate(`localStorage.getItem('youtubeVideoIdsLS2')`)) && !(await pb.evaluate(`localStorage.getItem('youtubeVideoIdsLS2')`)));

  await api("POST", `jams/${token}/end`, undefined, a);
  const errs = [...pa.logs, ...pb.logs].filter((l) => /^(error|EXC)/.test(l) && !/Failed to load resource|404|JAM_ENDED/.test(l));
  check("no errors in the console", !errs.length, errs.slice(0, 3).map((e) => e.slice(0, 160)).join(" | "));
} catch (e) {
  console.error(e);
  results.push(false);
} finally {
  browserA.close();
  browserB.close();
}
const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);
