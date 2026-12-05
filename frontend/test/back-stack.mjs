// Back stack (core/nav-stack.service.ts): browser Back / Forward walk through what was opened, top first.
// Desktop: pages (Profile → Browse → Friends) + the song page + the equalizer-bars menu + search results.
// MOBILE=1: the Library drawer, pages, the Now Playing sheet, a page opened from the drawer.
// Also: the in-app ‹ › / Back buttons use the same stack, a reload on a deep entry falls back to Home, and music
// keeps playing through every step. App mode only (plays Marrow's own song 1, no video API quota).
// Run: APP=http://localhost:4290/ node --experimental-websocket test/back-stack.mjs   (MOBILE=1 for the phone)
import { launch, openPage, sleep } from "./cdp.mjs";

const APP = process.env.APP || "http://localhost:4280/";
const MOBILE = process.env.MOBILE === "1";
const BLOCK = ["*googleapis.com/youtube*", "*itunes.apple.com*"];
const INIT = `try { localStorage.setItem('marrowModeLS', 'app'); } catch {}`;

const b = await launch(Number(process.env.CDP_PORT) || (MOBILE ? 9412 : 9411));
const p = await openPage(b.port, MOBILE ? { width: 400, height: 850, mobile: true, block: BLOCK, init: INIT } : { width: 1440, height: 900, block: BLOCK, init: INIT });
let pass = 0, fail = 0;
const check = (name, ok, extra = "") => { ok ? pass++ : fail++; console.log(`${ok ? "PASS" : "FAIL"} ${name}${extra ? "  " + extra : ""}`); };

const STATE = `JSON.stringify({
  view: document.querySelector('.ytm-view')?.getAttribute('data-view') || 'home',
  stack: window.__marrowNav?.kinds() || null,
  hist: history.state?.marrowNav?.d ?? null,
  songPage: document.querySelector('#playingBar .music')?.getAttribute('aria-pressed') === 'true',
  sheet: !!document.querySelector('#youtubeBox.is-expanded'),
  drawer: !!document.querySelector('.App__nav-bar.is-drawer-open'),
  menu: !!document.querySelector('.App__now-menu'),
  results: !document.querySelector('#searchResults')?.hidden,
  query: document.querySelector('#searchInput')?.value || '',
  playing: !document.querySelector('#audioPlayer')?.paused,
})`;
const state = async () => JSON.parse(await p.evaluate(STATE));
const js = (code) => p.evaluate(`(() => { ${code} })()`);
const click = (sel) => js(`const el = document.querySelector(${JSON.stringify(sel)}); if (!el) throw new Error('no ${sel}'); el.click();`);
const back = async () => { await js("history.back()"); await sleep(700); };
const fwd = async () => { await js("history.forward()"); await sleep(700); };
const step = async (name, action, expect) => {
  if (action) await action();
  await sleep(700);
  const s = await state();
  const bad = Object.entries(expect).filter(([k, v]) => JSON.stringify(s[k]) !== JSON.stringify(v));
  check(name, !bad.length, bad.length ? `want ${JSON.stringify(Object.fromEntries(bad))} got ${JSON.stringify(s)}` : `view=${s.view} stack=[${s.stack}]`);
  return s;
};

await p.goto(APP);
await sleep(4000);
await step("load: Home, empty stack", null, { view: "home", stack: [], hist: 0 });

// Start the music: navigation must never pause it
await click(".pauseButton");
await sleep(2500);
const playingAtStart = (await state()).playing;
check("music playing before navigating", playingAtStart);

