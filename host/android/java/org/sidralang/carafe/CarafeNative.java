package org.sidralang.carafe;

import android.app.Activity;
import android.graphics.Bitmap;
import android.view.Surface;

/**
 * Thin JNI declarations bridging Android Java shell to `libcarafe_app.so`
 * (`host/android/carafe_android.c` + compiled pure-Sidra Carafe application).
 */
public final class CarafeNative {
    private static volatile boolean sLoaded = false;

    private CarafeNative() {}

    public static void ensureLoaded(String libName) {
        if (!sLoaded) {
            synchronized (CarafeNative.class) {
                if (!sLoaded) {
                    System.loadLibrary(libName);
                    sLoaded = true;
                }
            }
        }
    }

    public static native void nativeSetAppContext(Activity activity, String filesDir, String cacheDir);
    public static native void nativeDetachActivity(Activity activity);
    public static native void nativeBoot(CarafeHostBridge bridge, CarafeTextRasterizer rasterizer);
    public static native void nativeOnOpenUrl(String url);

    // EGL / Surface lifecycle
    public static native boolean nativeSurfaceCreated(Surface surface, int pixelW, int pixelH, float dpr);
    public static native void nativeSurfaceChanged(int pixelW, int pixelH, float dpr);
    public static native void nativeSurfaceDestroyed();

    // Frame pump (called on main thread from Choreographer)
    public static native boolean nativeStepFrame(double logicalW, double logicalH, float dpr);
    public static native double nativeAnimStepMs();

    // Raw touch / pointer / wheel / pinch input (zero gesture recognition in host)
    public static native void nativeTouchStart(double x, double y);
    public static native void nativeTouchMove(double x, double y);
    public static native void nativeTouchEnd(double x, double y);
    public static native void nativeTouchCancel();
    public static native void nativePinchTouch(int phase, double x1, double y1, double x2, double y2);
    public static native void nativePointerMove(double x, double y);
    public static native void nativeScrollWheel(double x, double y, double dx, double dy);

    // Keyboard, Back & IME
    public static native void nativeKeyDown(String key, boolean shift, boolean cmd);
    public static native boolean nativeOnBackPressed();
    public static native void nativeTextInput(String text);
    public static native void nativeImePreedit(String preedit);
    public static native void nativeImeCommit(String text);
    public static native int nativeImeInfo(int field);
    public static native String nativeImeText();
    public static native void nativeImeSetSelection(int anchorU16, int cursorU16);
    public static native void nativeBlur();
    public static native int nativeFilePasteInfo(int field);
    public static native void nativeOnFilePasted(
        int nodeId, String name, String mime, int size, String base64, String err
    );
    public static native boolean nativeOnFileHandle(
        String kind, int targetId, int handleId, String name, String mime, int size, String err
    );

    // Viewport insets, appearance & lifecycle
    public static native void nativeSetSafeArea(double top, double right, double bottom, double left);
    public static native void nativeSetKeyboardHeight(double heightDp);
    public static native void nativeSetSystemDark(boolean dark);
    public static native void nativeSetReducedMotion(boolean reduced);
    public static native void nativeSetSystemLocale(String localeTag);
    public static native void nativeOnLifecycle(boolean foreground);

    // Async host callbacks (must be invoked on main thread)
    public static native void nativeOnHttpResponse(int reqId, int status, String body);
    public static native void nativeOnSseChunk(int subId, String chunk);
    public static native void nativeOnSseError(int subId, String err);
    public static native void nativeOnTimer(int timerId);
    public static native void nativeOnClipboard(String text);
    public static native void nativeOnImageBitmap(String url, Bitmap bitmap, int naturalW, int naturalH);
    public static native void nativeOnFilePicked(
        int reqId, String name, String mime, int size, String base64, String err
    );
}
