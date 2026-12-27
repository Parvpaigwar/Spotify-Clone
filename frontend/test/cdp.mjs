// Minimal Chrome DevTools Protocol helper (Node built-in WebSocket, run with --experimental-websocket).
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function launch(port = 9333) {
  const dir = mkdtempSync(join(process.env.SCRATCH || tmpdir(), "chrome-"));
  const proc = spawn(CHROME, [
    "--headless=new", `--remote-debugging-port=${port}`, `--user-data-dir=${dir}`,
    "--no-first-run", "--no-default-browser-check", "--autoplay-policy=no-user-gesture-required",
    "--mute-audio", "--hide-scrollbars", "--force-device-scale-factor=1",
    // FAKE_AUDIO=1: a timer-driven fake output instead of the Mac's audio device (seen 2026-12-27: with the Mac's
    // audio output stuck, every song's clock stood still at 0:00 and MediaSource songs failed with error 3)
    ...(process.env.FAKE_AUDIO === "1" ? ["--disable-audio-output"] : []),
    "about:blank",
  ], { stdio: "ignore" });
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch(`http://127.0.0.1:${port}/json/version`); if (r.ok) break; } catch {}
    await sleep(200);
  }
  return { port, close: () => proc.kill() };
}

export async function openPage(port, { width = 1440, height = 900, mobile = false, block = [], init = "" } = {}) {
  const t = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: "PUT" })).json();
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  let id = 0; const pending = new Map(); const handlers = [];
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id && pending.has(msg.id)) { const { res, rej } = pending.get(msg.id); pending.delete(msg.id); msg.error ? rej(new Error(JSON.stringify(msg.error))) : res(msg.result); }
    else if (msg.method) handlers.forEach((h) => h(msg));
  };
  const send = (method, params = {}) => new Promise((res, rej) => { const i = ++id; pending.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params })); });
  const logs = [];
  handlers.push((m) => {
    if (m.method === "Runtime.consoleAPICalled") logs.push(`${m.params.type}: ${m.params.args.map((a) => a.value ?? a.description ?? "").join(" ")}`);
    if (m.method === "Runtime.exceptionThrown") logs.push(`EXC: ${m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text}`);
  });
  await send("Page.enable"); await send("Runtime.enable"); await send("Network.enable");
  if (block.length) await send("Network.setBlockedURLs", { urls: block });
  await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile });
  if (mobile) await send("Emulation.setTouchEmulationEnabled", { enabled: true });
  if (init) await send("Page.addScriptToEvaluateOnNewDocument", { source: init });
  const evaluate = async (expr) => {
    const r = await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };
  const goto = async (url) => { await send("Page.navigate", { url }); await new Promise((r) => { const h = (m) => { if (m.method === "Page.loadEventFired") { handlers.splice(handlers.indexOf(h), 1); r(); } }; handlers.push(h); }); };
  const screenshot = async () => (await send("Page.captureScreenshot", { format: "png" })).data;
  const click = async (x, y) => { for (const type of ["mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 }); };
  return { send, evaluate, goto, screenshot, click, logs, close: () => ws.close(), on: (h) => handlers.push(h) };
}

// Deterministic page: seeded Math.random, fixed localStorage-free start.
export const SEED_SCRIPT = `(() => { let s = 12345; Math.random = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648); })();`;

// Normalised DOM of the page (framework attributes/comments/wrappers removed) for comparison.
export const DOM_SNAPSHOT = `(() => {
  const clone = document.body.cloneNode(true);
  clone.querySelectorAll('script, template, iframe').forEach((n) => n.remove());
  const walk = (n) => {
    for (const c of [...n.childNodes]) {
      if (c.nodeType === 8) { c.remove(); continue; }
      if (c.nodeType === 3) { if (!c.textContent.trim()) c.remove(); else c.textContent = c.textContent.replace(/\\s+/g, ' ').trim(); continue; }
      if (c.nodeType !== 1) continue;
      for (const a of [...c.attributes]) if (/^(_ng|ng-|data-beasties|app-)/.test(a.name)) c.removeAttribute(a.name);
      const attrs = [...c.attributes].map((a) => [a.name, a.value]).sort((x, y) => x[0].localeCompare(y[0]));
      attrs.forEach(([n]) => c.removeAttribute(n)); attrs.forEach(([n, v]) => c.setAttribute(n, v));
      walk(c);
      if (/^(APP-ROOT|ION-APP)$/.test(c.tagName)) c.replaceWith(...c.childNodes);
    }
  };
  walk(clone);
  for (const a of [...clone.attributes]) if (/^(_ng|ng-)/.test(a.name)) clone.removeAttribute(a.name);
  clone.classList.remove('md', 'ios', 'plt-desktop', 'plt-mobile', 'plt-mobileweb', 'plt-tablet', 'plt-android', 'plt-iphone', 'hydrated');
  if (!clone.className) clone.removeAttribute('class');
  return clone.outerHTML.replace(/></g, '>\\n<');
})()`;

// Pixel diff of two base64 PNGs, computed inside the page with a canvas.
export const pixelDiff = (page, a, b) => page.evaluate(`(async () => {
  const load = (d) => new Promise((r) => { const i = new Image(); i.onload = () => r(i); i.src = 'data:image/png;base64,' + d; });
  const [A, B] = await Promise.all([load(${JSON.stringify(a)}), load(${JSON.stringify(b)})]);
  const w = Math.min(A.width, B.width), h = Math.min(A.height, B.height);
  const ctx = (img) => { const c = document.createElement('canvas'); c.width = w; c.height = h; const x = c.getContext('2d'); x.drawImage(img, 0, 0); return x.getImageData(0, 0, w, h).data; };
  const da = ctx(A), db = ctx(B); let diff = 0; let box = [w, h, 0, 0];
  for (let i = 0; i < da.length; i += 4) {
    if (Math.abs(da[i]-db[i]) + Math.abs(da[i+1]-db[i+1]) + Math.abs(da[i+2]-db[i+2]) > 24) {
      diff++; const p = i / 4, x = p % w, y = (p / w) | 0;
      box = [Math.min(box[0], x), Math.min(box[1], y), Math.max(box[2], x), Math.max(box[3], y)];
    }
  }
  return { size: [A.width, A.height, B.width, B.height], diffPixels: diff, ratio: diff / (w * h), box };
})()`);
