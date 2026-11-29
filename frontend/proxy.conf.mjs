// Dev-server proxy for the on-device YouTube Music engine (src/app/core/device) when the app runs in a browser:
// browsers can't call YouTube directly (CORS), the native app uses CapacitorHttp instead.
//   /__yt/music/...        -> https://music.youtube.com/...
//   /__yt/www/...          -> https://www.youtube.com/...
//   /__yt/gv/<host>/...    -> https://<host>/...   (<host> must be *.googlevideo.com; Range passes through)
// Everything leaves over IPv4: googlevideo URLs are bound to the IP *and address family* of the /player request,
// so the player call and the audio bytes must take the same path. Redirects to googlevideo are rewritten back into
// /__yt/gv/ so the <audio> element stays on the proxy. Handled in Vite's `bypass` hook (dynamic target, streaming).
import https from 'node:https';

const agent = new https.Agent({ family: 4, keepAlive: true, maxSockets: 32 });
const SITES = { music: 'music.youtube.com', www: 'www.youtube.com' };
const GV = /^[a-z0-9.-]+\.googlevideo\.com$/i;
const DROP_REQ = new Set(['host', 'origin', 'referer', 'cookie', 'connection', 'x-yt-user-agent', 'accept-encoding']);
const DROP_RES = new Set(['set-cookie', 'strict-transport-security', 'alt-svc', 'content-security-policy', 'report-to', 'nel']);

/** /__yt/<site>/<path> -> { host, path } or null */
function target(url) {
  const m = /^\/__yt\/(music|www|gv)(\/.*)?$/.exec(url);
  if (!m) return null;
  const rest = m[2] || '/';
  if (m[1] !== 'gv') return { host: SITES[m[1]], path: rest };
  const g = /^\/([^/?#]+)(.*)$/.exec(rest);
  if (!g || !GV.test(g[1])) return null;
  return { host: g[1], path: g[2] || '/' };
}

/** https://<youtube or googlevideo host>/... -> /__yt/... (so redirects stay on the proxy) */
function toProxy(location) {
  const m = /^https:\/\/([^/]+)(\/.*)?$/.exec(location || '');
  if (!m) return location;
  const [, host, rest = '/'] = m;
  if (host === SITES.music) return `/__yt/music${rest}`;
  if (host === SITES.www) return `/__yt/www${rest}`;
  if (GV.test(host)) return `/__yt/gv/${host}${rest}`;
  return location;
}

export function forward(req, res) {
  return new Promise((resolve) => {
    const t = target(req.url);
    if (!t) {
      res.writeHead(400, { 'Content-Type': 'text/plain' }).end('bad /__yt target');
      return resolve(req.url);
    }
    const headers = {};
    for (const [k, v] of Object.entries(req.headers)) {
      if (!DROP_REQ.has(k) && !k.startsWith('sec-fetch-') && !k.startsWith('sec-ch-')) headers[k] = v;
    }
    headers['host'] = t.host;
    if (req.headers['x-yt-user-agent']) headers['user-agent'] = req.headers['x-yt-user-agent'];
    if (t.host === SITES.music) Object.assign(headers, { origin: 'https://music.youtube.com', referer: 'https://music.youtube.com/' });
    else if (t.host === SITES.www) Object.assign(headers, { origin: 'https://www.youtube.com', referer: 'https://www.youtube.com/' });
    if (req.method === 'GET' || req.method === 'HEAD') delete headers['origin'];

    const up = https.request({ host: t.host, path: t.path, method: req.method, headers, agent }, (upRes) => {
      const out = {};
      for (const [k, v] of Object.entries(upRes.headers)) if (!DROP_RES.has(k)) out[k] = v;
      if (out['location']) out['location'] = toProxy(out['location']);
      res.writeHead(upRes.statusCode || 502, out);
      upRes.pipe(res);
      upRes.on('end', () => resolve(req.url));
      upRes.on('error', () => resolve(false));
    });
    up.on('error', (err) => {
      if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'text/plain' }).end(`proxy error: ${err.code || err.message}`);
      else res.destroy();
      resolve(res.writableEnded ? req.url : false);
    });
    res.on('close', () => {
      if (!res.writableEnded) {
        up.destroy(); // the <audio> element dropped this Range request
        resolve(false);
      }
    });
    req.pipe(up);
  });
}

export default {
  '/__yt/': {
    target: 'https://music.youtube.com', // unused: bypass answers every request itself
    changeOrigin: true,
    secure: true,
    bypass: (req, res) => (res ? forward(req, res) : undefined),
  },
};
