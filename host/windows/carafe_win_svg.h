// Carafe Windows Direct2D SVG Path & Document Rasterizer (`host/windows/carafe_win_svg.h`)
//
// Parses full SVG path `d="..."` syntax (M/m, L/l, H/h, V/v, C/c, S/s, Q/q, T/t, A/a, Z/z)
// directly into an `ID2D1PathGeometry` for crisp HiDPI `OP_ICON` rendering and `<svg>` `OP_IMAGE`
// rasterization onto WIC PBGRA bitmaps via Direct2D.

#pragma once

#include <d2d1.h>
#include <wincodec.h>
#include <ctype.h>
#include <math.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#ifndef M_PI
#define M_PI 3.14159265358979323846
#endif

static inline void carafe_svg_skip_ws_comma(const char **pp) {
    const char *p = *pp;
    while (*p == ' ' || *p == '\t' || *p == '\r' || *p == '\n' || *p == ',') p++;
    *pp = p;
}

static inline int carafe_svg_has_num(const char *p) {
    while (*p == ' ' || *p == '\t' || *p == '\r' || *p == '\n' || *p == ',') p++;
    return (*p >= '0' && *p <= '9') || *p == '+' || *p == '-' || *p == '.';
}

static inline int carafe_svg_parse_num(const char **pp, float *out) {
    carafe_svg_skip_ws_comma(pp);
    const char *p = *pp;
    if (!((*p >= '0' && *p <= '9') || *p == '+' || *p == '-' || *p == '.')) return 0;
    char *end = NULL;
    double v = strtod(p, &end);
    if (!end || end == p) return 0;
    *out = (float)v;
    *pp = end;
    return 1;
}

static inline int carafe_svg_parse_flag(const char **pp, int *out) {
    carafe_svg_skip_ws_comma(pp);
    const char *p = *pp;
    if (*p == '0' || *p == '1') {
        *out = (*p == '1') ? 1 : 0;
        *pp = p + 1;
        return 1;
    }
    return 0;
}

// Convert SVG elliptical arc to cubic Bezier segments on an open `ID2D1GeometrySink`.
static void carafe_svg_add_arc(
    ID2D1GeometrySink *sink,
    double x1, double y1, double rx, double ry,
    double xAxisRotDeg, int largeArc, int sweep,
    double x2, double y2
) {
    if (fabs(x1 - x2) < 1e-6 && fabs(y1 - y2) < 1e-6) return;
    rx = fabs(rx);
    ry = fabs(ry);
    if (rx < 1e-6 || ry < 1e-6) {
        sink->AddLine(D2D1::Point2F((float)x2, (float)y2));
        return;
    }
    double phi = xAxisRotDeg * M_PI / 180.0;
    double cosPhi = cos(phi), sinPhi = sin(phi);
    double dx2 = (x1 - x2) * 0.5, dy2 = (y1 - y2) * 0.5;
    double x1p = cosPhi * dx2 + sinPhi * dy2;
    double y1p = -sinPhi * dx2 + cosPhi * dy2;

    double rx2 = rx * rx, ry2 = ry * ry;
    double x1p2 = x1p * x1p, y1p2 = y1p * y1p;
    double lambda = x1p2 / rx2 + y1p2 / ry2;
    if (lambda > 1.0) {
        double sl = sqrt(lambda);
        rx *= sl; ry *= sl;
        rx2 = rx * rx; ry2 = ry * ry;
    }

    double num = rx2 * ry2 - rx2 * y1p2 - ry2 * x1p2;
    double den = rx2 * y1p2 + ry2 * x1p2;
    double sq = (den > 1e-12 && num > 0.0) ? sqrt(num / den) : 0.0;
    if (largeArc == sweep) sq = -sq;
    double cxp = sq * (rx * y1p / ry);
    double cyp = sq * (-ry * x1p / rx);

    double cx = cosPhi * cxp - sinPhi * cyp + (x1 + x2) * 0.5;
    double cy = sinPhi * cxp + cosPhi * cyp + (y1 + y2) * 0.5;

    auto vecAngle = [](double ux, double uy, double vx, double vy) -> double {
        double dot = ux * vx + uy * vy;
        double len = sqrt((ux * ux + uy * uy) * (vx * vx + vy * vy));
        if (len < 1e-12) return 0.0;
        double c = dot / len;
        if (c < -1.0) c = -1.0;
        if (c > 1.0) c = 1.0;
        double a = acos(c);
        return (ux * vy - uy * vx < 0.0) ? -a : a;
    };

    double theta1 = vecAngle(1.0, 0.0, (x1p - cxp) / rx, (y1p - cyp) / ry);
    double dtheta = vecAngle((x1p - cxp) / rx, (y1p - cyp) / ry, (-x1p - cxp) / rx, (-y1p - cyp) / ry);
    if (!sweep && dtheta > 0.0) dtheta -= 2.0 * M_PI;
    else if (sweep && dtheta < 0.0) dtheta += 2.0 * M_PI;

    int segs = (int)ceil(fabs(dtheta) / (M_PI * 0.5));
    if (segs < 1) segs = 1;
    double delta = dtheta / (double)segs;
    double alpha = (4.0 / 3.0) * tan(delta * 0.25);

    for (int i = 0; i < segs; i++) {
        double t1 = theta1 + i * delta;
        double t2 = t1 + delta;
        double ct1 = cos(t1), st1 = sin(t1);
        double ct2 = cos(t2), st2 = sin(t2);

        double p1x = ct1 - alpha * st1, p1y = st1 + alpha * ct1;
        double p2x = ct2 + alpha * st2, p2y = st2 - alpha * ct2;

        auto xform = [&](double ex, double ey) -> D2D1_POINT_2F {
            double sx = rx * ex, sy = ry * ey;
            return D2D1::Point2F((float)(cx + cosPhi * sx - sinPhi * sy),
                                 (float)(cy + sinPhi * sx + cosPhi * sy));
        };
        D2D1_BEZIER_SEGMENT bez;
        bez.point1 = xform(p1x, p1y);
        bez.point2 = xform(p2x, p2y);
        bez.point3 = (i == segs - 1) ? D2D1::Point2F((float)x2, (float)y2) : xform(ct2, st2);
        sink->AddBezier(bez);
    }
}

