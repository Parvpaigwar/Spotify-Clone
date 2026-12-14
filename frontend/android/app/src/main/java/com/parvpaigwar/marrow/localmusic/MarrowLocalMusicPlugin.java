package com.parvpaigwar.marrow.localmusic;

import android.content.ContentResolver;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.provider.Settings;
import android.util.Log;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeWebViewClient;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * "On this phone": the audio files already on the phone, played inside Marrow (2026-12-14).
 * JS side: frontend/src/app/browse/local-music/ (local-music.plugin.ts + local-music.service.ts).
 *
 *   checkPermission()   → {state: 'granted' | 'denied' | 'prompt' | 'prompt-with-rationale', sdk}
 *   requestPermission() → same (asks Android: READ_MEDIA_AUDIO on 13+, READ_EXTERNAL_STORAGE before). JS calls it
 *                         only when the listener taps "Allow" on the page, never at launch.
 *   openSettings()      → opens Marrow's page in Android's app settings (permission denied for good)
 *   list({includeAll})  → {base, songs: [{id, title, artist, album, albumId, duration (ms), size, dateAdded (s),
 *                         folder, mime, name}]}   MediaStore.Audio query on a background thread. Default filter:
 *                         IS_MUSIC or longer than 30 s (no ringtones / notification sounds); includeAll = every file.
 *
 * Playing: the songs are NOT handed out as file paths or content:// URIs. Capacitor's own file / content routes
 * (convertFileSrc) answer a Range request with the bytes from the START of the file labelled as the asked range, so
 * seeking would play garbage, and content:// can't be loaded from the https://localhost page at all. Instead
 * LocalMusicWebViewClient (a BridgeWebViewClient that hands every other request to the previous client) answers
 * {base}/audio/<id> itself with real 206 partial responses read from the MediaStore file descriptor
 * (LocalMusicRoutes), and {base}/art/<id>?s=<px> with a small JPEG thumbnail made on demand (only rows on screen
 * ask: <img loading=lazy>; LRU cache of a few MB). Same origin as the page, so the equalizer / visualizer can route
 * it. Screen off: the <audio> element keeps reading through the same WebView, kept alive by MarrowMedia's
 * foreground service like every other song.
 */
@CapacitorPlugin(
    name = "MarrowLocalMusic",
    permissions = {
        @Permission(alias = MarrowLocalMusicPlugin.AUDIO, strings = { "android.permission.READ_MEDIA_AUDIO" }),
        @Permission(alias = MarrowLocalMusicPlugin.STORAGE, strings = { "android.permission.READ_EXTERNAL_STORAGE" }),
    }
)
public class MarrowLocalMusicPlugin extends Plugin {

    static final String AUDIO = "audio";
    static final String STORAGE = "storage";
    private static final String TAG = "MarrowLocalMusic";
    private static final long MIN_MUSIC_MS = 30_000;

    private final ExecutorService io = Executors.newSingleThreadExecutor();
    private LocalMusicRoutes routes;

    @Override
    public void load() {
        // load() runs while the Bridge is being built (before loadWebView), on the main thread: the client set here
        // is the one the WebView gets. Every request that isn't ours goes to the previous client unchanged.
        try {
            Bridge bridge = getBridge();
            routes = new LocalMusicRoutes(getContext(), bridge.getLocalUrl());
            BridgeWebViewClient previous = bridge.getWebViewClient();
            bridge.setWebViewClient(new LocalMusicWebViewClient(bridge, previous, routes));
        } catch (Exception e) {
            Log.e(TAG, "local music route not installed", e);
        }
    }

    /** The permission alias Android uses on this phone. */
    private static String alias() {
        return Build.VERSION.SDK_INT >= 33 ? AUDIO : STORAGE;
    }

    private JSObject stateObject() {
        JSObject res = new JSObject();
        PermissionState state = getPermissionState(alias());
        res.put("state", state == null ? "prompt" : state.toString());
        res.put("sdk", Build.VERSION.SDK_INT);
        return res;
    }

    private boolean granted() {
        return getPermissionState(alias()) == PermissionState.GRANTED;
    }

    @PluginMethod
    public void checkPermission(PluginCall call) {
        call.resolve(stateObject());
    }

    @PluginMethod
    public void requestPermission(PluginCall call) {
        if (granted()) {
            call.resolve(stateObject());
            return;
        }
        requestPermissionForAlias(alias(), call, "permissionAnswered");
    }

    @PermissionCallback
    private void permissionAnswered(PluginCall call) {
        call.resolve(stateObject());
    }

    @PluginMethod
    public void openSettings(PluginCall call) {
        try {
            Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", getContext().getPackageName(), null));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            call.resolve();
        } catch (Exception e) {
            call.reject("Could not open the settings", e);
        }
    }

    @PluginMethod
    public void list(PluginCall call) {
        if (!granted()) {
            call.reject("Marrow may not read your music yet", "PERMISSION");
            return;
        }
        final boolean includeAll = Boolean.TRUE.equals(call.getBoolean("includeAll", false));
        io.execute(() -> {
            try {
                JSArray songs = query(includeAll);
                JSObject res = new JSObject();
                res.put("base", routes != null ? routes.base() : getBridge().getLocalUrl() + LocalMusicRoutes.PREFIX_NO_SLASH);
                res.put("songs", songs);
                call.resolve(res);
            } catch (SecurityException e) {
                call.reject("Marrow may not read your music yet", "PERMISSION", e);
            } catch (Exception e) {
                Log.w(TAG, "query failed", e);
                call.reject("Could not read the music on this phone", "QUERY", e);
            }
        });
    }

