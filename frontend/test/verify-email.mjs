// Email verification by link, in the real app (web mode). Needs the dev server (APP, default :4280) and Django (API,
// default :8000; PY = its python). Signs up "e2e_verify_<time>" with an email, makes the verification token with
// the server's own signer (manage.py shell: the email itself only goes to the runserver log), opens /?verify=<token>
// → toast, and NO playlists appear (the starter playlists were removed on 2026-12-02); "Send again" on Edit profile
// (rate-limited, then works after a minute), changing the email unverifies. Deletes the user at the end. Screenshots in test/out/verify/.
// Run: node --experimental-websocket test/verify-email.mjs   (takes ~2.5 min: it waits out the 1/minute limit twice)
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { launch, openPage, sleep } from "./cdp.mjs";

const APP = process.env.APP || "http://localhost:4280/";
const API = process.env.API || "http://localhost:8000/api/v1";
const BACKEND = fileURLToPath(new URL("../../backend/", import.meta.url));
const OUT = fileURLToPath(new URL("./out/verify/", import.meta.url));
mkdirSync(OUT, { recursive: true });

const djangoShell = (code) =>
  execFileSync(process.env.PY || `${BACKEND}venv/bin/python`, ["manage.py", "shell", "-c", code], { cwd: BACKEND, encoding: "utf8" }).trim();
const tokenFor = (username) =>
  djangoShell(`from accounts.models import User; from services.email_verification import make_token; print(make_token(User.objects.get(username=${JSON.stringify(username)})))`).split("\n").pop();

