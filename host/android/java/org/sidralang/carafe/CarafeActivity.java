package org.sidralang.carafe;

import android.app.Activity;
import android.content.Intent;
import android.content.res.Configuration;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.Window;
import android.view.WindowManager;

/**
 * Thin Android edge-to-edge Activity hosting a single `CarafeView`.
 * Subclasses may override `nativeLibraryName()` to load a custom app `.so`.
 */
public class CarafeActivity extends Activity {
    private CarafeView carafeView;
    private CarafeHostBridge hostBridge;
    private CarafeTextRasterizer textRasterizer;

    protected String nativeLibraryName() {
        return "carafe_app";
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        requestWindowFeature(Window.FEATURE_NO_TITLE);
        configureEdgeToEdge();

        CarafeNative.ensureLoaded(nativeLibraryName());
        CarafeNative.nativeSetAppContext(
            this,
            getFilesDir() != null ? getFilesDir().getAbsolutePath() : "",
            getCacheDir() != null ? getCacheDir().getAbsolutePath() : ""
        );

        textRasterizer = CarafeTextRasterizer.shared();
        carafeView = new CarafeView(this);
        hostBridge = CarafeHostBridge.obtain(this, carafeView, textRasterizer);
        CarafeNative.nativeBoot(hostBridge, textRasterizer);

        setContentView(carafeView);
        syncSystemTraits();
        dispatchIntentUrl(getIntent());
    }

    private void dispatchIntentUrl(Intent intent) {
        if (intent == null) return;
        if (Intent.ACTION_VIEW.equals(intent.getAction())) {
            Uri uri = intent.getData();
            if (uri != null) {
                CarafeNative.nativeOnOpenUrl(uri.toString());
                if (carafeView != null) carafeView.requestRedraw();
            }
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        dispatchIntentUrl(intent);
    }

    private void configureEdgeToEdge() {
        Window w = getWindow();
        if (w == null) return;
        w.setStatusBarColor(Color.TRANSPARENT);
        w.setNavigationBarColor(Color.TRANSPARENT);
        if (Build.VERSION.SDK_INT >= 30) {
            w.setDecorFitsSystemWindows(false);
        } else {
            w.getDecorView().setSystemUiVisibility(
                View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                    | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                    | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
            );
        }
        if (Build.VERSION.SDK_INT >= 28) {
            WindowManager.LayoutParams lp = w.getAttributes();
            lp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
            w.setAttributes(lp);
        }
    }

    private void syncSystemTraits() {
        if (hostBridge == null) return;
        CarafeNative.nativeSetSystemDark(hostBridge.darkMode() != 0);
        CarafeNative.nativeSetReducedMotion(hostBridge.reducedMotion() != 0);
        CarafeNative.nativeSetSystemLocale(hostBridge.systemLocale());
    }

    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        syncSystemTraits();
        if (carafeView != null) carafeView.requestRedraw();
    }

    @Override
    protected void onResume() {
        super.onResume();
        syncSystemTraits();
        CarafeNative.nativeOnLifecycle(true);
        if (carafeView != null) carafeView.requestRedraw();
    }

    @Override
    protected void onPause() {
        CarafeNative.nativeOnLifecycle(false);
        super.onPause();
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        CarafeNative.nativeKeyDown("Escape", false, false);
        if (carafeView != null) carafeView.requestRedraw();
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == CarafeHostBridge.REQ_CODE_PICK_FILES && hostBridge != null) {
            hostBridge.onFilePickerResult(resultCode, data);
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    @Override
    protected void onDestroy() {
        if (hostBridge != null) {
            hostBridge.detach(this);
            hostBridge = null;
        }
        CarafeNative.nativeDetachActivity(this);
        super.onDestroy();
    }
}
