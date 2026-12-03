// Signup with username + email only, the mandatory code gate, "Set your password", and the admin's Verified toggle
// (2026-12-03). Web mode, real app, desktop 1440 + phone 390. Throwaway e2e_so_* accounts (deleted at the end).
// Needs: the dev server (APP), Django (API) whose database / SECRET_KEY this script's `manage.py shell` also uses
// (pass the same SQLITE_PATH / SECRET_KEY env), and a VERIFIED staff account: ADMIN_USER / ADMIN_PASS.
// The server keeps only an HMAC of a code, so the test plants a known code's hash (like otp.mjs).
//  1. (both sizes) the Sign up form has only username + email · the gate after signup: code step, spam hint, no Skip,
//     Log out · wrong code → "tries left" · right code → "Set your password" (eye, optional confirm, mismatch) → the
//     app with the welcome toast, the player bar unlocked · log out → log in with the new password works.
//  2. signing up again with the same username + email resends the code and continues (same account, no error).
//  3. an older unverified account (password, email) is gated after login; one without an email gets "Add your email".
//  4. admin toggle: the gated listener gets in within ~15 s without a reload and can log in with 123456; the toggle on
//     an account with its own password keeps it; un-verify / verify on the listener's page; KPI "verified" stays right.
// Screenshots: test/out/signup-otp/.
// Run: APP=http://localhost:4410/ API=http://localhost:8110/api/v1 ADMIN_USER=e2eadmin ADMIN_PASS=… \
//      SQLITE_PATH=<the copy> SECRET_KEY=x node --experimental-websocket test/signup-otp.mjs
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { launch, openPage, sleep } from "./cdp.mjs";

const APP = process.env.APP || "http://localhost:4280/";
const API = process.env.API || "http://localhost:8000/api/v1";
const { ADMIN_USER, ADMIN_PASS } = process.env;
if (!ADMIN_USER || !ADMIN_PASS) throw new Error("set ADMIN_USER and ADMIN_PASS (a verified staff account)");
const BACKEND = fileURLToPath(new URL("../../backend/", import.meta.url));
const OUT = fileURLToPath(new URL("./out/signup-otp/", import.meta.url));
mkdirSync(OUT, { recursive: true });

const djangoShell = (code) =>
  execFileSync(process.env.PY || `${BACKEND}venv/bin/python`, ["manage.py", "shell", "-c", code], { cwd: BACKEND, encoding: "utf8" }).trim();
const KNOWN = "246810";
const plantCode = (username) =>
  djangoShell(`from accounts.models import User; from ytmusic.models import EmailCode; from services.email_verification import _code_hash
u = User.objects.get(username=${JSON.stringify(username)})
print(EmailCode.objects.filter(user=u).update(code_hash=_code_hash(u, u.email, ${JSON.stringify(KNOWN)})))`).split("\n").pop();

