package com.parvpaigwar.marrow.icons;

import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Rect;
import android.util.Base64;
import android.util.Log;
import androidx.core.content.pm.ShortcutInfoCompat;
import androidx.core.content.pm.ShortcutManagerCompat;
import androidx.core.graphics.drawable.IconCompat;
import com.parvpaigwar.marrow.MarrowActivity;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Collections;
import java.util.List;

/**
 * "Your picture" as a home-screen icon (MarrowIcon.pinShortcut / disableShortcut).
 *
 * Android can't make an arbitrary picture the app's real launcher icon: launcher icons must be compiled into the APK
 * (the activity-aliases in MarrowIconPlugin). What apps do instead: a PINNED SHORTCUT with that picture
 * (ShortcutManagerCompat.requestPinShortcut). The launcher asks the listener to add it to the home screen; it opens
 * Marrow (MarrowActivity, explicitly, like the media notification). Some launchers badge it with the app icon.
 * Needs a launcher that supports pinning (isRequestPinShortcutSupported). One stable id, "marrow-custom": a new
 * picture updates the pinned shortcut instead of adding a second one; removing the picture disables it.
 *
 * Picture → adaptive bitmap: 432×432 px (108dp at 4x). Only the inner 72dp (288 px) is ever visible (the launcher
 * masks it to its shape), so the picture fills that inner square; the outer ring is a dimmed, stretched copy of it so
 * launcher motion / parallax never shows a hard edge. Round masks cut the picture's corners (like any photo icon).
 * Everything here runs off the main thread except the ShortcutManager calls.
 */
final class CustomIconShortcut {

    static final String ID = "marrow-custom";
    private static final String TAG = "MarrowIcon";
    private static final int SIZE = 432; // full adaptive layer (108dp)
    private static final int VISIBLE = 288; // visible viewport (72dp)
    private static final int MAX_BYTES = 3 * 1024 * 1024;
    private static final int MAX_DECODE_PX = 1024;

    private CustomIconShortcut() {}

    /** The picture's bytes: a data URL / bare base64, or an https URL downloaded with timeouts. */
    static byte[] load(String url, String data) throws Exception {
        if (data != null && !data.isEmpty()) {
            int comma = data.startsWith("data:") ? data.indexOf(',') : -1;
            byte[] raw = Base64.decode(comma >= 0 ? data.substring(comma + 1) : data, Base64.DEFAULT);
            if (raw.length == 0 || raw.length > MAX_BYTES) throw new IllegalArgumentException("bad picture data");
            return raw;
        }
        if (url == null || !url.startsWith("https://")) throw new IllegalArgumentException("https url or data needed");
        HttpURLConnection connection = (HttpURLConnection) new URL(url).openConnection();
        connection.setConnectTimeout(8000);
        connection.setReadTimeout(10000);
        connection.setInstanceFollowRedirects(true);
        try {
            int code = connection.getResponseCode();
            if (code / 100 != 2) throw new IllegalStateException("HTTP " + code);
            try (InputStream in = connection.getInputStream(); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
                byte[] buffer = new byte[16 * 1024];
                int total = 0;
                int n;
                while ((n = in.read(buffer)) != -1) {
                    total += n;
                    if (total > MAX_BYTES) throw new IllegalStateException("picture too big");
                    out.write(buffer, 0, n);
                }
                return out.toByteArray();
            }
        } finally {
            connection.disconnect();
        }
    }

    /** Decoded (sampled down to ≤ ~1024 px) and drawn into a 432×432 adaptive bitmap. */
    static Bitmap adaptiveBitmap(byte[] bytes) {
        BitmapFactory.Options bounds = new BitmapFactory.Options();
        bounds.inJustDecodeBounds = true;
        BitmapFactory.decodeByteArray(bytes, 0, bytes.length, bounds);
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) throw new IllegalArgumentException("not a picture");
        BitmapFactory.Options options = new BitmapFactory.Options();
        options.inSampleSize = 1;
        while (Math.max(bounds.outWidth, bounds.outHeight) / (options.inSampleSize * 2) >= MAX_DECODE_PX) options.inSampleSize *= 2;
        Bitmap src = BitmapFactory.decodeByteArray(bytes, 0, bytes.length, options);
        if (src == null) throw new IllegalArgumentException("not a picture");
        int side = Math.min(src.getWidth(), src.getHeight());
        int left = (src.getWidth() - side) / 2;
        int top = (src.getHeight() - side) / 2;
        Rect square = new Rect(left, top, left + side, top + side);