static ID2D1PathGeometry *carafe_win_parse_svg_path(ID2D1Factory *d2d, const char *d, int filled) {
    if (!d2d || !d || d[0] == '\0') return NULL;
    ID2D1PathGeometry *geo = NULL;
    if (FAILED(d2d->CreatePathGeometry(&geo)) || !geo) return NULL;
    ID2D1GeometrySink *sink = NULL;
    if (FAILED(geo->Open(&sink)) || !sink) {
        geo->Release();
        return NULL;
    }
    sink->SetFillMode(D2D1_FILL_MODE_WINDING);

    const char *p = d;
    char cmd = 0;
    float cx = 0.0f, cy = 0.0f, sx = 0.0f, sy = 0.0f;
    float lastCtrlX = 0.0f, lastCtrlY = 0.0f;
    char lastCmd = 0;
    int figOpen = 0;
    D2D1_FIGURE_BEGIN figMode = filled ? D2D1_FIGURE_BEGIN_FILLED : D2D1_FIGURE_BEGIN_HOLLOW;

    auto ensureOpen = [&]() {
        if (!figOpen) {
            sink->BeginFigure(D2D1::Point2F(cx, cy), figMode);
            sx = cx; sy = cy;
            figOpen = 1;
        }
    };

    while (*p) {
        carafe_svg_skip_ws_comma(&p);
        if (!*p) break;
        if (isalpha((unsigned char)*p)) {
            cmd = *p++;
        } else if (cmd == 0) {
            break;
        }
        int rel = islower((unsigned char)cmd);
        char uc = (char)toupper((unsigned char)cmd);

        if (uc == 'M') {
            float x = 0, y = 0;
            if (!carafe_svg_parse_num(&p, &x) || !carafe_svg_parse_num(&p, &y)) break;
            if (figOpen) { sink->EndFigure(D2D1_FIGURE_END_OPEN); figOpen = 0; }
            cx = rel ? (cx + x) : x;
            cy = rel ? (cy + y) : y;
            sx = cx; sy = cy;
            sink->BeginFigure(D2D1::Point2F(cx, cy), figMode);
            figOpen = 1;
            lastCtrlX = cx; lastCtrlY = cy; lastCmd = uc;
            cmd = rel ? 'l' : 'L';
        } else if (uc == 'L') {
            float x = 0, y = 0;
            if (!carafe_svg_parse_num(&p, &x) || !carafe_svg_parse_num(&p, &y)) break;
            ensureOpen();
            cx = rel ? (cx + x) : x;
            cy = rel ? (cy + y) : y;
            sink->AddLine(D2D1::Point2F(cx, cy));
            lastCtrlX = cx; lastCtrlY = cy; lastCmd = uc;
        } else if (uc == 'H') {
            float x = 0;
            if (!carafe_svg_parse_num(&p, &x)) break;
            ensureOpen();
            cx = rel ? (cx + x) : x;
            sink->AddLine(D2D1::Point2F(cx, cy));
            lastCtrlX = cx; lastCtrlY = cy; lastCmd = uc;
        } else if (uc == 'V') {
            float y = 0;
            if (!carafe_svg_parse_num(&p, &y)) break;
            ensureOpen();
            cy = rel ? (cy + y) : y;
            sink->AddLine(D2D1::Point2F(cx, cy));
            lastCtrlX = cx; lastCtrlY = cy; lastCmd = uc;
        } else if (uc == 'C') {
            float x1 = 0, y1 = 0, x2 = 0, y2 = 0, x = 0, y = 0;
            if (!carafe_svg_parse_num(&p, &x1) || !carafe_svg_parse_num(&p, &y1) ||
                !carafe_svg_parse_num(&p, &x2) || !carafe_svg_parse_num(&p, &y2) ||
                !carafe_svg_parse_num(&p, &x)  || !carafe_svg_parse_num(&p, &y)) break;
            ensureOpen();
            float ax1 = rel ? (cx + x1) : x1, ay1 = rel ? (cy + y1) : y1;
            float ax2 = rel ? (cx + x2) : x2, ay2 = rel ? (cy + y2) : y2;
            float ax  = rel ? (cx + x)  : x,  ay  = rel ? (cy + y)  : y;
            D2D1_BEZIER_SEGMENT b = { D2D1::Point2F(ax1, ay1), D2D1::Point2F(ax2, ay2), D2D1::Point2F(ax, ay) };
            sink->AddBezier(b);
            lastCtrlX = ax2; lastCtrlY = ay2; cx = ax; cy = ay; lastCmd = uc;
        } else if (uc == 'S') {
            float x2 = 0, y2 = 0, x = 0, y = 0;
            if (!carafe_svg_parse_num(&p, &x2) || !carafe_svg_parse_num(&p, &y2) ||
                !carafe_svg_parse_num(&p, &x)  || !carafe_svg_parse_num(&p, &y)) break;
            ensureOpen();
            float ax1 = (lastCmd == 'C' || lastCmd == 'S') ? (2.0f * cx - lastCtrlX) : cx;
            float ay1 = (lastCmd == 'C' || lastCmd == 'S') ? (2.0f * cy - lastCtrlY) : cy;
            float ax2 = rel ? (cx + x2) : x2, ay2 = rel ? (cy + y2) : y2;
            float ax  = rel ? (cx + x)  : x,  ay  = rel ? (cy + y)  : y;
            D2D1_BEZIER_SEGMENT b = { D2D1::Point2F(ax1, ay1), D2D1::Point2F(ax2, ay2), D2D1::Point2F(ax, ay) };
            sink->AddBezier(b);
            lastCtrlX = ax2; lastCtrlY = ay2; cx = ax; cy = ay; lastCmd = uc;
        } else if (uc == 'Q') {
            float qx = 0, qy = 0, x = 0, y = 0;
            if (!carafe_svg_parse_num(&p, &qx) || !carafe_svg_parse_num(&p, &qy) ||
                !carafe_svg_parse_num(&p, &x)  || !carafe_svg_parse_num(&p, &y)) break;
            ensureOpen();
            float aqx = rel ? (cx + qx) : qx, aqy = rel ? (cy + qy) : qy;
            float ax  = rel ? (cx + x)  : x,  ay  = rel ? (cy + y)  : y;
            D2D1_QUADRATIC_BEZIER_SEGMENT q = { D2D1::Point2F(aqx, aqy), D2D1::Point2F(ax, ay) };
            sink->AddQuadraticBezier(q);
            lastCtrlX = aqx; lastCtrlY = aqy; cx = ax; cy = ay; lastCmd = uc;
        } else if (uc == 'T') {
            float x = 0, y = 0;
            if (!carafe_svg_parse_num(&p, &x) || !carafe_svg_parse_num(&p, &y)) break;
            ensureOpen();
            float aqx = (lastCmd == 'Q' || lastCmd == 'T') ? (2.0f * cx - lastCtrlX) : cx;
            float aqy = (lastCmd == 'Q' || lastCmd == 'T') ? (2.0f * cy - lastCtrlY) : cy;
            float ax  = rel ? (cx + x) : x, ay = rel ? (cy + y) : y;
            D2D1_QUADRATIC_BEZIER_SEGMENT q = { D2D1::Point2F(aqx, aqy), D2D1::Point2F(ax, ay) };
            sink->AddQuadraticBezier(q);
            lastCtrlX = aqx; lastCtrlY = aqy; cx = ax; cy = ay; lastCmd = uc;
        } else if (uc == 'A') {
            float rx = 0, ry = 0, rot = 0, x = 0, y = 0;
            int la = 0, sw = 0;
            if (!carafe_svg_parse_num(&p, &rx) || !carafe_svg_parse_num(&p, &ry) ||
                !carafe_svg_parse_num(&p, &rot) || !carafe_svg_parse_flag(&p, &la) ||
                !carafe_svg_parse_flag(&p, &sw) || !carafe_svg_parse_num(&p, &x) ||
                !carafe_svg_parse_num(&p, &y)) break;
            ensureOpen();
            float ax = rel ? (cx + x) : x, ay = rel ? (cy + y) : y;
            carafe_svg_add_arc(sink, cx, cy, rx, ry, rot, la, sw, ax, ay);
            cx = ax; cy = ay; lastCtrlX = cx; lastCtrlY = cy; lastCmd = uc;
        } else if (uc == 'Z') {
            if (figOpen) {
                sink->EndFigure(D2D1_FIGURE_END_CLOSED);
                figOpen = 0;
            }
            cx = sx; cy = sy; lastCtrlX = cx; lastCtrlY = cy; lastCmd = uc;
            cmd = 0;
        } else {
            break;
        }
    }

    if (figOpen) sink->EndFigure(D2D1_FIGURE_END_OPEN);
    HRESULT hr = sink->Close();
    sink->Release();
    if (FAILED(hr)) {
        geo->Release();
        return NULL;
    }
    return geo;
}

