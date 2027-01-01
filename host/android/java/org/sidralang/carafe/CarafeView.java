package org.sidralang.carafe;

import android.content.ClipDescription;
import android.content.Context;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.text.InputType;
import android.view.Choreographer;
import android.view.DisplayCutout;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.SurfaceHolder;
import android.view.SurfaceView;
import android.view.WindowInsets;
import android.view.inputmethod.BaseInputConnection;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputConnection;
import android.view.inputmethod.InputContentInfo;
import android.view.inputmethod.InputMethodManager;
import android.view.inputmethod.SurroundingText;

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
    private int focusedInputId = -1;
    private CarafeInputConnection activeInputConnection = null;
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

    @SuppressWarnings("deprecation")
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
            int top = insets.getSystemWindowInsetTop();
            int right = insets.getSystemWindowInsetRight();
            int sysBottom = insets.getSystemWindowInsetBottom();
            int left = insets.getSystemWindowInsetLeft();
            int stableBottom = insets.getStableInsetBottom();
            if (Build.VERSION.SDK_INT >= 28) {
                DisplayCutout cutout = insets.getDisplayCutout();
                if (cutout != null) {
                    top = Math.max(top, cutout.getSafeInsetTop());
                    right = Math.max(right, cutout.getSafeInsetRight());
                    stableBottom = Math.max(stableBottom, cutout.getSafeInsetBottom());
                    left = Math.max(left, cutout.getSafeInsetLeft());
                }
            }
            int kbdPx = Math.max(0, sysBottom - stableBottom);
            int safeBottom = kbdPx > 0 ? stableBottom : Math.max(sysBottom, stableBottom);
            CarafeNative.nativeSetSafeArea(
                top * invDpr, right * invDpr, safeBottom * invDpr, left * invDpr
            );
            CarafeNative.nativeSetKeyboardHeight(kbdPx * invDpr);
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
                if (activeInputConnection != null) activeInputConnection.clearComposingLocal();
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
        boolean inputChanged = (!imeFocused || focusedInputId != inputId);
        imeFocused = true;
        focusedInputId = inputId;
        imeAction = mapEnterKeyHint(enterKeyHint);
        if (activeInputConnection != null) {
            activeInputConnection.clearComposingLocal();
        }
        requestFocus();
        InputMethodManager imm = (InputMethodManager) getContext().getSystemService(Context.INPUT_METHOD_SERVICE);
        if (imm != null) {
            if (inputChanged) {
                imm.restartInput(this);
            }
            imm.showSoftInput(this, InputMethodManager.SHOW_IMPLICIT);
        }
    }

    public void blurIme() {
        imeFocused = false;
        focusedInputId = -1;
        if (activeInputConnection != null) {
            activeInputConnection.clearComposingLocal();
        }
        InputMethodManager imm = (InputMethodManager) getContext().getSystemService(Context.INPUT_METHOD_SERVICE);
        if (imm != null) {
            imm.restartInput(this);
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
            case "previous": return EditorInfo.IME_ACTION_PREVIOUS;
            default: return EditorInfo.IME_ACTION_UNSPECIFIED;
        }
    }

    @Override
    public boolean onCheckIsTextEditor() {
        return imeFocused;
    }

    @Override
    public InputConnection onCreateInputConnection(EditorInfo outAttrs) {
        if (!imeFocused) return null;
        boolean isMultiline = CarafeNative.nativeImeInfo(4) != 0;
        boolean isSensitive = CarafeNative.nativeImeInfo(22) != 0;
        String curText = CarafeNative.nativeImeText();
        int textLen = curText != null ? curText.length() : 0;
        int selStart = clampInt(CarafeNative.nativeImeInfo(2), 0, textLen);
        int selEnd = clampInt(CarafeNative.nativeImeInfo(3), selStart, textLen);

        if (isSensitive) {
            outAttrs.inputType = InputType.TYPE_CLASS_TEXT
                | InputType.TYPE_TEXT_VARIATION_PASSWORD
                | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS;
        } else if (isMultiline) {
            outAttrs.inputType = InputType.TYPE_CLASS_TEXT
                | InputType.TYPE_TEXT_FLAG_MULTI_LINE
                | InputType.TYPE_TEXT_FLAG_CAP_SENTENCES;
        } else {
            outAttrs.inputType = InputType.TYPE_CLASS_TEXT;
        }

        int effAction = imeAction;
        if (effAction == EditorInfo.IME_ACTION_UNSPECIFIED) {
            effAction = isMultiline ? EditorInfo.IME_ACTION_NONE : EditorInfo.IME_ACTION_DONE;
        }
        outAttrs.imeOptions = EditorInfo.IME_FLAG_NO_EXTRACT_UI | effAction;
        outAttrs.initialSelStart = selStart;
        outAttrs.initialSelEnd = selEnd;

        if (!isSensitive && CarafeNative.nativeFilePasteInfo(0) > 0) {
            outAttrs.contentMimeTypes = new String[] { "image/*" };
        }

        CarafeInputConnection ic = new CarafeInputConnection(this);
        activeInputConnection = ic;
        return ic;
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

    private static int clampInt(int v, int lo, int hi) {
        if (v < lo) return lo;
        if (v > hi) return hi;
        return v;
    }

    private static int safeOffsetByCodePoints(String s, int index, int codePointOffset) {
        int len = s.length();
        int pos = clampInt(index, 0, len);
        if (codePointOffset > 0) {
            int rem = codePointOffset;
            while (rem > 0 && pos < len) {
                int cp = s.codePointAt(pos);
                pos += Character.charCount(cp);
                rem--;
            }
        } else if (codePointOffset < 0) {
            int rem = -codePointOffset;
            while (rem > 0 && pos > 0) {
                int cp = s.codePointBefore(pos);
                pos -= Character.charCount(cp);
                rem--;
            }
        }
        return pos;
    }

    private final class CarafeInputConnection extends BaseInputConnection {
        private String composing = "";

        CarafeInputConnection(CarafeView targetView) {
            super(targetView, false);
        }

        void clearComposingLocal() {
            if (!composing.isEmpty()) {
                composing = "";
                CarafeNative.nativeImePreedit("");
            }
        }

        private String readImeText() {
            String t = CarafeNative.nativeImeText();
            return t != null ? t : "";
        }

        private int[] readSelection(String text) {
            int len = text.length();
            int start = clampInt(CarafeNative.nativeImeInfo(2), 0, len);
            int end = clampInt(CarafeNative.nativeImeInfo(3), start, len);
            return new int[] { start, end };
        }

        @Override
        public CharSequence getTextBeforeCursor(int n, int flags) {
            if (n <= 0) return "";
            String text = readImeText();
            int[] sel = readSelection(text);
            int start = Math.max(0, sel[0] - n);
            return text.substring(start, sel[0]);
        }

        @Override
        public CharSequence getTextAfterCursor(int n, int flags) {
            if (n <= 0) return "";
            String text = readImeText();
            int[] sel = readSelection(text);
            int end = Math.min(text.length(), sel[1] + n);
            return text.substring(sel[1], end);
        }

        @Override
        public CharSequence getSelectedText(int flags) {
            String text = readImeText();
            int[] sel = readSelection(text);
            if (sel[1] <= sel[0]) return null;
            return text.substring(sel[0], sel[1]);
        }

        @Override
        public SurroundingText getSurroundingText(int beforeLength, int afterLength, int flags) {
            if (Build.VERSION.SDK_INT < 31) {
                return super.getSurroundingText(beforeLength, afterLength, flags);
            }
            String text = readImeText();
            int[] sel = readSelection(text);
            int bLen = Math.max(0, beforeLength);
            int aLen = Math.max(0, afterLength);
            int winStart = Math.max(0, sel[0] - bLen);
            int winEnd = Math.min(text.length(), sel[1] + aLen);
            String sub = text.substring(winStart, winEnd);
            return new SurroundingText(sub, sel[0] - winStart, sel[1] - winStart, winStart);
        }

        @Override
        public boolean setSelection(int start, int end) {
            clearComposingLocal();
            String text = readImeText();
            int len = text.length();
            int s = clampInt(start, 0, len);
            int e = clampInt(end, 0, len);
            CarafeNative.nativeImeSetSelection(s, e);
            requestRedraw();
            return true;
        }

        @Override
        public boolean setComposingRegion(int start, int end) {
            if (!composing.isEmpty()) {
                String prev = composing;
                composing = "";
                CarafeNative.nativeImeCommit(prev);
            }
            String text = readImeText();
            int len = text.length();
            int lo = clampInt(Math.min(start, end), 0, len);
            int hi = clampInt(Math.max(start, end), 0, len);
            if (lo < hi) {
                String region = text.substring(lo, hi);
                CarafeNative.nativeImeSetSelection(lo, hi);
                CarafeNative.nativeKeyDown("Backspace", false, false);
                composing = region;
                CarafeNative.nativeImePreedit(composing);
                requestRedraw();
            }
            return true;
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

        private void deleteSurroundingUtf16(int beforeU16, int afterU16) {
            if (!composing.isEmpty()) {
                composing = "";
                CarafeNative.nativeImePreedit("");
            }
            if (beforeU16 > 0) {
                String text = readImeText();
                int[] sel = readSelection(text);
                int selStart = sel[0];
                int selEnd = sel[1];
                int selLen = selEnd - selStart;
                int delStart = Math.max(0, selStart - beforeU16);
                if (delStart > 0 && delStart < text.length() && Character.isLowSurrogate(text.charAt(delStart))) {
                    delStart--;
                }
                if (delStart < selStart) {
                    CarafeNative.nativeImeSetSelection(delStart, selStart);
                    CarafeNative.nativeKeyDown("Backspace", false, false);
                    if (selLen > 0) {
                        CarafeNative.nativeImeSetSelection(delStart, delStart + selLen);
                    }
                }
            }
            if (afterU16 > 0) {
                String text = readImeText();
                int[] sel = readSelection(text);
                int selStart = sel[0];
                int selEnd = sel[1];
                int selLen = selEnd - selStart;
                int delEnd = Math.min(text.length(), selEnd + afterU16);
                if (delEnd > selEnd && delEnd < text.length() && Character.isLowSurrogate(text.charAt(delEnd))) {
                    delEnd++;
                }
                if (delEnd > selEnd) {
                    CarafeNative.nativeImeSetSelection(selEnd, delEnd);
                    CarafeNative.nativeKeyDown("Delete", false, false);
                    if (selLen > 0) {
                        CarafeNative.nativeImeSetSelection(selStart, selStart + selLen);
                    }
                }
            }
            requestRedraw();
        }

        @Override
        public boolean deleteSurroundingText(int beforeLength, int afterLength) {
            deleteSurroundingUtf16(Math.max(0, beforeLength), Math.max(0, afterLength));
            return true;
        }

        @Override
        public boolean deleteSurroundingTextInCodePoints(int beforeLength, int afterLength) {
            if (!composing.isEmpty()) {
                composing = "";
                CarafeNative.nativeImePreedit("");
            }
            int bCp = Math.max(0, beforeLength);
            int aCp = Math.max(0, afterLength);
            if (bCp > 0) {
                String text = readImeText();
                int[] sel = readSelection(text);
                int delStart = safeOffsetByCodePoints(text, sel[0], -bCp);
                int bU16 = sel[0] - delStart;
                if (bU16 > 0) deleteSurroundingUtf16(bU16, 0);
            }
            if (aCp > 0) {
                String text = readImeText();
                int[] sel = readSelection(text);
                int delEnd = safeOffsetByCodePoints(text, sel[1], aCp);
                int aU16 = delEnd - sel[1];
                if (aU16 > 0) deleteSurroundingUtf16(0, aU16);
            }
            return true;
        }

        @Override
        public boolean commitContent(InputContentInfo inputContentInfo, int flags, Bundle opts) {
            if (inputContentInfo == null) return false;
            if (CarafeNative.nativeFilePasteInfo(0) <= 0) return false;
            Uri contentUri = inputContentInfo.getContentUri();
            if (contentUri == null) return false;
            boolean granted = false;
            if ((flags & InputConnection.INPUT_CONTENT_GRANT_READ_URI_PERMISSION) != 0) {
                try {
                    inputContentInfo.requestPermission();
                    granted = true;
                } catch (Throwable ignored) {
                    return false;
                }
            }
            CarafeHostBridge bridge = CarafeHostBridge.shared();
            if (bridge == null) {
                if (granted) {
                    try { inputContentInfo.releasePermission(); } catch (Throwable ignored) {}
                }
                return false;
            }
            ClipDescription desc = inputContentInfo.getDescription();
            final boolean fGranted = granted;
            bridge.deliverPastedContentUri(contentUri, desc, () -> {
                if (fGranted) {
                    try { inputContentInfo.releasePermission(); } catch (Throwable ignored) {}
                }
            });
            return true;
        }

        @Override
        public boolean performContextMenuAction(int id) {
            if (id == android.R.id.selectAll) {
                CarafeNative.nativeKeyDown("a", false, true);
                requestRedraw();
                return true;
            } else if (id == android.R.id.copy) {
                CarafeNative.nativeKeyDown("c", false, true);
                requestRedraw();
                return true;
            } else if (id == android.R.id.cut) {
                CarafeNative.nativeKeyDown("x", false, true);
                requestRedraw();
                return true;
            } else if (id == android.R.id.paste || id == android.R.id.pasteAsPlainText) {
                CarafeNative.nativeKeyDown("v", false, true);
                requestRedraw();
                return true;
            }
            return super.performContextMenuAction(id);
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
            finishComposingText();
            CarafeNative.nativeKeyDown("Enter", false, false);
            requestRedraw();
            return true;
        }
    }
}
