// Share a playlist by link + Bone Blend, end to end in Chrome with two throwaway accounts (e2e_sb_a_<t>, e2e_sb_b_<t>):
//  1. A shares their playlist from the ⋯ menu ("Share · copy link" → toast, link copied);
//     the link is readable without a login (API); B opens it → "Shared playlist" page (title, owner, songs),
//     survives a reload, Play starts a song, "Save to your library" copies it into B's playlists;
//     a mix (Daily Mix / Liked Songs) can be shared too (snapshot link opens for B).
//  2. A starts a Bone Blend from the Profile page, Invite copies the invite link; B opens it → invite page →
//     Join → Blend page: 2 members, the shared songs first and credited to both (faces), the others to one,
//     the taste match on the page = the server's number = the documented formula; the story picture renders;
//     the Blend is in both sidebars; rename; both leave → deleted.
//  3. Phone size (393×852): the shared page and the Blend page fit (no sideways scroll), screenshots.
// Songs are Marrow's own ("local:<n>"), so it needs no music service and plays in both modes.
// Screenshots: test/out/share-blend/. Needs the dev server (APP) and Django (API).
// Run: APP=http://localhost:4290/ API=http://localhost:8010/api/v1 node --experimental-websocket test/share-blend.mjs
// Remove the users afterwards: backend/venv/bin/python backend/manage.py shell -c
//   "from accounts.models import User; User.objects.filter(username__startswith='e2e_sb_').delete()"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { launch, openPage, sleep } from "./cdp.mjs";

const APP = (process.env.APP || "http://localhost:4280/").replace(/\/?$/, "/");
const API = process.env.API || "http://localhost:8000/api/v1";
const MODE = process.env.MODE || "web";
const OUT = new URL("./out/share-blend/", import.meta.url);
mkdirSync(OUT, { recursive: true });

