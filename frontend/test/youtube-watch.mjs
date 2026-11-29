// YouTube watch: the daily, free check run by .github/workflows/youtube-watch.yml (also runnable on a Mac).
// It never touches the Fly backend. Three classes of result:
//  1. HARD FAIL (structural break): the on-device engine's live catalog calls (visitorData, search, home, album,
//     artist, playlist, next/queue, suggestions) throw in the parsers or return empty shapes → YouTube changed its
//     data layout, code must change. The job fails (GitHub emails the owner) + one "YouTube watch: …" issue.
//  2. Client drift: yt-dlp's INNERTUBE_CLIENTS (master) has other versions / user agents for a client in
//     marrow-recipe.json. With --apply the script writes the updated recipe, validates it (schema + the live catalog
//     checks with the NEW values; player checks are informational), and commits it straight to main (at most once a
//     day, never removing player clients), then comments on / closes the issue. If validation fails: WARN issue.
//  3. INFO: player / stream calls bot-blocked from the runner (datacenter IP). Only WARN when EVERY player client
//     fails with a non-bot error (no audio formats at all, a new error type).
//
// Usage: node test/youtube-watch.mjs [--apply] [--dry-run] [--ytdlp-file=path] [--fixture=path] [--no-issue]
//   --apply        write + commit + push the drift update (CI); without it, drift is only reported
//   --dry-run      with --apply: print the would-be commit (message + diff) instead of writing / pushing
//   --ytdlp-file   read yt-dlp's _base.py from a file instead of GitHub (simulate drift)
//   --fixture      answer every InnerTube POST with this JSON file (simulate a layout change → HARD FAIL)
//   --no-issue     never call the GitHub issues API (default off when GITHUB_TOKEN / GITHUB_REPOSITORY are unset)
// Exit code: 1 on HARD FAIL, else 0.
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import dns from 'node:dns';
import net from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const REPO = join(ROOT, '..');
const RECIPE_PATH = join(REPO, 'marrow-recipe.json');
const OUT = join(ROOT, 'test', 'out', 'youtube-watch');
const YTDLP_URL = 'https://raw.githubusercontent.com/yt-dlp/yt-dlp/master/yt_dlp/extractor/youtube/_base.py';
mkdirSync(OUT, { recursive: true });
dns.setDefaultResultOrder('ipv4first');
net.setDefaultAutoSelectFamily?.(false);

const args = Object.fromEntries(process.argv.slice(2).map((a) => { const [k, ...v] = a.replace(/^--/, '').split('='); return [k, v.length ? v.join('=') : true]; }));
const APPLY = !!args.apply;
const DRY = !!args['dry-run'];
const GH_TOKEN = process.env.GITHUB_TOKEN;
const GH_REPO = process.env.GITHUB_REPOSITORY;
const ISSUES = !args['no-issue'] && !!GH_TOKEN && !!GH_REPO && !DRY;
const ISSUE_PREFIX = 'YouTube watch:';

const lines = []; // job summary (markdown)
const log = (s = '') => (console.log(s), lines.push(s));
const hard = [];
const warn = [];
const info = [];