        Bitmap out = Bitmap.createBitmap(SIZE, SIZE, Bitmap.Config.ARGB_8888);
        Canvas canvas = new Canvas(out);
        Paint paint = new Paint(Paint.FILTER_BITMAP_FLAG | Paint.ANTI_ALIAS_FLAG | Paint.DITHER_FLAG);
        canvas.drawColor(Color.rgb(13, 7, 20)); // Marrow's night, under a picture with transparency
        canvas.drawBitmap(src, square, new Rect(0, 0, SIZE, SIZE), paint); // outer ring: the picture, stretched...
        canvas.drawColor(Color.argb(140, 13, 7, 20)); // ...and dimmed
        int inset = (SIZE - VISIBLE) / 2;
        canvas.drawBitmap(src, square, new Rect(inset, inset, inset + VISIBLE, inset + VISIBLE), paint);
        if (src != out) src.recycle();
        return out;
    }

    static ShortcutInfoCompat info(Context ctx, Bitmap icon, String label) {
        // Opens Marrow's real activity explicitly (never an alias, which may be disabled after an icon switch)
        Intent open = new Intent(ctx, MarrowActivity.class).setAction(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        return new ShortcutInfoCompat.Builder(ctx, ID)
            .setShortLabel(label)
            .setLongLabel(label)
            .setIcon(IconCompat.createWithAdaptiveBitmap(icon))
            .setIntent(open)
            .build();
    }

    static boolean supported(Context ctx) {
        try {
            return ShortcutManagerCompat.isRequestPinShortcutSupported(ctx);
        } catch (Exception e) {
            return false;
        }
    }

    /** Is "marrow-custom" pinned on the home screen (enabled or disabled)? Android 7.1+ only (older: false). */
    static boolean pinned(Context ctx) {
        try {
            List<ShortcutInfoCompat> list = ShortcutManagerCompat.getShortcuts(ctx, ShortcutManagerCompat.FLAG_MATCH_PINNED);
            for (ShortcutInfoCompat s : list) if (ID.equals(s.getId())) return true;
        } catch (Exception e) {
            Log.w(TAG, "reading pinned shortcuts failed", e);
        }
        return false;
    }

    /** Main thread. Already pinned → re-enabled + updated in place; else the launcher is asked to pin it. */
    static Result publish(Context ctx, Bitmap icon, String label) {
        Result r = new Result();
        r.supported = supported(ctx);
        ShortcutInfoCompat info = info(ctx, icon, label);
        List<ShortcutInfoCompat> list = Collections.singletonList(info);
        if (pinned(ctx)) {
            try {
                ShortcutManagerCompat.enableShortcuts(ctx, list); // no-op when it is enabled
                r.updated = ShortcutManagerCompat.updateShortcuts(ctx, list);
            } catch (Exception e) {
                Log.w(TAG, "updating the pinned shortcut failed", e);
            }
            if (r.updated) return r;
        }
        if (r.supported) {
            try {
                r.requested = ShortcutManagerCompat.requestPinShortcut(ctx, info, null);
            } catch (Exception e) {
                Log.w(TAG, "requestPinShortcut failed", e);
            }
        }
        return r;
    }

    /** The picture was removed in Marrow: the pinned shortcut stays on the home screen but can't be opened. */
    static boolean disable(Context ctx) {
        try {
            if (!pinned(ctx)) return false;
            ShortcutManagerCompat.disableShortcuts(ctx, Collections.singletonList(ID), "You removed this picture in Marrow");
            return true;
        } catch (Exception e) {
            Log.w(TAG, "disabling the shortcut failed", e);
            return false;
        }
    }

    static final class Result {
        boolean supported;
        boolean requested;
        boolean updated;
    }
}