static int carafe_win_is_svg_bytes(const uint8_t *data, size_t len) {
    if (!data || len < 4) return 0;
    size_t i = 0;
    if (len >= 3 && data[0] == 0xEF && data[1] == 0xBB && data[2] == 0xBF) i = 3;
    while (i < len && (data[i] == ' ' || data[i] == '\t' || data[i] == '\r' || data[i] == '\n')) i++;
    if (i >= len || data[i] != '<') return 0;
    size_t scan = (len - i < 512) ? (len - i) : 512;
    for (size_t j = 0; j + 4 <= scan; j++) {
        if (data[i + j] == '<' && (data[i + j + 1] == 's' || data[i + j + 1] == 'S') &&
            (data[i + j + 2] == 'v' || data[i + j + 2] == 'V') &&
            (data[i + j + 3] == 'g' || data[i + j + 3] == 'G')) return 1;
    }
    return 0;
}

static int carafe_svg_find_attr(const char *tag, size_t tagLen, const char *name, char *out, size_t cap) {
    size_t nlen = strlen(name);
    for (size_t i = 0; i + nlen + 2 < tagLen; i++) {
        if (i > 0 && isalnum((unsigned char)tag[i - 1])) continue;
        if (memcmp(tag + i, name, nlen) != 0) continue;
        size_t j = i + nlen;
        while (j < tagLen && (tag[j] == ' ' || tag[j] == '\t')) j++;
        if (j >= tagLen || tag[j] != '=') continue;
        j++;
        while (j < tagLen && (tag[j] == ' ' || tag[j] == '\t')) j++;
        if (j >= tagLen || (tag[j] != '"' && tag[j] != '\'')) continue;
        char q = tag[j++];
        size_t start = j;
        while (j < tagLen && tag[j] != q) j++;
        size_t vlen = j - start;
        if (vlen >= cap) vlen = cap - 1;
        memcpy(out, tag + start, vlen);
        out[vlen] = '\0';
        return 1;
    }
    return 0;
}

