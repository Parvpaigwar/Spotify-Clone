// Collaborative playlists, end to end in Chrome with three throwaway accounts (e2e_collab_a/b/c_<t>):
//  A and B follow each other (mutual friends), A follows C (one-way).
//  1. A opens their playlist → Collaborators button → sheet lists B (not C) → Add B → stacked faces, "Collaborative
//     playlist"; the API refuses C (NOT_MUTUAL).
//  2. B sees it in their library ("Collaborative • A"), opens it: ⋯ says "Leave playlist" (no Delete); B saves a
//     song into it from another page with "Save to playlist" (it is in the picker), removes one, moves one down,
//     edits name + description; B's song row shows B's face. A sees every change after coming back (focus).
//  3. B leaves (gone from B's library); A re-adds B and removes them in the sheet; A stops collaborating (B loses it);
//     A deletes it (the confirm says it goes for every collaborator; B loses it).
//  4. Phones (MOBILE=1 → 390 and 360 px): B's phone Library tab lists the collaborative playlist, the page and the
//     sheet fit (no sideways scroll), screenshots.
// Songs are Marrow's own ("local:<n>"): no music service needed.
// Run (Django on a COPY of the DB + a dev server pointing at it):
//   APP=http://localhost:4440/ API=http://localhost:8090/api/v1 DB=<db copy> MODE=app node --experimental-websocket test/collab-playlist.mjs
//   (MOBILE=1 for the phone part only). Screenshots: test/out/collab/.
// Clean up: manage.py shell -c "from accounts.models import User; User.objects.filter(username__startswith='e2e_collab_').delete()"
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { launch, openPage, sleep } from "./cdp.mjs";