const browser = await launch(Number(process.env.CDP_PORT || 9471));
let page = await openPage(browser.port, { width: 1440, height: 900 });
const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`);
};
const waitFor = async (expr, ms = 20000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await page.evaluate(expr).catch(() => null);
    if (v) return v;
    await sleep(250);
  }
  return null;
};
const shot = async (name) => writeFileSync(`${OUT}${name}.png`, Buffer.from(await page.screenshot(), "base64"));
const typeInto = (sel, value) =>
  page.evaluate(`(() => { const i = document.querySelector(${JSON.stringify(sel)}); i.value = ${JSON.stringify(value)}; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
const clickText = (sel, text) =>
  page.evaluate(`(() => { const b = [...document.querySelectorAll(${JSON.stringify(sel)})].find(e => e.textContent.trim().startsWith(${JSON.stringify(text)})); b && b.click(); return !!b; })()`);
const showAccount = async () => {
  await page.evaluate(`document.querySelector('#accountEmail')?.scrollIntoView({ block: 'center' })`);
  await sleep(400);
};
// The email + its state sit under the name on the Profile page (#profileEmail); changing it is in #accountEmail
const EMAIL_TEXT = `(document.querySelector('#profileEmail') || document.querySelector('#accountEmail')) && ((document.querySelector('#profileEmail')?.innerText || '') + ' ' + (document.querySelector('#accountEmail')?.innerText || ''))`;
const toastText = () => waitFor(`document.querySelector('body > .toast')?.innerText`, 8000);
const STARTERS = ["Graveyard Shift", "Bone Lounge", "Skeleton Party"]; // must NOT appear any more
const openEdit = async () => {
  await page.evaluate(`document.querySelector('.App__user').click()`);
  await waitFor(`document.querySelector('#editProfileButton')`);
  await page.evaluate(`document.querySelector('#editProfileButton').click()`);
  await waitFor(`document.querySelector('#accountEmail')`);
};

const user = `e2e_verify_${Date.now().toString(36)}`;
const email = `${user}@example.com`;
const gateStep = `document.querySelector('#authGate')?.dataset.step`;
try {
  await page.goto(APP);
  await sleep(600);
  await page.evaluate(`localStorage.clear(); localStorage.setItem('marrowModeLS', 'web')`);
  await page.goto(APP);
  await waitFor(`document.querySelector('.App__user')`);

  // 1. Sign up with username + email only (2026-12-03) → the mandatory code gate covers the app
  await page.evaluate(`document.querySelector('.App__user').click()`);
  await waitFor(`document.querySelector('.ytm-auth')`);
  await clickText(".ytm-modes--page button", "Sign up");
  await sleep(200);
  const fields = await page.evaluate(`[...document.querySelectorAll('.ytm-auth input')].map(i => i.name).join(',')`);
  check("sign-up form: username + email only, code hint (no playlist promise)", fields === "username,email" &&
    !!(await page.evaluate(`(t => t.includes('6-digit code') && !/starter/i.test(t))(document.querySelector('.ytm-auth')?.innerText || '')`)), fields);
  await typeInto(".ytm-auth input[name=username]", user);
  await typeInto(".ytm-auth input[name=email]", email);
  await page.evaluate(`document.querySelector('.ytm-auth button[type=submit]').click()`);
  const step1 = await waitFor(gateStep, 25000);
  check("signed up: the code gate covers the app (no Skip)", step1 === "code" && !(await page.evaluate(`!!document.querySelector('#otpSkip')`)), step1);
  const token = await page.evaluate(`localStorage.getItem('marrowTokenLS')`);
  const auth = { Authorization: `Token ${token}` };
  await shot("1-gate-after-signup-desktop");

  // 2. Resend right after signup: rate-limited (the signup email used this minute's slot); the gate counts down
  const r1 = await fetch(`${API}/auth/verify/resend`, { method: "POST", headers: auth });
  check("Send again right away → one per minute (server)", r1.status === 429);
  const cd = await page.evaluate(`document.querySelector('#authGate .otp-resend')?.innerText`);
  check("gate: resend countdown", /Resend code in \d+s/.test(cd || ""), cd);

  // 3. Open the verification link → verified → "Set your password" (the account has none) → the app
  await page.goto(`${APP}?verify=${encodeURIComponent(tokenFor(user))}`);
  const toast = await toastText();
  check("verify link → toast", !!toast && /verified/i.test(toast), toast?.replace(/\s+/g, " "));
  check("?verify= removed from the URL", !(await page.evaluate(`location.search.includes('verify')`)));
  const step2 = await waitFor(gateStep, 8000);
  check("verified without a password → Set your password", step2 === "password", step2);
  await typeInto("#gatePassword", "bones-and-beats-42");
  await page.evaluate(`document.querySelector('#gatePasswordSave').click()`);
  check("password set → into the app", !!(await waitFor(`!document.querySelector('section.auth')`, 8000)));
  await sleep(2500);
  const side = await page.evaluate(`[...document.querySelectorAll('.App__library-name')].map(e => e.textContent.trim())`);
  check("sidebar: no starter playlists", !STARTERS.some((t) => side.some((x) => x.includes(t))), JSON.stringify(side));
  const quick = await waitFor(`(() => { const t = [...document.querySelectorAll('.App__quick-link')].map(e => e.innerText.trim()); return t.length ? t : null; })()`);
  check("quick links: Liked Songs + Make a playlist", JSON.stringify(quick) === JSON.stringify(["Liked Songs", "Make a playlist"]), JSON.stringify(quick));
  await shot("3-home-verified-desktop");
  const lists = (await (await fetch(`${API}/library/playlists`, { headers: auth })).json()).playlists;
  check("server: no playlists after verifying", lists.length === 0, lists.map((p) => p.title).join(" "));

  // 4. Profile: Verified
  await page.evaluate(`document.querySelector('.App__user').click()`);
  const verified = await waitFor(`document.querySelector('#profileEmail [data-verified="true"]') && (${EMAIL_TEXT})`, 8000);
  check("profile: Verified", !!verified, verified?.replace(/\s+/g, " "));
  await sleep(3800);
  await shot("5-profile-verified-desktop");

  // 5. Wait out the 1/minute limit; change email on Edit profile → unverified → the gate shows for the new address
  console.log("…waiting 61 s for the rate limit");
  await sleep(61000);
  await openEdit();
  await page.evaluate(`document.querySelector('#changeEmail').click()`);
  await waitFor(`document.querySelector('#accountEmail input[name=newEmail]')`);
  await typeInto("#accountEmail input[name=newEmail]", `new_${email}`);
  await page.evaluate(`document.querySelector('#accountEmail button[type=submit]').click()`);
  const step3 = await waitFor(`(${gateStep}) === 'code' && document.querySelector('#authGate')?.innerText`, 8000);
  check("change email → the code gate for the new address, spam hint", !!step3 && step3.includes("ne•") && !!(await page.evaluate(`!!document.querySelector('#otpSpamHint')`)), step3?.split("\n").slice(0, 3).join(" "));
  const me = (await (await fetch(`${API}/auth/me`, { headers: auth })).json()).user;
  check("server: emailVerified false after change", me.email === `new_${email}` && me.emailVerified === false && me.needsVerification === true);
  await shot("6-gate-after-change-desktop");

  // 6. Send again: limited now, works after a minute (from the gate)
  const r2 = await fetch(`${API}/auth/verify/resend`, { method: "POST", headers: auth });
  check("Send again right after the change → rate-limited", r2.status === 429);
  console.log("…waiting 61 s for the rate limit");
  await sleep(61000);
  await page.evaluate(`document.querySelector('#authGate .otp-link')?.click()`);
  const sent = await waitFor(`document.querySelector('#authGate .otp-msg')?.innerText`, 8000);
  check("gate: Resend code after a minute → sent", !!sent && /fresh code/i.test(sent), sent);

  // 7. Verify the new email by link: the gate opens (password kept), still no playlists
  await page.goto(`${APP}?verify=${encodeURIComponent(tokenFor(user))}`);
  const t2 = await toastText();
  const open2 = await waitFor(`!document.querySelector('section.auth')`, 8000);
  const lists2 = (await (await fetch(`${API}/library/playlists`, { headers: auth })).json()).playlists;
  check("verifying again → into the app, still no playlists", !!open2 && !!t2 && lists2.length === 0, `${lists2.length} playlists, toast: ${t2?.replace(/\s+/g, " ")}`);

  // 8. A broken link → themed failure toast
  await page.goto(`${APP}?verify=nope`);
  const bad = await toastText();
  check("bad link → failure toast", !!bad && /crumbled|grave stayed shut/i.test(bad), bad?.replace(/\s+/g, " "));

  // Phone screenshots (400×850)
  page.close();
  page = await openPage(browser.port, { width: 400, height: 850, mobile: true });
  await page.goto(APP);
  await sleep(500);
  await page.evaluate(`localStorage.setItem('marrowModeLS', 'web'); localStorage.setItem('marrowTokenLS', ${JSON.stringify(token)})`);
  await page.goto(APP);
  await waitFor(`document.querySelectorAll('.m-dial-tile').length >= 1`, 15000);
  await sleep(1500);
  await shot("6-home-verified-phone");
  await openEdit();
  await sleep(500);
  await showAccount();
  await shot("7-settings-phone");
  const errors = page.logs.filter((l) => l.startsWith("EXC"));
  check("no page exceptions (phone)", !errors.length, errors.join(" | "));
} finally {
  // clean up: the throwaway user (and its playlists, likes, tokens via CASCADE)
  const out = djangoShell(`from accounts.models import User; print(User.objects.filter(username=${JSON.stringify(user)}).delete()[0])`);
  console.log(`cleanup: deleted ${user} (${out.split("\n").pop()} rows)`);
  console.log(`\n${results.filter(Boolean).length}/${results.length} passed  (screenshots in ${OUT})`);
  await browser.close();
  process.exit(results.length && results.every(Boolean) ? 0 : 1);
}
