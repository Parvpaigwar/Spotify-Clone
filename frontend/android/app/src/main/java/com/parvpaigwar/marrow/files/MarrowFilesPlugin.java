package com.parvpaigwar.marrow.files;

import android.Manifest;
import android.app.Activity;
import android.content.ContentResolver;
import android.content.ContentUris;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.UriPermission;
import android.database.Cursor;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.DocumentsContract;
import android.provider.MediaStore;
import android.util.Base64;
import android.util.Log;
import androidx.activity.result.ActivityResult;
import androidx.annotation.RequiresApi;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.json.JSONObject;

/**
 * Marrow's downloads as REAL FILES on the phone (2026-12-14). JS side: frontend/src/app/playback/downloads/
 * download-files.ts + downloads.service.ts (flow in Claude.md, "Downloads as files on the phone").
 *
 * Why: downloads used to live only in the WebView's IndexedDB, which is app data: an uninstall / reinstall (or
 * "Clear storage", or the WebView evicting non-persistent storage) wipes them. Files in shared storage survive all
 * of that and are visible to other music players.
 *
 * Where: the DEFAULT folder is Music/Marrow Music/ (Android 10+: MediaStore with RELATIVE_PATH, no permission for
 * the app's own files; Android 6-9: the public Music directory with WRITE_EXTERNAL_STORAGE, maxSdkVersion 28), or
 * a folder the listener picks (Storage Access Framework tree + persistable permission).
 *
 * Index: "Marrow Music.m3u" in the folder = a real playlist of the downloads (other players show it) whose
 * "#MARROW:{json}" comment lines carry each song's metadata, so the app can rebuild its Downloads list after a
 * reinstall / cleared data. (A .json can't live in Music/: MediaStore only takes audio / playlist types there.)
 *
 *   folder() → {kind: default|custom, id, label}
 *   chooseFolder() → folder info (SAF picker, opens at Music/Marrow Music). Errors: CANCELLED, NO_ACCESS
 *   useDefaultFolder() → folder info
 *   ensureAccess() → {granted}     Android ≤ 9 + default folder: asks WRITE_EXTERNAL_STORAGE once; else granted
 *   fetch({key, url, total?, restart?, headers?}) → {size, total}
 *       downloads url (https only) into a private part file in 1 MB ranges (the phone's own network = the same IP
 *       that resolved the link), continuing from the part's length unless restart. event "progress"
 *       {key, received, total}. Errors: BAD_URL, HTTP_<code> (data.received), NETWORK, SHORT, EMPTY, CANCELLED,
 *       NO_SPACE
 *   appendPart({key, data (base64), reset?}) → {size}       (moving old IndexedDB downloads into files)
 *   discardPart({key}), cancel({key})
 *   commit({key, fileName, mime, meta}) → {key, uri, name, size, folder}
 *       moves the part into the current folder as a unique "Artist - Title.ext" and records it in the index
 *   list() → {entries: [{key, uri, name, size, folder, meta}], scanned: [folder ids], folder}
 *       every readable folder (default + every picked folder still granted); index entries whose file is gone are
 *       dropped from the index. A folder is in `scanned` only when its index could be read.
 *   read({uri, offset, length}) → {data (base64), read}   playback: JS builds a blob: URL from the chunks
 *   remove({key, uri, folder}) → {deleted}
 */
@CapacitorPlugin(
    name = "MarrowFiles",
    permissions = { @Permission(strings = { Manifest.permission.WRITE_EXTERNAL_STORAGE }, alias = "storage") }
)
public class MarrowFilesPlugin extends Plugin {

    private static final String TAG = "MarrowFiles";
    private static final String PREFS = "marrow_files";
    private static final String KEY_TREE = "treeUri";
    private static final String FOLDER_NAME = "Marrow Music";
    private static final String INDEX_NAME = "Marrow Music.m3u";
    private static final String DEFAULT_ID = "default";
    private static final int CHUNK = 1024 * 1024;
    private static final int CONNECT_TIMEOUT_MS = 15000;
    private static final int READ_TIMEOUT_MS = 30000;
    private static final long PROGRESS_EVERY_MS = 200;
    private static final int MAX_READ = 4 * 1024 * 1024;

    private final ExecutorService net = Executors.newFixedThreadPool(2);
    private final ExecutorService io = Executors.newSingleThreadExecutor(); // commits / index writes, in order
    private final ExecutorService reader = Executors.newSingleThreadExecutor(); // playback reads never wait on io
    private final ConcurrentHashMap<String, AtomicBoolean> cancels = new ConcurrentHashMap<>();
    private final Object partLock = new Object();

