package org.sidralang.carafe;

import android.content.Context;
import android.graphics.Insets;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.text.InputType;
import android.view.Choreographer;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.SurfaceHolder;
import android.view.SurfaceView;
import android.view.WindowInsets;
import android.view.inputmethod.BaseInputConnection;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputConnection;
import android.view.inputmethod.InputMethodManager;

/**
 * Thin Android SurfaceView + Choreographer 120Hz frame pump + raw MotionEvent/InputConnection forwarder.
 * Zero gesture recognition, zero scroll physics, zero layout or state machines.
 */
public final class CarafeView extends SurfaceView implements SurfaceHolder.Callback, Choreographer.FrameCallback {
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private boolean surfaceReady = false;
    private boolean frameScheduled = false;
    private int pixelW = 0;
    private int pixelH = 0;
    private float dpr = 1.0f;

    private boolean pinchActive = false;
    private int imeAction = EditorInfo.IME_ACTION_UNSPECIFIED;
    private boolean imeFocused = false;
    private final Runnable paceWake = this::scheduleImmediateChoreographer;

    public CarafeView(Context context) {
        super(context);
        dpr = context.getResources().getDisplayMetrics().density;
        if (dpr <= 0.0f) dpr = 1.0f;
        setFocusable(true);
        setFocusableInTouchMode(true);
        getHolder().addCallback(this);
        setOnApplyWindowInsetsListener((v, insets) -> {
            applyInsets(insets);
            return insets;
        });
    }

    private void applyInsets(WindowInsets insets) {
        if (insets == null) return;
        float invDpr = dpr > 0.0f ? (1.0f / dpr) : 1.0f;
        if (Build.VERSION.SDK_INT >= 30) {
            Insets sys = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
            Insets ime = insets.getInsets(WindowInsets.Type.ime());
            CarafeNative.nativeSetSafeArea(
                sys.top * invDpr, sys.right * invDpr, sys.bottom * invDpr, sys.left * invDpr
            );
            CarafeNative.nativeSetKeyboardHeight(Math.max(0.0, ime.bottom * invDpr));
        } else {
            CarafeNative.nativeSetSafeArea(
                insets.getSystemWindowInsetTop() * invDpr,
                insets.getSystemWindowInsetRight() * invDpr,
                insets.getSystemWindowInsetBottom() * invDpr,
                insets.getSystemWindowInsetLeft() * invDpr
            );
        }
        requestRedraw();
    }

    public void requestRedraw() {
        if (!surfaceReady || frameScheduled) return;
        double stepMs = CarafeNative.nativeAnimStepMs();
        mainHandler.removeCallbacks(paceWake);
        if (stepMs >= 25.0) {
            frameScheduled = true;
            mainHandler.postDelayed(paceWake, Math.max(1L, Math.round(stepMs - 4.0)));
        } else {
            scheduleImmediateChoreographer();
        }
    }

    private void scheduleImmediateChoreographer() {
        if (!surfaceReady) {
            frameScheduled = false;
            return;
        }
        frameScheduled = true;
        Choreographer.getInstance().postFrameCallback(this);
    }

    @Override
    public void doFrame(long frameTimeNanos) {
        frameScheduled = false;
        if (!surfaceReady || pixelW <= 0 || pixelH <= 0) return;
        double logicalW = pixelW / (double) dpr;
        double logicalH = pixelH / (double) dpr;
        CarafeNative.nativeStepFrame(logicalW, logicalH, dpr);
    }

    @Override
    public void surfaceCreated(SurfaceHolder holder) {
        dpr = getResources().getDisplayMetrics().density;
        if (dpr <= 0.0f) dpr = 1.0f;
        pixelW = Math.max(1, getWidth());
        pixelH = Math.max(1, getHeight());
        surfaceReady = CarafeNative.nativeSurfaceCreated(holder.getSurface(), pixelW, pixelH, dpr);
        requestApplyInsets();
        if (surfaceReady) {
            CarafeNative.nativeStepFrame(pixelW / (double) dpr, pixelH / (double) dpr, dpr);
        }
    }

    @Override
    public void surfaceChanged(SurfaceHolder holder, int format, int width, int height) {
        dpr = getResources().getDisplayMetrics().density;
        if (dpr <= 0.0f) dpr = 1.0f;
        pixelW = Math.max(1, width);
        pixelH = Math.max(1, height);
        if (surfaceReady) {
            CarafeNative.nativeSurfaceChanged(pixelW, pixelH, dpr);
            requestRedraw();
        }
    }

