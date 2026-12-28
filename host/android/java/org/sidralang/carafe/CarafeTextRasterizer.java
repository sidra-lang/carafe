package org.sidralang.carafe;

import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.PorterDuff;
import android.graphics.Rect;
import android.graphics.RectF;
import android.graphics.Typeface;
import android.os.Build;
import android.util.Base64;

import java.util.HashMap;

/**
 * Thin Android Paint/Canvas text measurer, glyph/SVG-icon rasterizer, and image decoder.
 * Called synchronously on the UI thread from `carafe_android.c` via JNI.
 */
public final class CarafeTextRasterizer {
    private static final class FontSlot {
        String familyName = "";
        float scale = 1.0f;
        int weightOffset = 0;
        int boldWeight = 0;
    }

    private final FontSlot[] slots = new FontSlot[8];
    private final HashMap<Long, Typeface> typefaceCache = new HashMap<>();
    private final Paint measurePaint = new Paint(Paint.ANTI_ALIAS_FLAG | Paint.SUBPIXEL_TEXT_FLAG);
    private final Paint drawPaint = new Paint(Paint.ANTI_ALIAS_FLAG | Paint.SUBPIXEL_TEXT_FLAG);
    private final Paint iconPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Rect boundsTmp = new Rect();

    private Bitmap scratchBitmap;
    private Canvas scratchCanvas;
    private final float[] lastMetrics = new float[4]; // [adv, baselineOff, pxTop, pxBot]

    public CarafeTextRasterizer() {
        for (int i = 0; i < slots.length; i++) {
            slots[i] = new FontSlot();
        }
        iconPaint.setColor(Color.WHITE);
        iconPaint.setStrokeCap(Paint.Cap.ROUND);
        iconPaint.setStrokeJoin(Paint.Join.ROUND);
        ensureScratch(512, 128);
    }

    private void ensureScratch(int w, int h) {
        int wantW = Math.max(64, w);
        int wantH = Math.max(64, h);
        if (scratchBitmap == null || scratchBitmap.getWidth() < wantW || scratchBitmap.getHeight() < wantH) {
            int nw = scratchBitmap == null ? wantW : Math.max(wantW, scratchBitmap.getWidth());
            int nh = scratchBitmap == null ? wantH : Math.max(wantH, scratchBitmap.getHeight());
            if (scratchBitmap != null) {
                scratchBitmap.recycle();
            }
            scratchBitmap = Bitmap.createBitmap(nw, nh, Bitmap.Config.ARGB_8888);
            scratchCanvas = new Canvas(scratchBitmap);
        }
    }

    private static int fontSlotOf(int familyId) {
        return (familyId & 3) | ((familyId & 16) >> 2);
    }

    private FontSlot effectiveSlot(int slotIdx) {
        FontSlot s = slots[slotIdx & 7];
        if (!s.familyName.isEmpty()) return s;
        FontSlot fb = null;
        if (slotIdx == 6) {
            if (!slots[4].familyName.isEmpty()) fb = slots[4];
            else if (!slots[2].familyName.isEmpty()) fb = slots[2];
            else if (!slots[0].familyName.isEmpty()) fb = slots[0];
        } else if (slotIdx == 4 || slotIdx == 2) {
            if (!slots[0].familyName.isEmpty()) fb = slots[0];
        } else if (slotIdx == 7) {
            if (!slots[3].familyName.isEmpty()) fb = slots[3];
        }
        return fb != null ? fb : s;
    }

    public void configureFontSlot(int familyId, String familyName, float scale, int weightOffset, int boldWeight) {
        int idx = fontSlotOf(familyId);
        FontSlot s = slots[idx];
        s.familyName = familyName != null ? familyName.trim() : "";
        s.scale = (scale > 0.0f && Float.isFinite(scale)) ? scale : 1.0f;
        s.weightOffset = weightOffset;
        s.boldWeight = boldWeight;
        typefaceCache.clear();
    }

    public void invalidateFonts() {
        typefaceCache.clear();
    }

