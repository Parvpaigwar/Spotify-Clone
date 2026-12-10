// Headphones / Bluetooth going away pauses the music (Android ACTION_AUDIO_BECOMING_NOISY, user report on v1.1.1).
// Two paths, both simulated here:
//   - native: MarrowMedia's "becomingNoisy" event → window.__marrowBecomingNoisy (dev builds: the same handler)
//   - JS fallback: navigator.mediaDevices 'devicechange' with fewer real audio outputs (enumerateDevices faked)
// Checks: playing → event → paused (element, bar icon, body.is-playing), no exception; nothing happens when not
// playing; the native event + a device change for the same unplug pause once (Play right after stays playing);
// a devicechange that doesn't remove an output never pauses.
// Run: APP=http://localhost:4371/ node --experimental-websocket test/noisy.mjs   (MOBILE=1 for 390 px)
import { launch, openPage, sleep } from "./cdp.mjs";
const APP = process.env.APP || "http://localhost:4371/";
const MOBILE = process.env.MOBILE === "1";
const browser = await launch(+(process.env.CDP || (MOBILE ? 9572 : 9571)));
// Fake device list: window.__outputs = number of real audio outputs; window.__devChange() fires 'devicechange'
const init = `(() => { window.__outputs = 2; const md = navigator.mediaDevices; if (!md) return;
  md.enumerateDevices = async () => { const list = [{ kind: 'audioinput', deviceId: 'default', groupId: 'g0', label: '' }, { kind: 'audiooutput', deviceId: 'default', groupId: 'g0', label: '' }];
    for (let i = 0; i < window.__outputs; i++) list.push({ kind: 'audiooutput', deviceId: 'out' + i, groupId: 'g' + (i + 1), label: 'Out ' + i });
    return list.map((d) => ({ ...d, toJSON() { return d; } })); };
  window.__devChange = () => md.dispatchEvent(new Event('devicechange')); })()`;
const page = await openPage(browser.port, MOBILE ? { width: 390, height: 844, mobile: true, init } : { width: 1440, height: 900, init });
let fails = 0;
const check = (name, ok, detail = "") => { if (!ok) fails++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`); };
const waitFor = async (expr, ms = 30000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await page.evaluate(expr).catch(() => null); if (v) return v; await sleep(250); } return null; };
const STATE = `(() => { const a = document.getElementById('audioPlayer'); const i = document.getElementById('runPauseButton');
  return { paused: a.paused, t: +a.currentTime.toFixed(1), bar: document.body.classList.contains('is-playing'), icon: i ? i.className : '' }; })()`;
const PLAYING = `(() => { const s = ${STATE}; return !s.paused && s.t > 0.5 && s.bar && s; })()`;
const PAUSED = `(() => { const s = ${STATE}; return s.paused && !s.bar && /fa-play/.test(s.icon) && s; })()`;
const play = async () => { await page.evaluate(`document.querySelector('.pauseButton').click()`); return waitFor(PLAYING, 30000); };

await page.goto(APP); await sleep(1000);
await page.evaluate(`localStorage.clear(); localStorage.setItem('marrowModeLS', 'app')`); // never play in Web mode
await page.goto(APP);
check("dev hook present", await waitFor(`typeof window.__marrowBecomingNoisy === 'function'`, 20000));
await waitFor(`document.querySelector('.pauseButton') && document.getElementById('audioPlayer').getAttribute('src')`, 30000);

// 1. not playing: nothing happens
await page.evaluate(`window.__marrowBecomingNoisy()`);
await sleep(800);
let s = await page.evaluate(STATE);
check("not playing: native event changes nothing", s.paused && !s.bar, JSON.stringify(s));

// 2. native event while playing
check("song plays", !!(await play()));
await page.evaluate(`window.__marrowBecomingNoisy()`);
s = await waitFor(PAUSED, 5000);
check("native event: paused, bar shows Play", !!s, JSON.stringify(s || (await page.evaluate(STATE))));

// 3. dedupe: native + devicechange for the same unplug count once (Play right after stays playing)
await sleep(3200);
check("plays again", !!(await play()));
await page.evaluate(`window.__marrowBecomingNoisy(); window.__outputs = 1; window.__devChange()`);
await waitFor(PAUSED, 5000);
await sleep(500);
const resumed = await play();
await sleep(1500);
s = await page.evaluate(STATE);
check("native + devicechange together pause once (Play right after keeps playing)", !!resumed && !s.paused && s.bar, JSON.stringify(s));

// 4. devicechange that adds an output (headphones connect) or changes nothing: keeps playing
await sleep(3200);
await page.evaluate(`window.__outputs = 2; window.__devChange()`);
await sleep(1000);
await page.evaluate(`window.__devChange()`);
await sleep(1000);
s = await page.evaluate(STATE);
check("devicechange without a lost output: keeps playing", !s.paused && s.bar, JSON.stringify(s));

// 5. devicechange with one output fewer (JS fallback) pauses
await page.evaluate(`window.__outputs = 1; window.__devChange()`);
s = await waitFor(PAUSED, 5000);
check("devicechange with an output gone: paused, bar shows Play", !!s, JSON.stringify(s || (await page.evaluate(STATE))));

// 6. while paused another output goes: stays paused
await sleep(3200);
await page.evaluate(`window.__outputs = 0; window.__devChange()`);
await sleep(1000);
s = await page.evaluate(STATE);
check("output gone while paused: stays paused", s.paused && !s.bar, JSON.stringify(s));

const errors = page.logs.filter((l) => /^(error|EXC)/.test(l) && !/favicon|net::ERR|Failed to load resource|status of 4\d\d/i.test(l));
check("no page errors", errors.length === 0, errors.slice(0, 3).join(" | "));
console.log(page.logs.filter((l) => /\[media\]/.test(l)).slice(-12).join("\n"));
browser.close();
console.log(fails ? `${fails} FAILED` : "all passed");
process.exit(fails ? 1 : 0);
