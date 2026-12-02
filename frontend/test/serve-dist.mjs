// Tiny static server for the PRODUCTION build (dist/frontend/browser) with the dev server's /__yt proxy
// (proxy.conf.mjs), so App mode works like on `ng serve` but with production code. SPA fallback = index.html.
// Run: node test/serve-dist.mjs [port=4361]   (build first: npx ng build)
import http from "node:http";
import { createReadStream, existsSync, statSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { forward } from "../proxy.conf.mjs";

const PORT = Number(process.argv[2] || process.env.PORT || 4361);
const ROOT = (process.env.DIST || new URL("../dist/frontend/browser/", import.meta.url).pathname).replace(/\/?$/, "/");
const TYPES = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css",
  ".json": "application/json", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp",
  ".svg": "image/svg+xml", ".ico": "image/x-icon", ".woff2": "font/woff2", ".woff": "font/woff", ".mp3": "audio/mpeg",
  ".mp4": "video/mp4", ".webm": "video/webm", ".txt": "text/plain",
};

http.createServer((req, res) => {
  if (req.url.startsWith("/__yt/")) return forward(req, res);
  const path = decodeURIComponent(req.url.split("?")[0]);
  let file = normalize(join(ROOT, path));
  if (!file.startsWith(ROOT) || !existsSync(file) || statSync(file).isDirectory()) file = join(ROOT, "index.html");
  res.writeHead(200, { "content-type": TYPES[extname(file)] || "application/octet-stream", "cache-control": "no-cache" });
  createReadStream(file).pipe(res);
}).listen(PORT, () => console.log(`serving ${ROOT} on http://localhost:${PORT}/`));
