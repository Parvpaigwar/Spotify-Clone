// Tests for the "survive YouTube changes" layers (Node, no browser):
//  1. remote recipe: validation, fetch from a local HTTP server (ETag / 304), cache fallback, default fallback,
//     kill switch, and that the repo's marrow-recipe.json is valid;
//  2. player-client fallback (mock transport): LOGIN_REQUIRED → next client, playback 403 → next client,
//     "every client says unavailable" blames nobody, OFFLINE blames nobody;
//  3. circuit breaker: 3 failures in a row → skipped for 30 min, then probed again;
//  4. update checker: semver compare, once-a-day, APK asset, no release (404);
//  5. live (skip with OFFLINE=1): every player client in the recipe alone, full-range fetches at start / middle / end.
// Run: node test/resilience.mjs
import { createServer } from 'node:http';
import { mkdirSync, readFileSync } from 'node:fs';
import dns from 'node:dns';
import net from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'test', 'out', 'resilience');
mkdirSync(OUT, { recursive: true });
dns.setDefaultResultOrder('ipv4first');
net.setDefaultAutoSelectFamily?.(false);

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
};
const throwsCode = async (fn) => {
  try {
    await fn();
    return null;
  } catch (e) {
    return e.code || e.message;
  }
};

// ---------- bundle ----------
const { build } = await import(join(ROOT, 'node_modules', 'esbuild', 'lib', 'main.js'));
const D = './src/app/core/device/';
await build({
  stdin: {
    contents: [...['clients', 'http', 'innertube', 'player', 'health', 'remote-recipe'].map((m) => `export * from '${D}${m}';`), `export * from './src/app/core/update-check';`].join('\n'),
    resolveDir: ROOT,
    loader: 'ts',
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  outfile: join(OUT, 'engine.mjs'),
  logLevel: 'error',
});
const E = await import(join(OUT, 'engine.mjs') + `?t=${Date.now()}`);
let fakeNow = Date.now();
E.setClock(() => fakeNow);
E.setAppVersion('1.2.0');

// ---------- 1. remote recipe ----------
const repoText = readFileSync(join(ROOT, '..', 'marrow-recipe.json'), 'utf8');
const repoFile = JSON.parse(repoText);
{
  const { patch } = E.validateRecipe(repoFile);
  const same = JSON.stringify(patch.playerClients) === JSON.stringify(E.DEFAULT_RECIPE.playerClients) &&
    JSON.stringify(patch.catalog) === JSON.stringify(E.DEFAULT_RECIPE.catalog);
  check('repo marrow-recipe.json is valid', true, `${patch.playerClients.map((c) => c.context.clientName).join(' → ')}`);
  // informational: the YouTube watch workflow may auto-update the repo file; copy it into clients.ts on a release
  console.log(`INFO  repo marrow-recipe.json ${same ? 'matches' : 'differs from'} DEFAULT_RECIPE (clients.ts)`);
}
const bad = (name, mutate, expect) => {
  const f = JSON.parse(repoText);
  mutate(f);
  let msg = '';
  try {
    E.validateRecipe(f);
  } catch (e) {
    msg = e.message;
  }
  check(`rejects ${name}`, msg.includes(expect), msg || 'accepted!');
};
bad('unknown schema', (f) => (f.schema = 2), 'schema');
bad('a non-YouTube API host', (f) => (f.playerClients[0].base = 'https://evil.example/youtubei/v1/'), 'base');
bad('a string xClientName', (f) => (f.catalog.xClientName = '67'), 'xClientName');
bad('duplicate player clients', (f) => f.playerClients.push(f.playerClients[0]), 'duplicate');
bad('an empty client list', (f) => (f.playerClients = []), 'playerClients');
bad('a silly timeout', (f) => (f.requestTimeoutMs = 5), 'requestTimeoutMs');
bad('a non-semver minAppVersion', (f) => (f.minAppVersion = 'soon'), 'minAppVersion');

// local "raw.githubusercontent.com": serves `served`, answers 304 to a matching If-None-Match
let served = { status: 200, text: '' };
let hits = [];
const server = createServer((req, res) => {
  const etag = `"${Buffer.from(served.text).toString('base64').slice(0, 20)}${served.text.length}"`;
  hits.push(req.headers['if-none-match'] || null);
  if (served.status !== 200) return res.writeHead(served.status).end('nope');
  if (req.headers['if-none-match'] === etag) return res.writeHead(304, { ETag: etag }).end();
  res.writeHead(200, { ETag: etag, 'Content-Type': 'text/plain' }).end(served.text);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const URL_ = `http://127.0.0.1:${server.address().port}/marrow-recipe.json`;
E.setTransport(E.nodeTransport);

{
  const f = JSON.parse(repoText);
  f.playerClients[0].context.clientVersion = '9.99';
  f.updated = 'test-1';
  served = { status: 200, text: JSON.stringify(f) };
  const rr = new E.RemoteRecipe(URL_);
  const m = await rr.refresh();
  check('fetches + applies the remote recipe', m.source === 'remote' && E.recipe().player.context.clientVersion === '9.99' && E.recipe().playerClients[0].context.clientVersion === '9.99', `${m.source} ${E.recipe().player.context.clientVersion}`);
  hits = [];
  const m2 = await rr.refresh();
  check('second fetch is conditional (If-None-Match → 304)', hits[0] && m2.source === 'remote' && !m2.lastError, `sent ${hits[0]}`);
  served = { status: 200, text: '{"schema":1,"playerClients":"nope"}' };
  const m3 = await rr.refresh();
  check('invalid remote → keeps the last good recipe', m3.lastError?.startsWith('invalid recipe') && E.recipe().player.context.clientVersion === '9.99', m3.lastError);
  served = { status: 500, text: '' };
  const fresh = new E.RemoteRecipe(URL_);
  const m4 = await fresh.start();
  fresh.stop();
  check('server error at launch → cached copy is used', m4.source === 'cache' && m4.updated === 'test-1' && E.recipe().player.context.clientVersion === '9.99', `${m4.source} ${m4.lastError}`);
  E.deviceStore.set('marrowRecipeLS', 'garbage');
  const nocache = new E.RemoteRecipe(URL_);
  const m5 = await nocache.start();
  nocache.stop();
  check('no cache + server error → built-in DEFAULT_RECIPE', m5.source === 'default' && E.recipe().player.context.clientVersion === E.DEFAULT_RECIPE.player.context.clientVersion, `${m5.source} ${m5.lastError}`);
  const ev = E.events().filter((e) => e.kind === 'recipe');
  check('recipe failures are logged on the device', ev.length >= 2, ev.map((e) => e.code).join(','));
  // kill switch
  served = { status: 200, text: JSON.stringify({ schema: 1, killSwitch: true, message: 'Taking a nap', minAppVersion: '2.0.0' }) };
  const ks = new E.RemoteRecipe(URL_);
  const m6 = await ks.refresh();
  const code = await throwsCode(() => new E.AudioResolver(new E.InnerTube()).resolve('dQw4w9WgXcQ'));
  check('kill switch stops audio resolution', m6.killSwitch && code === 'DISABLED' && m6.minAppVersion === '2.0.0', `${code}, minAppVersion ${m6.minAppVersion}`);
  E.resetRecipe();
  E.deviceStore.set('marrowRecipeLS', '');
}
server.close();

// ---------- 2. client fallback (mock transport) ----------
const fmt = (client) => ({ itag: 140, mimeType: 'audio/mp4; codecs="mp4a.40.2"', url: `https://rr1.googlevideo.com/videoplayback?expire=${Math.floor(Date.now() / 1000) + 20000}&c=${client}`, contentLength: '1000', averageBitrate: 128000 });
let behaviour = {}; // clientName -> 'ok' | 'login' | 'unplayable' | 'nourl' | 'offline' | 'http403'
let calls = [];
const mock = {
  name: 'node',
  mediaUrl: (u) => u,
  async request(url, init) {
    const json = (status, body) => ({ status, headers: {}, text: async () => JSON.stringify(body), json: async () => body });
    if (url.includes('sw.js_data')) return { status: 200, headers: {}, text: async () => `)]}'[["CgtWSVNJVE9SX0lEXzEyMw%3D%3D"]]`, json: async () => null };
    const client = JSON.parse(init.body).context.client.clientName;
    calls.push(client);
    const b = behaviour[client] || 'ok';
    if (b === 'offline') throw new E.DeviceError('OFFLINE', 'no network', 0);
    if (b === 'http403') return json(403, {});
    if (b === 'login') return json(200, { playabilityStatus: { status: 'LOGIN_REQUIRED', reason: 'Sign in to confirm you’re not a bot' } });
    if (b === 'unplayable') return json(200, { playabilityStatus: { status: 'UNPLAYABLE', reason: 'Video unavailable' } });
    if (b === 'nourl') return json(200, { playabilityStatus: { status: 'OK' }, streamingData: { adaptiveFormats: [{ ...fmt(client), url: undefined, signatureCipher: 's=x' }] } });
    return json(200, { playabilityStatus: { status: 'OK' }, streamingData: { adaptiveFormats: [fmt(client)] } });
  },
};
E.setTransport(mock);
E.resetHealth();
const [P1, P2] = E.DEFAULT_RECIPE.playerClients.map((c) => c.context.clientName);
const vid = (n) => `video${String(n).padStart(6, '0')}`.slice(0, 11);
const resolver = () => new E.AudioResolver(new E.InnerTube());

{
  behaviour = { [P1]: 'login' };
  calls = [];
  const s = await resolver().resolve(vid(1));
  check(`${P1} LOGIN_REQUIRED → falls back to ${P2}`, s.source === `device:${P2}` && calls.join() === `${P1},${P2}`, `${s.source}, tried ${calls.join(' → ')}`);
  const h1 = E.clientHealth(P1);
  const h2 = E.clientHealth(P2);
  check('health counts per client', h1.fail === 1 && h1.streak === 1 && h1.lastCode === 'BLOCKED' && h2.ok === 1, `${P1} fail ${h1.fail} streak ${h1.streak} ${h1.lastCode}; ${P2} ok ${h2.ok}`);
  calls = [];
  await resolver().resolve(vid(2));
  check(`a client that just failed goes behind the healthy one`, calls[0] === P2, `tried ${calls.join(' → ')}`);

  E.resetHealth();
  for (const b of ['nourl', 'http403']) {
    behaviour = { [P1]: b };
    calls = [];
    const r = await resolver().resolve(vid(3));
    check(`${P1} ${b} → ${P2}`, r.source === `device:${P2}`, `tried ${calls.join(' → ')}`);
    E.resetHealth();
  }

  behaviour = {};
  const res = resolver();
  calls = [];
  const a = await res.resolve(vid(4));
  res.reportPlaybackFailure(vid(4), 'PLAY_403');
  const b = await res.resolve(vid(4));
  check('playback 403 → the retry uses the next client', a.source === `device:${P1}` && b.source === `device:${P2}` && E.clientHealth(P1).lastCode === 'PLAY_403', `${a.source} → ${b.source}`);
  E.resetHealth();

  behaviour = { [P1]: 'unplayable', [P2]: 'unplayable' };
  const code = await throwsCode(() => resolver().resolve(vid(5)));
  check('every client says unavailable → video problem, no client blamed', code === 'UNAVAILABLE' && E.clientHealth(P1).fail === 0 && E.clientHealth(P2).fail === 0, code);

  behaviour = { [P1]: 'offline' };
  calls = [];
  const off = await throwsCode(() => resolver().resolve(vid(6)));
  check('offline → stops at once, no client blamed', off === 'OFFLINE' && calls.length === 1 && E.clientHealth(P1).fail === 0, `${off}, ${calls.length} call`);

  behaviour = { [P1]: 'login', [P2]: 'login' };
  const all = await throwsCode(() => resolver().resolve(vid(7)));
  check('every client blocked → BLOCKED, both blamed', all === 'BLOCKED' && E.clientHealth(P1).fail === 1 && E.clientHealth(P2).fail === 1, all);
  E.resetHealth();
}

// ---------- 3. circuit breaker ----------
{
  behaviour = { [P1]: 'login' };
  // a 3-client list so "open" (last) and "recently failed" (behind) are distinguishable
  const third = { ...E.DEFAULT_RECIPE.playerClients[1], context: { ...E.DEFAULT_RECIPE.playerClients[1].context, clientName: 'THIRD' } };
  E.setRecipe({ playerClients: [...E.DEFAULT_RECIPE.playerClients, third] });
  const order = () => E.playerClients().map((c) => c.context.clientName).join(',');
  // 3 failures in a row (as resolve / playback would record them)
  for (let i = 0; i < 3; i++) {
    E.recordFailure(P1, 'BLOCKED');
  }
  check('3 failures in a row → circuit open', E.isOpen(P1) && E.clientHealth(P1).streak === 3, `openUntil +${Math.round((E.clientHealth(P1).openUntil - fakeNow) / 60000)} min`);
  check('open client is tried last', order() === `${P2},THIRD,${P1}`, order());
  calls = [];
  await resolver().resolve(vid(8));
  check('open client is skipped while others work', !calls.includes(P1), `tried ${calls.join(' → ')}`);
  behaviour = { [P2]: 'login', THIRD: 'login', [P1]: 'ok' };
  calls = [];
  const last = await resolver().resolve(vid(9));
  check('…but still tried when everything else fails', last.source === `device:${P1}` && calls.at(-1) === P1, `tried ${calls.join(' → ')}`);
  E.resetHealth();
  for (let i = 0; i < 3; i++) E.recordFailure(P1, 'BLOCKED');
  fakeNow += 31 * 60 * 1000;
  check('after 30 min the circuit closes and the recipe order is back', !E.isOpen(P1) && order().startsWith(P1), order());
  E.recordFailure(P1, 'BLOCKED');
  check('one more failure re-opens it', E.isOpen(P1), `streak ${E.clientHealth(P1).streak}`);
  E.recordSuccess(P1);
  check('a success resets the streak', !E.isOpen(P1) && E.clientHealth(P1).streak === 0);
  const breakerEvents = E.events().filter((e) => e.kind === 'breaker');
  check('breaker events are logged', breakerEvents.length >= 2, `${breakerEvents.length} events`);
  const ev = E.events();
  check('diagnostics are capped and carry no video ids', ev.length <= E.MAX_EVENTS && !JSON.stringify(ev).includes('video0'), `${ev.length} events`);
  for (let i = 0; i < 250; i++) E.logEvent({ kind: 'resolve', code: 'X' });
  check('diagnostics keep only the last 200', E.events().length === 200);
  const report = JSON.parse(E.healthReport());
  check('copy report is JSON with app version + clients', report.app === '1.2.0' && report.clients[P1]);
  E.resetRecipe();
  E.resetHealth();
}

// ---------- 4. update checker ----------
{
  const cmp = [
    ['v1.4.0', '1.3.9', 1], ['1.4.0', 'v1.4.0', 0], ['1.10.0', '1.9.9', 1], ['1.4.0-beta.1', '1.4.0', -1],
    ['1.4.0-beta.2', '1.4.0-beta.10', -1], ['2.0.0', '10.0.0', -1], ['0.0.1', '0.0.0', 1], ['v1.4', '1.3.0', null],
  ];
  const wrong = cmp.filter(([a, b, want]) => E.compareVersions(a, b) !== want);
  check('semver compare', !wrong.length, wrong.length ? JSON.stringify(wrong) : `${cmp.length} cases`);
  let n = 0;
  let answer = { status: 200, body: { tag_name: 'v1.4.0', name: 'Marrow 1.4', html_url: 'https://github.com/x/y/releases/tag/v1.4.0', assets: [{ name: 'notes.txt', browser_download_url: 'https://x/notes.txt' }, { name: 'marrow-1.4.0.apk', browser_download_url: 'https://x/marrow-1.4.0.apk' }] } };
  const fetcher = async () => (n++, { status: answer.status, json: async () => answer.body });
  const r1 = await E.checkForUpdate('1.2.0', 'u', fetcher);
  check('newer release → APK link', r1?.tag === 'v1.4.0' && r1.url.endsWith('.apk'), r1?.url);
  const r2 = await E.checkForUpdate('1.2.0', 'u', fetcher);
  check('asks GitHub at most once per 6 h', n === 1 && r2?.tag === 'v1.4.0', `${n} request(s)`);
  check('same / newer app version → no banner', (await E.checkForUpdate('1.4.0', 'u', fetcher)) === null && (await E.checkForUpdate('1.5.0', 'u', fetcher)) === null);
  fakeNow += 6 * 3600 * 1000 + 1000;
  answer = { status: 404, body: { message: 'Not Found' } };
  const r3 = await E.checkForUpdate('1.2.0', 'u', fetcher);
  check('6 h later it asks again; no release (404) → nothing', n === 2 && r3 === null, `${n} requests`);
  answer = { status: 200, body: { tag_name: 'v9.0.0-rc.1', prerelease: true, html_url: 'h' } };
  check('pre-releases are ignored', (await E.checkForUpdate('1.2.0', 'u', fetcher, true)) === null);
  answer = { status: 200, body: { tag_name: 'v1.5.0', html_url: 'https://github.com/x/y/releases/tag/v1.5.0', assets: [] } };
  const r4 = await E.checkForUpdate('1.2.0', 'u', fetcher, true);
  check('release without an APK → release page', r4?.url === 'https://github.com/x/y/releases/tag/v1.5.0' && r4.apkUrl === null);
  const nBefore = n;
  fakeNow += 11 * 60 * 1000;
  await E.checkForUpdate('1.2.0', 'u', fetcher);
  check('newer release without its APK yet → asked again after 10 min', n === nBefore + 1, `${n - nBefore} request(s)`);
  const full = E.releaseFromApi({ tag_name: 'v1.6.0', html_url: 'h', body: 'Faster bones\n[optional]\n', assets: [{ name: 'marrow.apk', browser_download_url: 'https://x/marrow.apk', size: 16691624, digest: 'sha256:822E6E9307170A5982BA7BE97102EA092348FA4BF69082597FFB112C85964ED7' }] });
  check('APK asset: digest → sha256, size, [optional] mark read and removed from the notes', full.sha256 === '822e6e9307170a5982ba7be97102ea092348fa4bf69082597ffb112c85964ed7' && full.size === 16691624 && full.optional === true && full.notes === 'Faster bones' && full.apkUrl === 'https://x/marrow.apk', JSON.stringify(full));
  const bad = E.releaseFromApi({ tag_name: 'v1.6.0', html_url: 'h', assets: [{ name: 'marrow.apk', browser_download_url: 'https://x/marrow.apk', digest: 'md5:abc' }] });
  check('APK asset without a sha256 digest → size / no checksum', bad.sha256 === null && bad.optional === false);
  const failing = async () => ({ status: 503, json: async () => ({}) });
  const r5 = await E.checkForUpdate('1.2.0', 'u', failing, true);
  check('GitHub error → last known answer, logged', r5?.tag === 'v1.5.0' && E.events().some((e) => e.kind === 'update'));
  // popup states
  const hard = { tag: 'v1.4.0', name: 'Marrow 1.4', url: 'https://x/m.apk', pageUrl: 'p', notes: 'Bones', apkUrl: 'https://x/m.apk', sha256: null, size: 10, optional: false };
  const rel = { ...hard, optional: true };
  const st = (app, latest, min, msg = null) => E.popupState(app, latest, min, msg, 'fallback');
  const h1 = st('1.2.0', hard, null);
  check('popup: newer release → HARD update by default (required, reason release)', h1.kind === 'required' && h1.reason === 'release' && h1.release?.tag === 'v1.4.0' && h1.minVersion === '1.4.0');
  E.snoozeUpdate('v1.4.0');
  check('popup: a snooze never hides a hard update', st('1.2.0', hard, null).kind === 'required');
  fakeNow += 25 * 3600 * 1000;
  check('popup: newer release without an APK → nothing yet', st('1.2.0', { ...hard, apkUrl: null, url: 'p' }, null).kind === 'none');
  check('popup: older cached answer (url = .apk, no apkUrl field) still forced', st('1.2.0', { tag: 'v1.4.0', name: 'v1.4.0', url: 'https://x/m.apk', pageUrl: 'p', notes: '' }, null).kind === 'required');
  check('popup: "[optional]" release → "available"', st('1.2.0', rel, null).kind === 'available');
  check('popup: up to date → none', st('1.4.0', rel, '1.0.0').kind === 'none' && st('1.2.0', null, null).kind === 'none');
  const req = st('1.2.0', rel, '1.3.0', 'Old bones');
  check('popup: below minAppVersion → "required" (APK link, message)', req.kind === 'required' && req.reason === 'recipe' && req.url === 'https://x/m.apk' && req.message === 'Old bones' && req.release?.tag === 'v1.4.0');
  check('popup: required without a release → releases page', st('1.2.0', null, '1.3.0').url === 'fallback');
  E.snoozeUpdate('v1.4.0');
  check('popup: Later snoozes it', st('1.2.0', rel, null).kind === 'none');
  check('popup: snooze never hides "required"', st('1.2.0', rel, '1.3.0').kind === 'required');
  check('popup: a newer tag than the snoozed one shows at once', st('1.2.0', { ...rel, tag: 'v1.5.0' }, null).kind === 'available');
  fakeNow += 25 * 3600 * 1000;
  check('popup: snooze ends after 24 h', st('1.2.0', rel, null).kind === 'available');
}
E.setClock(null);

// ---------- 5. live ----------
if (!process.env.OFFLINE) {
  E.setTransport(E.nodeTransport);
  const live = async (name, fn) => {
    try {
      const [ok, detail] = await fn();
      check(`live: ${name}`, ok, detail);
    } catch (e) {
      check(`live: ${name}`, false, `${e.code || ''} ${e.message}`);
    }
  };
  const range = async (url, from, to) => {
    let r = await fetch(url, { headers: { Range: `bytes=${from}-${to}` }, redirect: 'manual' });
    for (let i = 0; i < 3 && r.status >= 300 && r.status < 400; i++) r = await fetch(new URL(r.headers.get('location'), url), { headers: { Range: `bytes=${from}-${to}` }, redirect: 'manual' });
    const n = (await r.arrayBuffer()).byteLength;
    return r.status === 206 && n === to - from + 1 ? 'ok' : `${r.status}`;
  };
  const ids = ['NJAv_7lHUIU', 'J7p4bzqLvCw', 'fsiPzT50ZiM'];
  for (const c of E.DEFAULT_RECIPE.playerClients) {
    const name = c.context.clientName;
    E.resetRecipe();
    E.setRecipe({ playerClients: [c], player: c });
    E.resetHealth();
    for (const id of ids) {
      await live(`${name} ${id} full range`, async () => {
        const s = await resolver().resolve(id, 'normal');
        const len = s.contentLength;
        const parts = [await range(s.url, 0, 1023), await range(s.url, Math.floor(len / 2), Math.floor(len / 2) + 1023), await range(s.url, len - 1024, len - 1)];
        return [s.source === `device:${name}` && parts.every((p) => p === 'ok'), `itag ${s.itag}, ${Math.round(len / 1024)} KB, ${parts.join(' / ')}`];
      });
    }
  }
  E.resetRecipe();
  await live('raw.githubusercontent.com serves the recipe with CORS + ETag', async () => {
    const res = await fetch('https://raw.githubusercontent.com/Parvpaigwar/Spotify-Clone/main/marrow-recipe.json', { headers: { Origin: 'http://localhost' } });
    if (res.status === 404) return [true, 'not on main yet (404): the app keeps DEFAULT_RECIPE until it is pushed'];
    const ok = res.headers.get('access-control-allow-origin') === '*' && !!res.headers.get('etag');
    E.validateRecipe(await res.json());
    return [ok, `etag ${res.headers.get('etag')?.slice(0, 12)}…, valid`];
  });
}

const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed${failed ? `, ${failed} FAILED` : ''}`);
process.exit(failed ? 1 : 0);