    // ---------- folders ----------

    /** One place downloads can live. */
    interface Folder {
        String id();

        String kind();

        String label();

        /** display name (lower case) → child */
        Map<String, Child> children() throws Exception;

        Uri create(String name, String mime) throws Exception;

        /** the real display name after create (providers may rename) */
        String nameOf(Uri uri, String fallback);

        void finish(Uri uri);

        boolean delete(Uri uri);

        /** the index file, or null when there is none (or it can't be seen) */
        Uri findIndex() throws Exception;

        Uri createIndex() throws Exception;
    }

    static final class Child {

        final String name;
        final Uri uri;
        final long size;

        Child(String name, Uri uri, long size) {
            this.name = name;
            this.uri = uri;
            this.size = size;
        }
    }

    private ContentResolver resolver() {
        return getContext().getContentResolver();
    }

    private SharedPreferences prefs() {
        return getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    /** The folder new downloads go to. A picked folder whose permission is gone falls back to the default. */
    private Folder currentFolder() {
        String tree = prefs().getString(KEY_TREE, null);
        if (tree != null) {
            Uri uri = Uri.parse(tree);
            if (hasTreePermission(uri)) return new TreeFolder(uri);
            prefs().edit().remove(KEY_TREE).apply();
        }
        return defaultFolder();
    }

    private Folder defaultFolder() {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q ? new MediaStoreFolder() : new LegacyFolder();
    }

    private Folder folderById(String id) {
        if (id == null || DEFAULT_ID.equals(id)) return defaultFolder();
        return new TreeFolder(Uri.parse(id));
    }

    private boolean hasTreePermission(Uri tree) {
        for (UriPermission p : resolver().getPersistedUriPermissions()) {
            if (p.getUri().equals(tree) && p.isReadPermission() && p.isWritePermission()) return true;
        }
        return false;
    }

    /** default + every picked folder that is still granted */
    private List<Folder> knownFolders() {
        List<Folder> out = new ArrayList<>();
        out.add(defaultFolder());
        Set<String> seen = new HashSet<>();
        for (UriPermission p : resolver().getPersistedUriPermissions()) {
            Uri u = p.getUri();
            List<String> seg = u.getPathSegments();
            boolean tree = seg.size() >= 2 && "tree".equals(seg.get(0)); // (DocumentsContract.isTreeUri is API 24)
            if (!p.isReadPermission() || !tree || !seen.add(u.toString())) continue;
            out.add(new TreeFolder(u));
        }
        return out;
    }

    private JSObject info(Folder f) {
        JSObject o = new JSObject();
        o.put("kind", f.kind());
        o.put("id", f.id());
        o.put("label", f.label());
        return o;
    }

    /** Android 10+: Music/Marrow Music through MediaStore (own files need no permission). */
    @RequiresApi(Build.VERSION_CODES.Q)
    final class MediaStoreFolder implements Folder {

        private final String rel = Environment.DIRECTORY_MUSIC + "/" + FOLDER_NAME + "/";

        private Uri audio() {
            return MediaStore.Audio.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY);
        }

        private Uri files() {
            return MediaStore.Files.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY);
        }

        public String id() {
            return DEFAULT_ID;
        }

        public String kind() {
            return "default";
        }

        public String label() {
            return Environment.DIRECTORY_MUSIC + "/" + FOLDER_NAME;
        }

        public Map<String, Child> children() {
            Map<String, Child> out = new HashMap<>();
            String[] cols = { MediaStore.MediaColumns._ID, MediaStore.MediaColumns.DISPLAY_NAME, MediaStore.MediaColumns.SIZE };
            try (
                Cursor c = resolver().query(files(), cols, MediaStore.MediaColumns.RELATIVE_PATH + "=?", new String[] { rel }, null)
            ) {
                while (c != null && c.moveToNext()) {
                    String name = c.getString(1);
                    if (name == null) continue;
                    out.put(name.toLowerCase(Locale.ROOT), new Child(name, ContentUris.withAppendedId(files(), c.getLong(0)), c.getLong(2)));
                }
            }
            return out;
        }

