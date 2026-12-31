// Friends section + friend profile page, end to end in Chrome with throwaway accounts (e2e_collab_fr_*):
//  A ↔ B mutual friends (B has a skull picture, likes the same songs as A, is playing a song now), A → C one-way,
//  D follows A (not followed back).
//  1. Friends page: rows with picture / initial, display name, @username, "Friends" badge (mutual only), taste match
//     (the server's Bone Blend pair score), "Listening now"; "Follow you" section → Follow back makes D a friend.
//  2. Tap B → profile page: big picture, name, @username, followers, taste match, Listening now (tap plays), top
//     artists, "Make a playlist together" → a collaborative playlist with B opens (B has it too) and shows under
//     "Playlists together"; Back walks the stack (playlist → profile → Friends).
//  3. C (one-way) profile: "Make a playlist together" explains "Follow each other", the toast says so, nothing is
//     created; Unfollow / Follow toggle; Invite to Jam opens the Jam page (not in a Jam).
//  4. Phones (MOBILE=1 → 390 and 360 px): Friends page + profile fit, screenshots.
// Run: APP=http://localhost:4440/ API=http://localhost:8090/api/v1 DB=<db copy> MODE=app node --experimental-websocket test/friends.mjs
// Clean up: manage.py shell -c "from accounts.models import User; User.objects.filter(username__startswith='e2e_collab_').delete()"
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { launch, openPage, sleep } from "./cdp.mjs";

const APP = (process.env.APP || "http://localhost:4280/").replace(/\/?$/, "/");
const API = process.env.API || "http://localhost:8000/api/v1";
const MODE = process.env.MODE || "app";
const MOBILE = process.env.MOBILE === "1";
const OUT = new URL("./out/friends/", import.meta.url);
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
const noSideScroll = (p, sel) => p.evaluate(`(() => { const m = document.querySelector('.App__main-view'); const r = m.getBoundingClientRect(); const wide = [...document.querySelectorAll('${sel} *')].filter((e) => { const b = e.getBoundingClientRect(); return b.width && (b.right > r.right + 1 || b.left < r.left - 1); }); return wide.length ? wide.slice(0, 3).map((e) => e.className + ':' + Math.round(e.getBoundingClientRect().right)).join(', ') + ' > ' + Math.round(r.right) : true; })()`);
const view = (p) => p.evaluate(`document.querySelector('.ytm-view')?.dataset.view || null`);
const openFriends = async (p) => {
  await waitFor(p, `!!document.querySelector('#friendsButton')`);
  await p.evaluate(`document.querySelector('#friendsButton').click()`);
  return waitFor(p, `!!document.querySelector('[app-friends-page] .mw-friends-search')`);
};
const row = (list, user) => `[app-friends-page] [data-list=${list}] li[data-user="${user}"]`;

const t = Date.now().toString(36);
const [userA, userB, userC, userD] = ["a", "b", "c", "d"].map((x) => `e2e_collab_fr_${x}_${t}`);
const PASS = "bones-and-vinyl-42";
const OWN = JSON.parse(readFileSync(new URL("../src/app/data/songs.json", import.meta.url), "utf8"));
const local = (n) => {
  const s = OWN.find((x) => x.id === n);
  return { videoId: `local:${n}`, title: s.name.trim(), artists: s.singer.split(/,\s*/).map((name) => ({ name: name.trim(), browseId: null })), durationS: null, thumbnails: [] };
};

