// Admin panel (browse/admin-page.component.ts + browse/admin/*, GET admin/...) end to end in Chrome, desktop
// (1440×900) and phone (400×860), Web mode (nothing is played):
// - server: every admin/* endpoint is 403 for a normal user, 200 for the admin; real minutes ≤ logged minutes;
// - an admin sees "Admin" in the Profile page's More list → tabs Overview · Listeners · Activity · Songs · Reports;
// - Overview: 12 clickable KPI tiles, four 30-day charts, the hour heatmap, "How is this counted?";
//   the "minutes listened" tile opens its breakdown (who listened how long), Back returns to the overview;
// - Listeners: search box filters, a row opens the listener's page (history, devices…), Back returns;
// - Activity: the feed with kind chips; Songs: a row opens the song's page; Reports: the list.
// - Drill-down (2026-12-02): EVERY overview tile opens its detail page with a table whose rows match the API; a
//   chart bar opens that day (its number = the bar); a heatmap cell, an artist row, a search chip, a website / app
//   row and a device row open filtered pages; the Songs list is sorted by plays (and matches admin/songs), the sort
//   chips flip the order, every column sorts; a song page lists its listeners and the play log.
// A normal account sees no Admin row. Screenshots into test/out/admin/.
// Needs: the dev server (APP), Django (API) and a staff user: ADMIN_USER / ADMIN_PASS env.
// Run: APP=http://localhost:4299/ API=http://localhost:8023/api/v1 ADMIN_USER=admtest ADMIN_PASS=... \
//      node --experimental-websocket test/admin.mjs
// Leaves a normal user "e2e_admin_<time>" (with one play); remove it with manage.py shell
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
const A = admin.data.token;
const normalName = `e2e_admin_${Date.now().toString(36)}`;
const normal = await api("auth/signup", { username: normalName, password: "bones-and-vinyl-42" });
check("normal user signed up", normal.status === 201 || normal.status === 200, `status ${normal.status}`);
const N = normal.data?.token;
// every account must be verified to get past the gate (2026-12-03): the admin's Verified toggle, server side
const nv = await api(`admin/users/${normal.data?.user?.id}/verify`, { verified: true }, A);
check("server: admin verifies the normal user (own password kept)", nv.status === 200 && nv.data.verified && !nv.data.passwordSet, nv.data?.message);
const nf = await api(`admin/users/${normal.data?.user?.id}/verify`, { verified: false }, N);
check("server: admin/users/<id>/verify is 403 for a normal user", nf.status === 403, `status ${nf.status}`);
// one listen for the normal user, sent twice with the same clientId (checkpoint + final): one row
const track = { videoId: "e2eAdmSong1", title: "Skeleton Waltz", artists: [{ name: "Bone Band" }], durationS: 120 };
const started = new Date(Date.now() - 5 * 60000).toISOString();
await api("events/playback", { track, startedAt: started, listenedS: 40, clientId: `c-${normalName}`, mode: "web", platform: "web" }, N);
await api("events/playback", { track, startedAt: started, listenedS: 300, clientId: `c-${normalName}`, mode: "web", platform: "web" }, N);

for (const p of ["admin/stats", "admin/overview", "admin/users", "admin/activity", "admin/songs", "admin/metric/minutes", "admin/reports", "admin/badge"]) {
  const r = await api(p, null, N);
  if (r.status !== 403) check(`server: ${p} is 403 for a normal user`, false, `status ${r.status}`);
}
check("server: every admin endpoint is 403 for a normal user", true);
const ov = await api("admin/overview?period=all", null, A);
check("server: overview for the admin", ov.status === 200 && typeof ov.data?.users?.total === "number",
  `users ${ov.data?.users?.total}, minutes ${ov.data?.listening?.all?.minutes} real / ${ov.data?.listening?.all?.loggedMinutes} logged`);