        public Uri create(String name, String mime) throws Exception {
            // MediaProvider checks that the MIME fits the folder and may append an extension that "matches" the
            // MIME, so the first try lets it infer the type from the extension (no rename); .webm is a video type
            // in Android's map, so it gets .weba (audio/webm) next; the explicit MIME last.
            List<String[]> tries = new ArrayList<>();
            tries.add(new String[] { name, null });
            if (name.toLowerCase(Locale.ROOT).endsWith(".webm")) tries.add(new String[] { name.substring(0, name.length() - 5) + ".weba", null });
            tries.add(new String[] { name, mime });
            RuntimeException last = null;
            for (String[] t : tries) {
                ContentValues v = new ContentValues();
                v.put(MediaStore.MediaColumns.DISPLAY_NAME, t[0]);
                if (t[1] != null) v.put(MediaStore.MediaColumns.MIME_TYPE, t[1]);
                v.put(MediaStore.MediaColumns.RELATIVE_PATH, rel);
                v.put(MediaStore.MediaColumns.IS_PENDING, 1);
                try {
                    Uri uri = resolver().insert(audio(), v);
                    if (uri != null) return uri;
                } catch (RuntimeException e) {
                    last = e;
                    Log.w(TAG, "insert " + t[0] + " / " + t[1] + ": " + e.getMessage());
                }
            }
            throw last != null ? last : new IOException("MediaStore refused the file");
        }

        public String nameOf(Uri uri, String fallback) {
            return queryName(uri, MediaStore.MediaColumns.DISPLAY_NAME, fallback);
        }

        public void finish(Uri uri) {
            ContentValues v = new ContentValues();
            v.put(MediaStore.MediaColumns.IS_PENDING, 0);
            try {
                resolver().update(uri, v, null, null);
            } catch (RuntimeException e) {
                Log.w(TAG, "publish: " + e.getMessage());
            }
        }

        public boolean delete(Uri uri) {
            try {
                return resolver().delete(uri, null, null) > 0;
            } catch (RuntimeException e) {
                // after a reinstall the file belongs to the old install: Android asks the user (not done here)
                Log.w(TAG, "delete: " + e.getMessage());
                return false;
            }
        }

        public Uri findIndex() {
            String[] cols = { MediaStore.MediaColumns._ID };
            try (
                Cursor c = resolver().query(
                    files(),
                    cols,
                    MediaStore.MediaColumns.RELATIVE_PATH + "=? AND " + MediaStore.MediaColumns.DISPLAY_NAME + "=?",
                    new String[] { rel, INDEX_NAME },
                    null
                )
            ) {
                if (c != null && c.moveToFirst()) return ContentUris.withAppendedId(files(), c.getLong(0));
            }
            return null;
        }

