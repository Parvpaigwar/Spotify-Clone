// Offline downloads, the phone's fetch path without a phone: playback/downloads/download-fetch.ts with a mocked
// CapacitorHttp (binary bodies come back base64 like on Android, Content-Range header, 403 for an expired link).
// Run: node test/downloads-native.mjs
import { join } from 'node:path';
import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';

const ROOT = new URL('..', import.meta.url).pathname;
const OUT = join(process.env.SCRATCH || tmpdir(), 'marrow-dl-native');
mkdirSync(OUT, { recursive: true });
const { build } = await import(join(ROOT, 'node_modules', 'esbuild', 'lib', 'main.js'));
await build({
  entryPoints: [join(ROOT, 'src/app/playback/downloads/download-fetch.ts')],
  bundle: true, platform: 'node', format: 'esm', target: 'node20', outfile: join(OUT, 'fetch.mjs'), logLevel: 'error',
});
const F = await import(join(OUT, 'fetch.mjs') + `?t=${Date.now()}`);

let pass = 0, fail = 0;
const check = (name, ok, extra = '') => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`); };

// a fake 2.5 MB "song"
const SIZE = Math.floor(2.5 * 1024 * 1024) + 123;
const file = new Uint8Array(SIZE);
for (let i = 0; i < SIZE; i++) file[i] = (i * 31 + 7) & 255;

/** CapacitorHttp.request mock: honours Range, answers base64 (Android) or an ArrayBuffer, can refuse. */
const mockHttp = ({ refuseFirst = 0, ignoreRange = false, noTotal = false, asBuffer = false } = {}) => {
  const calls = [];
  return {
    calls,
    async request(opts) {
      calls.push(opts);
      if (calls.length <= refuseFirst) return { status: 403, headers: {}, data: '' };
      const m = /bytes=(\d+)-(\d+)/.exec(opts.headers?.Range || '');
      if (!m || ignoreRange) {
        return { status: 200, headers: { 'Content-Length': String(SIZE) }, data: asBuffer ? file.buffer.slice(0) : Buffer.from(file).toString('base64') };
      }
      const from = Number(m[1]);
      const to = Math.min(SIZE - 1, Number(m[2]));
      if (from >= SIZE) return { status: 416, headers: {}, data: '' };
      const part = file.slice(from, to + 1);
      return {
        status: 206,
        headers: { 'Content-Range': `bytes ${from}-${to}/${noTotal ? '*' : SIZE}` },
        data: asBuffer ? part.buffer : Buffer.from(part).toString('base64'),
      };
    },
  };
};
const same = (parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
  let o = 0;
  for (const p of parts) out.set(new Uint8Array(p), o), (o += p.byteLength);
  return out.length === SIZE && out.every((v, i) => v === file[i]);
};
const signal = new AbortController().signal;

// 1. base64 → bytes
const b = await F.fromBase64(Buffer.from([0, 1, 2, 250, 255]).toString('base64'));
check('base64 bodies decode to the exact bytes', [...new Uint8Array(b)].join() === '0,1,2,250,255');

// 2. ranged download, total from Content-Range, 1 MB ranges
{
  const http = mockHttp();
  const parts = [];
  const progress = [];
  const total = await F.downloadRanges('https://rr1.googlevideo.com/videoplayback?x', parts, 0, signal, (r, t) => progress.push([r, t]), F.nativeRange(http));
  check('native: whole file in 1 MB ranges, bytes identical', total === SIZE && same(parts), `${http.calls.length} requests`);
  check('native: every request is a Range request with timeouts', http.calls.every((c) => /^bytes=\d+-\d+$/.test(c.headers.Range) && c.responseType === 'arraybuffer' && c.connectTimeout && c.readTimeout));
  check('native: ranges are ≤ 1 MB', http.calls.every((c) => { const [a, z] = c.headers.Range.slice(6).split('-').map(Number); return z - a + 1 <= F.CHUNK; }));
  check('progress reaches 100%', progress.at(-1)?.[0] === SIZE && progress.at(-1)?.[1] === SIZE);
}

// 3. size known up front (contentLength from the player answer) + ArrayBuffer bodies (iOS style)
{
  const http = mockHttp({ asBuffer: true });
  const parts = [];
  const total = await F.downloadRanges('https://x.googlevideo.com/v', parts, SIZE, signal, () => {}, F.nativeRange(http));
  check('native: known size + ArrayBuffer bodies', total === SIZE && same(parts), `${http.calls.length} requests`);
}

// 4. a refused link → DownloadHttpError(403); the parts fetched so far are kept for the retry with a fresh link
{
  const http = mockHttp();
  const parts = [];
  let calls = 0;
  const flaky = (url, a, z, s) => (++calls === 3 ? Promise.resolve({ status: 403 }).then(() => { throw new F.DownloadHttpError(403, 'refused'); }) : F.nativeRange(http)(url, a, z, s));
  let err = null;
  try { await F.downloadRanges('https://x.googlevideo.com/v', parts, 0, signal, () => {}, flaky); } catch (e) { err = e; }
  check('a 403 surfaces as status 403 (→ resolve a fresh link)', err?.status === 403);
  const kept = parts.filter(Boolean).length;
  const http2 = mockHttp();
  const total = await F.downloadRanges('https://y.googlevideo.com/v2', parts, SIZE, signal, () => {}, F.nativeRange(http2));
  check('retry with the fresh link only fetches what was missing', total === SIZE && same(parts) && http2.calls.length === Math.ceil(SIZE / F.CHUNK) - kept, `kept ${kept}, refetched ${http2.calls.length}`);
}
{
  const http = mockHttp({ refuseFirst: 1 });
  let err = null;
  try { await F.downloadRanges('https://x.googlevideo.com/v', [], 0, signal, () => {}, F.nativeRange(http)); } catch (e) { err = e; }
  check('native: HTTP 403 from CapacitorHttp → DownloadHttpError', err?.name === 'DownloadHttpError' && err.status === 403);
}

// 5. a server that ignores Range (200 = whole file)
{
  const http = mockHttp({ ignoreRange: true });
  const parts = [];
  const total = await F.downloadRanges('https://x/v', parts, 0, signal, () => {}, F.nativeRange(http));
  check('200 answer = the whole file in one go', total === SIZE && same(parts) && http.calls.length === 1);
}

// 6. no total anywhere: range after range until a short one
{
  const http = mockHttp({ noTotal: true });
  const parts = [];
  const total = await F.downloadRanges('https://x/v', parts, 0, signal, () => {}, F.nativeRange(http));
  check('unknown size: reads until a short range', total === SIZE && same(parts.filter((p) => p.byteLength)));
}

// 7. cancel
{
  const http = mockHttp();
  const ctrl = new AbortController();
  let err = null;
  const p = F.downloadRanges('https://x/v', [], 0, ctrl.signal, (r) => r > 0 && ctrl.abort(), F.nativeRange(http));
  try { await p; } catch (e) { err = e; }
  check('cancel stops the download (AbortError)', err?.name === 'AbortError', `${http.calls.length} requests`);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