static int carafe_svg_parse_color(const char *s, D2D1_COLOR_F *out) {
    if (!s || !*s || strcmp(s, "none") == 0 || strcmp(s, "transparent") == 0) return 0;
    while (*s == ' ') s++;
    if (s[0] == '#') {
        size_t n = strlen(s + 1);
        unsigned int r = 0, g = 0, b = 0;
        if (n == 3) {
            if (sscanf(s + 1, "%1x%1x%1x", &r, &g, &b) == 3) {
                r *= 17; g *= 17; b *= 17;
                *out = D2D1::ColorF(r / 255.0f, g / 255.0f, b / 255.0f, 1.0f);
                return 1;
            }
        } else if (n >= 6) {
            if (sscanf(s + 1, "%2x%2x%2x", &r, &g, &b) == 3) {
                *out = D2D1::ColorF(r / 255.0f, g / 255.0f, b / 255.0f, 1.0f);
                return 1;
            }
        }
    } else if (strncmp(s, "rgb(", 4) == 0) {
        int r = 0, g = 0, b = 0;
        if (sscanf(s + 4, "%d,%d,%d", &r, &g, &b) == 3) {
            *out = D2D1::ColorF(r / 255.0f, g / 255.0f, b / 255.0f, 1.0f);
            return 1;
        }
    } else if (strcmp(s, "black") == 0 || strcmp(s, "currentColor") == 0) {
        *out = D2D1::ColorF(0.0f, 0.0f, 0.0f, 1.0f); return 1;
    } else if (strcmp(s, "white") == 0) {
        *out = D2D1::ColorF(1.0f, 1.0f, 1.0f, 1.0f); return 1;
    }
    return 0;
}