    private Typeface resolveTypeface(int familyId, int weight) {
        int slotIdx = fontSlotOf(familyId);
        boolean isMono = (slotIdx == 1);
        boolean isItalic = (slotIdx == 2 || slotIdx == 6);
        FontSlot slot = effectiveSlot(slotIdx);
        int effW = (weight >= 600 && slot.boldWeight > 0) ? slot.boldWeight : (weight + slot.weightOffset);
        if (effW < 100) effW = 100;
        if (effW > 900) effW = 900;
        long key = ((long) slotIdx << 16) | ((long) effW << 1) | (isItalic ? 1L : 0L);
        Typeface cached = typefaceCache.get(key);
        if (cached != null) return cached;

        Typeface base = isMono ? Typeface.MONOSPACE : Typeface.SANS_SERIF;
        if (!slot.familyName.isEmpty()) {
            String first = slot.familyName.split(",")[0].replace("\"", "").replace("'", "").trim();
            if (!first.isEmpty()) {
                Typeface custom = Typeface.create(first, Typeface.NORMAL);
                if (custom != null) base = custom;
            }
        }
        Typeface tf;
        if (Build.VERSION.SDK_INT >= 28) {
            tf = Typeface.create(base, effW, isItalic);
        } else {
            int style = (effW >= 600 ? Typeface.BOLD : Typeface.NORMAL) | (isItalic ? Typeface.ITALIC : 0);
            tf = Typeface.create(base, style);
        }
        if (typefaceCache.size() < 256) typefaceCache.put(key, tf);
        return tf;
    }

    private float configurePaint(Paint p, int familyId, float sizePx, int weight, float dpr) {
        int slotIdx = fontSlotOf(familyId);
        FontSlot slot = effectiveSlot(slotIdx);
        float effSize = sizePx * (slot.scale > 0.0f ? slot.scale : 1.0f);
        p.setTypeface(resolveTypeface(familyId, weight));
        p.setTextSize(effSize * dpr);
        boolean isTab = ((familyId & 4) != 0 && slotIdx != 1);
        if (Build.VERSION.SDK_INT >= 21) {
            p.setFontFeatureSettings(isTab ? "tnum" : null);
        }
        return effSize;
    }

    public float measureText(String text, int familyId, float sizePx, int weight) {
        if (text == null || text.isEmpty()) return 0.0f;
        configurePaint(measurePaint, familyId, sizePx, weight, 1.0f);
        return measurePaint.measureText(text);
    }

