// Admin overview page (browse/admin-page.component.ts + GET admin/stats) end to end in Chrome, desktop (1440×900)
// and phone (400×860), Web mode (nothing is played):
// an admin (Django is_staff) sees "Admin" in the Profile page's More list → the page shows KPI tiles, the two
// 30-day charts, top lists, all listeners (full details) and the activity feed; Refresh reloads it.
// A normal account sees no Admin row and the server answers 403.
// Screenshots into test/out/admin/ (top / middle / bottom of the page).
// Needs: the dev server (APP), Django (API) and a staff user: ADMIN_USER / ADMIN_PASS env.
// Run: APP=http://localhost:4291/ API=http://localhost:8010/api/v1 ADMIN_USER=admtest ADMIN_PASS=... \
//      node --experimental-websocket test/admin.mjs
// Leaves a normal user "e2e_admin_<time>"; remove it with manage.py shell
//   "from accounts.models import User; User.objects.filter(username__startswith='e2e_admin_').delete()"
import { mkdirSync, writeFileSync } from "node:fs";
import { launch, openPage, sleep } from "./cdp.mjs";

const APP = process.env.APP || "http://localhost:4280/";
const API = process.env.API || "http://localhost:8000/api/v1";
const { ADMIN_USER, ADMIN_PASS } = process.env;
if (!ADMIN_USER || !ADMIN_PASS) throw new Error("set ADMIN_USER and ADMIN_PASS (a staff account)");
const OUT = new URL("./out/admin/", import.meta.url);
mkdirSync(OUT, { recursive: true });

