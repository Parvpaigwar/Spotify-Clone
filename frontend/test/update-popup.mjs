// In-app update popup (ui/update-popup.component.ts) in a phone-sized headless Chrome, with the native MarrowUpdater
// plugin mocked (window.__marrowUpdaterMock, read by dev builds only). Checks:
//  1. the website shows nothing by itself;
//  2. HARD update (default): full screen, no Later; Escape / a tap anywhere / history.back can't close it;
//  3. every install state renders (idle, downloading, verifying, permission, ready, installing, error, recipe-only);
//  4. the real flow against the mock: Update now → progress → "Allow Marrow to install updates" → Open settings →
//     back in the app (visibilitychange) → installer opens → installer cancelled (back again) → Install again;
//     a failed download → Try again + "Download in browser instead";
//  5. "[optional]" release: the old card, Later; Escape and the backdrop dismiss it;
//  6. 360 / 393 / 412 px wide: no sideways scroll, the main button on screen.
// Screenshots in test/out/update/.
// Run: npx ng serve --port 4294 --live-reload false --hmr false, then
//      APP=http://localhost:4294/ node --experimental-websocket test/update-popup.mjs
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { launch, openPage, sleep } from "./cdp.mjs";

const APP = process.env.APP || "http://localhost:4294/";
const OUT = fileURLToPath(new URL("./out/update/", import.meta.url));
mkdirSync(OUT, { recursive: true });

// The mock plugin: downloads "stream" 4 progress events, permission starts off, every call is recorded.
const MOCK = `(() => {
  const listeners = [];
  const m = window.__mock = { allowed: false, failNext: null, calls: [], settingsOpened: 0 };
  window.__marrowUpdaterMock = {
    async addListener(ev, cb) { listeners.push(cb); return { remove: async () => {} }; },
    async download(o) {
      m.calls.push(['download', o]);
      if (m.failNext) { const code = m.failNext; m.failNext = null; await new Promise((r) => setTimeout(r, 150)); throw Object.assign(new Error(code), { code }); }
      const total = o.size || 16691624;
      for (const f of [0, 0.25, 0.5, 0.75, 1]) { listeners.forEach((cb) => cb({ received: Math.round(total * f), total, phase: 'downloading' })); await new Promise((r) => setTimeout(r, 120)); }
      listeners.forEach((cb) => cb({ received: total, total, phase: 'verifying' }));
      await new Promise((r) => setTimeout(r, 120));
      return { path: '/x/marrow.apk', size: total, sha256: o.sha256 || '', cached: false };
    },
    async cancel() { m.calls.push(['cancel']); },
    async canInstall() { return { allowed: m.allowed }; },
    async openInstallSettings() { m.settingsOpened++; m.allowed = true; },
    async install(o) { m.calls.push(['install', o]); if (!m.allowed) throw Object.assign(new Error('no'), { code: 'PERMISSION' }); return { launched: true }; },
    async info() { return { versionName: '1.0.0', versionCode: 10000 }; },
  };
})();`;

const NOTES = "Lock screen player with skull covers\nBone Beats: hard mode charts\nFaster home page on older phones\nFixes the queue jumping after a skip";
const release = (tag, extra = {}) => ({ tag, name: `Marrow ${tag}`, url: "https://github.com/x/y/releases/download/" + tag + "/marrow.apk", pageUrl: "https://github.com/x/y/releases/tag/" + tag, notes: NOTES, apkUrl: "https://github.com/x/y/releases/download/" + tag + "/marrow.apk", sha256: "822e6e9307170a5982ba7be97102ea092348fa4bf69082597ffb112c85964ed7", size: 16691624, optional: false, ...extra });
const hard = (tag) => ({ kind: "required", reason: "release", minVersion: tag.slice(1), url: release(tag).url, message: null, release: release(tag) });

