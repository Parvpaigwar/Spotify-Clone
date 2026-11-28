// Tests for the on-device YouTube Music engine (src/app/core/device), in Node with the "node" transport.
// 1. parser parity: every TS parser vs the Python one (backend/providers/youtube/parsers.py) on every fixture
//    in backend/ytmusic/tests/fixtures, plus match_score / parse_duration / best_thumbnail cases;
// 2. live: visitorData, search, home, album, artist, playlist, queue, suggestions, song, match, lyrics,
//    /player audio URLs + Range requests at start / middle / end.
// Run: node test/device.mjs   (OFFLINE=1 skips the live part). The engine is bundled with esbuild to test/out/device/.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync } from 'node:fs';
import dns from 'node:dns';
import net from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BACKEND = join(ROOT, '..', 'backend');
const FIX = join(BACKEND, 'ytmusic', 'tests', 'fixtures');
const OUT = join(ROOT, 'test', 'out', 'device');
mkdirSync(OUT, { recursive: true });

// googlevideo URLs are bound to the address family of the /player call: keep everything on IPv4, like the dev proxy
dns.setDefaultResultOrder('ipv4first');
net.setDefaultAutoSelectFamily?.(false);

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
};

// ---------- bundle ----------
const { build } = await import(join(ROOT, 'node_modules', 'esbuild', 'lib', 'main.js'));
const D = './src/app/core/device/';
await build({
  stdin: {
    contents: ['clients', 'http', 'innertube', 'parsers', 'catalog', 'player', 'lyrics'].map((m) => `export * from '${D}${m}';`).join('\n'),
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
E.setTransport(E.nodeTransport);

// ---------- 1. parser parity ----------
const PARSERS = {
  parse_search: E.parseSearch,
  parse_browse_sections: E.parseBrowseSections,
  parse_header: E.parseHeader,
  parse_collection_page: E.parseCollectionPage,
  parse_artist_page: E.parseArtistPage,
  parse_next: E.parseNext,
  parse_suggestions: E.parseSuggestions,
  parse_lyrics_tab: E.parseLyricsTab,
};
// The fixture each parser is meant for (all other combinations are compared too)
const PRIMARY = {
  search: 'parse_search', songs: 'parse_search', home: 'parse_browse_sections', charts: 'parse_browse_sections',
  album: 'parse_collection_page', playlist: 'parse_collection_page', artist: 'parse_artist_page', next: 'parse_next', sugg: 'parse_suggestions',
};

const PY = `
import json, sys, dataclasses
sys.path.insert(0, ${JSON.stringify(BACKEND)})
from providers.youtube import parsers
from domain.models import Track, Collection, Shelf, track_json, collection_json, shelf_json
from domain.track_match import match_score
from common.text import parse_duration, best_thumbnail

def js(v):
    if isinstance(v, Track): return track_json(v)
    if isinstance(v, Collection): return collection_json(v)
    if isinstance(v, Shelf): return shelf_json(v)
    if isinstance(v, dict): return {k: js(x) for k, x in v.items()}
    if isinstance(v, (list, tuple)): return [js(x) for x in v]
    return v

req = json.load(sys.stdin)
out = {"fixtures": {}, "extra": {}}
for name in req["fixtures"]:
    data = json.load(open(f"${FIX}/{name}.json"))
    out["fixtures"][name] = {}
    for fn in req["parsers"]:
        try:
            out["fixtures"][name][fn] = {"ok": js(getattr(parsers, fn)(data))}
        except Exception as e:
            out["fixtures"][name][fn] = {"error": type(e).__name__}
out["extra"]["match"] = [match_score(*c) for c in req["match"]]
out["extra"]["duration"] = [parse_duration(t) for t in req["durations"]]
out["extra"]["thumb"] = [best_thumbnail(t) for t in req["thumbs"]]
print(json.dumps(out))
`;

const MATCH_CASES = [
  ['Tum Hi Ho', ['Arijit Singh'], 262, 'Tum Hi Ho', ['Arijit Singh', 'Mithoon'], 263],
  ['Tum Hi Ho', ['Arijit Singh'], 262, 'Tum Hi Ho (Lofi Remix)', ['Arijit Singh'], 262],
  ['Blinding Lights', ['The Weeknd'], 200, 'Blinding Lights', ['The Weeknd'], 204],
  ['Señorita (feat. Camila Cabello)', ['Shawn Mendes'], 190, 'Señorita', ['Shawn Mendes', 'Camila Cabello'], 191],
  ['Kesariya (From "Brahmastra")', ['Arijit Singh'], null, 'Kesariya', ['Pritam', 'Arijit Singh'], 268],
  ['Song', ['A'], 100, 'Song (Official Music Video) [HD]', ['B'], 100],
  ['तुम ही हो', ['अरिजीत सिंह'], null, 'तुम ही हो', ['अरिजीत सिंह'], null],
  ['Live Forever - Remastered', ['Oasis'], 276, 'Live Forever (Remastered)', ['Oasis'], 277],
  ['End of Beginning', [''], null, 'End of Beginning ft. Someone', [], 159],
];
const DURATIONS = ['3:59', '1:02:03', ' 4:05 ', '4', '12:345', 'abc', '', null, '0:07', '10:00:00:00'];
const THUMBS = [[], ['a', 'https://lh3.googleusercontent.com/x=w120-h120-l90-rj'], ['https://i.ytimg.com/vi/x/hqdefault.jpg']];

const fixtures = readdirSync(FIX).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).sort();
const py = JSON.parse(execFileSync(join(BACKEND, 'venv', 'bin', 'python'), ['-c', PY], {
  input: JSON.stringify({ fixtures, parsers: Object.keys(PARSERS), match: MATCH_CASES, durations: DURATIONS, thumbs: THUMBS }),
  maxBuffer: 1 << 28,
}).toString());

/** First difference between two JSON values (object key order ignored), or null. */
function diff(a, b, path = '$') {
  if (a === b) return null;
  if (typeof a !== typeof b || a === null || b === null || Array.isArray(a) !== Array.isArray(b)) {
    return `${path}: ${JSON.stringify(a)?.slice(0, 120)} != ${JSON.stringify(b)?.slice(0, 120)}`;
  }
  if (Array.isArray(a)) {
    if (a.length !== b.length) return `${path}: length ${a.length} != ${b.length}`;
    for (let i = 0; i < a.length; i++) {
      const d = diff(a[i], b[i], `${path}[${i}]`);
      if (d) return d;
    }
    return null;
  }
  if (typeof a === 'object') {
    const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])];
    for (const k of keys) {
      if (!(k in a) || !(k in b)) return `${path}.${k}: missing on ${k in a ? 'TS' : 'Python'} side`;
      const d = diff(a[k], b[k], `${path}.${k}`);
      if (d) return d;
    }
    return null;
  }
  return `${path}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`;
}

