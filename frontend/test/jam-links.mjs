// Jam invite links that open the app (2026-12-31). No song is played anywhere (Web mode = real API quota).
//  Website (Web mode):
//   1. Desktop at /jam/<token>: no "Continue in app" chooser, today's flow (login screen → invite page → Join).
//   2. Android phone (UA override): chooser above the login screen; the intent:// URL is well-formed (token, scheme
//      marrow, package, fallback = this page + ?app=missing); Continue in web → real login form → invite page
//      (with "Open in the Marrow app") → Join; a reload in the same tab doesn't ask again.
//   3. ?app=missing (Chrome's fallback when the app is missing / too old): "Couldn't open the app", Get the app =
//      /download/marrow.apk, the param is stripped from the address; Continue in web works.
//   4. iPhone UA: no chooser.
//  App (App mode in the browser, links simulated with the dev hooks of core/app-links.service.ts):
//   5. Warm: `__marrowAppLink(https link)` → the invite page; the marrow:// form of the same link right after = no
//      second navigation; another host / unknown path refused; marrow://p/<t> → shared playlist page.
//   6. Cold start behind the login gate (`window.__marrowLaunchUrl`): login screen first, after logging in the
//      invite page opens; a reload of the page (live-update bundle switch) doesn't open it again.
// Needs Django on a COPY of the DB with ALLOW_GUEST=false (the login gate) + DB= that copy (accounts get verified):
//   SQLITE_PATH=<copy> ALLOW_GUEST=false venv/bin/python manage.py runserver 8131
//   MARROW_API_URL=http://localhost:8131/api/v1 npx ng serve --port 4431 --live-reload false --hmr false
//   APP=http://localhost:4431/ API=http://localhost:8131/api/v1 DB=<copy> FAKE_AUDIO=1 node --experimental-websocket test/jam-links.mjs
// Clean up: manage.py shell -c "from accounts.models import User; User.objects.filter(username__startswith='e2e_jl_').delete()"
import { mkdirSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { launch, openPage, sleep } from "./cdp.mjs";

const APP = (process.env.APP || "http://localhost:4431/").replace(/\/?$/, "/");
const API = process.env.API || "http://localhost:8131/api/v1";
const PORT = Number(process.env.CDP_PORT || 9881);
const OUT = new URL("./out/jam-links/", import.meta.url);
mkdirSync(OUT, { recursive: true });

const results = [];
const check = (name, ok, detail = "") => {
  results.push(!!ok);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`);
};
const waitFor = async (p, expr, ms = 20000) => {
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
const UA_ANDROID = "Mozilla/5.0 (Linux; Android 14; RMX3521) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
const UA_IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
const JAMKIND = `document.querySelector('section[app-jam-page]')?.dataset.jam || null`;
const VIEW = `document.querySelector('.ytm-view')?.dataset.view || null`;
const LOCKED = `!!document.querySelector('section[app-auth-screen] #authTitle')`;

/** A fresh tab: storage cleared on the app's origin, mode set, optional UA, then `url`. */
const fresh = async (browser, { mode, ua, width = 390, height = 844, mobile = true, init = "", token = null } = {}) => {
  const p = await openPage(browser.port, { width, height, mobile, init });
  if (ua) await p.send("Emulation.setUserAgentOverride", { userAgent: ua });
  await p.send("Emulation.setFocusEmulationEnabled", { enabled: true }); // focus events as in a focused phone tab
  await p.goto(APP + "favicon.ico");
  await p.evaluate(`localStorage.clear(); sessionStorage.clear(); localStorage.setItem('marrowModeLS', '${mode}');${token ? ` localStorage.setItem('marrowTokenLS', '${token}');` : ""}`);
  return p;
};
const loginForm = async (p, user, pass) => {
  await waitFor(p, `!!document.querySelector('section[app-auth-screen] input[name="username"]')`, 15000);
  const tab = await p.evaluate(`document.querySelector('section[app-auth-screen] [role="tab"][aria-selected="true"]')?.textContent.trim()`);
  if (tab !== "Log in") await p.evaluate(`[...document.querySelectorAll('section[app-auth-screen] [role="tab"]')].find(b => b.textContent.trim() === 'Log in').click()`);
  await sleep(200);
  await p.evaluate(`(() => {
    const set = (n, v) => { const i = document.querySelector('section[app-auth-screen] input[name="' + n + '"]'); i.value = v; i.dispatchEvent(new Event('input', { bubbles: true })); };
    set('username', ${JSON.stringify(user)}); set('password', ${JSON.stringify(pass)});
  })()`);
  await sleep(200);
  await p.evaluate(`document.querySelector('section[app-auth-screen] .auth-submit').click()`);
};

const t = Date.now().toString(36);
const PASS = "bones-and-vinyl-42";
const browser = await launch(PORT);
try {
  const users = { a: `e2e_jl_a_${t}`, b: `e2e_jl_b_${t}` };
  const a = (await api("POST", "auth/signup", { username: users.a, password: PASS })).data?.token;
  const b = (await api("POST", "auth/signup", { username: users.b, password: PASS })).data?.token;
  check("two throwaway accounts", a && b);
  if (process.env.DB) for (const u of Object.values(users)) execFileSync("sqlite3", ["-cmd", ".timeout 8000", process.env.DB, `UPDATE accounts_user SET email_verified_at = datetime('now'), email = '${u}@example.com' WHERE username = '${u}'`]);
  else console.log("(no DB= given: the accounts stay unverified and the login gate may block them)");
  const jam = await api("POST", "jams", { playing: false }, a);
  const token = jam.data?.token;
  check("A starts a Jam (API, no song)", jam.status === 201 && token, token);
  const link = `${APP}jam/${token}`;
  const leaveB = () => api("POST", `jams/${token}/leave`, {}, b);

  // ================= 1. desktop website =================
  console.log("\n== website, desktop ==");
  let p = await fresh(browser, { mode: "web", width: 1440, height: 900, mobile: false });
  await p.goto(link);
  await waitFor(p, LOCKED, 15000);
  check("desktop: login screen, no app chooser", (await p.evaluate(LOCKED)) && !(await p.evaluate(`!!document.querySelector('#jamAppChoice')`)));
  await loginForm(p, users.b, PASS);
  check("desktop: after logging in → the invite page with Join", !!(await waitFor(p, `${JAMKIND} === 'invite' && !!document.querySelector('#jamJoin')`, 15000)));
  check("desktop: no “Open in the Marrow app”, no old paste tip", !(await p.evaluate(`!!document.querySelector('#jamOpenApp, #jamAppTip')`)));
  p.close();

  // ================= 2. Android phone website =================
  console.log("\n== website, Android phone ==");
  p = await fresh(browser, { mode: "web", ua: UA_ANDROID });
  await p.goto(link);
  const choose = await waitFor(p, `document.querySelector('#jamAppChoice')?.dataset.state || null`, 15000);
  check("Android: the chooser shows (Continue in app / web)", choose === "choose" && (await p.evaluate(`!!document.querySelector('#jamContinueApp') && !!document.querySelector('#jamContinueWeb')`)));
  check("…above the login screen (taps reach the chooser)", await p.evaluate(`(() => { const b = document.querySelector('#jamContinueApp').getBoundingClientRect(); const el = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2); return !!el?.closest('#jamAppChoice'); })()`));
  const geo = await p.evaluate(`(() => { const c = document.querySelector('#jamAppChoice .jac-card').getBoundingClientRect(); return { w: c.width, bottom: c.bottom, h: innerHeight, sw: document.documentElement.scrollWidth }; })()`);
  check("…phone layout: bottom card, full width, no sideways scroll", geo.w === 390 && Math.abs(geo.bottom - geo.h) < 2 && geo.sw <= 390, JSON.stringify(geo));
  await sleep(1500);
  check("…focus stays on the card, not a login field (no keyboard over it)", await p.evaluate(`!!document.activeElement?.closest('#jamAppChoice') && document.activeElement.tagName !== 'INPUT'`), await p.evaluate(`document.activeElement?.tagName + '#' + document.activeElement?.id`));
  await shot(p, "android-choose.png");
  const href = await p.evaluate(`document.querySelector('#jamContinueApp').getAttribute('href')`);
  const im = /^intent:\/\/jam\/([^#]+)#Intent;(.*);end$/.exec(href || "");
  const parts = Object.fromEntries((im?.[2] || "").split(";").map((kv) => kv.split(/=(.*)/s).slice(0, 2)));
  check("intent URL: intent://jam/<token>#Intent;…;end", im && im[1] === token, href);
  check("intent URL: scheme=marrow, package=com.parvpaigwar.marrow", parts.scheme === "marrow" && parts.package === "com.parvpaigwar.marrow", JSON.stringify(parts));
  check("intent URL: fallback = this invite page + ?app=missing", decodeURIComponent(parts["S.browser_fallback_url"] || "") === `${link}?app=missing`, decodeURIComponent(parts["S.browser_fallback_url"] || ""));
  await p.evaluate(`document.querySelector('#jamContinueWeb').click()`);
  await sleep(300);
  check("Continue in web → chooser gone, login screen", !(await p.evaluate(`!!document.querySelector('#jamAppChoice')`)) && (await p.evaluate(LOCKED)));
  await loginForm(p, users.b, PASS);
  check("…log in → the invite page with Join", !!(await waitFor(p, `${JAMKIND} === 'invite' && !!document.querySelector('#jamJoin')`, 15000)));
  const pill = await p.evaluate(`document.querySelector('#jamOpenApp')?.getAttribute('href') || null`);
  check("…invite page offers “Open in the Marrow app” (same intent)", pill && pill.startsWith(`intent://jam/${token}#Intent;`) && pill.includes("package=com.parvpaigwar.marrow"), pill);
  check("…no old paste tip", !(await p.evaluate(`!!document.querySelector('#jamAppTip')`)));
  await sleep(1200);
  await shot(p, "android-invite-web.png");
  await p.evaluate(`document.querySelector('#jamJoin').click()`);
  check("…Join → member of the Jam", !!(await waitFor(p, `${JAMKIND} === 'member'`, 15000)));
  await p.goto(link);
  await sleep(1500);
  check("reload in the same tab: not asked again", !(await p.evaluate(`!!document.querySelector('#jamAppChoice')`)));
  await leaveB();
  p.close();

  // ================= 3. Chrome's fallback: app missing / too old =================
  console.log("\n== website, fallback ?app=missing ==");
  p = await fresh(browser, { mode: "web", ua: UA_ANDROID });
  await p.goto(`${link}?app=missing`);
  const miss = await waitFor(p, `document.querySelector('#jamAppChoice')?.dataset.state || null`, 15000);
  check("fallback: “Couldn't open the app”", miss === "missing" && /Couldn't open the app/.test(await p.evaluate(`document.querySelector('#jamAppChoiceTitle').textContent`)));
  check("…Get the app = /download/marrow.apk", (await p.evaluate(`document.querySelector('#jamGetApp').getAttribute('href')`)) === "/download/marrow.apk");
  check("…?app=missing stripped from the address", !(await p.evaluate(`location.search.includes('app=')`)) && (await p.evaluate(`location.pathname`)).endsWith(`/jam/${token}`));
  await sleep(1000);
  check("…focus on the card here too", await p.evaluate(`!!document.activeElement?.closest('#jamAppChoice')`));
  await shot(p, "android-missing.png");
  await p.evaluate(`document.querySelector('#jamContinueWeb').click()`);
  await sleep(300);
  check("…Continue in web → login screen", !(await p.evaluate(`!!document.querySelector('#jamAppChoice')`)) && (await p.evaluate(LOCKED)));
  p.close();

  // ================= 4. iPhone =================
  p = await fresh(browser, { mode: "web", ua: UA_IPHONE });
  await p.goto(link);
  await waitFor(p, LOCKED, 15000);
  check("iPhone: no chooser (no app there)", !(await p.evaluate(`!!document.querySelector('#jamAppChoice')`)));
  p.close();

  // ================= 5. app, warm =================
  console.log("\n== app: link while running ==");
  p = await fresh(browser, { mode: "app", token: b });
  await p.goto(APP);
  await waitFor(p, `typeof window.__marrowAppLink === 'function' && !(${LOCKED})`, 20000);
  await sleep(1500);
  check("app: no website chooser", !(await p.evaluate(`!!document.querySelector('#jamAppChoice')`)));
  const h0 = await p.evaluate(`history.length`);
  check("app link (https) handled", await p.evaluate(`__marrowAppLink('https://marrow.fly.dev/listen/jam/${token}')`));
  check("…→ the Jam invite page with Join (accept)", !!(await waitFor(p, `${JAMKIND} === 'invite' && !!document.querySelector('#jamJoin')`, 15000)));
  await p.evaluate(`__marrowAppLink('marrow://jam/${token}')`);
  await sleep(600);
  const h1 = await p.evaluate(`history.length`);
  check("…the marrow:// form of the same tap: no second navigation", h1 === h0 + 1, `history ${h0} → ${h1}`);
  check("another host refused", !(await p.evaluate(`__marrowAppLink('https://evil.example/listen/jam/${token}')`)));
  check("unknown path refused", !(await p.evaluate(`__marrowAppLink('https://marrow.fly.dev/listen/album/${token}')`)));
  await p.evaluate(`document.querySelector('#jamJoin').click()`);
  check("…Join from the app → member", !!(await waitFor(p, `${JAMKIND} === 'member'`, 15000)));
  await p.evaluate(`__marrowAppLink('marrow://p/abcdefgh1234')`);
  check("marrow://p/<token> → shared playlist page", !!(await waitFor(p, `${VIEW} === 'shared-playlist'`, 8000)));
  await p.evaluate(`__marrowAppLink('https://marrow.fly.dev/listen/blend/abcdefgh1234')`);
  check("/listen/blend/<token> → Blend invite page", !!(await waitFor(p, `${VIEW} === 'blend-invite'`, 8000)));
  await leaveB();
  p.close();

  // ================= 6. app, cold start behind the login gate =================
  console.log("\n== app: cold start with a link, logged out ==");
  p = await fresh(browser, { mode: "app", init: `window.__marrowLaunchUrl = 'https://marrow.fly.dev/listen/jam/${token}';` });
  await p.goto(APP);
  await waitFor(p, LOCKED, 15000);
  check("cold start: login screen first", await p.evaluate(LOCKED));
  await loginForm(p, users.b, PASS);
  check("…after logging in → the Jam invite page", !!(await waitFor(p, `${JAMKIND} === 'invite' && !!document.querySelector('#jamJoin')`, 15000)));
  await sleep(1200);
  await shot(p, "app-cold-invite.png");
  await p.goto(APP);
  await waitFor(p, `!(${LOCKED}) && !!document.querySelector('.App__main-view, main[app-main-view]')`, 15000);
  await sleep(2500);
  check("reload (bundle switch): the launch link isn't opened again", (await p.evaluate(JAMKIND)) === null, `jam page: ${await p.evaluate(JAMKIND)}`);
  const errs = p.logs.filter((l) => /^EXC/.test(l));
  check("no uncaught errors", errs.length === 0, errs.slice(0, 3).join(" | "));
  p.close();

  await api("POST", `jams/${token}/end`, {}, a);
} catch (e) {
  check("no crash", false, e.stack);
} finally {
  browser.close();
}
const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);
