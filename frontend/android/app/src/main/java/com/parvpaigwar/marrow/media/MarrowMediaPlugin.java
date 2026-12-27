package com.parvpaigwar.marrow.media;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.provider.Settings;
import android.os.Handler;
import android.os.Looper;
import android.util.Base64;
import android.util.Log;
import android.webkit.WebView;
import androidx.activity.result.ActivityResult;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Marrow's own media plugin (Android): lock screen / notification / quick-settings player and headset buttons
 * for the song playing in the WebView's {@code <audio>}. JS side: frontend/src/app/playback/media-session.service.ts.
 *
 *   setMetadata({title, artist, album, artwork})        artwork = https URL or data: URL
 *   setPlaybackState({state: playing|paused|none, position?, duration?})   seconds; none = hide everything
 *   setPositionState({position, duration, playbackRate?})
 *   event "action" {action: play|pause|playpause|stop|nexttrack|previoustrack|seekto, seekTime?, at}
 *        at = System.currentTimeMillis() of the press. play / playpause / nexttrack / previoustrack are kept until the
 *        web app listens (a reload / a WebView that was busy) and then delivered; the web app ignores stale ones.
 *   event "becomingNoisy" {}   headphones unplugged / Bluetooth audio disconnected (ACTION_AUDIO_BECOMING_NOISY)
 *   batteryStatus() → {ignoring}            may Marrow run in the background without battery limits?
 *   requestBatteryExemption() → {ignoring}  Android's own "let it always run in the background?" dialog
 *        (APKs after 1.3.1; the web app falls back to the App info page without them). Why: some phones freeze a
 *        paused app after a few minutes, and then the earbuds' / notification's Play waits until the app is opened.
 */
@CapacitorPlugin(name = "MarrowMedia")
public class MarrowMediaPlugin extends Plugin {

    private static final String TAG = "MarrowMedia";
    private static final int MAX_ART_PX = 384; // notification / lock screen bitmaps travel over binder: keep them small
    private static final int MAX_ART_BYTES = 6 * 1024 * 1024;
    private static final int NOTIFICATION_PERMISSION_REQUEST = 47101;

    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService artLoader = Executors.newSingleThreadExecutor();
    private final AtomicInteger artRequest = new AtomicInteger();