const summary = (fn, v) => {
  if (v == null) return 'null';
  if (Array.isArray(v)) return `${v.length} items`;
  const n = (k) => (Array.isArray(v[k]) ? v[k].length : 0);
  if (fn === 'parse_search') return `${n('shelves')} shelves, ${n('tracks')} tracks, ${n('collections')} collections, cont=${!!v.continuation}`;
  if (fn === 'parse_browse_sections') return `${n('shelves')} shelves, cont=${!!v.continuation}`;
  if (fn === 'parse_collection_page') return `"${v.header?.title}", ${n('tracks')} tracks, ${n('more')} more, cont=${!!v.continuation}`;
  if (fn === 'parse_artist_page') return `"${v.header?.title}", ${n('shelves')} shelves, radio=${!!v.radioPlaylistId}`;
  if (fn === 'parse_next') return `${n('tracks')} tracks, lyrics=${!!v.lyricsBrowseId}`;
  return typeof v === 'string' ? `${v.length} chars` : 'object';
};

let combos = 0;
let same = 0;
for (const name of fixtures) {
  const data = JSON.parse(readFileSync(join(FIX, `${name}.json`), 'utf8'));
  const fails = [];
  for (const [fn, tsFn] of Object.entries(PARSERS)) {
    const want = py.fixtures[name][fn];
    let got;
    try {
      got = { ok: JSON.parse(JSON.stringify(tsFn(data))) };
    } catch (e) {
      got = { error: e.name };
    }
    combos++;
    const d = want.error || got.error ? (want.error && got.error ? null : `python ${want.error || 'ok'} vs ts ${got.error || 'ok'}`) : diff(got.ok, want.ok);
    if (d) fails.push(`${fn}: ${d}`);
    else same++;
  }
  const fn = PRIMARY[name];
  const detail = fn && py.fixtures[name][fn].ok !== undefined ? `${fn}: ${summary(fn, py.fixtures[name][fn].ok)}` : '';
  check(`parity ${name}.json (all ${Object.keys(PARSERS).length} parsers)`, !fails.length, fails.length ? fails.join(' | ') : detail);
}
check('parity match_score cases', !diff(MATCH_CASES.map((c) => E.matchScore(...c)), py.extra.match), JSON.stringify(py.extra.match.map((x) => +x.toFixed(3))));
check('parity parse_duration cases', !diff(DURATIONS.map((t) => E.parseDuration(t)), py.extra.duration));
check('parity best_thumbnail cases', !diff(THUMBS.map((t) => E.bestThumbnail(t)), py.extra.thumb));

