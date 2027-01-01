package org.sidralang.carafe;

import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.res.Configuration;
import android.graphics.Bitmap;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.util.Base64;
import android.view.View;
import android.view.Window;
import android.view.WindowInsetsController;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Iterator;
import java.util.Locale;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Thin Android platform IO adapter for `carafe_host_*` externs:
 * HTTP, SSE streaming, timers, clipboard, openUrl, image fetch, IME focus, and system queries.
 * Zero gesture/physics/layout/state logic.
 *
 * Process-scoped IO pool and timer registry survive Activity recreation (config changes,
 * split-screen, or "Don't keep activities") so the long-lived Sidra runtime never hits a
 * shut-down executor or loses active timers.
 */
public final class CarafeHostBridge {
    public static final int REQ_CODE_PICK_FILES = 0x4346;

    // Process-scoped daemon pool: never shut down on Activity onDestroy().
    private static final ExecutorService sIoPool = Executors.newCachedThreadPool(r -> {
        Thread t = new Thread(r, "carafe-io");
        t.setDaemon(true);
        return t;
    });
    private static final Object sSingletonLock = new Object();
    private static CarafeHostBridge sShared = null;

    private final Context appContext;
    private final CarafeTextRasterizer rasterizer;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());

    private volatile Activity activity;
    private volatile CarafeView view;

    private final ConcurrentHashMap<Integer, Runnable> timers = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<Integer, HttpURLConnection> httpConns = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<Integer, HttpURLConnection> sseConns = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<Integer, String> fileHandles = new ConcurrentHashMap<>();
    private int pendingPickReqId = 0;
    private int pendingPickMaxBytes = 16 * 1024 * 1024;

    public CarafeHostBridge(Activity activity, CarafeView view, CarafeTextRasterizer rasterizer) {
        this.appContext = activity.getApplicationContext();
        this.activity = activity;
        this.view = view;
        this.rasterizer = rasterizer;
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
                    long skipped = fis.skip(offset);
                    if (skipped < offset) {
                        throw new java.io.EOFException("short skip");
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
                    throw new java.io.IOException("HTTP " + status);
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
            String out = "";
            ClipboardManager cm = (ClipboardManager) appContext.getSystemService(Context.CLIPBOARD_SERVICE);
            if (cm != null && cm.hasPrimaryClip()) {
                ClipData cd = cm.getPrimaryClip();
                if (cd != null && cd.getItemCount() > 0) {
                    CharSequence cs = cd.getItemAt(0).coerceToText(appContext);
                    if (cs != null) out = cs.toString();
                }
            }
            final String text = out;
            CarafeNative.nativeOnClipboard(text);
            requestViewRedraw();
        });
    }

    public void openUrl(String url) {
        if (url == null || url.isEmpty()) return;
        mainHandler.post(() -> {
            try {
                Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
                Activity act = this.activity;
                if (act != null && !act.isFinishing()) {
                    act.startActivity(i);
                } else {
                    i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    appContext.startActivity(i);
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

    public void fetchImageAsync(String urlStr) {
        if (urlStr == null || urlStr.isEmpty()) return;
        if (urlStr.startsWith("data:")) {
            sIoPool.execute(() -> {
                Bitmap bmp = rasterizer.decodeImageBase64(urlStr);
                mainHandler.post(() -> {
                    CarafeNative.nativeOnImageBitmap(
                        urlStr, bmp, bmp != null ? bmp.getWidth() : -1, bmp != null ? bmp.getHeight() : -1
                    );
                    if (bmp != null) bmp.recycle();
                    requestViewRedraw();
                });
            });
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
                CarafeNative.nativeOnImageBitmap(
                    urlStr, decoded,
                    decoded != null ? decoded.getWidth() : -1,
                    decoded != null ? decoded.getHeight() : -1
                );
                if (decoded != null) decoded.recycle();
                requestViewRedraw();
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
                String mime = (accept != null && accept.contains("/") && !accept.contains(",")) ? accept.trim() : "*/*";
                intent.setType(mime);
                intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, multiple);
                act.startActivityForResult(intent, REQ_CODE_PICK_FILES);
            } catch (Throwable t) {
                CarafeNative.nativeOnFilePicked(reqId, "", "", 0, "", "picker unavailable");
            }
        });
    }

    public void onFilePickerResult(int resultCode, Intent data) {
        if (resultCode != Activity.RESULT_OK || data == null) return;
        Uri uri = data.getData();
        if (uri == null) return;
        final int reqId = pendingPickReqId;
        final int limit = pendingPickMaxBytes;
        sIoPool.execute(() -> {
            try (InputStream is = appContext.getContentResolver().openInputStream(uri)) {
                if (is == null) throw new java.io.IOException("cannot open uri");
                byte[] raw = readAllBytes(is);
                if (raw.length > limit) {
                    mainHandler.post(() -> CarafeNative.nativeOnFilePicked(
                        reqId, "file", "application/octet-stream", raw.length, "", "file exceeds size limit"
                    ));
                    return;
                }
                String mime = appContext.getContentResolver().getType(uri);
                String b64 = Base64.encodeToString(raw, Base64.NO_WRAP);
                mainHandler.post(() -> {
                    CarafeNative.nativeOnFilePicked(
                        reqId,
                        uri.getLastPathSegment() != null ? uri.getLastPathSegment() : "file",
                        mime != null ? mime : "application/octet-stream",
                        raw.length,
                        b64,
                        ""
                    );
                    requestViewRedraw();
                });
            } catch (Throwable t) {
                String msg = t.getMessage() != null ? t.getMessage() : "read failed";
                mainHandler.post(() -> CarafeNative.nativeOnFilePicked(reqId, "", "", 0, "", msg));
            }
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

    private static byte[] readAllBytes(InputStream is) throws java.io.IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int n;
        while ((n = is.read(buf)) > 0) out.write(buf, 0, n);
        return out.toByteArray();
    }

    private static String readAllUtf8(InputStream is) throws java.io.IOException {
        return new String(readAllBytes(is), StandardCharsets.UTF_8);
    }
}
