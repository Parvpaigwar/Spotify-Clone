// Web mode (the website) keeps playing in a background tab, and autoplay goes on there (bug 2026-12-02: the music
// stopped as soon as another tab was in front).
//  1. Marrow's own song (<audio>): plays → another tab in front for > 20 s → still playing, time advanced →
//     jump to its last seconds while hidden → the next song starts while hidden.
//  2. A video song (IFrame player): same, with the video API search MOCKED (CDP Fetch answers
//     www.googleapis.com/youtube/v3/search + /videos with a fixed video id: no quota used).
// Chrome runs WITHOUT --autoplay-policy=no-user-gesture-required: one real mouse click gives the tab its user
// gesture, like a listener's first click.
// Run (dev server + Django, guests allowed):
//   APP=http://localhost:4280/ node --experimental-websocket test/web-background.mjs
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openPage, sleep } from "./cdp.mjs";

const APP = process.env.APP || "http://localhost:4280/";
const HIDDEN_S = Number(process.env.HIDDEN_S || 25);
const VIDEO = process.env.VIDEO || "dQw4w9WgXcQ"; // embeddable, 3:33
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const port = 9000 + Math.floor(Math.random() * 500);

const dir = mkdtempSync(join(process.env.SCRATCH || tmpdir(), "chrome-"));
const proc = spawn(CHROME, [
  "--headless=new", `--remote-debugging-port=${port}`, `--user-data-dir=${dir}`, "--no-first-run",
  "--no-default-browser-check", "--mute-audio", "--hide-scrollbars", "about:blank",
], { stdio: "ignore" });
for (let i = 0; i < 50; i++) {
  try { if ((await fetch(`http://127.0.0.1:${port}/json/version`)).ok) break; } catch {}
  await sleep(200);
}

let failed = 0, passed = 0;
const check = (name, ok, info = "") => { ok ? passed++ : failed++; console.log(`${ok ? "PASS" : "FAIL"} ${name}${info ? "  " + info : ""}`); };

const page = await openPage(port, { width: 1440, height: 900 });
// ---- mock the video API (no quota) ----
let searches = 0;
await page.send("Fetch.enable", { patterns: [{ urlPattern: "*://www.googleapis.com/youtube/v3/*" }] });
page.on(async (m) => {
  if (m.method !== "Fetch.requestPaused") return;
  const { requestId, request } = m.params;
  const isSearch = request.url.includes("/youtube/v3/search");
  if (isSearch) searches++;
  const body = isSearch
    ? { items: [{ id: { kind: "youtube#video", videoId: VIDEO }, snippet: { title: "Test lyrics", channelTitle: "Test official" } }] }
    : { items: [{ id: VIDEO, contentDetails: { duration: "PT3M33S" } }] };
  await page.send("Fetch.fulfillRequest", {
    requestId, responseCode: 200,
    responseHeaders: [{ name: "Content-Type", value: "application/json" }, { name: "Access-Control-Allow-Origin", value: "*" }],
    body: Buffer.from(JSON.stringify(body)).toString("base64"),
  }).catch(() => {});
});

const STATE = `(() => {
  const a = document.getElementById('audioPlayer');
  const h = JSON.parse(localStorage.getItem('playSongDataLS') || '[]');
  const yt = window.YT && window.YT.get && window.YT.get('ytPlayer');
  const panel = document.querySelector('[data-mode]');
  const video = panel && panel.dataset.mode === 'youtube' && yt && yt.getPlayerState;
  return {
    vis: document.visibilityState, id: String(h[h.length - 1]), engine: video ? 'video' : 'audio',
    playing: video ? yt.getPlayerState() === 1 : !a.paused && !a.ended,
    t: +(video ? yt.getCurrentTime() || 0 : a.currentTime || 0).toFixed(1),
    d: +(video ? yt.getDuration() || 0 : a.duration || 0).toFixed(0),
  };
})()`;
const state = () => page.evaluate(STATE);
const waitFor = async (fn, ms = 30000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { const s = await state().catch(() => null); if (s && fn(s)) return s; await sleep(500); }
  return null;
};

// another tab in front = Marrow hidden
let other = null;
const hide = async () => {
  other = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: "PUT" })).json();
  await fetch(`http://127.0.0.1:${port}/json/activate/${other.id}`);
  await sleep(500);
};
const show = async () => {
  if (other) await fetch(`http://127.0.0.1:${port}/json/close/${other.id}`);
  other = null;
  await page.send("Page.bringToFront");
  await sleep(500);
};