    /**
     * Rasterize `text` into the reusable premultiplied ARGB_8888 scratch bitmap.
     * Writes `[advLogical, baselineOffLogical, pxTop, pxBot]` into `outMetrics` (length >= 6):
     *   outMetrics[0] = adv (logical px)
     *   outMetrics[1] = baselineOff (logical px)
     *   outMetrics[2] = pxW (physical px)
     *   outMetrics[3] = pxH (physical px)
     *   outMetrics[4] = pxTop (physical px)
     *   outMetrics[5] = padLPx (physical px)
     */
    public Bitmap rasterizeText(
        String text, int familyId, float sizePx, int weight, float dpr,
        boolean isColorEmoji, int r255, int g255, int b255, float[] outMetrics
    ) {
        if (text == null || text.isEmpty()) return null;
        float effDpr = dpr > 0.0f ? dpr : 1.0f;
        float invDpr = 1.0f / effDpr;
        int slotIdx = fontSlotOf(familyId);
        configurePaint(drawPaint, familyId, sizePx, weight, effDpr);

        float advPx = drawPaint.measureText(text);
        float advLogical = advPx * invDpr;

        Paint.FontMetrics fm = drawPaint.getFontMetrics();
        float fontAsc = -fm.ascent * invDpr;
        float fontDesc = fm.descent * invDpr;
        drawPaint.getTextBounds("H", 0, 1, boundsTmp);
        float capH = boundsTmp.height() * invDpr;
        float nominalH = sizePx * 1.44f + 2.0f;
        float baselineOff = (capH > sizePx * 0.25f && capH < sizePx * 1.1f)
            ? (nominalH * 0.5f + capH * 0.5f)
            : ((nominalH - (fontAsc + fontDesc)) * 0.5f + fontAsc);
        float maxAsc = Math.max(baselineOff, Math.max(fontAsc + 1.5f, -fm.top * invDpr));
        float maxDesc = Math.max(nominalH - baselineOff, Math.max(fontDesc + 1.5f, fm.bottom * invDpr));

        float padExtra = (slotIdx == 2 || slotIdx == 6) ? (float) Math.ceil(sizePx * 0.25f) : 0.0f;
        int padLPx = Math.max(2, (int) Math.ceil(1.0f * effDpr));
        int pxW = padLPx + Math.max(1, (int) Math.ceil(advPx + (2.0f + padExtra) * effDpr));
        int pxTop = Math.max(1, (int) Math.ceil(maxAsc * effDpr));
        int pxBot = Math.max(1, (int) Math.ceil(maxDesc * effDpr));
        int pxH = pxTop + pxBot;
        if (pxW > 2044 || pxH > 2044) return null;

        ensureScratch(pxW, pxH);
        scratchCanvas.save();
        scratchCanvas.clipRect(0, 0, pxW, pxH);
        scratchCanvas.drawColor(Color.TRANSPARENT, PorterDuff.Mode.CLEAR);
        drawPaint.setColor(isColorEmoji ? Color.rgb(r255, g255, b255) : Color.WHITE);
        scratchCanvas.drawText(text, (float) padLPx, (float) pxTop, drawPaint);
        scratchCanvas.restore();

        outMetrics[0] = advLogical;
        outMetrics[1] = baselineOff;
        outMetrics[2] = (float) pxW;
        outMetrics[3] = (float) pxH;
        outMetrics[4] = (float) pxTop;
        outMetrics[5] = (float) padLPx;
        return scratchBitmap;
    }

    /**
     * Rasterize an SVG path icon (`OP_ICON`) into the reusable scratch bitmap.
     * Writes `[pxW, pxH, padPx]` into `outMetrics`.
     */
    public Bitmap rasterizeIcon(
        String pathD, float sizePx, float strokePx, float viewBox, int flags, float dpr, float[] outMetrics
    ) {
        if (pathD == null || pathD.isEmpty() || sizePx <= 0.0f) return null;
        float effDpr = dpr > 0.0f ? dpr : 1.0f;
        float vb = viewBox > 0.0f ? viewBox : 24.0f;
        int iconPx = Math.max(1, Math.round(sizePx * effDpr));
        int padPx = Math.max(1, (int) Math.ceil(Math.max(1.0f, strokePx * 0.5f) * effDpr));
        int pxW = iconPx + padPx * 2;
        int pxH = iconPx + padPx * 2;
        if (pxW > 2044 || pxH > 2044) return null;

        Path path = parseSvgPath(pathD);
        ensureScratch(pxW, pxH);
        scratchCanvas.save();
        scratchCanvas.clipRect(0, 0, pxW, pxH);
        scratchCanvas.drawColor(Color.TRANSPARENT, PorterDuff.Mode.CLEAR);
        scratchCanvas.translate((float) padPx, (float) padPx);
        float sc = (float) iconPx / vb;
        scratchCanvas.scale(sc, sc);

        if (flags == 1 || flags == 2) {
            iconPaint.setStyle(Paint.Style.FILL);
            scratchCanvas.drawPath(path, iconPaint);
        }
        if (flags != 1 && strokePx > 0.001f) {
            iconPaint.setStyle(Paint.Style.STROKE);
            iconPaint.setStrokeWidth((strokePx * effDpr) / sc);
            scratchCanvas.drawPath(path, iconPaint);
        }
        scratchCanvas.restore();

        outMetrics[0] = (float) pxW;
        outMetrics[1] = (float) pxH;
        outMetrics[2] = (float) padPx;
        return scratchBitmap;
    }