// ---------- 2. live ----------
if (process.env.OFFLINE !== '1') {
  const it = new E.InnerTube();
  const catalog = new E.Catalog(it);
  const audio = new E.AudioResolver(it);
  const lyrics = new E.DeviceLyricsProvider(it, audio);
  const live = async (name, fn) => {
    const t0 = Date.now();
    try {
      const [ok, detail] = await fn();
      check(name, ok, `${detail} (${Date.now() - t0} ms)`);
    } catch (e) {
      check(name, false, `${e.code || e.name}: ${e.message}`);
    }
  };
  const isTrackJson = (t) => ['videoId', 'title', 'artists', 'album', 'durationS', 'thumbnails', 'videoType', 'isLive', 'isExplicit', 'plays']
    .every((k) => k in t) && Object.keys(t).length === 10;

  let vd;
  await live('visitorData (single-flight)', async () => {
    const [a, b, c] = await Promise.all([it.visitorData(), it.visitorData(), it.visitorData()]);
    vd = a;
    return [!!a && a === b && b === c, `${String(a).slice(0, 12)}…`];
  });

  let song;
  await live('search "arijit singh" songs', async () => {
    const r = await catalog.search('arijit singh', 'songs');
    song = r.tracks[0];
    return [r.tracks.length >= 10 && r.tracks.every(isTrackJson) && !!r.continuation && r.shelves.length === 0,
      `${r.tracks.length} tracks, first "${song?.title}" by ${song?.artists.map((a) => a.name).join(', ')}`];
  });
  await live('search continuation', async () => {
    const first = await catalog.search('arijit singh', 'songs');
    const r = await catalog.search('arijit singh', 'songs', first.continuation);
    return [r.tracks.length > 0, `${r.tracks.length} more tracks`];
  });
  await live('search (all) shelves', async () => {
    const r = await catalog.search('arijit singh');
    return [r.shelves.length >= 3 && r.collections.length > 0, `${r.shelves.length} shelves: ${r.shelves.map((s) => s.title).slice(0, 5).join(' | ')}`];
  });
  await live('suggestions', async () => {
    const r = await catalog.suggestions('arijit');
    return [r.length > 0, r.slice(0, 4).join(' | ')];
  });
  await live('home >= 8 shelves', async () => {
    const r = await catalog.home();
    return [r.sections.length >= 8, `${r.sections.length} shelves: ${r.sections.map((s) => s.title).slice(0, 5).join(' | ')}, cont=${!!r.continuation}`];
  });

  let albumId;
  let artistId = song?.artists.find((a) => a.browseId)?.browseId;
  await live('album', async () => {
    const s = await catalog.search('arijit singh', 'albums');
    albumId = s.collections.find((c) => c.browseId.startsWith('MPRE'))?.browseId;
    const r = await catalog.album(albumId);
    return [r.tracks.length > 0 && !!r.header.title && r.tracks.every(isTrackJson), `"${r.header.title}" ${r.header.year || ''}, ${r.tracks.length} tracks`];
  });
  await live('artist', async () => {
    const r = await catalog.artist(artistId);
    return [r.sections.length >= 3 && !!r.header.title, `"${r.header.title}", ${r.sections.length} shelves, radio=${!!r.radioPlaylistId}`];
  });
  await live('playlist', async () => {
    const s = await catalog.search('bollywood hits', 'playlists');
    const p = s.collections[0];
    const r = await catalog.playlist(p.browseId);
    return [r.tracks.length > 0, `"${r.header.title}", ${r.tracks.length} tracks, cont=${!!r.continuation}`];
  });
  await live('queue (radio + continuation)', async () => {
    const r = await catalog.queue(song.videoId);
    const more = r.continuation ? await catalog.queue(song.videoId, r.playlistId, r.continuation) : { tracks: [] };
    return [r.tracks.length > 5 && r.isRadio && more.tracks.length > 0,
      `${r.tracks.length} + ${more.tracks.length} tracks, playlistId ${r.playlistId}, lyricsTab=${!!r.lyricsBrowseId}`];
  });
  await live('song', async () => {
    const r = await catalog.song(song.videoId);
    return [r.videoId === song.videoId && isTrackJson(r), `"${r.title}" ${r.durationS}s`];
  });
  await live('match("Tum Hi Ho", "Arijit Singh", 262)', async () => {
    const r = await catalog.match('Tum Hi Ho', 'Arijit Singh', 262);
    return [/tum hi ho/i.test(r.title), `${r.videoId} "${r.title}" ${r.durationS}s`];
  });
  await live('lyrics', async () => {
    const r = await lyrics.find(song.videoId);
    return [r === null || (r.provider === 'YOUTUBE' && r.lines.length > 0), r ? `${r.syncType}, ${r.lines.length} lines via ${r.providerId}` : 'none for this song'];
  });

  // audio: 3 videos, Range at start / middle / end
  const ids = [song?.videoId];
  try {
    const more = await catalog.search('kesariya', 'songs');
    ids.push(more.tracks[0]?.videoId);
    const home = await catalog.home();
    ids.push(home.sections.flatMap((s) => s.tracks).find((t) => !ids.includes(t.videoId))?.videoId);
  } catch { /* checked below */ }
  const range = async (url, from, to) => {
    let r = await fetch(url, { headers: { Range: `bytes=${from}-${to}` }, redirect: 'manual' });
    const hops = [r.status];
    for (let i = 0; i < 3 && r.status >= 300 && r.status < 400; i++) {
      r = await fetch(new URL(r.headers.get('location'), url), { headers: { Range: `bytes=${from}-${to}` }, redirect: 'manual' });
      hops.push(r.status);
    }
    const n = (await r.arrayBuffer()).byteLength;
    return { ok: r.status === 206 && n === to - from + 1, hops: hops.join('→') };
  };
  for (const id of ids.filter(Boolean).slice(0, 3)) {
    await live(`audio ${id}`, async () => {
      const s = await audio.resolve(id, 'normal');
      const len = s.contentLength;
      const parts = [await range(s.url, 0, 1023), await range(s.url, Math.floor(len / 2), Math.floor(len / 2) + 1023), await range(s.url, len - 1024, len - 1)];
      const again = await audio.resolve(id, 'normal'); // cached until expire
      const high = await audio.resolve(id, 'high');
      return [parts.every((p) => p.ok) && again.url === s.url,
        `itag ${s.itag} ${s.mimeType.split(';')[0]}, ${Math.round(len / 1024)} KB, expires in ${Math.round((s.expiresAt - Date.now()) / 60000)} min, ranges ${parts.map((p) => p.hops).join(' / ')}, high=itag ${high.itag}`];
    });
  }
  await live('audio dedupes concurrent requests', async () => {
    audio.invalidate(ids[0]);
    let calls = 0;
    const orig = it.player.bind(it);
    it.player = (v) => (calls++, orig(v));
    await Promise.all([audio.resolve(ids[0]), audio.resolve(ids[0]), audio.resolve(ids[0], 'low')]);
    it.player = orig;
    return [calls === 1, `${calls} /player call for 3 resolves`];
  });
  await live('bad video id -> UNAVAILABLE', async () => {
    try {
      await audio.resolve('aaaaaaaaaaa');
      return [false, 'resolved?'];
    } catch (e) {
      return [e.code === 'UNAVAILABLE', `${e.code} ${e.status}: ${e.message}`];
    }
  });
}

const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed${failed ? `, ${failed} FAILED` : ''}`);
process.exit(failed ? 1 : 0);