const results = [];
const users = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`);
};
const api = async (path, body, token) => {
  const r = await fetch(`${API}/${path}`, {
    method: body ? "POST" : "GET",
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Token ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, data: await r.json().catch(() => null) };
};
const waitFor = async (p, expr, ms = 15000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await p.evaluate(expr).catch(() => null);
    if (v) return v;
    await sleep(200);
  }
  return null;
};
const shot = async (p, name) => writeFileSync(`${OUT}${name}.png`, Buffer.from(await p.screenshot(), "base64"));
const typeInto = (p, sel, value) =>
  p.evaluate(`(() => { const i = document.querySelector(${JSON.stringify(sel)}); i.value = ${JSON.stringify(value)}; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
const click = (p, sel) => p.evaluate(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e?.click(); return !!e; })()`);
const clickText = (p, sel, text) =>
  p.evaluate(`(() => { const b = [...document.querySelectorAll(${JSON.stringify(sel)})].find(e => e.textContent.trim().startsWith(${JSON.stringify(text)})); b && b.click(); return !!b; })()`);
const typeCode = async (p, code) => {
  await waitFor(p, `(() => { const b = document.querySelector('#authGate .otp-box'); return b && !b.disabled; })()`, 5000);
  await p.evaluate(`document.querySelector('#authGate .otp-box').focus()`);
  for (const ch of code) {
    await p.send("Input.insertText", { text: ch });
    await sleep(40);
  }
};
const step = (p) => p.evaluate(`document.querySelector('#authGate')?.dataset.step || (document.querySelector('section.auth') ? 'form' : 'app')`);
const overflow = (p) => p.evaluate(`document.documentElement.scrollWidth > innerWidth + 1`);

/** The app with the Log in screen forced on: /config answers allowGuest=false (as on the live site). */
async function gatedPage(browser, opts) {
  const p = await openPage(browser.port, { ...opts, block: ["*googlevideo.com*", "*youtube.com/iframe_api*", "*.mp3*", "*.m4a*"] });
  const real = await (await fetch(`${API}/config`)).json();
  const body = Buffer.from(JSON.stringify({ ...real, allowGuest: false })).toString("base64");
  p.on(async (m) => {
    if (m.method !== "Fetch.requestPaused") return;
    const { requestId, request } = m.params;
    if (request.method === "OPTIONS") return p.send("Fetch.continueRequest", { requestId });
    await p.send("Fetch.fulfillRequest", {
      requestId, responseCode: 200, body,
      responseHeaders: [{ name: "Content-Type", value: "application/json" }, { name: "Access-Control-Allow-Origin", value: "*" }],
    });
  });
  await p.send("Fetch.enable", { patterns: [{ urlPattern: "*/api/v1/config*", requestStage: "Request" }] });
  return p;
}
const go = (p, url) => Promise.race([p.goto(url), sleep(20000)]);
async function fresh(p, token = null) {
  await go(p, APP);
  await sleep(400);
  await p.evaluate(`localStorage.clear(); localStorage.setItem('marrowModeLS', 'web')${token ? `; localStorage.setItem('marrowTokenLS', ${JSON.stringify(token)})` : ""}`);
  await go(p, APP);
}
async function uiSignup(p, user, email = `${user}@example.com`) {
  await waitFor(p, `document.querySelector('section.auth .auth-tabs')`);
  await clickText(p, "section.auth .auth-tabs button", "Sign up");
  await sleep(150);
  await typeInto(p, "section.auth input[name=username]", user);
  await typeInto(p, "section.auth input[name=email]", email);
  await click(p, "section.auth .auth-submit");
  return waitFor(p, `document.querySelector('#authGate')?.dataset.step`, 30000);
}
async function uiLogin(p, user, pass) {
  await waitFor(p, `document.querySelector('section.auth .auth-tabs')`);
  await clickText(p, "section.auth .auth-tabs button", "Log in");
  await sleep(150);
  await typeInto(p, "section.auth input[name=username]", user);
  await typeInto(p, "section.auth input[name=password]", pass);
  await click(p, "section.auth .auth-submit");
}

const admin = await api("auth/login", { username: ADMIN_USER, password: ADMIN_PASS });
check("admin logs in (verified staff)", admin.status === 200 && admin.data.user.isAdmin && !admin.data.user.needsVerification);
const A = admin.data.token;
const stamp = Date.now().toString(36);
const browser = await launch(Number(process.env.CDP_PORT || 9481));

async function mainFlow(size) {
  const phone = size === "390";
  const pw = Number(process.env.PHONE_W || 390); // WIDTH check: PHONE_W=360 ONLY=main
  const p = await gatedPage(browser, phone ? { width: pw, height: 800, mobile: true } : { width: 1440, height: 900 });
  const tag = phone ? (pw === 390 ? "phone" : `phone${pw}`) : "desktop";
  const u = `e2e_so_${phone ? "p" : "d"}${stamp}`;
  users.push(u);
  await fresh(p);
  await waitFor(p, `document.querySelector('section.auth .auth-tabs')`);
  await clickText(p, "section.auth .auth-tabs button", "Sign up");
  await sleep(250);
  const form = await p.evaluate(`[...document.querySelectorAll('section.auth form input')].map(i => i.name).join(',')`);
  check(`${tag}: the Sign up form has only username + email`, form === "username,email", form);
  const brand = await p.evaluate(`document.querySelector('.auth-kicker')?.textContent.trim()`);
  check(`${tag}: brand says Marrow Music`, brand === "Marrow Music", brand);
  check(`${tag}: no sideways scroll (form)`, !(await overflow(p)));
  await shot(p, `${tag}-1-signup-form`);

  const s1 = await uiSignup(p, u);
  check(`${tag}: signing up → the code gate`, s1 === "code", s1);
  const gate = await p.evaluate(`(() => ({ text: document.querySelector('#authGate').innerText, skip: !!document.querySelector('#otpSkip'),
    logout: !!document.querySelector('#gateLogout'), change: !!document.querySelector('#otpChangeEmail'),
    spam: document.querySelector('#otpSpamHint')?.innerText.trim(), resend: document.querySelector('#authGate .otp-resend')?.innerText }))()`);
  check(`${tag}: no Skip anywhere`, !gate.skip && !/skip/i.test(gate.text));
  check(`${tag}: Change email + Log out offered`, gate.change && gate.logout);
  check(`${tag}: spam hint under the boxes`, gate.spam === "Can't find it? Please check your Spam folder for the Marrow Music code.", gate.spam);
  check(`${tag}: resend countdown`, /Resend code in \d+s/.test(gate.resend || ""), gate.resend);
  check(`${tag}: no sideways scroll (gate)`, !(await overflow(p)));
  const token = await p.evaluate(`localStorage.getItem('marrowTokenLS')`);
  const me0 = await api("auth/me", null, token);
  check(`${tag}: account has no password yet`, me0.data.user.hasPassword === false && me0.data.user.needsVerification === true);
  const pw0 = await api("auth/password", { password: "sneaky-pass-1" }, token);
  check(`${tag}: server refuses a password before the code`, pw0.status === 403, `${pw0.status}`);
  const playing = await p.evaluate(`!!document.querySelector('.App.is-behind-auth')`);
  check(`${tag}: the app (and its player) stays behind the gate`, playing);
  await sleep(300);
  await shot(p, `${tag}-2-gate-code`);
  plantCode(u);
  await typeCode(p, "000000");
  const bad = await waitFor(p, `document.querySelector('#authGate .otp-msg--bad')?.innerText`, 8000);
  check(`${tag}: wrong code → tries left`, !!bad && /tries left/.test(bad), bad);
  await sleep(500);
  await typeCode(p, KNOWN);
  const s2 = await waitFor(p, `document.querySelector('#authGate')?.dataset.step === 'password' && 'password'`, 10000);
  check(`${tag}: right code → Set your password`, s2 === "password");
  await sleep(300);
  const pwForm = await p.evaluate(`(() => ({ title: document.querySelector('#authTitle')?.textContent.trim(), eye: !!document.querySelector('#authGate .auth-eye'),
    inputs: [...document.querySelectorAll('#authGate input')].map(i => i.type).join(','), focused: document.activeElement?.id }))()`);
  check(`${tag}: Set your password with an eye + optional confirm`, pwForm.title === "Set your password" && pwForm.eye && pwForm.inputs === "password,password", JSON.stringify(pwForm));
  await shot(p, `${tag}-3-set-password`);
  await typeInto(p, "#gatePassword", "abc");
  const disabled = await p.evaluate(`document.querySelector('#gatePasswordSave').disabled`);
  check(`${tag}: under 6 characters can't be saved`, disabled);
  await typeInto(p, "#gatePassword", "grave-digger-7");
  await click(p, "#authGate .auth-eye");
  const shown = await p.evaluate(`document.querySelector('#gatePassword').type`);
  check(`${tag}: the eye shows the password`, shown === "text");
  await typeInto(p, "#gatePassword2", "grave-digger-8");
  await click(p, "#gatePasswordSave");
  const mism = await waitFor(p, `document.querySelector('#authGate .auth-error')?.innerText`, 4000);
  check(`${tag}: confirm mismatch is caught`, !!mism && /match/.test(mism), mism);
  await typeInto(p, "#gatePassword2", "grave-digger-7");
  await click(p, "#gatePasswordSave");
  const inApp = await waitFor(p, `!document.querySelector('section.auth') && !document.querySelector('.App.is-behind-auth')`, 10000);
  check(`${tag}: password saved → into the app`, !!inApp);
  const toast = await waitFor(p, `[...document.querySelectorAll('.toast, [class*=toast]')].map(e => e.innerText).join(' ').match(/Welcome to Marrow/)?.[0]`, 5000);
  check(`${tag}: "Welcome to Marrow" toast`, !!toast, toast);
  await sleep(700);
  await shot(p, `${tag}-4-in-app`);
  // log out → log in with the new password
  await p.evaluate(`localStorage.removeItem('marrowTokenLS')`);
  await go(p, APP);
  await uiLogin(p, u, "grave-digger-7");
  const back = await waitFor(p, `!document.querySelector('section.auth')`, 10000);
  check(`${tag}: log in with the new password works (no gate)`, !!back);
  const exc = p.logs.filter((l) => l.startsWith("EXC"));
  check(`${tag}: no page exceptions`, !exc.length, exc.join(" | "));
  p.close();
}

