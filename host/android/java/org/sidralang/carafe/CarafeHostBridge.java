package org.sidralang.carafe;

import android.app.Activity;
import android.content.ClipData;
import android.content.ClipDescription;
import android.content.ClipboardManager;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.content.res.Configuration;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.provider.OpenableColumns;
import android.provider.Settings;
import android.util.Base64;
import android.view.View;
import android.view.Window;
import android.view.WindowInsetsController;
import android.webkit.MimeTypeMap;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;

/**
 * Thin Android platform IO adapter for `carafe_host_*` externs:
 * HTTP, SSE streaming, timers, clipboard (+ image paste), FileProvider-safe openUrl,
 * async image fetch/decode with recycle, streaming multi-file picker, IME focus, and system queries.
 * Zero gesture/physics/layout/state logic.
 *
 * Process-scoped IO pool and timer registry survive Activity recreation (config changes,
 * split-screen, or "Don't keep activities") so the long-lived Sidra runtime never hits a
 * shut-down executor or loses active timers.
 */
public final class CarafeHostBridge {
    public static final int REQ_CODE_PICK_FILES = 0x4346;
    private static final int MAX_FALLBACK_BASE64_BYTES = 4 * 1024 * 1024;
    private static final long STALE_UPLOAD_TTL_MS = 2L * 3600L * 1000L;

    // Process-scoped daemon pool: never shut down on Activity onDestroy().
    private static final ExecutorService sIoPool = Executors.newCachedThreadPool(r -> {
        Thread t = new Thread(r, "carafe-io");
        t.setDaemon(true);
        return t;
    });
    private static final Object sSingletonLock = new Object();
    private static CarafeHostBridge sShared = null;
    private static final AtomicInteger sFileHandleSeq = new AtomicInteger(1);

