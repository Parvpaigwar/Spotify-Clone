// Toast (ui/toast.service.ts + src/toast.css): compact glass pill at the bottom, smooth enter / exit, replacement,
// tap + swipe to dismiss. 390px phone (home + the full-screen Now Playing page) and 1280 desktop, App mode.
// One toast comes from a real click (the like button → "add"); the motion checks use the dev hook
// window.__marrowToast(kind, name, opts) so nothing else on the page (home rebuilds after a like) steals frames.
// Run: APP=http://localhost:4370/ node --experimental-websocket test/toast.mjs   (Django with guests allowed)
import { writeFileSync, mkdirSync } from "node:fs";
import { launch, openPage, sleep } from "./cdp.mjs";

const APP = process.env.APP || "http://localhost:4280/";
const OUT = new URL("./out/toast/", import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`);
};

// Calls `action` and records every `body > .toast` (opacity, leaving, title) each frame for up to `ms`
// (stops early once `until` is true for the latest frame). Runs in ONE evaluate, so frame 0 = right after the call.
const TRACE = (action, ms, until = "false") => `new Promise((done) => {
  const snap = () => [...document.querySelectorAll('body > .toast')].map((e) => ({ op: +getComputedStyle(e).opacity, leaving: e.classList.contains('is-leaving'), txt: e.querySelector('strong')?.textContent || '' }));
  const out = []; const t0 = performance.now();
  ${action};
  out.push({ t: 0, ts: snap() });
  (function loop() {
    const ts = snap(); const t = Math.round(performance.now() - t0); out.push({ t, ts });
    if (t < ${ms} && !((ts) => ${until})(ts)) requestAnimationFrame(loop); else done(out);
  })();
})`;
const TOAST = (kind, name = "", opts = "{}") => `window.__marrowToast(${JSON.stringify(kind)}, ${JSON.stringify(name)}, ${opts})`;
const RECT = (sel) => `(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; const r = e.getBoundingClientRect(); return r.width && r.height ? { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height } : null; })()`;
const overlap = (a, b) => !!(a && b && a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b);
const fmt = (r) => (r ? `${Math.round(r.l)},${Math.round(r.t)} ${Math.round(r.w)}×${Math.round(r.h)}` : "none");
const ops = (trace, i = 0) => trace.filter((f) => f.ts[i]).map((f) => f.ts[i].op);

async function run({ label, width, height, mobile, port }) {
  const browser = await launch(port);
  const page = await openPage(browser.port, { width, height, mobile });
  const waitFor = async (expr, ms = 20000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const v = await page.evaluate(expr).catch(() => null);
      if (v) return v;
      await sleep(200);
    }
    return null;
  };
  const snap = async (name) => writeFileSync(`${OUT}${label}-${name}.png`, Buffer.from(await page.screenshot(), "base64"));
  const clearToasts = () => page.evaluate(`document.querySelectorAll('body > .toast').forEach((t) => t.remove())`);
  // CSS transitions only advance with frames: wait until the page is idle enough to measure motion
  const fps = `new Promise((r) => { let n = 0; const t = performance.now(); (function l() { n++; if (performance.now() - t < 500) requestAnimationFrame(l); else r(n * 2); })(); })`;
  const settle = async () => { let rate = 0; for (let i = 0; i < 40 && (rate = await page.evaluate(fps)) < 45; i++) await sleep(500); return rate; };

  await page.goto(APP);
  await sleep(500);
  await page.evaluate(`localStorage.clear(); localStorage.setItem('marrowModeLS', 'app')`);
  await page.goto(APP);
  const ready = await waitFor(`!!window.__marrowToast && !!document.querySelector('#playingBar .likeButton') && (document.querySelector('.function .music')?.getAttribute('aria-label') || '').includes(' for ')`, 30000);
  check(`${label}: app loaded with a song in the bar`, !!ready);
  console.log(`  (${label}: ${await settle()} fps before the checks)`);
  await clearToasts();

  // 2. enter: opacity 0 → 1 with frames in between
  const enter = await page.evaluate(TRACE(TOAST("playlistAdd", "Bone Lounge"), 2000, "ts[0] && ts[0].op === 1"));
  const e = ops(enter);
  check(`${label}: enter fades in (0 → 1, with in-between frames)`, e[0] < 0.2 && e.at(-1) === 1 && e.some((o) => o > 0.05 && o < 0.95), `${e.length} frames: ${e.slice(0, 5).map((o) => o.toFixed(2)).join(" ")} … ${e.at(-1)} at ${enter.at(-1).t} ms`);
  const home = await page.evaluate(RECT("body > .toast"));
  const bar = await page.evaluate(RECT("#playingBar"));
  const aria = await page.evaluate(`(() => { const t = document.querySelector('body > .toast'); return !!t && t.getAttribute('aria-live') === 'polite' && t.getAttribute('role') === 'status'; })()`);
  const glass = await page.evaluate(`(() => { const t = document.querySelector('body > .toast'); if (!t) return {}; const s = getComputedStyle(t); return { bf: s.backdropFilter || s.webkitBackdropFilter, bg: s.backgroundColor }; })()`);
  await snap("home");
  check(`${label}: home: inside the viewport`, home && home.l >= 0 && home.t >= 0 && home.r <= width && home.b <= height, fmt(home));
  check(`${label}: home: bottom area, above the player bar`, home && home.t > height * 0.55 && (!bar || home.b <= bar.t + 2), `toast ${fmt(home)}, bar top ${bar && Math.round(bar.t)}`);
  check(`${label}: home: centred, max 360px wide`, home && Math.abs((home.l + home.r) / 2 - width / 2) < 2 && home.w <= 361, `w ${home && Math.round(home.w)}`);
  if (mobile) check(`${label}: home: compact (height ≤ 64px)`, home && home.h <= 64, `h ${home && Math.round(home.h)}`);
  check(`${label}: aria-live polite + role status`, aria);
  check(`${label}: glass (backdrop blur, translucent background)`, /blur/.test(glass.bf) && /rgba\(.*0\.\d+\)/.test(glass.bg), `${glass.bf} / ${glass.bg}`);

  // 3. replacement: a new toast crossfades over the old one; afterwards one toast, the new one first
  await settle();
  const repl = await page.evaluate(TRACE(TOAST("playNext", "Night Changes"), 1200, "ts.length === 1 && ts[0].op === 1"));
  const cross = repl.filter((f) => f.ts.length === 2 && !f.ts[0].leaving && f.ts[1].leaving);
  const mid = cross.some((f) => f.ts[1].op > 0.05 && f.ts[1].op < 0.95);
  const last = repl.at(-1).ts;
  check(`${label}: replacement crossfades (old one fades out under the new one)`, cross.length > 0 && mid, cross.slice(0, 4).map((f) => `${f.t}ms new ${f.ts[0].op.toFixed(2)} old ${f.ts[1].op.toFixed(2)}`).join(", "));
  check(`${label}: replacement leaves one toast, the new one`, last.length === 1 && !last[0].leaving && last[0].op === 1 && /Night Changes|Next|Queued|Dug up/.test(last[0].txt), last[0]?.txt);

  // 4. exit: tap → fades before the node is removed
  await settle();
  const exit = await page.evaluate(TRACE(`document.querySelector('body > .toast').click()`, 1000, "!ts.length"));
  const fading = exit.filter((f) => f.ts[0]?.leaving).map((f) => f.ts[0].op);
  const removedAt = exit.find((f) => !f.ts.length)?.t;
  check(`${label}: tap: fades out before removal`, fading.some((o) => o > 0.05 && o < 0.95) && removedAt > 100, `${fading.length} fading frames, removed at ${removedAt} ms`);

  // 5. auto-hide (3.6 s) still fades and removes
  await page.evaluate(TOAST("lightMode"));
  check(`${label}: auto-hides`, !!(await waitFor(`!document.querySelector('body > .toast')`, 6000)));

  // 6. action button (episode error shape): small text button inside the pill runs the action
  await page.evaluate(`window.__toastActed = 0; ${TOAST("error", "", "{ onClick: () => window.__toastActed++, action: 'Log in' }")}`);
  await sleep(350);
  const act = await page.evaluate(RECT("body > .toast .toast__action"));
  const pill = await page.evaluate(RECT("body > .toast"));
  check(`${label}: action button inside the pill`, act && pill && act.l >= pill.l && act.r <= pill.r && act.t >= pill.t && act.b <= pill.b, `button ${fmt(act)} in ${fmt(pill)}`);
  await snap("action");
  await page.evaluate(`document.querySelector('body > .toast .toast__action').click()`);
  check(`${label}: action runs and the toast leaves`, (await page.evaluate(`window.__toastActed`)) === 1 && !!(await waitFor(`!document.querySelector('body > .toast')`, 1500)));

  if (mobile) {
    // 7. swipe down dismisses (touch emulation → pointer events)
    await page.evaluate(TOAST("playlistNew", "Bone Lounge"));
    await sleep(400);
    const r = await page.evaluate(RECT("body > .toast"));
    const x = Math.round((r.l + r.r) / 2), y = Math.round((r.t + r.b) / 2);
    await page.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
    for (let i = 1; i <= 6; i++) { await page.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: y + i * 9 }] }); await sleep(16); }
    await page.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    check(`${label}: swipe down dismisses`, !!(await waitFor(`!document.querySelector('body > .toast')`, 1500)));

    // 8. the full-screen Now Playing page (the bug: "Added to Bone Lounge" over the play button)
    await page.evaluate(`document.querySelector('.function .music').click()`);
    check(`${label}: Now Playing page opens`, !!(await waitFor(`document.getElementById('youtubeBox').classList.contains('is-expanded')`, 8000)));
    await sleep(1200);
    await clearToasts();
    await page.evaluate(TOAST("playlistAdd", "Bone Lounge"));
    await sleep(400);
    const t = await page.evaluate(RECT("body > .toast"));
    await snap("now-playing");
    const seek = await page.evaluate(RECT("#youtubeBox [app-seek-bar]"));
    const play = await page.evaluate(RECT("#youtubeBox .App__np-play"));
    const ctrls = await page.evaluate(RECT("#youtubeBox .App__np-controls"));
    check(`${label}: NP page: inside the viewport, bottom area`, t && t.t >= 0 && t.b <= height && t.t > height * 0.75, fmt(t));
    check(`${label}: NP page: not over the seek bar / play button / controls`, t && !overlap(t, seek) && !overlap(t, play) && !overlap(t, ctrls), `toast ${fmt(t)}, seek ${fmt(seek)}, play ${fmt(play)}`);
    check(`${label}: NP page: compact (height ≤ 64px)`, t && t.h <= 64, `h ${t && Math.round(t.h)}`);
  }
  // 9. a real toast (last: a like makes the app rebuild things, which stalls frames for a moment): the like button → "Liked Songs" message (then put the like back)
  const like = `#playingBar .likeButton`;
  await page.evaluate(`document.querySelector('${like}').click()`);
  const real = await waitFor(`document.querySelector('body > .toast')?.textContent`, 3000);
  check(`${label}: like button shows its toast`, /Liked Songs/.test(real || ""), real || "");
  await page.evaluate(`document.querySelector('${like}').click()`);
  await sleep(500);
  await clearToasts();

  const errs = page.logs.filter((l) => l.startsWith("EXC"));
  check(`${label}: no exceptions`, !errs.length, errs.slice(0, 2).join(" | "));
  page.close();
  browser.close();
}

await run({ label: "phone", width: 390, height: 844, mobile: true, port: 9471 });
await run({ label: "desktop", width: 1280, height: 800, mobile: false, port: 9472 });
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
