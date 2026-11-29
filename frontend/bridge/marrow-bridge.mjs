#!/usr/bin/env node
// Marrow bridge: lets the LIVE website's App mode (admins testing both modes) fetch YouTube Music from THIS computer,
// exactly like the phone app does from the phone. A website can't start programs on your computer, so you run this
// once: `cd frontend && npm run bridge` (Node 20+, no packages). Research rule: YouTube is never called from
// Marrow's server; with the bridge every request leaves from your own IP.
//
// It is the dev server's proxy (proxy.conf.mjs: /__yt/music, /__yt/www, /__yt/gv/<host>, IPv4, Range, redirects
// kept on the proxy) as a tiny HTTP server on 127.0.0.1 only, plus what a public https page needs to talk to it:
//  - CORS for Marrow's own sites only (MARROW_BRIDGE_ORIGINS to change), and Chrome's Private/Local Network Access
//    preflight (Access-Control-Allow-Private-Network); Chrome may ask once to allow "local network access".
//  - GET /__yt/ping → "marrow-bridge" (health check).
import http from 'node:http';
import { forward } from '../proxy.conf.mjs';

const PORT = Number(process.env.MARROW_BRIDGE_PORT || 47171);
const HOST = '127.0.0.1'; // never reachable from other machines
const ORIGINS = (process.env.MARROW_BRIDGE_ORIGINS || 'https://marrow.fly.dev,https://marrow-web.fly.dev,https://parvspotify.netlify.app')
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean);
const LOCAL_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

const allowed = (origin) => !!origin && (ORIGINS.includes(origin) || LOCAL_ORIGIN.test(origin));

const cors = (req) => {
  const origin = req.headers.origin;
  if (!allowed(origin)) return {};
  return {
    'access-control-allow-origin': origin,
    vary: 'Origin',
    'access-control-allow-credentials': 'false',
    'access-control-expose-headers': 'content-length, content-range, accept-ranges, content-type',
  };
};

const server = http.createServer((req, res) => {
  const extra = cors(req);
  // A page from another site may not use the bridge (it only answers Marrow's own sites)
  if (req.headers.origin && !allowed(req.headers.origin)) {
    res.writeHead(403, { 'content-type': 'text/plain' }).end('marrow-bridge: origin not allowed');
    return;
  }
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      ...extra,
      'access-control-allow-methods': 'GET, POST, HEAD, OPTIONS',
      'access-control-allow-headers': req.headers['access-control-request-headers'] || '*',
      'access-control-allow-private-network': 'true',
      'access-control-max-age': '600',
    }).end();
    return;
  }
  if (req.url === '/__yt/ping') {
    res.writeHead(200, { ...extra, 'content-type': 'text/plain' }).end('marrow-bridge');
    return;
  }
  if (!req.url.startsWith('/__yt/')) {
    res.writeHead(404, { ...extra, 'content-type': 'text/plain' }).end('marrow-bridge: only /__yt/… is served');
    return;
  }
  // Add the CORS headers to whatever the proxy answers (also errors)
  const writeHead = res.writeHead.bind(res);
  res.writeHead = (status, headers = {}) => writeHead(status, { ...headers, ...extra });
  forward(req, res);
});

server.listen(PORT, HOST, () => {
  console.log(`Marrow bridge on http://${HOST}:${PORT}  (YouTube Music from this computer for App mode)`);
  console.log(`Allowed sites: ${ORIGINS.join(', ')} + localhost. Leave this window open while testing; Ctrl+C stops it.`);
});
server.on('error', (e) => {
  console.error(e.code === 'EADDRINUSE' ? `Port ${PORT} is busy: is the bridge already running?` : e.message);
  process.exit(1);
});
