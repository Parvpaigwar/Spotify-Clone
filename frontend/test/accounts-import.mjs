// Marrow account + playlist import in the real app (app mode by default; MODE=server works too).
// Needs the dev server (APP, default :4280, must include the /__yt proxy for app mode) and Django on :8000.
// Signs up a throwaway user "e2e_<time>", imports a playlist link and a Spotify export (test/fixtures/Playlist1.json),
// checks the playlists exist for that user only, then deletes them. Run: node --experimental-websocket test/accounts-import.mjs
import { readFileSync } from "node:fs";
import { launch, openPage, sleep } from "./cdp.mjs";

const APP = process.env.APP || "http://localhost:4280/";
const API = "http://localhost:8000/api/v1";
const MODE = process.env.MODE || "app";
const LINK = "https://music.youtube.com/playlist?list=PLEGmrLqbpWRuwnQ5Eqt2rrdBrGfI21tu1";
const spotify = readFileSync(new URL("./fixtures/Playlist1.json", import.meta.url), "utf8");

const browser = await launch(Number(process.env.CDP_PORT || 9371));
const page = await openPage(browser.port, { width: 1440, height: 900 });
const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`);
};
const waitFor = async (expr, ms = 30000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await page.evaluate(expr).catch(() => null);
    if (v) return v;
    await sleep(300);
  }
  return null;
};
const typeInto = (sel, value) =>
  page.evaluate(`(() => { const i = document.querySelector(${JSON.stringify(sel)}); i.value = ${JSON.stringify(value)}; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
const clickText = (sel, text) =>
  page.evaluate(`(() => { const b = [...document.querySelectorAll(${JSON.stringify(sel)})].find(e => e.textContent.trim().startsWith(${JSON.stringify(text)})); b && b.click(); return !!b; })()`);

await page.goto(APP);
await sleep(800);
await page.evaluate(`localStorage.clear(); localStorage.setItem('marrowModeLS', '${MODE}')`);
await page.goto(APP);
await waitFor(`document.querySelector('.App__user')`);

// 1. Sign up on the Settings page
const user = `e2e_${Date.now().toString(36)}`;
await page.evaluate(`document.querySelector('.App__user').click()`);
await waitFor(`document.querySelector('.ytm-auth')`);
await clickText(".ytm-modes--page button", "Sign up");
await sleep(200);
await typeInto('.ytm-auth input[name=username]', user);
await typeInto('.ytm-auth input[name=password]', "bones-and-beats-42");
await page.evaluate(`document.querySelector('.ytm-auth button[type=submit]').click()`);
const loggedIn = await waitFor(`document.body.innerText.includes('Logged in as ${user}')`, 30000);
check("sign up → logged in", !!loggedIn, user);
const token = await page.evaluate(`localStorage.getItem('marrowTokenLS')`);
check("token stored", !!token);

// 2. Import a playlist link
await page.evaluate(`(async () => { document.querySelector('#featuresProfileRow').click(); await new Promise((r) => setTimeout(r, 400)); document.querySelector('#featuresHub [data-feature="import"]').click(); })()`); // Profile page → All features → Import (2026-12-05)
await waitFor(`document.querySelector('.ytm-auth input')`);
await typeInto(".ytm-auth input", LINK);
await page.evaluate(`document.querySelector('.ytm-auth button[type=submit]').click()`);
const linkDone = await waitFor(`(() => { const r = document.querySelector('.ytm-import'); return r && (r.querySelector('.ytm-import-result') || r.querySelector('.ytm-bad-text')) && r.innerText; })()`, 90000);
check("playlist link imported", !!linkDone && /\d+ songs/.test(linkDone) && !/bad|fail|Log in/i.test(linkDone), linkDone?.replace(/\s+/g, " ").slice(0, 140));

// 2b. A public Spotify playlist link (read by the server from Spotify's embed page, matched here)
await typeInto(".ytm-auth input", "https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M?si=test");
await page.evaluate(`document.querySelector('.ytm-auth button[type=submit]').click()`);
const spLink = await waitFor(`(() => { const r = document.querySelector('.ytm-import'); const t = r && r.innerText; return t && (t.includes('Today') || /doesn't|failed|private/i.test(t)) && !/Finding|Reading/.test(t.split('\\n')[0]) && t; })()`, 240000);
const m = (spLink || "").match(/(\d+) songs/);
check("Spotify playlist link imported (most songs found)", !!m && Number(m[1]) >= 35, spLink?.replace(/\s+/g, " ").slice(0, 160));

// 3. Spotify export (file input → DataTransfer)
await page.evaluate(`(() => {
  const input = document.querySelector('.ytm-file input');
  const dt = new DataTransfer();
  dt.items.add(new File([${JSON.stringify(spotify)}], 'Playlist1.json', { type: 'application/json' }));
  input.files = dt.files;
  input.dispatchEvent(new Event('change', { bubbles: true }));
})()`);
const spotDone = await waitFor(`(() => { const r = document.querySelector('.ytm-import'); const t = r && r.innerText; return t && t.includes('Marrow test import') && t; })()`, 90000);
check("Spotify export imported (episode skipped)", !!spotDone && /Marrow test import: [23] songs/.test(spotDone), spotDone?.replace(/\s+/g, " ").slice(0, 160));

// 4. Server side: this user has both playlists; another (guest) doesn't see them
const mine = await (await fetch(`${API}/library/playlists`, { headers: { Authorization: `Token ${token}` } })).json();
const titles = mine.playlists.map((p) => `${p.title} (${p.count})`);
check("playlists saved for this user", mine.playlists.length === 3, titles.join(" | "));
const guest = await (await fetch(`${API}/library/playlists`)).json().catch(() => ({ playlists: [] }));
check("guest can't see them", !(guest.playlists || []).some((p) => p.title === "Marrow test import"));
const sidebar = await waitFor(`[...document.querySelectorAll('.App__library-name')].some(e => e.textContent.includes('Marrow test import'))`, 5000);
check("sidebar lists the imported playlist", !!sidebar);

// 5. Log out → token gone; clean up
for (const p of mine.playlists) await fetch(`${API}/library/playlists/${p.id}`, { method: "DELETE", headers: { Authorization: `Token ${token}` } });
await page.evaluate(`document.querySelector('.App__user').click()`);
await waitFor(`[...document.querySelectorAll('.ytm-pill')].some(b => b.textContent.trim() === 'Log out')`, 10000);
await clickText(".ytm-pill", "Log out");
const out = await waitFor(`!localStorage.getItem('marrowTokenLS') && !!document.querySelector('.ytm-auth')`, 10000);
check("log out", !!out);

console.log(`\n${results.filter(Boolean).length}/${results.length} passed  (user ${user} left on the server; delete in admin if wanted)`);
await browser.close();
process.exit(results.every(Boolean) ? 0 : 1);
