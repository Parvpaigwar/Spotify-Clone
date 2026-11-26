// Matching rules for "the same song on Audius" (no browser APIs here, so it can also run in Node for checks).
//
// The one hard rule: a match must be uploaded by the ARTIST'S OWN VERIFIED Audius account
// (user.is_verified AND its name/handle is one of the song's credited artists). Re-uploads by fans or
// other accounts are never used, and there is no "best fuzzy match" fallback: no verified upload = no match.
// On top of that: same title (after normalising), same length (±5 s when the iTunes length is known),
// and the track must be openly streamable (not gated / premium / deleted / unlisted).

// ---------- text normalising ----------

// Devanagari (Hindi) and Gurmukhi (Punjabi) → rough Latin, so "केसरिया" can meet "Kesariya".
// The phonetic fold below irons out the rest (aa/a, ee/i, sh/s…).
const INDIC = {
    // Devanagari vowels, then vowel signs (matras)
    "अ": "a", "आ": "aa", "इ": "i", "ई": "ii", "उ": "u", "ऊ": "uu", "ऋ": "ri", "ए": "e", "ऐ": "ai", "ओ": "o", "औ": "au",
    "ा": "aa", "ि": "i", "ी": "ii", "ु": "u", "ू": "uu", "ृ": "ri", "े": "e", "ै": "ai", "ो": "o", "ौ": "au",
    "ं": "n", "ँ": "n", "ः": "h",
    // Gurmukhi vowels, signs, nasals
    "ਅ": "a", "ਆ": "aa", "ਇ": "i", "ਈ": "ii", "ਉ": "u", "ਊ": "uu", "ਏ": "e", "ਐ": "ai", "ਓ": "o", "ਔ": "au",
    "ਾ": "aa", "ਿ": "i", "ੀ": "ii", "ੁ": "u", "ੂ": "uu", "ੇ": "e", "ੈ": "ai", "ੋ": "o", "ੌ": "au",
    "ਂ": "n", "ੰ": "n", "ੲ": "", "ੳ": "",
};
const CONSONANTS = {
    "क": "k", "ख": "kh", "ग": "g", "घ": "gh", "ङ": "n", "च": "ch", "छ": "chh", "ज": "j", "झ": "jh", "ञ": "n",
    "ट": "t", "ठ": "th", "ड": "d", "ढ": "dh", "ण": "n", "त": "t", "थ": "th", "द": "d", "ध": "dh", "न": "n",
    "प": "p", "फ": "ph", "ब": "b", "भ": "bh", "म": "m", "य": "y", "र": "r", "ल": "l", "व": "v",
    "श": "sh", "ष": "sh", "स": "s", "ह": "h",
    "क़": "q", "ख़": "kh", "ग़": "g", "ज़": "z", "ड़": "r", "ढ़": "rh", "फ़": "f", "य़": "y",
    "ਕ": "k", "ਖ": "kh", "ਗ": "g", "ਘ": "gh", "ਙ": "n", "ਚ": "ch", "ਛ": "chh", "ਜ": "j", "ਝ": "jh", "ਞ": "n",
    "ਟ": "t", "ਠ": "th", "ਡ": "d", "ਢ": "dh", "ਣ": "n", "ਤ": "t", "ਥ": "th", "ਦ": "d", "ਧ": "dh", "ਨ": "n",
    "ਪ": "p", "ਫ": "ph", "ਬ": "b", "ਭ": "bh", "ਮ": "m", "ਯ": "y", "ਰ": "r", "ਲ": "l", "ਵ": "v", "ੜ": "r",
    "ਸ": "s", "ਹ": "h", "ਸ਼": "sh", "ਖ਼": "kh", "ਗ਼": "g", "ਜ਼": "z", "ਫ਼": "f", "ਲ਼": "l",
};
const NUKTA = { "क": "q", "ख": "kh", "ग": "g", "ज": "z", "ड": "r", "ढ": "rh", "फ": "f", "ਸ": "sh", "ਖ": "kh", "ਗ": "g", "ਜ": "z", "ਫ": "f", "ਲ": "l" };
const VIRAMA = /[्੍]/;
const SIGN = /[ािीुूृेैोौਾਿੀੁੂੇੈੋੌ]/;

const transliterate = (text) => {
    if (!/[ऀ-ॿ਀-੿]/.test(text)) return text;
    const chars = [...text.normalize("NFC")];
    let out = "";
    for (let i = 0; i < chars.length; i++) {
        const c = chars[i];
        let latin = CONSONANTS[c];
        if (latin !== undefined) {
            if (/[़਼]/.test(chars[i + 1] || "")) {
                latin = NUKTA[c] ?? latin;
                i++;
            }
            const next = chars[i + 1] || "";
            out += latin;
            if (VIRAMA.test(next)) i++; // no vowel
            else if (!SIGN.test(next) && /[ऀ-ॿ਀-੿]/.test(next) && next !== "ੱ") out += "a"; // inherent "a"
            // (word-final "a" is dropped: "दिल" → "dil")
            continue;
        }
        if (c === "ੱ" || /[़਼]/.test(c)) continue; // addak (doubling) / stray nukta
        out += INDIC[c] ?? c;
    }
    return out;
};

