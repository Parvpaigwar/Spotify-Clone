// Personal home per listener (2026-11-30), App mode in headless Chrome (nothing here plays audio):
//  - two throwaway accounts with different listening histories (playback events, likes, taste) get different
//    taste + seeds from GET me/taste and different home rows (Listen again, Because you played …, the genre-row
//    order, the rows merged into the graveyard);
//  - logging out / in on the same page switches the home at once (no reload), and the device engine switches to
//    that listener's own anonymous catalog id (localStorage marrowVisitorLS: one per account, never shared);
//  - taste changes are sent to the server as deltas for the logged-in account only;
//  - each song is on the page once.
// Needs the Angular dev server (APP, default :4292, started with MARROW_API_URL=$API) and Django (API, default :8011,
// on a COPY of the database). Run: APP=http://localhost:4292/ API=http://localhost:8011/api/v1 \
//   node --experimental-websocket test/personal-home.mjs
// The throwaway users (mwph_a_*, mwph_b_*) are printed at the end.
import { mkdirSync, writeFileSync } from "node:fs";
import { launch, openPage, sleep } from "./cdp.mjs";

const APP = process.env.APP || "http://localhost:4292/";
const API = (process.env.API || "http://localhost:8011/api/v1").replace(/\/$/, "");
const OUT = new URL("./out/personal-home/", import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });
const PASSWORD = "Bones-and-beats-42";

const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`);
};
const api = async (method, path, body, token) => {
  const res = await fetch(`${API}/${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Token ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return text ? JSON.parse(text) : null;
};

// ---------- two listeners with different histories ----------
const stamp = Date.now().toString(36);
const users = { a: `mwph_a_${stamp}`, b: `mwph_b_${stamp}` };
const signup = async (u) => api("POST", "auth/signup", { username: u, password: PASSWORD });
const A = await signup(users.a);
const B = await signup(users.b);
console.log(`throwaway users: ${users.a}, ${users.b}`);

const tr = (id, title, artist, dur = 240) => ({ videoId: id, title, artists: [{ name: artist, browseId: null }], durationS: dur, thumbnails: [] });
// fake 11-character ids: the "related" row falls back to the artist search when the catalog has no radio for them
const HISTORY = {
  a: [tr("phA00000001", "Tum Hi Ho", "Arijit Singh"), tr("phA00000002", "Channa Mereya", "Arijit Singh"), tr("phA00000003", "Kesariya", "Arijit Singh"), tr("phA00000004", "Raataan Lambiyan", "Jubin Nautiyal"), tr("phA00000005", "Apna Bana Le", "Arijit Singh")],
  b: [tr("phB00000001", "Lose Yourself", "Eminem"), tr("phB00000002", "God's Plan", "Drake"), tr("phB00000003", "HUMBLE.", "Kendrick Lamar"), tr("phB00000004", "Mockingbird", "Eminem"), tr("phB00000005", "Hotline Bling", "Drake")],
};
const play = (token, t, minutesAgo) =>
  api("POST", "events/playback", { track: t, startedAt: new Date(Date.now() - minutesAgo * 60000).toISOString(), listenedS: 200 }, token);
for (const [who, token] of [["a", A.token], ["b", B.token]]) {
  const list = HISTORY[who];
  let m = 600;
  for (let i = 0; i < 4; i++) for (let n = 0; n < 5 - i; n++) await play(token, list[i], m--); // list[0] most played (5×) … list[3] 2×
  await play(token, list[4], 1); // the latest play → "Because you played <it>"
  await api("POST", `library/liked/${list[1].videoId}`, { track: list[1] }, token);
}
await api("POST", "me/taste", { genres: { Bollywood: 8 } }, A.token);
await api("POST", "me/taste", { genres: { "Hip-Hop/Rap": 8, Dance: 5 } }, B.token);

const ta = await api("GET", "me/taste", undefined, A.token);
const tb = await api("GET", "me/taste", undefined, B.token);
check("server: A's taste is A's (Arijit Singh on top)", Object.entries(ta.taste.artists).sort((x, y) => y[1] - x[1])[0]?.[0] === "Arijit Singh", JSON.stringify(ta.taste.artists));
check("server: B's taste is B's (no Arijit)", !("Arijit Singh" in tb.taste.artists) && "Eminem" in tb.taste.artists, JSON.stringify(tb.taste.artists));
check("server: listen-again seeds differ", ta.seeds.listenAgain[0]?.title === "Tum Hi Ho" && tb.seeds.listenAgain[0]?.title === "Lose Yourself",
  `${ta.seeds.listenAgain.map((t) => t.title)} | ${tb.seeds.listenAgain.map((t) => t.title)}`);

