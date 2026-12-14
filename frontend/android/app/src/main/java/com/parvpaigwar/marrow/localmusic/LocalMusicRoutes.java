package com.parvpaigwar.marrow.localmusic;

import android.content.ContentResolver;
import android.content.ContentUris;
import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.media.MediaMetadataRetriever;
import android.net.Uri;
import android.os.Build;
import android.os.ParcelFileDescriptor;
import android.provider.MediaStore;
import android.util.Log;
import android.util.LruCache;
import android.util.Size;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.FileInputStream;
import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.HashMap;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Answers the WebView's requests for the phone's own songs (see MarrowLocalMusicPlugin):
 *   GET {local url}/_marrow_local_/audio/<MediaStore id>          the file, with real Range support (206)
 *   GET {local url}/_marrow_local_/art/<MediaStore id>?s=<px>     a small JPEG cover (404 when the song has none)
 * Only MediaStore audio ids are served (never a path), only to the app's own local host, only while Marrow holds
 * the read permission (otherwise the provider throws and the answer is 404). Runs on the WebView's IO threads.
 */
final class LocalMusicRoutes {

    static final String PREFIX_NO_SLASH = "/_marrow_local_";
    private static final String PREFIX = PREFIX_NO_SLASH + "/";
    private static final String TAG = "MarrowLocalMusic";
    private static final Pattern RANGE = Pattern.compile("bytes=(\\d*)-(\\d*)");
    private static final byte[] NONE = new byte[0];

    private final Context context;
    private final String localUrl;
    private final String host;
    /** Covers already made (key "id@px"); NONE = that song has no cover. ~4 MB. */
    private final LruCache<String, byte[]> art = new LruCache<String, byte[]>(4 * 1024 * 1024) {
        @Override
        protected int sizeOf(String key, byte[] value) {
            return Math.max(1, value.length);
        }
    };

    LocalMusicRoutes(Context context, String localUrl) {
        this.context = context.getApplicationContext();
        this.localUrl = localUrl == null ? "https://localhost" : localUrl.replaceAll("/+$", "");
        this.host = Uri.parse(this.localUrl).getHost();
    }

    /** What the JS side prefixes ids with, e.g. "https://localhost/_marrow_local_". */
    String base() {
        return localUrl + PREFIX_NO_SLASH;
    }

    /** Every external volume on Android 10+ (SD cards too), the primary one before. */
    static Uri collection() {
        return Build.VERSION.SDK_INT >= 29
            ? MediaStore.Audio.Media.getContentUri(MediaStore.VOLUME_EXTERNAL)
            : MediaStore.Audio.Media.EXTERNAL_CONTENT_URI;
    }

    /** Our answer, or null = not one of our paths (the request goes on to Capacitor's local server). */
    WebResourceResponse handle(WebResourceRequest request) {
        Uri url = request.getUrl();
        String path = url.getPath();
        if (path == null || !path.startsWith(PREFIX)) return null;
        if (host != null && !host.equalsIgnoreCase(url.getHost())) return null;
        if (!"GET".equalsIgnoreCase(request.getMethod()) && !"HEAD".equalsIgnoreCase(request.getMethod())) return status(405, "Method Not Allowed");
        String[] parts = path.substring(PREFIX.length()).split("/");
        if (parts.length != 2) return status(404, "Not Found");
        long id;
        try {
            id = Long.parseLong(parts[1]);
        } catch (NumberFormatException e) {
            return status(404, "Not Found");
        }
        try {
            if ("audio".equals(parts[0])) return audio(id, request.getRequestHeaders());
            if ("art".equals(parts[0])) return art(id, url.getQueryParameter("s"));
        } catch (SecurityException e) {
            Log.w(TAG, "no permission for " + parts[0] + " " + id);
        } catch (Exception | OutOfMemoryError e) {
            Log.w(TAG, parts[0] + " " + id + " failed", e);
        }
        return status(404, "Not Found");
    }

    // ---- audio ----