// Rasterize an `<svg>` document into a freshly allocated PBGRA pixel buffer (`malloc`, caller `free`s).
static uint8_t *carafe_win_rasterize_svg_bgra(
    ID2D1Factory *d2d, IWICImagingFactory *wic,
    const uint8_t *data, size_t len, float dpr, uint32_t maxDim,
    uint32_t *outPixW, uint32_t *outPixH, float *outLogW, float *outLogH
) {
    if (!d2d || !wic || !data || len == 0) return NULL;
    char *doc = (char *)malloc(len + 1);
    if (!doc) return NULL;
    memcpy(doc, data, len);
    doc[len] = '\0';

    float vbX = 0.0f, vbY = 0.0f, vbW = 0.0f, vbH = 0.0f;
    float logW = 0.0f, logH = 0.0f;
    const char *svgOpen = strstr(doc, "<svg");
    if (svgOpen) {
        const char *tagEnd = strchr(svgOpen, '>');
        if (tagEnd) {
            size_t tlen = (size_t)(tagEnd - svgOpen);
            char val[128];
            if (carafe_svg_find_attr(svgOpen, tlen, "viewBox", val, sizeof(val))) {
                const char *vp = val;
                carafe_svg_parse_num(&vp, &vbX);
                carafe_svg_parse_num(&vp, &vbY);
                carafe_svg_parse_num(&vp, &vbW);
                carafe_svg_parse_num(&vp, &vbH);
            }
            if (carafe_svg_find_attr(svgOpen, tlen, "width", val, sizeof(val))) logW = (float)atof(val);
            if (carafe_svg_find_attr(svgOpen, tlen, "height", val, sizeof(val))) logH = (float)atof(val);
        }
    }
    if (logW <= 0.0f) logW = (vbW > 0.0f) ? vbW : 64.0f;
    if (logH <= 0.0f) logH = (vbH > 0.0f) ? vbH : 64.0f;
    if (vbW <= 0.0f) vbW = logW;
    if (vbH <= 0.0f) vbH = logH;

    float scale = (dpr >= 1.0f) ? dpr : 1.0f;
    uint32_t pixW = (uint32_t)ceilf(logW * scale);
    uint32_t pixH = (uint32_t)ceilf(logH * scale);
    if (pixW > maxDim || pixH > maxDim) {
        float fit = (float)maxDim / (float)(pixW > pixH ? pixW : pixH);
        scale *= fit;
        pixW = (uint32_t)ceilf(logW * scale);
        pixH = (uint32_t)ceilf(logH * scale);
    }
    if (pixW == 0) pixW = 1;
    if (pixH == 0) pixH = 1;

    IWICBitmap *bmp = NULL;
    if (FAILED(wic->CreateBitmap(pixW, pixH, GUID_WICPixelFormat32bppPBGRA, WICBitmapCacheOnDemand, &bmp)) || !bmp) {
        free(doc);
        return NULL;
    }
    D2D1_RENDER_TARGET_PROPERTIES props = D2D1::RenderTargetProperties(
        D2D1_RENDER_TARGET_TYPE_SOFTWARE,
        D2D1::PixelFormat(DXGI_FORMAT_B8G8R8A8_UNORM, D2D1_ALPHA_MODE_PREMULTIPLIED),
        96.0f, 96.0f
    );
    ID2D1RenderTarget *rt = NULL;
    if (FAILED(d2d->CreateWicBitmapRenderTarget(bmp, props, &rt)) || !rt) {
        bmp->Release();
        free(doc);
        return NULL;
    }
    rt->SetAntialiasMode(D2D1_ANTIALIAS_MODE_PER_PRIMITIVE);
    rt->BeginDraw();
    rt->Clear(D2D1::ColorF(0, 0, 0, 0));
    float sx = (float)pixW / vbW;
    float sy = (float)pixH / vbH;
    rt->SetTransform(D2D1::Matrix3x2F::Translation(-vbX, -vbY) * D2D1::Matrix3x2F::Scale(sx, sy));

    ID2D1SolidColorBrush *brush = NULL;
    rt->CreateSolidColorBrush(D2D1::ColorF(0, 0, 0, 1), &brush);

    const char *cur = doc;
    while (brush && (cur = strchr(cur, '<')) != NULL) {
        cur++;
        const char *end = strchr(cur, '>');
        if (!end) break;
        size_t tlen = (size_t)(end - cur);
        if (tlen >= 5 && strncmp(cur, "path", 4) == 0 && isspace((unsigned char)cur[4])) {
            char fillS[64] = "", strokeS[64] = "", swS[32] = "";
            size_t dCap = tlen + 16;
            char *dBuf = (char *)malloc(dCap);
            if (dBuf && carafe_svg_find_attr(cur, tlen, "d", dBuf, dCap)) {
                int hasFill = carafe_svg_find_attr(cur, tlen, "fill", fillS, sizeof(fillS));
                int hasStroke = carafe_svg_find_attr(cur, tlen, "stroke", strokeS, sizeof(strokeS));
                float sw = carafe_svg_find_attr(cur, tlen, "stroke-width", swS, sizeof(swS)) ? (float)atof(swS) : 1.0f;
                D2D1_COLOR_F fc = D2D1::ColorF(0, 0, 0, 1), sc = D2D1::ColorF(0, 0, 0, 1);
                int doFill = hasFill ? carafe_svg_parse_color(fillS, &fc) : (!hasStroke ? 1 : 0);
                int doStroke = hasStroke && carafe_svg_parse_color(strokeS, &sc);
                ID2D1PathGeometry *geo = carafe_win_parse_svg_path(d2d, dBuf, doFill);
                if (geo) {
                    if (doFill) { brush->SetColor(fc); rt->FillGeometry(geo, brush); }
                    if (doStroke && sw > 0.0f) { brush->SetColor(sc); rt->DrawGeometry(geo, brush, sw); }
                    geo->Release();
                }
            }
            free(dBuf);
        } else if (tlen >= 5 && strncmp(cur, "rect", 4) == 0 && isspace((unsigned char)cur[4])) {
            char v[64];
            float x = carafe_svg_find_attr(cur, tlen, "x", v, sizeof(v)) ? (float)atof(v) : 0.0f;
            float y = carafe_svg_find_attr(cur, tlen, "y", v, sizeof(v)) ? (float)atof(v) : 0.0f;
            float w = carafe_svg_find_attr(cur, tlen, "width", v, sizeof(v)) ? (float)atof(v) : 0.0f;
            float h = carafe_svg_find_attr(cur, tlen, "height", v, sizeof(v)) ? (float)atof(v) : 0.0f;
            float rx = carafe_svg_find_attr(cur, tlen, "rx", v, sizeof(v)) ? (float)atof(v) : 0.0f;
            D2D1_COLOR_F fc = D2D1::ColorF(0, 0, 0, 1), sc = D2D1::ColorF(0, 0, 0, 1);
            int doFill = carafe_svg_find_attr(cur, tlen, "fill", v, sizeof(v)) ? carafe_svg_parse_color(v, &fc) : 1;
            int doStroke = carafe_svg_find_attr(cur, tlen, "stroke", v, sizeof(v)) && carafe_svg_parse_color(v, &sc);
            float sw = carafe_svg_find_attr(cur, tlen, "stroke-width", v, sizeof(v)) ? (float)atof(v) : 1.0f;
            D2D1_ROUNDED_RECT rr = D2D1::RoundedRect(D2D1::RectF(x, y, x + w, y + h), rx, rx);
            if (doFill) { brush->SetColor(fc); rt->FillRoundedRectangle(rr, brush); }
            if (doStroke && sw > 0.0f) { brush->SetColor(sc); rt->DrawRoundedRectangle(rr, brush, sw); }
        } else if (tlen >= 7 && strncmp(cur, "circle", 6) == 0 && isspace((unsigned char)cur[6])) {
            char v[64];
            float cx = carafe_svg_find_attr(cur, tlen, "cx", v, sizeof(v)) ? (float)atof(v) : 0.0f;
            float cy = carafe_svg_find_attr(cur, tlen, "cy", v, sizeof(v)) ? (float)atof(v) : 0.0f;
            float r  = carafe_svg_find_attr(cur, tlen, "r", v, sizeof(v)) ? (float)atof(v) : 0.0f;
            D2D1_COLOR_F fc = D2D1::ColorF(0, 0, 0, 1), sc = D2D1::ColorF(0, 0, 0, 1);
            int doFill = carafe_svg_find_attr(cur, tlen, "fill", v, sizeof(v)) ? carafe_svg_parse_color(v, &fc) : 1;
            int doStroke = carafe_svg_find_attr(cur, tlen, "stroke", v, sizeof(v)) && carafe_svg_parse_color(v, &sc);
            float sw = carafe_svg_find_attr(cur, tlen, "stroke-width", v, sizeof(v)) ? (float)atof(v) : 1.0f;
            D2D1_ELLIPSE el = D2D1::Ellipse(D2D1::Point2F(cx, cy), r, r);
            if (doFill) { brush->SetColor(fc); rt->FillEllipse(el, brush); }
            if (doStroke && sw > 0.0f) { brush->SetColor(sc); rt->DrawEllipse(el, brush, sw); }
        }
        cur = end + 1;
    }

    if (brush) brush->Release();
    rt->EndDraw();
    rt->Release();
    free(doc);

    size_t bpr = (size_t)pixW * 4u;
    uint8_t *out = (uint8_t *)malloc(bpr * (size_t)pixH);
    if (!out) { bmp->Release(); return NULL; }
    WICRect rc = { 0, 0, (INT)pixW, (INT)pixH };
    if (FAILED(bmp->CopyPixels(&rc, (UINT)bpr, (UINT)(bpr * (size_t)pixH), out))) {
        free(out);
        out = NULL;
    }
    bmp->Release();
    if (out) {
        if (outPixW) *outPixW = pixW;
        if (outPixH) *outPixH = pixH;
        if (outLogW) *outLogW = logW;
        if (outLogH) *outLogH = logH;
    }
    return out;
}
