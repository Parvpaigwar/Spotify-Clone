package com.parvpaigwar.marrow.media;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.graphics.Bitmap;
import android.media.AudioManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.view.KeyEvent;
import android.view.ViewConfiguration;
import android.support.v4.media.MediaMetadataCompat;
import android.support.v4.media.session.MediaSessionCompat;
import android.support.v4.media.session.PlaybackStateCompat;
import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;
import com.parvpaigwar.marrow.MarrowActivity;
import com.parvpaigwar.marrow.R;

/**
 * What the phone shows outside the app: one MediaSession (lock screen, quick settings media controls,
 * headset / AirPods / car buttons) and the media-style notification built from it.
 *
 * The song itself keeps playing in the WebView's {@code <audio>}; the web app only reports what plays
 * (MarrowMediaPlugin) and receives the button presses back as "action" events. Every method here runs on
 * the main thread (the plugin posts to it), so no locking is needed.
 */
final class NowPlaying {

    static final int NOTIFICATION_ID = 4710;
    static final String CHANNEL_ID = "marrow_playback";

    /** Sent to the listener (not a media-session action) when headphones / a Bluetooth speaker go away. */
    static final String ACTION_BECOMING_NOISY = "becomingnoisy";

    /**
     * Sent for the headset / earbuds play-pause key (KEYCODE_MEDIA_PLAY_PAUSE, HEADSETHOOK): the web app decides from
     * what its {@code <audio>} really does. Deciding here from our PlaybackState (MediaSessionCompat's default) turned
     * a press into a "pause" whenever that state was out of step with the page (the press did nothing).
     */
    static final String ACTION_PLAY_PAUSE = "playpause";

    interface Listener {
        /** action = play | pause | playpause | stop | nexttrack | previoustrack | seekto | becomingnoisy; seekTime in seconds (seekto only). */
        void onAction(String action, double seekTime);
    }

    private static NowPlaying instance;

    static NowPlaying get(Context context) {
        if (instance == null) instance = new NowPlaying(context.getApplicationContext());
        return instance;
    }

    /** True while the lock-screen / notification player shows a song (playing or paused). Never creates the session. */
    static boolean isShown() {
        return instance != null && instance.isActive();
    }

    private static final long ACTIONS =
        PlaybackStateCompat.ACTION_PLAY |
        PlaybackStateCompat.ACTION_PAUSE |
        PlaybackStateCompat.ACTION_PLAY_PAUSE |
        PlaybackStateCompat.ACTION_SKIP_TO_NEXT |
        PlaybackStateCompat.ACTION_SKIP_TO_PREVIOUS |
        PlaybackStateCompat.ACTION_SEEK_TO |
        PlaybackStateCompat.ACTION_STOP;

    private final Context app;
    private final MediaSessionCompat session;
    private final Handler main = new Handler(Looper.getMainLooper());
    private Listener listener;
    // A Play that brought a hidden player back (restoreForCommand): if the web app never reports a state for it
    // (it couldn't play), hide it again instead of keeping a foreground service for nothing.
    private static final long RESTORE_CONFIRM_MS = 30_000;
    private long lastWebUpdate = 0; // SystemClock.elapsedRealtime of the web app's last state / position report
    // a method reference (a lambda in a field initializer may not read the blank final `app`)
    private final Runnable restoreCheck = this::checkRestore;

    private void checkRestore() {
        if (SystemClock.elapsedRealtime() - lastWebUpdate >= RESTORE_CONFIRM_MS && !isPlaying()) {
            android.util.Log.w("MarrowMedia", "restored player got no answer from the web app: hiding it again");
            clear();
            MediaPlaybackService.sync(app);
        }
    }
    // Wired headset single button: one press = play / pause, two quick presses = next (like every player)
    private Runnable pendingHook;

    private String title = "";
    private String artist = "";
    private String album = "";
    private Bitmap artwork;
    private int state = PlaybackStateCompat.STATE_NONE;
    private long positionMs = 0;
    private long durationMs = 0;
    private float speed = 1f;
    private long positionAt = SystemClock.elapsedRealtime();