    private WebResourceResponse audio(long id, Map<String, String> requestHeaders) throws IOException {
        ContentResolver resolver = context.getContentResolver();
        Uri uri = ContentUris.withAppendedId(collection(), id);
        ParcelFileDescriptor pfd = resolver.openFileDescriptor(uri, "r");
        if (pfd == null) return status(404, "Not Found");
        long size = pfd.getStatSize(); // -1 = unknown
        String mime = resolver.getType(uri);
        if (mime == null || !mime.startsWith("audio/")) mime = "audio/mpeg";
        FileInputStream in = new ParcelFileDescriptor.AutoCloseInputStream(pfd);

        Map<String, String> headers = new HashMap<>();
        headers.put("Accept-Ranges", "bytes");
        headers.put("Access-Control-Allow-Origin", "*");
        headers.put("Cache-Control", "no-store");

        String range = header(requestHeaders, "Range");
        Matcher m = range != null ? RANGE.matcher(range.trim()) : null;
        if (m != null && m.matches() && size > 0) {
            long start;
            long end;
            if (m.group(1).isEmpty()) {
                // "bytes=-500" = the last 500 bytes
                long suffix = m.group(2).isEmpty() ? 0 : Long.parseLong(m.group(2));
                start = Math.max(0, size - suffix);
                end = size - 1;
            } else {
                start = Long.parseLong(m.group(1));
                end = m.group(2).isEmpty() ? size - 1 : Math.min(Long.parseLong(m.group(2)), size - 1);
            }
            if (start >= size || end < start) {
                in.close();
                headers.put("Content-Range", "bytes */" + size);
                return new WebResourceResponse(mime, null, 416, "Range Not Satisfiable", headers, new ByteArrayInputStream(NONE));
            }
            seek(in, start);
            long length = end - start + 1;
            headers.put("Content-Range", "bytes " + start + "-" + end + "/" + size);
            headers.put("Content-Length", String.valueOf(length));
            return new WebResourceResponse(mime, null, 206, "Partial Content", headers, new Limited(in, length));
        }
        if (size > 0) headers.put("Content-Length", String.valueOf(size));
        return new WebResourceResponse(mime, null, 200, "OK", headers, in);
    }

    private static void seek(FileInputStream in, long to) throws IOException {
        if (to <= 0) return;
        try {
            in.getChannel().position(to);
        } catch (IOException e) {
            // not a seekable descriptor (should not happen for MediaStore files): skip forward instead
            long left = to;
            while (left > 0) {
                long n = in.skip(left);
                if (n <= 0) throw new IOException("could not seek to " + to);
                left -= n;
            }
        }
    }

    private static String header(Map<String, String> headers, String name) {
        if (headers == null) return null;
        for (Map.Entry<String, String> e : headers.entrySet()) {
            if (e.getKey() != null && e.getKey().equalsIgnoreCase(name)) return e.getValue();
        }
        return null;
    }

    /** Reads at most `left` bytes, then reports the end (the 206 body is exactly the asked range). */
    private static final class Limited extends FilterInputStream {

        private long left;

        Limited(InputStream in, long length) {
            super(in);
            this.left = length;
        }

        @Override
        public int read() throws IOException {
            if (left <= 0) return -1;
            int b = super.read();
            if (b >= 0) left--;
            return b;
        }

        @Override
        public int read(byte[] buffer, int offset, int count) throws IOException {
            if (left <= 0) return -1;
            int n = super.read(buffer, offset, (int) Math.min(count, left));
            if (n > 0) left -= n;
            return n;
        }

        @Override
        public long skip(long n) throws IOException {
            long done = super.skip(Math.min(n, left));
            if (done > 0) left -= done;
            return done;
        }

        @Override
        public int available() throws IOException {
            return (int) Math.min(super.available(), left);
        }
    }

    // ---- covers ----

    private WebResourceResponse art(long id, String sizeParam) {
        int px = 160;
        try {
            if (sizeParam != null) px = Integer.parseInt(sizeParam);
        } catch (NumberFormatException ignored) {}
        px = Math.max(48, Math.min(640, px));
        String key = id + "@" + px;
        byte[] jpeg = art.get(key);
        if (jpeg == null) {
            jpeg = makeArt(id, px);
            art.put(key, jpeg);
        }
        if (jpeg.length == 0) return status(404, "Not Found");
        Map<String, String> headers = new HashMap<>();
        headers.put("Cache-Control", "private, max-age=86400");
        headers.put("Access-Control-Allow-Origin", "*");
        headers.put("Content-Length", String.valueOf(jpeg.length));
        return new WebResourceResponse("image/jpeg", null, 200, "OK", headers, new ByteArrayInputStream(jpeg));
    }

