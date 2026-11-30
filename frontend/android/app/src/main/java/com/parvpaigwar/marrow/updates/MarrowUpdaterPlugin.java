package com.parvpaigwar.marrow.updates;

import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.util.Log;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Marrow's in-app updater (Android): downloads the release APK into app-specific storage and hands it to the
 * system installer, so a listener never has to download / find the file by hand. JS side:
 * frontend/src/app/core/updater.ts + ui/update-popup.component.ts (flow in Claude.md, "App updates").
 *
 *   download({url, version, sha256?, size?}) → {path, size, sha256, cached}
 *       streams url (GitHub redirects github.com → objects.githubusercontent.com are followed) to
 *       updates/marrow-<version>.apk via a .part file; SHA-256 checked when given ("sha256:<hex>" or hex,
 *       from the GitHub asset's digest), else the size. Any failure deletes the partial file.
 *       event "progress" {received, total, phase: downloading|verifying}
 *       errors: BUSY, BAD_URL, HTTP_<code>, NETWORK, VERIFY_FAILED, CANCELLED, NO_SPACE
 *   cancel()                                      stops a running download (its call rejects with CANCELLED)
 *   canInstall() → {allowed}                      Android 8+: "Install unknown apps" granted to Marrow
 *   openInstallSettings()                         opens that switch for Marrow (the user comes back = app resume)
 *   install({version}) → {launched}               system installer for the downloaded APK (errors: PERMISSION,
 *                                                 NOT_DOWNLOADED, NO_INSTALLER)
 *   info() → {versionName, versionCode}
 *
 * Old APKs are deleted at the next launch once the installed versionName equals the downloaded version.
 */
@CapacitorPlugin(name = "MarrowUpdater")
public class MarrowUpdaterPlugin extends Plugin {

    private static final String TAG = "MarrowUpdater";
    private static final String PREFS = "marrow_updates";
    private static final String KEY_PENDING = "pendingVersion";
    private static final int CONNECT_TIMEOUT_MS = 20000;
    private static final int READ_TIMEOUT_MS = 30000;
    private static final int MAX_REDIRECTS = 6;
    private static final long PROGRESS_EVERY_MS = 200;

    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final AtomicBoolean busy = new AtomicBoolean(false);
    private volatile boolean cancelled = false;

    @Override
    public void load() {
        worker.execute(this::cleanUp);
    }

    // ---------- cleanup ----------

    private File updatesDir() {
        Context c = getContext();
        File base = c.getExternalFilesDir(null); // readable by the installer on Android 6 (file:// URI) too
        if (base == null) base = c.getFilesDir();
        File dir = new File(base, "updates");
        if (!dir.exists() && !dir.mkdirs()) Log.w(TAG, "cannot create " + dir);
        return dir;
    }

    private static String bare(String v) {
        return v == null ? "" : v.trim().replaceFirst("^[vV]", "");
    }

    private String installedVersionName() {
        try {
            PackageInfo p = getContext().getPackageManager().getPackageInfo(getContext().getPackageName(), 0);
            return p.versionName == null ? "" : p.versionName;
        } catch (PackageManager.NameNotFoundException e) {
            return "";
        }
    }

    private long installedVersionCode() {
        try {
            PackageInfo p = getContext().getPackageManager().getPackageInfo(getContext().getPackageName(), 0);
            return Build.VERSION.SDK_INT >= Build.VERSION_CODES.P ? p.getLongVersionCode() : p.versionCode;
        } catch (PackageManager.NameNotFoundException e) {
            return 0;
        }
    }

    /** Partial downloads never survive a restart; a downloaded APK goes once its version is installed. */
    private void cleanUp() {
        try {
            File dir = updatesDir();
            File[] files = dir.listFiles();
            SharedPreferences prefs = getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
            String pending = prefs.getString(KEY_PENDING, null);
            boolean updated = pending != null && bare(pending).equals(bare(installedVersionName()));
            if (files != null) {
                for (File f : files) {
                    if (f.getName().endsWith(".part") || updated) {
                        if (!f.delete()) Log.w(TAG, "cannot delete " + f);
                    }
                }
            }
            if (updated) {
                prefs.edit().remove(KEY_PENDING).apply();
                Log.i(TAG, "updated to " + pending + ": old update files removed");
            }
        } catch (Exception e) {
            Log.w(TAG, "cleanup failed", e);
        }
    }

    private File apkFor(String version) {
        String safe = bare(version).replaceAll("[^0-9A-Za-z._-]", "_");
        return new File(updatesDir(), "marrow-" + safe + ".apk");
    }

    // ---------- download ----------

    @PluginMethod
    public void download(PluginCall call) {
        final String url = call.getString("url");
        final String version = call.getString("version");
        String sha = call.getString("sha256", null);
        final String expectedSha = sha == null ? null : sha.trim().toLowerCase(Locale.ROOT).replaceFirst("^sha256:", "");
        final long expectedSize = Math.max(0L, call.getData().optLong("size", 0L)); // getLong ignores Integer values
        if (url == null || !url.startsWith("https://") || version == null || version.isEmpty()) {
            call.reject("url (https) and version are required", "BAD_URL");
            return;
        }
        if (!busy.compareAndSet(false, true)) {
            call.reject("A download is already running", "BUSY");
            return;
        }
        cancelled = false;
        worker.execute(() -> {
            File target = apkFor(version);
            File part = new File(target.getPath() + ".part");
            try {
                // Already downloaded (e.g. the user closed the installer): verify the file and reuse it
                if (target.exists()) {
                    progress(target.length(), target.length(), "verifying");
                    String have = sha256Of(target);
                    if (matches(have, target.length(), expectedSha, expectedSize)) {
                        remember(version);
                        call.resolve(result(target, have, true));
                        return;
                    }
                    if (!target.delete()) Log.w(TAG, "cannot delete stale " + target);
                }
                deleteOthers(target);
                String have = fetch(url, part, expectedSize);
                progress(part.length(), part.length(), "verifying");
                if (!matches(have, part.length(), expectedSha, expectedSize)) {
                    throw new UpdateError("VERIFY_FAILED", "The download is damaged (checksum mismatch)");
                }
                if (!part.renameTo(target)) throw new UpdateError("NO_SPACE", "Could not save the update");
                remember(version);
                call.resolve(result(target, have, false));
            } catch (UpdateError e) {
                part.delete();
                call.reject(e.getMessage(), e.code);
            } catch (IOException e) {
                part.delete();
                String msg = String.valueOf(e.getMessage());
                call.reject(msg, msg.contains("ENOSPC") || msg.contains("No space") ? "NO_SPACE" : "NETWORK");
            } catch (Exception e) {
                part.delete();
                call.reject(String.valueOf(e.getMessage()), "NETWORK");
            } finally {
                busy.set(false);
            }
        });
    }

    @PluginMethod
    public void cancel(PluginCall call) {
        cancelled = true;
        call.resolve();
    }

    private void remember(String version) {
        getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(KEY_PENDING, version).apply();
    }

    private void deleteOthers(File keep) {
        File[] files = updatesDir().listFiles();
        if (files == null) return;
        for (File f : files) if (!f.equals(keep)) f.delete();
    }

    private static boolean matches(String haveSha, long haveSize, String expectedSha, long expectedSize) {
        if (expectedSha != null && !expectedSha.isEmpty()) return expectedSha.equals(haveSha);
        if (expectedSize > 0) return haveSize == expectedSize;
        return haveSize > 0;
    }

    private JSObject result(File f, String sha, boolean cached) {
        JSObject r = new JSObject();
        r.put("path", f.getAbsolutePath());
        r.put("size", f.length());
        r.put("sha256", sha);
        r.put("cached", cached);
        return r;
    }

    private void progress(long received, long total, String phase) {
        JSObject p = new JSObject();
        p.put("received", received);
        p.put("total", total);
        p.put("phase", phase);
        notifyListeners("progress", p);
    }

    /** Streams url into part (following redirects by hand, https only) and returns the SHA-256 hex. */
    private String fetch(String start, File part, long expectedSize) throws Exception {
        URL url = new URL(start);
        HttpURLConnection conn = null;
        for (int hop = 0; ; hop++) {
            if (!"https".equals(url.getProtocol())) throw new UpdateError("BAD_URL", "Refusing a non-https download");
            conn = (HttpURLConnection) url.openConnection();
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(CONNECT_TIMEOUT_MS);
            conn.setReadTimeout(READ_TIMEOUT_MS);
            conn.setRequestProperty("User-Agent", "marrow-app");
            conn.setRequestProperty("Accept", "application/octet-stream");
            int code = conn.getResponseCode();
            if (code >= 300 && code < 400 && code != 304) {
                String location = conn.getHeaderField("Location");
                conn.disconnect();
                if (location == null || hop >= MAX_REDIRECTS) throw new UpdateError("HTTP_" + code, "Too many redirects");
                url = new URL(url, location);
                continue;
            }
            if (code != 200) {
                conn.disconnect();
                throw new UpdateError("HTTP_" + code, "The server answered " + code);
            }
            break;
        }
        long total = conn.getContentLengthLong();
        if (total <= 0) total = expectedSize;
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        long received = 0;
        long lastEmit = 0;
        try (InputStream in = conn.getInputStream(); OutputStream out = new FileOutputStream(part, false)) {
            byte[] buf = new byte[64 * 1024];
            int n;
            progress(0, total, "downloading");
            while ((n = in.read(buf)) != -1) {
                if (cancelled) throw new UpdateError("CANCELLED", "Download cancelled");
                out.write(buf, 0, n);
                digest.update(buf, 0, n);
                received += n;
                long t = System.currentTimeMillis();
                if (t - lastEmit >= PROGRESS_EVERY_MS) {
                    lastEmit = t;
                    progress(received, total, "downloading");
                }
            }
            out.flush();
        } finally {
            conn.disconnect();
        }
        progress(received, total, "downloading");
        if (total > 0 && received != total) throw new UpdateError("NETWORK", "The download stopped early");
        return hex(digest.digest());
    }

    private static String sha256Of(File f) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        try (InputStream in = new FileInputStream(f)) {
            byte[] buf = new byte[64 * 1024];
            int n;
            while ((n = in.read(buf)) != -1) digest.update(buf, 0, n);
        }
        return hex(digest.digest());
    }

    private static String hex(byte[] b) {
        StringBuilder s = new StringBuilder(b.length * 2);
        for (byte x : b) s.append(String.format(Locale.ROOT, "%02x", x));
        return s.toString();
    }

    // ---------- install ----------

    private boolean installAllowed() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return true; // the installer asks by itself there
        return getContext().getPackageManager().canRequestPackageInstalls();
    }

    @PluginMethod
    public void canInstall(PluginCall call) {
        JSObject r = new JSObject();
        r.put("allowed", installAllowed());
        call.resolve(r);
    }

    @PluginMethod
    public void openInstallSettings(PluginCall call) {
        Intent intent;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            intent = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getContext().getPackageName()));
        } else {
            intent = new Intent(Settings.ACTION_SECURITY_SETTINGS);
        }
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            getContext().startActivity(intent);
            call.resolve();
        } catch (ActivityNotFoundException e) {
            call.reject("Settings screen not found", "NO_SETTINGS");
        }
    }

    @PluginMethod
    public void install(PluginCall call) {
        String version = call.getString("version");
        if (version == null) {
            call.reject("version is required", "NOT_DOWNLOADED");
            return;
        }
        File apk = apkFor(version);
        if (!apk.exists()) {
            call.reject("The update is not downloaded", "NOT_DOWNLOADED");
            return;
        }
        if (!installAllowed()) {
            call.reject("Marrow may not install apps yet", "PERMISSION");
            return;
        }
        Intent intent = new Intent(Intent.ACTION_VIEW);
        Uri uri;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".updates", apk);
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        } else {
            uri = Uri.fromFile(apk); // Android 6: the installer reads app-specific external storage directly
        }
        intent.setDataAndType(uri, "application/vnd.android.package-archive");
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            getContext().startActivity(intent);
            JSObject r = new JSObject();
            r.put("launched", true);
            call.resolve(r);
        } catch (ActivityNotFoundException e) {
            call.reject("No installer found", "NO_INSTALLER");
        }
    }

    @PluginMethod
    public void info(PluginCall call) {
        JSObject r = new JSObject();
        r.put("versionName", installedVersionName());
        r.put("versionCode", installedVersionCode());
        call.resolve(r);
    }

    private static final class UpdateError extends Exception {
        final String code;

        UpdateError(String code, String message) {
            super(message);
            this.code = code;
        }
    }
}