    @Override
    public void load() {
        main.post(() -> {
            NowPlaying.get(getContext()).setListener((action, seekTime) -> {
                if (NowPlaying.ACTION_BECOMING_NOISY.equals(action)) {
                    // Headphones / Bluetooth gone: the web app pauses (event "becomingNoisy"); a web app without that
                    // listener gets a plain pause, which only pauses while something plays.
                    if (hasListeners("becomingNoisy")) {
                        notifyListeners("becomingNoisy", new JSObject());
                        return;
                    }
                    action = "pause";
                }
                JSObject data = new JSObject();
                data.put("action", action);
                data.put("at", System.currentTimeMillis());
                if (!Double.isNaN(seekTime)) data.put("seekTime", seekTime);
                // A press while the web app isn't listening (page reloading after a live update): keep the ones that
                // start music until it listens again, instead of a button that did nothing
                boolean keep = "play".equals(action) || NowPlaying.ACTION_PLAY_PAUSE.equals(action) ||
                    "nexttrack".equals(action) || "previoustrack".equals(action);
                if (!hasListeners("action")) Log.w(TAG, "the web app has no action listener (reloading?); " + action + (keep ? " kept" : " dropped"));
                notifyListeners("action", data, keep);
            });
            // Keep the WebView's renderer process important while the app is not visible (screen off)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && getBridge() != null) {
                WebView webView = getBridge().getWebView();
                if (webView != null) webView.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false);
            }
        });
    }

    /** For other native code (alternate app icons): is a song in the lock-screen / notification player right now? */
    public static boolean isPlayerShown() {
        return NowPlaying.isShown();
    }

    @PluginMethod
    public void setMetadata(PluginCall call) {
        final String title = call.getString("title", "");
        final String artist = call.getString("artist", "");
        final String album = call.getString("album", "");
        final String artwork = call.getString("artwork", null);
        final int request = artRequest.incrementAndGet();
        final Context context = getContext();
        main.post(() -> {
            NowPlaying np = NowPlaying.get(context);
            np.setMetadata(title, artist, album);
            MediaPlaybackService.sync(context);
        });
        if (artwork != null && !artwork.isEmpty()) {
            artLoader.execute(() -> {
                if (request != artRequest.get()) return; // a newer song already
                Bitmap bitmap = loadBitmap(artwork);
                if (bitmap == null) return;
                main.post(() -> {
                    if (request != artRequest.get()) return;
                    NowPlaying.get(context).setArtwork(bitmap);
                    MediaPlaybackService.sync(context);
                });
            });
        }
        call.resolve();
    }

    @PluginMethod
    public void setPlaybackState(PluginCall call) {
        final String state = call.getString("state", "none");
        final double position = number(call, "position");
        final double duration = number(call, "duration");
        final Context context = getContext();
        main.post(() -> {
            NowPlaying.get(context).setState(state, position, duration);
            MediaPlaybackService.sync(context);
        });
        if ("playing".equals(state)) askNotificationPermissionOnce();
        call.resolve();
    }

    @PluginMethod
    public void setPositionState(PluginCall call) {
        final double position = number(call, "position");
        final double duration = number(call, "duration");
        final double rate = number(call, "playbackRate");
        final Context context = getContext();
        main.post(() -> {
            NowPlaying.get(context).setPosition(position, duration, rate);
            MediaPlaybackService.touch();
        });
        call.resolve();
    }

    // ---- battery limits (2026-12-27: Play after a long pause on a Realme / Android 14 phone) ----

    @PluginMethod
    public void batteryStatus(PluginCall call) {
        JSObject res = new JSObject();
        res.put("ignoring", ignoringBatteryLimits());
        call.resolve(res);
    }

    @PluginMethod
    public void requestBatteryExemption(PluginCall call) {
        if (ignoringBatteryLimits()) {
            batteryStatus(call);
            return;
        }
        Context context = getContext();
        Intent ask = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + context.getPackageName()));
        try {
            startActivityForResult(call, ask, "batteryAnswered");
            return;
        } catch (Exception e) {
            Log.w(TAG, "battery dialog not available; opening the list instead", e);
        }
        try {
            // Phones without the dialog: the battery optimisation list (the listener picks Marrow there)
            startActivityForResult(call, new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS), "batteryAnswered");
        } catch (Exception e) {
            call.reject("No battery settings on this phone", "NO_SETTINGS");
        }
    }

    @ActivityCallback
    private void batteryAnswered(PluginCall call, ActivityResult result) {
        if (call == null) return;
        batteryStatus(call); // whatever the dialog answered: read the real state
    }

    private boolean ignoringBatteryLimits() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return true; // no Doze / battery optimisation before Android 6
        PowerManager pm = (PowerManager) getContext().getSystemService(Context.POWER_SERVICE);
        return pm != null && pm.isIgnoringBatteryOptimizations(getContext().getPackageName());
    }

    @Override
    protected void handleOnDestroy() {
        artRequest.incrementAndGet();
        final Context context = getContext();
        main.post(() -> {
            NowPlaying np = NowPlaying.get(context);
            np.setListener(null);
            np.clear(); // the WebView (and its audio) is gone
            MediaPlaybackService.sync(context);
        });
        artLoader.shutdownNow();
        super.handleOnDestroy();
    }

    private static double number(PluginCall call, String key) {
        Double value = call.getDouble(key);
        return value != null ? value : Double.NaN;
    }

    /** Android 13+: ask once for notifications, the first time a song plays (media controls work without it too).
     *  Not when the app has push notifications (APK 1.3.0+): then the app's own "A song a day, picked from your bones"
     *  card asks at a better moment (core/push.service.ts), and two system prompts would compete. */
    private void askNotificationPermissionOnce() {
        if (Build.VERSION.SDK_INT < 33) return;
        if (hasPushPlugin()) return;
        final Context context = getContext();
        final String permission = "android.permission.POST_NOTIFICATIONS";
        if (ContextCompat.checkSelfPermission(context, permission) == PackageManager.PERMISSION_GRANTED) return;
        SharedPreferences prefs = context.getSharedPreferences("marrow_media", Context.MODE_PRIVATE);
        if (prefs.getBoolean("askedNotifications", false)) return;
        final Activity activity = getActivity();
        if (activity == null) return;
        prefs.edit().putBoolean("askedNotifications", true).apply();
        main.post(() -> ActivityCompat.requestPermissions(activity, new String[] { permission }, NOTIFICATION_PERMISSION_REQUEST));
    }

    private static boolean hasPushPlugin() {
        try {
            Class.forName("com.capacitorjs.plugins.pushnotifications.PushNotificationsPlugin");
            return true;
        } catch (ClassNotFoundException e) {
            return false;
        }
    }

    // ---- artwork ----

    private static Bitmap loadBitmap(String src) {
        try {
            byte[] bytes;
            if (src.startsWith("data:")) {
                int comma = src.indexOf(',');
                if (comma < 0 || !src.substring(0, comma).contains(";base64")) return null;
                bytes = Base64.decode(src.substring(comma + 1), Base64.DEFAULT);
            } else if (src.startsWith("https://") || src.startsWith("http://")) {
                bytes = download(src);
            } else {
                return null;
            }
            if (bytes == null || bytes.length == 0) return null;
            return decodeScaled(bytes);
        } catch (Exception | OutOfMemoryError e) {
            Log.w(TAG, "cover not loaded", e);
            return null;
        }
    }

    private static byte[] download(String src) throws Exception {
        HttpURLConnection connection = (HttpURLConnection) new URL(src).openConnection();
        connection.setConnectTimeout(8000);
        connection.setReadTimeout(8000);
        connection.setInstanceFollowRedirects(true);
        try {
            if (connection.getResponseCode() / 100 != 2) return null;
            try (InputStream in = connection.getInputStream(); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
                byte[] buffer = new byte[16 * 1024];
                int total = 0;
                int n;
                while ((n = in.read(buffer)) != -1) {
                    total += n;
                    if (total > MAX_ART_BYTES) return null;
                    out.write(buffer, 0, n);
                }
                return out.toByteArray();
            }
        } finally {
            connection.disconnect();
        }
    }

    private static Bitmap decodeScaled(byte[] bytes) {
        BitmapFactory.Options bounds = new BitmapFactory.Options();
        bounds.inJustDecodeBounds = true;
        BitmapFactory.decodeByteArray(bytes, 0, bytes.length, bounds);
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null;
        BitmapFactory.Options options = new BitmapFactory.Options();
        options.inSampleSize = 1;
        while (Math.max(bounds.outWidth, bounds.outHeight) / (options.inSampleSize * 2) >= MAX_ART_PX) options.inSampleSize *= 2;
        Bitmap bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.length, options);
        if (bitmap == null) return null;
        int max = Math.max(bitmap.getWidth(), bitmap.getHeight());
        if (max <= MAX_ART_PX) return bitmap;
        float scale = (float) MAX_ART_PX / max;
        Bitmap scaled = Bitmap.createScaledBitmap(
            bitmap,
            Math.max(1, Math.round(bitmap.getWidth() * scale)),
            Math.max(1, Math.round(bitmap.getHeight() * scale)),
            true
        );
        if (scaled != bitmap) bitmap.recycle();
        return scaled;
    }
}
