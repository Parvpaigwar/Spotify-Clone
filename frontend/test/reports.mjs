// Bug reports / suggestions end to end in Chrome (browse/reports/*, browse/admin/admin-report*.ts), desktop
// (1440×900) and phone (400×860), Web mode (nothing is played):
// - a listener: Profile → "Report a bug / Suggest something" → type, title, text, a screenshot (file picker), the
//   automatic context is shown → Send → lands on the report (Open, no answer yet) → My reports lists it;
// - the admin: badge with the new count on the Profile's Admin row → Reports tab → opens the report (text,
//   screenshot, context, reporter) → status "Fixed" + a reply → the badge is gone;
// - the listener: "My reports" shows the new answer dot → the report shows "Fixed" and the reply.
// Needs: the dev server (APP), Django (API) and a staff user: ADMIN_USER / ADMIN_PASS env.
// Run: APP=http://localhost:4299/ API=http://localhost:8023/api/v1 ADMIN_USER=admtest ADMIN_PASS=... \
//      node --experimental-websocket test/reports.mjs
// Leaves "e2e_rep_*" users (+ their reports); remove with manage.py shell
//   "from accounts.models import User; User.objects.filter(username__startswith='e2e_rep_').delete()"
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";
import { launch, openPage, sleep } from "./cdp.mjs";

const APP = process.env.APP || "http://localhost:4280/";
const API = process.env.API || "http://localhost:8000/api/v1";
const { ADMIN_USER, ADMIN_PASS } = process.env;
if (!ADMIN_USER || !ADMIN_PASS) throw new Error("set ADMIN_USER and ADMIN_PASS (a staff account)");
const OUT = new URL("./out/reports/", import.meta.url);
mkdirSync(OUT, { recursive: true });
// a real PNG "screenshot" (64×40, purple gradient) as the picked file, encoded here with zlib
function png(w, h) {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw.set([80 + x * 2, 30, 120 + y * 3], y * (w * 3 + 1) + 1 + x * 3);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
const PNG = png(64, 40);
const PNG_PATH = fileURLToPath(new URL("shot.png", OUT));
writeFileSync(PNG_PATH, PNG);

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
const api = async (path, body, token, method) => {
  const r = await fetch(`${API}/${path}`, {
    method: method || (body ? "POST" : "GET"),
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Token ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, data: await r.json().catch(() => null) };
};
const go = (page, url) => Promise.race([page.goto(url), sleep(20000)]);
async function login(page, token) {
  await go(page, APP);
  await sleep(600);
  await page.evaluate(`localStorage.clear(); localStorage.setItem('marrowModeLS', 'web'); localStorage.setItem('marrowTokenLS', ${JSON.stringify(token)})`);
  await go(page, APP);
  await waitFor(page, `!!document.querySelector('.App__user')`);
  await sleep(1500);
}
const openProfile = (p) => p.evaluate(`document.querySelector('.App__user').click()`).then(() => waitFor(p, `!!document.querySelector('#profileMore')`));
const click = (p, sel) => p.evaluate(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e?.click(); return !!e; })()`);
const type = (p, sel, value) => p.evaluate(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.value = ${JSON.stringify(value)}; e.dispatchEvent(new Event('input', { bubbles: true })); })()`);
const overflow = (p) => p.evaluate(`document.documentElement.scrollWidth > window.innerWidth + 1 ||
  [...document.querySelectorAll('.rp-form > *, .rp-list li, .adm-report .adm-card')].some((e) => e.getBoundingClientRect().right > window.innerWidth + 1)`);

const admin = await api("auth/login", { username: ADMIN_USER, password: ADMIN_PASS });
check("admin can log in", admin.status === 200 && admin.data.user.isAdmin);
const A = admin.data.token;