    // Headphones unplugged / Bluetooth audio disconnected (AudioManager.ACTION_AUDIO_BECOMING_NOISY): Android is about
    // to move the sound to the phone speaker, so the web app pauses (like every music app). Registered only while the
    // player is shown (playing or paused: a song may be loading between two songs); the web app decides what to do.
    private final BroadcastReceiver noisyReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            if (intent == null || !AudioManager.ACTION_AUDIO_BECOMING_NOISY.equals(intent.getAction())) return;
            android.util.Log.i("MarrowMedia", "audio becoming noisy (state " + state + ")");
            if (listener != null) listener.onAction(ACTION_BECOMING_NOISY, Double.NaN);
        }
    };
    private boolean noisyRegistered;

    private NowPlaying(Context app) {
        this.app = app;
        session = new MediaSessionCompat(app, "Marrow");
        session.setCallback(
            new MediaSessionCompat.Callback() {
                @Override
                public void onPlay() {
                    dispatch("play", Double.NaN);
                }

                @Override
                public void onPause() {
                    dispatch("pause", Double.NaN);
                }

                @Override
                public void onStop() {
                    dispatch("stop", Double.NaN);
                }

                @Override
                public void onSkipToNext() {
                    dispatch("nexttrack", Double.NaN);
                }

                @Override
                public void onSkipToPrevious() {
                    dispatch("previoustrack", Double.NaN);
                }

                @Override
                public void onSeekTo(long pos) {
                    dispatch("seekto", pos / 1000.0);
                }

                @Override
                @SuppressWarnings("deprecation")
                public boolean onMediaButtonEvent(Intent mediaButtonEvent) {
                    KeyEvent key = mediaButtonEvent != null ? mediaButtonEvent.getParcelableExtra(Intent.EXTRA_KEY_EVENT) : null;
                    if (handleMediaKey(key)) return true;
                    return super.onMediaButtonEvent(mediaButtonEvent);
                }
            }
        );
        PendingIntent open = openAppIntent();
        if (open != null) session.setSessionActivity(open); // tapping the lock-screen player opens Marrow
        // Media buttons while no Marrow session is active (the player was hidden after a long pause): Android sends
        // them to this receiver instead of another app, so earbuds Play still reaches Marrow (MediaButtonEvents.java).
        PendingIntent buttons = mediaButtonIntent();
        if (buttons != null) session.setMediaButtonReceiver(buttons);
        applyState();
    }

    /**
     * Earbuds / headset / car keys (from the active session or, while none is active, from MediaButtonEvents).
     * true = handled (also the key-up of the keys handled here); other keys go to MediaSessionCompat's default.
     */
    boolean handleMediaKey(KeyEvent key) {
        if (key == null || key.getAction() != KeyEvent.ACTION_DOWN) return key != null && isOurKey(key.getKeyCode());
        if (key.getRepeatCount() > 0) return isOurKey(key.getKeyCode());
        switch (key.getKeyCode()) {
            case KeyEvent.KEYCODE_MEDIA_PLAY:
                dispatch("play", Double.NaN);
                return true;
            case KeyEvent.KEYCODE_MEDIA_PAUSE:
                dispatch("pause", Double.NaN);
                return true;
            case KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE:
                dispatch(ACTION_PLAY_PAUSE, Double.NaN);
                return true;
            case KeyEvent.KEYCODE_HEADSETHOOK:
                if (pendingHook != null) {
                    main.removeCallbacks(pendingHook);
                    pendingHook = null;
                    dispatch("nexttrack", Double.NaN);
                } else {
                    pendingHook = () -> {
                        pendingHook = null;
                        dispatch(ACTION_PLAY_PAUSE, Double.NaN);
                    };
                    main.postDelayed(pendingHook, ViewConfiguration.getDoubleTapTimeout());
                }
                return true;
            case KeyEvent.KEYCODE_MEDIA_NEXT:
                dispatch("nexttrack", Double.NaN);
                return true;
            case KeyEvent.KEYCODE_MEDIA_PREVIOUS:
                dispatch("previoustrack", Double.NaN);
                return true;
            case KeyEvent.KEYCODE_MEDIA_STOP:
                dispatch("stop", Double.NaN);
                return true;
            default:
                return false;
        }
    }

    private static boolean isOurKey(int code) {
        return code == KeyEvent.KEYCODE_MEDIA_PLAY || code == KeyEvent.KEYCODE_MEDIA_PAUSE ||
            code == KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE || code == KeyEvent.KEYCODE_HEADSETHOOK ||
            code == KeyEvent.KEYCODE_MEDIA_NEXT || code == KeyEvent.KEYCODE_MEDIA_PREVIOUS || code == KeyEvent.KEYCODE_MEDIA_STOP;
    }

    void setListener(Listener listener) {
        this.listener = listener;
    }

    boolean hasListener() {
        return listener != null;
    }

    void dispatch(String action, double seekTime) {
        boolean wantsSound = !"pause".equals(action) && !"stop".equals(action);
        // A Play while the player is hidden (paused for a long time): show the paused song again first, so the
        // foreground service comes back (and stays) and Android doesn't freeze the WebView before the song starts.
        if (wantsSound && !isActive()) restoreForCommand();
        // Play / next / previous / seek start network work in the WebView (a fresh link, buffering). After a pause
        // the playback wake lock is gone (60 s grace), so with the screen off (headset, lock screen going dark) the CPU
        // could sleep before the song starts: keep it awake for a while first, and bring the service back if it went.
        if (wantsSound) MediaPlaybackService.wakeForCommand(app);
        if (listener == null) {
            android.util.Log.w("MarrowMedia", "no web app listening; dropped " + action);
            return;
        }
        android.util.Log.i("MarrowMedia", "action " + action + " (state " + state + ")");
        listener.onAction(action, seekTime);
    }

    /** The hidden player comes back as "paused" with the last song (the web app then reports what really plays). */
    private void restoreForCommand() {
        if (listener == null || title.isEmpty()) return; // no web app / nothing ever shown: nothing to bring back
        android.util.Log.i("MarrowMedia", "media button while hidden: showing the paused player again");
        state = PlaybackStateCompat.STATE_PAUSED;
        positionAt = SystemClock.elapsedRealtime();
        if (!session.isActive()) session.setActive(true);
        applyState();
        main.removeCallbacks(restoreCheck);
        lastWebUpdate = 0;
        main.postDelayed(restoreCheck, RESTORE_CONFIRM_MS);
    }

    MediaSessionCompat.Token token() {
        return session.getSessionToken();
    }

    boolean isActive() {
        return state != PlaybackStateCompat.STATE_NONE;
    }

    boolean isPlaying() {
        return state == PlaybackStateCompat.STATE_PLAYING;
    }

    // ---- updates from the web app ----

    void setMetadata(String title, String artist, String album) {
        this.title = title != null ? title : "";
        this.artist = artist != null ? artist : "";
        this.album = album != null ? album : "";
        this.artwork = null; // the new cover is loaded separately (setArtwork); never show the previous song's
        applyMetadata();
    }

    void setArtwork(Bitmap artwork) {
        this.artwork = artwork;
        applyMetadata();
    }

    /** state: "playing" | "paused" | "none". position / duration in seconds, NaN = unchanged. */
    void setState(String newState, double position, double duration) {
        int next = "playing".equals(newState)
            ? PlaybackStateCompat.STATE_PLAYING
            : "paused".equals(newState) ? PlaybackStateCompat.STATE_PAUSED : PlaybackStateCompat.STATE_NONE;
        if (next == PlaybackStateCompat.STATE_NONE) {
            clear();
            return;
        }
        boolean durationChanged = setTimes(position, duration);
        lastWebUpdate = SystemClock.elapsedRealtime();
        state = next;
        if (!session.isActive()) session.setActive(true);
        applyState();
        if (durationChanged) applyMetadata();
    }

    void setPosition(double position, double duration, double rate) {
        if (!isActive()) return; // hidden: a late position report must not show a player without its state
        lastWebUpdate = SystemClock.elapsedRealtime();
        boolean durationChanged = setTimes(position, duration);
        if (!Double.isNaN(rate) && rate > 0) speed = (float) rate;
        applyState();
        if (durationChanged) applyMetadata();
    }

    /** Nothing playing any more (long pause, logout, app closed): hide the player everywhere. */
    void clear() {
        main.removeCallbacks(restoreCheck);
        state = PlaybackStateCompat.STATE_NONE;
        positionMs = 0;
        positionAt = SystemClock.elapsedRealtime();
        applyState();
        if (session.isActive()) session.setActive(false);
    }

    private boolean setTimes(double position, double duration) {
        boolean durationChanged = false;
        if (!Double.isNaN(duration) && duration >= 0 && !Double.isInfinite(duration)) {
            long d = Math.round(duration * 1000);
            durationChanged = d != durationMs;
            durationMs = d;
        }
        if (!Double.isNaN(position) && position >= 0 && !Double.isInfinite(position)) {
            positionMs = Math.round(position * 1000);
            if (durationMs > 0) positionMs = Math.min(positionMs, durationMs);
            positionAt = SystemClock.elapsedRealtime();
        }
        return durationChanged;
    }

    private void updateNoisyReceiver() {
        boolean want = state != PlaybackStateCompat.STATE_NONE;
        if (want == noisyRegistered) return;
        try {
            if (want) {
                // A protected system broadcast (no other app can send it), so exporting is safe; NOT_EXPORTED would make
                // ContextCompat add a permission on Android < 13 that the system sender doesn't hold.
                ContextCompat.registerReceiver(
                    app,
                    noisyReceiver,
                    new IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY),
                    ContextCompat.RECEIVER_EXPORTED
                );
            } else {
                app.unregisterReceiver(noisyReceiver);
            }
            noisyRegistered = want;
        } catch (RuntimeException e) {
            android.util.Log.w("MarrowMedia", "noisy receiver " + (want ? "register" : "unregister") + " failed", e);
            if (!want) noisyRegistered = false;
        }
    }

    private void applyState() {
        updateNoisyReceiver();
        session.setPlaybackState(
            new PlaybackStateCompat.Builder()
                .setActions(ACTIONS)
                .setState(state, positionMs, state == PlaybackStateCompat.STATE_PLAYING ? speed : 0f, positionAt)
                .build()
        );
    }

    private void applyMetadata() {
        MediaMetadataCompat.Builder b = new MediaMetadataCompat.Builder()
            .putString(MediaMetadataCompat.METADATA_KEY_TITLE, title)
            .putString(MediaMetadataCompat.METADATA_KEY_ARTIST, artist)
            .putString(MediaMetadataCompat.METADATA_KEY_ALBUM, album);
        if (durationMs > 0) b.putLong(MediaMetadataCompat.METADATA_KEY_DURATION, durationMs);
        if (artwork != null) b.putBitmap(MediaMetadataCompat.METADATA_KEY_ALBUM_ART, artwork);
        session.setMetadata(b.build());
    }

    // ---- notification ----

    void ensureChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = (NotificationManager) app.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null || nm.getNotificationChannel(CHANNEL_ID) != null) return;
        NotificationChannel channel = new NotificationChannel(CHANNEL_ID, "Now playing", NotificationManager.IMPORTANCE_LOW);
        channel.setDescription("The song that is playing, with play / pause / next");
        channel.setShowBadge(false);
        nm.createNotificationChannel(channel);
    }

    android.app.Notification buildNotification() {
        ensureChannel();
        boolean playing = isPlaying();
        NotificationCompat.Builder nb = new NotificationCompat.Builder(app, CHANNEL_ID)
            .setSmallIcon(R.drawable.marrow_stat_note)
            .setContentTitle(title.isEmpty() ? "Marrow Music" : title)
            .setContentText(artist)
            .setLargeIcon(artwork)
            .setDeleteIntent(serviceIntent(MediaPlaybackService.ACTION_DISMISS, 4))
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setCategory(NotificationCompat.CATEGORY_TRANSPORT)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setShowWhen(false)
            .setOngoing(playing)
            .addAction(R.drawable.marrow_media_previous, "Previous", serviceIntent(MediaPlaybackService.ACTION_PREVIOUS, 1))
            // The button sends what it shows (Play or Pause), decided when it was drawn, not when it is pressed
            .addAction(
                playing ? R.drawable.marrow_media_pause : R.drawable.marrow_media_play,
                playing ? "Pause" : "Play",
                playing
                    ? serviceIntent(MediaPlaybackService.ACTION_PAUSE, 5)
                    : serviceIntent(MediaPlaybackService.ACTION_PLAY, 2)
            )
            .addAction(R.drawable.marrow_media_next, "Next", serviceIntent(MediaPlaybackService.ACTION_NEXT, 3))
            .setStyle(
                new androidx.media.app.NotificationCompat.MediaStyle()
                    .setMediaSession(session.getSessionToken())
                    .setShowActionsInCompactView(0, 1, 2)
            );
        PendingIntent open = openAppIntent();
        if (open != null) nb.setContentIntent(open);
        return nb.build();
    }

    void refreshNotification() {
        NotificationManager nm = (NotificationManager) app.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        try {
            nm.notify(NOTIFICATION_ID, buildNotification());
        } catch (RuntimeException e) {
            android.util.Log.w("MarrowMedia", "notification update failed", e);
        }
    }

    private PendingIntent serviceIntent(String action, int requestCode) {
        Intent intent = new Intent(app, MediaPlaybackService.class).setAction(action);
        int flags = PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT;
        // A foreground-service start: works even when the service was stopped meanwhile (onStartCommand always calls
        // startForeground first). A plain getService start from the background is refused on Android 8+.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) return PendingIntent.getForegroundService(app, requestCode, intent, flags);
        return PendingIntent.getService(app, requestCode, intent, flags);
    }

    private PendingIntent mediaButtonIntent() {
        try {
            Intent intent = new Intent(Intent.ACTION_MEDIA_BUTTON).setClass(app, MediaButtonEvents.class);
            // MUTABLE: the system adds the KeyEvent to this intent when it sends it (explicit component, so safe)
            int flags = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S ? PendingIntent.FLAG_MUTABLE : 0;
            return PendingIntent.getBroadcast(app, 6, intent, flags | PendingIntent.FLAG_UPDATE_CURRENT);
        } catch (RuntimeException e) {
            android.util.Log.w("MarrowMedia", "media button receiver not set", e);
            return null;
        }
    }

    private PendingIntent openAppIntent() {
        // Explicit activity, not getLaunchIntentForPackage(): the launcher entry is an activity-alias that changes
        // with the app icon (icons/MarrowIconPlugin.java); a task opened from here then never depends on one.
        Intent launch = new Intent(app, MarrowActivity.class).setAction(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER);
        launch.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        return PendingIntent.getActivity(app, 0, launch, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }
}