if (!MOBILE) {
  await step("open Profile", () => click("#profileButton"), { view: "profile", stack: ["view"], hist: 1 });
  await step("open Browse", () => click("#searchNavButton"), { view: "browse", stack: ["view", "view"], hist: 2 });
  await step("open Friends", () => click("#friendsButton"), { view: "friends", stack: ["view", "view", "view"], hist: 3 });
  await step("open the song page", () => click("#playingBar .music"), { songPage: true, stack: ["view", "view", "view", "song-page"], hist: 4 });
  await step("open the equalizer menu", () => click(".App__now-menu-toggle"), { menu: true, stack: ["view", "view", "view", "song-page", "menu"], hist: 5 });
  await step("Back: menu closes first", back, { menu: false, songPage: true, view: "friends", hist: 4 });
  await step("Back: song page closes", back, { songPage: false, view: "friends", hist: 3 });
  await step("Back: Browse", back, { view: "browse", hist: 2 });
  await step("Back: Profile", back, { view: "profile", hist: 1 });
  await step("Back: Home", back, { view: "home", stack: [], hist: 0 });
  await step("Forward: Profile again", fwd, { view: "profile", stack: ["view"], hist: 1 });
  await step("Forward: Browse again", fwd, { view: "browse", stack: ["view", "view"], hist: 2 });
  await step("top bar ‹ = Back", () => click(".App__song-navigation-prev"), { view: "profile", hist: 1 });
  await step("top bar › = Forward", () => click(".App__song-navigation-next"), { view: "browse", hist: 2 });
  await step("page Back button", () => click(".ytm-back"), { view: "profile", hist: 1 });
  await step("song page opened and closed by itself (player bar again)", async () => { await click("#playingBar .music"); await sleep(500); await click("#playingBar .music"); }, { songPage: false, stack: ["view"], hist: 1 });
  await step("Home button unwinds every page", () => click("#homebutton"), { view: "home", stack: [], hist: 0 });
  // search results are an entry too
  await step("search: results show", () => js("const i = document.querySelector('#searchInput'); i.value = 'arijit'; i.closest('form').requestSubmit();"), { results: true, stack: ["search"], hist: 1 });
  await step("open Profile over the results", () => click("#profileButton"), { view: "profile", stack: ["search", "view"], hist: 2 });
  await step("Back: the results again", back, { view: "home", results: true, hist: 1 });
  await step("Back: results gone, box empty", back, { results: false, query: "", stack: [], hist: 0 });
} else {
  await step("open the Library drawer", () => click(".m-lib-chip"), { drawer: true, stack: ["drawer"], hist: 1 });
  await step("Back: drawer closes", back, { drawer: false, stack: [], hist: 0 });
  await step("open Profile", () => click("#profileButton"), { view: "profile", stack: ["view"], hist: 1 });
  await step("open Browse", () => click("#searchNavButton"), { view: "browse", stack: ["view", "view"], hist: 2 });
  await step("open the Now Playing sheet", () => click("#playingBar .music"), { sheet: true, stack: ["view", "view", "sheet"], hist: 3 });
  await step("Back: sheet collapses (music on)", back, { sheet: false, view: "browse", hist: 2, playing: true });
  await step("Back: Profile", back, { view: "profile", hist: 1 });
  await step("Back: Home", back, { view: "home", stack: [], hist: 0 });
  // a page opened from the drawer: the drawer closes by itself, Back goes straight Home
  await step("drawer → Your Library page", async () => { await click(".m-lib-chip"); await sleep(500); await click(".App__nav-bar .lib-open-page"); }, { drawer: false, view: "library" });
  await step("Back: Home (not the drawer again)", back, { view: "home", drawer: false, stack: [], hist: 0 });
  await step("sheet closed by its own button", async () => { await click("#playingBar .music"); await sleep(500); await click("#youtubeClose"); }, { sheet: false, stack: [], hist: 0 });
}

check("music still playing after all of it", (await state()).playing === playingAtStart);

// Reload on a deep entry: no crash, Home, Back is harmless
await click("#profileButton"); await sleep(500); await click("#searchNavButton"); await sleep(500);
await p.goto(APP);
await sleep(4000);
await step("reload on a deep entry: Home, empty stack", null, { view: "home", stack: [], hist: 0 });
await back();
await step("Back after reload: still fine", null, { view: "home", stack: [] });

const exc = p.logs.filter((l) => l.startsWith("EXC"));
check("no exceptions", !exc.length, exc.slice(0, 3).join(" | "));
console.log(`\n${pass} passed, ${fail} failed (${MOBILE ? "phone" : "desktop"})`);
p.close(); b.close();
process.exit(fail ? 1 : 0);