        public Uri createIndex() throws Exception {
            ContentValues v = new ContentValues();
            v.put(MediaStore.MediaColumns.DISPLAY_NAME, INDEX_NAME);
            v.put(MediaStore.MediaColumns.RELATIVE_PATH, rel);
            Uri uri = resolver().insert(files(), v); // audio/x-mpegurl from the extension: a playlist, allowed in Music/
            if (uri == null) throw new IOException("no index");
            return uri;
        }
    }

    /** Android 6-9: the public Music directory as plain files. */
    final class LegacyFolder implements Folder {

        private File dir() {
            File d = new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_MUSIC), FOLDER_NAME);
            if (!d.exists() && !d.mkdirs()) Log.w(TAG, "cannot create " + d);
            return d;
        }

        public String id() {
            return DEFAULT_ID;
        }

        public String kind() {
            return "default";
        }

        public String label() {
            return Environment.DIRECTORY_MUSIC + "/" + FOLDER_NAME;
        }

        public Map<String, Child> children() {
            Map<String, Child> out = new HashMap<>();
            File[] list = dir().listFiles();
            if (list != null) for (File f : list) if (f.isFile()) out.put(f.getName().toLowerCase(Locale.ROOT), new Child(f.getName(), Uri.fromFile(f), f.length()));
            return out;
        }

        public Uri create(String name, String mime) throws Exception {
            File f = new File(dir(), name);
            if (!f.createNewFile()) throw new IOException("cannot create " + name);
            return Uri.fromFile(f);
        }

        public String nameOf(Uri uri, String fallback) {
            String p = uri.getLastPathSegment();
            return p != null ? p : fallback;
        }

        public void finish(Uri uri) {
            MediaScannerConnection.scanFile(getContext(), new String[] { uri.getPath() }, null, null);
        }

        public boolean delete(Uri uri) {
            File f = new File(uri.getPath());
            boolean ok = f.delete();
            if (ok) MediaScannerConnection.scanFile(getContext(), new String[] { f.getPath() }, null, null);
            return ok;
        }

        public Uri findIndex() {
            File f = new File(dir(), INDEX_NAME);
            return f.isFile() ? Uri.fromFile(f) : null;
        }

        public Uri createIndex() throws Exception {
            File f = new File(dir(), INDEX_NAME);
            if (!f.exists() && !f.createNewFile()) throw new IOException("no index");
            return Uri.fromFile(f);
        }
    }

    /** A folder the listener picked (Storage Access Framework tree, persistable read + write). */
    final class TreeFolder implements Folder {

        private final Uri tree;
        private final String dirId;
        private final Uri dirUri;

        TreeFolder(Uri tree) {
            this.tree = tree;
            this.dirId = DocumentsContract.getTreeDocumentId(tree);
            this.dirUri = DocumentsContract.buildDocumentUriUsingTree(tree, dirId);
        }

        public String id() {
            return tree.toString();
        }

        public String kind() {
            return "custom";
        }

        public String label() {
            // "primary:Music/Songs" → "Music/Songs"; "1A2B-3C4D:Songs" → "SD card/Songs"
            int colon = dirId.indexOf(':');
            if (colon >= 0) {
                String vol = dirId.substring(0, colon);
                String path = dirId.substring(colon + 1);
                if ("primary".equals(vol)) return path.isEmpty() ? "Phone storage" : path;
                if (!"raw".equals(vol) && !"home".equals(vol)) return path.isEmpty() ? "SD card" : "SD card/" + path;
            }
            return queryName(dirUri, DocumentsContract.Document.COLUMN_DISPLAY_NAME, "Picked folder");
        }

        public Map<String, Child> children() {
            Map<String, Child> out = new HashMap<>();
            Uri kids = DocumentsContract.buildChildDocumentsUriUsingTree(tree, dirId);
            String[] cols = {
                DocumentsContract.Document.COLUMN_DOCUMENT_ID,
                DocumentsContract.Document.COLUMN_DISPLAY_NAME,
                DocumentsContract.Document.COLUMN_SIZE,
            };
            try (Cursor c = resolver().query(kids, cols, null, null, null)) {
                while (c != null && c.moveToNext()) {
                    String name = c.getString(1);
                    if (name == null) continue;
                    out.put(
                        name.toLowerCase(Locale.ROOT),
                        new Child(name, DocumentsContract.buildDocumentUriUsingTree(tree, c.getString(0)), c.isNull(2) ? 0 : c.getLong(2))
                    );
                }
            }
            return out;
        }

        public Uri create(String name, String mime) throws Exception {
            // octet-stream: providers keep the exact name (with a real MIME they may append "their" extension)
            Uri uri = DocumentsContract.createDocument(resolver(), dirUri, "application/octet-stream", name);
            if (uri == null) throw new IOException("cannot create " + name);
            return uri;
        }

        public String nameOf(Uri uri, String fallback) {
            return queryName(uri, DocumentsContract.Document.COLUMN_DISPLAY_NAME, fallback);
        }

        public void finish(Uri uri) {}

        public boolean delete(Uri uri) {
            try {
                return DocumentsContract.deleteDocument(resolver(), uri);
            } catch (Exception e) {
                Log.w(TAG, "delete: " + e.getMessage());
                return false;
            }
        }

        public Uri findIndex() {
            Child c = children().get(INDEX_NAME.toLowerCase(Locale.ROOT));
            return c != null ? c.uri : null;
        }

        public Uri createIndex() throws Exception {
            return create(INDEX_NAME, "audio/x-mpegurl");
        }
    }

    private String queryName(Uri uri, String column, String fallback) {
        try (Cursor c = resolver().query(uri, new String[] { column }, null, null, null)) {
            if (c != null && c.moveToFirst() && !c.isNull(0)) return c.getString(0);
        } catch (RuntimeException e) {
            Log.w(TAG, "name: " + e.getMessage());
        }
        return fallback;
    }

    // ---------- the index (Marrow Music.m3u) ----------

    static final class Entry {

        final String name;
        final JSONObject meta;

        Entry(String name, JSONObject meta) {
            this.name = name;
            this.meta = meta;
        }
    }

    /** key → entry, or null when the folder has no readable index */
    private LinkedHashMap<String, Entry> readIndex(Folder f) {
        Uri uri;
        try {
            uri = f.findIndex();
        } catch (Exception e) {
            return null;
        }
        if (uri == null) return null;
        LinkedHashMap<String, Entry> out = new LinkedHashMap<>();
        try (InputStream in = openRead(uri); BufferedReader r = new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8))) {
            JSONObject pending = null;
            for (String line = r.readLine(); line != null; line = r.readLine()) {
                line = line.trim();
                if (line.startsWith("#MARROW:")) {
                    try {
                        pending = new JSONObject(line.substring(8));
                    } catch (Exception e) {
                        pending = null;
                    }
                } else if (!line.isEmpty() && !line.startsWith("#")) {
                    if (pending != null && pending.optString("id", "").length() > 0) out.put(pending.optString("id"), new Entry(line, pending));
                    pending = null;
                }
            }
            return out;
        } catch (Exception e) {
            Log.w(TAG, "index unreadable: " + e.getMessage());
            return null;
        }
    }

    private void writeIndex(Folder f, LinkedHashMap<String, Entry> index) throws Exception {
        StringBuilder sb = new StringBuilder("#EXTM3U\n#PLAYLIST:" + FOLDER_NAME + "\n");
        sb.append("# Songs downloaded with Marrow. The #MARROW lines let the app list them again after a reinstall.\n");
        for (Map.Entry<String, Entry> e : index.entrySet()) {
            JSONObject m = e.getValue().meta;
            String singer = m.optString("singer", "");
            String title = (singer.isEmpty() ? "" : singer + " - ") + m.optString("name", e.getValue().name);
            sb.append("#EXTINF:").append(m.optInt("duration", -1)).append(',').append(title.replaceAll("[\\r\\n]", " ")).append('\n');
            sb.append("#MARROW:").append(m.toString()).append('\n');
            sb.append(e.getValue().name).append('\n');
        }
        Uri uri = f.findIndex();
        if (uri == null) uri = f.createIndex();
        try (OutputStream out = openWrite(uri)) {
            out.write(sb.toString().getBytes(StandardCharsets.UTF_8));
        }
        f.finish(uri);
    }

    // ---------- streams ----------

    private InputStream openRead(Uri uri) throws IOException {
        if ("file".equals(uri.getScheme())) return new FileInputStream(new File(uri.getPath()));
        InputStream in = resolver().openInputStream(uri);
        if (in == null) throw new FileNotFoundException(uri.toString());
        return in;
    }

    /** truncating write ("wt"; some providers only know "w") */
    private OutputStream openWrite(Uri uri) throws IOException {
        if ("file".equals(uri.getScheme())) return new FileOutputStream(new File(uri.getPath()), false);
        OutputStream out;
        try {
            out = resolver().openOutputStream(uri, "wt");
        } catch (IllegalArgumentException | FileNotFoundException e) {
            out = resolver().openOutputStream(uri, "w");
        }
        if (out == null) throw new FileNotFoundException(uri.toString());
        return out;
    }

    private File partFile(String key) {
        File dir = new File(getContext().getFilesDir(), "dl-parts");
        if (!dir.exists() && !dir.mkdirs()) Log.w(TAG, "cannot create " + dir);
        return new File(dir, key.replaceAll("[^A-Za-z0-9_-]", "_") + ".part");
    }

    private static String errCode(Exception e) {
        String m = String.valueOf(e.getMessage());
        if (m.contains("ENOSPC") || m.toLowerCase(Locale.ROOT).contains("no space")) return "NO_SPACE";
        return "NETWORK";
    }

    private static String safeName(String name) {
        String s = name == null ? "" : name.replaceAll("[\\\\/]", "-").replaceAll("[:*?\"<>|\\x00-\\x1f\\x7f]", "").replaceAll("\\s+", " ").trim();
        s = s.replaceAll("^[.\\s]+", "");
        if (s.length() > 150) {
            int dot = s.lastIndexOf('.');
            String ext = dot > 0 && s.length() - dot <= 6 ? s.substring(dot) : "";
            s = s.substring(0, 150 - ext.length()).trim() + ext;
        }
        return s.isEmpty() || s.startsWith(".") ? "Song" + s : s;
    }

    private static String unique(String name, Map<String, Child> taken) {
        if (!taken.containsKey(name.toLowerCase(Locale.ROOT))) return name;
        int dot = name.lastIndexOf('.');
        String base = dot > 0 ? name.substring(0, dot) : name;
        String ext = dot > 0 ? name.substring(dot) : "";
        for (int i = 2; i < 1000; i++) {
            String n = base + " (" + i + ")" + ext;
            if (!taken.containsKey(n.toLowerCase(Locale.ROOT))) return n;
        }
        return base + " (" + System.currentTimeMillis() + ")" + ext;
    }

    // ---------- plugin methods: folder ----------

    @PluginMethod
    public void folder(PluginCall call) {
        io.execute(() -> call.resolve(info(currentFolder())));
    }

    @PluginMethod
    public void useDefaultFolder(PluginCall call) {
        prefs().edit().remove(KEY_TREE).apply();
        io.execute(() -> call.resolve(info(currentFolder())));
    }

    @PluginMethod
    public void chooseFolder(PluginCall call) {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
        intent.addFlags(
            Intent.FLAG_GRANT_READ_URI_PERMISSION |
                Intent.FLAG_GRANT_WRITE_URI_PERMISSION |
                Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION |
                Intent.FLAG_GRANT_PREFIX_URI_PERMISSION
        );
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            // open at Music/Marrow Music (where earlier downloads are after a reinstall)
            intent.putExtra(
                DocumentsContract.EXTRA_INITIAL_URI,
                Uri.parse("content://com.android.externalstorage.documents/document/primary%3AMusic%2FMarrow%20Music")
            );
        }
        try {
            startActivityForResult(call, intent, "folderPicked");
        } catch (Exception e) {
            call.reject("No folder picker on this phone", "NO_PICKER");
        }
    }

    @ActivityCallback
    private void folderPicked(PluginCall call, ActivityResult result) {
        if (call == null) return;
        Intent data = result.getData();
        if (result.getResultCode() != Activity.RESULT_OK || data == null || data.getData() == null) {
            call.reject("No folder picked", "CANCELLED");
            return;
        }
        Uri tree = data.getData();
        try {
            resolver().takePersistableUriPermission(tree, Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
        } catch (SecurityException e) {
            call.reject("Marrow can't write to that folder", "NO_ACCESS");
            return;
        }
        prefs().edit().putString(KEY_TREE, tree.toString()).apply();
        io.execute(() -> call.resolve(info(new TreeFolder(tree))));
    }

    @PluginMethod
    public void ensureAccess(PluginCall call) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q || !(currentFolder() instanceof LegacyFolder) || getPermissionState("storage") == PermissionState.GRANTED) {
            JSObject o = new JSObject();
            o.put("granted", true);
            call.resolve(o);
            return;
        }
        requestPermissionForAlias("storage", call, "storageResult");
    }

    @PermissionCallback
    private void storageResult(PluginCall call) {
        JSObject o = new JSObject();
        o.put("granted", getPermissionState("storage") == PermissionState.GRANTED);
        call.resolve(o);
    }

    // ---------- plugin methods: download ----------

    @PluginMethod
    public void fetch(PluginCall call) {
        String key = call.getString("key");
        String url = call.getString("url");
        if (key == null || url == null || !url.startsWith("https://")) {
            call.reject("Bad address", "BAD_URL");
            return;
        }
        long knownTotal = call.getData().optLong("total", 0);
        boolean restart = Boolean.TRUE.equals(call.getBoolean("restart", false));
        JSObject headers = call.getObject("headers", new JSObject());
        AtomicBoolean cancel = new AtomicBoolean(false);
        cancels.put(key, cancel);
        net.execute(() -> {
            File part = partFile(key);
            if (restart && part.exists() && !part.delete()) Log.w(TAG, "cannot reset " + part);
            long have = part.length();
            long total = knownTotal;
            long lastEvent = 0;
            try {
                while (total == 0 || have < total) {
                    if (cancel.get()) throw new CancelledException();
                    long to = have + CHUNK - 1;
                    if (total > 0) to = Math.min(to, total - 1);
                    HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
                    c.setConnectTimeout(CONNECT_TIMEOUT_MS);
                    c.setReadTimeout(READ_TIMEOUT_MS);
                    c.setInstanceFollowRedirects(true);
                    c.setRequestProperty("Range", "bytes=" + have + "-" + to);
                    for (Iterator<String> it = headers.keys(); it.hasNext();) {
                        String h = it.next();
                        c.setRequestProperty(h, headers.getString(h));
                    }
                    try {
                        int code = c.getResponseCode();
                        if (code == 416 && total == 0 && have > 0) break; // unknown size: past the end
                        if (code >= 400) {
                            JSObject d = new JSObject();
                            d.put("received", have);
                            d.put("status", code);
                            call.reject("The server answered " + code, "HTTP_" + code, d);
                            return;
                        }
                        boolean whole = code == 200;
                        if (whole) {
                            // the range was ignored: this is the whole file, start the part over
                            have = 0;
                            long len = c.getContentLength();
                            total = Math.max(len, 0);
                        } else if (total == 0) {
                            Matcher m = Pattern.compile("/(\\d+)").matcher(String.valueOf(c.getHeaderField("Content-Range")));
                            if (m.find()) total = Long.parseLong(m.group(1));
                        }
                        long n = 0;
                        byte[] buf = new byte[64 * 1024];
                        try (InputStream in = c.getInputStream(); FileOutputStream out = new FileOutputStream(part, !whole)) {
                            for (int r = in.read(buf); r != -1; r = in.read(buf)) {
                                if (cancel.get()) throw new CancelledException();
                                out.write(buf, 0, r);
                                n += r;
                                long now = System.currentTimeMillis();
                                if (now - lastEvent >= PROGRESS_EVERY_MS) {
                                    lastEvent = now;
                                    JSObject p = new JSObject();
                                    p.put("key", key);
                                    p.put("received", have + n);
                                    p.put("total", total);
                                    notifyListeners("progress", p);
                                }
                            }
                        }
                        if (n == 0 && have == 0) {
                            call.reject("Empty answer", "EMPTY");
                            return;
                        }
                        have += n;
                        if (whole) {
                            total = have;
                            break;
                        }
                        long expected = to - (have - n) + 1;
                        if (n < expected) {
                            if (total == 0) break; // unknown size: the short range was the last one
                            JSObject d = new JSObject();
                            d.put("received", have);
                            call.reject("The server sent less than asked", "SHORT", d);
                            return;
                        }
                    } finally {
                        c.disconnect();
                    }
                }
                JSObject p = new JSObject();
                p.put("key", key);
                p.put("received", have);
                p.put("total", total);
                notifyListeners("progress", p);
                JSObject o = new JSObject();
                o.put("size", have);
                o.put("total", total);
                call.resolve(o);
            } catch (CancelledException e) {
                call.reject("Cancelled", "CANCELLED");
            } catch (SocketTimeoutException | UnknownHostException e) {
                call.reject("No connection", "NETWORK");
            } catch (Exception e) {
                JSObject d = new JSObject();
                d.put("received", part.length());
                call.reject(String.valueOf(e.getMessage()), errCode(e), d);
            } finally {
                cancels.remove(key, cancel);
            }
        });
    }

    private static final class CancelledException extends Exception {}

    @PluginMethod
    public void cancel(PluginCall call) {
        String key = call.getString("key", "");
        AtomicBoolean c = cancels.get(key);
        if (c != null) c.set(true);
        call.resolve();
    }

    @PluginMethod
    public void appendPart(PluginCall call) {
        String key = call.getString("key");
        String data = call.getString("data", "");
        boolean reset = Boolean.TRUE.equals(call.getBoolean("reset", false));
        if (key == null) {
            call.reject("No key", "BAD_ARGS");
            return;
        }
        io.execute(() -> {
            synchronized (partLock) {
                File part = partFile(key);
                try (FileOutputStream out = new FileOutputStream(part, !reset)) {
                    out.write(Base64.decode(data, Base64.DEFAULT));
                    JSObject o = new JSObject();
                    o.put("size", part.length());
                    call.resolve(o);
                } catch (Exception e) {
                    call.reject(String.valueOf(e.getMessage()), errCode(e));
                }
            }
        });
    }

    @PluginMethod
    public void discardPart(PluginCall call) {
        File part = partFile(call.getString("key", "_"));
        if (part.exists() && !part.delete()) Log.w(TAG, "cannot delete " + part);
        call.resolve();
    }

    @PluginMethod
    public void commit(PluginCall call) {
        String key = call.getString("key");
        String fileName = safeName(call.getString("fileName", "Song.m4a"));
        String mime = call.getString("mime", "audio/mp4");
        JSObject meta = call.getObject("meta", new JSObject());
        if (key == null) {
            call.reject("No key", "BAD_ARGS");
            return;
        }
        io.execute(() -> {
            File part = partFile(key);
            if (!part.isFile() || part.length() == 0) {
                call.reject("Nothing downloaded", "NO_PART");
                return;
            }
            Folder f = currentFolder();
            Uri uri = null;
            try {
                String name = unique(fileName, f.children());
                uri = f.create(name, mime);
                long written = 0;
                try (InputStream in = new FileInputStream(part); OutputStream out = openWrite(uri)) {
                    byte[] buf = new byte[64 * 1024];
                    for (int r = in.read(buf); r != -1; r = in.read(buf)) {
                        out.write(buf, 0, r);
                        written += r;
                    }
                }
                if (written != part.length()) throw new IOException("short copy");
                f.finish(uri);
                String real = f.nameOf(uri, name);
                if (!part.delete()) Log.w(TAG, "cannot delete " + part);
                try {
                    LinkedHashMap<String, Entry> index = readIndex(f);
                    if (index == null) index = new LinkedHashMap<>();
                    meta.remove("file");
                    index.put(key, new Entry(real, meta));
                    writeIndex(f, index);
                } catch (Exception e) {
                    Log.w(TAG, "index not written: " + e.getMessage()); // the song is saved anyway
                }
                JSObject o = new JSObject();
                o.put("key", key);
                o.put("uri", uri.toString());
                o.put("name", real);
                o.put("size", written);
                o.put("folder", f.id());
                call.resolve(o);
            } catch (Exception e) {
                if (uri != null) f.delete(uri);
                Log.w(TAG, "commit failed: " + e.getMessage());
                call.reject(String.valueOf(e.getMessage()), "NO_SPACE".equals(errCode(e)) ? "NO_SPACE" : "SAVE_FAILED");
            }
        });
    }

    // ---------- plugin methods: list / read / remove ----------

    @PluginMethod
    public void list(PluginCall call) {
        io.execute(() -> {
            JSArray entries = new JSArray();
            JSArray scanned = new JSArray();
            for (Folder f : knownFolders()) {
                try {
                    LinkedHashMap<String, Entry> index = readIndex(f);
                    if (index == null) continue;
                    Map<String, Child> kids = f.children();
                    boolean changed = false;
                    for (Iterator<Map.Entry<String, Entry>> it = index.entrySet().iterator(); it.hasNext();) {
                        Map.Entry<String, Entry> e = it.next();
                        Child c = kids.get(e.getValue().name.toLowerCase(Locale.ROOT));
                        if (c == null) {
                            it.remove(); // deleted outside Marrow
                            changed = true;
                            continue;
                        }
                        JSObject o = new JSObject();
                        o.put("key", e.getKey());
                        o.put("uri", c.uri.toString());
                        o.put("name", c.name);
                        o.put("size", c.size);
                        o.put("folder", f.id());
                        o.put("meta", JSObject.fromJSONObject(e.getValue().meta));
                        entries.put(o);
                    }
                    scanned.put(f.id());
                    if (changed) {
                        try {
                            writeIndex(f, index);
                        } catch (Exception ex) {
                            Log.w(TAG, "index not updated: " + ex.getMessage());
                        }
                    }
                } catch (Exception e) {
                    Log.w(TAG, "folder unreadable " + f.id() + ": " + e.getMessage());
                }
            }
            JSObject o = new JSObject();
            o.put("entries", entries);
            o.put("scanned", scanned);
            o.put("folder", info(currentFolder()));
            call.resolve(o);
        });
    }

    @PluginMethod
    public void read(PluginCall call) {
        String uri = call.getString("uri");
        long offset = call.getData().optLong("offset", 0);
        int length = Math.min(call.getData().optInt("length", CHUNK), MAX_READ);
        if (uri == null) {
            call.reject("No file", "BAD_ARGS");
            return;
        }
        reader.execute(() -> {
            try (InputStream in = openRead(Uri.parse(uri))) {
                long skipped = 0;
                while (skipped < offset) {
                    long s = in.skip(offset - skipped);
                    if (s <= 0) break;
                    skipped += s;
                }
                ByteArrayOutputStream out = new ByteArrayOutputStream(length);
                byte[] buf = new byte[64 * 1024];
                while (out.size() < length) {
                    int r = in.read(buf, 0, Math.min(buf.length, length - out.size()));
                    if (r == -1) break;
                    out.write(buf, 0, r);
                }
                JSObject o = new JSObject();
                o.put("data", Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP));
                o.put("read", out.size());
                call.resolve(o);
            } catch (Exception e) {
                call.reject(String.valueOf(e.getMessage()), "NOT_FOUND");
            }
        });
    }

    @PluginMethod
    public void remove(PluginCall call) {
        String key = call.getString("key", "");
        String uri = call.getString("uri");
        String folderId = call.getString("folder", DEFAULT_ID);
        io.execute(() -> {
            boolean deleted = false;
            try {
                Folder f = folderById(folderId);
                if (uri != null) deleted = f.delete(Uri.parse(uri));
                LinkedHashMap<String, Entry> index = readIndex(f);
                if (index != null && index.remove(key) != null) writeIndex(f, index);
            } catch (Exception e) {
                Log.w(TAG, "remove: " + e.getMessage());
            }
            JSObject o = new JSObject();
            o.put("deleted", deleted);
            call.resolve(o);
        });
    }
}
