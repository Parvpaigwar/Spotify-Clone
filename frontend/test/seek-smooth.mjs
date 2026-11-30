// Progress bar drag-to-seek (mouse + touch + keyboard) and the smooth Now Playing open / close (View Transitions).
// Run: node --experimental-websocket test/seek-smooth.mjs   (MOBILE=1 for phone size). Plays one local song.
import { writeFileSync, mkdirSync } from "node:fs";
import { launch, openPage, sleep } from "./cdp.mjs";
const APP = process.env.APP || "http://localhost:4280/";
const MOBILE = process.env.MOBILE === "1";
const OUT = new URL("./out/seek-smooth/", import.meta.url).pathname; mkdirSync(OUT, { recursive: true });
const browser = await launch(9391 + (MOBILE ? 1 : 0));
const page = await openPage(browser.port, MOBILE ? { width: 400, height: 850, mobile: true } : { width: 1440, height: 900 });
let fails = 0;
const check = (n, ok, d = "") => { if (!ok) fails++; console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d ? "  — " + d : ""}`); };
const waitFor = async (expr, ms = 30000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await page.evaluate(expr).catch(() => null); if (v) return v; await sleep(250); } return null; };
const A = `document.getElementById('audioPlayer')`;
const snap = async (n) => writeFileSync(`${OUT}${n}${MOBILE ? "-phone" : ""}.png`, Buffer.from(await page.screenshot(), "base64"));

await page.goto(APP); await sleep(1200);
await page.evaluate(`localStorage.clear(); localStorage.setItem('marrowModeLS', 'web')`); // own songs only: no video key used
await page.goto(APP);
await waitFor(`document.querySelector('.App__section-grid-item[data-song-id]')`, 30000);
// a local (Marrow) song: plays through <audio>, no online services
await page.evaluate(`[...document.querySelectorAll('.App__section-grid-item[data-song-id]')].find(e => /^\\d+$/.test(e.dataset.songId)).click()`);
const ok = await waitFor(`${A}.currentTime > 1 && ${A}.duration > 30 && ${A}.duration`, 30000);
check("local song plays", !!ok, `d=${ok}`);
await page.evaluate(`${A}.pause()`);

const box = await page.evaluate(`(() => { const r = document.getElementById('progress-container').getBoundingClientRect(); return { x: r.left, y: r.top + r.height / 2, w: r.width }; })()`);
const dot = `parseFloat(document.getElementById('progress-dot').style.left)`;
// ---- mouse drag 20% → 70%
const mouse = (type, x) => page.send("Input.dispatchMouseEvent", { type, x, y: box.y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1 });
const t0 = await page.evaluate(`${A}.currentTime`);
await mouse("mousePressed", box.x + box.w * 0.2);
for (let f = 0.25; f <= 0.701; f += 0.05) { await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: box.x + box.w * f, y: box.y + (MOBILE ? 0 : 30), button: "left", buttons: 1 }); await sleep(30); }
const mid = await page.evaluate(`({ dot: ${dot}, t: ${A}.currentTime, label: document.getElementById('current-time').textContent, cls: document.getElementById('progress-container').className })`);
check("dot follows the mouse while dragging (even off the bar)", Math.abs(mid.dot - 70) < 2, JSON.stringify(mid));
check("song does not jump until release", Math.abs(mid.t - t0) < 0.5 && mid.cls.includes("is-dragging"), `t=${mid.t.toFixed(1)} vs ${t0.toFixed(1)}`);
await mouse("mouseReleased", box.x + box.w * 0.7);
await sleep(300);
const after = await page.evaluate(`({ f: ${A}.currentTime / ${A}.duration, cls: document.getElementById('progress-container').className })`);
check("release seeks to 70%", Math.abs(after.f - 0.7) < 0.02 && !after.cls.includes("is-dragging"), JSON.stringify(after));
// ---- touch drag 70% → 30%
const touch = (type, x) => page.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y: box.y }] });
await touch("touchStart", box.x + box.w * 0.7);
for (let f = 0.65; f >= 0.299; f -= 0.05) { await touch("touchMove", box.x + box.w * f); await sleep(30); }
const scrollY = await page.evaluate(`document.scrollingElement.scrollTop`);
await touch("touchEnd");
await sleep(300);
const tf = await page.evaluate(`${A}.currentTime / ${A}.duration`);
check("touch drag seeks to 30%", Math.abs(tf - 0.3) < 0.03, `f=${tf.toFixed(3)} scroll=${scrollY}`);
// ---- plain click still seeks
await mouse("mousePressed", box.x + box.w * 0.5); await mouse("mouseReleased", box.x + box.w * 0.5); await sleep(300);
check("click seeks to 50%", Math.abs((await page.evaluate(`${A}.currentTime / ${A}.duration`)) - 0.5) < 0.02);
// ---- keyboard
const k0 = await page.evaluate(`document.getElementById('progress-container').focus(), ${A}.currentTime`);
await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 });
await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 });
await sleep(200);
check("→ key skips 5 s", Math.abs((await page.evaluate(`${A}.currentTime`)) - k0 - 5) < 0.6);

// ---- smooth open / close of the song page / sheet
check("View Transitions API available (Chrome)", await page.evaluate(`typeof document.startViewTransition === 'function'`));
await page.evaluate(`window.__vt = 0; const o = document.startViewTransition.bind(document); document.startViewTransition = (cb) => (window.__vt++, o(cb));`);
const isOpen = MOBILE ? `document.getElementById('youtubeBox').classList.contains('is-expanded') && !document.getElementById('youtubeBox').hidden` : `document.getElementById('youtubeBox').classList.contains('is-full') && !document.getElementById('youtubeBox').hidden`;
// start from the closed state (desktop may remember the song page as open)
if (await page.evaluate(isOpen)) { await page.evaluate(`document.querySelector('#playingBar .music').click()`); await waitFor(`!(${isOpen})`, 3000); await sleep(500); }
await page.evaluate(`window.__vt = 0`);
await page.evaluate(`document.querySelector('#playingBar .music').click()`);
await sleep(120); await snap("opening");
const opened = await waitFor(isOpen, 3000);
await sleep(500); await snap("open");
check("song page opens with a view transition", !!opened && (await page.evaluate(`window.__vt`)) >= 1, `transitions=${await page.evaluate(`window.__vt`)}`);
check("one transition per click (no nested ones)", (await page.evaluate(`window.__vt`)) === 1);
// phone: the player bar is hidden under the full-screen page; its ⌄ closes it
await page.evaluate(MOBILE ? `document.querySelector('#youtubeBox .App__now-panel-close').click()` : `document.querySelector('#playingBar .music').click()`);
const closed = await waitFor(`!(${isOpen})`, 3000);
await sleep(500);
check("tap again closes it, animated", !!closed && (await page.evaluate(`window.__vt`)) === 2);
const errs = page.logs.filter((l) => /^(error|EXC)/.test(l));
check("no errors", !errs.length, errs.slice(0, 3).join(" | "));
browser.close();
process.exit(fails ? 1 : 0);