// One word → a spelling-insensitive key: "Vey"/"Ve", "Ishq"/"Isq", "Dill"/"Dil", "Jaana"/"Jana", "Teri"/"Tèri"…
const foldWord = (w) =>
    w
        .replace(/ph/g, "f")
        .replace(/chh/g, "ch")
        .replace(/([kgjtdbcs])h/g, "$1") // kh gh jh th dh bh ch sh → plain
        .replace(/w/g, "v")
        .replace(/q/g, "k")
        .replace(/z/g, "j")
        .replace(/ee|ii/g, "i")
        .replace(/oo|uu/g, "u")
        .replace(/(.)\1+/g, "$1") // aa → a, dill → dil
        .replace(/([aeiou])[yh]$/, "$1"); // vey → ve, allah → alla

// Text → list of plain words (scripts transliterated, accents removed, lower-case)
const words = (text = "") =>
    transliterate(String(text))
        .normalize("NFKD")
        .replace(/\p{M}/gu, "")
        .toLowerCase()
        .replace(/&/g, " and ")
        .split(/[^\p{L}\p{N}]+/u)
        .filter(Boolean);

export const foldKey = (text) => words(text).map(foldWord).join("");
// Same without vowels: catches "Dhadkan"/"धड़कन"-style differences. Only used together with a length check.
const skeleton = (key) => key.replace(/[aeiou]/g, "");

// ---------- titles ----------

// Bracketed / dashed bits that don't change which recording it is ("(From "Film")", "(feat. X)", "- Official Audio")
const JUNK = /\b(from|feat|ft|featuring|prod|official|audio|video|lyrics?|lyrical|visuali[sz]er|remaster(ed)?|full song|original mix|explicit|music video)\b/i;
// …unless they name a different version (those must match on both sides)
const VERSION = /\b(remix|live|acoustic|instrumental|version|edit|slowed|reverb|sped|cover|karaoke|unplugged|reprise|lofi|lo-fi|mashup|vip|flip|bootleg|extended)\b/i;
const JUNK_WORDS = /^(official|audio|video|lyrics?|lyrical|visuali[sz]er|remaster(ed)?|hd|hq|4k|full|song|music|explicit|clean|new|\d{4})$/i;
const stripFeat = (text) => text.replace(/\s+(feat\.?|ft\.?|featuring)\s.*$/i, "");
const dropJunkBrackets = (title) =>
    String(title).replace(/[([{【「][^)\]}】」]*[)\]}】」]/g, (part) => (JUNK.test(part) && !VERSION.test(part) ? " " : part));

// Title → its parts. "Dillon Francis - Real Love (feat. X) - Official Audio" → ["Real Love"]
// `artists`: folded artist keys; a part that is just an artist name (or list of them) is dropped.
const titleParts = (title = "", artists = []) => {
    const parts = dropJunkBrackets(title)
        .split(/\s+[-–—]\s+|\s*\|\s*/)
        .map((p) => stripFeat(p).trim())
        .filter((p) => p && !p.split(/\s+/).every((w) => JUNK_WORDS.test(w)))
        .filter((p) => !artists.includes(foldKey(p)) && !isArtistList(p, artists));
    return parts.length ? parts : [stripFeat(dropJunkBrackets(title))];
};
const isArtistList = (text, artists) => {
    const names = splitArtists(text).map(foldKey);
    return names.length > 1 && names.every((n) => artists.includes(n));
};

// ---------- artists ----------

// "Pritam, Arijit Singh & Amitabh Bhattacharya" → ["Pritam", "Arijit Singh", "Amitabh Bhattacharya"]
export const splitArtists = (singer = "") =>
    String(singer)
        .split(/\s*(?:,|&|\+|\/|;|\bx\b|\band\b|\bwith\b|\bvs\.?|\bfeat\.?|\bft\.?|\bfeaturing\b)\s*/i)
        .map((s) => s.trim())
        .filter(Boolean);

// Every credited artist of a song: the singer field plus "(feat. Y)" in the title
export const creditedArtists = (song) => {
    const fromTitle = [...String(song.name ?? "").matchAll(/[([](?:feat\.?|ft\.?|featuring|with)\s+([^)\]]+)[)\]]/gi)].map((m) => m[1]);
    const all = [song.singer, ...fromTitle].flatMap(splitArtists);
    const seen = new Set();
    return all.filter((a) => {
        const key = foldKey(a);
        if (!key || seen.has(key)) return false;
        seen.add(key);
        return true;
    });
};