    public Bitmap decodeImageBase64(String dataOrBase64) {
        if (dataOrBase64 == null || dataOrBase64.isEmpty()) return null;
        try {
            String b64 = dataOrBase64;
            int comma = b64.indexOf(',');
            if (b64.startsWith("data:") && comma >= 0) {
                b64 = b64.substring(comma + 1);
            }
            byte[] raw = Base64.decode(b64, Base64.DEFAULT);
            return decodeImageBytes(raw);
        } catch (Throwable t) {
            return null;
        }
    }

    public Bitmap decodeImageBytes(byte[] raw) {
        if (raw == null || raw.length == 0) return null;
        try {
            BitmapFactory.Options opts = new BitmapFactory.Options();
            opts.inPreferredConfig = Bitmap.Config.ARGB_8888;
            opts.inPremultiplied = true;
            Bitmap bmp = BitmapFactory.decodeByteArray(raw, 0, raw.length, opts);
            if (bmp == null) return null;
            if (bmp.getConfig() != Bitmap.Config.ARGB_8888) {
                Bitmap conv = bmp.copy(Bitmap.Config.ARGB_8888, false);
                bmp.recycle();
                return conv;
            }
            return bmp;
        } catch (Throwable t) {
            return null;
        }
    }

    // Minimal zero-dependency SVG path data parser (M/L/H/V/C/S/Q/T/A/Z, absolute & relative)
    private static Path parseSvgPath(String d) {
        Path p = new Path();
        int n = d.length(), i = 0;
        char cmd = 0, prevCmd = 0;
        float cx = 0, cy = 0, sx = 0, sy = 0, cpx = 0, cpy = 0;
        float[] args = new float[7];

        while (i < n) {
            i = skipSep(d, i, n);
            if (i >= n) break;
            char ch = d.charAt(i);
            if (isCmd(ch)) {
                cmd = ch;
                i++;
            } else if (cmd == 0) {
                break;
            }
            switch (cmd) {
                case 'M':
                case 'm': {
                    int r = readFloats(d, i, n, args, 2);
                    if (r < 0) return p;
                    i = r;
                    float x = (cmd == 'm') ? cx + args[0] : args[0];
                    float y = (cmd == 'm') ? cy + args[1] : args[1];
                    p.moveTo(x, y);
                    cx = sx = x; cy = sy = y;
                    cmd = (cmd == 'm') ? 'l' : 'L';
                    prevCmd = 'M';
                    break;
                }
                case 'L':
                case 'l': {
                    int r = readFloats(d, i, n, args, 2);
                    if (r < 0) return p;
                    i = r;
                    float x = (cmd == 'l') ? cx + args[0] : args[0];
                    float y = (cmd == 'l') ? cy + args[1] : args[1];
                    p.lineTo(x, y);
                    cx = x; cy = y;
                    prevCmd = 'L';
                    break;
                }
                case 'H':
                case 'h': {
                    int r = readFloats(d, i, n, args, 1);
                    if (r < 0) return p;
                    i = r;
                    float x = (cmd == 'h') ? cx + args[0] : args[0];
                    p.lineTo(x, cy);
                    cx = x;
                    prevCmd = 'H';
                    break;
                }
                case 'V':
                case 'v': {
                    int r = readFloats(d, i, n, args, 1);
                    if (r < 0) return p;
                    i = r;
                    float y = (cmd == 'v') ? cy + args[0] : args[0];
                    p.lineTo(cx, y);
                    cy = y;
                    prevCmd = 'V';
                    break;
                }
                case 'C':
                case 'c': {
                    int r = readFloats(d, i, n, args, 6);
                    if (r < 0) return p;
                    i = r;
                    boolean rel = (cmd == 'c');
                    float x1 = rel ? cx + args[0] : args[0], y1 = rel ? cy + args[1] : args[1];
                    float x2 = rel ? cx + args[2] : args[2], y2 = rel ? cy + args[3] : args[3];
                    float x = rel ? cx + args[4] : args[4], y = rel ? cy + args[5] : args[5];
                    p.cubicTo(x1, y1, x2, y2, x, y);
                    cpx = x2; cpy = y2; cx = x; cy = y;
                    prevCmd = 'C';
                    break;
                }
                case 'S':
                case 's': {
                    int r = readFloats(d, i, n, args, 4);
                    if (r < 0) return p;
                    i = r;
                    boolean rel = (cmd == 's');
                    float x1 = (prevCmd == 'C' || prevCmd == 'S') ? (2 * cx - cpx) : cx;
                    float y1 = (prevCmd == 'C' || prevCmd == 'S') ? (2 * cy - cpy) : cy;
                    float x2 = rel ? cx + args[0] : args[0], y2 = rel ? cy + args[1] : args[1];
                    float x = rel ? cx + args[2] : args[2], y = rel ? cy + args[3] : args[3];
                    p.cubicTo(x1, y1, x2, y2, x, y);
                    cpx = x2; cpy = y2; cx = x; cy = y;
                    prevCmd = 'S';
                    break;
                }
                case 'Q':
                case 'q': {
                    int r = readFloats(d, i, n, args, 4);
                    if (r < 0) return p;
                    i = r;
                    boolean rel = (cmd == 'q');
                    float x1 = rel ? cx + args[0] : args[0], y1 = rel ? cy + args[1] : args[1];
                    float x = rel ? cx + args[2] : args[2], y = rel ? cy + args[3] : args[3];
                    p.quadTo(x1, y1, x, y);
                    cpx = x1; cpy = y1; cx = x; cy = y;
                    prevCmd = 'Q';
                    break;
                }
                case 'T':
                case 't': {
                    int r = readFloats(d, i, n, args, 2);
                    if (r < 0) return p;
                    i = r;
                    boolean rel = (cmd == 't');
                    float x1 = (prevCmd == 'Q' || prevCmd == 'T') ? (2 * cx - cpx) : cx;
                    float y1 = (prevCmd == 'Q' || prevCmd == 'T') ? (2 * cy - cpy) : cy;
                    float x = rel ? cx + args[0] : args[0], y = rel ? cy + args[1] : args[1];
                    p.quadTo(x1, y1, x, y);
                    cpx = x1; cpy = y1; cx = x; cy = y;
                    prevCmd = 'T';
                    break;
                }
                case 'A':
                case 'a': {
                    int r = readArcArgs(d, i, n, args);
                    if (r < 0) return p;
                    i = r;
                    boolean rel = (cmd == 'a');
                    float rx = Math.abs(args[0]), ry = Math.abs(args[1]);
                    float xRot = args[2];
                    boolean largeArc = args[3] != 0.0f;
                    boolean sweep = args[4] != 0.0f;
                    float x = rel ? cx + args[5] : args[5];
                    float y = rel ? cy + args[6] : args[6];
                    addSvgArc(p, cx, cy, x, y, rx, ry, xRot, largeArc, sweep);
                    cx = x; cy = y;
                    prevCmd = 'A';
                    break;
                }
                case 'Z':
                case 'z':
                    p.close();
                    cx = sx; cy = sy;
                    prevCmd = 'Z';
                    cmd = 0;
                    break;
                default:
                    return p;
            }
        }
        return p;
    }