    @Override
    public void surfaceDestroyed(SurfaceHolder holder) {
        surfaceReady = false;
        frameScheduled = false;
        mainHandler.removeCallbacks(paceWake);
        Choreographer.getInstance().removeFrameCallback(this);
        CarafeNative.nativeSurfaceDestroyed();
    }

    @Override
    public boolean onTouchEvent(MotionEvent ev) {
        if (ev == null) return false;
        float invDpr = dpr > 0.0f ? (1.0f / dpr) : 1.0f;
        int action = ev.getActionMasked();
        int count = ev.getPointerCount();

        if (count >= 2 && (action == MotionEvent.ACTION_POINTER_DOWN || action == MotionEvent.ACTION_MOVE)) {
            int phase = pinchActive ? 1 : 0;
            pinchActive = true;
            CarafeNative.nativePinchTouch(
                phase,
                ev.getX(0) * invDpr, ev.getY(0) * invDpr,
                ev.getX(1) * invDpr, ev.getY(1) * invDpr
            );
            requestRedraw();
            return true;
        }
        if (pinchActive && (action == MotionEvent.ACTION_POINTER_UP || action == MotionEvent.ACTION_UP || action == MotionEvent.ACTION_CANCEL)) {
            if (count <= 2 || action == MotionEvent.ACTION_UP || action == MotionEvent.ACTION_CANCEL) {
                pinchActive = false;
                float x0 = ev.getX(0) * invDpr, y0 = ev.getY(0) * invDpr;
                float x1 = count > 1 ? ev.getX(1) * invDpr : x0;
                float y1 = count > 1 ? ev.getY(1) * invDpr : y0;
                CarafeNative.nativePinchTouch(2, x0, y0, x1, y1);
                requestRedraw();
            }
            return true;
        }
        if (pinchActive) return true;

        double x = ev.getX() * invDpr;
        double y = ev.getY() * invDpr;
        switch (action) {
            case MotionEvent.ACTION_DOWN:
                CarafeNative.nativeTouchStart(x, y);
                requestRedraw();
                return true;
            case MotionEvent.ACTION_MOVE:
                CarafeNative.nativeTouchMove(x, y);
                requestRedraw();
                return true;
            case MotionEvent.ACTION_UP:
                CarafeNative.nativeTouchEnd(x, y);
                requestRedraw();
                return true;
            case MotionEvent.ACTION_CANCEL:
                CarafeNative.nativeTouchCancel();
                requestRedraw();
                return true;
            default:
                return super.onTouchEvent(ev);
        }
    }

    @Override
    public boolean onGenericMotionEvent(MotionEvent ev) {
        if (ev != null && ev.getActionMasked() == MotionEvent.ACTION_SCROLL) {
            float invDpr = dpr > 0.0f ? (1.0f / dpr) : 1.0f;
            double dx = -ev.getAxisValue(MotionEvent.AXIS_HSCROLL) * 48.0;
            double dy = -ev.getAxisValue(MotionEvent.AXIS_VSCROLL) * 48.0;
            CarafeNative.nativeScrollWheel(ev.getX() * invDpr, ev.getY() * invDpr, dx, dy);
            requestRedraw();
            return true;
        }
        return super.onGenericMotionEvent(ev);
    }

    public void focusIme(int inputId, String text, float x, float y, float w, float h, String enterKeyHint) {
        imeFocused = true;
        imeAction = mapEnterKeyHint(enterKeyHint);
        requestFocus();
        InputMethodManager imm = (InputMethodManager) getContext().getSystemService(Context.INPUT_METHOD_SERVICE);
        if (imm != null) {
            imm.restartInput(this);
            imm.showSoftInput(this, InputMethodManager.SHOW_IMPLICIT);
        }
    }

    public void blurIme() {
        imeFocused = false;
        InputMethodManager imm = (InputMethodManager) getContext().getSystemService(Context.INPUT_METHOD_SERVICE);
        if (imm != null) {
            imm.hideSoftInputFromWindow(getWindowToken(), 0);
        }
    }

    private static int mapEnterKeyHint(String hint) {
        if (hint == null) return EditorInfo.IME_ACTION_UNSPECIFIED;
        switch (hint) {
            case "send": return EditorInfo.IME_ACTION_SEND;
            case "search": return EditorInfo.IME_ACTION_SEARCH;
            case "done": return EditorInfo.IME_ACTION_DONE;
            case "go": return EditorInfo.IME_ACTION_GO;
            case "next": return EditorInfo.IME_ACTION_NEXT;
            default: return EditorInfo.IME_ACTION_UNSPECIFIED;
        }
    }