async function run(mobile, port) {
  const tag = mobile ? "phone" : "desktop";
  console.log(`\n== ${tag} ==`);
  const name = `e2e_rep_${Date.now().toString(36)}`;
  const user = await api("auth/signup", { username: name, password: "bones-and-vinyl-42" });
  const U = user.data?.token;
  check(`${tag}: listener signed up`, !!U);
  const browser = await launch(port);
  const page = await openPage(browser.port, {
    ...(mobile ? { width: 400, height: 860, mobile: true } : { width: 1440, height: 900 }),
    block: ["*googlevideo.com*", "*youtube.com/iframe_api*", "*.mp3*", "*.m4a*"],
  });
  const title = `Play does nothing (${tag})`;
  try {
    // ---- the listener writes a report ----
    await login(page, U);
    await openProfile(page);
    check(`${tag}: Profile has "Report a bug" and "My reports"`, !!(await page.evaluate(`!!document.querySelector('#reportProfileRow') && !!document.querySelector('#myReportsProfileRow')`)));
    await click(page, "#reportProfileRow");
    check(`${tag}: the form opens`, !!(await waitFor(page, `!!document.querySelector('[data-rp="new"] #rpTitle')`)));
    await click(page, '.rp-kind[data-kind="bug"]');
    await type(page, "#rpTitle", title);
    await type(page, "#rpBody", "Tapped play after the song ended, nothing happened.");
    const ctx = await page.evaluate(`[...document.querySelectorAll('.rp-context dt')].map((d) => d.textContent).join(',')`);
    check(`${tag}: automatic context is shown before sending`, /App version/.test(ctx) && /Mode/.test(ctx) && /Platform/.test(ctx) && /Page/.test(ctx), ctx);
    const { root } = await page.send("DOM.getDocument", { depth: -1, pierce: true });
    const { nodeId } = await page.send("DOM.querySelector", { nodeId: root.nodeId, selector: "#rpFiles" });
    await page.send("DOM.setFileInputFiles", { nodeId, files: [PNG_PATH] });
    const shots = await waitFor(page, `document.querySelectorAll('.rp-shot img').length`);
    check(`${tag}: a screenshot is attached (shrunk in the browser)`, shots === 1, `${shots}`);
    check(`${tag}: form fits the screen`, !(await overflow(page)));
    await shot(page, `${tag}-form.png`);
    await click(page, "#rpSend");
    const landed = await waitFor(page, `document.querySelector('[data-rp="one"] h1')?.textContent`);
    check(`${tag}: Send lands on the report`, landed === title, landed);
    check(`${tag}: it is Open with no answer yet`, !!(await waitFor(page, `document.querySelector('[data-rp="one"] .adm-status')?.textContent === 'Open' && !!document.querySelector('.rp-wait')`)));
    const mine = await api("reports", null, U);
    const rep = mine.data.reports.find((r) => r.title === title);
    check(`${tag}: server stored it with the screenshot and context`, rep?.imageCount === 1, JSON.stringify(rep && { imageCount: rep.imageCount }));
    const full = (await api(`reports/${rep.id}`, null, U)).data;
    check(`${tag}: context has app version, mode, platform, page`, !!(full.context.appVersion && full.context.mode === "web" && full.context.platform && full.context.page), JSON.stringify(full.context).slice(0, 160));

    // ---- the admin answers ----
    await login(page, A);
    await openProfile(page);
    const badge = await waitFor(page, `document.querySelector('#adminReportsBadge')?.textContent.trim()`);
    check(`${tag}: Admin row shows the new-reports badge`, Number(badge) >= 1, badge);
    await click(page, "#adminProfileRow");
    await waitFor(page, `!!document.querySelector('.adm-tab[data-tab="reports"]')`);
    check(`${tag}: Reports tab has the badge too`, !!(await waitFor(page, `!!document.querySelector('.adm-tab[data-tab="reports"] .adm-badge')`, 5000)));
    await click(page, '.adm-tab[data-tab="reports"]');
    const row = await waitFor(page, `!!document.querySelector('.adm-reports-list li[data-report="${rep.id}"].is-new')`);
    check(`${tag}: the report is listed as new`, !!row);
    await click(page, `.adm-reports-list li[data-report="${rep.id}"] .adm-row`);
    const opened = await waitFor(page, `document.querySelector('[data-admin="report"] .adm-title')?.textContent`);
    check(`${tag}: admin opens the report`, opened === title, opened);
    const detail = await page.evaluate(`(() => ({
      shots: document.querySelectorAll('.adm-shot img').length,
      reporter: document.querySelector('.adm-reporter b')?.textContent,
      ctx: document.querySelectorAll('.adm-context div').length,
      body: document.querySelector('.adm-body')?.textContent,
    }))()`);
    check(`${tag}: text, screenshot, context and reporter shown`, detail.shots === 1 && detail.reporter === name && detail.ctx >= 4 && /nothing happened/.test(detail.body), JSON.stringify(detail));
    await click(page, ".adm-shot");
    check(`${tag}: screenshot opens full size`, !!(await waitFor(page, `!!document.querySelector('.adm-zoom img')`, 3000)));
    await click(page, ".adm-zoom");
    await click(page, '.adm-report .adm-chip[data-status="fixed"]');
    check(`${tag}: status set to Fixed`, !!(await waitFor(page, `document.querySelector('.adm-person .adm-status')?.textContent === 'Fixed'`)));
    await type(page, "#admReply", "Thanks! Fixed in the next version.");
    await click(page, ".adm-send");
    check(`${tag}: reply sent`, !!(await waitFor(page, `/sent/.test(document.querySelector('.adm-report .adm-card-head--sub .App__search-note')?.textContent || '')`)));
    check(`${tag}: admin report page fits the screen`, !(await overflow(page)));
    await shot(page, `${tag}-admin-report.png`);
    // reporter link → their admin page
    await click(page, ".adm-reporter");
    check(`${tag}: reporter opens the listener's admin page`, (await waitFor(page, `document.querySelector('[data-admin="user"] .adm-title')?.textContent`)) === name);
    const badgeAfter = (await api("admin/badge", null, A)).data;
    check(`${tag}: opened report no longer counts as new`, badgeAfter && !(await api("admin/reports?status=fixed", null, A)).data.results.find((r) => r.id === rep.id)?.adminNew);

    // ---- the listener reads the answer ----
    await login(page, U);
    await openProfile(page);
    check(`${tag}: "My reports" shows a new-answer dot`, !!(await waitFor(page, `!!document.querySelector('#myReportsProfileRow .mw-dot')`)));
    await click(page, "#myReportsProfileRow");
    check(`${tag}: My reports lists it as Fixed`, !!(await waitFor(page, `document.querySelector('.rp-list li[data-report="${rep.id}"] .adm-status')?.textContent === 'Fixed'`)));
    await shot(page, `${tag}-mine.png`);
    await click(page, `.rp-list li[data-report="${rep.id}"] .rp-row`);
    const reply = await waitFor(page, `document.querySelector('.rp-reply p:last-child')?.textContent`);
    check(`${tag}: the listener sees the reply`, reply === "Thanks! Fixed in the next version.", reply);
    await shot(page, `${tag}-answer.png`);
    check(`${tag}: no streaming-service names`, !(await page.evaluate(`/youtube|spotify/i.test(document.querySelector('.ytm-view').innerText)`)));
    const errs = page.logs.filter((l) => l.startsWith("EXC") || /reports/.test(l) && /error/i.test(l));
    check(`${tag}: no page errors`, !errs.length, errs.slice(0, 3).join(" | "));
  } finally {
    page.close();
    browser.close();
  }
}

// guest / logged-out cannot send (server)
const anon = await fetch(`${API}/reports`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
check("server: no login, no report", anon.status === 401 || anon.status === 403, `status ${anon.status}`);

await run(false, 9421);
await run(true, 9422);
const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} passed; screenshots in test/out/reports/`);
process.exit(passed === results.length ? 0 : 1);
