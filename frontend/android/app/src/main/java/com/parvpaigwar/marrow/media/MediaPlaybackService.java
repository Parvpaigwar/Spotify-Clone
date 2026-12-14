package com.parvpaigwar.marrow.media;

import android.app.Notification;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.util.Log;
import androidx.core.app.ServiceCompat;
import androidx.core.content.ContextCompat;

/**
 * Foreground service (type mediaPlayback) that runs while a song is playing or recently paused.
 * It shows the media notification and keeps Marrow's process at foreground priority, so Android doesn't freeze
 * the WebView in the background (screen off): the next song can still load and start. A partial wake lock is
 * held while playing (and for a minute after a pause, which covers the gap between two songs).
 *
 * Started / updated / stopped only through {@link #sync(Context)} (main thread), plus the notification's buttons.
 */
public class MediaPlaybackService extends Service {

    private static final String TAG = "MarrowMedia";
    static final String ACTION_UPDATE = "com.parvpaigwar.marrow.media.UPDATE";
    static final String ACTION_PLAY_PAUSE = "com.parvpaigwar.marrow.media.PLAY_PAUSE"; // notifications drawn by APKs ≤ 1.2.0
    static final String ACTION_PLAY = "com.parvpaigwar.marrow.media.PLAY";
    static final String ACTION_PAUSE = "com.parvpaigwar.marrow.media.PAUSE";
    static final String ACTION_NEXT = "com.parvpaigwar.marrow.media.NEXT";
    static final String ACTION_PREVIOUS = "com.parvpaigwar.marrow.media.PREVIOUS";
    static final String ACTION_DISMISS = "com.parvpaigwar.marrow.media.DISMISS";

    private static final long WAKE_LOCK_GRACE_MS = 60_000; // after a pause / between songs
    private static final long WAKE_LOCK_MAX_MS = 30 * 60_000; // re-armed on every update while playing

    private static MediaPlaybackService running; // main thread only

    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Runnable releaseWakeLock = this::releaseWakeLock;
    private PowerManager.WakeLock wakeLock;

    /** Bring the service in line with NowPlaying: start it, refresh its notification, or stop it. Main thread. */
    static void sync(Context context) {
        NowPlaying np = NowPlaying.get(context);
        if (!np.isActive()) {
            if (running != null) running.stopNow();
            return;
        }
        if (running != null) {
            np.refreshNotification();
            running.updateWakeLock();
            return;
        }
        try {
            Intent intent = new Intent(context, MediaPlaybackService.class).setAction(ACTION_UPDATE);
            ContextCompat.startForegroundService(context, intent);
        } catch (RuntimeException e) {
            // Android 12+ refuses to start a foreground service while the app is in the background
            // (ForegroundServiceStartNotAllowedException). The session still works; the next play from the app starts it.
            Log.w(TAG, "could not start the playback service", e);
        }
    }

    /** Light update while playing (position): only the wake lock timer. */
    static void touch() {
        if (running != null) running.updateWakeLock();
    }

    private static final long COMMAND_WAKE_MS = 45_000; // a fresh link + buffering; the playback lock takes over once it plays
    private static PowerManager.WakeLock commandLock; // main thread only

    /**
     * A play / next / previous / seek command arrived from the lock screen, the notification or a headset (main thread).
     * Keeps the CPU awake while the web app starts the song, even when the 60 s grace after a pause is long over, and
     * restarts the foreground service if it is gone (a media control press allows that from the background).
     */
    static void wakeForCommand(Context context) {
        try {
            if (commandLock == null) {
                PowerManager pm = (PowerManager) context.getApplicationContext().getSystemService(Context.POWER_SERVICE);
                if (pm != null) {
                    commandLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Marrow:command");
                    commandLock.setReferenceCounted(false);
                }
            }
            if (commandLock != null) commandLock.acquire(COMMAND_WAKE_MS); // released by itself after the timeout
        } catch (RuntimeException e) {
            Log.w(TAG, "command wake lock failed", e);
        }
        if (running == null) sync(context);
    }

    @Override
    public void onCreate() {
        super.onCreate();
        running = this;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        NowPlaying np = NowPlaying.get(this);
        // Always go to the foreground first: after startForegroundService() Android requires it within seconds,
        // whatever happens next (otherwise the app crashes).
        if (!goForeground(np.buildNotification())) {
            stopNow();
            return START_NOT_STICKY;
        }
        String action = intent != null ? intent.getAction() : null;
        if (ACTION_PLAY.equals(action)) {
            np.dispatch("play", Double.NaN);
        } else if (ACTION_PAUSE.equals(action)) {
            np.dispatch("pause", Double.NaN);
        } else if (ACTION_PLAY_PAUSE.equals(action)) {
            np.dispatch(np.isPlaying() ? "pause" : "play", Double.NaN);
        } else if (ACTION_NEXT.equals(action)) {
            np.dispatch("nexttrack", Double.NaN);
        } else if (ACTION_PREVIOUS.equals(action)) {
            np.dispatch("previoustrack", Double.NaN);
        } else if (ACTION_DISMISS.equals(action) && !np.isPlaying()) {
            np.clear(); // the paused notification was swiped away
        }
        // Nothing to show (app gone, or cleared): don't linger
        if (!np.isActive() || !np.hasListener()) {
            stopNow();
            return START_NOT_STICKY;
        }
        running = this;
        updateWakeLock();
        return START_NOT_STICKY;
    }

    private boolean goForeground(Notification notification) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(NowPlaying.NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
            } else {
                startForeground(NowPlaying.NOTIFICATION_ID, notification);
            }
            return true;
        } catch (RuntimeException e) {
            Log.w(TAG, "startForeground failed", e);
            return false;
        }
    }

    private void updateWakeLock() {
        handler.removeCallbacks(releaseWakeLock);
        if (NowPlaying.get(this).isPlaying()) {
            if (wakeLock == null) {
                PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
                if (pm == null) return;
                wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Marrow:playback");
                wakeLock.setReferenceCounted(false);
            }
            wakeLock.acquire(WAKE_LOCK_MAX_MS);
        } else {
            handler.postDelayed(releaseWakeLock, WAKE_LOCK_GRACE_MS);
        }
    }

    private void releaseWakeLock() {
        handler.removeCallbacks(releaseWakeLock);
        if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
    }

    private void stopNow() {
        if (running == this) running = null; // a later sync() starts a fresh one instead of updating this one
        releaseWakeLock();
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE);
        stopSelf();
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        // Swiped away from recents: the WebView (and its audio) goes with the activity
        NowPlaying.get(this).clear();
        stopNow();
        super.onTaskRemoved(rootIntent);
    }

    @Override
    public void onDestroy() {
        releaseWakeLock();
        if (running == this) running = null;
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
