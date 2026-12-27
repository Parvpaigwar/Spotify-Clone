// Play from earbuds / the notification after a pause (user report on APK 1.1.1 / 1.2.0: "sometimes nothing starts").
// Two remote-control paths, each driven the way the phone / browser drives them:
//   A. "native": window.__marrowMediaMock stands in for the Android plugin MarrowMedia (dev builds); the test sends
//      its "action" events (play / pause / playpause = the earbuds key / nexttrack, with the press time `at`) and reads
//      what the app reports back for the lock screen / notification (setPlaybackState).
//   B. "web": the navigator.mediaSession action handlers (website, desktop media keys, iOS).
// Cases: pause → play at the same second; earbuds play-pause key both ways; Play while already playing (notification
// out of step) re-reports "playing"; Pause while the song re-buffers mid-song, then Play → same song, same second
// (used to forget the song → restart from 0:00); a page frozen while paused; expired link (CDP Fetch answers the old
// googlevideo link with 403 after the pause, its buffer dropped); a long pause (clock + 7 h, link expired); a stale
// press kept by the plugin during a reload is ignored; Play right after Next while the next song is still loading.
// Run (App mode, a dev server with the /__yt proxy):
//   APP=http://localhost:4394/ node --experimental-websocket test/resume-remote.mjs       (MOBILE=1 for a phone)
import { launch, openPage, sleep } from "./cdp.mjs";
const APP = process.env.APP || "http://localhost:4394/";
const MOBILE = process.env.MOBILE === "1";
const PORT = Number(process.env.CDP_PORT || (MOBILE ? 9706 : 9705));
const browser = await launch(PORT);
const init = `(() => {
  const now = Date.now; window.__clockShift = 0; Date.now = () => now() + window.__clockShift;
  // B: remember the page's media-session handlers
  window.__msH = {};
  if (navigator.mediaSession) { const o = navigator.mediaSession.setActionHandler.bind(navigator.mediaSession);
    navigator.mediaSession.setActionHandler = (a, f) => { window.__msH[a] = f; return o(a, f); }; }
  // A: the Android plugin, mocked (only when this tab asked for it)
  if (sessionStorage.getItem('rrMock') === '1') {
    const cbs = {}; const calls = [];
    window.__mm = { calls, emit: (ev, data) => (cbs[ev] || []).forEach((cb) => cb(data)), states: () => calls.filter((c) => c.m === 'setPlaybackState').map((c) => c.o.state) };
    window.__marrowMediaMock = {
      setMetadata: async (o) => { calls.push({ m: 'setMetadata', o }); },
      setPlaybackState: async (o) => { calls.push({ m: 'setPlaybackState', o }); },
      setPositionState: async (o) => { calls.push({ m: 'setPositionState', o }); },
      addListener: async (ev, cb) => { (cbs[ev] = cbs[ev] || []).push(cb); return { remove: async () => {} }; },
      // APKs after 1.3.1: battery status + Android's "let it run in the background" dialog (here: always says yes)
      batteryStatus: async () => { calls.push({ m: 'batteryStatus' }); return { ignoring: !!window.__mmIgnoring }; },
      requestBatteryExemption: async () => { calls.push({ m: 'requestBatteryExemption' }); window.__mmIgnoring = true; return { ignoring: true }; },
    };
  }
})()`;
const page = await openPage(browser.port, { width: MOBILE ? 400 : 1440, height: MOBILE ? 850 : 900, mobile: MOBILE, init });
let fails = 0, passes = 0;
const check = (name, ok, detail = "") => { ok ? passes++ : fails++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`); };
const waitFor = async (expr, ms = 30000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await page.evaluate(expr).catch(() => null); if (v) return v; await sleep(300); } return null; };
const STATE = `(() => { const a = document.getElementById('audioPlayer'); const h = JSON.parse(localStorage.getItem('playSongDataLS') || '[]');
  return { id: String(h[h.length - 1]), src: a.getAttribute('src') || '', t: +a.currentTime.toFixed(1), paused: a.paused, rs: a.readyState,
    bar: document.body.classList.contains('is-playing') }; })()`;
const short = (s) => s && JSON.stringify({ ...s, src: ((/[?&]id=([^&]+)/.exec(s.src) || [])[1] || s.src.slice(0, 30)) });
const playingFrom = (id, minT) => `(() => { const s = ${STATE}; return s.id === ${JSON.stringify(id)} && !s.paused && s.t > ${minT} && s.bar && s; })()`;
const lastState = () => page.evaluate(`(window.__mm ? window.__mm.states() : []).slice(-1)[0] || null`);

let gvHandler = null; // CDP Fetch: what to do with googlevideo requests (null = let them through)
page.on((m) => {
  if (m.method !== "Fetch.requestPaused") return;
  const r = gvHandler && gvHandler(m.params.request.url);
  if (r === 403) page.send("Fetch.fulfillRequest", { requestId: m.params.requestId, responseCode: 403, body: "" }).catch(() => {});
  else page.send("Fetch.continueRequest", { requestId: m.params.requestId }).catch(() => {});
});
await page.send("Network.setCacheDisabled", { cacheDisabled: true });

async function phase(kind) {
  const P = kind === "native" ? "A" : "B";
  const press = (action, extra = "") =>
    kind === "native"
      ? page.evaluate(`window.__mm.emit('action', { action: ${JSON.stringify(action)}, at: Date.now()${extra} })`)
      : page.evaluate(`window.__msH[${JSON.stringify(action)}] && window.__msH[${JSON.stringify(action)}]({ action: ${JSON.stringify(action)} })`);
  await page.goto(APP); await sleep(1000);
  await page.evaluate(`localStorage.clear(); localStorage.setItem('marrowModeLS', 'app'); sessionStorage.setItem('rrMock', ${JSON.stringify(kind === "native" ? "1" : "0")})`);
  await page.goto(APP);
  check(`${P}: remote controls wired`, await waitFor(kind === "native" ? `!!window.__mm && typeof window.__marrowMediaAction === 'function'` : `typeof window.__msH.play === 'function'`, 20000));
  await waitFor(`document.querySelectorAll('#onlineRows .App__section-grid-item[data-song-id]').length`, 45000);
  await page.evaluate(`document.querySelector('#onlineRows .App__section-grid-item[data-song-id]').click()`);
  const first = await waitFor(`(() => { const s = ${STATE}; return !s.paused && s.t > 3 && s; })()`, 45000);
  check(`${P}: song plays`, !!first, short(first));
  if (!first) { console.log(page.logs.slice(-25).join("\n")); return; }
  const song = first.id;
  if (kind === "native") check(`${P}: lock screen told "playing"`, (await lastState()) === "playing", await lastState());

  const pauseHere = async (label, how = "pause") => {
    await press(how);
    const p = await waitFor(`(() => { const s = ${STATE}; return s.paused && !s.bar && s; })()`, 6000);
    check(`${P}${label}: remote ${how} pauses`, !!p, short(p || (await page.evaluate(STATE))));
    await sleep(1000);
    return await page.evaluate(STATE);
  };
  const resumeCheck = async (label, paused, how = "play", ms = 15000, freshLink = false) => {
    const t0 = Date.now();
    await press(how);
    const r = await waitFor(playingFrom(song, paused.t - 0.5), ms);
    const took = (Date.now() - t0) / 1000;
    // Without a dead link it continues the paused element at once (no new lookup): within 3 s
    const ok = !!r && Math.abs(r.t - paused.t) < 4 && (freshLink ? r.src !== paused.src : took < 3);
    check(`${P}${label}: remote ${how} → same song at the same second${freshLink ? " (fresh link)" : ", at once"}`, ok,
      `paused ${paused.t} → ${short(r || (await page.evaluate(STATE)))} in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    if (kind === "native" && ok) check(`${P}${label}: lock screen told "playing" again`, !!(await waitFor(`window.__mm.states().slice(-1)[0] === 'playing'`, 3000)));
    return r;
  };

  // 1. plain pause → play
  let paused = await pauseHere("1");
  if (kind === "native") check(`${P}1: lock screen told "paused"`, (await lastState()) === "paused", await lastState());
  await resumeCheck("1", paused);

  // 2. the earbuds' play-pause key (native only): decided from what really plays
  if (kind === "native") {
    paused = await pauseHere("2", "playpause");
    await resumeCheck("2", paused, "playpause");
    // 3. notification out of step: it showed Play while the song plays → Play keeps playing and fixes the notification
    const before = await page.evaluate(`window.__mm.states().length`);
    await press("play");
    await sleep(800);
    const s3 = await page.evaluate(STATE);
    const re = await page.evaluate(`window.__mm.states().slice(${before})`);
    check(`${P}3: Play while playing keeps playing and re-reports "playing"`, !s3.paused && s3.bar && re.includes("playing"), `${short(s3)} reported ${JSON.stringify(re)}`);
  }

  // 4. Pause while the song re-buffers mid-song (the ring spins), then Play
  await page.evaluate(`document.getElementById('audioPlayer').dispatchEvent(new Event('waiting'))`);
  await waitFor(`document.querySelector('.pauseButton.is-loading')`, 3000);
  paused = await pauseHere("4");
  await resumeCheck("4", paused);

  // 5. the page was frozen while paused (Android freezes background pages), Play after it thaws
  paused = await pauseHere("5");
  await page.send("Page.setWebLifecycleState", { state: "frozen" }).catch((e) => console.log("freeze:", e.message));
  await sleep(4000);
  await page.send("Page.setWebLifecycleState", { state: "active" }).catch(() => {});
  await resumeCheck("5", paused);

  // 6. expired / refused link: after the pause the old googlevideo link answers 403 and the element must fetch again
  paused = await pauseHere("6");
  const deadId = (/[?&]id=([^&]+)/.exec(paused.src) || [])[1];
  const deadExpire = (/[?&]expire=(\d+)/.exec(paused.src) || [])[1];
  let refused = 0;
  gvHandler = (u) => (u.includes(`expire=${deadExpire}`) && u.includes(`id=${deadId}`) ? (refused++, 403) : null);
  await page.send("Fetch.enable", { patterns: [{ urlPattern: "*/__yt/gv/*" }] });
  await page.evaluate(`(() => { const a = document.getElementById('audioPlayer'); const t = a.currentTime; a.load(); a.addEventListener('loadedmetadata', () => (a.currentTime = t), { once: true }); })()`);
  await sleep(1500);
  await resumeCheck("6", paused, "play", 40000, true);
  // Since the stutter fix (2026-12-14) a song that is already fully in the in-memory byte cache needs no request to the
  // old link at all, so 0 refused requests is fine; the resume itself is checked above.
  console.log(`info  ${P}6: requests to the refused old link: ${refused} (0 = the song was already in memory)`);
  gvHandler = null;
  await page.send("Fetch.disable").catch(() => {});

  // 7. long pause: hours later the link has expired (clock + 7 h; the player is still shown: hidden only after 60 min
  //    paused in real time) → Play gets a fresh link before trying
  paused = await pauseHere("7");
  await page.evaluate(`window.__clockShift = 7 * 3600e3`);
  await resumeCheck("7", paused, "play", 30000, true);

  // 8. a press kept by the plugin while the page reloaded (pressed before this page started), delivered late: ignored
  //    (native only). Pressed before the page existed = not a press that waited through a sleep (see 10).
  await page.evaluate(`window.__clockShift = 0`);
  if (kind === "native") {
    paused = await pauseHere("8");
    await press("play", ", at: Math.min(Date.now() - 60000, performance.timeOrigin - 1000)");
    await sleep(2500);
    const s8 = await page.evaluate(STATE);
    check(`${P}8: a Play kept across a reload (60 s+ old) is ignored`, s8.paused && !s8.bar, short(s8));
    await resumeCheck("8", paused);
  }

  // 10–12 (native only): the phone put the app to sleep while paused (2026-12-27 report: Play on the earbuds after
  // 5–10 min paused did nothing until the app was opened). Simulated: the clock jumps minutes ahead while the page is
  // frozen (CDP), then the press that waited arrives with its real (old) press time.
  if (kind === "native") {
    const sleepFor = async (ms) => {
      await page.evaluate(`window.__clockShift += ${ms}`);
      await page.send("Page.setWebLifecycleState", { state: "frozen" }).catch((e) => console.log("freeze:", e.message));
      await sleep(1500);
      await page.send("Page.setWebLifecycleState", { state: "active" }).catch(() => {});
    };
    const lastDid = () => page.evaluate(`(window.__marrowMediaLog || []).slice(-1).map((e) => e.did)[0] || ''`);
    // 10. asleep 4 min, the earbuds' play-pause pressed 2 min ago, twice (both waited): plays once, at the same second
    paused = await pauseHere("10");
    await sleepFor(4 * 60e3);
    const t0 = Date.now();
    await page.evaluate(`(() => { const at = Date.now() - 120000; window.__mm.emit('action', { action: 'playpause', at }); window.__mm.emit('action', { action: 'playpause', at: at + 400 }); })()`);
    const r10 = await waitFor(playingFrom(song, paused.t - 0.5), 15000);
    check(`${P}10: a Play that waited 2 min while the app slept still plays (same second)`, !!r10 && Math.abs(r10.t - paused.t) < 4,
      `paused ${paused.t} → ${short(r10 || (await page.evaluate(STATE)))} in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    const dids = await page.evaluate(`(window.__marrowMediaLog || []).slice(-2).map((e) => e.did)`);
    check(`${P}10: the second waiting press counts as the same burst (no pause)`, dids[0]?.startsWith('late: ') && dids[1] === 'late: same burst', JSON.stringify(dids));
    await sleep(1500); // the playback log is saved to localStorage once a second
    const plog = await page.evaluate(`JSON.parse(localStorage.getItem('marrowPlayLogLS') || '[]').filter((e) => e.k === 'media').map((e) => e.m).slice(-6)`);
    check(`${P}10: playback log shows the sleep and the late press`, plog.some((m) => /page was asleep \d+ s/.test(m)) && plog.some((m) => /press playpause 120 s late \(page was asleep\)/.test(m)), JSON.stringify(plog));
    // the one-time hint (toast with "Allow" → Android's dialog; mocked: allowed)
    const hint = await waitFor(`(() => { const t = document.querySelector('body > .toast'); return t && /put Marrow to sleep/.test(t.innerText) && t.innerText; })()`, 6000);
    check(`${P}10: one hint "Your phone put Marrow to sleep" with Allow`, !!hint && /Allow/.test(hint), hint || "");
    if (hint) {
      await page.evaluate(`document.querySelector('body > .toast .toast__action').click()`);
      check(`${P}10: Allow asks Android (battery dialog) → allowed`, !!(await waitFor(`window.__mm.calls.some((c) => c.m === 'requestBatteryExemption') && window.__marrowBackgroundPlay.status() === 'allowed'`, 4000)));
    }

    // 11. asleep 10 min, a Play pressed 6 min ago: too old, nothing starts by surprise
    paused = await pauseHere("11");
    await sleepFor(10 * 60e3);
    await press("play", ", at: Date.now() - 6 * 60e3");
    await sleep(2500);
    const s11 = await page.evaluate(STATE);
    check(`${P}11: a Play that waited 6 min is not acted on`, s11.paused && !s11.bar && (await lastDid()) === 'late: too old', `${short(s11)} ${await lastDid()}`);
    await resumeCheck("11", paused);

    // 12. a fresh press after waking up works as always; no second hint once allowed
    paused = await pauseHere("12");
    await sleepFor(3 * 60e3);
    await page.evaluate(`document.querySelectorAll('body > .toast').forEach((t) => t.remove())`);
    await press("play", ", at: Date.now() - 45000");
    const r12 = await waitFor(playingFrom(song, paused.t - 0.5), 15000);
    check(`${P}12: a 45 s late Play after a sleep plays`, !!r12, short(r12 || (await page.evaluate(STATE))));
    await sleep(3000);
    check(`${P}12: no hint again once background play is allowed`, !(await page.evaluate(`[...document.querySelectorAll('body > .toast')].some((t) => /put Marrow to sleep/.test(t.innerText))`)));
    await page.evaluate(`window.__clockShift = 0`);
  }

  // 9. Next, then Play while the next song is still loading: the next song starts (Play must not cancel it)
  if (kind === "native") {
    await press("nexttrack");
    await sleep(150);
    await press("play");
    const next = await waitFor(`(() => { const s = ${STATE}; return s.id !== ${JSON.stringify(song)} && !s.paused && s.t > 1 && s; })()`, 40000);
    check(`${P}9: Play during the next song's lookup doesn't cancel it`, !!next, short(next || (await page.evaluate(STATE))));
  }

  // Profile → Settings row (Android app only: the mocked plugin here; the website (B) has none)
  await page.evaluate(`document.querySelector('.App__user')?.click()`);
  const row = await waitFor(`(() => { const r = document.querySelector('#backgroundPlayRow'); return r ? r.innerText.replace(/\\s+/g, ' ') : (document.querySelector('#dataSaverSetting') ? 'none' : ''); })()`, 15000);
  if (kind === "native") check(`${P}: Settings has "Play after a long pause" (allowed ✓)`, !!row && /Play after a long pause/.test(row) && /may run in the background/.test(row), row || "");
  else check(`${P}: the website has no "Play after a long pause" row`, row === "none", row || "");

  const log = await page.evaluate(`(window.__marrowMediaLog || []).map((e) => e.action + ':' + e.did).join(' ')`);
  console.log(`   ${P} actions: ${log}`);
}

await phase("native");
await phase("web");

const errors = page.logs.filter((l) => /^(error|EXC)/.test(l) && !/favicon|net::ERR|Failed to load resource|status of 403/i.test(l));
check("no page errors", errors.length === 0, errors.slice(0, 3).join(" | "));
console.log(page.logs.filter((l) => /\[media\]|EXC/.test(l)).slice(-25).map((l) => l.slice(0, 200)).join("\n"));
console.log(`\n${passes} passed, ${fails} failed (${MOBILE ? "phone" : "desktop"})`);
browser.close();
process.exit(fails ? 1 : 0);
