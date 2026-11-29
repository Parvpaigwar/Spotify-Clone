// Now Playing visualizer (now-playing/visualizer/*, core/audio-analysis.service.ts), desktop 1440×900 + phone 393×852:
//  web mode — a local song: the Visualizer tab / the song page hero open it, the canvas animates while playing and
//    stops when paused, the live analyser has energy while the <audio> keeps playing audibly (not muted, time
//    advancing), tapping an orbiting next song jumps to it, frame-time stats over 10 s of playback;
//    a web-mode video song (if the video API key works here) → synthetic source.
//  app mode — a catalog song: the precomputed analysis track is produced while the playing <audio> is never
//    interrupted (same src, no pause / waiting / emptied events, time keeps advancing).
// Screenshots: test/out/visualizer/. Needs the Angular dev server (APP) + Django on :8000.
// Run: APP=http://localhost:4305/ CDP_PORT=9530 node --experimental-websocket test/visualizer.mjs [desktop|phone] [web|app]
import { writeFileSync, mkdirSync } from "node:fs";
import { launch, openPage, sleep } from "./cdp.mjs";

const APP = process.env.APP || "http://localhost:4305/";
const OUT = new URL("./out/visualizer/", import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });
const args = process.argv.slice(2);
const SIZES = args.filter((a) => a === "desktop" || a === "phone");
const MODES = args.filter((a) => a === "web" || a === "app");
const sizes = SIZES.length ? SIZES : ["desktop", "phone"];
const modes = MODES.length ? MODES : ["web", "app"];
const browser = await launch(Number(process.env.CDP_PORT || 9530));
const results = [];
const perf = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`);
};

const stat = (list) => {
  if (!list.length) return null;
  const s = [...list].sort((a, b) => a - b);
  const p = (q) => +s[Math.min(s.length - 1, Math.floor(s.length * q))].toFixed(2);
  return { n: s.length, median: p(0.5), p95: p(0.95), max: +s[s.length - 1].toFixed(2) };
};

for (const size of sizes) {
  const phone = size === "phone";
  for (const mode of modes) {
    const tag = `${size}-${mode}`;
    const page = await openPage(browser.port, phone ? { width: 393, height: 852, mobile: true } : { width: 1440, height: 900 });
    const waitFor = async (expr, ms = 20000) => {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        const v = await page.evaluate(expr).catch(() => null);
        if (v) return v;
        await sleep(250);
      }
      return null;
    };
    const snap = async (name) => writeFileSync(`${OUT}${tag}-${name}.png`, Buffer.from(await page.screenshot(), "base64"));
    const viz = (expr) => page.evaluate(`(() => { const s = document.querySelector('.App__viz').__viz; return ${expr}; })()`);
    const audio = (expr) => page.evaluate(`(() => { const a = document.getElementById('audioPlayer'); return ${expr}; })()`);
    // the panel has no tab row: panes come from the player bar's equalizer-bars menu
    const pickTab = async (tab) => {
      if (phone) {
        // phones: no panes, the sheet header's visualizer button toggles the hero at the top of the sheet
        await page.evaluate(`(() => { const b = document.querySelector('.App__now-viz-btn'); if (b.classList.contains('is-on') !== ${tab === "viz"}) b.click(); })()`);
        await sleep(120);
        return;
      }
      await page.evaluate(`document.querySelector('.App__now-menu-toggle').click()`);
      await sleep(120);
      await page.evaluate(`document.querySelector('.App__now-menu-item[data-tab="${tab}"]').click()`);
      await sleep(120);
    };
    const vizRect = () => page.evaluate(`(() => { const r = document.querySelector('.App__viz').getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height), x: Math.round(r.left), y: Math.round(r.top) }; })()`);

    await page.goto(APP);
    await sleep(500);
    await page.evaluate(`localStorage.clear(); localStorage.setItem('marrowModeLS', '${mode}'); localStorage.setItem('likedsongDataLS', JSON.stringify([2, 3, 4, 5, 6, 8, 9, 10]))`);
    await page.goto(APP);
    await waitFor(`document.querySelector('#youtubeBox') && JSON.parse(localStorage.getItem('playSongDataLS') || '[]').length`, 30000);
    await sleep(1500);
    if (!phone) await page.evaluate(`document.getElementById('youtubeBox').classList.contains('is-full') && document.querySelector('.App__now-size[data-size="half"]').click()`);

    // ---------- start a song ----------
    if (mode === "web") {
      // Liked Songs (Marrow's own files) → a context queue for the orbiters
      const liked = await page.evaluate(`(() => { const b = document.querySelector('.likedSongsPlaylist .App__quick-link-play, .m-dial-tile.likedSongsPlaylist .m-dial-play'); if (b) { b.click(); return true; } return false; })()`);
      if (!liked) await page.evaluate(`document.querySelector('.pauseButton').click()`);
    } else {
      await page.evaluate(`(() => { const i = document.querySelector('#searchInput'); i.value = 'arijit singh tum hi ho'; i.dispatchEvent(new Event('input', { bubbles: true })); i.form ? i.form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })) : i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
      const yt = await waitFor(`document.querySelector('.App__search-results [data-song-id^="yt:"]')?.dataset.songId`, 45000);
      check(`${tag}: catalog search found a song`, !!yt, yt || "");
      if (!yt) { page.close(); continue; }
      await page.evaluate(`document.querySelector('.App__search-results [data-song-id^="yt:"]').click()`);
      await waitFor(`(() => { const h = JSON.parse(localStorage.getItem('playSongDataLS')); return String(h[h.length - 1]).startsWith('yt:'); })()`, 20000);
    }
    const playing = await waitFor(`(() => { const a = document.getElementById('audioPlayer'); return !a.paused && a.currentTime > 0.5 && a.currentSrc; })()`, 45000);
    check(`${tag}: a song plays through <audio>`, !!playing, String(playing || "").replace(/^https?:\/\/[^/]+/, "").slice(0, 60));
    if (!playing) { page.close(); continue; }

    // app mode: watch the playing element for any interruption from the moment the visualizer opens
    await page.evaluate(`(() => { const a = document.getElementById('audioPlayer'); window.__vizAudioEvents = []; window.__vizSrc = a.currentSrc; for (const e of ['pause', 'waiting', 'emptied', 'abort', 'stalled', 'error']) a.addEventListener(e, () => window.__vizAudioEvents.push(e + '@' + a.currentTime.toFixed(1))); })()`);

    // ---------- open the Visualizer tab ----------
    if (phone) {
      await page.evaluate(`document.querySelector('.function .music').click()`);
      await waitFor(`document.getElementById('youtubeBox').classList.contains('is-expanded')`);
      await sleep(400);
    } else {
      await waitFor(`!document.getElementById('youtubeBox').hidden`);
    }
    await pickTab("viz");
    if (phone) await page.evaluate(`document.querySelector('.App__viz').scrollIntoView({ block: 'start' })`);
    await sleep(600);
    const r = await vizRect();
    check(`${tag}: the Visualizer tab shows the visualizer`, r.w > 300 && r.h > 300, JSON.stringify(r));
    await sleep(1500); // the page is still busy starting up (home rows, covers) right after the first song
    const f0 = await viz("s.frames");
    await sleep(2000);
    const f1 = await viz("s.frames");
    check(`${tag}: the canvas animates while playing`, f1 - f0 > 40, `${f1 - f0} frames in 2 s, source ${await viz("s.source")}`);

    if (mode === "web") {
      const live = await waitFor(`(() => { const s = document.querySelector('.App__viz').__viz; return s.source === 'live' && s.analysis.liveEnergy > 0.02 && s.analysis.liveEnergy; })()`, 10000);
      const t0 = await audio("a.currentTime");
      await sleep(1500);
      const a = await audio("({ t: a.currentTime, muted: a.muted, volume: a.volume, paused: a.paused, cors: a.crossOrigin })");
      check(`${tag}: live analyser has energy`, !!live, `energy ${live}`);
      console.log("      live beat estimate", JSON.stringify(await viz("({ beats: s.beats(), tempo: s.tempo() })")));
      check(`${tag}: the routed <audio> keeps playing, not muted`, a.t - t0 > 1 && !a.muted && a.volume > 0 && !a.paused, JSON.stringify({ ...a, advanced: +(a.t - t0).toFixed(2) }));
    } else {
      const ready = await waitFor(`(() => { const s = document.querySelector('.App__viz').__viz; return s.analysis.trackState === 'ready' && s.source === 'precomputed' && JSON.stringify(s.analysis.timing); })()`, 90000);
      check(`${tag}: precomputed analysis track produced`, !!ready, ready || JSON.stringify(await viz("s.analysis")));
      const t0 = await audio("a.currentTime");
      await sleep(1500);
      const st = await page.evaluate(`(() => { const a = document.getElementById('audioPlayer'); return { t: a.currentTime, paused: a.paused, sameSrc: a.currentSrc === window.__vizSrc, events: window.__vizAudioEvents, cors: a.crossOrigin }; })()`);
      const api = await viz("({ beats: s.beats(), tempo: s.tempo() })");
      check(`${tag}: analysis API: beat list + tempo from the track`, api.beats > 20 && api.tempo > 60 && api.tempo < 200, JSON.stringify(api));
      check(`${tag}: the playing audio was not interrupted`, st.t - t0 > 1 && !st.paused && st.sameSrc && !st.events.length, JSON.stringify(st));
    }
    await snap("tab");

    // ---------- frame timing over 10 s of playback ----------
    await page.evaluate(`(() => { const s = document.querySelector('.App__viz').__viz; s.intervals.length = 0; s.drawMs.length = 0; window.__long = []; try { new PerformanceObserver((l) => l.getEntries().forEach((e) => window.__long.push(Math.round(e.duration)))).observe({ type: 'longtask' }); } catch {} })()`);
    const throttle = Number(process.env.CPU_THROTTLE || (phone ? 4 : 1)); // phones: a mid-range Android CPU (as test/home-perf.mjs)
    await page.send("Emulation.setCPUThrottlingRate", { rate: throttle });
    await sleep(10000);
    await page.send("Emulation.setCPUThrottlingRate", { rate: 1 });
    const timing = await page.evaluate(`(() => { const s = document.querySelector('.App__viz').__viz; return { intervals: s.intervals.slice(), draw: s.drawMs.slice(), long: window.__long, source: s.source }; })()`);
    const iv = stat(timing.intervals), dr = stat(timing.draw);
    const dropped = timing.intervals.filter((d) => d > 25).length;
    const p = { view: `${tag}-tab`, cpuThrottle: throttle, source: timing.source, frames: iv?.n, fps: iv ? +(1000 / iv.median).toFixed(1) : 0, frameMs: iv, drawMs: dr, droppedShare: iv ? +((dropped / iv.n) * 100).toFixed(1) : 0, longTasks: timing.long.length, longestTask: timing.long.length ? Math.max(...timing.long) : 0 };
    perf.push(p);
    console.log("      perf", JSON.stringify(p));
    check(`${tag}: smooth (median frame ≤ 20 ms, draw p95 < ${phone ? 12 : 6} ms)`, iv && iv.median <= 20 && dr.p95 < (phone ? 12 : 6));

    // ---------- tap an orbiting next song ----------
    if (mode === "web") {
      const orbit = await viz("s.orbiters()[0]");
      if (orbit && orbit.x > 0) {
        const before = await page.evaluate(`(() => { const h = JSON.parse(localStorage.getItem('playSongDataLS')); return String(h[h.length - 1]); })()`);
        const rr = await vizRect();
        const o2 = await viz(`s.orbiters().find((o) => String(o.id) === ${JSON.stringify(String(orbit.id))})`); // where it is now
        await page.click(rr.x + o2.x, rr.y + o2.y);
        const after = await waitFor(`(() => { const h = JSON.parse(localStorage.getItem('playSongDataLS')); const c = String(h[h.length - 1]); return c !== ${JSON.stringify(before)} && c; })()`, 8000);
        check(`${tag}: tapping an orbiting next song plays it`, after === String(orbit.id), `${before} → ${after} (orbiter ${orbit.id})`);
        await waitFor(`!document.getElementById('audioPlayer').paused`, 15000);
      } else check(`${tag}: next songs orbit the disc`, false, JSON.stringify(orbit));
    }

    // ---------- pause: the canvas stops ----------
    await page.evaluate(`document.querySelector('.pauseButton').click()`);
    await sleep(2500);
    const p0 = await viz("s.frames");
    await sleep(1200);
    const p1 = await viz("({ frames: s.frames, running: s.running })");
    check(`${tag}: stops drawing when paused`, p1.frames === p0 && !p1.running, `${p1.frames - p0} frames while paused`);
    await snap("paused");
    await page.evaluate(`document.querySelector('.pauseButton').click()`);
    await waitFor(`!document.getElementById('audioPlayer').paused`, 10000);

    // ---------- desktop: the song page hero ----------
    if (!phone) {
      await page.evaluate(`document.querySelector('.App__now-size[data-size="full"]').click()`);
      await sleep(500);
      const toggled = await page.evaluate(`(() => { const b = document.querySelector('#youtubeBox .App__viz-toggle'); const r = b.getBoundingClientRect(); if (r.width < 20) return false; b.click(); return true; })()`);
      await sleep(900);
      const hr = await vizRect();
      check(`${tag}: the cover's toggle opens the full-bleed hero`, toggled && hr.w > 1000 && hr.h > 400, JSON.stringify(hr));
      const h0 = await viz("s.frames");
      await sleep(1000);
      check(`${tag}: the hero animates`, (await viz("s.frames")) - h0 > 30);
      await snap("hero");
      await page.evaluate(`(() => { const s = document.querySelector('.App__viz').__viz; s.intervals.length = 0; s.drawMs.length = 0; window.__long = []; })()`);
      await sleep(10000);
      const t2 = await page.evaluate(`(() => { const s = document.querySelector('.App__viz').__viz; return { intervals: s.intervals.slice(), draw: s.drawMs.slice(), long: window.__long, source: s.source }; })()`);
      const iv2 = stat(t2.intervals), dr2 = stat(t2.draw);
      const p2 = { view: `${tag}-hero`, source: t2.source, frames: iv2?.n, fps: iv2 ? +(1000 / iv2.median).toFixed(1) : 0, frameMs: iv2, drawMs: dr2, droppedShare: iv2 ? +((t2.intervals.filter((d) => d > 25).length / iv2.n) * 100).toFixed(1) : 0, longTasks: t2.long.length, longestTask: t2.long.length ? Math.max(...t2.long) : 0 };
      perf.push(p2);
      console.log("      perf", JSON.stringify(p2));
      await page.evaluate(`document.querySelector('#youtubeBox .App__viz-close').click()`);
      await sleep(400);
      check(`${tag}: closing the hero brings the cover back`, (await vizRect()).w === 0 && (await page.evaluate(`document.querySelector('#nowCover').getBoundingClientRect().width > 100`)));
      await page.evaluate(`document.querySelector('.App__now-size[data-size="half"]').click()`);
      await sleep(400);
      // off screen (Lyrics tab): nothing draws
      await pickTab("lyrics");
      await sleep(600);
      const o0 = await viz("s.frames");
      await sleep(1000);
      check(`${tag}: hidden visualizer draws nothing`, (await viz("s.frames")) === o0);
    }

    // ---------- prefers-reduced-motion: static rings + a gentle pulse at a low frame rate ----------
    if (mode === "web" && !phone) {
      await pickTab("viz");
      await page.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
      await sleep(1200);
      const m0 = await viz("s.frames");
      await sleep(2000);
      const m1 = await viz("s.frames");
      check(`${tag}: reduced motion draws slowly (≤ 20 fps)`, m1 - m0 > 5 && m1 - m0 <= 40, `${m1 - m0} frames in 2 s`);
      await snap("reduced-motion");
      await page.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "no-preference" }] });
    }

    // ---------- web mode: a video song → synthetic ----------
    if (mode === "web" && !phone && process.env.VIDEO !== "0") {
      await pickTab("viz");
      const card = await waitFor(`(() => { const c = document.querySelector('#onlineRows [data-song-id^="itunes:"]'); if (!c) return null; c.click(); return c.dataset.songId; })()`, 30000);
      if (card) { await sleep(800); await pickTab("viz"); } // a new song brings the panel back to the lyrics
      const engine = card && (await waitFor(`(() => { const s = document.querySelector('.App__viz').__viz; return s.source === 'synthetic' && document.getElementById('youtubeBox').dataset.mode === 'youtube' && s.source; })()`, 25000));
      if (engine) {
        check(`${tag}: a video song reacts with the synthetic source`, true, card);
        await sleep(1500);
        await snap("video-synthetic");
      } else console.log(`SKIP  ${tag}: video song (no video player here: ${await viz("s.source")}, mode ${await page.evaluate(`document.getElementById('youtubeBox').dataset.mode`)})`);
    }

    const errors = page.logs.filter((l) => /^EXC|^error/.test(l));
    check(`${tag}: no exceptions`, errors.length === 0, errors.slice(0, 3).join(" | "));
    console.log("      log", page.logs.filter((l) => /\[analysis\]/.test(l)).join(" | "));
    page.close();
  }
}

writeFileSync(`${OUT}perf.json`, JSON.stringify(perf, null, 2));
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
browser.close();
process.exit(failed.length ? 1 : 0);