const APP = (process.env.APP || "http://localhost:4280/").replace(/\/?$/, "/");
const API = process.env.API || "http://localhost:8000/api/v1";
const MODE = process.env.MODE || "app";
const MOBILE = process.env.MOBILE === "1";
const OUT = new URL("./out/collab/", import.meta.url);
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
const login = async (p, token) => {
  await p.goto(APP);
  await sleep(500);
  await p.evaluate(`localStorage.clear(); localStorage.setItem('marrowModeLS', '${MODE}'); localStorage.setItem('marrowTokenLS', '${token}')`);
  await p.goto(APP);
};
const noSideScroll = (p, sel) => p.evaluate(`(() => { const m = document.querySelector('.App__main-view'); const r = m.getBoundingClientRect(); const wide = [...document.querySelectorAll('${sel} *')].filter((e) => { const b = e.getBoundingClientRect(); return b.width && (b.right > r.right + 1 || b.left < r.left - 1) && !e.closest('.pl-menu, .cp-root'); }); return wide.length ? wide.slice(0, 3).map((e) => e.className + ':' + Math.round(e.getBoundingClientRect().right)).join(', ') + ' > ' + Math.round(r.right) : true; })()`);
const sheetFits = (p) => p.evaluate(`(() => { const s = document.querySelector('.cl-sheet'); if (!s) return 'no sheet'; const r = s.getBoundingClientRect(); return r.left >= -1 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1 ? true : JSON.stringify([r.left, r.right, r.bottom, innerWidth, innerHeight]); })()`);
const focus = (p) => p.evaluate(`document.dispatchEvent(new Event('visibilitychange'))`);
const ids = (p) => p.evaluate(`[...document.querySelectorAll('.pl-page .ytm-track')].map((li) => li.dataset.songId).join(',')`);
const menu = async (p, text) => {
  await p.evaluate(`document.querySelector('.pl-actions .pl-more-wrap > button').click()`);
  await waitFor(p, `[...document.querySelectorAll('.pl-menu button')].some((x) => x.textContent.includes(${JSON.stringify(text)}))`, 5000);
  return p.evaluate(`(() => { const b = [...document.querySelectorAll('.pl-menu button')].find((x) => x.textContent.includes(${JSON.stringify(text)})); if (b) b.click(); return !!b; })()`);
};
const typeInto = (p, sel, value) => p.evaluate(`(() => { const i = document.querySelector(${JSON.stringify(sel)}); i.value = ${JSON.stringify(value)}; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);

const t = Date.now().toString(36);
const [userA, userB, userC] = ["a", "b", "c"].map((x) => `e2e_collab_${x}_${t}`);
const PASS = "bones-and-vinyl-42";
const OWN = JSON.parse(readFileSync(new URL("../src/app/data/songs.json", import.meta.url), "utf8"));
const local = (n) => {
  const s = OWN.find((x) => x.id === n);
  return { videoId: `local:${n}`, title: s.name.trim(), artists: s.singer.split(/,\s*/).map((name) => ({ name: name.trim(), browseId: null })), durationS: null, thumbnails: [] };
};

const browserA = await launch(9811);
const browserB = await launch(9812);
const pages = [];
try {
  const tok = {};
  for (const u of [userA, userB, userC]) tok[u] = (await api("POST", "auth/signup", { username: u, password: PASS })).data?.token;
  const [a, b, c] = [tok[userA], tok[userB], tok[userC]];
  check("three throwaway accounts", a && b && c);
  if (process.env.DB) for (const u of [userA, userB, userC]) execFileSync("sqlite3", ["-cmd", ".timeout 8000", process.env.DB, `UPDATE accounts_user SET email_verified_at = datetime('now'), email = '${u}@example.com' WHERE username = '${u}'`]);
  await api("POST", "social/following", { username: userB }, a);
  await api("POST", "social/following", { username: userA }, b);
  await api("POST", "social/following", { username: userC }, a); // one-way
  const pl = (await api("POST", "library/playlists", { title: `Crypt Together ${t}` }, a)).data;
  await api("POST", `library/playlists/${pl.id}/items`, { tracks: [local(1), local(2), local(3)] }, a);
  const bOwn = (await api("POST", "library/playlists", { title: `B stash ${t}` }, b)).data; // B's own: source of "Save to playlist"
  await api("POST", `library/playlists/${bOwn.id}/items`, { tracks: [local(4)] }, b);
  const key = `[data-lib-key="local-playlist:${pl.id}"]`;

  if (!MOBILE) {
    // ================= 1. A makes it collaborative =================
    console.log("\n== desktop: owner ==");
    const pa = await openPage(browserA.port, { width: 1440, height: 900 });
    pages.push(pa);
    await login(pa, a);
    check("A: playlist in the sidebar", await waitFor(pa, `!!document.querySelector('${key}')`));
    await pa.evaluate(`document.querySelector('${key}').click()`);
    await waitFor(pa, `document.querySelectorAll('.pl-page .ytm-track').length === 3`);
    check("A: Collaborators button on own playlist", await waitFor(pa, `!!document.querySelector('.pl-actions .pl-collab')`));
    await pa.evaluate(`document.querySelector('.pl-actions .pl-collab').click()`);
    check("sheet lists mutual friend B", await waitFor(pa, `!!document.querySelector('.cl-sheet [data-list=friends] [data-user="${userB}"]')`));
    check("sheet does not list one-way C", !(await pa.evaluate(`!!document.querySelector('.cl-sheet [data-user="${userC}"]')`)));
    await shot(pa, "1-sheet-owner.png");
    await pa.evaluate(`document.querySelector('.cl-sheet [data-list=friends] [data-user="${userB}"] .cl-add-btn').click()`);
    check("B moves to the members", await waitFor(pa, `!!document.querySelector('.cl-sheet [data-list=members] [data-user="${userB}"]')`));
    check("toast: playlist shared", (await waitFor(pa, `document.querySelector('body > .toast')?.textContent || ''`)).includes("Playlist shared"));
    await pa.evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    check("Escape closes the sheet", await waitFor(pa, `!document.querySelector('.cl-sheet')`, 4000));
    check("kicker says Collaborative playlist", await waitFor(pa, `document.querySelector('.pl-page .ytm-kicker')?.textContent.trim() === 'Collaborative playlist'`));
    check("stacked faces (owner + B)", await waitFor(pa, `document.querySelectorAll('.pl-stats .cl-faces .fr-face').length === 2`));
    const cAdd = await api("POST", `library/playlists/${pl.id}/collaborators`, { username: userC }, a);
    check("API refuses one-way C (NOT_MUTUAL)", cAdd.status === 403 && cAdd.data?.error?.code === "NOT_MUTUAL");
    check("stranger C gets 404", (await api("GET", `library/playlists/${pl.id}`, undefined, c)).status === 404);
    await shot(pa, "2-owner-page.png");

    // ================= 2. B edits =================
    console.log("\n== desktop: collaborator ==");
    const pb = await openPage(browserB.port, { width: 1440, height: 900 });
    pages.push(pb);
    await login(pb, b);
    check("B: it is in B's library as Collaborative • A", await waitFor(pb, `(document.querySelector('${key}')?.textContent || '').includes('Collaborative') && document.querySelector('${key}').textContent.includes('${userA}')`));
    // Save to playlist from B's own playlist page: the collaborative playlist is in the picker
    await pb.evaluate(`document.querySelector('[data-lib-key="local-playlist:${bOwn.id}"]').click()`);
    await waitFor(pb, `document.querySelectorAll('.pl-page .ytm-track').length === 1`);
    await pb.evaluate(`document.querySelector('.pl-page .ytm-track .pl-more').click()`);
    await waitFor(pb, `[...document.querySelectorAll('li.pl-menu button')].some((x) => x.textContent.includes('Save to playlist'))`);
    await pb.evaluate(`[...document.querySelectorAll('li.pl-menu button')].find((x) => x.textContent.includes('Save to playlist')).click()`);
    check("picker lists the collaborative playlist", await waitFor(pb, `[...document.querySelectorAll('.ytm-picker .ytm-picker-name')].some((x) => x.textContent.includes('Crypt Together'))`));
    await pb.evaluate(`[...document.querySelectorAll('.ytm-picker .App__settings-row')].find((x) => x.textContent.includes('Crypt Together')).click()`);
    await sleep(800);
    await pb.evaluate(`document.querySelector('${key}').click()`);
    check("B: page shows 4 songs (A's 3 + B's)", await waitFor(pb, `document.querySelectorAll('.pl-page .ytm-track').length === 4`));
    check("B's row shows B's face", await waitFor(pb, `!!document.querySelector('.pl-page .ytm-track[data-song-id="4"] .pl-by[data-face="${userB}"]')`));
    check("A's rows show A's face", await pb.evaluate(`!!document.querySelector('.pl-page .ytm-track[data-song-id="1"] .pl-by[data-face="${userA}"]')`));
    check("owner shown is A", (await pb.evaluate(`document.querySelector('.pl-stats b')?.textContent.trim()`)) === userA);
    await pb.evaluate(`document.querySelector('.pl-actions .pl-more-wrap > button').click()`);
    const menuItems = await waitFor(pb, `[...document.querySelectorAll('.pl-menu--header button')].map((x) => x.textContent.trim()).join('|')`);
    check("B's menu: Leave playlist, no Delete", menuItems.includes("Leave playlist") && !menuItems.includes("Delete playlist"), menuItems);
    await pb.evaluate(`document.querySelector('.pl-actions .pl-more-wrap > button').click()`);
    // remove song 1 via the row menu
    await pb.evaluate(`document.querySelector('.pl-page .ytm-track[data-song-id="1"] .pl-more').click()`);
    await waitFor(pb, `[...document.querySelectorAll('li.pl-menu button')].some((x) => x.textContent.includes('Remove'))`);
    await pb.evaluate(`[...document.querySelectorAll('li.pl-menu button')].find((x) => x.textContent.includes('Remove')).click()`);
    check("B removed a song", await waitFor(pb, `document.querySelectorAll('.pl-page .ytm-track').length === 3`));
    // move the first row (song 2) down
    await sleep(500);
    await pb.evaluate(`document.querySelector('.pl-page .ytm-track[data-song-id="2"] .pl-more').click()`);
    await waitFor(pb, `[...document.querySelectorAll('li.pl-menu button')].some((x) => x.textContent.includes('Move down'))`);
    await pb.evaluate(`[...document.querySelectorAll('li.pl-menu button')].find((x) => x.textContent.includes('Move down')).click()`);
    check("B reordered", await waitFor(pb, `[...document.querySelectorAll('.pl-page .ytm-track')].map((li) => li.dataset.songId).join(',') === '3,2,4'`));
    await sleep(700);
    // rename + description
    await menu(pb, "Edit name and description");
    await waitFor(pb, `document.querySelector('.pl-rename .pl-rename-desc')`);
    await typeInto(pb, ".pl-rename input", `Bone Club ${t}`);
    await typeInto(pb, ".pl-rename .pl-rename-desc", "Songs we both dig");
    await pb.evaluate(`document.querySelector('.pl-rename button[type=submit]').click()`);
    check("B renamed + description", await waitFor(pb, `document.querySelector('.pl-page h1')?.textContent.includes('Bone Club') && document.querySelector('.pl-page .pl-description')?.textContent.includes('Songs we both dig')`));
    await sleep(800);
    await shot(pb, "3-collaborator-page.png");
    const server = (await api("GET", `library/playlists/${pl.id}`, undefined, a)).data;
    check("server has B's changes", server.title.startsWith("Bone Club") && server.tracks.map((x) => x.videoId).join() === "local:3,local:2,local:4", server.tracks.map((x) => x.videoId).join());

    // A comes back to the app: sees it
    await focus(pa);
    check("A sees B's songs/order after focus", await waitFor(pa, `[...document.querySelectorAll('.pl-page .ytm-track')].map((li) => li.dataset.songId).join(',') === '3,2,4'`));
    check("A sees the new name + description", await waitFor(pa, `document.querySelector('.pl-page h1')?.textContent.includes('Bone Club') && document.querySelector('.pl-page .pl-description')?.textContent.includes('Songs we both dig')`));
    check("A sees B's face on B's song", await pa.evaluate(`!!document.querySelector('.pl-page .ytm-track[data-song-id="4"] .pl-by[data-face="${userB}"]')`));
    // concurrent order: A reorders on a stale list while B adds a song → nothing lost
    await api("POST", `library/playlists/${pl.id}/items`, { track: local(5) }, b);
    await pa.evaluate(`document.querySelector('.pl-page .ytm-track[data-song-id="3"] .pl-more').click()`);
    await waitFor(pa, `[...document.querySelectorAll('li.pl-menu button')].some((x) => x.textContent.includes('Move down'))`);
    await pa.evaluate(`[...document.querySelectorAll('li.pl-menu button')].find((x) => x.textContent.includes('Move down')).click()`);
    check("stale reorder keeps B's new song", await waitFor(pa, `[...document.querySelectorAll('.pl-page .ytm-track')].map((li) => li.dataset.songId).join(',') === '2,3,4,5'`), await ids(pa));

    // ================= 3. leave / remove / stop / delete =================
    console.log("\n== leave, remove, stop, delete ==");
    await menu(pb, "Leave playlist");
    await waitFor(pb, `document.querySelector('.pl-leave-yes')`);
    check("leave confirm explains only the owner deletes", (await pb.evaluate(`document.querySelector('.pl-confirm span').textContent`)).includes("can delete it"));
    await pb.evaluate(`document.querySelector('.pl-leave-yes').click()`);
    check("B left: gone from B's library", await waitFor(pb, `!document.querySelector('${key}')`));
    check("B left: page closed", await waitFor(pb, `document.querySelector('.ytm-view')?.dataset.view !== 'local-playlist' || !document.querySelector('.pl-page h1')?.textContent.includes('Bone Club')`));
    check("API: B can't open it any more", (await api("GET", `library/playlists/${pl.id}`, undefined, b)).status === 404);
    await api("POST", `library/playlists/${pl.id}/collaborators`, { username: userB }, a);
    await focus(pa);
    await waitFor(pa, `document.querySelectorAll('.pl-stats .cl-faces .fr-face').length === 2`);
    await pa.evaluate(`document.querySelector('.pl-actions .pl-collab').click()`);
    await waitFor(pa, `document.querySelector('.cl-sheet [data-list=members] [data-user="${userB}"] .cl-remove')`);
    await pa.evaluate(`document.querySelector('.cl-sheet [data-list=members] [data-user="${userB}"] .cl-remove').click()`);
    check("A removed B in the sheet", await waitFor(pa, `!document.querySelector('.cl-sheet [data-list=members] [data-user="${userB}"]')`));
    check("B no longer has it", ((await api("GET", "library/playlists", undefined, b)).data.playlists || []).every((x) => x.id !== pl.id));
    await pa.evaluate(`document.querySelector('.cl-sheet .cl-add-btn').click()`); // B back in
    await waitFor(pa, `!!document.querySelector('.cl-sheet [data-list=members] [data-user="${userB}"]')`);
    await pa.evaluate(`document.querySelector('.cl-sheet .cl-stop').click()`);
    await waitFor(pa, `document.querySelector('.cl-confirm .pl-danger')`);
    await pa.evaluate(`document.querySelector('.cl-confirm .pl-danger').click()`);
    check("Stop collaborating: kicker back to Your playlist", await waitFor(pa, `!document.querySelector('.cl-sheet') && document.querySelector('.pl-page .ytm-kicker')?.textContent.trim() === 'Your playlist'`));
    check("B lost it, songs stayed", ((await api("GET", "library/playlists", undefined, b)).data.playlists || []).every((x) => x.id !== pl.id) && (await api("GET", `library/playlists/${pl.id}`, undefined, a)).data.tracks.length === 4);
    await api("POST", `library/playlists/${pl.id}/collaborators`, { username: userB }, a);
    await focus(pa);
    await waitFor(pa, `document.querySelectorAll('.pl-stats .cl-faces .fr-face').length === 2`);
    await menu(pa, "Delete playlist");
    await waitFor(pa, `document.querySelector('.pl-confirm')`);
    check("owner's delete confirm warns collaborators", (await pa.evaluate(`document.querySelector('.pl-confirm span').textContent`)).includes("every collaborator"));
    await pa.evaluate(`[...document.querySelectorAll('.pl-confirm button')].find((x) => x.textContent.trim() === 'Delete').click()`);
    check("deleted: gone for A and B", await waitFor(pa, `!document.querySelector('${key}')`) && ((await api("GET", "library/playlists", undefined, b)).data.playlists || []).every((x) => x.id !== pl.id));
    const errors = [...pa.logs, ...pb.logs].filter((l) => l.startsWith("EXC") || (l.startsWith("error") && !/Failed to load resource|ERR_|net::|404|403|lyrics|sponsorblock|dislikes/i.test(l)));
    check("no page errors", !errors.length, errors.slice(0, 3).join(" | "));
  } else {
    // ================= 4. phones =================
    const together = (await api("POST", "library/playlists", { title: `Phone Crypt ${t}`, collaborators: [userB] }, a)).data;
    await api("POST", `library/playlists/${together.id}/items`, { tracks: [local(1), local(2)] }, a);
    await api("POST", `library/playlists/${together.id}/items`, { tracks: [local(6)] }, b);
    const pkey = `[data-lib-key="local-playlist:${together.id}"]`;
    for (const width of [390, 360]) {
      console.log(`\n== phone ${width} ==`);
      const pm = await openPage(browserB.port, { width, height: 844, mobile: true });
      pages.push(pm);
      await login(pm, b);
      await waitFor(pm, `!!document.querySelector('.m-tab[data-tab="library"]')`);
      await pm.evaluate(`document.querySelector('.m-tab[data-tab="library"]').click()`);
      check(`${width}: phone Library lists it as Collaborative`, await waitFor(pm, `(document.querySelector('.plib-item${pkey}')?.textContent || '').includes('Collaborative')`));
      await pm.evaluate(`document.querySelector('.plib-item${pkey}').click()`);
      check(`${width}: page opens with faces`, await waitFor(pm, `document.querySelectorAll('.pl-page .ytm-track').length === 3 && document.querySelectorAll('.pl-stats .cl-faces .fr-face').length === 2`));
      const fit = await noSideScroll(pm, ".pl-page");
      check(`${width}: page fits`, fit === true, fit);
      await shot(pm, `4-phone-${width}-page.png`);
      await pm.evaluate(`document.querySelector('.pl-actions .pl-collab').click()`);
      check(`${width}: sheet opens (collaborator view: Leave)`, await waitFor(pm, `!!document.querySelector('.cl-sheet .cl-leave')`));
      await sleep(400);
      const sf = await sheetFits(pm);
      check(`${width}: sheet fits`, sf === true, sf);
      await shot(pm, `5-phone-${width}-sheet.png`);
      await pm.evaluate(`history.back()`);
      check(`${width}: Back closes the sheet`, await waitFor(pm, `!document.querySelector('.cl-sheet')`, 4000));
    }
    const errors = pages.flatMap((p) => p.logs).filter((l) => l.startsWith("EXC") || (l.startsWith("error") && !/Failed to load resource|ERR_|net::|404|403|lyrics|sponsorblock|dislikes/i.test(l)));
    check("no page errors", !errors.length, errors.slice(0, 3).join(" | "));
  }
} catch (e) {
  check("run finished", false, e.stack || String(e));
} finally {
  browserA.close();
  browserB.close();
}
const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);
