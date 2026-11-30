// Repeat (off → all → one) + Spotify-style Previous / Next through the session (SessionHistoryService).
// Run: node --experimental-websocket test/repeat-previous.mjs   (App mode: device engine, no video API key used)
import { launch, openPage, sleep } from "./cdp.mjs";
const APP = process.env.APP || "http://localhost:4280/";
const browser = await launch(Number(process.env.CDP_PORT || 9451));
const page = await openPage(browser.port, { width: 1440, height: 900 });
let fails = 0;
const check = (n, ok, d = "") => { if (!ok) fails++; console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d ? "  — " + d : ""}`); };
const waitFor = async (expr, ms = 45000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await page.evaluate(expr).catch(() => null); if (v) return v; await sleep(150); } return null; };
const NOW = `(() => { const h = JSON.parse(localStorage.getItem('playSongDataLS') || '[]'); const a = document.getElementById('audioPlayer'); return { id: String(h[h.length - 1]), t: a.currentTime, playing: !a.paused }; })()`;
const playingId = (id) => waitFor(`(() => { const s = ${NOW}; return s.id === ${JSON.stringify(id)} && s.playing && s.t > 0.2 && s; })()`);
const playingNot = (id) => waitFor(`(() => { const s = ${NOW}; return s.id !== ${JSON.stringify(id)} && s.playing && s.t > 0.2 && s; })()`);
const click = (sel) => page.evaluate(`document.querySelector(${JSON.stringify(sel)}).click()`);
const REPEAT = `(() => { const b = document.querySelector('#playingBar .repeatButton'); return { r: b.dataset.repeat, label: b.getAttribute('aria-label'), on: b.classList.contains('is-on'), badge: !!b.querySelector('.repeatOne') }; })()`;

await page.goto(APP); await sleep(1200);
await page.evaluate(`localStorage.clear(); localStorage.setItem('marrowModeLS', 'app')`);
await page.goto(APP);
await waitFor(`document.querySelectorAll('#onlineRows .App__section-grid-item[data-song-id]').length > 6`);
const cards = await page.evaluate(`[...new Set([...document.querySelectorAll('#onlineRows .App__section-grid-item[data-song-id]')].map(e => e.dataset.songId))].filter(id => id.startsWith('yt:')).slice(0, 4)`);
const playCard = (id) => page.evaluate(`document.querySelector('#onlineRows .App__section-grid-item[data-song-id="${id}"]').click()`);

// ---- Repeat states (the account's saved preference may start anywhere: bring it to "off" first)
await sleep(1500);
for (let i = 0; i < 3 && (await page.evaluate(REPEAT)).r !== "off"; i++) { await click('#playingBar .repeatButton'); await sleep(150); }
const states = [await page.evaluate(REPEAT)];
for (let i = 0; i < 3; i++) { await click('#playingBar .repeatButton'); await sleep(150); states.push(await page.evaluate(REPEAT)); }
check("repeat cycles off → all → one → off", states.map((s) => s.r).join(",") === "off,all,one,off", states.map((s) => s.r).join(" → "));
check("labels say Repeat off / all / one", states.slice(0, 3).map((s) => s.label).join("|") === "Repeat off|Repeat all|Repeat one");
check("off grey, all lit, one lit + '1' badge", !states[0].on && states[1].on && !states[1].badge && states[2].on && states[2].badge);

// ---- Repeat one really replays
for (let i = 0; i < 3 && (await page.evaluate(REPEAT)).r !== "one"; i++) { await click('#playingBar .repeatButton'); await sleep(150); }
await playCard(cards[0]);
const a = await playingId(cards[0]);
check("song plays", !!a, JSON.stringify(a));
await page.evaluate(`(() => { const x = document.getElementById('audioPlayer'); x.currentTime = x.duration - 2; })()`);
await sleep(3500);
const again = await waitFor(`(() => { const s = ${NOW}; return s.id === ${JSON.stringify(cards[0])} && s.playing && s.t > 0.2 && s.t < 6 && s; })()`, 15000);
check("repeat one: the same song starts again from the top", !!again, JSON.stringify(again || (await page.evaluate(NOW))));
await click('#playingBar .forwardButton');
const afterNext = await playingNot(cards[0]);
check("Next on repeat one → next song, repeat drops to all", !!afterNext && (await page.evaluate(REPEAT)).r === "all", JSON.stringify(await page.evaluate(REPEAT)));
for (let i = 0; i < 3 && (await page.evaluate(REPEAT)).r !== "off"; i++) { await click('#playingBar .repeatButton'); await sleep(150); }

// ---- Previous through the session: A B C D, Back ×3 → C B A, Next → B
for (const id of cards) { await playCard(id); await playingId(id); }
const back = async () => { await click('#playingBar .backwardButton'); };
const seen = [];
let cur = cards[3];
for (let i = 0; i < 3; i++) {
  await back();
  const s = await playingNot(cur);
  seen.push(s && s.id);
  cur = s && s.id;
}
check("Previous ×3 walks back D → C → B → A (no ping-pong)", seen.join(",") === [cards[2], cards[1], cards[0]].join(","), seen.join(" → "));
await click('#playingBar .forwardButton');
const fwd = await playingNot(cards[0]);
check("Next after going back → B again (forward through the session)", fwd && fwd.id === cards[1], fwd && fwd.id);
// > 3 s in: Previous restarts the same song
await page.evaluate(`document.getElementById('audioPlayer').currentTime = 10`);
await waitFor(`document.getElementById('audioPlayer').currentTime > 10`, 10000);
await back(); await sleep(600);
const restart = await page.evaluate(NOW);
check("Previous after 3 s restarts the current song", restart.id === cards[1] && restart.t < 3, JSON.stringify(restart));
// survives a reload
const snap = await page.evaluate(`JSON.parse(localStorage.getItem('marrowSessionLS:local') || 'null')`);
await page.goto(APP); await sleep(3000);
const snap2 = await page.evaluate(`JSON.parse(localStorage.getItem('marrowSessionLS:local') || 'null')`);
check("session list + position survive a reload", !!snap && JSON.stringify(snap) === JSON.stringify(snap2) && snap.list.slice(-4).join() === cards.join(), JSON.stringify(snap2 && { tail: snap2.list.slice(-4), cursor: snap2.cursor, len: snap2.list.length }));
const errs = page.logs.filter((l) => /^(error|EXC)/.test(l));
check("no errors", !errs.length, errs.slice(0, 2).map((e) => e.slice(0, 150)).join(" | "));
browser.close();
process.exit(fails ? 1 : 0);