async function resumeAndOldAccounts() {
  const p = await gatedPage(browser, { width: 1440, height: 900 });
  // 2. same username + email again → resend + continue
  const u = `e2e_so_r${stamp}`;
  users.push(u);
  const first = await api("auth/signup", { username: u, email: `${u}@example.com` });
  check("resume: first signup (API, no password)", first.status === 201 && first.data.user.hasPassword === false);
  await fresh(p);
  const s = await uiSignup(p, u);
  const tok = await p.evaluate(`localStorage.getItem('marrowTokenLS')`);
  const me = await api("auth/me", null, tok);
  check("resume: the same username + email continues to the code (no 'taken')", s === "code" && me.data?.user?.id === first.data.user.id, `${s}`);
  const spam = await p.evaluate(`!!document.querySelector('#otpSpamHint')`);
  check("resume: the code was (re)sent: spam hint shown", spam);
  const again = await api("auth/signup", { username: u, email: `other_${u}@example.com` });
  check("resume: another email with that username is still taken", again.data?.error?.code === "USERNAME_TAKEN");
  await shot(p, "desktop-5-resumed");

  // 3a. an older unverified account with a password + email: gated after login
  const o = `e2e_so_o${stamp}`;
  users.push(o);
  await api("auth/signup", { username: o, password: "old-bones-42", email: `${o}@example.com` });
  await fresh(p);
  await uiLogin(p, o, "old-bones-42");
  const so = await waitFor(p, `document.querySelector('#authGate')?.dataset.step`, 10000);
  check("old unverified account: gated after login (code step)", so === "code", so);
  const send = await p.evaluate(`document.querySelector('#authGate .otp-resend')?.innerText`);
  check("old unverified account: 'Send a code' offered", /Send a code/.test(send || ""), send);
  await shot(p, "desktop-6-old-account-gate");
  // Log out from the gate
  await click(p, "#gateLogout");
  const out = await waitFor(p, `!!document.querySelector('section.auth .auth-tabs')`, 5000);
  check("gate: Log out returns to the Log in screen", !!out);

  // 3b. an older account without an email: "Add your email" first
  const n = `e2e_so_n${stamp}`;
  users.push(n);
  await api("auth/signup", { username: n, password: "old-bones-42" });
  await uiLogin(p, n, "old-bones-42");
  const sn = await waitFor(p, `document.querySelector('#authGate')?.dataset.step`, 10000);
  check("no-email account: gated with Add your email", sn === "email", sn);
  await shot(p, "desktop-7-add-email");
  await typeInto(p, "#authGate input[name=newEmail]", `${n}@example.com`);
  await click(p, "#authGate .auth-submit");
  const sn2 = await waitFor(p, `document.querySelector('#authGate')?.dataset.step === 'code' && !!document.querySelector('#otpSpamHint')`, 10000);
  check("no-email account: adding one → code step with the spam hint", !!sn2);
  p.close();
}

