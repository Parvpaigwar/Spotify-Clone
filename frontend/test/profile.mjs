// Profile page + top bar (2026-11-29 user decisions), desktop 1440×900 and phone 393×852, Web and App mode:
// - no gear button; the profile picture opens the Profile page: picture + name first, then account, Your style,
//   Settings (lyrics timing, light-mode joke), More (stats, import, What's new, friends), dev Mode;
// - no research things anywhere on screen (Research panel, PERF, §, SimpMusic, itag, kbps, InnerTube, yt-dlp,
//   SponsorBlock, server status, lyrics provider chain, audio quality);
// - the skull logo = Home (closes a page, scrolls to the top, never reloads);
// - phones: the search bar with the Browse button inside, the home chips row (with mood chips) shows;
// - the chips row and the top bar have no own background at the top (part of the greeting); a fade only once scrolled.
// Screenshots into test/out/profile-v1/. Needs the dev server (APP) and Django on :8000.
// Run: APP=http://localhost:4308/ node --experimental-websocket test/profile.mjs
import { mkdirSync, writeFileSync } from "node:fs";
import { launch, openPage, sleep } from "./cdp.mjs";

const APP = process.env.APP || "http://localhost:4280/";
const OUT = new URL("./out/profile-v1/", import.meta.url);
mkdirSync(OUT, { recursive: true });
const BASE_PORT = Number(process.env.CDP_PORT || 9560);