const clickCard = async (pred) => {
  const rect = await page.evaluate(`(() => {
    const ok = ${pred};
    const cards = [...document.querySelectorAll('.App__section-grid-item[data-song-id]')].filter((c) => ok(c.dataset.songId));
    const card = cards.find((c) => c.offsetParent && c.getBoundingClientRect().width > 40) || cards[0];
    if (!card) return null;
    card.scrollIntoView({ block: 'center' });
    const r = card.getBoundingClientRect();
    if (r.width < 40 || !card.offsetParent) { card.click(); return { id: card.dataset.songId, clicked: true }; }
    return { id: card.dataset.songId, x: r.x + r.width / 2, y: r.y + Math.min(r.height / 2, 60) };
  })()`);
  if (rect && !rect.clicked) await page.click(rect.x, rect.y);
  return rect?.id;
};

const backgroundRound = async (label, isTarget) => {
  const playing = await waitFor((s) => s.playing && s.t > 1, 45000);
  check(`${label}: plays`, !!playing && isTarget(playing), JSON.stringify(playing || (await state())));
  if (!playing) return;
  await hide();
  const h0 = await state();
  check(`${label}: Marrow tab is hidden`, h0.vis === "hidden", h0.vis);
  await sleep(HIDDEN_S * 1000);
  const h1 = await state();
  check(`${label}: still playing after ${HIDDEN_S} s in the background`, h1.playing && h1.id === h0.id, JSON.stringify(h1));
  check(`${label}: time advanced in the background`, h1.t - h0.t >= HIDDEN_S - 6, `${h0.t} → ${h1.t}`);
  // the song ends while hidden → the next one starts while hidden
  await page.evaluate(`(() => {
    const yt = window.YT && window.YT.get && window.YT.get('ytPlayer');
    const panel = document.querySelector('[data-mode]');
    if (panel && panel.dataset.mode === 'youtube' && yt) yt.seekTo(yt.getDuration() - 4, true);
    else { const a = document.getElementById('audioPlayer'); a.currentTime = a.duration - 4; }
  })()`);
  const next = await waitFor((s) => s.id !== h1.id && s.playing && s.t > 0.5, 60000);
  const after = next || (await state());
  check(`${label}: next song started in the background`, !!next && after.vis === "hidden", JSON.stringify(after));
  await show();
};

try {
  await page.goto(APP);
  await sleep(1000);
  await page.evaluate(`localStorage.clear(); localStorage.setItem('marrowModeLS', 'web')`);
  await page.goto(APP);
  const cards = await (async () => { for (let i = 0; i < 60; i++) { const n = await page.evaluate(`document.querySelectorAll('#onlineRows .App__section-grid-item[data-song-id]').length`).catch(() => 0); if (n) return n; await sleep(500); } return 0; })();
  check("web mode home has online cards", cards > 0, `${cards}`);
  // the listener's first gesture (a harmless Shift key press): the tab may start media from now on
  for (const type of ["rawKeyDown", "keyUp"]) await page.send("Input.dispatchKeyEvent", { type, key: "Shift", code: "ShiftLeft", windowsVirtualKeyCode: 16 });

  // 1. Marrow's own song (<audio>)
  // (a first visit shows Marrow's song 1 paused in the player bar: a real click on Play starts it)
  const own = (await state()).id;
  const play = await page.evaluate(`(() => { const r = document.querySelector('.pauseButton').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
  await page.click(play.x, play.y);
  console.log("own song:", own);
  await backgroundRound("own song", (s) => s.engine === "audio" && s.id === String(own));

  // 2. A video song (mocked search)
  const online = await clickCard(`(id) => id.startsWith('itunes:')`);
  console.log("video song:", online);
  await backgroundRound("video song", (s) => s.engine === "video" && s.id === String(online));
  check("video API search was mocked (no quota)", searches > 0, `${searches} mocked searches`);
} finally {
  const errors = page.logs.filter((l) => /EXC|did not start|Not starting/i.test(l));
  if (errors.length) console.log(errors.slice(-10).join("\n"));
  console.log(`\n${passed} passed, ${failed} failed`);
  proc.kill();
  process.exit(failed ? 1 : 0);
}