async function adminToggle() {
  // the gated listener (phone) + the admin (desktop)
  const lp = await gatedPage(browser, { width: 390, height: 844, mobile: true });
  const g = `e2e_so_a${stamp}`;
  users.push(g);
  await fresh(lp);
  const s = await uiSignup(lp, g);
  check("admin toggle: the listener is gated", s === "code");
  const gTok = await lp.evaluate(`localStorage.getItem('marrowTokenLS')`);
  const gId = (await api("auth/me", null, gTok)).data.user.id;
  const own = `e2e_so_w${stamp}`;
  users.push(own);
  const ownRes = await api("auth/signup", { username: own, password: "my-own-bones-9", email: `${own}@example.com` });

  // server: only staff
  const forbidden = await api(`admin/users/${gId}/verify`, { verified: true }, ownRes.data.token);
  check("server: a normal user gets 403", forbidden.status === 403, `${forbidden.status}`);

  // the admin in a SEPARATE browser (own localStorage: the same origin would share the login token with the listener)
  const adminBrowser = await launch(Number(process.env.CDP_PORT || 9481) + 1);
  for (const phone of [false, true]) {
    const tag = phone ? "phone" : "desktop";
    const ap = await openPage(adminBrowser.port, phone ? { width: 390, height: 844, mobile: true } : { width: 1440, height: 900 });
    await fresh(ap, A);
    await waitFor(ap, `document.querySelector('.App__user')`);
    await sleep(800);
    await click(ap, ".App__user");
    await waitFor(ap, `!!document.querySelector('#adminProfileRow')`, 8000);
    await click(ap, "#adminProfileRow");
    const kpi = async () => Number(((await waitFor(ap, `document.querySelector('.adm-tile[data-metric="verified"] b')?.textContent`, 10000)) || "").replace(/\D/g, ""));
    const before = await kpi();
    await click(ap, '.adm-tab[data-tab="listeners"]');
    await waitFor(ap, `document.querySelector('#admUserSearch')`);
    const target = phone ? own : g;
    await typeInto(ap, "#admUserSearch", target);
    const row = `.adm-users li[data-user="${target}"]`;
    await waitFor(ap, `!!document.querySelector('${row} .adm-switch')`, 10000);
    const was = await ap.evaluate(`document.querySelector('${row} .adm-switch').getAttribute('aria-checked')`);
    check(`${tag}: the toggle shows Not verified`, was === "false", was);
    await ap.evaluate(`document.querySelector('${row} .adm-switch').click()`);
    const toggledAt = Date.now();
    const msg = await waitFor(ap, `document.querySelector('${row} .adm-verify-msg')?.textContent.trim()`, 8000);
    const want = phone ? "Verified." : "Verified. Password set to 123456.";
    check(`${tag}: admin sees "${want}"`, msg === want, msg);
    const on = await ap.evaluate(`document.querySelector('${row} .adm-switch').getAttribute('aria-checked')`);
    check(`${tag}: the toggle is on, updated in place`, on === "true" && !!(await ap.evaluate(`!!document.querySelector('#admUserSearch')`)));
    check(`${tag}: nothing wider than the screen`, !(await overflow(ap)));
    await shot(ap, `${tag}-8-admin-toggle`);
    await click(ap, '.adm-tab[data-tab="overview"]');
    const after = await kpi();
    const server = (await api("admin/overview?period=all", null, A)).data.users.verified;
    check(`${tag}: KPI "verified emails" +1 and matches the server`, after === before + 1 && after === server, `${before} → ${after} (server ${server})`);

    if (!phone) {
      // the gated listener gets in within ~15 s, without a reload
      const inside = await waitFor(lp, `!document.querySelector('section.auth')`, 25000);
      const took = Math.round((Date.now() - toggledAt) / 1000);
      const still = await lp.evaluate(`localStorage.getItem('marrowTokenLS')`);
      check("listener: the gate opens by itself within ~15 s of the toggle (own login, no reload)",
        !!inside && took <= 20 && still === gTok, `${took} s after the toggle`);
      await sleep(600);
      await shot(lp, "phone-9-let-in-by-admin");
      const login = await api("auth/login", { username: g, password: "123456" });
      check("listener: can log in with 123456", login.status === 200);
      // the listener's page: toggle off and on again, password untouched
      await click(ap, '.adm-tab[data-tab="listeners"]');
      await waitFor(ap, `document.querySelector('#admUserSearch')`);
      await typeInto(ap, "#admUserSearch", g);
      await waitFor(ap, `!!document.querySelector('${row} .adm-row')`, 8000);
      await click(ap, `${row} .adm-row`);
      const sw = await waitFor(ap, `!!document.querySelector('.adm-person .adm-switch[aria-checked="true"]')`, 10000);
      check("listener page: the toggle is there and on", !!sw);
      await click(ap, ".adm-person .adm-switch");
      const off = await waitFor(ap, `document.querySelector('.adm-person .adm-switch')?.getAttribute('aria-checked') === 'false' && document.querySelector('.adm-person .adm-sub:nth-of-type(3)')?.textContent`, 8000);
      check("listener page: un-verify updates the page in place", !!off && /not verified/.test(off), off);
      await shot(ap, "desktop-10-admin-user-page");
      await click(ap, ".adm-person .adm-switch");
      const msg2 = await waitFor(ap, `document.querySelector('.adm-person .adm-switch[aria-checked="true"]') && document.querySelector('.adm-person .adm-verify-msg')?.textContent.trim()`, 8000);
      check("listener page: verifying again keeps the password (Verified.)", msg2 === "Verified.", msg2);
      const again = await api("auth/login", { username: g, password: "123456" });
      check("listener: 123456 still works after off/on", again.status === 200);
    } else {
      const keep = await api("auth/login", { username: own, password: "my-own-bones-9" });
      const not = await api("auth/login", { username: own, password: "123456" });
      check("own password: kept after the admin's toggle (123456 refused)", keep.status === 200 && not.status === 401);
    }
    const exc = ap.logs.filter((l) => l.startsWith("EXC"));
    check(`${tag}: no page exceptions (admin)`, !exc.length, exc.join(" | "));
    ap.close();
  }
  adminBrowser.close();
  lp.close();
}

try {
  const only = process.env.ONLY || "";
  if (!only || only === "main") {
    await mainFlow("1440");
    await mainFlow("390");
  }
  if (!only || only === "resume") await resumeAndOldAccounts();
  if (!only || only === "admin") await adminToggle();
} finally {
  for (const u of users) {
    const out = djangoShell(`from accounts.models import User; print(User.objects.filter(username=${JSON.stringify(u)}).delete()[0])`);
    console.log(`cleanup: deleted ${u} (${out.split("\n").pop()} rows)`);
  }
  console.log(`\n${results.filter(Boolean).length}/${results.length} passed  (screenshots in ${OUT})`);
  await browser.close();
  process.exit(results.length && results.every(Boolean) ? 0 : 1);
}