// ---------- the page ----------
const browser = await launch(Number(process.env.CDP_PORT || 9431));
const page = await openPage(browser.port, { width: 1440, height: 900 });
const waitFor = async (expr, ms = 45000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await page.evaluate(expr).catch(() => null);
    if (v) return v;
    await sleep(300);
  }
  return null;
};
const app = `ng.getComponent(document.querySelector('app-root'))`;
/** What the home shows: personal row titles, online row titles (drawn), graveyard rows, duplicate song ids. */
const snapshot = () =>
  page.evaluate(`(() => {
    const app = ${app};
    const rows = app.onlineRows;
    const visible = (list) => list.filter((r) => !r.hidden()).map((r) => r.title);
    const ids = [...document.querySelectorAll('main .App__section-grid-item[data-song-id]')].map((e) => e.dataset.songId);
    const dup = ids.filter((id, i) => ids.indexOf(id) !== i);
    return {
      scope: app.onlineRows.taste.scope(),
      personal: visible(rows.tasteRows()),
      personalNotes: rows.tasteRows().filter((r) => !r.hidden()).map((r) => r.note),
      online: rows.rows().map((r) => r.title),
      grave: rows.rows().filter((r) => r.grave).map((r) => r.title),
      listenAgain: (rows.tasteRows().find((r) => r.title === 'Listen again')?.songs() || []).map((s) => s.name),
      domPersonal: [...document.querySelectorAll('#tasteRow h2')].map((h) => h.textContent.trim()),
      dup: [...new Set(dup)],
      visuals: ['div[app-cover-flow]', 'div[app-bone-chart]', 'section[app-graveyard]', 'section[app-time-dial]', 'div[app-song-cloud]']
        .filter((sel) => document.querySelector('main ' + sel)).length,
      graveStones: document.querySelectorAll('main section[app-graveyard] .hv-stone').length,
      cards: ids.length,
    };
  })()`);
const settled = (titleExpr) =>
  waitFor(`(() => { const r = ${app}.onlineRows; const t = r.tasteRows(); return t.length && !t.some((x) => x.hidden()) && r.rows().filter((x) => !x.hidden()).length >= 4 && (${titleExpr}); })()`);

await page.goto(APP);
await page.evaluate(`localStorage.clear(); localStorage.setItem('marrowModeLS', 'app'); localStorage.setItem('marrowTokenLS', ${JSON.stringify(A.token)}); localStorage.setItem('tasteLS', JSON.stringify({artists: {'Shared Device Artist': 50}, genres: {}}))`);
await page.goto(APP);
await settled(`t.some((x) => x.title.startsWith('Because you played'))`);
const homeA = await snapshot();
writeFileSync(`${OUT}a.png`, Buffer.from(await page.screenshot(), "base64"));
console.log("A:", JSON.stringify(homeA));
check("A: personal rows (Picked · Listen again · Because you played Apna Bana Le)",
  homeA.personal.includes("Listen again") && homeA.personal.includes("Because you played Apna Bana Le") && homeA.personal[0] === "Picked for your bones", homeA.personal.join(" | "));
check("A: Listen again = A's most played", homeA.listenAgain[0] === "Tum Hi Ho" && !homeA.listenAgain.some((n) => HISTORY.b.some((t) => t.title === n)), homeA.listenAgain.join(", "));
check("A: genre rows ranked by A's taste (Arijit Singh first, Bollywood not in the graveyard)", homeA.online[2] === "Arijit Singh" && !homeA.grave.some((t) => /Bollywood|Arijit/.test(t)), homeA.online.join(" | "));
check("A: the rows drawn as headings in #tasteRow", homeA.domPersonal.some((t) => t.includes("Listen again")), homeA.domPersonal.join(" | "));
check("A: each song once on the page", homeA.dup.length === 0 && homeA.cards > 20, `${homeA.cards} cards, dup ${homeA.dup.join(",")}`);
const visitorA = await page.evaluate(`JSON.parse(localStorage.getItem('marrowVisitorLS') || '{}')`);
check("A: the device's catalog id is kept for A's account", !!visitorA[`u${A.user.id}`]?.value, Object.keys(visitorA).join(","));
check("old shared tasteLS folded into the first listener, then removed",
  (await page.evaluate(`localStorage.getItem('tasteLS') === null && !!JSON.parse(localStorage.getItem('tasteLS:u${A.user.id}')).artists['Shared Device Artist']`)));