    private static boolean isCmd(char c) {
        return (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z');
    }

    private static int skipSep(String s, int i, int n) {
        while (i < n) {
            char c = s.charAt(i);
            if (c == ' ' || c == ',' || c == '\t' || c == '\n' || c == '\r') i++;
            else break;
        }
        return i;
    }

    private static int readFloats(String s, int i, int n, float[] out, int count) {
        for (int k = 0; k < count; k++) {
            i = skipSep(s, i, n);
            if (i >= n) return -1;
            int start = i;
            char c = s.charAt(i);
            if (c == '+' || c == '-') i++;
            boolean hasDot = false, hasExp = false;
            while (i < n) {
                char ch = s.charAt(i);
                if (ch >= '0' && ch <= '9') i++;
                else if (ch == '.' && !hasDot && !hasExp) { hasDot = true; i++; }
                else if ((ch == 'e' || ch == 'E') && !hasExp && i > start) {
                    hasExp = true; i++;
                    if (i < n && (s.charAt(i) == '+' || s.charAt(i) == '-')) i++;
                } else break;
            }
            if (i == start) return -1;
            out[k] = Float.parseFloat(s.substring(start, i));
        }
        return i;
    }

    private static int readArcArgs(String s, int i, int n, float[] out) {
        int r = readFloats(s, i, n, out, 3);
        if (r < 0) return -1;
        i = r;
        for (int f = 3; f <= 4; f++) {
            i = skipSep(s, i, n);
            if (i >= n) return -1;
            char ch = s.charAt(i++);
            if (ch != '0' && ch != '1') return -1;
            out[f] = (ch == '1') ? 1.0f : 0.0f;
        }
        float[] xy = new float[2];
        r = readFloats(s, i, n, xy, 2);
        if (r < 0) return -1;
        out[5] = xy[0]; out[6] = xy[1];
        return r;
    }

    private static void addSvgArc(
        Path p, float x0, float y0, float x1, float y1,
        float rxIn, float ryIn, float phiDeg, boolean largeArc, boolean sweep
    ) {
        if (rxIn < 1e-5f || ryIn < 1e-5f || (Math.abs(x0 - x1) < 1e-5f && Math.abs(y0 - y1) < 1e-5f)) {
            p.lineTo(x1, y1);
            return;
        }
        double phi = Math.toRadians(phiDeg);
        double cosP = Math.cos(phi), sinP = Math.sin(phi);
        double dx2 = (x0 - x1) * 0.5, dy2 = (y0 - y1) * 0.5;
        double x1p = cosP * dx2 + sinP * dy2;
        double y1p = -sinP * dx2 + cosP * dy2;
        double rx = rxIn, ry = ryIn;
        double rx2 = rx * rx, ry2 = ry * ry, x1p2 = x1p * x1p, y1p2 = y1p * y1p;
        double lam = x1p2 / rx2 + y1p2 / ry2;
        if (lam > 1.0) {
            double s = Math.sqrt(lam);
            rx *= s; ry *= s; rx2 = rx * rx; ry2 = ry * ry;
        }
        double num = Math.max(0.0, rx2 * ry2 - rx2 * y1p2 - ry2 * x1p2);
        double den = Math.max(1e-10, rx2 * y1p2 + ry2 * x1p2);
        double coef = Math.sqrt(num / den) * ((largeArc == sweep) ? -1.0 : 1.0);
        double cxp = coef * (rx * y1p / ry);
        double cyp = coef * (-ry * x1p / rx);
        double cx = cosP * cxp - sinP * cyp + (x0 + x1) * 0.5;
        double cy = sinP * cxp + cosP * cyp + (y0 + y1) * 0.5;

        double ux = (x1p - cxp) / rx, uy = (y1p - cyp) / ry;
        double vx = (-x1p - cxp) / rx, vy = (-y1p - cyp) / ry;
        double t1 = Math.atan2(uy, ux);
        double dt = Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
        if (!sweep && dt > 0) dt -= 2.0 * Math.PI;
        else if (sweep && dt < 0) dt += 2.0 * Math.PI;

        int segs = Math.max(1, (int) Math.ceil(Math.abs(dt) / (Math.PI * 0.5)));
        double step = dt / segs;
        double alpha = (4.0 / 3.0) * Math.tan(step * 0.25);
        for (int s = 0; s < segs; s++) {
            double a0 = t1 + s * step, a1 = a0 + step;
            double ca0 = Math.cos(a0), sa0 = Math.sin(a0);
            double ca1 = Math.cos(a1), sa1 = Math.sin(a1);
            double q1x = rx * (ca0 - alpha * sa0), q1y = ry * (sa0 + alpha * ca0);
            double q2x = rx * (ca1 + alpha * sa1), q2y = ry * (sa1 - alpha * ca1);
            double ex = rx * ca1, ey = ry * sa1;
            p.cubicTo(
                (float) (cx + cosP * q1x - sinP * q1y), (float) (cy + sinP * q1x + cosP * q1y),
                (float) (cx + cosP * q2x - sinP * q2y), (float) (cy + sinP * q2x + cosP * q2y),
                (float) (cx + cosP * ex - sinP * ey), (float) (cy + sinP * ex + cosP * ey)
            );
        }
    }
}