const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`);
};
const waitFor = async (p, expr, ms = 20000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await p.evaluate(expr).catch(() => null);
    if (v) return v;
    await sleep(250);
  }
  return null;
};
const shot = async (p, name) => writeFileSync(new URL(`${name}.png`, OUT), Buffer.from(await p.screenshot(), "base64"));
const RESEARCH = /research|\bPERF\b|§|SimpMusic|\bitag\b|kbps|InnerTube|yt-dlp|SponsorBlock|Server status|Main provider|Audio quality|Endless radio/i;

async function run(mobile, mode, port) {
  const tag = `${mobile ? "phone" : "desktop"}-${mode}`;
  console.log(`\n== ${tag} ==`);
  const browser = await launch(port);
  const page = await openPage(browser.port, mobile ? { width: 393, height: 852, mobile: true } : { width: 1440, height: 900 });
  try {
    await page.goto(APP);
    await sleep(600);
    await page.evaluate(`localStorage.clear(); localStorage.setItem('marrowModeLS', '${mode}')`);
    await page.goto(APP);
    await waitFor(page, `document.querySelector('.App__user .App__figure')`);
    await waitFor(page, `document.querySelectorAll('[data-song-id]').length > 8`, 40000);
    // the shared guest may have the song page saved as its Now Playing size: show the home (side panel)
    if (!mobile) await page.evaluate(`document.querySelector('.App__now-size[data-size="half"]:not(.is-active)')?.click()`);
    await sleep(1200);

    // top bar
    check(`${tag}: no gear button / settings menu`, await page.evaluate(`!document.querySelector('#settingsButton, #settingsMenu, .fa-gear')`));
    const bar = await page.evaluate(`(() => { const v = (s) => { const e = document.querySelector(s); return !!e && !!e.offsetParent && e.getBoundingClientRect().width > 0; }; return { search: v('.App__search-form'), browse: v('.App__search-form .App__browse-button'), logo: v('#logoHome'), user: v('.App__user') }; })()`);
    check(`${tag}: search bar with the Browse button inside`, bar.search && bar.browse, JSON.stringify(bar));
    check(`${tag}: logo + profile picture shown`, bar.logo && bar.user);
    if (mobile) {
      const chips = await page.evaluate(`(() => { const r = document.querySelector('.App__main-chips'); return r && r.offsetParent && { n: r.querySelectorAll('.chip').length, moods: r.querySelectorAll('.m-mood-chip').length, h: r.getBoundingClientRect().height }; })()`);
      check(`${tag}: chips row shows (with mood chips)`, !!chips && chips.n > 4 && chips.moods > 0 && chips.h > 20, JSON.stringify(chips));
    }
    // chips: transparent at the top, the fade only after scrolling
    const bg = await page.evaluate(`(() => { const r = document.querySelector('.App__main-chips'); return { bg: getComputedStyle(r).backgroundColor, img: getComputedStyle(r).backgroundImage, fade: getComputedStyle(r, '::before').opacity }; })()`);
    check(`${tag}: chips row has no own background at the top`, /rgba\(0, 0, 0, 0\)|transparent/.test(bg.bg) && bg.img === "none" && bg.fade === "0", JSON.stringify(bg));
    // the top bar is part of the page: no black strip at the top (the page's purple runs on behind it)
    const barBg = await page.evaluate(`(() => { const b = document.querySelector('.App__top-bar'); return { own: getComputedStyle(b).backgroundColor, under: getComputedStyle(b, '::before').backgroundImage.slice(0, 40), on: getComputedStyle(b, '::before').opacity }; })()`);
    check(`${tag}: top bar sits on the page's purple (no black strip)`, /rgba\(0, 0, 0, 0\)/.test(barBg.own) && /gradient/.test(barBg.under) && barBg.on === "1", JSON.stringify(barBg));
    await shot(page, `${tag}-home`);
    await waitFor(page, `document.querySelector('.App__main-view').scrollHeight > 2400`, 20000);
    await page.evaluate(`document.querySelector('.App__main-view').scrollTo({ top: 700 })`);
    await sleep(700);
    const fade = await page.evaluate(`getComputedStyle(document.querySelector('.App__main-chips'), '::before').opacity`);
    check(`${tag}: soft fade behind the chips once scrolled`, fade === "1", fade);
    await shot(page, `${tag}-home-scrolled`);

    // logo = Home: scrolls to the top without reloading
    await page.evaluate(`window.__marker = 1`);
    await page.evaluate(`document.querySelector('#logoHome').click()`);
    const top = await waitFor(page, `document.querySelector('.App__main-view').scrollTop === 0`, 4000);
    check(`${tag}: logo on home → back to the top, no reload`, !!top && (await page.evaluate(`window.__marker === 1`)));

    // profile picture → Profile page
    await page.evaluate(`document.querySelector('.App__user').click()`);
    await waitFor(page, `document.querySelector('.pf-page #changeAvatar')`);
    await sleep(600);
    const order = await page.evaluate(`[...document.querySelectorAll('.pf-page > header, .pf-page > section')].map(e => e.id)`);
    check(`${tag}: Profile order = picture/name, account, style, settings, more (+ dev mode)`, order.slice(0, 5).join(",") === "profileHero,accountSection,styleSetting,profileSettings,profileMore", order.join(","));
    const hero = await page.evaluate(`(() => { const h = document.querySelector('#profileHero'); return { pic: h.querySelector('.mw-profile-pic-figure').getBoundingClientRect().width, name: h.querySelector('.pf-name').textContent.trim(), change: !!h.querySelector('#changeAvatar') }; })()`);
    check(`${tag}: big picture + name + Change picture first`, hero.pic >= 90 && hero.name === "Not logged in" && hero.change, JSON.stringify(hero));
    check(`${tag}: log in / sign up on the Profile`, await page.evaluate(`!!document.querySelector('#accountSection .ytm-auth input[name=username]') && document.querySelectorAll('#accountSection .ytm-modes--page button').length === 2`));
    const more = await page.evaluate(`[...document.querySelectorAll('#profileMore .pf-row b')].map(b => b.textContent.trim())`);
    check(`${tag}: More = All features (stats, import, What's new, friends… in the hub) + reports`, ["All features", "My reports"].every((x) => more.includes(x)), more.join(", "));
    check(`${tag}: dev Mode switch on the Profile (dev server)`, await page.evaluate(`document.querySelector('#modeSetting .ytm-modes button.is-active')?.textContent.trim().toLowerCase() === '${mode}'`));
    check(`${tag}: lyrics timing slider`, await page.evaluate(`!!document.querySelector('#lyricsTiming input[type=range]')`));
    const leaks = await page.evaluate(`(document.body.innerText.match(${RESEARCH}g) || [])`);
    check(`${tag}: no research wording on the Profile`, leaks.length === 0, leaks.slice(0, 4).join(" / "));
    check(`${tag}: no Settings select boxes / checkboxes`, await page.evaluate(`!document.querySelector('.pf-page select, .pf-page input[type=checkbox]')`));
    await shot(page, `${tag}-profile`);
    await page.evaluate(`document.querySelector('#profileSettings').scrollIntoView({ block: 'start' })`);
    await sleep(500);
    await shot(page, `${tag}-profile-settings`);

    // light-mode joke still works (switch snaps back)
    await page.evaluate(`document.querySelector('#lightModeToggle').click()`);
    check(`${tag}: light mode joke: page winces`, !!(await waitFor(page, `document.body.classList.contains('is-sunburnt')`, 2000)));
    check(`${tag}: …and snaps back`, !!(await waitFor(page, `!document.body.classList.contains('is-sunburnt')`, 3000)));

    // Listening stats from the Profile (a page opened from the More list)
    await page.evaluate(`(async () => { document.querySelector('#featuresProfileRow').click(); await new Promise((r) => setTimeout(r, 400)); document.querySelector('#featuresHub [data-feature="stats"]').click(); })()`); // Profile → All features (hub) → Stats
    check(`${tag}: Listening stats opens from the Profile`, !!(await waitFor(page, `document.querySelector('.ytm-view')?.dataset.view === 'stats'`, 5000)));

    // logo = Home closes the page
    await page.evaluate(`document.querySelector('#logoHome').click()`);
    check(`${tag}: logo closes the open page`, !!(await waitFor(page, `!document.querySelector('.ytm-view:not([hidden])[data-view=stats], .pf-page') || document.querySelector('section[app-ytm-view]').hidden`, 4000)) && (await page.evaluate(`window.__marker === 1`)));

    // nothing links to a research page anywhere (sidebar, library, home)
    const anyLeak = await page.evaluate(`(document.body.innerText.match(${RESEARCH}g) || [])`);
    check(`${tag}: no research wording on the home`, anyLeak.length === 0, anyLeak.slice(0, 4).join(" / "));
    const errs = page.logs.filter((l) => l.startsWith("EXC"));
    check(`${tag}: no exceptions`, errs.length === 0, errs.slice(0, 2).join(" | "));
  } finally {
    page.close();
    browser.close();
  }
}

let port = BASE_PORT;
for (const mode of ["web", "app"]) for (const mobile of [false, true]) await run(mobile, mode, port++);
const failed = results.filter((r) => !r).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