    // ---- MediaStore query ----

    private JSArray query(boolean includeAll) {
        ContentResolver resolver = getContext().getContentResolver();
        boolean q = Build.VERSION.SDK_INT >= 29;
        List<String> projection = new ArrayList<>();
        projection.add(MediaStore.Audio.Media._ID);
        projection.add(MediaStore.Audio.Media.TITLE);
        projection.add(MediaStore.Audio.Media.ARTIST);
        projection.add(MediaStore.Audio.Media.ALBUM);
        projection.add(MediaStore.Audio.Media.ALBUM_ID);
        projection.add("duration"); // MediaStore.Audio.AudioColumns.DURATION (a column of audio since API 1)
        projection.add(MediaStore.Audio.Media.SIZE);
        projection.add(MediaStore.Audio.Media.DATE_ADDED);
        projection.add(MediaStore.Audio.Media.MIME_TYPE);
        projection.add(MediaStore.Audio.Media.DISPLAY_NAME);
        if (q) projection.add("relative_path"); // MediaStore.MediaColumns.RELATIVE_PATH (API 29)
        else projection.add("_data"); // MediaStore.MediaColumns.DATA: deprecated, but the only folder source before 29

        String selection = includeAll ? null : "(" + MediaStore.Audio.Media.IS_MUSIC + " != 0 OR duration > " + MIN_MUSIC_MS + ")";
        String order = MediaStore.Audio.Media.DATE_ADDED + " DESC";
        JSArray out = new JSArray();
        String root = rootPath();
        try (Cursor c = resolver.query(LocalMusicRoutes.collection(), projection.toArray(new String[0]), selection, null, order)) {
            if (c == null) return out;
            int iId = c.getColumnIndexOrThrow(MediaStore.Audio.Media._ID);
            int iTitle = c.getColumnIndex(MediaStore.Audio.Media.TITLE);
            int iArtist = c.getColumnIndex(MediaStore.Audio.Media.ARTIST);
            int iAlbum = c.getColumnIndex(MediaStore.Audio.Media.ALBUM);
            int iAlbumId = c.getColumnIndex(MediaStore.Audio.Media.ALBUM_ID);
            int iDuration = c.getColumnIndex("duration");
            int iSize = c.getColumnIndex(MediaStore.Audio.Media.SIZE);
            int iAdded = c.getColumnIndex(MediaStore.Audio.Media.DATE_ADDED);
            int iMime = c.getColumnIndex(MediaStore.Audio.Media.MIME_TYPE);
            int iName = c.getColumnIndex(MediaStore.Audio.Media.DISPLAY_NAME);
            int iFolder = c.getColumnIndex(q ? "relative_path" : "_data");
            while (c.moveToNext()) {
                JSObject s = new JSObject();
                String name = str(c, iName);
                String title = str(c, iTitle);
                s.put("id", String.valueOf(c.getLong(iId)));
                s.put("title", title.isEmpty() ? stripExtension(name) : title);
                s.put("artist", known(str(c, iArtist)));
                s.put("album", known(str(c, iAlbum)));
                s.put("albumId", iAlbumId >= 0 && !c.isNull(iAlbumId) ? String.valueOf(c.getLong(iAlbumId)) : "");
                s.put("duration", iDuration >= 0 ? c.getLong(iDuration) : 0);
                s.put("size", iSize >= 0 ? c.getLong(iSize) : 0);
                s.put("dateAdded", iAdded >= 0 ? c.getLong(iAdded) : 0);
                s.put("mime", str(c, iMime));
                s.put("name", name);
                s.put("folder", folderOf(str(c, iFolder), q, root));
                out.put(s);
            }
        }
        return out;
    }

    @SuppressWarnings("deprecation")
    private static String rootPath() {
        try {
            return Environment.getExternalStorageDirectory().getAbsolutePath();
        } catch (Exception e) {
            return "";
        }
    }

    private static String str(Cursor c, int index) {
        if (index < 0 || c.isNull(index)) return "";
        String v = c.getString(index);
        return v == null ? "" : v.trim();
    }

    /** MediaStore writes "<unknown>" for a missing artist / album. */
    private static String known(String v) {
        return "<unknown>".equalsIgnoreCase(v) ? "" : v;
    }

    private static String stripExtension(String name) {
        int dot = name.lastIndexOf('.');
        return dot > 0 ? name.substring(0, dot) : name;
    }

    /** "Music/Rock/" (relative_path) or "/storage/emulated/0/Music/Rock/x.mp3" (_data) → "Music/Rock". */
    private static String folderOf(String raw, boolean relative, String root) {
        if (raw.isEmpty()) return "";
        String path = raw;
        if (!relative) {
            int slash = path.lastIndexOf('/');
            path = slash > 0 ? path.substring(0, slash) : "";
            if (!root.isEmpty() && path.startsWith(root)) path = path.substring(root.length());
        }
        while (path.startsWith("/")) path = path.substring(1);
        while (path.endsWith("/")) path = path.substring(0, path.length() - 1);
        return path;
    }
}
