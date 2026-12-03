// Email verification by 6-digit code, in the real app (web mode). Needs the dev server (APP, default :4280) and
// Django (API, default :8000; this script's `manage.py shell` must use the SAME database and SECRET_KEY as that
// server, so pass the same SQLITE_PATH / SECRET_KEY env if you set them there).
// The server stores only an HMAC of the code, so the test can't read it: it sets a known code's hash on the
// user's EmailCode row through `manage.py shell` (no test-only endpoint).
//  1. Profile page (local dev, guests allowed): sign up with username + email (2026-12-03) → the full-screen code
//     gate covers the app (also in local dev); a wrong code says "4 tries left"; pasting the right code verifies →
//     "Set your password" → the app; NO playlists (the starter playlists were removed on 2026-12-02).
//  2. The Log in screen (forced here by answering /config with allowGuest=false through CDP): sign up →
//     "Check your inbox" step (masked email, inputmode/autocomplete, resend countdown, spam hint), backspace, wrong
//     code, typing the right code → "Set your password" → the app. Desktop 1440 and phone 393.
//  3. Phone: 5 wrong codes → the code is dead; there is no Skip: "Log out" is the only way out (still unverified).
// Deletes its e2e_otp_* users. Screenshots in test/out/otp/.
// Run: APP=http://localhost:4302/ API=http://localhost:8302/api/v1 node --experimental-websocket test/otp.mjs
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { launch, openPage, sleep } from "./cdp.mjs";

const APP = process.env.APP || "http://localhost:4280/";
const API = process.env.API || "http://localhost:8000/api/v1";
const BACKEND = fileURLToPath(new URL("../../backend/", import.meta.url));
const OUT = fileURLToPath(new URL("./out/otp/", import.meta.url));
mkdirSync(OUT, { recursive: true });

const djangoShell = (code) =>
  execFileSync(process.env.PY || `${BACKEND}venv/bin/python`, ["manage.py", "shell", "-c", code], { cwd: BACKEND, encoding: "utf8" }).trim();
const KNOWN = "246810";
/** Replace the user's current code with KNOWN (same row: expiry and attempts stay as the server left them). */
const plantCode = (username) =>
  djangoShell(`from accounts.models import User; from ytmusic.models import EmailCode; from services.email_verification import _code_hash
u = User.objects.get(username=${JSON.stringify(username)})
print(EmailCode.objects.filter(user=u).update(code_hash=_code_hash(u, u.email, ${JSON.stringify(KNOWN)})))`).split("\n").pop();

