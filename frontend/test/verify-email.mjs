// Email verification → 3 starter playlists, in the real app (web mode). Needs the dev server (APP, default :4280)
// and Django on :8000 (backend/venv). Signs up "e2e_verify_<time>" with an email, makes the verification token with
// the server's own signer (manage.py shell: the email itself only goes to the runserver log), opens /?verify=<token>
// → toast + Graveyard Shift / Bone Lounge / Skeleton Party in the sidebar and quick links (skull covers, songs),
// adds the current song to one, "Send again" (rate-limited, then works after a minute), changing the email
// unverifies. Deletes the user at the end. Screenshots in test/out/verify/.
// Run: node --experimental-websocket test/verify-email.mjs   (takes ~2.5 min: it waits out the 1/minute limit twice)
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { launch, openPage, sleep } from "./cdp.mjs";

const APP = process.env.APP || "http://localhost:4280/";
const API = "http://localhost:8000/api/v1";
const BACKEND = fileURLToPath(new URL("../../backend/", import.meta.url));
const OUT = fileURLToPath(new URL("./out/verify/", import.meta.url));
mkdirSync(OUT, { recursive: true });

const djangoShell = (code) =>
  execFileSync(`${BACKEND}venv/bin/python`, ["manage.py", "shell", "-c", code], { cwd: BACKEND, encoding: "utf8" }).trim();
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
const STARTERS = ["Graveyard Shift", "Bone Lounge", "Skeleton Party"];

