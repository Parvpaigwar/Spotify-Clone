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
import android.os.SystemClock;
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

    interface Listener {
        /** action = play | pause | stop | nexttrack | previoustrack | seekto | becomingnoisy; seekTime in seconds (seekto only). */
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
    private Listener listener;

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
            }
        );
        PendingIntent open = openAppIntent();
        if (open != null) session.setSessionActivity(open); // tapping the lock-screen player opens Marrow
        applyState();
    }

    void setListener(Listener listener) {
        this.listener = listener;
    }

    boolean hasListener() {
        return listener != null;
    }

    void dispatch(String action, double seekTime) {
        // Play / next / previous / seek start network work in the WebView (a fresh link, buffering). After a pause
        // the playback wake lock is gone (60 s grace), so with the screen off (headset, lock screen going dark) the CPU
        // could sleep before the song starts: keep it awake for a while first, and bring the service back if it went.
        if (!"pause".equals(action) && !"stop".equals(action)) MediaPlaybackService.wakeForCommand(app);
        if (listener == null) {
            android.util.Log.w("MarrowMedia", "no web app listening; dropped " + action);
            return;
        }
        android.util.Log.i("MarrowMedia", "action " + action + " (state " + state + ")");
        listener.onAction(action, seekTime);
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
        state = next;
        if (!session.isActive()) session.setActive(true);
        applyState();
        if (durationChanged) applyMetadata();
    }

    void setPosition(double position, double duration, double rate) {
        boolean durationChanged = setTimes(position, duration);
        if (!Double.isNaN(rate) && rate > 0) speed = (float) rate;
        applyState();
        if (durationChanged) applyMetadata();
    }

    /** Nothing playing any more (long pause, logout, app closed): hide the player everywhere. */
    void clear() {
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
            .addAction(
                playing ? R.drawable.marrow_media_pause : R.drawable.marrow_media_play,
                playing ? "Pause" : "Play",
                serviceIntent(MediaPlaybackService.ACTION_PLAY_PAUSE, 2)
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
        return PendingIntent.getService(app, requestCode, intent, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    private PendingIntent openAppIntent() {
        // Explicit activity, not getLaunchIntentForPackage(): the launcher entry is an activity-alias that changes
        // with the app icon (icons/MarrowIconPlugin.java); a task opened from here then never depends on one.
        Intent launch = new Intent(app, MarrowActivity.class).setAction(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER);
        launch.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        return PendingIntent.getActivity(app, 0, launch, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }
}