    private final Context appContext;
    private final CarafeTextRasterizer rasterizer;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());

    private volatile Activity activity;
    private volatile CarafeView view;

    private final ConcurrentHashMap<Integer, Runnable> timers = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<Integer, HttpURLConnection> httpConns = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<Integer, HttpURLConnection> sseConns = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<Integer, String> fileHandles = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String, AtomicLong> imageDecodeGen = new ConcurrentHashMap<>();
    private volatile int pendingPickReqId = 0;
    private volatile int pendingPickMaxBytes = 16 * 1024 * 1024;

    public CarafeHostBridge(Activity activity, CarafeView view, CarafeTextRasterizer rasterizer) {
        this.appContext = activity.getApplicationContext();
        this.activity = activity;
        this.view = view;
        this.rasterizer = rasterizer;
        sweepStaleUploadTempFilesAsync();
    }

    /**
     * Obtain or rebind the process-level bridge for a newly created `CarafeActivity`.
     */
    public static CarafeHostBridge obtain(Activity activity, CarafeView view, CarafeTextRasterizer rasterizer) {
        synchronized (sSingletonLock) {
            if (sShared == null) {
                sShared = new CarafeHostBridge(activity, view, rasterizer);
            } else {
                sShared.attach(activity, view);
            }
            return sShared;
        }
    }

    public static CarafeHostBridge shared() {
        synchronized (sSingletonLock) {
            return sShared;
        }
    }

    public void attach(Activity activity, CarafeView view) {
        this.activity = activity;
        this.view = view;
    }

    public void detach(Activity dyingActivity) {
        if (dyingActivity == null || this.activity == dyingActivity) {
            this.activity = null;
            this.view = null;
        }
    }

    private void requestViewRedraw() {
        CarafeView v = this.view;
        if (v != null) {
            v.requestRedraw();
        }
    }

    public void requestRedraw() {
        if (Looper.myLooper() == Looper.getMainLooper()) {
            requestViewRedraw();
        } else {
            mainHandler.post(this::requestViewRedraw);
        }
    }

    public void focusIme(int inputId, String text, float x, float y, float w, float h, String enterKeyHint) {
        mainHandler.post(() -> {
            CarafeView v = this.view;
            if (v != null) v.focusIme(inputId, text, x, y, w, h, enterKeyHint);
        });
    }

    public void blurIme() {
        mainHandler.post(() -> {
            CarafeView v = this.view;
            if (v != null) v.blurIme();
        });
    }

    public void httpSend(int reqId, String method, String urlStr, String headersJson, byte[] body) {
        sIoPool.execute(() -> {
            HttpURLConnection conn = null;
            try {
                URL url = new URL(urlStr);
                conn = (HttpURLConnection) url.openConnection();
                httpConns.put(reqId, conn);
                String m = (method != null && !method.isEmpty()) ? method : "GET";
                conn.setRequestMethod(m);
                conn.setConnectTimeout(20000);
                conn.setReadTimeout(60000);
                applyHeaders(conn, headersJson);
                if (body != null && body.length > 0 && !"GET".equals(m) && !"HEAD".equals(m)) {
                    conn.setDoOutput(true);
                    try (OutputStream os = conn.getOutputStream()) {
                        os.write(body);
                    }
                }
                int status = conn.getResponseCode();
                InputStream is = status >= 400 ? conn.getErrorStream() : conn.getInputStream();
                String respBody = is != null ? readAllUtf8(is) : "";
                if (httpConns.remove(reqId) != null) {
                    mainHandler.post(() -> {
                        CarafeNative.nativeOnHttpResponse(reqId, status, respBody);
                        requestViewRedraw();
                    });
                }
            } catch (Throwable t) {
                if (httpConns.remove(reqId) != null) {
                    String msg = t.getMessage() != null ? t.getMessage() : t.toString();
                    mainHandler.post(() -> {
                        CarafeNative.nativeOnHttpResponse(reqId, 0, msg);
                        requestViewRedraw();
                    });
                }
            } finally {
                if (conn != null) {
                    try { conn.disconnect(); } catch (Throwable ignored) {}
                }
            }
        });
    }

    public void httpSendFileSlice(int reqId, String method, String urlStr, String headersJson, int handleId, int offset, int len) {
        String path = fileHandles.get(handleId);
        if (path == null) {
            mainHandler.post(() -> {
                CarafeNative.nativeOnHttpResponse(reqId, 0, "invalid file handle");
                requestViewRedraw();
            });
            return;
        }
        sIoPool.execute(() -> {
            try (FileInputStream fis = new FileInputStream(path)) {
                if (offset > 0) {
                    long rem = offset;
                    while (rem > 0) {
                        long skipped = fis.skip(rem);
                        if (skipped <= 0) {
                            throw new java.io.EOFException("short skip");
                        }
                        rem -= skipped;
                    }
                }
                int want = Math.max(0, len);
                byte[] buf = new byte[want];
                int got = 0;
                while (got < want) {
                    int n = fis.read(buf, got, want - got);
                    if (n <= 0) break;
                    got += n;
                }
                byte[] slice = (got == want) ? buf : java.util.Arrays.copyOf(buf, got);
                httpSend(reqId, method, urlStr, headersJson, slice);
            } catch (Throwable t) {
                String msg = t.getMessage() != null ? t.getMessage() : "slice read error";
                mainHandler.post(() -> {
                    CarafeNative.nativeOnHttpResponse(reqId, 0, msg);
                    requestViewRedraw();
                });
            }
        });
    }

    public void httpAbort(int reqId) {
        HttpURLConnection conn = httpConns.remove(reqId);
        if (conn != null) {
            sIoPool.execute(() -> {
                try { conn.disconnect(); } catch (Throwable ignored) {}
            });
        }
    }

    public void fileClose(int handleId) {
        String path = fileHandles.remove(handleId);
        if (path != null) {
            try { new File(path).delete(); } catch (Throwable ignored) {}
        }
    }

    public String filePath(int handleId) {
        String p = fileHandles.get(handleId);
        return p != null ? p : "";
    }

    public void sseOpen(int subId, String urlStr) {
        sseClose(subId);
        sIoPool.execute(() -> {
            HttpURLConnection conn = null;
            try {
                URL url = new URL(urlStr);
                conn = (HttpURLConnection) url.openConnection();
                sseConns.put(subId, conn);
                conn.setRequestMethod("GET");
                conn.setRequestProperty("Accept", "text/event-stream");
                conn.setRequestProperty("Accept-Encoding", "identity");
                conn.setRequestProperty("Cache-Control", "no-cache");
                conn.setConnectTimeout(20000);
                conn.setReadTimeout(0);
                int status = conn.getResponseCode();
                if (status < 200 || status >= 300) {
                    throw new IOException("HTTP " + status);
                }
                try (InputStream is = conn.getInputStream()) {
                    byte[] buf = new byte[4096];
                    int n;
                    while (sseConns.containsKey(subId) && (n = is.read(buf)) > 0) {
                        final String chunk = new String(buf, 0, n, StandardCharsets.UTF_8);
                        mainHandler.post(() -> {
                            CarafeNative.nativeOnSseChunk(subId, chunk);
                            requestViewRedraw();
                        });
                    }
                }
                if (sseConns.remove(subId) != null) {
                    mainHandler.post(() -> {
                        CarafeNative.nativeOnSseError(subId, "sse closed");
                        requestViewRedraw();
                    });
                }
            } catch (Throwable t) {
                if (sseConns.remove(subId) != null) {
                    String msg = t.getMessage() != null ? t.getMessage() : "sse error";
                    mainHandler.post(() -> {
                        CarafeNative.nativeOnSseError(subId, msg);
                        requestViewRedraw();
                    });
                }
            } finally {
                if (conn != null) {
                    try { conn.disconnect(); } catch (Throwable ignored) {}
                }
            }
        });
    }

    public void sseClose(int subId) {
        HttpURLConnection conn = sseConns.remove(subId);
        if (conn != null) {
            sIoPool.execute(() -> {
                try { conn.disconnect(); } catch (Throwable ignored) {}
            });
        }
    }

    public void timerStart(int timerId, int delayMs, boolean repeat) {
        timerStop(timerId);
        long delay = Math.max(1L, delayMs);
        final Runnable[] box = new Runnable[1];
        box[0] = () -> {
            if (!timers.containsKey(timerId)) return;
            if (!repeat) {
                timers.remove(timerId);
            } else {
                mainHandler.postDelayed(box[0], delay);
            }
            CarafeNative.nativeOnTimer(timerId);
            requestViewRedraw();
        };
        timers.put(timerId, box[0]);
        mainHandler.postDelayed(box[0], delay);
    }

    public void timerStop(int timerId) {
        Runnable r = timers.remove(timerId);
        if (r != null) {
            mainHandler.removeCallbacks(r);
        }
    }

    public void clipboardWrite(String plain, String html) {
        mainHandler.post(() -> {
            ClipboardManager cm = (ClipboardManager) appContext.getSystemService(Context.CLIPBOARD_SERVICE);
            if (cm == null) return;
            ClipData clip = (html != null && !html.isEmpty())
                ? ClipData.newHtmlText("carafe", plain != null ? plain : "", html)
                : ClipData.newPlainText("carafe", plain != null ? plain : "");
            cm.setPrimaryClip(clip);
        });
    }

    public void clipboardRead() {
        mainHandler.post(() -> {
            ClipboardManager cm = (ClipboardManager) appContext.getSystemService(Context.CLIPBOARD_SERVICE);
            if (cm != null && cm.hasPrimaryClip()) {
                ClipData cd = cm.getPrimaryClip();
                if (cd != null && cd.getItemCount() > 0) {
                    ClipData.Item item = cd.getItemAt(0);
                    Uri uri = item.getUri();
                    if (uri != null && CarafeNative.nativeFilePasteInfo(0) > 0) {
                        String mime = appContext.getContentResolver().getType(uri);
                        if (mime != null && !mime.startsWith("text/")) {
                            deliverPastedContentUri(uri, cd.getDescription(), null);
                            return;
                        }
                    }
                    CharSequence cs = item.coerceToText(appContext);
                    String text = cs != null ? cs.toString() : "";
                    CarafeNative.nativeOnClipboard(text);
                    requestViewRedraw();
                    return;
                }
            }
            CarafeNative.nativeOnClipboard("");
            requestViewRedraw();
        });
    }

    /**
     * Stream a pasted image/file URI (from Android IME {@code commitContent} or clipboard) into a
     * managed temp file and deliver it via {@code carafe_on_file_handle("paste", ...)} without OOM.
     */
    public void deliverPastedContentUri(Uri uri, ClipDescription desc, Runnable onFinished) {
        if (uri == null) {
            if (onFinished != null) onFinished.run();
            return;
        }
        int pasteNodeId = CarafeNative.nativeFilePasteInfo(1);
        int pasteLimit = CarafeNative.nativeFilePasteInfo(2);
        final int nodeId = pasteNodeId;
        final int limit = pasteLimit > 0 ? pasteLimit : (16 * 1024 * 1024);

        sIoPool.execute(() -> {
            try {
                deliverContentUriAsHandle("paste", nodeId, uri, desc, limit);
            } finally {
                if (onFinished != null) {
                    try { onFinished.run(); } catch (Throwable ignored) {}
                }
            }
        });
    }

    public void openUrl(String url) {
        if (url == null || url.isEmpty()) return;
        mainHandler.post(() -> {
            try {
                Uri parsed = Uri.parse(url);
                Intent intent;
                if ("file".equalsIgnoreCase(parsed.getScheme())) {
                    String path = parsed.getPath();
                    if (path == null || path.isEmpty()) return;
                    File f = new File(path);
                    if (!f.exists() || !f.isFile()) return;
                    String authority = appContext.getPackageName() + ".fileprovider";
                    Uri contentUri = CarafeFileProvider.getUriForFile(appContext, authority, f);
                    String mime = CarafeFileProvider.guessMimeType(f);
                    intent = new Intent(Intent.ACTION_VIEW);
                    intent.setDataAndType(contentUri, mime);
                    intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                } else {
                    intent = new Intent(Intent.ACTION_VIEW, parsed);
                }
                Activity act = this.activity;
                if (act != null && !act.isFinishing()) {
                    act.startActivity(intent);
                } else {
                    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    appContext.startActivity(intent);
                }
            } catch (Throwable ignored) {}
        });
    }

    public int reducedMotion() {
        try {
            float scale = Settings.Global.getFloat(
                appContext.getContentResolver(), Settings.Global.ANIMATOR_DURATION_SCALE, 1.0f
            );
            return scale <= 0.0f ? 1 : 0;
        } catch (Throwable ignored) {
            return 0;
        }
    }

    public int darkMode() {
        Activity act = this.activity;
        Context ctx = act != null ? act : appContext;
        int uiMode = ctx.getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK;
        return uiMode == Configuration.UI_MODE_NIGHT_YES ? 1 : 0;
    }

    public String systemLocale() {
        Locale loc = Locale.getDefault();
        return loc != null ? loc.toLanguageTag() : "en-US";
    }

    public void setWindowAppearance(boolean dark, int bgRgba) {
        mainHandler.post(() -> {
            Activity act = this.activity;
            if (act == null || act.isFinishing()) return;
            Window w = act.getWindow();
            if (w == null) return;
            int r = (bgRgba >>> 24) & 0xFF;
            int g = (bgRgba >>> 16) & 0xFF;
            int b = (bgRgba >>> 8) & 0xFF;
            int argb = (0xFF << 24) | (r << 16) | (g << 8) | b;
            w.getDecorView().setBackgroundColor(argb);
            if (Build.VERSION.SDK_INT >= 30) {
                WindowInsetsController ctrl = w.getInsetsController();
                if (ctrl != null) {
                    int mask = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                        | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
                    ctrl.setSystemBarsAppearance(dark ? 0 : mask, mask);
                }
            } else if (Build.VERSION.SDK_INT >= 23) {
                View dec = w.getDecorView();
                int flags = dec.getSystemUiVisibility();
                if (dark) flags &= ~View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
                else flags |= View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
                dec.setSystemUiVisibility(flags);
            }
        });
    }

    /**
     * Off-UI-thread Base64 image decoding for {@code carafe_host_upload_image} with per-URL
     * latest-wins ordering and guaranteed {@link Bitmap#recycle()} after GL texture upload.
     */
    public void uploadImageBase64Async(String urlStr, String dataBase64) {
        if (urlStr == null || urlStr.isEmpty() || dataBase64 == null || dataBase64.isEmpty()) return;
        AtomicLong genBox = imageDecodeGen.computeIfAbsent(urlStr, k -> new AtomicLong(0));
        final long myGen = genBox.incrementAndGet();
        sIoPool.execute(() -> {
            if (genBox.get() != myGen) return;
            Bitmap bmp = rasterizer.decodeImageBase64(dataBase64);
            if (genBox.get() != myGen) {
                if (bmp != null) bmp.recycle();
                return;
            }
            final Bitmap decoded = bmp;
            mainHandler.post(() -> {
                try {
                    if (genBox.get() != myGen) return;
                    CarafeNative.nativeOnImageBitmap(
                        urlStr, decoded,
                        decoded != null ? decoded.getWidth() : -1,
                        decoded != null ? decoded.getHeight() : -1
                    );
                    requestViewRedraw();
                } finally {
                    if (decoded != null) decoded.recycle();
                }
            });
        });
    }

    public void fetchImageAsync(String urlStr) {
        if (urlStr == null || urlStr.isEmpty()) return;
        if (urlStr.startsWith("data:")) {
            uploadImageBase64Async(urlStr, urlStr);
            return;
        }
        sIoPool.execute(() -> {
            Bitmap bmp = null;
            HttpURLConnection conn = null;
            try {
                conn = (HttpURLConnection) new URL(urlStr).openConnection();
                conn.setConnectTimeout(15000);
                conn.setReadTimeout(30000);
                if (conn.getResponseCode() >= 200 && conn.getResponseCode() < 300) {
                    try (InputStream is = conn.getInputStream()) {
                        bmp = rasterizer.decodeImageBytes(readAllBytes(is));
                    }
                }
            } catch (Throwable ignored) {
            } finally {
                if (conn != null) {
                    try { conn.disconnect(); } catch (Throwable ignored) {}
                }
            }
            final Bitmap decoded = bmp;
            mainHandler.post(() -> {
                try {
                    CarafeNative.nativeOnImageBitmap(
                        urlStr, decoded,
                        decoded != null ? decoded.getWidth() : -1,
                        decoded != null ? decoded.getHeight() : -1
                    );
                    requestViewRedraw();
                } finally {
                    if (decoded != null) decoded.recycle();
                }
            });
        });
    }

    public void pickFiles(int reqId, String accept, boolean multiple, int maxBytes) {
        pendingPickReqId = reqId;
        pendingPickMaxBytes = maxBytes > 0 ? maxBytes : (16 * 1024 * 1024);
        mainHandler.post(() -> {
            Activity act = this.activity;
            if (act == null || act.isFinishing()) {
                CarafeNative.nativeOnFilePicked(reqId, "", "", 0, "", "picker unavailable");
                return;
            }
            try {
                Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                String[] mimes = parseAcceptMimeTypes(accept);
                if (mimes.length == 1) {
                    intent.setType(mimes[0]);
                } else if (mimes.length > 1) {
                    intent.setType("*/*");
                    intent.putExtra(Intent.EXTRA_MIME_TYPES, mimes);
                } else {
                    intent.setType("*/*");
                }
                intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, multiple);
                act.startActivityForResult(intent, REQ_CODE_PICK_FILES);
            } catch (Throwable t) {
                CarafeNative.nativeOnFilePicked(reqId, "", "", 0, "", "picker unavailable");
            }
        });
    }

    public void onFilePickerResult(int resultCode, Intent data) {
        if (resultCode != Activity.RESULT_OK || data == null) return;
        List<Uri> uris = new ArrayList<>();
        ClipData clip = data.getClipData();
        if (clip != null && clip.getItemCount() > 0) {
            for (int i = 0; i < clip.getItemCount(); i++) {
                Uri u = clip.getItemAt(i).getUri();
                if (u != null) uris.add(u);
            }
        } else {
            Uri single = data.getData();
            if (single != null) uris.add(single);
        }
        if (uris.isEmpty()) return;

        final int reqId = pendingPickReqId;
        final int limit = pendingPickMaxBytes;
        sIoPool.execute(() -> {
            for (Uri uri : uris) {
                deliverContentUriAsHandle("pick", reqId, uri, null, limit);
            }
        });
    }

    private void deliverContentUriAsHandle(
        String kind, int targetId, Uri uri, ClipDescription desc, int limitBytes
    ) {
        ContentResolver cr = appContext.getContentResolver();
        String mime = null;
        try { mime = cr.getType(uri); } catch (Throwable ignored) {}
        if ((mime == null || mime.isEmpty()) && desc != null && desc.getMimeTypeCount() > 0) {
            mime = desc.getMimeType(0);
        }
        if (mime == null || mime.isEmpty()) mime = "application/octet-stream";

        String displayName = queryDisplayName(cr, uri, mime);
        long reportedSize = queryReportedSize(cr, uri);
        if (reportedSize > 0 && reportedSize > limitBytes) {
            final int sz = reportedSize > Integer.MAX_VALUE ? Integer.MAX_VALUE : (int) reportedSize;
            final String fName = displayName;
            final String fMime = mime;
            mainHandler.post(() -> {
                if (!CarafeNative.nativeOnFileHandle(kind, targetId, 0, fName, fMime, sz, "file exceeds size limit")) {
                    if ("paste".equals(kind)) {
                        CarafeNative.nativeOnFilePasted(targetId, fName, fMime, sz, "", "file exceeds size limit");
                    } else {
                        CarafeNative.nativeOnFilePicked(targetId, fName, fMime, sz, "", "file exceeds size limit");
                    }
                }
                requestViewRedraw();
            });
            return;
        }

        File uploadDir = new File(appContext.getCacheDir(), "carafe_uploads");
        uploadDir.mkdirs();
        int handleId = sFileHandleSeq.getAndIncrement();
        File tmpFile = new File(uploadDir, kind + "_" + handleId + "_" + System.currentTimeMillis() + ".bin");
        long total = 0;
        boolean exceeded = false;
        try (InputStream is = cr.openInputStream(uri)) {
            if (is == null) throw new IOException("cannot open uri");
            try (FileOutputStream fos = new FileOutputStream(tmpFile)) {
                byte[] buf = new byte[32768];
                int n;
                while ((n = is.read(buf)) > 0) {
                    total += n;
                    if (total > limitBytes) {
                        exceeded = true;
                        break;
                    }
                    fos.write(buf, 0, n);
                }
            }
        } catch (Throwable t) {
            tmpFile.delete();
            String msg = t.getMessage() != null ? t.getMessage() : "read failed";
            final String fName = displayName;
            final String fMime = mime;
            mainHandler.post(() -> {
                if (!CarafeNative.nativeOnFileHandle(kind, targetId, 0, fName, fMime, 0, msg)) {
                    if ("paste".equals(kind)) {
                        CarafeNative.nativeOnFilePasted(targetId, fName, fMime, 0, "", msg);
                    } else {
                        CarafeNative.nativeOnFilePicked(targetId, fName, fMime, 0, "", msg);
                    }
                }
                requestViewRedraw();
            });
            return;
        }

        if (exceeded) {
            tmpFile.delete();
            final int sz = total > Integer.MAX_VALUE ? Integer.MAX_VALUE : (int) total;
            final String fName = displayName;
            final String fMime = mime;
            mainHandler.post(() -> {
                if (!CarafeNative.nativeOnFileHandle(kind, targetId, 0, fName, fMime, sz, "file exceeds size limit")) {
                    if ("paste".equals(kind)) {
                        CarafeNative.nativeOnFilePasted(targetId, fName, fMime, sz, "", "file exceeds size limit");
                    } else {
                        CarafeNative.nativeOnFilePicked(targetId, fName, fMime, sz, "", "file exceeds size limit");
                    }
                }
                requestViewRedraw();
            });
            return;
        }

        fileHandles.put(handleId, tmpFile.getAbsolutePath());
        final int finalSize = (int) total;
        final String fName = displayName;
        final String fMime = mime;
        mainHandler.post(() -> {
            boolean handled = CarafeNative.nativeOnFileHandle(kind, targetId, handleId, fName, fMime, finalSize, "");
            if (handled) {
                requestViewRedraw();
                return;
            }
            // Fallback for simple Carafe apps that do not register an `onFileHandle` listener.
            sIoPool.execute(() -> {
                String b64 = "";
                String err = "";
                if (finalSize <= MAX_FALLBACK_BASE64_BYTES) {
                    try (FileInputStream fis = new FileInputStream(tmpFile)) {
                        byte[] raw = readAllBytes(fis);
                        b64 = Base64.encodeToString(raw, Base64.NO_WRAP);
                    } catch (Throwable t) {
                        err = t.getMessage() != null ? t.getMessage() : "read failed";
                    }
                } else {
                    err = "file handles unsupported";
                }
                fileClose(handleId);
                final String fB64 = b64;
                final String fErr = err;
                mainHandler.post(() -> {
                    if ("paste".equals(kind)) {
                        CarafeNative.nativeOnFilePasted(targetId, fName, fMime, finalSize, fB64, fErr);
                    } else {
                        CarafeNative.nativeOnFilePicked(targetId, fName, fMime, finalSize, fB64, fErr);
                    }
                    requestViewRedraw();
                });
            });
        });
    }

    private static String[] parseAcceptMimeTypes(String accept) {
        if (accept == null || accept.trim().isEmpty()) return new String[0];
        String[] parts = accept.split(",");
        List<String> out = new ArrayList<>();
        for (String raw : parts) {
            String s = raw.trim();
            if (s.isEmpty() || "public.item".equals(s) || "*/*".equals(s)) {
                return new String[0];
            }
            if (s.contains("/")) {
                out.add(s);
            } else if (s.startsWith(".") && s.length() > 1) {
                String mapped = MimeTypeMap.getSingleton().getMimeTypeFromExtension(s.substring(1).toLowerCase(Locale.US));
                if (mapped != null && !mapped.isEmpty()) out.add(mapped);
            }
        }
        return out.toArray(new String[0]);
    }

    private static String queryDisplayName(ContentResolver cr, Uri uri, String mime) {
        String name = null;
        try (Cursor c = cr.query(uri, new String[] { OpenableColumns.DISPLAY_NAME }, null, null, null)) {
            if (c != null && c.moveToFirst()) {
                int idx = c.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (idx >= 0) name = c.getString(idx);
            }
        } catch (Throwable ignored) {}
        if (name != null) {
            name = name.trim();
            int slash = Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\'));
            if (slash >= 0 && slash + 1 < name.length()) name = name.substring(slash + 1);
        }
        if (name == null || name.isEmpty()) {
            String seg = uri.getLastPathSegment();
            if (seg != null) {
                int slash = seg.lastIndexOf('/');
                if (slash >= 0 && slash + 1 < seg.length()) seg = seg.substring(slash + 1);
                int colon = seg.lastIndexOf(':');
                if (colon >= 0 && colon + 1 < seg.length()) seg = seg.substring(colon + 1);
                name = seg.trim();
            }
        }
        if (name == null || name.isEmpty()) {
            name = (mime != null && mime.startsWith("image/")) ? "pasted-image" : "attachment";
        }
        if (!name.contains(".") && mime != null && !mime.isEmpty() && !"application/octet-stream".equals(mime)) {
            String ext = MimeTypeMap.getSingleton().getExtensionFromMimeType(mime.toLowerCase(Locale.US));
            if (ext == null || ext.isEmpty()) {
                if ("image/png".equalsIgnoreCase(mime)) ext = "png";
                else if ("image/jpeg".equalsIgnoreCase(mime)) ext = "jpg";
                else if ("image/webp".equalsIgnoreCase(mime)) ext = "webp";
                else if ("video/mp4".equalsIgnoreCase(mime)) ext = "mp4";
            }
            if (ext != null && !ext.isEmpty()) {
                name = name + "." + ext;
            }
        }
        return name;
    }

    private static long queryReportedSize(ContentResolver cr, Uri uri) {
        try (Cursor c = cr.query(uri, new String[] { OpenableColumns.SIZE }, null, null, null)) {
            if (c != null && c.moveToFirst()) {
                int idx = c.getColumnIndex(OpenableColumns.SIZE);
                if (idx >= 0 && !c.isNull(idx)) return c.getLong(idx);
            }
        } catch (Throwable ignored) {}
        return -1L;
    }

    private void sweepStaleUploadTempFilesAsync() {
        sIoPool.execute(() -> {
            try {
                File dir = new File(appContext.getCacheDir(), "carafe_uploads");
                File[] files = dir.listFiles();
                if (files == null) return;
                long cutoff = System.currentTimeMillis() - STALE_UPLOAD_TTL_MS;
                for (File f : files) {
                    if (f.isFile() && f.lastModified() < cutoff) {
                        f.delete();
                    }
                }
            } catch (Throwable ignored) {}
        });
    }

    /**
     * Kept for backwards compatibility; detaches the current Activity/View without tearing down
     * the process-level IO executor or Sidra timers.
     */
    public void dispose() {
        detach(this.activity);
    }

    private static void applyHeaders(HttpURLConnection conn, String headersJson) {
        if (headersJson == null || headersJson.isEmpty()) return;
        try {
            JSONObject obj = new JSONObject(headersJson);
            Iterator<String> it = obj.keys();
            while (it.hasNext()) {
                String k = it.next();
                String v = obj.optString(k, null);
                if (v != null) conn.setRequestProperty(k, v);
            }
        } catch (Throwable ignored) {}
    }

    private static byte[] readAllBytes(InputStream is) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int n;
        while ((n = is.read(buf)) > 0) out.write(buf, 0, n);
        return out.toByteArray();
    }

    private static String readAllUtf8(InputStream is) throws IOException {
        return new String(readAllBytes(is), StandardCharsets.UTF_8);
    }
}