const user = `e2e_verify_${Date.now().toString(36)}`;
const email = `${user}@example.com`;
try {
  await page.goto(APP);
  await sleep(600);
  await page.evaluate(`localStorage.clear(); localStorage.setItem('marrowModeLS', 'web')`);
  await page.goto(APP);
  await waitFor(`document.querySelector('.App__user')`);

  // 1. Sign up with an email (hint shown)
  await page.evaluate(`document.querySelector('.App__user').click()`);
  await waitFor(`document.querySelector('.ytm-auth')`);
  await clickText(".ytm-modes--page button", "Sign up");
  await sleep(200);
  check("sign-up form hint", !!(await page.evaluate(`document.querySelector('.ytm-auth')?.innerText.includes('verify it to get your starter playlists')`)));
  await typeInto(".ytm-auth input[name=username]", user);
  await typeInto(".ytm-auth input[name=email]", email);
  await typeInto(".ytm-auth input[name=password]", "bones-and-beats-42");
  await page.evaluate(`document.querySelector('.ytm-auth button[type=submit]').click()`);
  const status = await waitFor(EMAIL_TEXT, 25000);
  check("signed up: email shown as not verified", !!status && status.includes(email) && status.includes("Not verified"), status?.replace(/\s+/g, " "));
  const token = await page.evaluate(`localStorage.getItem('marrowTokenLS')`);
  const auth = { Authorization: `Token ${token}` };

  // Home before verifying: Liked Songs + the "verify" tile
  await page.evaluate(`document.querySelector('.App__logo, .App__home-link, [aria-label="Home"]')?.click()`);
  await page.goto(APP);
  const tiles0 = await waitFor(`(() => { const t = [...document.querySelectorAll('.App__quick-link')].map(e => e.innerText.trim()); return t.length ? t : null; })()`);
  check("quick links before verify: Liked Songs + verify tile", JSON.stringify(tiles0) === JSON.stringify(["Liked Songs", "Verify your email to get 3 starter playlists"]), JSON.stringify(tiles0));
  await shot("1-home-unverified-desktop");

  // 2. Resend right after signup: rate-limited (the signup email used this minute's slot)
  await page.evaluate(`document.querySelector('.App__quick-link[data-quick="verify"]').click()`);
  await waitFor(`document.querySelector('#resendVerify')`);
  await page.evaluate(`document.querySelector('#resendVerify').click()`);
  const limited = await waitFor(`document.querySelector('#accountEmail .ytm-bad-text')?.innerText`, 8000);
  check("Send again right away → one per minute", !!limited && /per minute/i.test(limited), limited);
  await showAccount();
  await shot("2-settings-unverified-desktop");

  // 3. Open the verification link
  const vtoken = tokenFor(user);
  await page.goto(`${APP}?verify=${encodeURIComponent(vtoken)}`);
  const toast = await toastText();
  check("verify link → toast", !!toast && /verified/i.test(toast), toast?.replace(/\s+/g, " "));
  check("?verify= removed from the URL", !(await page.evaluate(`location.search.includes('verify')`)));
  const side = await waitFor(`(() => { const n = [...document.querySelectorAll('.App__library-name')].map(e => e.textContent.trim()); return ${JSON.stringify(STARTERS)}.every(s => n.some(x => x.includes(s))) && n; })()`, 10000);
  check("sidebar lists the 3 starter playlists", !!side, JSON.stringify(side));
  const quick = await waitFor(`(() => { const q = [...document.querySelectorAll('.App__quick-link')].map(e => ({ name: e.innerText.trim(), img: e.querySelector('img')?.getAttribute('src'), starter: e.dataset.starter })); return q.length >= 4 && q; })()`);
  check("quick links: Liked Songs + starters first, skull covers",
    !!quick && quick[0].name === "Liked Songs" && STARTERS.every((s, i) => quick[i + 1].name === s && quick[i + 1].starter && /^\/theme\//.test(quick[i + 1].img)),
    JSON.stringify(quick?.map((q) => `${q.name} ${q.img}`)));
  await sleep(1500);
  await shot("3-home-verified-desktop");
  const lists = (await (await fetch(`${API}/library/playlists`, { headers: auth })).json()).playlists;
  check("server: 3 starters with songs", lists.length === 3 && lists.every((p) => p.starter && p.count >= 5), lists.map((p) => `${p.title}(${p.count})`).join(" "));

  // 4. Open Bone Lounge from the quick links → songs on its page
  const lounge = lists.find((p) => p.starter === "bone-lounge");
  await page.evaluate(`document.querySelector('.App__quick-link[data-starter="bone-lounge"]').click()`);
  const rows = await waitFor(`(() => { const n = document.querySelectorAll('.App__main-view .ytm-track').length; return n >= 5 && n; })()`, 10000);
  check("Bone Lounge page shows its songs", !!rows, `${rows} rows`);
  await sleep(1200);
  await shot("4-bone-lounge-desktop");

  // 5. Add the current song to Bone Lounge (Now Playing → Save → picker)
  const before = lounge.count;
  const opened = await page.evaluate(`(() => { const b = [...document.querySelectorAll('.ytm-save, .App__song-save')].find(e => e.offsetParent); b && b.click(); return !!b; })()`);
  await waitFor(`document.querySelector('.ytm-picker')`, 5000);
  const picked = await page.evaluate(`(() => { const b = [...document.querySelectorAll('.ytm-picker .App__settings-row')].find(e => e.textContent.includes('Bone Lounge')); b && b.click(); return !!b; })()`);
  await sleep(1500);
  const after = (await (await fetch(`${API}/library/playlists/${lounge.id}`, { headers: auth })).json()).count;
  check("add a song to a starter playlist", opened && picked && (after === before + 1 || after === before), `${before} → ${after} (same = the song was already in it)`);
  if (after === before) {
    // the startup song is already in Bone Lounge: add a known local song through the API instead
    await fetch(`${API}/library/playlists/${lounge.id}/items`, { method: "POST", headers: { ...auth, "Content-Type": "application/json" },
      body: JSON.stringify({ tracks: [{ videoId: "local:8", title: "Believer", artists: [{ name: "Imagine Dragons", browseId: null }], thumbnails: ["/images/Believer.jpg"] }] }) });
  }

  // 6. Settings: Verified; mobile screenshots
  await page.evaluate(`document.querySelector('.App__user').click()`);
  const verified = await waitFor(`document.querySelector('#profileEmail [data-verified="true"]') && (${EMAIL_TEXT})`, 8000);
  check("settings: Verified", !!verified, verified?.replace(/\s+/g, " "));
  await sleep(3800); // let the "saved to playlist" toast go
  await showAccount();
  await shot("5-settings-verified-desktop");

  // 7. Wait out the 1/minute limit; "Send again" on a verified account isn't offered; change email → unverified + sent
  console.log("…waiting 61 s for the rate limit");
  await sleep(61000);
  await page.evaluate(`document.querySelector('#changeEmail').click()`);
  await waitFor(`document.querySelector('#accountEmail input[name=newEmail]')`);
  await typeInto("#accountEmail input[name=newEmail]", `new_${email}`);
  await page.evaluate(`document.querySelector('#accountEmail button[type=submit]').click()`);
  const changed = await waitFor(`(() => { const t = ${EMAIL_TEXT}; return t && t.includes('new_${email}') && t.includes('Not verified') && t; })()`, 8000);
  check("change email → not verified again", !!changed, changed?.replace(/\s+/g, " "));
  const sentToast = await toastText();
  check("change email → verification sent toast", !!sentToast && sentToast.includes(`new_${email}`), sentToast?.replace(/\s+/g, " "));
  const me = (await (await fetch(`${API}/auth/me`, { headers: auth })).json()).user;
  check("server: emailVerified false after change", me.email === `new_${email}` && me.emailVerified === false);

  // 8. Send again: limited now, works after a minute
  await page.evaluate(`document.querySelector('#resendVerify').click()`);
  const lim2 = await waitFor(`document.querySelector('#accountEmail .ytm-bad-text')?.innerText`, 8000);
  check("Send again right after the change → rate-limited", !!lim2 && /per minute/i.test(lim2), lim2);
  console.log("…waiting 61 s for the rate limit");
  await sleep(61000);
  await page.evaluate(`document.querySelector('#resendVerify').click()`);
  const sent = await toastText();
  const noErr = await page.evaluate(`!document.querySelector('#accountEmail .ytm-bad-text')`);
  check("Send again after a minute → sent", !!sent && sent.includes(`new_${email}`) && noErr, sent?.replace(/\s+/g, " "));

  // 9. Verify the new email: no second set of starters
  await page.goto(`${APP}?verify=${encodeURIComponent(tokenFor(user))}`);
  const t2 = await toastText();
  const lists2 = (await (await fetch(`${API}/library/playlists`, { headers: auth })).json()).playlists;
  check("verifying again → no second set", !!t2 && /verified/i.test(t2) && lists2.length === 3, `${lists2.length} playlists, toast: ${t2?.replace(/\s+/g, " ")}`);

  // 10. A broken link → themed failure toast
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
  await waitFor(`document.querySelectorAll('.App__quick-link').length >= 4`, 15000);
  await sleep(1500);
  await shot("6-home-verified-phone");
  await page.evaluate(`document.querySelector('.App__user').click()`);
  await waitFor(`document.querySelector('#accountEmail')`, 8000);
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