const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`);
};
const waitFor = async (p, expr, ms = 15000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await p.evaluate(expr).catch(() => null);
    if (v) return v;
    await sleep(250);
  }
  return null;
};
const shot = async (p, name) => writeFileSync(new URL(name, OUT), Buffer.from(await p.screenshot(), "base64"));
const api = async (path, body, token) => {
  const r = await fetch(`${API}/${path}`, {
    method: body ? "POST" : "GET",
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Token ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, data: await r.json().catch(() => null) };
};

const admin = await api("auth/login", { username: ADMIN_USER, password: ADMIN_PASS });
check("admin can log in", admin.status === 200 && admin.data.user.isAdmin, `status ${admin.status}`);
const normalName = `e2e_admin_${Date.now().toString(36)}`;
const normal = await api("auth/signup", { username: normalName, password: "bones-and-vinyl-42" });
check("normal user signed up", normal.status === 201 || normal.status === 200, `status ${normal.status}`);
const forbidden = await api("admin/stats", null, normal.data?.token);
check("server: admin/stats is 403 for a normal user", forbidden.status === 403 && forbidden.data?.error?.code === "FORBIDDEN");
const stats = await api("admin/stats", null, admin.data.token);
check("server: admin/stats is 200 for the admin", stats.status === 200 && typeof stats.data?.users?.total === "number",
  `users ${stats.data?.users?.total}, plays ${stats.data?.plays?.total}`);
check("server: listeners carry full details", (stats.data?.latestUsers || []).every((u) => "likes" in u && "playlists" in u && "searches" in u));

// page.goto waits for the load event; never hang the run on it
const go = (page, url) => Promise.race([page.goto(url), sleep(20000)]);
async function login(page, token) {
  await go(page, APP);
  await sleep(600);
  await page.evaluate(`localStorage.clear(); localStorage.setItem('marrowModeLS', 'web'); localStorage.setItem('marrowTokenLS', ${JSON.stringify(token)})`);
  await go(page, APP);
  await waitFor(page, `document.querySelector('.App__user')`);
  await sleep(1500);
}
const openProfile = (p) => p.evaluate(`document.querySelector('.App__user').click()`).then(() => waitFor(p, `document.querySelector('#profileMore')`));

async function run(mobile, port) {
  const tag = mobile ? "phone" : "desktop";
  console.log(`\n== ${tag} ==`);
  const browser = await launch(port);
  // nothing should play: block media hosts outright
  const page = await openPage(browser.port, {
    ...(mobile ? { width: 400, height: 860, mobile: true } : { width: 1440, height: 900 }),
    block: ["*googlevideo.com*", "*youtube.com/iframe_api*", "*.mp3*", "*.m4a*"],
  });
  try {
    // ---- normal user: no Admin row ----
    await login(page, normal.data.token);
    await openProfile(page);
    check(`${tag}: normal user has no Admin row`, !(await page.evaluate(`!!document.querySelector('#adminProfileRow')`)));

    // ---- admin ----
    await login(page, admin.data.token);
    await openProfile(page);
    check(`${tag}: admin sees the Admin row`, !!(await waitFor(page, `!!document.querySelector('#adminProfileRow')`, 5000)));
    await page.evaluate(`document.querySelector('#adminProfileRow').click()`);
    const loaded = await waitFor(page, `document.querySelectorAll('.adm-tile').length`);
    check(`${tag}: KPI tiles shown`, loaded === 8, `${loaded} tiles`);
    const info = await page.evaluate(`(() => ({
      total: document.querySelector('.adm-tile--hero b')?.textContent.trim(),
      charts: document.querySelectorAll('.adm-chart').length,
      bars: [...document.querySelectorAll('.adm-chart')].map((c) => c.querySelectorAll('.adm-bar-g').length),
      users: document.querySelectorAll('.adm-users li').length,
      feed: document.querySelectorAll('.adm-feed li').length,
      text: document.querySelector('.ytm-view').innerText,
      overflow: document.documentElement.scrollWidth > window.innerWidth + 1 ||
        [...document.querySelectorAll('.adm .adm-card, .adm .adm-tile')].some((e) => e.getBoundingClientRect().right > window.innerWidth + 1),
    }))()`);
    check(`${tag}: total users matches the server`, Number(info.total.replace(/\D/g, "")) === stats.data.users.total, info.total);
    check(`${tag}: two 30-day charts`, info.charts === 2 && info.bars.every((n) => n === 30), JSON.stringify(info.bars));
    check(`${tag}: latest listeners listed`, info.users === stats.data.latestUsers.length, `${info.users}`);
    check(`${tag}: activity feed listed`, info.feed === stats.data.activity.length, `${info.feed}`);
    check(`${tag}: no streaming-service names / research wording`, !/youtube|spotify|research/i.test(info.text));
    check(`${tag}: nothing wider than the screen`, !info.overflow);

    const before = await page.evaluate(`document.querySelector('.adm-bar .App__search-note').textContent`);
    await page.evaluate(`document.querySelector('.adm-refresh').click()`);
    const spun = await waitFor(page, `document.querySelector('.adm-refresh[disabled]') || document.querySelector('.adm-tile')`, 3000);
    await waitFor(page, `!document.querySelector('.adm-refresh[disabled]')`);
    check(`${tag}: Refresh reloads`, !!spun && !!(await page.evaluate(`document.querySelector('.adm-tile--hero b')`)), before);

    // screenshots: the main view scrolls by itself
    const scroller = `document.querySelector('.App__main-view')`;
    await page.evaluate(`${scroller}.scrollTo(0, 0)`);
    await sleep(400);
    await shot(page, `${tag}-top.png`);
    await page.evaluate(`${scroller}.scrollTo(0, ${scroller}.scrollHeight / 2 - ${scroller}.clientHeight / 2)`);
    await sleep(400);
    await shot(page, `${tag}-middle.png`);
    await page.evaluate(`${scroller}.scrollTo(0, ${scroller}.scrollHeight)`);
    await sleep(400);
    await shot(page, `${tag}-bottom.png`);
    const playing = await page.evaluate(`[...document.querySelectorAll('audio')].some((a) => !a.paused)`);
    check(`${tag}: nothing playing`, !playing);
    const errs = page.logs.filter((l) => l.startsWith("EXC") || /admin\/stats/.test(l));
    check(`${tag}: no page errors`, !errs.length, errs.slice(0, 3).join(" | "));
  } finally {
    page.close();
    browser.close();
  }
}

await run(false, 9411);
await run(true, 9412);
const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} passed; screenshots in test/out/admin/`);
process.exit(passed === results.length ? 0 : 1);