// taste deltas reach A's account only
await page.evaluate(`${app}.onlineRows.taste.recordTaste({ songSinger: 'Delta Tester' }, 'like')`);
await sleep(2500);
const ta2 = await api("GET", "me/taste", undefined, A.token);
const tb2 = await api("GET", "me/taste", undefined, B.token);
check("a like is sent to A's server taste as a delta", ta2.taste.artists["Delta Tester"] === 3 && !("Delta Tester" in tb2.taste.artists), JSON.stringify(ta2.taste.artists));

// ---------- switch to B on the same page (no reload) ----------
await page.evaluate(`${app}.account.logout()`);
await waitFor(`${app}.onlineRows.taste.scope() === 'guest'`, 10000);
await sleep(1500);
const guest = await snapshot();
console.log("guest:", JSON.stringify(guest));
check("logged out: guest home, none of A's personal rows", guest.scope === "guest" && !guest.personal.includes("Listen again") && !guest.personal.some((t) => t.includes("Apna Bana Le")), guest.personal.join(" | "));

await page.evaluate(`${app}.account.login(${JSON.stringify(users.b)}, ${JSON.stringify(PASSWORD)})`);
await settled(`t.some((x) => x.title === 'Because you played Hotline Bling')`);
const homeB = await snapshot();
writeFileSync(`${OUT}b.png`, Buffer.from(await page.screenshot(), "base64"));
console.log("B:", JSON.stringify(homeB));
check("B (after login, same page): own personal rows", homeB.scope === `u${B.user.id}` && homeB.personal.includes("Because you played Hotline Bling") && homeB.personal.includes("Listen again"), homeB.personal.join(" | "));
check("B: Listen again = B's most played", homeB.listenAgain[0] === "Lose Yourself" && !homeB.listenAgain.some((n) => HISTORY.a.some((t) => t.title === n)), homeB.listenAgain.join(", "));
check("B: Hip-Hop first among the genre rows, Bollywood not", homeB.online[2] === "Hip-Hop & Rap" && !["Bollywood hits", "Arijit Singh"].includes(homeB.online[2]), homeB.online.join(" | "));
check("A and B: different home rows", JSON.stringify([homeA.personal, homeA.online]) !== JSON.stringify([homeB.personal, homeB.online]));
check("A and B: different graveyard rows", JSON.stringify(homeA.grave) !== JSON.stringify(homeB.grave) && homeB.grave.length === 3, `${homeA.grave} | ${homeB.grave}`);
check("B: each song once on the page", homeB.dup.length === 0, homeB.dup.join(","));
check("A and B: the home visuals still get their songs (cover flow, bone chart, graveyard, time dial, song cloud)",
  homeA.visuals === 5 && homeB.visuals === 5 && homeB.graveStones >= 3, `A ${homeA.visuals}/5, B ${homeB.visuals}/5, B stones ${homeB.graveStones}`);
const visitors = await page.evaluate(`JSON.parse(localStorage.getItem('marrowVisitorLS') || '{}')`);
const va = visitors[`u${A.user.id}`]?.value, vb = visitors[`u${B.user.id}`]?.value;
check("device catalog ids: one per account, not shared", !!va && !!vb && va !== vb, Object.keys(visitors).join(","));
check("no streaming-service names on the home", !(await page.evaluate(`/youtube/i.test(document.querySelector('main')?.innerText || '')`)));

// back to A: A's home again (local copy + server)
await page.evaluate(`${app}.account.logout()`);
await waitFor(`${app}.onlineRows.taste.scope() === 'guest'`, 10000);
await page.evaluate(`${app}.account.login(${JSON.stringify(users.a)}, ${JSON.stringify(PASSWORD)})`);
await settled(`t.some((x) => x.title === 'Because you played Apna Bana Le')`);
const homeA2 = await snapshot();
check("back to A: A's rows again", homeA2.listenAgain[0] === "Tum Hi Ho" && homeA2.scope === `u${A.user.id}`, homeA2.personal.join(" | "));
const visitors2 = await page.evaluate(`JSON.parse(localStorage.getItem('marrowVisitorLS') || '{}')`);
check("A keeps the same catalog id after switching back", visitors2[`u${A.user.id}`]?.value === va);

console.log(page.logs.filter((l) => /Couldn't load/.test(l)).slice(0, 10).join("\n"));
const errors = page.logs.filter((l) => l.startsWith("EXC"));
check("no uncaught errors", errors.length === 0, errors.slice(0, 3).join(" | "));
browser.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed. Users: ${users.a}, ${users.b}`);
process.exit(failed.length ? 1 : 0);