// ---------- engine ----------
const { build } = await import(join(ROOT, 'node_modules', 'esbuild', 'lib', 'main.js'));
await build({
  stdin: {
    contents: ['clients', 'http', 'innertube', 'parsers', 'catalog', 'player', 'health', 'remote-recipe'].map((m) => `export * from './src/app/core/device/${m}';`).join('\n'),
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
if (args.fixture) {
  const body = readFileSync(String(args.fixture), 'utf8');
  E.setTransport({
    name: 'node',
    mediaUrl: (u) => u,
    request: async (url) => {
      const text = url.includes('sw.js_data') ? `)]}'[["CgtGSVhUVVJFXzEyMzQ1Ng%3D%3D"]]` : body;
      return { status: 200, headers: {}, text: async () => text, json: async () => JSON.parse(text) };
    },
  });
} else E.setTransport(E.nodeTransport);

const recipeText = readFileSync(RECIPE_PATH, 'utf8');
const recipeFile = JSON.parse(recipeText);

// ---------- 1. structural checks ----------
const BOT = new Set(['BLOCKED']); // 403 / 429 / LOGIN_REQUIRED
const NET = new Set(['OFFLINE', 'UPSTREAM']); // the runner's network / a timeout: not a layout change
const isTrack = (t) => t && typeof t.videoId === 'string' && /^[\w-]{11}$/.test(t.videoId) && typeof t.title === 'string' && t.title.length > 0 && Array.isArray(t.artists);

async function catalogChecks(label) {
  const it = new E.InnerTube();
  const catalog = new E.Catalog(it);
  const res = [];
  const run = async (name, fn) => {
    let last;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const [ok, detail] = await fn();
        if (ok || attempt) return res.push({ name, ok: !!ok, kind: ok ? 'ok' : 'shape', detail }), undefined;
      } catch (e) {
        last = e;
        if (attempt) {
          const kind = BOT.has(e.code) ? 'blocked' : NET.has(e.code) ? 'network' : 'parse';
          return res.push({ name, ok: false, kind, detail: `${e.code || e.name}: ${String(e.message).slice(0, 160)}` }), undefined;
        }
      }
      await new Promise((r) => setTimeout(r, 1500));
    }
  };
  let song;
  let artistId;
  await run('visitorData', async () => {
    const v = await it.visitorData();
    return [!!v, v ? `${v.slice(0, 10)}…` : 'none'];
  });
  await run('search songs', async () => {
    const r = await catalog.search('arijit singh', 'songs');
    song = r.tracks.find(isTrack);
    artistId = song?.artists.find((a) => a.browseId)?.browseId;
    return [r.tracks.length >= 5 && r.tracks.every(isTrack), `${r.tracks.length} tracks`];
  });
  await run('search (all)', async () => {
    const r = await catalog.search('arijit singh');
    return [r.shelves.length >= 2, `${r.shelves.length} shelves`];
  });
  await run('suggestions', async () => {
    const r = await catalog.suggestions('arijit');
    return [r.length > 0, `${r.length} suggestions`];
  });
  await run('home', async () => {
    const r = await catalog.home();
    const tracks = r.sections.flatMap((s) => s.tracks || []);
    return [r.sections.length >= 3 && (tracks.length === 0 || tracks.every(isTrack)), `${r.sections.length} shelves`];
  });
  await run('album', async () => {
    const s = await catalog.search('arijit singh', 'albums');
    const id = s.collections.find((c) => String(c.browseId).startsWith('MPRE'))?.browseId;
    if (!id) return [false, 'no album in search'];
    const r = await catalog.album(id);
    return [r.tracks.length > 0 && !!r.header?.title && r.tracks.every(isTrack), `"${r.header?.title}" ${r.tracks.length} tracks`];
  });
  await run('artist', async () => {
    if (!artistId) return [false, 'no artist id from search'];
    const r = await catalog.artist(artistId);
    return [r.sections.length >= 2 && !!r.header?.title, `"${r.header?.title}" ${r.sections.length} shelves`];
  });
  await run('playlist', async () => {
    const s = await catalog.search('bollywood hits', 'playlists');
    const p = s.collections[0];
    if (!p) return [false, 'no playlist in search'];
    const r = await catalog.playlist(p.browseId);
    return [r.tracks.length > 0 && r.tracks.every(isTrack), `${r.tracks.length} tracks`];
  });
  await run('next / queue', async () => {
    if (!song) return [false, 'no song from search'];
    const r = await catalog.queue(song.videoId);
    return [r.tracks.length > 3 && r.tracks.every(isTrack), `${r.tracks.length} tracks`];
  });
  log(`\n### Catalog (${label})\n`);
  log('| check | result | detail |\n|---|---|---|');
  for (const r of res) log(`| ${r.name} | ${r.ok ? 'ok' : r.kind} | ${String(r.detail).replace(/\|/g, '/')} |`);
  return { res, songId: song?.videoId ?? null };
}

/** Each player client alone: resolve + a 1 KB Range fetch. Informational from a datacenter. */
async function playerChecks(videoId, clients) {
  log(`\n### Player clients (informational: datacenter IPs are often bot-checked)\n`);
  log('| client | result | detail |\n|---|---|---|');
  const out = [];
  for (const c of clients) {
    const name = c.context.clientName;
    E.resetHealth();
    E.setRecipe({ playerClients: [c], player: c });
    let r;
    try {
      if (!videoId) throw Object.assign(new Error('no video id from search'), { code: 'SKIPPED' });
      const s = await new E.AudioResolver(new E.InnerTube()).resolve(videoId);
      const res = await fetch(s.url, { headers: { Range: 'bytes=0-1023' } });
      const n = (await res.arrayBuffer()).byteLength;
      r = res.status === 206 && n === 1024 ? { name, kind: 'ok', detail: `itag ${s.itag}` } : { name, kind: res.status === 403 ? 'blocked' : 'other', detail: `stream HTTP ${res.status}` };
    } catch (e) {
      r = { name, kind: BOT.has(e.code) ? 'blocked' : e.code === 'SKIPPED' ? 'skipped' : NET.has(e.code) ? 'network' : 'other', detail: `${e.code || e.name}: ${String(e.message).slice(0, 140)}` };
    }
    out.push(r);
    log(`| ${name} | ${r.kind} | ${r.detail.replace(/\|/g, '/')} |`);
  }
  E.resetRecipe();
  return out;
}

function classifyCatalog(res, into) {
  for (const r of res) {
    if (r.kind === 'parse' || r.kind === 'shape') into.hard.push(`catalog "${r.name}": ${r.detail}`);
    else if (r.kind === 'blocked' || r.kind === 'network') into.info.push(`catalog "${r.name}" ${r.kind} from the runner: ${r.detail}`);
  }
  // everything blocked = can't judge the layout today; worth a look but not a code break
  if (res.length && res.every((r) => r.kind === 'blocked' || r.kind === 'network')) into.warn.push('every catalog call was blocked / unreachable from the runner: layout not checked today');
}

// ---------- 2. yt-dlp client drift ----------
/** INNERTUBE_CLIENTS from yt-dlp's _base.py → { key: { clientName, xClientName, context: {...string fields} } } */
export function parseYtDlpClients(py) {
  const start = py.indexOf('INNERTUBE_CLIENTS = {');
  if (start < 0) return {};
  const end = py.indexOf('\n}\n', start);
  const block = py.slice(start, end < 0 ? undefined : end);
  const out = {};
  const keyRe = /^ {4}'([a-z0-9_]+)': \{/gm;
  const keys = [...block.matchAll(keyRe)];
  keys.forEach((m, i) => {
    const body = block.slice(m.index, i + 1 < keys.length ? keys[i + 1].index : undefined).split('\n').filter((l) => !l.trim().startsWith('#')).join('\n');
    const ctx = {};
    for (const f of body.matchAll(/'(clientName|clientVersion|userAgent|deviceMake|deviceModel|osName|osVersion|androidSdkVersion)': (?:'([^']*)'|(\d+))/g)) ctx[f[1]] = f[2] ?? f[3];
    const x = /'INNERTUBE_CONTEXT_CLIENT_NAME': (\d+)/.exec(body);
    if (ctx.clientName) out[m[1]] = { clientName: ctx.clientName, xClientName: x ? Number(x[1]) : null, context: ctx };
  });
  return out;
}

const KEY_FOR = { WEB_REMIX: 'web_music', VISIONOS: 'visionos', IOS_PRODUCER: 'ios_producer', ANDROID_VR: 'android_vr', IOS: 'ios', ANDROID: 'android', TVHTML5: 'tv', MWEB: 'mweb', WEB: 'web' };

/** Differences between a recipe client and yt-dlp's → [{field, from, to}] (only fields both define). */
function diffClient(c, y) {
  const changes = [];
  for (const [k, v] of Object.entries(y.context)) {
    if (k === 'clientName' || !(k in c.context)) continue;
    // yt-dlp appends ",gzip(gfe)" to some browser user agents: a yt-dlp transport detail, not a client change
    const want = k === 'userAgent' ? v.replace(/,gzip\(gfe\)$/, '') : v;
    if (String(c.context[k]) !== String(want)) changes.push({ field: `context.${k}`, from: c.context[k], to: want });
  }
  if (y.xClientName && y.xClientName !== c.xClientName) changes.push({ field: 'xClientName', from: c.xClientName, to: y.xClientName });
  return changes;
}

/** true when dotted version a is numerically greater than b (1.20260707.12.00 > 1.20260304.03.00). */
function newerVersion(a, b) {
  const x = String(a).split('.').map(Number);
  const y = String(b).split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
}

function applyChanges(c, changes) {
  const next = JSON.parse(JSON.stringify(c));
  for (const ch of changes) {
    if (ch.field === 'xClientName') next.xClientName = ch.to;
    else {
      const k = ch.field.slice('context.'.length);
      next.context[k] = ch.to;
      if (k === 'userAgent') next.userAgent = ch.to; // the header and context.userAgent stay the same
    }
  }
  return next;
}

async function driftCheck() {
  let py;
  try {
    py = args['ytdlp-file'] ? readFileSync(String(args['ytdlp-file']), 'utf8') : await (await fetch(YTDLP_URL)).text();
  } catch (e) {
    warn.push(`could not read yt-dlp's client list: ${e.message}`);
    return null;
  }
  const yt = parseYtDlpClients(py);
  if (Object.keys(yt).length < 5) {
    warn.push(`could not parse yt-dlp's INNERTUBE_CLIENTS (${Object.keys(yt).length} clients): its file layout changed`);
    return null;
  }
  const byName = (name) => yt[KEY_FOR[name]] ?? Object.values(yt).find((y) => y.clientName === name);
  const drifts = [];
  const all = [['catalog', recipeFile.catalog], ...(recipeFile.playerClients || []).map((c, i) => [`playerClients[${i}]`, c])];
  for (const [where, c] of all) {
    const name = c.context.clientName;
    const y = byName(name);
    if (!y) {
      drifts.push({ where, name, removed: true, changes: [] });
      continue;
    }
    const changes = diffClient(c, y);
    const v = changes.find((ch) => ch.field === 'context.clientVersion');
    if (v && newerVersion(v.from, v.to)) {
      // the recipe is ahead of yt-dlp (updated by hand): never downgrade automatically
      info.push(`${name}: recipe version ${v.from} is newer than yt-dlp's ${v.to}; left alone`);
      continue;
    }
    if (changes.length) drifts.push({ where, name, changes });
  }
  log(`\n### Client drift vs yt-dlp master\n`);
  if (!drifts.length) log('No drift: every recipe client matches yt-dlp.');
  for (const d of drifts) {
    if (d.removed) log(`- **${d.name}** (${d.where}) is no longer in yt-dlp's INNERTUBE_CLIENTS: consider replacing it (not changed automatically).`);
    else log(`- yt-dlp updated client **${d.name}**: ${d.changes.map((c) => `${c.field} \`${c.from}\` → \`${c.to}\``).join(', ')}`);
  }
  return drifts;
}

function updatedRecipe(drifts) {
  const next = JSON.parse(recipeText);
  for (const d of drifts) {
    if (d.removed || !d.changes.length) continue; // never remove a client automatically
    if (d.where === 'catalog') next.catalog = applyChanges(next.catalog, d.changes);
    else {
      const i = Number(/\d+/.exec(d.where)[0]);
      next.playerClients[i] = applyChanges(next.playerClients[i], d.changes);
    }
  }
  next.updated = new Date().toISOString().slice(0, 10);
  return next;
}

const git = (...a) => execFileSync('git', a, { cwd: REPO, encoding: 'utf8' }).trim();

/** Validate + (dry-run | commit) the updated recipe. Returns a short status line. */
async function autoApply(drifts) {
  const actionable = drifts.filter((d) => !d.removed && d.changes.length);
  if (!actionable.length) return null;
  const next = updatedRecipe(actionable);
  const what = (d) => {
    const v = d.changes.find((c) => c.field === 'context.clientVersion');
    return v ? `${d.name} ${v.from}→${v.to}` : `${d.name} (${d.changes.map((c) => c.field.replace('context.', '')).join(', ')})`;
  };
  const msg = `YouTube watch: update client ${actionable.map(what).join(', ')} (from yt-dlp)`;
  const patchForIssue = JSON.stringify(Object.fromEntries(actionable.map((d) => [d.where, applyChanges(d.where === 'catalog' ? recipeFile.catalog : recipeFile.playerClients[Number(/\d+/.exec(d.where)[0])], d.changes)])), null, 2);
  // guards
  if (!Array.isArray(next.playerClients) || next.playerClients.length < 1 || next.playerClients.length !== recipeFile.playerClients.length) return { ok: false, why: 'guard: the player client list would shrink', patchForIssue };
  try {
    const { patch } = E.validateRecipe(next);
    E.resetRecipe();
    E.setRecipe(patch);
  } catch (e) {
    return { ok: false, why: `the updated recipe is invalid: ${e.message}`, patchForIssue };
  }
  const check = await catalogChecks('with the updated recipe');
  const bad = check.res.filter((r) => r.kind === 'parse' || r.kind === 'shape');
  const blocked = check.res.filter((r) => r.kind === 'blocked' || r.kind === 'network');
  await playerChecks(check.songId, next.playerClients); // informational
  E.resetRecipe();
  if (bad.length) return { ok: false, why: `catalog checks failed with the new values: ${bad.map((r) => r.name).join(', ')}`, patchForIssue };
  if (blocked.length === check.res.length) return { ok: false, why: 'catalog unreachable with the new values: could not validate', patchForIssue };
  const text = JSON.stringify(next, null, 2) + '\n';
  if (!APPLY || DRY) {
    log(`\n### Auto-update (${APPLY ? 'dry run' : 'report only; --apply commits it'})\n`);
    log(`Would commit to main: \`${msg}\`\n\n\`\`\`json\n${patchForIssue}\n\`\`\``);
    return { ok: true, dry: true, msg, patchForIssue };
  }
  // at most one automatic commit a day
  try {
    git('fetch', '--quiet', 'origin', 'main');
    const recent = git('log', 'origin/main', '--since=24.hours', '--grep=^YouTube watch:', '--format=%H', '-1');
    if (recent) return { ok: false, why: `guard: already auto-committed in the last 24 h (${recent.slice(0, 7)})`, patchForIssue };
  } catch (e) {
    return { ok: false, why: `guard: could not read git history (${e.message.split('\n')[0]})`, patchForIssue };
  }
  writeFileSync(RECIPE_PATH, text);
  git('config', 'user.name', 'github-actions[bot]');
  git('config', 'user.email', '41898282+github-actions[bot]@users.noreply.github.com');
  git('add', 'marrow-recipe.json');
  git('commit', '-m', msg);
  git('push', 'origin', 'HEAD:main');
  const sha = git('rev-parse', '--short', 'HEAD');
  log(`\n### Auto-update\n\nCommitted ${sha} to main: \`${msg}\`. Phones pick it up within 6 h.`);
  return { ok: true, sha, msg, patchForIssue };
}

// ---------- 3. GitHub issue (built-in GITHUB_TOKEN) ----------
async function gh(method, path, body) {
  const res = await fetch(`https://api.github.com/repos/${GH_REPO}/${path}`, {
    method,
    headers: { Authorization: `Bearer ${GH_TOKEN}`, Accept: 'application/vnd.github+json', 'User-Agent': 'marrow-youtube-watch', 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`GitHub ${method} ${path}: ${res.status} ${(await res.text()).slice(0, 200)}`);
  return res.json();
}
async function openIssue() {
  const list = await gh('GET', 'issues?state=open&per_page=100');
  return list.find((i) => !i.pull_request && String(i.title).startsWith(ISSUE_PREFIX)) ?? null;
}
async function upsertIssue(title, body) {
  const existing = await openIssue();
  if (existing) {
    await gh('PATCH', `issues/${existing.number}`, { title, body });
    await gh('POST', `issues/${existing.number}/comments`, { body: `Still the case on ${new Date().toISOString().slice(0, 10)}: ${title.slice(ISSUE_PREFIX.length).trim()}. [Run](${runUrl()})` });
    return existing.number;
  }
  return (await gh('POST', 'issues', { title, body })).number;
}
async function closeIssue(comment, createIfNone = false) {
  let issue = await openIssue();
  if (!issue && !createIfNone) return null;
  if (!issue) issue = await gh('POST', 'issues', { title: `${ISSUE_PREFIX} recipe auto-updated`, body: comment });
  else await gh('POST', `issues/${issue.number}/comments`, { body: comment });
  await gh('PATCH', `issues/${issue.number}`, { state: 'closed', state_reason: 'completed' });
  return issue.number;
}
const runUrl = () => (process.env.GITHUB_RUN_ID ? `${process.env.GITHUB_SERVER_URL || 'https://github.com'}/${GH_REPO}/actions/runs/${process.env.GITHUB_RUN_ID}` : 'local run');

// ---------- main ----------
log(`## YouTube watch, ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC${args.fixture ? ' (fixture)' : ''}`);
try {
  E.validateRecipe(recipeFile);
} catch (e) {
  hard.push(`marrow-recipe.json on main is invalid: ${e.message}`);
}
const base = await catalogChecks('current recipe');
classifyCatalog(base.res, { hard, warn, info });
const players = args.fixture ? [] : await playerChecks(base.songId, recipeFile.playerClients || []);
for (const p of players) if (p.kind === 'blocked' || p.kind === 'network') info.push(`player ${p.name} ${p.kind} from the runner (${p.detail})`);
const nonBot = players.filter((p) => p.kind === 'other');
if (players.length && nonBot.length === players.length) warn.push(`every player client failed with a non-bot error: ${nonBot.map((p) => `${p.name}: ${p.detail}`).join('; ')}`);

let applied = null;
const drifts = hard.length ? null : await driftCheck(); // no auto-update on top of a structural break
if (drifts?.length) {
  for (const d of drifts.filter((d) => d.removed)) warn.push(`${d.name} is no longer in yt-dlp's client list: replace it in marrow-recipe.json by hand`);
  applied = await autoApply(drifts);
  if (applied && !applied.ok) {
    warn.push(`client drift not applied automatically: ${applied.why}`);
    if (applied.patchForIssue) warn.push(`suggested marrow-recipe.json change:\n\n\`\`\`json\n${applied.patchForIssue}\n\`\`\``);
  }
}

const verdict = hard.length ? 'HARD FAIL' : warn.length ? 'WARN' : 'OK';
log(`\n### Verdict: ${verdict}\n`);
for (const h of hard) log(`- **HARD** ${h}`);
for (const w of warn) log(`- **WARN** ${w}`);
for (const i of info) log(`- info: ${i}`);
if (applied?.ok) log(`- auto-update: ${applied.dry ? 'would commit' : 'committed'} "${applied.msg}"`);

if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join('\n') + '\n');

if (ISSUES) {
  try {
    const body = `${lines.join('\n')}\n\n[Workflow run](${runUrl()}). Runbook: "When YouTube breaks playback" in Claude.md.`;
    if (hard.length) await upsertIssue(`${ISSUE_PREFIX} structural break (${hard.length} check${hard.length > 1 ? 's' : ''})`, body);
    else if (warn.length) await upsertIssue(`${ISSUE_PREFIX} ${warn[0].split('\n')[0].slice(0, 80)}`, body);
    else if (applied?.ok && !applied.dry) await closeIssue(`Auto-updated marrow-recipe.json in ${applied.sha}: ${applied.msg}. Everything else passed.\n\n${lines.join('\n')}`, true);
    else await closeIssue(`All clear on ${new Date().toISOString().slice(0, 10)}. [Run](${runUrl()})`);
  } catch (e) {
    console.error('issue update failed:', e.message);
  }
}
process.exit(hard.length ? 1 : 0);