const browser = await launch(Number(process.env.CDP_PORT || 9473));
let page;
const results = [];
const users = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`);
};
const waitFor = async (expr, ms = 15000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await page.evaluate(expr).catch(() => null);
    if (v) return v;
    await sleep(200);
  }
  return null;
};
const shot = async (name) => writeFileSync(`${OUT}${name}.png`, Buffer.from(await page.screenshot(), "base64"));
const typeInto = (sel, value) =>
  page.evaluate(`(() => { const i = document.querySelector(${JSON.stringify(sel)}); i.value = ${JSON.stringify(value)}; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
const clickText = (sel, text) =>
  page.evaluate(`(() => { const b = [...document.querySelectorAll(${JSON.stringify(sel)})].find(e => e.textContent.trim().startsWith(${JSON.stringify(text)})); b && b.click(); return !!b; })()`);
/** Real typing: focus the first box, then one key at a time (auto-advance moves the focus). */
const typeCode = async (scope, code) => {
  await waitFor(`(() => { const b = document.querySelector('${scope} .otp-box'); return b && !b.disabled; })()`, 5000);
  await page.evaluate(`document.querySelector('${scope} .otp-box').focus()`);
  for (const ch of code) {
    await page.send("Input.insertText", { text: ch });
    await sleep(40);
  }
};
const key = (k, code, vk) =>
  (async () => {
    for (const type of ["keyDown", "keyUp"]) await page.send("Input.dispatchKeyEvent", { type, key: k, code, windowsVirtualKeyCode: vk });
  })();
const boxes = (scope) => page.evaluate(`[...document.querySelectorAll('${scope} .otp-box')].map(b => b.value).join('')`);
const paste = (scope, text) =>
  page.evaluate(`(() => { const dt = new DataTransfer(); dt.setData('text', ${JSON.stringify(text)});
    const b = document.querySelector('${scope} .otp-box'); b.focus();
    b.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); })()`);
const apiFor = async (token, path) => (await fetch(`${API}/${path}`, { headers: { Authorization: `Token ${token}` } })).json();
const STARTERS = []; // no starter playlists since 2026-12-02
const starterTitles = async (token) => {
  const r = await apiFor(token, "library/playlists");
  return (r.playlists || r).map((p) => p.title);
};

/** Open the app with the login gate forced on: /config answers allowGuest=false (as on the live site). */
async function gatedPage(opts) {
  const p = await openPage(browser.port, opts);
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

async function freshApp(p) {
  page = p;
  await page.goto(APP);
  await sleep(500);
  await page.evaluate(`localStorage.clear(); localStorage.setItem('marrowModeLS', 'web')`);
  await page.goto(APP);
}

async function gateSignup(user) {
  await waitFor(`document.querySelector('section.auth .auth-tabs')`);
  await clickText("section.auth .auth-tabs button", "Sign up");
  await sleep(150);
  await typeInto("section.auth input[name=username]", user);
  await typeInto("section.auth input[name=email]", `${user}@example.com`);
  await page.evaluate(`document.querySelector('section.auth .auth-submit').click()`);
  return waitFor(`document.querySelector('section.auth .auth-otp')?.innerText`, 60000);
}

const stamp = Date.now().toString(36);
try {
  // ---------- 1. Settings page sign-up (local dev) ----------
  await freshApp(await openPage(browser.port, { width: 1440, height: 900 }));
  const u1 = `e2e_otp_s${stamp}`;
  users.push(u1);
  await waitFor(`document.querySelector('.App__user')`);
  await page.evaluate(`document.querySelector('.App__user').click()`);
  await waitFor(`document.querySelector('.ytm-auth')`);
  await clickText(".ytm-modes--page button", "Sign up");
  await sleep(200);
  await typeInto(".ytm-auth input[name=username]", u1);
  await typeInto(".ytm-auth input[name=email]", `${u1}@example.com`);
  await page.evaluate(`document.querySelector('.ytm-auth button[type=submit]').click()`);
  const gate1 = await waitFor(`document.querySelector('#authGate')?.dataset.step`, 60000);
  check("profile: signing up shows the code gate (also in local dev)", gate1 === "code", gate1);
  const n = await page.evaluate(`document.querySelectorAll('#authGate .otp-box').length`);
  check("gate: the 6 code boxes", n === 6, `${n} boxes`);
  const token1 = await page.evaluate(`localStorage.getItem('marrowTokenLS')`);
  check("gate: planted a known code", plantCode(u1) === "1");
  await typeCode("#authGate", "111111");
  const bad1 = await waitFor(`document.querySelector('#authGate .otp-msg--bad')?.innerText`, 8000);
  check("gate: wrong code → 4 tries left", !!bad1 && bad1.includes("4 tries left"), bad1);
  await sleep(300);
  await shot("1-profile-signup-gate-wrong-1440");
  await paste("#authGate", `${KNOWN.slice(0, 3)} ${KNOWN.slice(3)}`);
  const pw1 = await waitFor(`document.querySelector('#authGate')?.dataset.step === 'password'`, 8000);
  check("gate: pasting the right code verifies → Set your password", !!pw1);
  await typeInto("#gatePassword", "bones-and-beats-42");
  await page.evaluate(`document.querySelector('#gatePasswordSave').click()`);
  const in1 = await waitFor(`!document.querySelector('section.auth') && document.querySelector('#profileEmail [data-verified="true"]') && document.querySelector('#profileEmail').innerText`, 8000);
  check("password set → back on the Profile page, Verified", !!in1 && in1.includes("Verified"), in1?.replace(/\s+/g, " "));
  const t1 = await starterTitles(token1);
  check("profile: no starter playlists", JSON.stringify(t1) === JSON.stringify(STARTERS), JSON.stringify(t1));
  await sleep(600);
  await shot("2-profile-verified-1440");
  page.close();

  // ---------- 2. The Log in screen, desktop ----------
  await freshApp(await gatedPage({ width: 1440, height: 900 }));
  const u2 = `e2e_otp_g${stamp}`;
  users.push(u2);
  const step = await gateSignup(u2);
  check("gate: sign up → Check your inbox", !!step && step.includes("Check your inbox"), step?.split("\n")[0]);
  const masked = await page.evaluate(`document.querySelector('.auth-otp-email')?.textContent`);
  check("gate: masked email", masked === `e2•••••••@example.com` || (!!masked && masked.startsWith("e2") && masked.includes("•") && masked.endsWith("@example.com")), masked);
  const attrs = await page.evaluate(`(() => { const b = [...document.querySelectorAll('.auth-otp .otp-box')]; return { n: b.length, im: b.every(x => x.inputMode === 'numeric'), ac: b[0].autocomplete, focused: document.activeElement === b[0] }; })()`);
  check("gate: 6 numeric boxes, one-time-code autocomplete, focused", attrs.n === 6 && attrs.im && attrs.ac === "one-time-code" && attrs.focused, JSON.stringify(attrs));
  const cd = await page.evaluate(`document.querySelector('.auth-otp .otp-resend')?.innerText`);
  check("gate: resend countdown", !!cd && /Resend code in \d+s/.test(cd), cd);
  const spam = await page.evaluate(`document.querySelector('#otpSpamHint')?.innerText.trim()`);
  check("gate: spam hint", spam === "Can't find it? Please check your Spam folder for the Marrow Music code.", spam);
  await shot("3-gate-otp-1440");
  const token2 = await page.evaluate(`localStorage.getItem('marrowTokenLS')`);
  plantCode(u2);

  await typeCode(".auth-otp", "975");
  await key("Backspace", "Backspace", 8);
  await key("Backspace", "Backspace", 8);
  const afterBack = await boxes(".auth-otp");
  const focusIdx = await page.evaluate(`[...document.querySelectorAll('.auth-otp .otp-box')].indexOf(document.activeElement)`);
  check("gate: backspace clears and moves back", afterBack === "9" && focusIdx === 1, `"${afterBack}", focus ${focusIdx}`);
  await key("Backspace", "Backspace", 8);
  await key("Backspace", "Backspace", 8);
  await typeCode(".auth-otp", "000000");
  const bad2 = await waitFor(`document.querySelector('.auth-otp .otp-msg--bad')?.innerText`, 8000);
  check("gate: wrong code → 4 tries left", !!bad2 && bad2.includes("4 tries left"), bad2);
  await sleep(500);
  await shot("4-gate-wrong-1440");
  await typeCode(".auth-otp", KNOWN);
  const pwStep = await waitFor(`document.querySelector('#authGate')?.dataset.step === 'password'`, 8000);
  check("gate: right code → Set your password", !!pwStep);
  await shot("5-gate-set-password-1440");
  await typeInto("#gatePassword", "bones-and-beats-42");
  await page.evaluate(`document.querySelector('#gatePasswordSave').click()`);
  const gone = await waitFor(`!document.querySelector('section.auth')`, 5000);
  check("gate: the app opens after the password", !!gone);
  const me2 = await apiFor(token2, "auth/me");
  const t2 = await starterTitles(token2);
  check("gate: verified + no starter playlists", me2.user?.emailVerified === true && JSON.stringify(t2) === JSON.stringify(STARTERS), JSON.stringify(t2));
  const exc = page.logs.filter((l) => l.startsWith("EXC"));
  check("no page exceptions (desktop)", !exc.length, exc.join(" | "));
  page.close();

  // ---------- 3. Phone: the same step at 393, 5 wrong codes, no Skip: Log out ----------
  await freshApp(await gatedPage({ width: 393, height: 852, mobile: true }));
  const u3 = `e2e_otp_p${stamp}`;
  users.push(u3);
  const step3 = await gateSignup(u3);
  check("phone: Check your inbox", !!step3 && step3.includes("Check your inbox"));
  await sleep(400);
  await shot("6-gate-otp-393");
  const token3 = await page.evaluate(`localStorage.getItem('marrowTokenLS')`);
  plantCode(u3);
  const fits = await page.evaluate(`(() => { const r = document.querySelector('.auth-otp .otp-boxes').getBoundingClientRect(); return r.right <= innerWidth && document.documentElement.scrollWidth <= innerWidth; })()`);
  check("phone: boxes fit, no sideways scroll", !!fits);
  for (let i = 0; i < 5; i++) {
    await typeCode(".auth-otp", "13579" + i);
    await waitFor(`document.querySelector('.auth-otp .otp-msg--bad')`, 5000);
    await sleep(150);
  }
  const dead = await page.evaluate(`(() => ({ msg: document.querySelector('.auth-otp .otp-msg--bad')?.innerText, disabled: document.querySelector('.auth-otp .otp-box').disabled }))()`);
  check("phone: 5 wrong codes → the code is dead", /Too many wrong tries/.test(dead.msg || "") && dead.disabled, JSON.stringify(dead));
  await sleep(500);
  await shot("7-gate-dead-393");
  const right = await (await fetch(`${API}/auth/verify-code`, { method: "POST", headers: { Authorization: `Token ${token3}`, "Content-Type": "application/json" }, body: JSON.stringify({ code: KNOWN }) })).json();
  check("phone: even the right code is refused now", right.error?.code === "TOO_MANY_ATTEMPTS", right.error?.code);
  check("phone: no Skip for now", !(await page.evaluate(`!!document.querySelector('#otpSkip') || /skip/i.test(document.querySelector('#authGate').innerText)`)));
  await page.evaluate(`document.querySelector('#gateLogout').click()`);
  const out = await waitFor(`!!document.querySelector('section.auth .auth-tabs')`, 5000);
  const me3 = await apiFor(token3, "auth/me");
  check("phone: Log out is the way out (token gone, account still unverified)", !!out && me3.error?.code === "INVALID_TOKEN", me3.error?.code);
  const exc3 = page.logs.filter((l) => l.startsWith("EXC"));
  check("no page exceptions (phone)", !exc3.length, exc3.join(" | "));
} finally {
  for (const u of users) {
    const out = djangoShell(`from accounts.models import User; print(User.objects.filter(username=${JSON.stringify(u)}).delete()[0])`);
    console.log(`cleanup: deleted ${u} (${out.split("\n").pop()} rows)`);
  }
  console.log(`\n${results.filter(Boolean).length}/${results.length} passed  (screenshots in ${OUT})`);
  await browser.close();
  process.exit(results.length && results.every(Boolean) ? 0 : 1);
}
