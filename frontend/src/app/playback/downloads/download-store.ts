// Offline downloads, storage (2026-12-05): everything lives INSIDE the WebView, on the listener's device, in
// IndexedDB (database "marrowDownloads"). No server, no native plugin (so it ships as a live web update):
//  - "meta":   one record per downloaded song (title, artists, album, length, size, format, when) = the index,
//              read whole at startup (small: a few hundred bytes per song)
//  - "audio":  the song's audio as ONE Blob (AAC/m4a or Opus/webm, exactly the bytes the catalog served)
//  - "covers": a small cover picture as a Blob (so the Downloads page has covers offline too)
// Blobs in IndexedDB are stored as files by Chrome / the Android WebView, so a 4 MB song costs 4 MB.
// The browser may clear this storage under pressure unless it is "persistent" (navigator.storage.persist(),
// asked once at the first download).

export interface DownloadMeta {
  id: string; // the download key: "yt:<videoId>" (catalog) or "own:<n>" (Marrow's own files)
  videoId: string; // '' for Marrow's own songs
  /** Marrow's own songs: the song's id in songsLS (a number) and the file it was downloaded from */
  songId?: string | number;
  url?: string;
  name: string;
  singer: string;
  artists?: { name: string; browseId: string | null }[];
  album?: { name: string; browseId: string | null } | null;
  duration?: number;
  image: string; // the cover's network address (used online; offline the stored cover blob)
  size: number; // audio bytes
  coverSize: number;
  mime: string;
  itag: number;
  at: number; // downloaded (unix ms)
}

const DB = 'marrowDownloads';
const VERSION = 1;
let opening: Promise<IDBDatabase> | null = null;

const req = <T>(r: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });

const done = (tx: IDBTransaction): Promise<void> =>
  new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction failed'));
  });

export function openDb(): Promise<IDBDatabase> {
  if (opening) return opening;
  opening = new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === 'undefined') return reject(new Error('No IndexedDB here'));
    const r = indexedDB.open(DB, VERSION);
    r.onupgradeneeded = () => {
      const db = r.result;
      for (const store of ['meta', 'audio', 'covers']) if (!db.objectStoreNames.contains(store)) db.createObjectStore(store);
    };
    r.onsuccess = () => {
      const db = r.result;
      db.onversionchange = () => {
        db.close();
        opening = null;
      };
      resolve(db);
    };
    r.onerror = () => reject(r.error);
    r.onblocked = () => reject(new Error('IndexedDB blocked'));
  });
  opening.catch(() => (opening = null));
  return opening;
}

export const store = {
  async all(): Promise<DownloadMeta[]> {
    const db = await openDb();
    return req(db.transaction('meta').objectStore('meta').getAll()) as Promise<DownloadMeta[]>;
  },

  /** Audio + cover + index entry in one transaction: either the song is fully downloaded or not at all. */
  async put(meta: DownloadMeta, audio: Blob, cover: Blob | null): Promise<void> {
    const db = await openDb();
    const tx = db.transaction(['meta', 'audio', 'covers'], 'readwrite');
    tx.objectStore('audio').put(audio, meta.id);
    if (cover) tx.objectStore('covers').put(cover, meta.id);
    else tx.objectStore('covers').delete(meta.id);
    tx.objectStore('meta').put(meta, meta.id);
    await done(tx);
  },

  async audio(id: string): Promise<Blob | null> {
    const db = await openDb();
    return ((await req(db.transaction('audio').objectStore('audio').get(id))) as Blob) || null;
  },

  async cover(id: string): Promise<Blob | null> {
    const db = await openDb();
    return ((await req(db.transaction('covers').objectStore('covers').get(id))) as Blob) || null;
  },

  /** A cover fetched later (it failed at download time). */
  async putCover(meta: DownloadMeta, cover: Blob): Promise<void> {
    const db = await openDb();
    const tx = db.transaction(['meta', 'covers'], 'readwrite');
    tx.objectStore('covers').put(cover, meta.id);
    tx.objectStore('meta').put(meta, meta.id);
    await done(tx);
  },

  async remove(ids: string[]): Promise<void> {
    const db = await openDb();
    const tx = db.transaction(['meta', 'audio', 'covers'], 'readwrite');
    for (const id of ids) for (const s of ['meta', 'audio', 'covers']) tx.objectStore(s).delete(id);
    await done(tx);
  },
};