const results = [];
const check = (name, ok, detail = "") => {
  results.push(!!ok);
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
const api = async (method, path, body, token) => {
  const r = await fetch(`${API}/${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Token ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, data: r.status === 204 ? null : await r.json().catch(() => null) };
};
// Clipboard in headless Chrome: record what the app copies (and keep the share sheet out of the way)
const INIT = `(() => {
  window.__copied = [];
  try { Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t) => { window.__copied.push(t); } }, configurable: true }); } catch {}
  // Share opens Marrow's share sheet on desktop (test/share-sheet.mjs covers it): pick "Copy link" at once
  new MutationObserver(() => { const b = document.querySelector('.sh-app[data-target="copy"]'); if (b && !b.__picked) { b.__picked = 1; b.click(); } }).observe(document, { childList: true, subtree: true });
  try { Object.defineProperty(navigator, 'share', { value: undefined, configurable: true }); } catch {}
})();`;
const lastCopied = (p) => p.evaluate(`window.__copied[window.__copied.length - 1] || null`);
const toastText = (p) => p.evaluate(`document.querySelector('body > .toast')?.textContent || ''`);
const login = async (p, token) => {
  await p.goto(APP);
  await sleep(500);
  await p.evaluate(`localStorage.clear(); localStorage.setItem('marrowModeLS', '${MODE}'); localStorage.setItem('marrowTokenLS', '${token}')`);
};
// the page's own content must not be wider than the main view (checked on the page, not on the app's shell)
const noSideScroll = (p, sel) => p.evaluate(`(() => { const m = document.querySelector('.App__main-view'); const r = m.getBoundingClientRect(); const wide = [...document.querySelectorAll('${sel} *')].filter((e) => { const b = e.getBoundingClientRect(); return b.width && (b.right > r.right + 1 || b.left < r.left - 1) && !e.closest('.bb-overlay, .pl-menu'); }); return wide.length ? wide.slice(0, 3).map((e) => e.className + ':' + Math.round(e.getBoundingClientRect().right)).join(', ') + ' > ' + Math.round(r.right) : true; })()`);

// ---------- accounts + listening data (through the API) ----------
const t = Date.now().toString(36);
const userA = `e2e_sb_a_${t}`;
const userB = `e2e_sb_b_${t}`;
const PASS = "bones-and-vinyl-42";
// Marrow's own songs with their real names (the app re-sends them when liking / playing, so use the same data)
const OWN = JSON.parse(readFileSync(new URL("../src/app/data/songs.json", import.meta.url), "utf8"));
const local = (n) => {
  const s = OWN.find((x) => x.id === n);
  return { videoId: `local:${n}`, title: s.name.trim(), artists: s.singer.split(/,\s*/).map((name) => ({ name: name.trim(), browseId: null })), durationS: null, thumbnails: [] };
};
const S1 = local(1);
const S2 = local(2);
const A3 = local(3);
const B4 = local(4);
const B5 = local(5);
// documented formula: 100 × (0.6 × artist overlap + 0.4 × song overlap), overlap = |X∩Y| / min(|X|,|Y|)
const overlap = (x, y) => [...x].filter((v) => y.has(v)).length / Math.min(x.size, y.size);
const artistsOf = (list) => new Set(list.map((t) => t.artists[0].name.toLowerCase()));
const songsOf = (list) => new Set(list.map((t) => t.videoId));
const listA = [S1, S2, A3];
const listB = [S1, S2, B4, B5];
const expected = Math.round(100 * (0.6 * overlap(artistsOf(listA), artistsOf(listB)) + 0.4 * overlap(songsOf(listA), songsOf(listB))));

// one browser per account: tabs of one browser share localStorage (and so the login)
const browser = await launch(9351);
const browserB = await launch(9352);
try {
  const a = (await api("POST", "auth/signup", { username: userA, password: PASS })).data.token;
  const b = (await api("POST", "auth/signup", { username: userB, password: PASS })).data.token;
  check("two throwaway accounts", a && b);
  const pl = (await api("POST", "library/playlists", { title: `Crypt Mix ${t}` }, a)).data;
  await api("POST", `library/playlists/${pl.id}/items`, { tracks: [S1, A3, S2] }, a);
  for (const s of [S1, S2, A3]) await api("POST", `library/liked/${encodeURIComponent(s.videoId)}`, { track: s }, a);
  for (const s of [S1, S2, B4, B5]) await api("POST", `library/liked/${encodeURIComponent(s.videoId)}`, { track: s }, b);
  await api("POST", "events/playback", { track: A3, listenedS: 200 }, a);

  // ================= 1. share a playlist =================
  console.log("\n== share a playlist (desktop) ==");
  const pa = await openPage(browser.port, { width: 1440, height: 900, init: INIT });
  await login(pa, a);
  await pa.goto(APP);
  const libKey = `[data-lib-key="local-playlist:${pl.id}"]`;
  check("A's playlist is in the sidebar", await waitFor(pa, `!!document.querySelector('${libKey}')`));
  await pa.evaluate(`document.querySelector('${libKey}').click()`);
  await waitFor(pa, `document.querySelectorAll('.pl-page .ytm-track').length === 3`);
  await pa.evaluate(`document.querySelector('.pl-actions .pl-more-wrap > button').click()`);
  check("⋯ menu has “Share · copy link”", await waitFor(pa, `document.querySelector('.pl-menu .pl-share')?.textContent.includes('Share')`));
  await pa.evaluate(`document.querySelector('.pl-menu .pl-share').click()`);
  const link = await waitFor(pa, `window.__copied.find((u) => u.includes('/p/')) || null`);
  check("link copied", /\/p\/[A-Za-z0-9_-]{16,}$/.test(link || ""), link);
  check("toast says “Link copied”", (await waitFor(pa, `document.querySelector('body > .toast')?.textContent || ''`)).includes("Link copied"));
  check("link is on the app's origin", (link || "").startsWith(APP.replace(/\/$/, "")));
  const token = (link || "").split("/p/")[1];
  const again = await api("POST", `library/playlists/${pl.id}/share`, {}, a);
  check("token is stable", again.data?.token === token);
  const anon = await api("GET", `shared/${token}`);
  check("readable without a login", anon.status === 200 && anon.data.count === 3 && anon.data.owner.username === userA, `${anon.status}`);
  await shot(pa, "1-owner-menu.png");

  const pb = await openPage(browserB.port, { width: 1440, height: 900, init: INIT });
  await login(pb, b);
  await pb.goto(link);
  check("B: the link opens a “Shared playlist” page", await waitFor(pb, `document.querySelector('.pl-page .ytm-kicker')?.textContent.trim() === 'Shared playlist'`));
  check("B: title, owner and songs", await waitFor(pb, `document.querySelector('.pl-page h1')?.textContent.includes('Crypt Mix') && document.querySelector('.pl-stats b')?.textContent.trim() === '${userA}' && document.querySelectorAll('.pl-page .ytm-track').length === 3`));
  check("B: songs are the app's own song objects", await pb.evaluate(`[...document.querySelectorAll('.pl-page .ytm-track')].map((li) => li.dataset.songId).join(',') === '1,3,2'`));
  check("B: address bar keeps /p/<token>", (await pb.evaluate(`location.pathname`)) === `/p/${token}`);
  await shot(pb, "2-shared-page.png");
  await pb.evaluate(`location.reload()`);
  await sleep(1500);
  check("B: survives a reload", await waitFor(pb, `document.querySelector('.pl-page .ytm-kicker')?.textContent.trim() === 'Shared playlist' && document.querySelectorAll('.pl-page .ytm-track').length === 3`));
  check("B: not reorderable, no remove", await pb.evaluate(`!document.querySelector('.pl-page .pl-grip') && !document.querySelector('.pl-hint')`));
  await pb.evaluate(`document.querySelector('.pl-actions .ytm-play').click()`);
  check("B: Play starts the first song", await waitFor(pb, `document.querySelector('.App__now-playing-bar, footer[app-player-bar]')?.textContent.includes('Night Changes') || JSON.parse(localStorage.getItem('playSongDataLS') || '[]').map(String).at(-1) === '1'`, 8000));
  await pb.evaluate(`document.querySelector('.pl-save-shared').click()`);
  check("B: “Save to your library” opens B's own copy", await waitFor(pb, `document.querySelector('.pl-page .ytm-kicker')?.textContent.trim() === 'Your playlist' && document.querySelectorAll('.pl-page .ytm-track').length === 3`));
  const bLists = (await api("GET", "library/playlists", undefined, b)).data.playlists;
  check("B: copy saved on the server", bLists.some((p) => p.title.includes("Crypt Mix") && p.count === 3));
  check("B: address back to the app's own", (await pb.evaluate(`location.pathname`)) === "/");
  // (B's copy would make B's taste a copy of A's in the Blend below: bury it again)
  for (const p of bLists.filter((x) => x.title.includes("Crypt Mix"))) await api("DELETE", `library/playlists/${p.id}`, undefined, b);

  // a mix: Liked Songs as a snapshot link
  // (Liked Songs lists this device's hearts: give one on A's playlist page first)
  await pa.evaluate(`document.querySelector('.pl-page .ytm-track .ytm-track-actions .ytm-icon').click()`);
  await sleep(300);
  await pa.evaluate(`document.querySelector('[data-lib-key="mix:liked"]').click()`);
  await waitFor(pa, `document.querySelector('.pl-page h1')?.textContent.includes('Liked Songs') && document.querySelectorAll('.pl-page .ytm-track').length > 0`);
  await pa.evaluate(`document.querySelector('.pl-actions .pl-more-wrap > button').click()`);
  await waitFor(pa, `document.querySelector('.pl-menu .pl-share')`);
  const before = (await pa.evaluate(`window.__copied.length`)) || 0;
  await pa.evaluate(`document.querySelector('.pl-menu .pl-share').click()`);
  const mixLink = await waitFor(pa, `window.__copied.length > ${before} ? window.__copied.at(-1) : null`);
  check("a mix can be shared (snapshot link)", /\/p\//.test(mixLink || "") && mixLink !== link, mixLink);
  const snap = await api("GET", `shared/${(mixLink || "").split("/p/")[1]}`);
  check("snapshot holds the mix's songs", snap.data?.kind === "snapshot" && snap.data?.title === "Liked Songs" && snap.data?.count >= 1);

  // ================= 2. Bone Blend =================
  console.log("\n== Bone Blend (desktop) ==");
  await pa.evaluate(`document.querySelector('.App__user').click()`);
  await waitFor(pa, `document.querySelector('#featuresProfileRow')`);
  await pa.evaluate(`(async () => { document.querySelector('#featuresProfileRow').click(); await new Promise((r) => setTimeout(r, 400)); document.querySelector('#featuresHub [data-feature="blend"]').click(); })()`); // Profile → All features → Bone Blend (2026-12-05)
  check("A: Profile → All features → “Bone Blend” opens the Blend page", await waitFor(pa, `document.querySelector('.bb-page .ytm-kicker')?.textContent.trim() === 'Bone Blend'`));
  check("A: alone → invite prompt, no score yet", await waitFor(pa, `!document.querySelector('[data-bb-score]') && document.querySelector('.bb-description')?.textContent.includes('Invite')`));
  check("A: the Blend is in A's sidebar", await waitFor(pa, `!!document.querySelector('[data-lib-key^="blend:"]')`));
  const n0 = await pa.evaluate(`window.__copied.length`);
  await pa.evaluate(`document.querySelector('.bb-invite').click()`);
  const invite = await waitFor(pa, `window.__copied.length > ${n0} ? window.__copied.at(-1) : null`);
  check("A: Invite copies /blend/<token>", /\/blend\/[A-Za-z0-9_-]{16,}$/.test(invite || ""), invite);

  await pb.goto(invite);
  check("B: invite page with Join", await waitFor(pb, `document.querySelector('.bb-page .ytm-kicker')?.textContent.trim() === 'Bone Blend invite' && !!document.querySelector('.bb-join')`));
  await shot(pb, "3-invite.png");
  await pb.evaluate(`document.querySelector('.bb-join').click()`);
  check("B: joined → the Blend page with 2 members", await waitFor(pb, `document.querySelector('.bb-page .ytm-kicker')?.textContent.trim() === 'Bone Blend' && document.querySelector('.bb-stats b')?.textContent.trim() === '2 members'`));
  const blendId = Number(await pb.evaluate(`(document.querySelector('[data-lib-key^="blend:"]')?.dataset.libKey || '').split(':')[1]`));
  check("B: the Blend is in B's sidebar", blendId > 0);
  const server = (await api("GET", `blends/${blendId}`, undefined, b)).data;
  check("match score follows the formula", server.match.pair === expected, `${server.match.pair} vs ${expected}`);
  check("page shows the score", await waitFor(pb, `document.querySelector('[data-bb-score]')?.textContent.trim() === '${expected}%'`));
  const rows = await pb.evaluate(`[...document.querySelectorAll('.bb-track')].map((li) => ({ id: li.dataset.songId, faces: li.querySelectorAll('[data-bb-from] .bb-face').length, label: li.querySelector('[data-bb-from]').getAttribute('aria-label') }))`);
  check("playlist has every member's songs", rows.length === 5, JSON.stringify(rows.map((r) => r.id)));
  check("shared songs first, credited to both", rows[0]?.faces === 2 && rows[1]?.faces === 2 && ["1", "2"].includes(rows[0].id) && ["1", "2"].includes(rows[1].id));
  check("other songs credited to one member", rows.slice(2).every((r) => r.faces === 1));
  const a3 = rows.find((r) => r.id === "3");
  check("attribution names the member", a3?.label === `From ${userA}`, a3?.label);
  await shot(pb, "4-blend.png");
  await pb.evaluate(`document.querySelector('.bb-stats .bb-faces').click()`);
  check("members sheet lists both with their match", await waitFor(pb, `document.querySelectorAll('.bb-member').length === 2 && [...document.querySelectorAll('[data-bb-member-match]')].every((x) => x.textContent.trim() === '${expected}%')`));
  await shot(pb, "5-members.png");
  await pb.evaluate(`document.querySelector('.bb-sheet .ytm-icon').click()`);
  await pb.evaluate(`document.querySelector('.bb-story-button').click()`);
  check("story picture renders", await waitFor(pb, `document.querySelector('.bb-story-img')?.src.startsWith('data:image/png')`, 15000));
  const dims = await pb.evaluate(`new Promise((r) => { const i = new Image(); i.onload = () => r([i.width, i.height]); i.src = document.querySelector('.bb-story-img').src; })`);
  check("story is 1080×1920", dims?.[0] === 1080 && dims?.[1] === 1920, JSON.stringify(dims));
  await shot(pb, "6-story.png");
  await pb.evaluate(`document.querySelector('.bb-story-actions .ytm-icon').click()`);
  await pb.evaluate(`document.querySelector('.bb-track').click()`);
  check("tapping a Blend song plays it", await waitFor(pb, `['1','2'].includes(JSON.parse(localStorage.getItem('playSongDataLS') || '[]').map(String).at(-1))`, 8000));

  // A's page refreshes too (2 members now)
  await pa.evaluate(`document.querySelector('[data-lib-key="blend:${blendId}"]').click()`);
  await sleep(300);
  await pa.evaluate(`document.querySelector('.bb-page .pl-more-wrap > button').click()`);
  await waitFor(pa, `[...document.querySelectorAll('.pl-menu button')].some((x) => x.textContent.includes('Dig it up again'))`);
  await pa.evaluate(`[...document.querySelectorAll('.pl-menu button')].find((x) => x.textContent.includes('Dig it up again')).click()`);
  check("A sees B joined", await waitFor(pa, `document.querySelector('.bb-stats b')?.textContent.trim() === '2 members' && document.querySelector('[data-bb-score]')?.textContent.trim() === '${expected}%'`));
  check("automatic name follows the members", (await pa.evaluate(`document.querySelector('.bb-page h1').textContent.trim()`)) === `${userA} + ${userB}`);
  await pa.evaluate(`document.querySelector('.bb-page .pl-more-wrap > button').click()`);
  await pa.evaluate(`[...document.querySelectorAll('.pl-menu button')].find((x) => x.textContent.includes('Rename')).click()`);
  await waitFor(pa, `document.querySelector('.bb-page .pl-rename input')`);
  await pa.evaluate(`(() => { const i = document.querySelector('.bb-page .pl-rename input'); i.value = 'Ossuary Club'; i.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('.bb-page .pl-rename button[type=submit]').click(); })()`);
  check("rename", await waitFor(pa, `(document.querySelector('[data-lib-key="blend:${blendId}"]')?.textContent || '').includes('Ossuary Club')`) && (await api("GET", `blends/${blendId}`, undefined, b)).data.title === "Ossuary Club");

  // ================= 3. phone size =================
  console.log("\n== phone (393×852) ==");
  const pm = await openPage(browserB.port, { width: 393, height: 852, mobile: true, init: INIT });
  await login(pm, b);
  await pm.goto(link);
  await waitFor(pm, `document.querySelectorAll('.pl-page .ytm-track').length === 3`);
  const fitShared = await noSideScroll(pm, '.pl-page');
  check("phone: shared page fits", fitShared === true, fitShared);
  await shot(pm, "7-phone-shared.png");
  await pm.goto(invite); // already a member → straight to the Blend
  check("phone: invite of a joined Blend opens the Blend", await waitFor(pm, `document.querySelectorAll('.bb-track').length === 5`));
  const fitBlend = await noSideScroll(pm, '.bb-page');
  check("phone: Blend page fits", fitBlend === true, fitBlend);
  check("phone: no number column, rows on the gutter", await pm.evaluate(`(() => { const li = document.querySelector('.bb-track'); const h = document.querySelector('.bb-page h1'); return !li.querySelector('.pl-num') && Math.abs(li.getBoundingClientRect().left - document.querySelector('.bb-page .pl-actions').getBoundingClientRect().left) <= 1; })()`));
  await shot(pm, "8-phone-blend.png");
  await pm.evaluate(`document.querySelector('.bb-story-button').click()`);
  await waitFor(pm, `document.querySelector('.bb-story-img')?.src.startsWith('data:image/png')`, 15000);
  await sleep(300);
  await shot(pm, "9-phone-story.png");

  // ================= leave =================
  check("A leaves", (await api("POST", `blends/${blendId}/leave`, {}, a)).data?.deleted === false);
  check("last member leaving deletes it", (await api("POST", `blends/${blendId}/leave`, {}, b)).data?.deleted === true && (await api("GET", `blends/${blendId}`, undefined, b)).status === 404);

  const errors = [...pa.logs, ...pb.logs, ...pm.logs].filter((l) => l.startsWith("EXC") || (l.startsWith("error") && !/Failed to load resource|ERR_|net::|404|lyrics|sponsorblock|dislikes/i.test(l)));
  check("no page errors", !errors.length, errors.slice(0, 3).join(" | "));
} catch (e) {
  check("run finished", false, e.stack || String(e));
} finally {
  browser.close();
  browserB.close();
}
const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);