// Does this Audius account belong to this artist? The HANDLE (unique, can't be copied) must be the artist's
// name, optionally decorated ("karanaujlaofficial", "therealX", "Xmusic"). The display name alone never counts:
// a verified joke account "Ed Sheeeeran" (@mattetti) exists, and the fold would make it equal "Ed Sheeran".
const HANDLE_DECOR = /^(the|real|iam|its|official|thereal)|(official|music|musik|offical|hq|tv|live)$/g;
const plain = (text) => words(text).join("");
export const accountIsArtist = (user, artist) => {
    const keys = [plain(artist), foldKey(artist)].filter((k) => k.length >= 2);
    if (!keys.length) return false;
    const handle = plain(user.handle);
    const handles = [handle, handle.replace(HANDLE_DECOR, ""), foldKey(user.handle), foldKey(user.handle).replace(HANDLE_DECOR, "")];
    return handles.some((h) => keys.includes(h));
};

// ---------- the checks ----------

const DURATION_SLACK = 5; // seconds

export const playableTrack = (t) =>
    t &&
    t.is_streamable !== false &&
    !t.is_delete &&
    t.is_available !== false &&
    !t.is_unlisted &&
    !t.is_stream_gated &&
    !t.stream_conditions &&
    t.access?.stream !== false &&
    !t.user?.is_deactivated;

// Is Audius track `t` the same recording as song { name, singer, duration }, uploaded by that artist's verified account?
export const isVerifiedMatch = (song, t) => {
    if (!playableTrack(t) || t.user?.is_verified !== true) return false;
    const artists = creditedArtists(song);
    if (!artists.some((a) => accountIsArtist(t.user, a))) return false; // uploader must BE a credited artist
    if (song.duration && Math.abs((t.duration || 0) - song.duration) > DURATION_SLACK) return false;

    const artistKeys = [...artists.map(foldKey), foldKey(t.user.name), foldKey(t.user.handle)];
    // Our title as a whole; theirs as a whole or any one part ("Film | Song | Artist" uploads)
    const wanted = titleParts(song.name, artistKeys).map(foldKey).join("");
    const parts = titleParts(t.title, artistKeys).map(foldKey).filter(Boolean);
    const theirs = [parts.join(""), ...parts];
    if (!wanted) return false;
    if (theirs.includes(wanted)) return true;
    // vowel-free comparison only when the length confirms it and the title is long enough to mean something
    return Boolean(song.duration) && skeleton(wanted).length >= 4 && theirs.map(skeleton).includes(skeleton(wanted));
};

// ---------- the lookup (fetching injected, so it runs in the browser or Node) ----------
// getJson(path, params) → parsed JSON from the Audius API. Returns { audiusId, title, artist, duration } or null.

// Verified Audius accounts that belong to this artist (one users/search per artist; cache it outside)
export const findArtistAccounts = async (artist, getJson) => {
    const { data = [] } = await getJson("/v1/users/search", { query: artist });
    return data
        .filter((u) => u.is_verified === true && !u.is_deactivated && accountIsArtist(u, artist))
        .map((u) => ({ id: u.id, handle: u.handle, name: u.name }));
};

const cleanQueryTitle = (name = "") => stripFeat(dropJunkBrackets(name)).replace(/\s+/g, " ").trim();

// accountsFor(artist) → Promise<[{id, handle, name}]> (cached by the caller)
export const findMatch = async (song, { getJson, accountsFor }) => {
    const artists = creditedArtists(song).slice(0, 4);
    const accounts = (await Promise.all(artists.map(accountsFor))).flat(); // in parallel: a play waits for one round trip
    if (accounts.length === 0) return null; // no credited artist has a verified Audius account: nothing to search
    const ids = new Set(accounts.map((a) => a.id));
    const title = cleanQueryTitle(song.name);

    // Search "<title> <artist>" (and plain "<title>" once if that finds nothing), keep only uploads by those accounts
    const queries = [...new Set([...accounts.slice(0, 2).map((a) => `${title} ${a.name}`), title])];
    for (const query of queries) {
        const { data = [] } = await getJson("/v1/tracks/search", { query });
        const hits = data
            .filter((t) => ids.has(t.user?.id) && isVerifiedMatch(song, t))
            .sort((a, b) => Math.abs(a.duration - (song.duration || a.duration)) - Math.abs(b.duration - (song.duration || b.duration)));
        if (hits[0]) return { audiusId: hits[0].id, title: hits[0].title, artist: hits[0].user.name, duration: hits[0].duration };
    }
    return null;
};
