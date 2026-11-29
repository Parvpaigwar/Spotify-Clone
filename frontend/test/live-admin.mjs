// Live website check (https://marrow-web.fly.dev): login gate, wrong password, admin login → Web | App switch,
// App mode through the Marrow bridge on this computer (npm run bridge must be running), log out → gate again.
// Run: node --experimental-websocket test/live-admin.mjs   (ADMIN_USER / ADMIN_PASS env)
import { writeFileSync } from "node:fs";
import { launch, openPage, sleep } from "./cdp.mjs";

const SITE = process.env.SITE || "https://marrow-web.fly.dev/";
const OUT = new URL("./out/live/", import.meta.url).pathname;
const MOBILE = process.env.MOBILE === "1";
const browser = await launch(9491 + (MOBILE ? 1 : 0));
const page = await openPage(browser.port, MOBILE ? { width: 393, height: 852, mobile: true } : { width: 1440, height: 900 });
const results = [];
const check = (n, ok, d = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d ? "  — " + d : ""}`); };
const waitFor = async (expr, ms = 30000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await page.evaluate(expr).catch(() => null); if (v) return v; await sleep(300); } return null; };
const snap = async (n) => writeFileSync(`${OUT}${n}${MOBILE ? "-phone" : ""}.png`, Buffer.from(await page.screenshot(), "base64"));
const type = (sel, v) => page.evaluate(`(() => { const i = document.querySelector(${JSON.stringify(sel)}); i.value = ${JSON.stringify(v)}; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);

// What clicking "Allow" on Chrome's local-network prompt does (needed only for App mode via the bridge)
for (const name of ["local-network-access", "loopback-network", "local-network"])
  await page.send("Browser.setPermission", { permission: { name }, setting: "granted", origin: new URL(SITE).origin }).catch(() => {});
await page.goto(SITE); await sleep(1000);
await page.evaluate(`localStorage.clear()`); await page.goto(SITE);
const gate = await waitFor(`!!document.querySelector('.auth .auth-card')`, 20000);
check("gate: Log in screen shows without an account", !!gate);
await sleep(800); await snap("1-login");
const played = await page.evaluate(`(() => { const c = document.querySelector('[data-song-id]'); c && c.click(); return new Promise(r => setTimeout(() => r(!document.getElementById('audioPlayer')?.paused), 2500)); })()`);
check("gate: no music without an account", !played);
await page.evaluate(`[...document.querySelectorAll('.auth-tabs button')][1].click()`); await sleep(400); await snap("2-signup");
await page.evaluate(`[...document.querySelectorAll('.auth-tabs button')][0].click()`); await sleep(200);
await type(".auth form input[name=username]", process.env.ADMIN_USER); await type(".auth form input[name=password]", "definitely-wrong");
await page.evaluate(`document.querySelector('.auth-submit').click()`);
const err = await waitFor(`document.querySelector('.auth-error')?.textContent.trim()`, 10000);
check("wrong password → clear message", !!err, err || ""); await snap("3-error");

// admin login → reload (admin flag) → switch visible
await type(".auth form input[name=password]", process.env.ADMIN_PASS);
await page.evaluate(`document.querySelector('.auth-submit').click()`);
await sleep(4000);
const open = await waitFor(`!document.querySelector('.auth') && localStorage.getItem('marrowAdminLS') === '1'`, 20000);
check("admin logs in → app opens, admin remembered", !!open);
await page.evaluate(`document.querySelector('#settingsButton')?.click()`);
const sw = await waitFor(`[...document.querySelectorAll('.ytm-modes button')].map(b => b.textContent.trim()).join('|')`, 8000);
check("admin sees the Web | App switch", sw === "Web|App", sw || ""); await snap("4-admin-switch");
await page.evaluate(`document.querySelector('#settingsButton')?.click()`);

// App mode via the bridge
await page.evaluate(`localStorage.setItem('marrowModeLS', 'app')`); await page.goto(SITE);
const rows = await waitFor(`(() => { const ids = [...document.querySelectorAll('#onlineRows [data-song-id]')].map(e => e.dataset.songId); return ids.length >= 10 && ids.every(i => i.startsWith('yt:')) && ids.length; })()`, 60000);
check("App mode: catalog songs through the bridge", !!rows, `${rows} cards`);
await snap("5-app-mode");
await page.evaluate(`document.querySelector('#onlineRows [data-song-id^="yt:"]').click()`);
const st = await waitFor(`(() => { const a = document.getElementById('audioPlayer'); return a.currentTime > 1 && !a.paused && a.currentSrc.slice(0, 60); })()`, 45000);
check("App mode: song plays from this computer (bridge), not the server", !!st && st.startsWith("http://127.0.0.1:47171/__yt/gv/"), st || "");

// log out → gate again, music stops
await page.evaluate(`localStorage.removeItem('marrowTokenLS')`);
await page.goto(SITE);
const back = await waitFor(`!!document.querySelector('.auth .auth-card') && !localStorage.getItem('marrowModeLS')`, 20000);
check("logged out → gate again, admin mode override dropped", !!back);
console.log(`\n${results.filter(Boolean).length}/${results.length} passed`);
await browser.close(); process.exit(results.every(Boolean) ? 0 : 1);