    @Override
    public boolean onCheckIsTextEditor() {
        return imeFocused;
    }

    @Override
    public InputConnection onCreateInputConnection(EditorInfo outAttrs) {
        outAttrs.inputType = InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE;
        outAttrs.imeOptions = EditorInfo.IME_FLAG_NO_EXTRACT_UI | imeAction;
        return new CarafeInputConnection(this);
    }

    @Override
    public boolean onKeyDown(int keyCode, KeyEvent event) {
        if (dispatchHardwareKey(keyCode, event)) return true;
        return super.onKeyDown(keyCode, event);
    }

    private boolean dispatchHardwareKey(int keyCode, KeyEvent ev) {
        boolean shift = ev != null && ev.isShiftPressed();
        boolean cmd = ev != null && (ev.isCtrlPressed() || ev.isMetaPressed());
        String key = mapKeyCode(keyCode);
        if (key != null) {
            CarafeNative.nativeKeyDown(key, shift, cmd);
            requestRedraw();
            return true;
        }
        if (ev != null && ev.getUnicodeChar() != 0 && !cmd) {
            String s = new String(Character.toChars(ev.getUnicodeChar()));
            CarafeNative.nativeTextInput(s);
            requestRedraw();
            return true;
        }
        if (cmd && ev != null) {
            int ch = ev.getUnicodeChar(0);
            if (ch > 0 && ch < 128) {
                CarafeNative.nativeKeyDown(String.valueOf((char) ch), shift, true);
                requestRedraw();
                return true;
            }
        }
        return false;
    }

    private static String mapKeyCode(int code) {
        switch (code) {
            case KeyEvent.KEYCODE_DEL: return "Backspace";
            case KeyEvent.KEYCODE_FORWARD_DEL: return "Delete";
            case KeyEvent.KEYCODE_ENTER:
            case KeyEvent.KEYCODE_NUMPAD_ENTER: return "Enter";
            case KeyEvent.KEYCODE_TAB: return "Tab";
            case KeyEvent.KEYCODE_ESCAPE: return "Escape";
            case KeyEvent.KEYCODE_DPAD_LEFT: return "ArrowLeft";
            case KeyEvent.KEYCODE_DPAD_RIGHT: return "ArrowRight";
            case KeyEvent.KEYCODE_DPAD_UP: return "ArrowUp";
            case KeyEvent.KEYCODE_DPAD_DOWN: return "ArrowDown";
            case KeyEvent.KEYCODE_MOVE_HOME: return "Home";
            case KeyEvent.KEYCODE_MOVE_END: return "End";
            default: return null;
        }
    }

    private final class CarafeInputConnection extends BaseInputConnection {
        private String composing = "";

        CarafeInputConnection(CarafeView targetView) {
            super(targetView, false);
        }

        @Override
        public boolean setComposingText(CharSequence text, int newCursorPosition) {
            composing = text != null ? text.toString() : "";
            CarafeNative.nativeImePreedit(composing);
            requestRedraw();
            return true;
        }

        @Override
        public boolean finishComposingText() {
            if (!composing.isEmpty()) {
                String committed = composing;
                composing = "";
                CarafeNative.nativeImeCommit(committed);
                requestRedraw();
            }
            return true;
        }

        @Override
        public boolean commitText(CharSequence text, int newCursorPosition) {
            String s = text != null ? text.toString() : "";
            if (!composing.isEmpty()) {
                composing = "";
                CarafeNative.nativeImeCommit(s);
            } else if (!s.isEmpty()) {
                CarafeNative.nativeTextInput(s);
            }
            requestRedraw();
            return true;
        }

        @Override
        public boolean deleteSurroundingText(int beforeLength, int afterLength) {
            if (!composing.isEmpty()) {
                composing = "";
                CarafeNative.nativeImePreedit("");
            }
            for (int i = 0; i < beforeLength; i++) {
                CarafeNative.nativeKeyDown("Backspace", false, false);
            }
            for (int i = 0; i < afterLength; i++) {
                CarafeNative.nativeKeyDown("Delete", false, false);
            }
            requestRedraw();
            return true;
        }

        @Override
        public boolean sendKeyEvent(KeyEvent event) {
            if (event != null && event.getAction() == KeyEvent.ACTION_DOWN) {
                if (dispatchHardwareKey(event.getKeyCode(), event)) return true;
            }
            return super.sendKeyEvent(event);
        }

        @Override
        public boolean performEditorAction(int editorAction) {
            CarafeNative.nativeKeyDown("Enter", false, false);
            requestRedraw();
            return true;
        }
    }
}
