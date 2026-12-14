package com.parvpaigwar.marrow.media;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.util.Log;
import android.view.KeyEvent;

/**
 * Media buttons (earbuds, headset, car) that arrive while Marrow's MediaSession is not active, i.e. after the
 * lock-screen player was hidden (paused for a long time). Android then sends the key to the media-button receiver of
 * the app that played last ({@link NowPlaying} registers this one with MediaSessionCompat.setMediaButtonReceiver).
 * Without it a Play from the earbuds after a long pause went nowhere (or to another app).
 *
 * The key goes straight to NowPlaying (broadcast receivers run on the main thread): a Play shows the paused player
 * again, brings the foreground service back and tells the web app, which resumes the song at the same second.
 * Nothing happens when the app's WebView is gone (process restarted): there is no song to resume then.
 */
public class MediaButtonEvents extends BroadcastReceiver {

    @Override
    @SuppressWarnings("deprecation")
    public void onReceive(Context context, Intent intent) {
        if (intent == null || !Intent.ACTION_MEDIA_BUTTON.equals(intent.getAction())) return;
        KeyEvent key = intent.getParcelableExtra(Intent.EXTRA_KEY_EVENT);
        if (key == null) return;
        Log.i("MarrowMedia", "media button while no session is active: " + KeyEvent.keyCodeToString(key.getKeyCode()));
        try {
            NowPlaying.get(context).handleMediaKey(key);
        } catch (RuntimeException e) {
            Log.w("MarrowMedia", "media button not handled", e);
        }
    }
}
