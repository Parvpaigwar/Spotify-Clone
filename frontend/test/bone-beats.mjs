// Bone Beats (games/bone-beats/*): the rhythm game, desktop 1440×900 + phone 393×852, three sound sources:
//   app-local    App mode, one of Marrow's own songs   → 'live' analysis (AnalyserNode on the player)
//   app-catalog  App mode, a catalog song               → 'precomputed' analysis track
//   web          Web mode, a video song                 → 'synthetic' (falls back to a local song = live, if the
//                                                          video player can't run here)
// Each case: the game opens from an entry point (Profile page / Now Playing header / Home tile / song ⋮ menu); comets
// are scheduled from AudioAnalysisService.beats(); scripted key taps at the exact beat times give Perfect and taps
// 200 ms early give Miss; score / combo / accuracy follow; notes nobody tapped become Miss; frame-time + input
// latency stats; the playing <audio> is never interrupted by the game; seeking near the end → the song ends → the
// results screen (star ring) → the best score is saved locally and on the server for a logged-in throwaway user
// (e2e_beats_<time>, deleted afterwards); Dig again restarts the song from 0; Quit; Next song.
// Screenshots: test/out/bone-beats/. Needs the Angular dev server (APP) + Django on :8000.
// Run: APP=http://localhost:4306/ CDP_PORT=9540 node --experimental-websocket test/bone-beats.mjs [desktop|phone] [app-local|app-catalog|web]
import { writeFileSync, mkdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { launch, openPage, sleep } from "./cdp.mjs";

const APP = process.env.APP || "http://localhost:4306/";
const API = process.env.API || "http://localhost:8000/api/v1";
const OUT = new URL("./out/bone-beats/", import.meta.url).pathname;
const BACKEND = new URL("../../backend/", import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });
const args = process.argv.slice(2);
const sizes = args.filter((a) => a === "desktop" || a === "phone");
const cases = args.filter((a) => ["app-local", "app-catalog", "web"].includes(a));
const SIZES = sizes.length ? sizes : ["desktop", "phone"];
const CASES = cases.length ? cases : ["app-local", "app-catalog", "web"];
const browser = await launch(Number(process.env.CDP_PORT || 9540));
const results = [];
const perf = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`);
};
const stat = (list) => {
  if (!list?.length) return null;
  const s = [...list].sort((a, b) => a - b);
  const p = (q) => +s[Math.min(s.length - 1, Math.floor(s.length * q))].toFixed(2);
  return { n: s.length, median: p(0.5), p95: p(0.95), max: +s[s.length - 1].toFixed(2) };
};

// a throwaway account: the best score must reach the server too
const user = `e2e_beats_${Date.now().toString(36)}`;
const signup = await (await fetch(`${API}/auth/signup`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: user, password: "bones-and-beats-42" }) })).json();
const token = signup.token;
check("throwaway user created", !!token, user);

// which entry point opens the game in each run
const ENTRY = {
  "desktop:app-local": "profile",
  "desktop:app-catalog": "now-header",
  "desktop:web": "home-tile",
  "phone:app-local": "home-tile",
  "phone:app-catalog": "song-menu",
  "phone:web": "profile",
};

try {
  for (const size of SIZES) {
    const phone = size === "phone";
    for (const kase of CASES) {
      const tag = `${size}-${kase}`;
      const mode = kase === "web" ? "web" : "app";
      const page = await openPage(browser.port, phone ? { width: 393, height: 852, mobile: true } : { width: 1440, height: 900 });
      const waitFor = async (expr, ms = 20000) => {
        const end = Date.now() + ms;
        while (Date.now() < end) {
          const v = await page.evaluate(expr).catch(() => null);
          if (v) return v;
          await sleep(200);
        }
        return null;
      };
      const snap = async (name) => writeFileSync(`${OUT}${tag}-${name}.png`, Buffer.from(await page.screenshot(), "base64"));
      const bb = (expr) => page.evaluate(`(() => { const s = document.querySelector('.bb')?.__bb; return s ? (${expr}) : null; })()`);
      const current = () => page.evaluate(`(() => { const h = JSON.parse(localStorage.getItem('playSongDataLS') || '[]'); return String(h[h.length - 1]); })()`);

      await page.goto(APP);
      await sleep(400);
      await page.evaluate(`localStorage.clear(); localStorage.setItem('marrowModeLS', '${mode}'); localStorage.setItem('marrowTokenLS', '${token}'); localStorage.setItem('likedsongDataLS', JSON.stringify([2, 3, 4, 5, 6, 8, 9, 10]))`);
      await page.goto(APP);
      await waitFor(`document.querySelector('#youtubeBox') && JSON.parse(localStorage.getItem('playSongDataLS') || '[]').length`, 30000);
      await sleep(1500);
      if (!phone) await page.evaluate(`document.getElementById('youtubeBox').classList.contains('is-full') && document.querySelector('.App__now-size[data-size="half"]').click()`);

      // ---------- start a song (the game itself never starts one here) ----------
      let wantSource = "live";
      if (kase === "app-catalog") {
        wantSource = "precomputed";
        await page.evaluate(`(() => { const i = document.querySelector('#searchInput'); i.value = 'arijit singh tum hi ho'; i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
        const yt = await waitFor(`document.querySelector('.App__search-results [data-song-id^="yt:"]')?.dataset.songId`, 45000);
        if (!yt) { check(`${tag}: catalog search found a song`, false); page.close(); continue; }
        await page.evaluate(`document.querySelector('.App__search-results [data-song-id^="yt:"]').click()`);
        await waitFor(`(() => { const h = JSON.parse(localStorage.getItem('playSongDataLS')); return String(h[h.length - 1]).startsWith('yt:'); })()`, 20000);
        await page.evaluate(`(() => { const i = document.querySelector('#searchInput'); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
      } else if (kase === "web") {
        wantSource = "synthetic";
        // the website looks the video up with the video API (daily quota): this test pins a known embeddable video
        // in the app's own lookup cache, so it runs even when the quota is used up
        const card = await waitFor(`(() => { const c = document.querySelector('#onlineRows [data-song-id^="itunes:"]'); if (!c) return null; const m = JSON.parse(localStorage.getItem('youtubeVideoIdsLS2') || '{}'); m[c.dataset.songId] = 'dQw4w9WgXcQ'; localStorage.setItem('youtubeVideoIdsLS2', JSON.stringify(m)); c.click(); return c.dataset.songId; })()`, 30000);
        const video = card && (await waitFor(`document.getElementById('youtubeBox').dataset.mode === 'youtube' && (() => { try { return document.querySelector('#ytPlayer, iframe') && true; } catch { return false; } })()`, 20000));
        const vplaying = video && (await waitFor(`document.querySelector('.App__player-bar .pauseButton i, .pauseButton i')?.className.includes('pause')`, 20000));
        if (!vplaying) {
          console.log(`NOTE  ${tag}: no video player here (headless / API key); web mode with one of Marrow's own songs instead (live)`);
          wantSource = "live";
          await page.evaluate(`(() => { const b = document.querySelector('.likedSongsPlaylist .App__quick-link-play, .m-dial-tile.likedSongsPlaylist .m-dial-play'); if (b) b.click(); else document.querySelector('.pauseButton').click(); })()`);
        }
      } else {
        await page.evaluate(`(() => { const b = document.querySelector('.likedSongsPlaylist .App__quick-link-play, .m-dial-tile.likedSongsPlaylist .m-dial-play'); if (b) b.click(); else document.querySelector('.pauseButton').click(); })()`);
      }
      const engineAudio = wantSource !== "synthetic";
      const playing = engineAudio
        ? await waitFor(`(() => { const a = document.getElementById('audioPlayer'); return !a.paused && a.currentTime > 0.5 && a.currentSrc; })()`, 45000)
        : await waitFor(`document.querySelector('.pauseButton i')?.className.includes('pause') && 'video'`, 20000);
      check(`${tag}: a song plays`, !!playing, String(playing || "").replace(/^https?:\/\/[^/]+/, "").slice(0, 60));
      if (!playing) { page.close(); continue; }
      const songId = await current();

      // the playing element is watched for interruptions from here until the test itself seeks
      await page.evaluate(`(() => { const a = document.getElementById('audioPlayer'); window.__ev = []; window.__src = a.currentSrc; for (const e of ['pause', 'waiting', 'emptied', 'abort', 'stalled', 'error', 'seeking']) a.addEventListener(e, () => window.__ev.push(e + '@' + a.currentTime.toFixed(1))); })()`);

      // ---------- open the game ----------
      const entry = ENTRY[`${size}:${kase}`];
      if (entry === "profile") {
        await page.evaluate(`document.querySelector('.App__user').click()`);
        await waitFor(`!!document.getElementById('boneBeatsProfileRow')`, 8000);
        await page.evaluate(`document.getElementById('boneBeatsProfileRow').click()`);
      } else if (entry === "now-header") {
        await waitFor(`!document.getElementById('youtubeBox').hidden`);
        await page.evaluate(`document.querySelector('#youtubeBox .App__now-game').click()`);
      } else if (entry === "song-menu") {
        await page.evaluate(`document.querySelector('.function .music').click()`);
        await waitFor(`document.getElementById('youtubeBox').classList.contains('is-expanded')`);
        await sleep(400);
        const viaMenu = await page.evaluate(`(() => { const d = document.querySelector('#youtubeBox .App__song-dots'); if (!d || !d.getClientRects().length) return false; d.click(); return true; })()`);
        if (viaMenu) {
          await sleep(200);
          await page.evaluate(`[...document.querySelectorAll('#youtubeBox .App__song-menu [role=menuitem]')].find((b) => /Bone Beats/.test(b.textContent)).click()`);
        } else await page.evaluate(`document.querySelector('#youtubeBox .App__now-game').click()`);
      } else {
        // Home: the one Bone Beats tile
        // (Home on the home page reloads it: only when a page is open)
        await page.evaluate(`document.querySelector('section.ytm-view:not([hidden])') && document.getElementById('homebutton').click()`);
        const tile = await waitFor(`(() => { const t = document.querySelector('.bb-tile'); if (!t) return false; t.scrollIntoView({ block: 'center' }); return true; })()`, 20000);
        await sleep(500);
        if (tile) await snap("home-tile");
        await page.evaluate(`document.querySelector('.bb-tile').click()`);
      }
      const opened = await waitFor(`!!document.querySelector('.bb .bb-stage') && document.querySelector('.bb .bb-stage').getBoundingClientRect().height > 300`, 8000);
      const sheetDown = !phone || (await page.evaluate(`!document.getElementById('youtubeBox').classList.contains('is-expanded')`));
      check(`${tag}: the game opens from the ${entry}`, opened && sheetDown, `stage ${JSON.stringify(await page.evaluate(`(() => { const r = document.querySelector('.bb-stage')?.getBoundingClientRect(); return r && [Math.round(r.width), Math.round(r.height)]; })()`))}`);
      if (!opened) { await snap("not-opened"); page.close(); continue; }

      // ---------- intro: waits for the analysis, then Dig in ----------
      const ready = await waitFor(`(() => { const b = document.querySelector('.bb-start'); return b && !b.disabled && document.querySelector('.bb').__bb.source; })()`, 90000);
      check(`${tag}: intro ready (${wantSource})`, ready === wantSource || (wantSource === "live" && ready), `source ${ready}, state ${await bb("s.state()")}`);
      if (!ready) { await snap("not-ready"); page.close(); continue; }
      await page.evaluate(`document.querySelector('.bb-diff [data-diff="normal"]').click()`);
      await sleep(phone ? 1200 : 900);
      await snap("intro");
      if (wantSource === "live") await waitFor(`document.querySelector('.bb').__bb.beats() >= 4`, 20000); // the live tempo estimate needs a few onsets
      // ---------- tap-to-calibrate: 8 taps 40 ms after the beats → +40 ms; then exact taps must still be Perfect ----------
      // (on sources with fixed beats: a live tempo estimate re-phases early in a song, which the median absorbs for
      // a person but makes an exact check flaky)
      const calibrate = (!phone && kase === "web") || (phone && kase === "app-catalog");
      if (calibrate) {
        await page.evaluate(`[...document.querySelectorAll('.bb-latency .bb-btn')].find((b) => /calibrate/i.test(b.textContent)).click()`);
        await sleep(400);
        await snap("calibrate");
        const cal = await page.evaluate(`(async () => {
          const s = document.querySelector('.bb').__bb;
          let done = 0, last = 0;
          while (done < 8) {
            const now = s.heard();
            const t = s.beatList().find((b) => b > now + 0.15 && b > last + 0.3);
            if (t === undefined) { await new Promise((r) => setTimeout(r, 50)); continue; }
            for (;;) { const d = s.perfAt(t + 0.04) - performance.now(); if (d <= 8) { while (performance.now() < s.perfAt(t + 0.04)) {} break; } await new Promise((r) => setTimeout(r, Math.min(40, d - 6))); }
            window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true }));
            done++; last = t;
          }
          await new Promise((r) => setTimeout(r, 300));
          return document.querySelector('.bb-panel--cal .bb-title')?.textContent;
        })()`);
        await snap("calibrated");
        await page.evaluate(`[...document.querySelectorAll('.bb-panel--cal .bb-btn')].find((b) => /Use it/.test(b.textContent))?.click()`);
        await sleep(300);
        const off = await bb("s.offset()");
        check(`${tag}: tap-to-calibrate measures the delay`, Math.abs(off - 40) <= 10, `${cal} → offset ${off} ms ${JSON.stringify(await bb("s.calibration()"))}`);
        if (Math.abs(off - 40) > 10) await page.evaluate(`document.querySelector('.bb-panel--cal .bb-link')?.click()`);
      }
      await page.evaluate(`document.querySelector('.bb-start').click()`);
      const charted = await waitFor(`(() => { const s = document.querySelector('.bb').__bb; return s.state() === 'playing' && s.notes().length > 6 && s.notes().length; })()`, 25000);
      const chk = await bb(`(() => { const notes = s.notes(), beats = s.beatList(); const onGrid = notes.filter((t) => beats.some((b) => Math.abs(b - t) < 0.002)).length; const gaps = notes.slice(1, 40).map((t, i) => t - notes[i]).sort((a, b) => a - b); return { notes: notes.length, beats: beats.length, onGrid, gap: +gaps[gaps.length >> 1].toFixed(3), tempo: s.tempo(), first: notes.slice(0, 4), heard: +s.heard().toFixed(3), from: +s.round().from.toFixed(3), lead: s.lead() }; })()`);
      check(`${tag}: comets scheduled from the analysis beats`, charted && (chk.onGrid >= chk.notes * 0.99 || (wantSource === "live" && Math.abs(chk.gap - 60 / chk.tempo) < (60 / chk.tempo) * 0.1)) && chk.first[0] > chk.from + chk.lead * 0.9, JSON.stringify(chk));
      await sleep(2200);
      await snap("playing");

      // ---------- scripted taps: exact → Perfect, 200 ms early → Miss ----------
      // Taps are dispatched in the page at the exact moment (perfAt) of notes that are already on screen (a live
      // chart re-estimates the notes beyond the comets' lead, so only those are final).
      await page.evaluate(`window.__autoTap = async ({ count, off = 0, minPrevGap = 0, ms = 15000 }) => {
        const s = document.querySelector('.bb').__bb;
        const fire = () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true })); window.dispatchEvent(new KeyboardEvent('keyup', { key: ' ', code: 'Space', bubbles: true, cancelable: true })); };
        const done = [], end = performance.now() + ms;
        let last = -1;
        while (done.length < count && performance.now() < end && s.state() === 'playing') {
          const notes = s.notes(), states = s.noteStates(), now = s.heard(), lead = s.lead();
          let t = null;
          for (let i = 0; i < notes.length; i++) {
            const n = notes[i];
            if (n <= last + 0.05 || states[i] !== 0 || n < now + 0.12 + Math.abs(off) || n > now + lead * 0.9) continue;
            if (i && n - notes[i - 1] < minPrevGap) continue;
            t = n; break;
          }
          if (t === null) { await new Promise((r) => setTimeout(r, 30)); continue; }
          for (;;) {
            const d = s.perfAt(t + off) - performance.now();
            if (d <= 8) { while (performance.now() < s.perfAt(t + off)) {} break; }
            await new Promise((r) => setTimeout(r, Math.min(40, d - 6)));
          }
          fire();
          done.push(t);
          last = t;
        }
        return done;
      }; true`);
      const before = await bb("s.judgements.length");
      const exactTimes = await page.evaluate(`window.__autoTap({ count: 4 })`);
      const earlyTimes = await page.evaluate(`window.__autoTap({ count: 2, off: -0.18, minPrevGap: 0.38 })`);
      await sleep(400);
      const judged = await bb(`s.judgements.slice(${before})`);
      const find = (t) => judged.find((j) => Math.abs(j.t - t) < 0.002) || null;
      const exact = exactTimes.map(find), early = earlyTimes.map(find);
      check(`${tag}: taps at the exact beat times are Perfect${calibrate ? " (with the calibrated delay)" : ""}`, exact.length === 4 && exact.every((j) => j && j.j === "perfect"), JSON.stringify(exact));
      check(`${tag}: taps 180 ms early are Miss`, early.length === 2 && early.every((j) => j && j.j === "miss"), JSON.stringify(early));
      const round = await bb("s.round()");
      const hud = await page.evaluate(`({ score: document.querySelector('.bb-score')?.textContent, combo: document.querySelector('.bb-combo')?.textContent, acc: document.querySelector('.bb-acc')?.textContent, left: document.querySelector('.bb-count')?.textContent })`);
      check(`${tag}: score / combo / accuracy follow`, round.score >= 1200 && round.perfect >= 4 && hud.score === round.score.toLocaleString("en-US") && hud.left === String(round.pending) && hud.acc === `${round.accuracy}%`, JSON.stringify({ round: { score: round.score, combo: round.combo, best: round.bestCombo, p: round.perfect, g: round.good, m: round.miss, pending: round.pending, acc: round.accuracy }, hud }));
      // notes nobody tapped turn into Miss once they've passed
      await sleep(1500);
      const auto = await bb(`(() => { const st = s.noteStates(), n = s.notes(), now = s.heard(); let passed = 0, missed = 0; n.forEach((t, i) => { if (t < now - 0.2) { passed++; if (st[i] === 3 || st[i] === 1 || st[i] === 2) missed++; } }); return { passed, resolved: missed, pendingPassed: n.filter((t, i) => t < now - 0.2 && st[i] === 0).length }; })()`);
      check(`${tag}: untapped notes become Miss`, auto.passed > 0 && auto.pendingPassed === 0, JSON.stringify(auto));
      await snap("hits");

      // ---------- a real (CDP) tap on the stage: input latency ----------
      const box = await page.evaluate(`(() => { const r = document.querySelector('.bb-stage').getBoundingClientRect(); return { x: r.left + r.width * 0.25, y: r.top + r.height * 0.7 }; })()`);
      for (let i = 0; i < 6; i++) { await page.click(box.x, box.y); await sleep(160); }
      await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: " ", code: "Space", windowsVirtualKeyCode: 32 });
      await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: " ", code: "Space", windowsVirtualKeyCode: 32 });

      // ---------- frame time over 8 s of play (phones: 4× slower CPU) ----------
      await page.evaluate(`(() => { const s = document.querySelector('.bb').__bb; s.intervals.length = 0; s.drawMs.length = 0; window.__long = []; try { new PerformanceObserver((l) => l.getEntries().forEach((e) => window.__long.push(Math.round(e.duration)))).observe({ type: 'longtask' }); } catch {} })()`);
      const throttle = Number(process.env.CPU_THROTTLE || (phone ? 4 : 1));
      await page.send("Emulation.setCPUThrottlingRate", { rate: throttle });
      // keep tapping along (perfectly) under the throttle too: hits + effects are part of the cost
      const j0 = await bb("s.judgements.length");
      const tapped = await page.evaluate(`window.__autoTap({ count: 999, ms: 8000 })`);
      await page.send("Emulation.setCPUThrottlingRate", { rate: 1 });
      const t = await bb(`({ intervals: s.intervals.slice(), draw: s.drawMs.slice(), input: s.inputMs.slice(), toFrame: s.inputToFrameMs.slice(), long: window.__long, source: s.source, drawn: s.drawn(), j: s.judgements.slice(${j0}) })`);
      const iv = stat(t.intervals), dr = stat(t.draw);
      const throttledPerfect = tapped.filter((x) => t.j.some((j) => Math.abs(j.t - x) < 0.002 && j.j === "perfect")).length;
      const p = { view: tag, cpuThrottle: throttle, source: t.source, frames: iv?.n, fps: iv ? +(1000 / iv.median).toFixed(1) : 0, frameMs: iv, drawMs: dr, droppedShare: iv ? +((t.intervals.filter((d) => d > 25).length / iv.n) * 100).toFixed(1) : 0, longTasks: t.long.length, longestTask: t.long.length ? Math.max(...t.long) : 0, inputHandledMs: stat(t.input), inputToFrameMs: stat(t.toFrame), perfectUnderThrottle: `${throttledPerfect}/${tapped.length}`, deltasMs: stat(t.j.filter((j) => tapped.some((x) => Math.abs(j.t - x) < 0.002)).map((j) => Math.abs(j.delta))) };
      perf.push(p);
      console.log("      perf", JSON.stringify(p));
      check(`${tag}: smooth (median frame ≤ 20 ms, draw p95 < ${phone ? 12 : 6} ms)`, iv && iv.median <= 20 && dr.p95 < (phone ? 12 : 6));
      check(`${tag}: input → next frame ≤ 2 frames (median)`, p.inputToFrameMs && p.inputToFrameMs.median <= (phone ? 50 : 34), JSON.stringify(p.inputToFrameMs));

      // ---------- page hidden: the loop stops; notes that passed meanwhile are skipped, not missed ----------
      if (!phone && kase === "app-local") {
        const m0 = await bb("s.round().miss");
        await page.evaluate(`(() => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }); document.dispatchEvent(new Event('visibilitychange')); })()`);
        await sleep(300);
        const f0 = await bb("s.frames");
        await sleep(2500);
        const f1 = await bb("({ frames: s.frames, running: s.running })");
        await page.evaluate(`(() => { delete document.visibilityState; document.dispatchEvent(new Event('visibilitychange')); })()`);
        await sleep(600);
        const back = await bb("({ frames: s.frames, miss: s.round().miss, skipped: s.noteStates().filter((x) => x === 4).length })");
        check(`${tag}: page hidden → no frames; back → resumes, passed notes skipped (not missed)`, f1.frames === f0 && !f1.running && back.frames > f1.frames && back.skipped >= 3 && back.miss - m0 <= 1, JSON.stringify({ hiddenFrames: f1.frames - f0, ...back, missBefore: m0 }));
      }

      // ---------- the game never interrupted playback ----------
      const st = await page.evaluate(`(() => { const a = document.getElementById('audioPlayer'); return { paused: a.paused, sameSrc: a.currentSrc === window.__src, events: window.__ev, t: a.currentTime }; })()`);
      const sameSong = (await current()) === (await bb("s.round().song"));
      const videoPlaying = engineAudio || (await page.evaluate(`window.YT?.get?.('ytPlayer')?.getPlayerState?.() === 1`));
      check(`${tag}: playback never interrupted by the game`, sameSong && videoPlaying && (engineAudio ? !st.paused && st.sameSrc && !st.events.length : true), JSON.stringify({ ...(engineAudio ? st : { video: videoPlaying }), sameSong }));

      // ---------- end of the song → results ----------
      // (the TEST seeks near the end; the game skips the notes in between)
      const dur = await page.evaluate(`document.getElementById('audioPlayer').duration`);
      if (engineAudio && dur > 20) {
        await page.evaluate(`(() => { const a = document.getElementById('audioPlayer'); a.currentTime = a.duration - 7; })()`);
        await sleep(600);
        // tap the last few notes perfectly so there's a score to save
        page.evaluate(`window.__autoTap({ count: 999, ms: 9000 })`).catch(() => {});
      } else if (!engineAudio) {
        // the video player: seek it near its end through the IFrame API (YT.get on the #ytPlayer element)
        const seeked = await page.evaluate(`(() => { const p = window.YT?.get?.('ytPlayer'); if (!p?.getDuration) return false; p.seekTo(p.getDuration() - 7, true); return p.getDuration(); })()`);
        console.log(`      video seek: ${seeked}`);
        await sleep(800);
        page.evaluate(`window.__autoTap({ count: 999, ms: 9000 })`).catch(() => {});
      }
      const res = await waitFor(`(() => { const s = document.querySelector('.bb').__bb; return s.state() === 'results' && s.results(); })()`, 40000);
      check(`${tag}: results screen at the end of the song`, res && res.complete && res.songId === songId, JSON.stringify(res));
      await sleep(900);
      await snap("results");
      if (res) {
        const local = await page.evaluate(`JSON.parse(localStorage.getItem('boneBeatsLS') || '{}')[${JSON.stringify(songId)}]`);
        // (the best is per user: the same song played earlier by this account may hold a higher one)
        check(`${tag}: best score saved on this device`, local && local.best >= res.score && res.best >= res.score && (res.newBest ? local.best === res.score : res.best > res.score), JSON.stringify({ local, score: res.score, newBest: res.newBest }));
        await sleep(1500); // PreferencesService sends after 600 ms
        const server = await (await fetch(`${API}/me/preferences`, { headers: { Authorization: `Token ${token}` } })).json();
        const entry = server.preferences?.boneBeats?.[songId];
        check(`${tag}: best score saved for the user on the server`, entry && entry.best === res.best, JSON.stringify(entry));
        // the song moved on by itself; the game didn't stop it
        check(`${tag}: the next song plays on`, await waitFor(`!document.getElementById('audioPlayer').paused || document.querySelector('.pauseButton i')?.className.includes('pause')`, 10000));

        // Dig again: the same song from 0, a new round
        if (!phone || kase === "app-local") {
          await page.evaluate(`document.querySelector('.bb-again').click()`);
          const again = await waitFor(`(() => { const s = document.querySelector('.bb').__bb; const r = s.round(); const a = document.getElementById('audioPlayer'); const y = window.YT?.get?.('ytPlayer'); const t = ${engineAudio} ? (a.paused ? 99 : a.currentTime) : (y?.getPlayerState?.() === 1 ? y.getCurrentTime() : 99); return s.state() === 'playing' && r.song === ${JSON.stringify(songId)} && t < 8 && { t, from: r.from }; })()`, 30000);
          check(`${tag}: Dig again restarts the song from 0`, again && again.from < 3, JSON.stringify(again));
          // Quit → results (not saved), then Next song → another song + a new round
          await sleep(1500);
          await page.evaluate(`document.querySelector('.bb-quit').click()`);
          const q = await waitFor(`(() => { const s = document.querySelector('.bb').__bb; return s.state() === 'results' && s.results(); })()`, 5000);
          check(`${tag}: Quit shows the round's results (not saved)`, q && !q.complete && !q.newBest);
          await page.evaluate(`document.querySelector('.bb-next').click()`);
          const next = await waitFor(`(() => { const s = document.querySelector('.bb').__bb; const r = s.round(); return s.state() === 'playing' && r.song !== ${JSON.stringify(songId)} && r.song; })()`, 30000);
          check(`${tag}: Next song plays another song and starts a round`, !!next, String(next));
        }
      }
      // reduced motion: still playable, no shake (one desktop run)
      if (!phone && kase === "app-local") {
        await page.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
        await page.evaluate(`document.querySelector('.ytm-back')?.click()`);
        await sleep(300);
        await page.evaluate(`document.querySelector('.App__user').click()`);
        await waitFor(`!!document.getElementById('boneBeatsProfileRow')`, 8000);
        await page.evaluate(`document.getElementById('boneBeatsProfileRow').click()`);
        const red = await waitFor(`document.querySelector('.bb.is-reduced') && document.querySelector('.bb-start') && !document.querySelector('.bb-start').disabled`, 15000);
        check(`${tag}: reduced-motion mode`, !!red);
        await page.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "no-preference" }] });
      }

      const errors = page.logs.filter((l) => /^EXC|^error/.test(l) && !/favicon|ERR_|net::|403|404|Failed to load resource/.test(l));
      check(`${tag}: no exceptions`, errors.length === 0, errors.slice(0, 3).join(" | "));
      page.close();
    }
  }
} finally {
  writeFileSync(`${OUT}perf.json`, JSON.stringify(perf, null, 2));
  // delete the throwaway user
  try {
    execFileSync(`${BACKEND}venv/bin/python`, ["manage.py", "shell", "-c", `from accounts.models import User; print(User.objects.filter(username=${JSON.stringify(user)}).delete())`], { cwd: BACKEND, stdio: "pipe" });
    console.log(`      deleted ${user}`);
  } catch (e) {
    console.log(`WARN  could not delete ${user}: ${e.message}`);
  }
  browser.close();
}
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
