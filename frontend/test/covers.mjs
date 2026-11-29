// Broken / missing covers fall back to the skeleton record (core/image-fallback.ts). Run: node --experimental-websocket test/covers.mjs
import { launch, openPage, sleep } from "./cdp.mjs";
const APP = process.env.APP || "http://localhost:4280/";
const browser = await launch(9441);
const page = await openPage(browser.port, { width: 1440, height: 900 });
await page.goto(APP);
await sleep(3000);
const r = await page.evaluate(`(async () => {
  const add = (src) => { const i = document.createElement('img'); if (src !== null) i.src = src; document.body.append(i); return i; };
  const broken = add('https://yt3.googleusercontent.com/this-cover-does-not-exist=w544-h544-l90-rj');
  const empty = add('');
  const ok = add('https://yt3.googleusercontent.com/1S-Dr37fUSiG48gmjhPB2peM_IwNibAypeO9d6Q1elc46ulh8dUip-VGVIx7K6gWVr1m3AqzxpB-JN8=w544-h544-l90-rj');
  await new Promise((res) => setTimeout(res, 6000));
  const state = (i) => ({ fallback: i.classList.contains('is-cover-fallback'), retried: !!i.dataset.coverRetried, src: i.src.slice(-40), w: i.naturalWidth });
  return { broken: state(broken), empty: state(empty), ok: state(ok) };
})()`);
const checks = [
  ["failing cover → retried once, then skeleton cover", r.broken.fallback && r.broken.retried && r.broken.w > 0],
  ["working cover untouched", !r.ok.fallback && r.ok.w > 0],
];
for (const [n, ok] of checks) console.log(`${ok ? "PASS" : "FAIL"}  ${n}`);
console.log(JSON.stringify(r));
await browser.close();
process.exit(checks.every((c) => c[1]) ? 0 : 1);
