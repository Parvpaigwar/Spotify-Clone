// Cheap tags for files picked on the website / older APKs ("On this phone" without the plugin): an ID3v2 tag at the
// start of an MP3 (v2.2 / 2.3 / 2.4: title, artist, album, front cover). Only the tag's bytes are read (≤ 2 MB);
// anything else (M4A, FLAC, OGG, a broken tag) → null and the page falls back to the file name.

export interface FileTags {
  title?: string;
  artist?: string;
  album?: string;
  picture?: { mime: string; data: Uint8Array };
}

const MAX_TAG = 2 * 1024 * 1024;

const syncsafe = (b: Uint8Array, o: number) => ((b[o] & 0x7f) << 21) | ((b[o + 1] & 0x7f) << 14) | ((b[o + 2] & 0x7f) << 7) | (b[o + 3] & 0x7f);
const be32 = (b: Uint8Array, o: number) => ((b[o] << 24) >>> 0) + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3];
const be24 = (b: Uint8Array, o: number) => (b[o] << 16) + (b[o + 1] << 8) + b[o + 2];

function decodeText(enc: number, bytes: Uint8Array): string {
  try {
    let label = 'latin1';
    if (enc === 1) label = 'utf-16'; // with a BOM
    else if (enc === 2) label = 'utf-16be';
    else if (enc === 3) label = 'utf-8';
    return new TextDecoder(label).decode(bytes).replace(/\0+$/, '').split('\0')[0].trim();
  } catch {
    return '';
  }
}

/** Index of the end of a text in `enc` starting at `from` (the 0 / 00 terminator). */
function textEnd(enc: number, b: Uint8Array, from: number): number {
  if (enc === 1 || enc === 2) {
    for (let i = from; i + 1 < b.length; i += 2) if (b[i] === 0 && b[i + 1] === 0) return i;
    return b.length;
  }
  const i = b.indexOf(0, from);
  return i < 0 ? b.length : i;
}

/** The tags of an ID3v2-tagged file, or null. */
export async function readTags(file: Blob): Promise<FileTags | null> {
  try {
    const head = new Uint8Array(await file.slice(0, 10).arrayBuffer());
    if (head.length < 10 || head[0] !== 0x49 || head[1] !== 0x44 || head[2] !== 0x33) return null; // "ID3"
    const version = head[3];
    if (version < 2 || version > 4) return null;
    const size = syncsafe(head, 6);
    const b = new Uint8Array(await file.slice(10, 10 + Math.min(size, MAX_TAG)).arrayBuffer());
    return parseFrames(b, version, head[5]);
  } catch {
    return null;
  }
}

function parseFrames(b: Uint8Array, version: number, flags: number): FileTags {
  const tags: FileTags = {};
  let o = 0;
  if (version >= 3 && flags & 0x40 && b.length > 4) {
    // extended header: skip it
    o = version === 4 ? syncsafe(b, 0) : be32(b, 0) + 4;
  }
  const idLen = version === 2 ? 3 : 4;
  const headLen = version === 2 ? 6 : 10;
  while (o + headLen <= b.length) {
    const id = String.fromCharCode(...b.subarray(o, o + idLen));
    if (!/^[A-Z0-9]+$/.test(id)) break; // padding
    const len = version === 2 ? be24(b, o + 3) : version === 4 ? syncsafe(b, o + 4) : be32(b, o + 4);
    const start = o + headLen;
    const end = start + len;
    if (len <= 0 || end > b.length) break;
    const body = b.subarray(start, end);
    const enc = body[0];
    switch (id) {
      case 'TIT2':
      case 'TT2':
        tags.title = decodeText(enc, body.subarray(1)) || tags.title;
        break;
      case 'TPE1':
      case 'TP1':
        tags.artist = decodeText(enc, body.subarray(1)).replace(/\//g, ', ') || tags.artist;
        break;
      case 'TALB':
      case 'TAL':
        tags.album = decodeText(enc, body.subarray(1)) || tags.album;
        break;
      case 'APIC':
      case 'PIC': {
        if (tags.picture) break;
        let p = 1;
        let mime: string;
        if (id === 'PIC') {
          const fmt = String.fromCharCode(...body.subarray(1, 4)).toLowerCase();
          mime = fmt === 'png' ? 'image/png' : 'image/jpeg';
          p = 4;
        } else {
          const mEnd = body.indexOf(0, 1);
          if (mEnd < 0) break;
          mime = new TextDecoder('latin1').decode(body.subarray(1, mEnd)) || 'image/jpeg';
          if (!mime.includes('/')) mime = `image/${mime.toLowerCase() === 'png' ? 'png' : 'jpeg'}`;
          p = mEnd + 1;
        }
        p += 1; // picture type
        p = textEnd(enc, body, p) + (enc === 1 || enc === 2 ? 2 : 1); // description
        if (p < body.length) tags.picture = { mime, data: body.slice(p) };
        break;
      }
    }
    o = end;
  }
  return tags;
}

/** "Artist - Title.mp3" → {artist, title}; "Title.mp3" → {title}. */
export function tagsFromName(name: string): { title: string; artist: string } {
  const base = name.replace(/\.[a-z0-9]{1,5}$/i, '').replace(/_/g, ' ').trim();
  const m = /^(.+?)\s+[-–—]\s+(.+)$/.exec(base);
  return m ? { artist: m[1].trim(), title: m[2].trim() } : { title: base || name, artist: '' };
}
