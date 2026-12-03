// Landing page APK button: a real Download link even before / without JavaScript, enriched by the release API.
// Run: python3 -m http.server 4299 -d landing  &  node --experimental-websocket test/landing-apk.mjs
import { launch, openPage, sleep } from "./cdp.mjs";
const URL_ = process.env.LANDING || "http://localhost:4299/";
let fails = 0;
const check = (n, ok, d = "") => { if (!ok) fails++; console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d ? "  — " + d : ""}`); };
const html = await (await fetch(URL_)).text();
check("static HTML (no JS) has a Download link, no 'Coming soon' state", /class="btn btn--pink btn--lg btn--block apk" href="\/download\/marrow.apk"/.test(html));
const browser = await launch(9491);
const BTN = `(() => { const a = document.querySelector('[data-apk]'); return { href: a.getAttribute('href'), soon: a.classList.contains('is-soon'), text: [...a.children].filter((c) => getComputedStyle(c).display !== 'none').map((c) => c.textContent.trim()).join(' '), meta: document.querySelector('[data-apk-ver]')?.textContent }; })()`;
for (const [name, block] of [["release API answers", []], ["release API unreachable", ["*api.github.com*"]]]) {
  const page = await openPage(browser.port, { width: 412, height: 915, mobile: true, block });
  await page.goto(URL_);
  let b; for (let i = 0; i < 20; i++) { await sleep(500); b = await page.evaluate(BTN); if (b.meta) break; }
  if (!block.length) check(`${name}: version shown under the button`, /\d+\.\d+\.\d+/.test(b.meta || ""), b.meta);
  console.log(page.logs.filter((l) => /error|EXC/i.test(l)).join("\n"));
  check(`${name}: button is a Download link`, b.href === "/download/marrow.apk" && !b.soon && /^Download/.test(b.text) && !/Coming soon/.test(b.text), JSON.stringify(b));
  page.close();
}
browser.close();
process.exit(fails ? 1 : 0);