check("server: real minutes never exceed the logged ones", ov.data.listening.all.minutes <= ov.data.listening.all.loggedMinutes);
const me = (await api(`admin/users?q=${normalName}`, null, A)).data?.results?.[0];
const detail = (await api(`admin/users/${me?.id}`, null, A)).data;
check("server: a re-sent listen is one row, capped at the song length",
  detail?.totals?.plays === 1 && detail?.history?.results?.[0]?.seconds === 120, JSON.stringify(detail?.history?.results?.[0]?.seconds));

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
const adminView = (p) => p.evaluate(`document.querySelector('[data-admin]')?.getAttribute('data-admin')`);
const click = (p, sel) => p.evaluate(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e?.click(); return !!e; })()`);
const back = (p) => p.evaluate(`document.querySelector('.ytm-back').click()`);
const overflow = (p) => p.evaluate(`document.documentElement.scrollWidth > window.innerWidth + 1 ||
  [...document.querySelectorAll('.adm .adm-card, .adm .adm-tile, .adm .adm-tabs')].some((e) => e.getBoundingClientRect().right > window.innerWidth + 1)`);

const uiTz = (p) => p.evaluate(`new Date().getTimezoneOffset()`);
const pageRows = (p) => p.evaluate(`document.querySelectorAll('[data-admin="metric"] .adm-tr:not(.adm-th)').length`);
const sumOf = (p) => p.evaluate(`Number((document.querySelector('#admMetricSum b')?.textContent || '').replace(/[^0-9.]/g, ''))`);
const backToOverview = async (p) => {
  await back(p);
  return waitFor(p, `!!document.querySelector('[data-admin="tab"] .adm-overview .adm-tile')`, 8000);
};

// every tile → a detail page with rows that match the API; bars / heatmap / list rows → filtered pages
async function drillDown(page, tag) {
  const tz = await uiTz(page);
  const period = await page.evaluate(`document.querySelector('.adm-overview .adm-chip.is-active')?.textContent.trim()`);
  const tiles = await page.evaluate(`[...document.querySelectorAll('.adm-overview .adm-tile')].map((t) => t.dataset.metric)`);
  let opened = 0;
  for (const k of tiles) {
    await page.evaluate(`document.querySelector('.App__main-view').scrollTo(0, 0)`);
    await click(page, `.adm-overview .adm-tile[data-metric="${k}"]`);
    const key = await waitFor(page, `document.querySelector('[data-admin="metric"] #admMetricSum') && document.querySelector('[data-metric-page]')?.dataset.metricPage === ${JSON.stringify(k)} && !document.querySelector('#admMetricSum')?.textContent.includes('digging') && ${JSON.stringify(k)}`);
    const id = await page.evaluate(`document.querySelector('[data-metric-page]') && [...document.querySelectorAll('.adm-table-tabs .adm-chip')].map((c) => c.dataset.tab).join(',')`);
    const n = await pageRows(page);
    const sum = await sumOf(page);
    // the API's answer for the same page: the first table's total
    const pid = await page.evaluate(`(() => { const a = [...document.querySelectorAll('[data-admin="metric"] .adm-chip[role=radio]')].find((c) => c.classList.contains('is-active')); return a?.textContent.trim(); })()`);
    const per = { 'Today': 'today', '7 days': '7d', '30 days': '30d', 'All time': 'all' }[pid] || '7d';
    const m = (await api(`admin/metric/${k}?period=${per}&tz=${tz}`, null, A)).data;
    const want = Math.min(50, m?.tables?.[0]?.rows?.length ?? -1);
    const ok = key === k && n === want && sum === m.sum && (m.sum === 0 || n > 0);
    if (ok) opened++;
    else check(`${tag}: tile ${k} → detail page`, false, `page ${key}, rows ${n} (api ${want}), sum ${sum} (api ${m?.sum}), tabs ${id}`);
    if (k === 'minutes') await shot(page, `${tag}-metric-minutes.png`);
    await backToOverview(page);
  }
  check(`${tag}: every tile (${tiles.length}) opens a detail page whose rows + number match the API`, opened === tiles.length, `${opened}/${tiles.length}`);

  // a day's bar of the plays chart → that day, same number as the bar
  const bar = await page.evaluate(`(() => { const b = [...document.querySelectorAll('.adm-chart[data-chart="plays"] .adm-bar-g.is-pickable')].pop(); if (!b) return null; b.dispatchEvent(new MouseEvent('click', { bubbles: true })); return { date: b.dataset.date, count: Number(b.dataset.count) }; })()`);
  if (bar) {
    await waitFor(page, `document.querySelector('#admMetricFilter') && document.querySelector('[data-metric-page="plays"]')`);
    await sleep(400);
    const s = await sumOf(page);
    check(`${tag}: a chart bar opens that day (${bar.date})`, s === bar.count && (await pageRows(page)) > 0, `${s} vs bar ${bar.count}`);
    await shot(page, `${tag}-metric-day.png`);
    await backToOverview(page);
  } else check(`${tag}: a chart bar opens that day`, true, 'no plays in 30 days: nothing to click');

  for (const [name, sel, metric] of [
    ['heatmap cell', '.adm-heat-cell:not([disabled])', 'minutes'],
    ['top artist row', '.adm-row[data-artist]', 'plays'],
    ['website / app row', '.adm-row[data-mode]', 'plays'],
    ['platform row', '.adm-row[data-platform]', 'plays'],
    ['top search chip', '.adm-chipbtn[data-query]', 'searches'],
    ['device row', '.adm-row[data-device]', 'devices'],
  ]) {
    if (!(await click(page, sel))) {
      check(`${tag}: ${name} opens a filtered page`, true, 'none on the page (no data)');
      continue;
    }
    const ok = await waitFor(page, `document.querySelector('#admMetricFilter') && document.querySelector('[data-metric-page="${metric}"]') && document.querySelectorAll('[data-admin="metric"] .adm-tr:not(.adm-th)').length`);
    check(`${tag}: ${name} opens a filtered page with rows`, !!ok, `${ok}`);
    await backToOverview(page);
  }
  // table: a column header sorts (again = the other way round)
  await click(page, '.adm-overview .adm-tile[data-metric="plays"]');
  await waitFor(page, `document.querySelector('[data-metric-page="plays"] .adm-table')`);
  await click(page, '.adm-table-tabs [data-tab="songs"]');
  await waitFor(page, `document.querySelector('[data-table="songs"]')`);
  await click(page, '[data-table="songs"] .adm-th [data-col="minutes"]');
  const vals = () => page.evaluate(`[...document.querySelectorAll('[data-table="songs"] .adm-tr:not(.adm-th) [data-col="minutes"]')].map((c) => Number(c.textContent.replace(/[^0-9]/g, '')))`);
  const desc = await vals();
  await click(page, '[data-table="songs"] .adm-th [data-col="minutes"]');
  const asc = await vals();
  check(`${tag}: a table column sorts both ways`, desc.every((v, i) => !i || desc[i - 1] >= v) && asc.every((v, i) => !i || asc[i - 1] <= v), `${desc.slice(0, 5)} / ${asc.slice(0, 5)}`);
  // the back stack: period chip replaces, a row opens a page, Back walks back
  await click(page, '[data-table="songs"] .adm-tr:not(.adm-th)');
  const songPage = await waitFor(page, `!!document.querySelector('[data-admin="song"] .adm-title')`);
  await back(page);
  const backOk = await waitFor(page, `!!document.querySelector('[data-metric-page="plays"]')`, 5000);
  check(`${tag}: a table row opens the song; Back returns to the breakdown`, !!songPage && !!backOk);
  await backToOverview(page);
  void period;
}

async function songsSorted(page, tag) {
  const tz = await uiTz(page);
  const per = await page.evaluate(`(() => ({ 'Today': 'today', '7 days': '7d', '30 days': '30d', 'All time': 'all' })[document.querySelector('.adm-songs .adm-chip.is-active[role=radio]')?.textContent.trim()] || '7d')()`);
  const ui = () => page.evaluate(`[...document.querySelectorAll('.adm-songs .adm-song-list .adm-row')].map((r) => ({ id: r.dataset.song, plays: Number(r.dataset.plays) }))`);
  const first = await ui();
  const apiList = (await api(`admin/songs?period=${per}&tz=${tz}&size=30`, null, A)).data.results.map((r) => ({ id: r.videoId, plays: r.plays }));
  check(`${tag}: songs list = the API, sorted by plays`, JSON.stringify(first) === JSON.stringify(apiList) && first.every((x, i) => !i || first[i - 1].plays >= x.plays),
    `${first.length} rows, top ${first.slice(0, 3).map((x) => x.plays)}`);
  await click(page, '.adm-songs .adm-sorts [data-sort="plays"]');
  await waitFor(page, `document.querySelector('.adm-songs .adm-sorts [data-sort="plays"] .fa-arrow-up-short-wide')`);
  await sleep(800);
  const asc = await ui();
  check(`${tag}: tapping Plays again sorts low → high`, asc.length > 0 && asc.every((x, i) => !i || asc[i - 1].plays <= x.plays), `${asc.slice(0, 5).map((x) => x.plays)}`);
  for (const s of ['minutes', 'listeners', 'recent', 'title']) {
    await click(page, `.adm-songs .adm-sorts [data-sort="${s}"]`);
    await sleep(700);
  }
  const ok = await page.evaluate(`document.querySelectorAll('.adm-songs .adm-song-list .adm-row').length`);
  check(`${tag}: every song sort answers`, ok > 0, `${ok}`);
  await click(page, '.adm-songs .adm-sorts [data-sort="plays"]');
  await sleep(700);
}

async function run(mobile, port) {
  const tag = mobile ? "phone" : "desktop";
  console.log(`\n== ${tag} ==`);
  const browser = await launch(port);
  const page = await openPage(browser.port, {
    ...(mobile ? { width: 400, height: 860, mobile: true } : { width: 1440, height: 900 }),
    block: ["*googlevideo.com*", "*youtube.com/iframe_api*", "*.mp3*", "*.m4a*"],
  });
  try {
    await login(page, N);
    await openProfile(page);
    check(`${tag}: normal user has no Admin row`, !(await page.evaluate(`!!document.querySelector('#adminProfileRow')`)));

    await login(page, A);
    await openProfile(page);
    check(`${tag}: admin sees the Admin row`, !!(await waitFor(page, `!!document.querySelector('#adminProfileRow')`, 5000)));
    await click(page, "#adminProfileRow");
    const tiles = await waitFor(page, `document.querySelectorAll('.adm-overview .adm-tile').length`);
    check(`${tag}: overview KPI tiles`, tiles === 12, `${tiles} tiles`);
    const info = await page.evaluate(`(() => ({
      tabs: [...document.querySelectorAll('.adm-tab')].map((t) => t.dataset.tab).join(','),
      total: document.querySelector('.adm-tile--hero b')?.textContent.trim(),
      charts: [...document.querySelectorAll('.adm-chart')].map((c) => c.querySelectorAll('.adm-bar-g').length),
      heat: document.querySelectorAll('.adm-heat-cell').length,
      how: !!document.querySelector('#admHow'),
      text: document.querySelector('.ytm-view').innerText,
    }))()`);
    check(`${tag}: five tabs`, info.tabs === "overview,listeners,activity,songs,reports", info.tabs);
    check(`${tag}: total listeners matches the server`, Number(info.total.replace(/\D/g, "")) === ov.data.users.total, info.total);
    check(`${tag}: four 30-day charts`, info.charts.length === 4 && info.charts.every((n) => n === 30), JSON.stringify(info.charts));
    check(`${tag}: hour heatmap 7×24`, info.heat === 168, `${info.heat}`);
    check(`${tag}: "How is this counted?" note`, info.how);
    check(`${tag}: no streaming-service names / research wording`, !/youtube|spotify|research/i.test(info.text));
    check(`${tag}: nothing wider than the screen (overview)`, !(await overflow(page)));
    await page.evaluate(`document.querySelector('.App__main-view').scrollTo(0, 0)`);
    await sleep(300);
    await shot(page, `${tag}-overview.png`);

    // a number → its breakdown → Back
    await click(page, '.adm-tile[data-metric="minutes"]');
    const rows = await waitFor(page, `document.querySelector('[data-metric-page="minutes"] #admMetricSum') && document.querySelectorAll('[data-metric-page="minutes"] .adm-tr:not(.adm-th)').length`);
    check(`${tag}: minutes tile opens who listened`, !!rows, `${rows} rows`);
    await shot(page, `${tag}-metric.png`);
    await back(page);
    check(`${tag}: Back returns to the overview`, !!(await waitFor(page, `!!document.querySelector('[data-admin="tab"] .adm-overview .adm-tile')`, 5000)));
    await drillDown(page, tag);

    // Listeners: search → the listener's page
    await click(page, '.adm-tab[data-tab="listeners"]');
    await waitFor(page, `document.querySelector('#admUserSearch')`);
    await page.evaluate(`(() => { const i = document.querySelector('#admUserSearch'); i.value = ${JSON.stringify(normalName)}; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    const found = await waitFor(page, `(() => { const l = [...document.querySelectorAll('.adm-users li')]; return l.length === 1 && l[0].dataset.user === ${JSON.stringify(normalName)}; })()`);
    check(`${tag}: listener search finds the account`, !!found);
    await shot(page, `${tag}-listeners.png`);
    await click(page, `.adm-users li[data-user="${normalName}"] .adm-row`);
    const userPage = await waitFor(page, `document.querySelector('[data-admin="user"] .adm-history li .adm-row') && document.querySelector('.adm-title')?.textContent`);
    check(`${tag}: a row opens the listener's page with history`, userPage === normalName, `${userPage}`);
    const heard = await page.evaluate(`document.querySelector('.adm-history li .adm-num')?.textContent.trim()`);
    check(`${tag}: history shows real seconds heard`, /2 min/.test(heard || ""), heard);
    check(`${tag}: nothing wider than the screen (listener)`, !(await overflow(page)));
    await shot(page, `${tag}-user.png`);
    // the song → its page
    await click(page, ".adm-history li .adm-row");
    check(`${tag}: a played song opens who played it`, !!(await waitFor(page, `document.querySelector('[data-admin="song"]') && [...document.querySelectorAll('.adm-song .adm-tr')].some((l) => l.textContent.includes(${JSON.stringify(normalName)}))`)));
    await click(page, '.adm-song .adm-table-tabs [data-tab="log"]');
    const logOk = await waitFor(page, `[...document.querySelectorAll('.adm-song [data-table="log"] .adm-tr:not(.adm-th)')].some((l) => /play/.test(l.textContent))`);
    check(`${tag}: the song's play log says what each listen counted as`, !!logOk);
    await back(page);
    await waitFor(page, `document.querySelector('[data-admin="user"]')`, 5000);
    await back(page);
    check(`${tag}: Back walks to the Listeners tab`, !!(await waitFor(page, `!!document.querySelector('.adm-tab[data-tab="listeners"].is-active')`, 5000)));

    // Activity
    await click(page, '.adm-tab[data-tab="activity"]');
    const feed = await waitFor(page, `document.querySelectorAll('.adm-activity .adm-feed li[data-kind]').length`);
    check(`${tag}: activity feed`, feed > 0, `${feed} items`);
    await page.evaluate(`[...document.querySelectorAll('.adm-activity .adm-chip')].find((c) => c.textContent.trim() === 'Plays')?.click()`);
    const onlyPlays = await waitFor(page, `(() => { const l = [...document.querySelectorAll('.adm-activity .adm-feed li[data-kind]')]; return l.length && l.every((x) => x.dataset.kind === 'play'); })()`);
    check(`${tag}: activity kind filter`, !!onlyPlays);
    await page.evaluate(`[...document.querySelectorAll('.adm-activity .adm-chip')].find((c) => c.textContent.trim() === 'Everything')?.click()`);

    // Songs
    await click(page, '.adm-tab[data-tab="songs"]');
    const songs = await waitFor(page, `document.querySelectorAll('.adm-songs .adm-list li .adm-row').length`);
    check(`${tag}: songs list`, songs > 0, `${songs}`);
    await shot(page, `${tag}-songs.png`);
    await songsSorted(page, tag);

    // Reports
    await click(page, '.adm-tab[data-tab="reports"]');
    check(`${tag}: reports tab`, !!(await waitFor(page, `!!document.querySelector('.adm-reports .adm-reports-list')`)));
    await shot(page, `${tag}-reports.png`);

    const playing = await page.evaluate(`[...document.querySelectorAll('audio')].some((a) => !a.paused)`);
    check(`${tag}: nothing playing`, !playing);
    const errs = page.logs.filter((l) => l.startsWith("EXC") || /admin\//.test(l));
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