    private byte[] makeArt(long id, int px) {
        Bitmap bitmap = null;
        try {
            Uri uri = ContentUris.withAppendedId(collection(), id);
            if (Build.VERSION.SDK_INT >= 29) {
                try {
                    bitmap = context.getContentResolver().loadThumbnail(uri, new Size(px, px), null);
                } catch (IOException e) {
                    bitmap = null; // no embedded / album art
                }
            } else {
                bitmap = legacyAlbumArt(id, px);
                if (bitmap == null) bitmap = embedded(uri, px);
            }
            if (bitmap == null) return NONE;
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            bitmap.compress(Bitmap.CompressFormat.JPEG, 82, out);
            return out.toByteArray();
        } catch (Exception | OutOfMemoryError e) {
            Log.w(TAG, "cover " + id + " not made", e);
            return NONE;
        } finally {
            if (bitmap != null) bitmap.recycle();
        }
    }

    /** Android 9 and older: the album's cached art (content://media/external/audio/albumart/<albumId>). */
    private Bitmap legacyAlbumArt(long id, int px) {
        long albumId = -1;
        ContentResolver resolver = context.getContentResolver();
        try (android.database.Cursor c = resolver.query(ContentUris.withAppendedId(collection(), id), new String[] { MediaStore.Audio.Media.ALBUM_ID }, null, null, null)) {
            if (c != null && c.moveToFirst() && !c.isNull(0)) albumId = c.getLong(0);
        } catch (Exception e) {
            return null;
        }
        if (albumId < 0) return null;
        Uri artUri = ContentUris.withAppendedId(Uri.parse("content://media/external/audio/albumart"), albumId);
        try {
            BitmapFactory.Options bounds = new BitmapFactory.Options();
            bounds.inJustDecodeBounds = true;
            try (InputStream in = resolver.openInputStream(artUri)) {
                if (in == null) return null;
                BitmapFactory.decodeStream(in, null, bounds);
            }
            BitmapFactory.Options opts = new BitmapFactory.Options();
            opts.inSampleSize = sampleSize(bounds.outWidth, bounds.outHeight, px);
            try (InputStream in = resolver.openInputStream(artUri)) {
                if (in == null) return null;
                return scale(BitmapFactory.decodeStream(in, null, opts), px);
            }
        } catch (Exception e) {
            return null;
        }
    }

    /** The picture inside the file (ID3 APIC etc.), Android 9 and older when the album has no cached art. */
    private Bitmap embedded(Uri uri, int px) {
        MediaMetadataRetriever r = new MediaMetadataRetriever();
        try {
            r.setDataSource(context, uri);
            byte[] bytes = r.getEmbeddedPicture();
            if (bytes == null) return null;
            BitmapFactory.Options bounds = new BitmapFactory.Options();
            bounds.inJustDecodeBounds = true;
            BitmapFactory.decodeByteArray(bytes, 0, bytes.length, bounds);
            BitmapFactory.Options opts = new BitmapFactory.Options();
            opts.inSampleSize = sampleSize(bounds.outWidth, bounds.outHeight, px);
            return scale(BitmapFactory.decodeByteArray(bytes, 0, bytes.length, opts), px);
        } catch (Exception e) {
            return null;
        } finally {
            try {
                r.release();
            } catch (Exception ignored) {}
        }
    }

    private static int sampleSize(int w, int h, int px) {
        int sample = 1;
        while (w > 0 && h > 0 && w / (sample * 2) >= px && h / (sample * 2) >= px) sample *= 2;
        return sample;
    }

    private static Bitmap scale(Bitmap b, int px) {
        if (b == null) return null;
        int max = Math.max(b.getWidth(), b.getHeight());
        if (max <= px) return b;
        float f = px / (float) max;
        Bitmap s = Bitmap.createScaledBitmap(b, Math.max(1, Math.round(b.getWidth() * f)), Math.max(1, Math.round(b.getHeight() * f)), true);
        if (s != b) b.recycle();
        return s;
    }

    private static WebResourceResponse status(int code, String reason) {
        Map<String, String> headers = new HashMap<>();
        headers.put("Cache-Control", "no-store");
        return new WebResourceResponse("text/plain", "UTF-8", code, reason, headers, new ByteArrayInputStream(NONE));
    }
}