const browser = await launch(9821);
const pages = [];
try {
  const tok = {};
  for (const u of [userA, userB, userC, userD]) tok[u] = (await api("POST", "auth/signup", { username: u, password: PASS })).data?.token;
  const [a, b, c, d] = [tok[userA], tok[userB], tok[userC], tok[userD]];
  check("four throwaway accounts", a && b && c && d);
  if (process.env.DB) for (const u of [userA, userB, userC, userD]) execFileSync("sqlite3", ["-cmd", ".timeout 8000", process.env.DB, `UPDATE accounts_user SET email_verified_at = datetime('now'), email = '${u}@example.com' WHERE username = '${u}'`]);
  await api("POST", "auth/avatar", { avatar: "/theme/pins/gold-headphones.webp" }, b);
  await api("POST", "social/following", { username: userB }, a);
  await api("POST", "social/following", { username: userA }, b);
  await api("POST", "social/following", { username: userC }, a);
  await api("POST", "social/following", { username: userA }, d);
  for (const n of [1, 2, 3]) await api("POST", `library/liked/${encodeURIComponent(`local:${n}`)}`, { track: local(n) }, a);
  for (const n of [1, 2, 4]) await api("POST", `library/liked/${encodeURIComponent(`local:${n}`)}`, { track: local(n) }, b);
  await api("POST", "events/playback", { track: local(4), listenedS: 20, startedAt: new Date().toISOString() }, b);
  const expected = (await api("GET", `social/people/${userB}`, undefined, a)).data?.match;
  check("server computes a taste match for A–B", typeof expected === "number" && expected > 0, String(expected));

  if (!MOBILE) {
    console.log("\n== desktop: Friends page ==");
    const p = await openPage(browser.port, { width: 1440, height: 900 });
    pages.push(p);
    await login(p, a);
    check("Friends page opens", await openFriends(p));
    check("B row: picture, name, @username", await waitFor(p, `(() => { const li = document.querySelector('${row("following", userB)}'); return li && li.querySelector('.fr-face.has-pic img') && li.querySelector('.fr-row-name b').textContent.trim() === '${userB}' && li.querySelector('.fr-handle').textContent.trim() === '@${userB}'; })()`));
    check("B row: Friends badge + match", await p.evaluate(`(() => { const li = document.querySelector('${row("following", userB)}'); return li.querySelector('.fr-badge')?.textContent.trim() === 'Friends' && li.querySelector('.fr-match b')?.textContent.trim() === '${expected}%'; })()`));
    check("B row: Listening now", await p.evaluate(`(document.querySelector('${row("following", userB)} .fr-live')?.textContent || '').includes(${JSON.stringify(local(4).title)})`));
    check("C row (one-way): initial, no Friends badge", await p.evaluate(`(() => { const li = document.querySelector('${row("following", userC)}'); return li && li.querySelector('.fr-face:not(.has-pic)')?.textContent.trim() === 'E' && !li.querySelector('.fr-badge'); })()`));
    check("D in “Follow you” with Follow back", await waitFor(p, `document.querySelector('${row("followers", userD)} .fr-follow')?.textContent.trim() === 'Follow back'`));
    await shot(p, "1-friends-desktop.png");
    await p.evaluate(`document.querySelector('${row("followers", userD)} .fr-follow').click()`);
    check("Follow back → D is a friend", await waitFor(p, `document.querySelector('${row("following", userD)} .fr-badge')?.textContent.trim() === 'Friends' && !document.querySelector('${row("followers", userD)}')`));
    check("activity row names B with a face", await waitFor(p, `!!document.querySelector('.mw-activity-row[data-user="${userB}"] .fr-face')`));

    console.log("\n== desktop: profile ==");
    await p.evaluate(`document.querySelector('${row("following", userB)} .fr-row').click()`);
    check("tap B → profile page", await waitFor(p, `document.querySelector('.fr-page h1')?.textContent.trim() === '${userB}'`) && (await view(p)) === "friend");
    check("profile: big picture, @username, followers", await p.evaluate(`!!document.querySelector('.fr-hero-face.has-pic img') && document.querySelector('.fr-hero .fr-handle').textContent.trim() === '@${userB}' && document.querySelector('.fr-hero-sub').textContent.includes('1 follower')`));
    check("profile: taste match ring", (await p.evaluate(`document.querySelector('.fr-ring b')?.textContent.trim()`)) === `${expected}%`);
    check("profile: Listening now card", await p.evaluate(`(document.querySelector('.fr-now')?.textContent || '').includes(${JSON.stringify(local(4).title)})`));
    check("profile: top artists (mutual)", await p.evaluate(`document.querySelectorAll('.fr-chips li').length > 0`));
    check("profile: buttons", await p.evaluate(`!!document.querySelector('.fr-follow.is-active') && !!document.querySelector('.fr-jam') && document.querySelector('.fr-together')?.getAttribute('aria-disabled') === 'false'`));
    await shot(p, "2-profile-desktop.png");
    await p.evaluate(`document.querySelector('.fr-now').click()`);
    check("Listening now card plays the song", await waitFor(p, `JSON.parse(localStorage.getItem('playSongDataLS') || '[]').map(String).at(-1) === '4'`, 8000));
    await p.evaluate(`document.querySelector('.fr-together').click()`);
    check("Make a playlist together → collaborative playlist page", await waitFor(p, `document.querySelector('.pl-page .ytm-kicker')?.textContent.trim() === 'Collaborative playlist' && document.querySelectorAll('.pl-stats .cl-faces .fr-face').length === 2`));
    const bLists = (await api("GET", "library/playlists", undefined, b)).data.playlists || [];
    check("B has it too", bLists.some((x) => x.collaborative && x.owner?.username === userA));
    await p.evaluate(`history.back()`);
    check("Back → the profile again", await waitFor(p, `document.querySelector('.fr-page h1')?.textContent.trim() === '${userB}'`));
    check("profile lists it under Playlists together", await waitFor(p, `document.querySelectorAll('.fr-playlists .fr-pl').length === 1`));
    await p.evaluate(`history.back()`);
    check("Back → Friends page", await waitFor(p, `!!document.querySelector('[app-friends-page] .mw-friends-search')`));

    console.log("\n== desktop: one-way profile ==");
    await p.evaluate(`document.querySelector('${row("following", userC)} .fr-row').click()`);
    await waitFor(p, `document.querySelector('.fr-page h1')?.textContent.trim() === '${userC}'`);
    check("C: Follow each other note", await waitFor(p, `(document.querySelector('.fr-note')?.textContent || '').includes('Follow each other')`));
    check("C: no top artists / playlists (not mutual)", await p.evaluate(`!document.querySelector('.fr-chips') && !document.querySelector('.fr-playlists')`));
    const before = ((await api("GET", "library/playlists", undefined, a)).data.playlists || []).length;
    await p.evaluate(`document.querySelector('.fr-together').click()`);
    check("C: together → toast explains", (await waitFor(p, `document.querySelector('body > .toast')?.textContent || ''`)).includes("Follow each other"));
    check("C: nothing created", ((await api("GET", "library/playlists", undefined, a)).data.playlists || []).length === before);
    await p.evaluate(`document.querySelector('.fr-follow').click()`);
    check("Unfollow C", await waitFor(p, `document.querySelector('.fr-follow')?.textContent.trim() === 'Follow'`) && ((await api("GET", "social/following", undefined, a)).data.users || []).every((u) => u.username !== userC));
    await p.evaluate(`document.querySelector('.fr-follow').click()`);
    check("Follow C again", await waitFor(p, `document.querySelector('.fr-follow')?.textContent.trim() === 'Following'`));
    await p.evaluate(`document.querySelector('.fr-jam').click()`);
    check("Invite to Jam (not in one) → Jam page", await waitFor(p, `document.querySelector('.ytm-view')?.dataset.view === 'jam'`));
    const errors = p.logs.filter((l) => l.startsWith("EXC") || (l.startsWith("error") && !/Failed to load resource|ERR_|net::|404|403|lyrics|sponsorblock|dislikes/i.test(l)));
    check("no page errors", !errors.length, errors.slice(0, 3).join(" | "));
  } else {
    for (const width of [390, 360]) {
      console.log(`\n== phone ${width} ==`);
      const p = await openPage(browser.port, { width, height: 844, mobile: true });
      pages.push(p);
      await login(p, a);
      check(`${width}: Friends page opens`, await openFriends(p));
      check(`${width}: B row with face + match`, await waitFor(p, `!!document.querySelector('${row("following", userB)} .fr-face.has-pic') && !!document.querySelector('${row("following", userB)} .fr-badge')`));
      await sleep(400);
      const fit = await noSideScroll(p, "[app-friends-page]");
      check(`${width}: Friends page fits`, fit === true, fit);
      await shot(p, `3-friends-${width}.png`);
      await p.evaluate(`document.querySelector('${row("following", userB)} .fr-row').click()`);
      check(`${width}: profile opens`, await waitFor(p, `document.querySelector('.fr-page h1')?.textContent.trim() === '${userB}'`));
      await sleep(400);
      const fit2 = await noSideScroll(p, ".fr-page");
      check(`${width}: profile fits`, fit2 === true, fit2);
      await shot(p, `4-profile-${width}.png`);
      await p.evaluate(`history.back()`);
      check(`${width}: Back → Friends`, await waitFor(p, `!!document.querySelector('[app-friends-page] .mw-friends-search')`));
    }
    const errors = pages.flatMap((p) => p.logs).filter((l) => l.startsWith("EXC") || (l.startsWith("error") && !/Failed to load resource|ERR_|net::|404|403|lyrics|sponsorblock|dislikes/i.test(l)));
    check("no page errors", !errors.length, errors.slice(0, 3).join(" | "));
  }
} catch (e) {
  check("run finished", false, e.stack || String(e));
} finally {
  browser.close();
}
const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);