const browser = await launch(Number(process.env.CDP_PORT || 9494));
let page;
const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`);
};
const waitFor = async (expr, ms = 8000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await page.evaluate(expr).catch(() => null);
    if (v) return v;
    await sleep(100);
  }
  return null;
};
const shot = async (name) => writeFileSync(`${OUT}${name}.png`, Buffer.from(await page.screenshot(), "base64"));
const set = (state, phase) => page.evaluate(`window.__marrowUpdatePopup(${JSON.stringify(state)}${phase ? ", " + JSON.stringify(phase) : ""})`);
const hardShown = () => page.evaluate(`!!document.querySelector('.mw-hard')`);
const cardShown = () => page.evaluate(`!!document.querySelector('.mw-pop')`);
const text = (sel) => page.evaluate(`(document.querySelector(${JSON.stringify(sel)})?.textContent || '').replace(/\\s+/g, ' ').trim()`);
const clickText = (text) =>
  page.evaluate(`(() => { const b = [...document.querySelectorAll('[app-update-popup] button, [app-update-popup] a')].find((e) => e.textContent.trim().startsWith(${JSON.stringify(text)}) && !e.disabled); b && b.click(); return !!b; })()`);
const buttons = () => page.evaluate(`[...document.querySelectorAll('[app-update-popup] button, [app-update-popup] a')].map((b) => b.textContent.trim())`);
const resume = () => page.evaluate(`document.dispatchEvent(new Event('visibilitychange'))`);
const key = async (k) => {
  for (const type of ["keyDown", "keyUp"]) await page.send("Input.dispatchKeyEvent", { type, key: k, code: k, windowsVirtualKeyCode: k === "Escape" ? 27 : 0 });
};
const tap = (x, y) => page.click(x, y);

try {
  page = await openPage(browser.port, { width: 393, height: 852, mobile: true, init: MOCK });
  await page.goto(APP);
  const hook = await waitFor(`typeof window.__marrowUpdatePopup === 'function'`, 30000);
  check("dev build exposes the preview hook", !!hook);
  await sleep(800);
  check("1. the website shows no update popup by itself", !(await hardShown()) && !(await cardShown()));

  // ---------- 2. hard popup can't be dismissed ----------
  await set(hard("v1.0.2"));
  await waitFor(`!!document.querySelector('.mw-hard')`);
  await sleep(300);
  await shot("hard-idle-393");
  const b0 = await buttons();
  check("2. hard popup: full screen, Update now, no Later / Cancel", (await page.evaluate(`(() => { const r = document.querySelector('.mw-hard').getBoundingClientRect(); return r.width === innerWidth && r.height === innerHeight; })()`)) && b0.includes("Update now") && !b0.some((b) => /Later|Cancel/.test(b)), b0.join(" | "));
  check("hard popup: version, size and notes", /v1\.0\.2/.test(await text(".mw-hard-sub")) && /15\.9 MB/.test(await text(".mw-hard-sub")) && /Bone Beats/.test(await text(".mw-hard-notes")), await text(".mw-hard-sub"));
  await key("Escape");
  await sleep(150);
  check("hard popup: Escape can't close it", await hardShown());
  await tap(10, 10);
  await tap(380, 400);
  await sleep(150);
  check("hard popup: tapping anywhere can't close it", await hardShown());
  await page.evaluate(`history.pushState({}, '', location.href); history.back()`);
  await sleep(400);
  check("hard popup: history.back can't close it", await hardShown());

  // ---------- 3. every state renders ----------
  const states = [
    ["downloading", { k: "downloading", received: 7549747, total: 16691624 }, /7\.2 MB of 15\.9 MB/],
    ["verifying", { k: "verifying" }, /verifying/i],
    ["permission", { k: "permission" }, /Allow Marrow to install updates/],
    ["ready", { k: "ready" }, /Tap Install/],
    ["installing", { k: "installing" }, /on Android's screen/],
    ["error", { k: "error", message: "The download stopped. Check your connection and try again." }, /download stopped/],
  ];
  for (const [name, phase, re] of states) {
    await set(hard("v1.0.2"), phase);
    await sleep(200);
    const t = await text(".mw-hard-foot");
    check(`3. state "${name}" renders`, re.test(t) && (await hardShown()), t.slice(0, 90));
    await shot(`hard-${name}-393`);
  }
  check('error state: "Try again" + "Download in browser instead"', (await buttons()).includes("Try again") && (await buttons()).includes("Download in browser instead"));
  await set({ kind: "required", reason: "recipe", minVersion: "1.2.0", url: "https://github.com/x/y/releases/latest", message: "This Marrow is too old to keep playing. Please update.", release: null });
  await sleep(200);
  check("recipe minAppVersion without a newer APK → browser download only", (await buttons()).join("|") === "Download the update" && /too old/.test(await text(".mw-hard")), (await buttons()).join("|"));
  await shot("hard-recipe-393");

  // ---------- 4. flow against the mock plugin ----------
  await set(hard("v1.0.3"));
  await sleep(150);
  await clickText("Update now");
  const sawProgress = await waitFor(`/MB of/.test(document.querySelector('.mw-hard-foot')?.textContent || '') && document.querySelector('.mw-prog-bar span').style.width`, 3000);
  check("4. Update now → download progress (MB of MB, bar)", !!sawProgress, String(sawProgress));
  const dl = await page.evaluate(`window.__mock.calls.find((c) => c[0] === 'download')?.[1]`);
  check("download gets the APK url, tag, sha256 and size", dl?.url?.endsWith("/v1.0.3/marrow.apk") && dl.version === "v1.0.3" && dl.sha256?.length === 64 && dl.size === 16691624, JSON.stringify(dl));
  const perm = await waitFor(`/Allow Marrow to install updates/.test(document.querySelector('.mw-hard-foot')?.textContent || '')`, 4000);
  check('not allowed yet → "Allow Marrow to install updates" + Open settings', !!perm && (await buttons()).includes("Open settings"));
  await shot("flow-permission-393");
  await clickText("Open settings");
  await sleep(100);
  check("Open settings opens Android's switch for Marrow", (await page.evaluate(`window.__mock.settingsOpened`)) === 1);
  await resume();
  const inst = await waitFor(`window.__mock.calls.filter((c) => c[0] === 'install').length === 1 && /on Android's screen/.test(document.querySelector('.mw-hard-foot').textContent)`, 3000);
  check("back from settings → the installer opens by itself", !!inst);
  await resume();
  await sleep(150);
  check("installer cancelled (back in the app) → still the popup, with Install", (await hardShown()) && (await buttons()).includes("Install") && /Tap Install/.test(await text(".mw-hard-foot")));
  await clickText("Install");
  await sleep(150);
  check("Install again → installer opens again", (await page.evaluate(`window.__mock.calls.filter((c) => c[0] === 'install').length`)) === 2);
  // failure
  await set(hard("v1.0.4"));
  await page.evaluate(`window.__mock.failNext = 'HTTP_503'`);
  await sleep(100);
  await clickText("Update now");
  const err = await waitFor(`!!document.querySelector('.mw-err')`, 3000);
  check("failed download → error, Try again + browser fallback, still hard", !!err && (await buttons()).includes("Try again") && (await buttons()).includes("Download in browser instead") && (await hardShown()), await text(".mw-err"));
  await shot("flow-error-393");
  await clickText("Try again");
  const again = await waitFor(`window.__mock.calls.filter((c) => c[0] === 'install').length === 3`, 4000);
  check("Try again → downloads and installs (permission already given)", !!again);

  // ---------- 5. optional release ----------
  const opt = { kind: "available", release: release("v1.0.5", { optional: true, notes: "Small fixes for the lyrics card." }) };
  await set(opt);
  await sleep(200);
  check('5. "[optional]" release → the card with Later + Update now', (await cardShown()) && !(await hardShown()) && (await buttons()).includes("Later") && (await buttons()).includes("Update now"), (await buttons()).join(" | "));
  await shot("optional-393");
  await key("Escape");
  await sleep(150);
  check("optional: Escape dismisses it", !(await cardShown()));
  await page.evaluate(`localStorage.removeItem('marrowUpdateSnoozeLS')`);
  await set(opt);
  await sleep(150);
  await tap(196, 20); // backdrop above the card
  await sleep(150);
  check("optional: tapping the backdrop dismisses it", !(await cardShown()));
  await page.evaluate(`localStorage.removeItem('marrowUpdateSnoozeLS')`);
  await set({ ...opt, release: { ...opt.release, tag: "v1.0.6" } });
  await sleep(150);
  await clickText("Update now");
  await waitFor(`!!document.querySelector('.mw-pop .mw-prog')`, 2000);
  check("optional: Cancel while downloading", (await buttons()).includes("Cancel"));
  await shot("optional-downloading-393");
  await clickText("Cancel");
  await sleep(100);
  check("optional: Cancel stops the download", (await page.evaluate(`window.__mock.calls.some((c) => c[0] === 'cancel')`)) && (await buttons()).includes("Update now"));
  await page.evaluate(`window.__marrowUpdatePopup({ kind: 'none' })`);

  // ---------- 6. phone widths ----------
  for (const w of [360, 412]) {
    await page.send("Emulation.setDeviceMetricsOverride", { width: w, height: w === 360 ? 740 : 915, deviceScaleFactor: 1, mobile: true });
    for (const [name, phase] of [["idle", null], ["downloading", { k: "downloading", received: 4194304, total: 16691624 }], ["permission", { k: "permission" }]]) {
      await set(hard("v1.0.7"), phase);
      await sleep(200);
      const fit = await page.evaluate(`(() => { const b = [...document.querySelectorAll('.mw-hard-foot .mw-btn')].pop().getBoundingClientRect(); const pop = document.querySelector('.mw-hard'); const body = document.querySelector('.mw-hard-body'); return { sideways: body.scrollWidth > body.clientWidth || pop.getBoundingClientRect().width > innerWidth, doc: document.documentElement.scrollWidth, btn: b.left >= 0 && b.right <= innerWidth && b.bottom <= innerHeight && b.top >= 0 }; })()`);
      check(`6. ${w}px ${name}: no sideways scroll, button on screen`, !fit.sideways && fit.btn, JSON.stringify(fit));
      await shot(`hard-${name}-${w}`);
    }
  }
  if (page.logs.some((l) => l.startsWith("EXC"))) console.log(page.logs.filter((l) => l.startsWith("EXC")).join("\n"));
} catch (e) {
  check("no crash", false, e.stack);
} finally {
  page?.close();
  browser.close();
}
const ok = results.filter(Boolean).length;
console.log(`\n${ok}/${results.length} passed  (screenshots: ${OUT})`);
process.exit(ok === results.length ? 0 : 1);
