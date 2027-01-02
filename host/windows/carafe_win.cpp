// Carafe Native Windows Thin Host (`host/windows/carafe_win.cpp`)
//
// Thin Win32 + Per-Monitor DPI v2 + IMM32 CJK IME + D3D11/DXGI Flip-Model Uber Shader
// + DirectWrite + Direct2D/WIC + WinHTTP + Timers + Clipboard + File Picker host
// implementing `carafe/src/host.sdr` with exact 1:1 ABI parity to `host/apple/`.

#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif
#ifndef UNICODE
#define UNICODE
#endif
#ifndef _UNICODE
#define _UNICODE
#endif

#include <windows.h>
#include <windowsx.h>
#include <d3d11.h>
#include <dxgi1_2.h>
#include <d3dcompiler.h>
#include <d2d1.h>
#include <dwrite.h>
#include <dwrite_1.h>
#include <wincodec.h>
#include <winhttp.h>
#include <imm.h>
#include <dwmapi.h>
#include <shellapi.h>
#include <commdlg.h>
#include <shlobj.h>
#include <shlwapi.h>

#include <ctype.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "carafe_win_hlsl.h"
#include "carafe_win_svg.h"

#ifndef DWMWA_USE_IMMERSIVE_DARK_MODE
#define DWMWA_USE_IMMERSIVE_DARK_MODE 20
#endif
#ifndef DWMWA_WINDOW_CORNER_PREFERENCE
#define DWMWA_WINDOW_CORNER_PREFERENCE 33
#endif
#ifndef DWMWCP_ROUND
#define DWMWCP_ROUND 2
#endif

#define WM_APP_ASYNC  (WM_APP + 1)
#define WM_APP_REDRAW (WM_APP + 2)

// ============================================================================
// Sidra Runtime & Exported Carafe App Entry Points (MSVC/COFF Weak Alternates)
// ============================================================================

extern "C" {

extern void    carafe_init(double w, double h, void *fv);
extern uint8_t carafe_step_frame(double w, double h, void *fv);
extern void    carafe_pointer_move(double x, double y, void *fv);
extern void    carafe_pointer_drag(double x, double y, void *fv);
extern void    carafe_pointer_down(double x, double y, void *fv);
extern void    carafe_pointer_up(double x, double y, void *fv);
extern void    carafe_touch_start(double x, double y, void *fv);
extern void    carafe_touch_move(double x, double y, void *fv);
extern void    carafe_touch_end(double x, double y, void *fv);
extern void    carafe_scroll_wheel(double x, double y, double dx, double dy, void *fv);
extern void    carafe_key_down(const char *key, uint8_t shift, uint8_t cmd, void *fv);
extern void    carafe_text_input(const char *txt, void *fv);
extern void    carafe_ime_preedit(const char *pre, void *fv);
extern void    carafe_ime_commit(const char *txt, void *fv);
extern void    carafe_blur(void *fv);
extern void    carafe_on_http_response(int32_t reqId, int32_t status, const char *body, void *fv);
extern void    carafe_on_sse_event(int32_t subId, const char *evType, const char *payload, void *fv);
extern void    carafe_on_sse_error(int32_t subId, const char *err, void *fv);
extern void    carafe_on_timer(int32_t timerId, void *fv);
extern void    carafe_on_clipboard(const char *txt, void *fv);
extern void    carafe_on_image_loaded(const char *url, double w, double h, void *fv);

// Optional Sidra exports: resolved via COFF `/alternatename` fallback stubs so apps that
// do not export every hook link cleanly with zero duplicate-symbol errors.
extern void        carafe_touch_cancel(void *fv);
extern void        carafe_pinch_touch(int32_t phase, double x1, double y1, double x2, double y2, void *fv);
extern void        carafe_pinch_zoom(int32_t phase, double x, double y, double scaleDelta, void *fv);
extern double      carafe_anim_step_ms(void *fv);
extern void        carafe_set_safe_area(double t, double r, double b, double l, void *fv);
extern void        carafe_set_keyboard_height(double h, void *fv);
extern void        carafe_set_system_dark(uint8_t dark, void *fv);
extern void        carafe_set_window_chrome(int32_t kind, int32_t fullscreen, int32_t maximized, double insetTop, double insetLeft, double insetRight, void *fv);
extern int32_t     carafe_window_hit_test(double x, double y, void *fv);
extern void        carafe_on_lifecycle(int32_t fg, void *fv);
extern void        carafe_on_status_bar_tap(void *fv);
extern uint8_t     carafe_on_image_request(const char *url, void *fv);
extern void        carafe_on_file_picked(int32_t reqId, const char *name, const char *mime, int32_t sz, const char *b64, const char *err, void *fv);
extern uint8_t     carafe_on_file_handle(const char *kind, int32_t targetId, int32_t handleId, const char *name, const char *mime, int32_t sz, const char *err, void *fv);
extern void        carafe_on_path_dialog(int32_t reqId, const char *path, int32_t isLast, const char *err, void *fv);
extern uint8_t     carafe_on_open_file_path(const char *path, void *fv);
extern uint8_t     carafe_on_menu_action(int32_t actionId, void *fv);
extern int32_t     carafe_file_paste_info(int32_t field, void *fv);
extern void        carafe_on_file_pasted(int32_t nodeId, const char *name, const char *mime, int32_t sz, const char *b64, const char *err, void *fv);
extern void        carafe_on_sse_chunk(int32_t subId, const char *chunk, void *fv);
extern int32_t     carafe_ime_info(int32_t field, void *fv);
extern const char *carafe_ime_text(void *fv);
extern void        carafe_ime_set_selection(int32_t anchorU16, int32_t cursorU16, void *fv);
extern double      carafe_ime_caret_rect(int32_t u16Pos, int32_t field, void *fv);
extern int32_t     carafe_ime_pos_at_point(double x, double y, void *fv);
extern int32_t     carafe_ime_move_vertical(int32_t u16Pos, int32_t lines, void *fv);

void        carafe_def_init(double w, double h, void *fv) { (void)w;(void)h;(void)fv; }
uint8_t     carafe_def_step_frame(double w, double h, void *fv) { (void)w;(void)h;(void)fv; return 0; }
void        carafe_def_pointer_move(double x, double y, void *fv) { (void)x;(void)y;(void)fv; }
void        carafe_def_pointer_drag(double x, double y, void *fv) { (void)x;(void)y;(void)fv; }
void        carafe_def_pointer_down(double x, double y, void *fv) { (void)x;(void)y;(void)fv; }
void        carafe_def_pointer_up(double x, double y, void *fv) { (void)x;(void)y;(void)fv; }
void        carafe_def_touch_start(double x, double y, void *fv) { (void)x;(void)y;(void)fv; }
void        carafe_def_touch_move(double x, double y, void *fv) { (void)x;(void)y;(void)fv; }
void        carafe_def_touch_end(double x, double y, void *fv) { (void)x;(void)y;(void)fv; }
void        carafe_def_scroll_wheel(double x, double y, double dx, double dy, void *fv) { (void)x;(void)y;(void)dx;(void)dy;(void)fv; }
void        carafe_def_key_down(const char *k, uint8_t s, uint8_t c, void *fv) { (void)k;(void)s;(void)c;(void)fv; }
void        carafe_def_text_input(const char *t, void *fv) { (void)t;(void)fv; }
void        carafe_def_ime_preedit(const char *p, void *fv) { (void)p;(void)fv; }
void        carafe_def_ime_commit(const char *t, void *fv) { (void)t;(void)fv; }
void        carafe_def_blur(void *fv) { (void)fv; }
void        carafe_def_on_http_response(int32_t id, int32_t st, const char *b, void *fv) { (void)id;(void)st;(void)b;(void)fv; }
void        carafe_def_on_sse_event(int32_t id, const char *e, const char *p, void *fv) { (void)id;(void)e;(void)p;(void)fv; }
void        carafe_def_on_sse_error(int32_t id, const char *e, void *fv) { (void)id;(void)e;(void)fv; }
void        carafe_def_on_timer(int32_t id, void *fv) { (void)id;(void)fv; }
void        carafe_def_on_clipboard(const char *t, void *fv) { (void)t;(void)fv; }
void        carafe_def_on_image_loaded(const char *u, double w, double h, void *fv) { (void)u;(void)w;(void)h;(void)fv; }

void        carafe_def_touch_cancel(void *fv) { (void)fv; }
void        carafe_def_pinch_touch(int32_t p, double x1, double y1, double x2, double y2, void *fv) { (void)p;(void)x1;(void)y1;(void)x2;(void)y2;(void)fv; }
void        carafe_def_pinch_zoom(int32_t p, double x, double y, double s, void *fv) { (void)p;(void)x;(void)y;(void)s;(void)fv; }
double      carafe_def_anim_step_ms(void *fv) { (void)fv; return 0.0; }
void        carafe_def_set_safe_area(double t, double r, double b, double l, void *fv) { (void)t;(void)r;(void)b;(void)l;(void)fv; }
void        carafe_def_set_keyboard_height(double h, void *fv) { (void)h;(void)fv; }
void        carafe_def_set_system_dark(uint8_t d, void *fv) { (void)d;(void)fv; }
void        carafe_def_set_window_chrome(int32_t k, int32_t fs, int32_t mx, double t, double l, double r, void *fv) { (void)k;(void)fs;(void)mx;(void)t;(void)l;(void)r;(void)fv; }
int32_t     carafe_def_window_hit_test(double x, double y, void *fv) { (void)x;(void)y;(void)fv; return 0; }
void        carafe_def_on_lifecycle(int32_t fg, void *fv) { (void)fg;(void)fv; }
void        carafe_def_on_status_bar_tap(void *fv) { (void)fv; }
uint8_t     carafe_def_on_image_request(const char *u, void *fv) { (void)u;(void)fv; return 0; }
void        carafe_def_on_file_picked(int32_t r, const char *n, const char *m, int32_t s, const char *b, const char *e, void *fv) { (void)r;(void)n;(void)m;(void)s;(void)b;(void)e;(void)fv; }
uint8_t     carafe_def_on_file_handle(const char *k, int32_t t, int32_t h, const char *n, const char *m, int32_t s, const char *e, void *fv) { (void)k;(void)t;(void)h;(void)n;(void)m;(void)s;(void)e;(void)fv; return 0; }
void        carafe_def_on_path_dialog(int32_t r, const char *p, int32_t l, const char *e, void *fv) { (void)r;(void)p;(void)l;(void)e;(void)fv; }
uint8_t     carafe_def_on_open_file_path(const char *p, void *fv) { (void)p;(void)fv; return 0; }
uint8_t     carafe_def_on_menu_action(int32_t id, void *fv) { (void)id;(void)fv; return 0; }
int32_t     carafe_def_file_paste_info(int32_t f, void *fv) { (void)f;(void)fv; return 0; }
void        carafe_def_on_file_pasted(int32_t nid, const char *n, const char *m, int32_t s, const char *b, const char *e, void *fv) { (void)nid;(void)n;(void)m;(void)s;(void)b;(void)e;(void)fv; }
void        carafe_def_on_sse_chunk(int32_t id, const char *c, void *fv) { (void)id;(void)c;(void)fv; }
int32_t     carafe_def_ime_info(int32_t f, void *fv) { (void)f;(void)fv; return -999999; }
const char *carafe_def_ime_text(void *fv) { (void)fv; return ""; }
void        carafe_def_ime_set_selection(int32_t a, int32_t c, void *fv) { (void)a;(void)c;(void)fv; }
double      carafe_def_ime_caret_rect(int32_t p, int32_t f, void *fv) { (void)p;(void)f;(void)fv; return -1.0; }
int32_t     carafe_def_ime_pos_at_point(double x, double y, void *fv) { (void)x;(void)y;(void)fv; return -1; }
int32_t     carafe_def_ime_move_vertical(int32_t p, int32_t l, void *fv) { (void)p;(void)l;(void)fv; return -1; }

} // extern "C"

#pragma comment(linker, "/alternatename:carafe_init=carafe_def_init")
#pragma comment(linker, "/alternatename:carafe_step_frame=carafe_def_step_frame")
#pragma comment(linker, "/alternatename:carafe_pointer_move=carafe_def_pointer_move")
#pragma comment(linker, "/alternatename:carafe_pointer_drag=carafe_def_pointer_drag")
#pragma comment(linker, "/alternatename:carafe_pointer_down=carafe_def_pointer_down")
#pragma comment(linker, "/alternatename:carafe_pointer_up=carafe_def_pointer_up")
#pragma comment(linker, "/alternatename:carafe_touch_start=carafe_def_touch_start")
#pragma comment(linker, "/alternatename:carafe_touch_move=carafe_def_touch_move")
#pragma comment(linker, "/alternatename:carafe_touch_end=carafe_def_touch_end")
#pragma comment(linker, "/alternatename:carafe_scroll_wheel=carafe_def_scroll_wheel")
#pragma comment(linker, "/alternatename:carafe_key_down=carafe_def_key_down")
#pragma comment(linker, "/alternatename:carafe_text_input=carafe_def_text_input")
#pragma comment(linker, "/alternatename:carafe_ime_preedit=carafe_def_ime_preedit")
#pragma comment(linker, "/alternatename:carafe_ime_commit=carafe_def_ime_commit")
#pragma comment(linker, "/alternatename:carafe_blur=carafe_def_blur")
#pragma comment(linker, "/alternatename:carafe_on_http_response=carafe_def_on_http_response")
#pragma comment(linker, "/alternatename:carafe_on_sse_event=carafe_def_on_sse_event")
#pragma comment(linker, "/alternatename:carafe_on_sse_error=carafe_def_on_sse_error")
#pragma comment(linker, "/alternatename:carafe_on_timer=carafe_def_on_timer")
#pragma comment(linker, "/alternatename:carafe_on_clipboard=carafe_def_on_clipboard")
#pragma comment(linker, "/alternatename:carafe_on_image_loaded=carafe_def_on_image_loaded")
#pragma comment(linker, "/alternatename:carafe_touch_cancel=carafe_def_touch_cancel")
#pragma comment(linker, "/alternatename:carafe_pinch_touch=carafe_def_pinch_touch")
#pragma comment(linker, "/alternatename:carafe_pinch_zoom=carafe_def_pinch_zoom")
#pragma comment(linker, "/alternatename:carafe_anim_step_ms=carafe_def_anim_step_ms")
#pragma comment(linker, "/alternatename:carafe_set_safe_area=carafe_def_set_safe_area")
#pragma comment(linker, "/alternatename:carafe_set_keyboard_height=carafe_def_set_keyboard_height")
#pragma comment(linker, "/alternatename:carafe_set_system_dark=carafe_def_set_system_dark")
#pragma comment(linker, "/alternatename:carafe_set_window_chrome=carafe_def_set_window_chrome")
#pragma comment(linker, "/alternatename:carafe_window_hit_test=carafe_def_window_hit_test")
#pragma comment(linker, "/alternatename:carafe_on_lifecycle=carafe_def_on_lifecycle")
#pragma comment(linker, "/alternatename:carafe_on_status_bar_tap=carafe_def_on_status_bar_tap")
#pragma comment(linker, "/alternatename:carafe_on_image_request=carafe_def_on_image_request")
#pragma comment(linker, "/alternatename:carafe_on_file_picked=carafe_def_on_file_picked")
#pragma comment(linker, "/alternatename:carafe_on_file_handle=carafe_def_on_file_handle")
#pragma comment(linker, "/alternatename:carafe_on_path_dialog=carafe_def_on_path_dialog")
#pragma comment(linker, "/alternatename:carafe_on_open_file_path=carafe_def_on_open_file_path")
#pragma comment(linker, "/alternatename:carafe_on_menu_action=carafe_def_on_menu_action")
#pragma comment(linker, "/alternatename:carafe_file_paste_info=carafe_def_file_paste_info")
#pragma comment(linker, "/alternatename:carafe_on_file_pasted=carafe_def_on_file_pasted")
#pragma comment(linker, "/alternatename:carafe_on_sse_chunk=carafe_def_on_sse_chunk")
#pragma comment(linker, "/alternatename:carafe_ime_info=carafe_def_ime_info")
#pragma comment(linker, "/alternatename:carafe_ime_text=carafe_def_ime_text")
#pragma comment(linker, "/alternatename:carafe_ime_set_selection=carafe_def_ime_set_selection")
#pragma comment(linker, "/alternatename:carafe_ime_caret_rect=carafe_def_ime_caret_rect")
#pragma comment(linker, "/alternatename:carafe_ime_pos_at_point=carafe_def_ime_pos_at_point")
#pragma comment(linker, "/alternatename:carafe_ime_move_vertical=carafe_def_ime_move_vertical")

// ============================================================================
// UTF-8 / UTF-16 & Base64 Utilities
// ============================================================================

static wchar_t *win_utf8_to_wide(const char *s, int len, int *outLen) {
    if (!s) { if (outLen) *outLen = 0; return NULL; }
    int slen = (len < 0) ? (int)strlen(s) : len;
    int need = MultiByteToWideChar(CP_UTF8, 0, s, slen, NULL, 0);
    wchar_t *w = (wchar_t *)malloc((size_t)(need + 1) * sizeof(wchar_t));
    if (!w) { if (outLen) *outLen = 0; return NULL; }
    if (need > 0) MultiByteToWideChar(CP_UTF8, 0, s, slen, w, need);
    w[need] = 0;
    if (outLen) *outLen = need;
    return w;
}

static char *win_wide_to_utf8(const wchar_t *w, int wlen, int *outLen) {
    if (!w) { if (outLen) *outLen = 0; return NULL; }
    int n = (wlen < 0) ? (int)wcslen(w) : wlen;
    int need = WideCharToMultiByte(CP_UTF8, 0, w, n, NULL, 0, NULL, NULL);
    char *s = (char *)malloc((size_t)(need + 1));
    if (!s) { if (outLen) *outLen = 0; return NULL; }
    if (need > 0) WideCharToMultiByte(CP_UTF8, 0, w, n, s, need, NULL, NULL);
    s[need] = '\0';
    if (outLen) *outLen = need;
    return s;
}

static char *win_strdup(const char *s) {
    if (!s) s = "";
    size_t n = strlen(s);
    char *p = (char *)malloc(n + 1);
    if (p) memcpy(p, s, n + 1);
    return p;
}

static uint8_t *win_base64_decode(const char *s, size_t *outLen) {
    if (!s) { if (outLen) *outLen = 0; return NULL; }
    size_t slen = strlen(s);
    uint8_t *out = (uint8_t *)malloc((slen * 3) / 4 + 4);
    if (!out) { if (outLen) *outLen = 0; return NULL; }
    static const int8_t T[256] = {
        -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
        -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,62,-1,-1,-1,63,52,53,54,55,56,57,58,59,60,61,-1,-1,-1,-2,-1,-1,
        -1, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,-1,-1,-1,-1,-1,
        -1,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40,41,42,43,44,45,46,47,48,49,50,51,-1,-1,-1,-1,-1,
        -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
        -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
        -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
        -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1
    };
    uint32_t val = 0; int bits = -8; size_t j = 0;
    for (size_t i = 0; i < slen; i++) {
        int8_t d = T[(uint8_t)s[i]];
        if (d == -2) break;
        if (d < 0) continue;
        val = (val << 6) | (uint32_t)d;
        bits += 6;
        if (bits >= 0) {
            out[j++] = (uint8_t)((val >> bits) & 0xFF);
            bits -= 8;
        }
    }
    if (outLen) *outLen = j;
    return out;
}

static uint8_t *win_decode_data_url(const char *url, size_t *outLen) {
    if (!url || strncmp(url, "data:", 5) != 0) return NULL;
    const char *comma = strchr(url, ',');
    if (!comma) return NULL;
    int isB64 = 0;
    for (const char *p = url + 5; p + 7 <= comma; p++) {
        if (strncmp(p, ";base64", 7) == 0) { isB64 = 1; break; }
    }
    const char *payload = comma + 1;
    if (isB64) return win_base64_decode(payload, outLen);
    // Percent-decoded UTF-8 (common for inline `data:image/svg+xml,...`)
    size_t n = strlen(payload);
    uint8_t *out = (uint8_t *)malloc(n + 1);
    if (!out) return NULL;
    size_t j = 0;
    for (size_t i = 0; i < n; i++) {
        if (payload[i] == '%' && i + 2 < n && isxdigit((unsigned char)payload[i + 1]) && isxdigit((unsigned char)payload[i + 2])) {
            char hx[3] = { payload[i + 1], payload[i + 2], 0 };
            out[j++] = (uint8_t)strtoul(hx, NULL, 16);
            i += 2;
        } else {
            out[j++] = (uint8_t)payload[i];
        }
    }
    out[j] = 0;
    if (outLen) *outLen = j;
    return out;
}

// ============================================================================
// Global Platform State & Main-Thread Async Callback Queue
// ============================================================================

static HWND      g_hwnd = NULL;
static HCURSOR   g_cur_cursor = NULL;
static float     g_ime_x = 0, g_ime_y = 0, g_ime_w = 0, g_ime_h = 0;
static int       g_ime_active = 0;
static int       g_needs_redraw = 0;
static int       g_presented_scroll = 0;
static float     g_cur_w = 1040.0f, g_cur_h = 720.0f, g_cur_dpr = 1.0f;
static wchar_t   g_high_surrogate = 0;
static int       g_file_drop_max = 0;

static IDWriteFactory       *g_dwrite = NULL;
static IDWriteFontCollection *g_sys_fonts = NULL;
static ID2D1Factory         *g_d2d = NULL;
static IWICImagingFactory   *g_wic = NULL;

enum AsyncMsgKind {
    ASYNC_HTTP_RESP = 1,
    ASYNC_SSE_CHUNK = 2,
    ASYNC_SSE_ERR   = 3,
    ASYNC_IMG_DATA  = 4,
    ASYNC_IMG_FAIL  = 5,
    ASYNC_FILE_PICK = 6,
    ASYNC_PATH_DIALOG = 7,
};

typedef struct AsyncMsg {
    int kind;
    int32_t id;
    int32_t status;
    int32_t extra;
    char *s1;
    char *s2;
    char *s3;
    uint8_t *bytes;
    size_t byteLen;
    struct AsyncMsg *next;
} AsyncMsg;

static SRWLOCK   g_async_mu = SRWLOCK_INIT;
static AsyncMsg *g_async_head = NULL;
static AsyncMsg *g_async_tail = NULL;

static void win_schedule_redraw(void) {
    g_needs_redraw = 1;
    if (g_hwnd) PostMessageW(g_hwnd, WM_APP_REDRAW, 0, 0);
}

static void win_post_async(AsyncMsg *m) {
    m->next = NULL;
    AcquireSRWLockExclusive(&g_async_mu);
    if (g_async_tail) g_async_tail->next = m;
    else g_async_head = m;
    g_async_tail = m;
    ReleaseSRWLockExclusive(&g_async_mu);
    if (g_hwnd) PostMessageW(g_hwnd, WM_APP_ASYNC, 0, 0);
}

static void win_ensure_dwrite_d2d_wic(void) {
    if (!g_dwrite) {
        DWriteCreateFactory(DWRITE_FACTORY_TYPE_SHARED, __uuidof(IDWriteFactory), (IUnknown **)&g_dwrite);
        if (g_dwrite) g_dwrite->GetSystemFontCollection(&g_sys_fonts, FALSE);
    }
    if (!g_d2d) {
        D2D1CreateFactory(D2D1_FACTORY_TYPE_SINGLE_THREADED, &g_d2d);
    }
    if (!g_wic) {
        CoCreateInstance(CLSID_WICImagingFactory, NULL, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&g_wic));
    }
}

// ============================================================================
// DirectWrite Font Slot Resolution & Measurement Cache
// ============================================================================

typedef struct {
    char    familyName[512];
    float   scale;
    int32_t weightOffset;
    int32_t boldWeight;
} CarafeFontSlotCfg;

static CarafeFontSlotCfg g_font_slots[8] = {
    { "", 1.0f, 0, 0 }, { "", 1.0f, 0, 0 }, { "", 1.0f, 0, 0 }, { "", 1.0f, 0, 0 },
    { "", 1.0f, 0, 0 }, { "", 1.0f, 0, 0 }, { "", 1.0f, 0, 0 }, { "", 1.0f, 0, 0 },
};

static inline int32_t carafe_font_slot(int32_t fid) {
    return (fid & 3) | ((fid & 16) >> 2);
}

static CarafeFontSlotCfg carafe_effective_font_slot(int32_t slotIdx) {
    CarafeFontSlotCfg s = g_font_slots[slotIdx & 7];
    if (s.familyName[0] != '\0') return s;
    const CarafeFontSlotCfg *fb = NULL;
    if (slotIdx == 6) {
        if (g_font_slots[4].familyName[0] != '\0') fb = &g_font_slots[4];
        else if (g_font_slots[2].familyName[0] != '\0') fb = &g_font_slots[2];
        else if (g_font_slots[0].familyName[0] != '\0') fb = &g_font_slots[0];
    } else if (slotIdx == 4 || slotIdx == 2) {
        if (g_font_slots[0].familyName[0] != '\0') fb = &g_font_slots[0];
    } else if (slotIdx == 7) {
        if (g_font_slots[3].familyName[0] != '\0') fb = &g_font_slots[3];
    }
    if (fb) {
        CarafeFontSlotCfg m = *fb;
        if (s.scale != 1.0f || s.weightOffset != 0 || s.boldWeight != 0) {
            m.scale = s.scale; m.weightOffset = s.weightOffset; m.boldWeight = s.boldWeight;
        }
        return m;
    }
    return s;
}

typedef struct {
    uint64_t key;
    IDWriteTextFormat *fmt;
    float ascent;
    float descent;
    float capHeight;
    float effSize;
} WinFontFmtEntry;

#define WIN_FMT_CACHE_CAP 128
static WinFontFmtEntry g_fmt_cache[WIN_FMT_CACHE_CAP];
static int g_fmt_count = 0;

static void win_resolve_family_name(int32_t fid, const char *csv, wchar_t *outName, size_t outCap) {
    int32_t slotIdx = carafe_font_slot(fid);
    const wchar_t *defName = L"Segoe UI";
    if (slotIdx == 1) defName = L"Cascadia Mono";
    else if (slotIdx == 3 || slotIdx == 7) defName = L"Georgia";

    if (csv && csv[0] != '\0' && g_sys_fonts) {
        const char *p = csv;
        while (*p) {
            while (*p == ' ' || *p == '\t' || *p == ',') p++;
            if (!*p) break;
            const char *start = p;
            while (*p && *p != ',') p++;
            const char *end = p;
            while (end > start && (end[-1] == ' ' || end[-1] == '\t')) end--;
            if (end > start && (*start == '"' || *start == '\'')) start++;
            if (end > start && (end[-1] == '"' || end[-1] == '\'')) end--;
            if (end <= start) continue;
            char cand[128];
            size_t clen = (size_t)(end - start);
            if (clen >= sizeof(cand)) clen = sizeof(cand) - 1;
            memcpy(cand, start, clen); cand[clen] = '\0';

            const wchar_t *mapped = NULL;
            if (_stricmp(cand, "ui-sans-serif") == 0 || _stricmp(cand, "system-ui") == 0 ||
                _stricmp(cand, "-apple-system") == 0 || _stricmp(cand, "sans-serif") == 0) mapped = L"Segoe UI";
            else if (_stricmp(cand, "ui-serif") == 0 || _stricmp(cand, "serif") == 0) mapped = L"Georgia";
            else if (_stricmp(cand, "ui-monospace") == 0 || _stricmp(cand, "monospace") == 0) mapped = L"Cascadia Mono";

            wchar_t *wCand = mapped ? NULL : win_utf8_to_wide(cand, (int)clen, NULL);
            const wchar_t *probe = mapped ? mapped : wCand;
            if (probe) {
                UINT32 idx = 0; BOOL exists = FALSE;
                if (SUCCEEDED(g_sys_fonts->FindFamilyName(probe, &idx, &exists)) && exists) {
                    wcsncpy(outName, probe, outCap - 1);
                    outName[outCap - 1] = 0;
                    free(wCand);
                    return;
                }
            }
            free(wCand);
        }
    }
    // Check default monospace fallback Cascadia Mono -> Consolas
    if (wcscmp(defName, L"Cascadia Mono") == 0 && g_sys_fonts) {
        UINT32 idx = 0; BOOL exists = FALSE;
        if (FAILED(g_sys_fonts->FindFamilyName(defName, &idx, &exists)) || !exists) {
            defName = L"Consolas";
        }
    }
    wcsncpy(outName, defName, outCap - 1);
    outName[outCap - 1] = 0;
}

static WinFontFmtEntry *win_get_text_format(int32_t fid, float sizePx, int32_t weight) {
    win_ensure_dwrite_d2d_wic();
    if (!g_dwrite) return NULL;
    int32_t slotIdx = carafe_font_slot(fid);
    CarafeFontSlotCfg slot = carafe_effective_font_slot(slotIdx);
    float effSize = sizePx * slot.scale;
    if (effSize < 4.0f) effSize = 4.0f;
    int32_t effW = (weight >= 600 && slot.boldWeight > 0) ? slot.boldWeight : (weight + slot.weightOffset);
    if (effW < 100) effW = 100;
    if (effW > 900) effW = 900;
    int32_t wNorm = (effW >= 700) ? 700 : (effW >= 600) ? 600 : (effW >= 500) ? 500 : 400;
    int italic = ((fid & 4) != 0) ? 1 : 0;

    uint64_t key = ((uint64_t)(slotIdx & 7) << 40) | ((uint64_t)italic << 39) |
                   ((uint64_t)(wNorm & 1023) << 24) | (uint64_t)(uint32_t)lrintf(effSize * 10.0f);
    for (int i = 0; i < g_fmt_count; i++) {
        if (g_fmt_cache[i].key == key) return &g_fmt_cache[i];
    }
    if (g_fmt_count >= WIN_FMT_CACHE_CAP) {
        for (int i = 0; i < g_fmt_count; i++) { if (g_fmt_cache[i].fmt) g_fmt_cache[i].fmt->Release(); }
        g_fmt_count = 0;
    }

    wchar_t fam[128];
    win_resolve_family_name(fid, slot.familyName, fam, 128);
    DWRITE_FONT_WEIGHT dwW = (DWRITE_FONT_WEIGHT)wNorm;
    DWRITE_FONT_STYLE dwS = italic ? DWRITE_FONT_STYLE_ITALIC : DWRITE_FONT_STYLE_NORMAL;

    IDWriteTextFormat *fmt = NULL;
    if (FAILED(g_dwrite->CreateTextFormat(fam, NULL, dwW, dwS, DWRITE_FONT_STRETCH_NORMAL, effSize, L"", &fmt)) || !fmt) {
        if (FAILED(g_dwrite->CreateTextFormat(L"Segoe UI", NULL, dwW, dwS, DWRITE_FONT_STRETCH_NORMAL, effSize, L"", &fmt)) || !fmt)
            return NULL;
    }
    fmt->SetWordWrapping(DWRITE_WORD_WRAPPING_NO_WRAP);

    float asc = effSize * 0.8f, desc = effSize * 0.2f, capH = effSize * 0.72f;
    if (g_sys_fonts) {
        UINT32 idx = 0; BOOL exists = FALSE;
        if (SUCCEEDED(g_sys_fonts->FindFamilyName(fam, &idx, &exists)) && exists) {
            IDWriteFontFamily *ff = NULL;
            if (SUCCEEDED(g_sys_fonts->GetFontFamily(idx, &ff)) && ff) {
                IDWriteFont *f = NULL;
                if (SUCCEEDED(ff->GetFirstMatchingFont(dwW, DWRITE_FONT_STRETCH_NORMAL, dwS, &f)) && f) {
                    DWRITE_FONT_METRICS fm;
                    f->GetMetrics(&fm);
                    if (fm.designUnitsPerEm > 0) {
                        float sc = effSize / (float)fm.designUnitsPerEm;
                        asc = (float)fm.ascent * sc;
                        desc = (float)fm.descent * sc;
                        capH = (float)fm.capHeight * sc;
                    }
                    f->Release();
                }
                ff->Release();
            }
        }
    }

    WinFontFmtEntry *e = &g_fmt_cache[g_fmt_count++];
    e->key = key; e->fmt = fmt; e->ascent = asc; e->descent = desc; e->capHeight = capH; e->effSize = effSize;
    return e;
}

#define CARAFE_MT_SLOTS 4096
#define CARAFE_MT_MASK  (CARAFE_MT_SLOTS - 1)
#define CARAFE_MT_MAXB  96

typedef struct {
    uint64_t hash;
    uint32_t styleKey;
    uint16_t len;
    float    width;
    char     text[CARAFE_MT_MAXB];
} WinMeasureSlot;

static WinMeasureSlot g_mt_tbl[CARAFE_MT_SLOTS];

static inline uint64_t win_mt_hash(uint32_t sk, const char *s, size_t n) {
    uint64_t h = 14695981039346656037ULL ^ (uint64_t)sk;
    for (size_t i = 0; i < n; i++) { h ^= (uint8_t)s[i]; h *= 1099511628211ULL; }
    return h ? h : 1ULL;
}

extern "C" float carafe_host_measure_text(const char *text, int32_t fontFamilyId, float sizePx, int32_t weight) {
    if (!text || text[0] == '\0') return 0.0f;
    size_t len = strlen(text);
    int32_t wNorm = (weight >= 700) ? 700 : (weight >= 600) ? 600 : (weight >= 500) ? 500 : 400;
    uint32_t sk = ((uint32_t)(fontFamilyId & 31) << 21) | ((uint32_t)(wNorm & 1023) << 11) | ((uint32_t)lrintf(sizePx * 10.0f) & 2047u);
    uint64_t h = 0;
    if (len <= CARAFE_MT_MAXB) {
        h = win_mt_hash(sk, text, len);
        WinMeasureSlot *sl = &g_mt_tbl[h & CARAFE_MT_MASK];
        if (sl->hash == h && sl->styleKey == sk && sl->len == (uint16_t)len && memcmp(sl->text, text, len) == 0) {
            return sl->width;
        }
    }

    WinFontFmtEntry *fe = win_get_text_format(fontFamilyId, sizePx, weight);
    if (!fe || !fe->fmt) return 0.0f;
    int wlen = 0;
    wchar_t *ws = win_utf8_to_wide(text, (int)len, &wlen);
    if (!ws || wlen == 0) { free(ws); return 0.0f; }

    IDWriteTextLayout *layout = NULL;
    float width = 0.0f;
    if (SUCCEEDED(g_dwrite->CreateTextLayout(ws, (UINT32)wlen, fe->fmt, 1000000.0f, 1000000.0f, &layout)) && layout) {
        DWRITE_TEXT_METRICS m;
        if (SUCCEEDED(layout->GetMetrics(&m))) {
            width = m.widthIncludingTrailingWhitespace;
        }
        layout->Release();
    }
    free(ws);

    if (len <= CARAFE_MT_MAXB) {
        WinMeasureSlot *sl = &g_mt_tbl[h & CARAFE_MT_MASK];
        sl->hash = h; sl->styleKey = sk; sl->len = (uint16_t)len; sl->width = width;
        memcpy(sl->text, text, len);
    }
    return width;
}

// ============================================================================
// Captured Frame Command Buffers (1-Shot Snapshot from Sidra)
// ============================================================================

static int32_t  *g_ops = NULL;
static int32_t   g_op_count = 0, g_op_cap = 0;
static float    *g_f32s = NULL;
static int32_t   g_f32_count = 0, g_f32_cap = 0;
static int32_t  *g_i32s = NULL;
static int32_t   g_i32_count = 0, g_i32_cap = 0;
static char    **g_strs = NULL;
static int32_t   g_str_count = 0, g_str_cap = 0;
static uint32_t  g_bg_color = 0xF6F6F4FFu;
static uint64_t  g_frame_seq = 0;

static void win_free_strs(char **arr, int32_t n) {
    if (!arr) return;
    for (int32_t i = 0; i < n; i++) free(arr[i]);
    free(arr);
}

// ============================================================================
// D3D11 Renderer + 3-Page Glyph/Icon Atlas + Retained Multi-Layer Compositor
// ============================================================================

#define ATLAS_SIZE         4096
#define CARAFE_ATLAS_PAGES 3
#define CARAFE_GLYPH_SLOTS 16384
#define CARAFE_GLYPH_MASK  (CARAFE_GLYPH_SLOTS - 1)
#define CARAFE_MAX_FONTS   256
#define CARAFE_MAX_ICONS   1024
#define CARAFE_MAX_IMAGES  256
#define CARAFE_MAX_LAYERS  256

#define CARAFE_MAX_ELASTIC_BANDS 64
#define CARAFE_ELASTIC_GROUPS    16

typedef struct {
    float   viewport[2];
    float   dpr;
    float   textGamma;
    float   scrollClip[4];
    float   scrollShift[2];
    float   bgLum;
    float   scrollChild;
    float   layerXf[4];
    float   layerClip[4];
    int32_t elasticCount;
    float   elasticTailDy;
    float   _elasticPad[2];
    float   elasticCuts[CARAFE_ELASTIC_GROUPS][4];
    float   elasticDys[CARAFE_ELASTIC_GROUPS][4];
} UniformsCPU;

static_assert(sizeof(UniformsCPU) == 608, "UniformsCPU must match HLSL Uniforms (608 bytes)");

typedef struct {
    int     active;
    int32_t count;
    float   tailDy;
    float   bands[CARAFE_MAX_ELASTIC_BANDS * 2];
} WinElasticState;

static inline float win_sample_elastic_dy(const WinElasticState *el, float cy) {
    if (!el || !el->active) return 0.0f;
    for (int32_t i = 0; i < el->count; i++) {
        if (cy < el->bands[i * 2]) return el->bands[i * 2 + 1];
    }
    return el->tailDy;
}

static inline void win_pack_elastic_uniforms(UniformsCPU *uni, const WinElasticState *el) {
    if (!el || !el->active) {
        uni->elasticCount = -1;
        uni->elasticTailDy = 0.0f;
        return;
    }
    int32_t n = el->count;
    if (n < 0) n = 0;
    if (n > CARAFE_MAX_ELASTIC_BANDS) n = CARAFE_MAX_ELASTIC_BANDS;
    uni->elasticCount = n;
    uni->elasticTailDy = el->tailDy;
    memset(uni->elasticCuts, 0, sizeof(uni->elasticCuts));
    memset(uni->elasticDys, 0, sizeof(uni->elasticDys));
    for (int32_t i = 0; i < n; i++) {
        int32_t g = i >> 2, c = i & 3;
        uni->elasticCuts[g][c] = el->bands[i * 2];
        uni->elasticDys[g][c] = el->bands[i * 2 + 1];
    }
}

typedef struct {
    float bounds[4];
    float fill[4];
    float borderColor[4];
    float borders[4];
    float extra[4];
    float clip[4];
} UberInstCPU;

static_assert(sizeof(UberInstCPU) == 96, "UberInstCPU must match HLSL UberInstance (96 bytes)");

typedef struct {
    int32_t start, count, imgIdx;
    float minY, maxY;
    float minClipX, minClipY, maxClipR, maxClipB;
    float ocX, ocY, ocW, ocH;
    int hasThumb;
} UberBatchCPU;

typedef struct {
    uint64_t key;
    float u0, v0, u1, v1;
    int16_t minXPx, maxYPx, pxW, pxH;
    uint8_t page, tinted, empty, _pad;
} WinGlyphSlot;

typedef struct {
    IDWriteFontFace *face;
    float emSize;
    float dpr;
} WinFontFaceEntry;

typedef struct {
    uint64_t hash;
    char *key;
    float u0, v0, u1, v1;
    float logicalW, logicalH;
    int padLPx, page;
} WinIconEntry;

typedef struct {
    char *url;
    ID3D11Texture2D *tex;
    ID3D11ShaderResourceView *srv;
    float width, height;
    int loading;
} WinImgEntry;

typedef struct {
    int32_t layerId, flags;
    float bx, by, bw, bh;
    float tx, ty, sc, op;
    float cx, cy, cw, ch;
    float scX, scY, scW, scH, shX, shY;
} WinFrameLayer;

typedef struct {
    int used;
    int32_t layerId, contentGen, atlasGen, count, batchCount, batchCap;
    uint64_t lastFrame;
    ID3D11Buffer *instBuf;
    ID3D11ShaderResourceView *instSrv;
    size_t instBufCap;
    UberBatchCPU *batches;
    ID3D11ShaderResourceView **imgSrvs;
    int32_t imgSrvCount, imgSrvCap;
    int32_t *rawOps, rawOpCount;
    float *rawF32s; int32_t rawF32Count;
    int32_t *rawI32s, rawI32Count;
    char **rawStrs; int32_t rawStrCount;
    float curOc[4];
} WinLayerEntry;

struct CarafeD3D11Renderer {
    ID3D11Device            *dev;
    ID3D11DeviceContext     *ctx;
    IDXGISwapChain1         *swapChain;
    ID3D11RenderTargetView  *rtv;
    ID3D11VertexShader      *vs;
    ID3D11PixelShader       *ps;
    ID3D11BlendState        *blend;
    ID3D11RasterizerState   *raster;
    ID3D11SamplerState      *sampler;
    ID3D11Buffer            *cbuf;

    ID3D11Texture2D          *atlasTex[CARAFE_ATLAS_PAGES];
    ID3D11ShaderResourceView *atlasSrv[CARAFE_ATLAS_PAGES];
    ID3D11Texture2D          *dummyTex;
    ID3D11ShaderResourceView *dummySrv;

    int activePage, shelfX, shelfY, shelfH;
    int pageUsed[CARAFE_ATLAS_PAGES];
    int32_t atlasGen, atlasEvictionGen;
    WinGlyphSlot *glyphTables[CARAFE_ATLAS_PAGES];
    int32_t glyphCounts[CARAFE_ATLAS_PAGES];
    WinFontFaceEntry fonts[CARAFE_MAX_FONTS];
    int32_t fontCount;
    WinIconEntry icons[CARAFE_MAX_ICONS];
    int32_t iconCount;
    WinImgEntry images[CARAFE_MAX_IMAGES];
    int32_t imageCount;

    WinLayerEntry layers[CARAFE_MAX_LAYERS];
    WinFrameLayer *frameLayers;
    int32_t frameLayerCount, frameLayerCap;
    uint64_t frameCounter;

    float cachedDpr, lastW, lastH, lastDpr, viewW, viewH, viewDpr;
    uint32_t lastBgColor;
    uint64_t uploadedFrameSeq;
    struct { int active, overlay; float x, y, w, h, dy, thumb; WinElasticState elastic; } replay;

    UberInstCPU *instScratch;
    int32_t instScratchCap;
    uint8_t *glyphScratch;
    size_t glyphScratchCap;
    uint32_t scW, scH;
};

static CarafeD3D11Renderer *g_renderer = NULL;

static inline float carafe_atlas_page_mode(int page) {
    return (page == 0) ? 1.0f : (page == 1) ? 2.0f : 5.0f;
}

static void win_push_uber(
    UberInstCPU **instBuf, int32_t *instCount, int32_t *instCap,
    UberBatchCPU **batches, int32_t *batchCount, int32_t *batchCap,
    int32_t *curBatchImgIdx, const UberInstCPU *inst, int32_t imgIdx,
    const float oc[4]
) {
    if (*instCount >= *instCap) {
        *instCap = (*instCap > 0) ? (*instCap * 2) : 512;
        *instBuf = (UberInstCPU *)realloc(*instBuf, (size_t)(*instCap) * sizeof(UberInstCPU));
    }
    float iy = inst->bounds[1], ih = inst->bounds[3], mode = inst->extra[1];
    float cx = inst->clip[0], cy = inst->clip[1], cr = cx + inst->clip[2], cb = cy + inst->clip[3];
    float ocX = oc ? oc[0] : 0.0f, ocY = oc ? oc[1] : 0.0f, ocW = oc ? oc[2] : 0.0f, ocH = oc ? oc[3] : 0.0f;
    int isThumb = (mode < -0.5f && mode > -1.5f);
    UberBatchCPU *prev = (*batchCount > 0) ? &(*batches)[*batchCount - 1] : NULL;
    int ocChanged = prev && (prev->ocX != ocX || prev->ocY != ocY || prev->ocW != ocW || prev->ocH != ocH);
    if (!prev || ocChanged || (imgIdx >= 0 && *curBatchImgIdx >= 0 && imgIdx != *curBatchImgIdx)) {
        if (*batchCount >= *batchCap) {
            *batchCap = (*batchCap > 0) ? (*batchCap * 2) : 32;
            *batches = (UberBatchCPU *)realloc(*batches, (size_t)(*batchCap) * sizeof(UberBatchCPU));
        }
        UberBatchCPU *nb = &(*batches)[*batchCount];
        nb->start = *instCount; nb->count = 1; nb->imgIdx = imgIdx;
        nb->minY = iy; nb->maxY = iy + ih;
        nb->minClipX = cx; nb->minClipY = cy; nb->maxClipR = cr; nb->maxClipB = cb;
        nb->ocX = ocX; nb->ocY = ocY; nb->ocW = ocW; nb->ocH = ocH;
        nb->hasThumb = isThumb;
        (*batchCount)++;
        *curBatchImgIdx = imgIdx;
    } else {
        UberBatchCPU *cb_ = prev;
        if (imgIdx >= 0 && *curBatchImgIdx < 0) { cb_->imgIdx = imgIdx; *curBatchImgIdx = imgIdx; }
        if (iy < cb_->minY) cb_->minY = iy;
        if (iy + ih > cb_->maxY) cb_->maxY = iy + ih;
        if (cx < cb_->minClipX) cb_->minClipX = cx;
        if (cy < cb_->minClipY) cb_->minClipY = cy;
        if (cr > cb_->maxClipR) cb_->maxClipR = cr;
        if (cb > cb_->maxClipB) cb_->maxClipB = cb;
        if (isThumb) cb_->hasThumb = 1;
        cb_->count++;
    }
    (*instBuf)[(*instCount)++] = *inst;
}

static int win_create_atlas_page(CarafeD3D11Renderer *r, int page) {
    D3D11_TEXTURE2D_DESC td = {};
    td.Width = ATLAS_SIZE; td.Height = ATLAS_SIZE; td.MipLevels = 1; td.ArraySize = 1;
    td.Format = DXGI_FORMAT_B8G8R8A8_UNORM;
    td.SampleDesc.Count = 1;
    td.Usage = D3D11_USAGE_DEFAULT;
    td.BindFlags = D3D11_BIND_SHADER_RESOURCE;
    if (FAILED(r->dev->CreateTexture2D(&td, NULL, &r->atlasTex[page])) || !r->atlasTex[page]) return 0;
    if (FAILED(r->dev->CreateShaderResourceView(r->atlasTex[page], NULL, &r->atlasSrv[page])) || !r->atlasSrv[page]) return 0;
    return 1;
}

static void win_invalidate_all_layers(CarafeD3D11Renderer *r) {
    if (!r) return;
    for (int i = 0; i < CARAFE_MAX_LAYERS; i++) {
        if (r->layers[i].used) { r->layers[i].contentGen = -1; r->layers[i].atlasGen = -1; }
    }
}

static void win_reset_atlas(CarafeD3D11Renderer *r, float dpr) {
    for (int p = 0; p < CARAFE_ATLAS_PAGES; p++) {
        r->pageUsed[p] = 0;
        if (r->glyphTables[p]) memset(r->glyphTables[p], 0, sizeof(WinGlyphSlot) * CARAFE_GLYPH_SLOTS);
        r->glyphCounts[p] = 0;
    }
    for (int i = 0; i < r->iconCount; i++) free(r->icons[i].key);
    r->iconCount = 0;
    r->activePage = 0; r->shelfX = 2; r->shelfY = 2; r->shelfH = 0; r->cachedDpr = dpr;
    r->atlasGen++; r->atlasEvictionGen++;
    win_invalidate_all_layers(r);
}

static void win_rotate_atlas_page(CarafeD3D11Renderer *r) {
    int next = (r->activePage + 1) % CARAFE_ATLAS_PAGES;
    int evicted = 0;
    if (!r->atlasTex[next]) {
        win_create_atlas_page(r, next);
    } else if (r->pageUsed[next]) {
        evicted = 1;
    }
    r->activePage = next; r->pageUsed[next] = 0;
    r->shelfX = 2; r->shelfY = 2; r->shelfH = 0; r->atlasGen++;
    if (evicted) r->atlasEvictionGen++;
    if (!r->glyphTables[next]) {
        r->glyphTables[next] = (WinGlyphSlot *)calloc(CARAFE_GLYPH_SLOTS, sizeof(WinGlyphSlot));
    } else {
        memset(r->glyphTables[next], 0, sizeof(WinGlyphSlot) * CARAFE_GLYPH_SLOTS);
    }
    r->glyphCounts[next] = 0;
    // Purge icons on evicted page
    int dst = 0;
    for (int i = 0; i < r->iconCount; i++) {
        if (r->icons[i].page == next) free(r->icons[i].key);
        else r->icons[dst++] = r->icons[i];
    }
    r->iconCount = dst;
}

static void win_upload_atlas_rect(CarafeD3D11Renderer *r, int page, int x, int y, int w, int h, const uint8_t *bgra, UINT rowPitch) {
    D3D11_BOX box = { (UINT)x, (UINT)y, 0, (UINT)(x + w), (UINT)(y + h), 1 };
    r->ctx->UpdateSubresource(r->atlasTex[page], 0, &box, bgra, rowPitch, 0);
    r->pageUsed[page] = 1;
}

static uint32_t win_font_face_id(CarafeD3D11Renderer *r, IDWriteFontFace *face, float emSize, float dpr) {
    for (int32_t i = 0; i < r->fontCount; i++) {
        if (r->fonts[i].face == face && fabsf(r->fonts[i].emSize - emSize) < 0.01f && fabsf(r->fonts[i].dpr - dpr) < 0.01f) {
            return (uint32_t)(i + 1);
        }
    }
    if (r->fontCount >= CARAFE_MAX_FONTS) {
        for (int32_t i = 0; i < r->fontCount; i++) { if (r->fonts[i].face) r->fonts[i].face->Release(); }
        r->fontCount = 0;
        win_reset_atlas(r, dpr);
    }
    int32_t idx = r->fontCount++;
    face->AddRef();
    r->fonts[idx].face = face;
    r->fonts[idx].emSize = emSize;
    r->fonts[idx].dpr = dpr;
    return (uint32_t)(idx + 1);
}

static const WinGlyphSlot *win_glyph_slot(
    CarafeD3D11Renderer *r, IDWriteFontFace *face, uint32_t fontId,
    uint16_t glyphIdx, float emSize, float dpr
) {
    if (fabsf(dpr - r->cachedDpr) > 0.01f) win_reset_atlas(r, dpr);
    uint64_t key = ((uint64_t)fontId << 16) | (uint64_t)glyphIdx;
    uint32_t startIdx = (uint32_t)((key * 11400714819323198485ULL) >> 48) & CARAFE_GLYPH_MASK;
    for (int p = 0; p < CARAFE_ATLAS_PAGES; p++) {
        int pg = (r->activePage + p) % CARAFE_ATLAS_PAGES;
        WinGlyphSlot *tbl = r->glyphTables[pg];
        if (!tbl) continue;
        for (uint32_t probe = 0; probe < CARAFE_GLYPH_SLOTS; probe++) {
            WinGlyphSlot *sl = &tbl[(startIdx + probe) & CARAFE_GLYPH_MASK];
            if (sl->key == 0) break;
            if (sl->key == key) return sl;
        }
    }

    DWRITE_FONT_METRICS fm;
    face->GetMetrics(&fm);
    DWRITE_GLYPH_METRICS gm;
    if (FAILED(face->GetDesignGlyphMetrics(&glyphIdx, 1, &gm, FALSE)) || fm.designUnitsPerEm == 0) return NULL;
    float sc = (emSize * dpr) / (float)fm.designUnitsPerEm;
    float inkW = (float)((int32_t)gm.advanceWidth - gm.leftSideBearing - gm.rightSideBearing) * sc;
    float inkH = (float)((int32_t)gm.advanceHeight - gm.topSideBearing - gm.bottomSideBearing) * sc;

    if (inkW <= 0.05f || inkH <= 0.05f) {
        if (!r->glyphTables[r->activePage] || r->glyphCounts[r->activePage] >= 12000) win_rotate_atlas_page(r);
        WinGlyphSlot *tbl = r->glyphTables[r->activePage];
        if (!tbl) return NULL;
        for (uint32_t probe = 0; probe < CARAFE_GLYPH_SLOTS; probe++) {
            WinGlyphSlot *sl = &tbl[(startIdx + probe) & CARAFE_GLYPH_MASK];
            if (sl->key == 0 || sl->key == key) {
                if (sl->key == 0) r->glyphCounts[r->activePage]++;
                memset(sl, 0, sizeof(*sl));
                sl->key = key; sl->empty = 1; sl->page = (uint8_t)r->activePage;
                return sl;
            }
        }
        return NULL;
    }

    int padPx = (int)fmaxf(2.0f, ceilf(1.5f * dpr));
    float leftPx = (float)gm.leftSideBearing * sc;
    float topPx = (float)(gm.verticalOriginY - gm.topSideBearing) * sc;
    int minXPx = (int)floorf(leftPx) - padPx;
    int maxXPx = (int)ceilf(leftPx + inkW) + padPx;
    int maxYPx = (int)ceilf(topPx) + padPx;
    int minYPx = (int)floorf(topPx - inkH) - padPx;
    int pxW = maxXPx - minXPx;
    int pxH = maxYPx - minYPx;
    if (pxW <= 0 || pxH <= 0 || pxW > ATLAS_SIZE - 4 || pxH > ATLAS_SIZE - 4) return NULL;

    if (!r->glyphTables[r->activePage] || r->glyphCounts[r->activePage] >= 12000) win_rotate_atlas_page(r);
    if (r->shelfX + pxW + 2 >= ATLAS_SIZE) { r->shelfX = 2; r->shelfY += r->shelfH + 2; r->shelfH = 0; }
    if (r->shelfY + pxH + 2 >= ATLAS_SIZE) win_rotate_atlas_page(r);

    int padW = pxW + 2, padH = pxH + 2;
    size_t bpr = (size_t)padW * 4u, need = (size_t)padH * bpr;
    if (need > r->glyphScratchCap) {
        size_t nc = need < 65536u ? 65536u : need;
        uint8_t *nb = (uint8_t *)realloc(r->glyphScratch, nc);
        if (nb) { r->glyphScratch = nb; r->glyphScratchCap = nc; }
    }
    uint8_t *buf = (r->glyphScratch && r->glyphScratchCap >= need) ? r->glyphScratch : (uint8_t *)malloc(need);
    if (!buf) return NULL;
    memset(buf, 0, need);

    int isColor = 0;
    if (g_wic && g_d2d) {
        IWICBitmap *bmp = NULL;
        if (SUCCEEDED(g_wic->CreateBitmap((UINT)padW, (UINT)padH, GUID_WICPixelFormat32bppPBGRA, WICBitmapCacheOnDemand, &bmp)) && bmp) {
            D2D1_RENDER_TARGET_PROPERTIES props = D2D1::RenderTargetProperties(
                D2D1_RENDER_TARGET_TYPE_SOFTWARE,
                D2D1::PixelFormat(DXGI_FORMAT_B8G8R8A8_UNORM, D2D1_ALPHA_MODE_PREMULTIPLIED),
                96.0f, 96.0f
            );
            ID2D1RenderTarget *rt = NULL;
            if (SUCCEEDED(g_d2d->CreateWicBitmapRenderTarget(bmp, props, &rt)) && rt) {
                rt->SetTextAntialiasMode(D2D1_TEXT_ANTIALIAS_MODE_GRAYSCALE);
                ID2D1SolidColorBrush *br = NULL;
                rt->CreateSolidColorBrush(D2D1::ColorF(1.0f, 1.0f, 1.0f, 1.0f), &br);
                if (br) {
                    rt->BeginDraw();
                    rt->Clear(D2D1::ColorF(0, 0, 0, 0));
                    rt->PushAxisAlignedClip(D2D1::RectF(1.0f, 1.0f, 1.0f + (float)pxW, 1.0f + (float)pxH), D2D1_ANTIALIAS_MODE_ALIASED);
                    float adv = 0.0f;
                    DWRITE_GLYPH_OFFSET goff = { 0.0f, 0.0f };
                    DWRITE_GLYPH_RUN run = {};
                    run.fontFace = face;
                    run.fontEmSize = emSize * dpr;
                    run.glyphCount = 1;
                    run.glyphIndices = &glyphIdx;
                    run.glyphAdvances = &adv;
                    run.glyphOffsets = &goff;
                    D2D1_POINT_2F origin = D2D1::Point2F(1.0f - (float)minXPx, 1.0f + (float)maxYPx);
                    rt->DrawGlyphRun(origin, &run, br, DWRITE_MEASURING_MODE_NATURAL);
                    rt->PopAxisAlignedClip();
                    rt->EndDraw();
                    br->Release();
                }
                rt->Release();
                WICRect rc = { 0, 0, padW, padH };
                bmp->CopyPixels(&rc, (UINT)bpr, (UINT)need, buf);
                // Detect color emoji vs white-mask monochrome glyph
                for (size_t k = 0; k < need; k += 4) {
                    if (buf[k + 3] > 8 && (buf[k] != buf[k + 1] || buf[k + 1] != buf[k + 2])) {
                        isColor = 1;
                        break;
                    }
                }
            }
            bmp->Release();
        }
    }

    win_upload_atlas_rect(r, r->activePage, r->shelfX - 1, r->shelfY - 1, padW, padH, buf, (UINT)bpr);
    if (buf != r->glyphScratch) free(buf);

    WinGlyphSlot *tbl = r->glyphTables[r->activePage];
    WinGlyphSlot *outSlot = NULL;
    for (uint32_t probe = 0; probe < CARAFE_GLYPH_SLOTS; probe++) {
        WinGlyphSlot *sl = &tbl[(startIdx + probe) & CARAFE_GLYPH_MASK];
        if (sl->key == 0 || sl->key == key) { outSlot = sl; break; }
    }
    if (!outSlot) return NULL;
    if (outSlot->key == 0) r->glyphCounts[r->activePage]++;
    outSlot->key = key;
    outSlot->u0 = (float)r->shelfX / (float)ATLAS_SIZE;
    outSlot->v0 = (float)r->shelfY / (float)ATLAS_SIZE;
    outSlot->u1 = (float)(r->shelfX + pxW) / (float)ATLAS_SIZE;
    outSlot->v1 = (float)(r->shelfY + pxH) / (float)ATLAS_SIZE;
    outSlot->minXPx = (int16_t)minXPx;
    outSlot->maxYPx = (int16_t)maxYPx;
    outSlot->pxW = (int16_t)pxW;
    outSlot->pxH = (int16_t)pxH;
    outSlot->page = (uint8_t)r->activePage;
    outSlot->tinted = isColor ? 0 : 1;
    outSlot->empty = 0;
    r->shelfX += pxW + 2;
    if (pxH > r->shelfH) r->shelfH = pxH;
    return outSlot;
}

static WinIconEntry *win_icon_entry(
    CarafeD3D11Renderer *r, const char *pathD, float sz, float sw, float vb, int32_t flags, float dpr
) {
    if (!pathD || pathD[0] == '\0' || sz <= 0.0f) return NULL;
    if (fabsf(dpr - r->cachedDpr) > 0.01f) win_reset_atlas(r, dpr);
    float effVb = (vb > 0.0f) ? vb : 24.0f;
    int iconPx = (int)fmaxf(1.0f, roundf(sz * dpr));
    int stKey = (int)lrintf(fmaxf(0.0f, sw) * 20.0f);
    char hdr[64];
    snprintf(hdr, sizeof(hdr), "I%d:%d:%d:%d:", iconPx, stKey, (int)lrintf(effVb * 4.0f), flags);
    size_t klen = strlen(hdr) + strlen(pathD);
    char *key = (char *)malloc(klen + 1);
    if (!key) return NULL;
    memcpy(key, hdr, strlen(hdr));
    memcpy(key + strlen(hdr), pathD, strlen(pathD) + 1);
    uint64_t h = win_mt_hash(0, key, klen);

    for (int i = 0; i < r->iconCount; i++) {
        if (r->icons[i].hash == h && strcmp(r->icons[i].key, key) == 0) {
            free(key);
            return &r->icons[i];
        }
    }

    float invDpr = dpr > 0.0f ? (1.0f / dpr) : 1.0f;
    int padPx = (int)fmaxf(1.0f, ceilf(fmaxf(1.0f, sw * 0.5f) * dpr));
    int pxW = iconPx + padPx * 2, pxH = iconPx + padPx * 2;
    if (pxW <= 0 || pxH <= 0 || pxW > ATLAS_SIZE - 4 || pxH > ATLAS_SIZE - 4) { free(key); return NULL; }
    if (r->shelfX + pxW + 2 >= ATLAS_SIZE) { r->shelfX = 2; r->shelfY += r->shelfH + 2; r->shelfH = 0; }
    if (r->shelfY + pxH + 2 >= ATLAS_SIZE) win_rotate_atlas_page(r);

    int padW = pxW + 2, padH = pxH + 2;
    size_t bpr = (size_t)padW * 4u, need = (size_t)padH * bpr;
    uint8_t *buf = (uint8_t *)calloc(1, need);
    if (!buf) { free(key); return NULL; }

    win_ensure_dwrite_d2d_wic();
    if (g_wic && g_d2d) {
        IWICBitmap *bmp = NULL;
        if (SUCCEEDED(g_wic->CreateBitmap((UINT)padW, (UINT)padH, GUID_WICPixelFormat32bppPBGRA, WICBitmapCacheOnDemand, &bmp)) && bmp) {
            D2D1_RENDER_TARGET_PROPERTIES props = D2D1::RenderTargetProperties(
                D2D1_RENDER_TARGET_TYPE_SOFTWARE,
                D2D1::PixelFormat(DXGI_FORMAT_B8G8R8A8_UNORM, D2D1_ALPHA_MODE_PREMULTIPLIED),
                96.0f, 96.0f
            );
            ID2D1RenderTarget *rt = NULL;
            if (SUCCEEDED(g_d2d->CreateWicBitmapRenderTarget(bmp, props, &rt)) && rt) {
                rt->SetAntialiasMode(D2D1_ANTIALIAS_MODE_PER_PRIMITIVE);
                ID2D1SolidColorBrush *br = NULL;
                rt->CreateSolidColorBrush(D2D1::ColorF(1, 1, 1, 1), &br);
                ID2D1StrokeStyle *ss = NULL;
                D2D1_STROKE_STYLE_PROPERTIES ssp = D2D1::StrokeStyleProperties(
                    D2D1_CAP_STYLE_ROUND, D2D1_CAP_STYLE_ROUND, D2D1_CAP_STYLE_ROUND, D2D1_LINE_JOIN_ROUND
                );
                g_d2d->CreateStrokeStyle(ssp, NULL, 0, &ss);
                if (br) {
                    rt->BeginDraw();
                    rt->Clear(D2D1::ColorF(0, 0, 0, 0));
                    float sc = (float)iconPx / effVb;
                    rt->SetTransform(D2D1::Matrix3x2F::Scale(sc, sc) * D2D1::Matrix3x2F::Translation(1.0f + (float)padPx, 1.0f + (float)padPx));
                    ID2D1PathGeometry *geo = carafe_win_parse_svg_path(g_d2d, pathD, (flags == 1 || flags == 2));
                    if (geo) {
                        if (flags == 1 || flags == 2) rt->FillGeometry(geo, br);
                        if (flags != 1 && sw > 0.001f) {
                            float effSw = (sc > 0.0001f) ? ((sw * dpr) / sc) : sw;
                            rt->DrawGeometry(geo, br, effSw, ss);
                        }
                        geo->Release();
                    }
                    rt->EndDraw();
                    br->Release();
                }
                if (ss) ss->Release();
                rt->Release();
                WICRect rc = { 0, 0, padW, padH };
                bmp->CopyPixels(&rc, (UINT)bpr, (UINT)need, buf);
            }
            bmp->Release();
        }
    }

    win_upload_atlas_rect(r, r->activePage, r->shelfX - 1, r->shelfY - 1, padW, padH, buf, (UINT)bpr);
    free(buf);

    if (r->iconCount >= CARAFE_MAX_ICONS) {
        free(r->icons[0].key);
        memmove(&r->icons[0], &r->icons[1], sizeof(WinIconEntry) * (CARAFE_MAX_ICONS - 1));
        r->iconCount--;
    }
    WinIconEntry *e = &r->icons[r->iconCount++];
    e->hash = h; e->key = key;
    e->u0 = (float)r->shelfX / (float)ATLAS_SIZE;
    e->v0 = (float)r->shelfY / (float)ATLAS_SIZE;
    e->u1 = (float)(r->shelfX + pxW) / (float)ATLAS_SIZE;
    e->v1 = (float)(r->shelfY + pxH) / (float)ATLAS_SIZE;
    e->logicalW = (float)pxW * invDpr; e->logicalH = (float)pxH * invDpr;
    e->padLPx = padPx; e->page = r->activePage;
    r->shelfX += pxW + 2;
    if (pxH > r->shelfH) r->shelfH = pxH;
    return e;
}

// ============================================================================
// DirectWrite Custom Text Renderer (Exact Glyph Run Positioning -> Atlas Quads)
// ============================================================================

struct CarafeDWriteCtx {
    CarafeD3D11Renderer *r;
    WinLayerEntry *ent;
    int32_t *instCount, *batchCount, *curBatchImgIdx;
    float originX, originY, tScale, dpr, invDpr;
    float colR, colG, colB, colA;
    float cx, cy, cw, ch;
};

class CarafeDWriteTextRenderer final : public IDWriteTextRenderer {
    ULONG refCount_ = 1;
public:
    STDMETHOD(QueryInterface)(REFIID riid, void **ppv) override {
        if (riid == __uuidof(IUnknown) || riid == __uuidof(IDWritePixelSnapping) || riid == __uuidof(IDWriteTextRenderer)) {
            *ppv = this; AddRef(); return S_OK;
        }
        *ppv = NULL; return E_NOINTERFACE;
    }
    STDMETHOD_(ULONG, AddRef)() override { return ++refCount_; }
    STDMETHOD_(ULONG, Release)() override { ULONG c = --refCount_; return c; }

    STDMETHOD(IsPixelSnappingDisabled)(void *, BOOL *isDisabled) override { *isDisabled = FALSE; return S_OK; }
    STDMETHOD(GetCurrentTransform)(void *, DWRITE_MATRIX *m) override {
        m->m11 = 1; m->m12 = 0; m->m21 = 0; m->m22 = 1; m->dx = 0; m->dy = 0; return S_OK;
    }
    STDMETHOD(GetPixelsPerDip)(void *ctx, FLOAT *ppd) override {
        CarafeDWriteCtx *c = (CarafeDWriteCtx *)ctx;
        *ppd = c ? c->dpr : 1.0f; return S_OK;
    }
    STDMETHOD(DrawGlyphRun)(
        void *clientDrawingContext, FLOAT baselineOriginX, FLOAT baselineOriginY,
        DWRITE_MEASURING_MODE, DWRITE_GLYPH_RUN const *run, DWRITE_GLYPH_RUN_DESCRIPTION const *, IUnknown *
    ) override {
        CarafeDWriteCtx *c = (CarafeDWriteCtx *)clientDrawingContext;
        if (!c || !run || !run->fontFace || run->glyphCount == 0) return S_OK;
        uint32_t fontId = win_font_face_id(c->r, run->fontFace, run->fontEmSize, c->dpr);
        float penX = baselineOriginX;
        for (UINT32 i = 0; i < run->glyphCount; i++) {
            float adv = run->glyphAdvances ? run->glyphAdvances[i] : 0.0f;
            float ox = run->glyphOffsets ? run->glyphOffsets[i].advanceOffset : 0.0f;
            float oy = run->glyphOffsets ? run->glyphOffsets[i].ascenderOffset : 0.0f;
            const WinGlyphSlot *sl = win_glyph_slot(c->r, run->fontFace, fontId, run->glyphIndices[i], run->fontEmSize, c->dpr);
            if (sl && !sl->empty) {
                float drawX = c->originX + (penX + ox) * c->tScale;
                float drawBaseY = c->originY + (baselineOriginY - oy) * c->tScale;
                UberInstCPU gi = {};
                if (c->tScale == 1.0f) {
                    gi.bounds[0] = (roundf(drawX * c->dpr) + (float)sl->minXPx) * c->invDpr;
                    gi.bounds[1] = (roundf(drawBaseY * c->dpr) - (float)sl->maxYPx) * c->invDpr;
                    gi.bounds[2] = (float)sl->pxW * c->invDpr;
                    gi.bounds[3] = (float)sl->pxH * c->invDpr;
                } else {
                    gi.bounds[0] = drawX + (float)sl->minXPx * c->invDpr * c->tScale;
                    gi.bounds[1] = drawBaseY - (float)sl->maxYPx * c->invDpr * c->tScale;
                    gi.bounds[2] = (float)sl->pxW * c->invDpr * c->tScale;
                    gi.bounds[3] = (float)sl->pxH * c->invDpr * c->tScale;
                }
                gi.fill[0] = sl->u0; gi.fill[1] = sl->v0; gi.fill[2] = sl->u1; gi.fill[3] = sl->v1;
                gi.borderColor[0] = sl->tinted ? c->colR : 1.0f;
                gi.borderColor[1] = sl->tinted ? c->colG : 1.0f;
                gi.borderColor[2] = sl->tinted ? c->colB : 1.0f;
                gi.borderColor[3] = c->colA;
                gi.borders[0] = sl->tinted ? 1.0f : 0.0f;
                gi.borders[1] = 1.0f;
                gi.extra[1] = carafe_atlas_page_mode(sl->page);
                gi.clip[0] = c->cx; gi.clip[1] = c->cy; gi.clip[2] = c->cw; gi.clip[3] = c->ch;
                win_push_uber(&c->r->instScratch, c->instCount, &c->r->instScratchCap,
                              &c->ent->batches, c->batchCount, &c->ent->batchCap, c->curBatchImgIdx, &gi, -1, c->ent->curOc);
            }
            penX += adv;
        }
        return S_OK;
    }
    STDMETHOD(DrawUnderline)(void *, FLOAT, FLOAT, DWRITE_UNDERLINE const *, IUnknown *) override { return S_OK; }
    STDMETHOD(DrawStrikethrough)(void *, FLOAT, FLOAT, DWRITE_STRIKETHROUGH const *, IUnknown *) override { return S_OK; }
    STDMETHOD(DrawInlineObject)(void *, FLOAT, FLOAT, IDWriteInlineObject *, BOOL, BOOL, IUnknown *) override { return S_OK; }
};

// ============================================================================
// Image Decoding (WIC + SVG) & Async WinHTTP Fetch
// ============================================================================

static int win_decode_image_to_srv(
    CarafeD3D11Renderer *r, const uint8_t *data, size_t len,
    ID3D11Texture2D **outTex, ID3D11ShaderResourceView **outSrv, float *outW, float *outH
) {
    if (!r || !r->dev || !data || len == 0) return 0;
    win_ensure_dwrite_d2d_wic();

    uint8_t *pixels = NULL;
    uint32_t pixW = 0, pixH = 0;
    float logW = 0.0f, logH = 0.0f;

    if (carafe_win_is_svg_bytes(data, len)) {
        float dpr = (r->cachedDpr >= 1.0f) ? r->cachedDpr : 1.0f;
        pixels = carafe_win_rasterize_svg_bgra(g_d2d, g_wic, data, len, dpr, 2048u, &pixW, &pixH, &logW, &logH);
    } else if (g_wic) {
        IWICStream *stream = NULL;
        if (SUCCEEDED(g_wic->CreateStream(&stream)) && stream) {
            if (SUCCEEDED(stream->InitializeFromMemory((WICInProcPointer)data, (DWORD)len))) {
                IWICBitmapDecoder *dec = NULL;
                if (SUCCEEDED(g_wic->CreateDecoderFromStream(stream, NULL, WICDecodeMetadataCacheOnLoad, &dec)) && dec) {
                    IWICBitmapFrameDecode *frame = NULL;
                    if (SUCCEEDED(dec->GetFrame(0, &frame)) && frame) {
                        IWICFormatConverter *conv = NULL;
                        if (SUCCEEDED(g_wic->CreateFormatConverter(&conv)) && conv) {
                            if (SUCCEEDED(conv->Initialize(frame, GUID_WICPixelFormat32bppPBGRA,
                                    WICBitmapDitherTypeNone, NULL, 0.0, WICBitmapPaletteTypeCustom))) {
                                conv->GetSize(&pixW, &pixH);
                                if (pixW > 0 && pixH > 0) {
                                    size_t sz = (size_t)pixW * (size_t)pixH * 4u;
                                    pixels = (uint8_t *)malloc(sz);
                                    if (pixels && FAILED(conv->CopyPixels(NULL, pixW * 4u, (UINT)sz, pixels))) {
                                        free(pixels); pixels = NULL;
                                    }
                                    logW = (float)pixW; logH = (float)pixH;
                                }
                            }
                            conv->Release();
                        }
                        frame->Release();
                    }
                    dec->Release();
                }
            }
            stream->Release();
        }
    }
    if (!pixels || pixW == 0 || pixH == 0) { free(pixels); return 0; }

    D3D11_TEXTURE2D_DESC td = {};
    td.Width = pixW; td.Height = pixH; td.MipLevels = 1; td.ArraySize = 1;
    td.Format = DXGI_FORMAT_B8G8R8A8_UNORM;
    td.SampleDesc.Count = 1;
    td.Usage = D3D11_USAGE_IMMUTABLE;
    td.BindFlags = D3D11_BIND_SHADER_RESOURCE;
    D3D11_SUBRESOURCE_DATA init = { pixels, pixW * 4u, 0 };
    ID3D11Texture2D *tex = NULL;
    ID3D11ShaderResourceView *srv = NULL;
    int ok = 0;
    if (SUCCEEDED(r->dev->CreateTexture2D(&td, &init, &tex)) && tex) {
        if (SUCCEEDED(r->dev->CreateShaderResourceView(tex, NULL, &srv)) && srv) {
            *outTex = tex; *outSrv = srv;
            if (outW) *outW = logW;
            if (outH) *outH = logH;
            ok = 1;
        } else {
            tex->Release();
        }
    }
    free(pixels);
    return ok;
}

static WinImgEntry *win_find_or_alloc_img(CarafeD3D11Renderer *r, const char *url, int *created) {
    if (created) *created = 0;
    for (int i = 0; i < r->imageCount; i++) {
        if (strcmp(r->images[i].url, url) == 0) return &r->images[i];
    }
    if (r->imageCount >= CARAFE_MAX_IMAGES) return NULL;
    WinImgEntry *e = &r->images[r->imageCount++];
    memset(e, 0, sizeof(*e));
    e->url = win_strdup(url);
    if (created) *created = 1;
    return e;
}

static void win_start_http_image_fetch(const char *url);

static WinImgEntry *win_image_entry(CarafeD3D11Renderer *r, const char *url) {
    if (!r || !url || url[0] == '\0') return NULL;
    int created = 0;
    WinImgEntry *e = win_find_or_alloc_img(r, url, &created);
    if (!e || !created) return e;
    e->loading = 1;

    if (strncmp(url, "data:", 5) != 0 && carafe_on_image_request(url, NULL) != 0) {
        return e;
    }

    if (strncmp(url, "data:", 5) == 0) {
        size_t len = 0;
        uint8_t *raw = win_decode_data_url(url, &len);
        float w = 0, h = 0;
        int ok = raw && win_decode_image_to_srv(r, raw, len, &e->tex, &e->srv, &w, &h);
        free(raw);
        e->width = w; e->height = h; e->loading = 0;
        AsyncMsg *m = (AsyncMsg *)calloc(1, sizeof(AsyncMsg));
        if (m) {
            m->kind = ok ? ASYNC_IMG_FAIL : ASYNC_IMG_FAIL; // notify loaded on next tick via callback directly below
            free(m);
        }
        carafe_on_image_loaded(url, ok ? w : -1.0, ok ? h : -1.0, NULL);
        win_schedule_redraw();
        return e;
    }

    // Local file path
    if (strncmp(url, "file://", 7) == 0 || (isalpha((unsigned char)url[0]) && url[1] == ':') || url[0] == '/' || url[0] == '\\') {
        const char *path = (strncmp(url, "file:///", 8) == 0) ? (url + 8) : (strncmp(url, "file://", 7) == 0 ? (url + 7) : url);
        wchar_t *wpath = win_utf8_to_wide(path, -1, NULL);
        uint8_t *raw = NULL; size_t len = 0;
        if (wpath) {
            HANDLE hf = CreateFileW(wpath, GENERIC_READ, FILE_SHARE_READ, NULL, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, NULL);
            if (hf != INVALID_HANDLE_VALUE) {
                LARGE_INTEGER sz;
                if (GetFileSizeEx(hf, &sz) && sz.QuadPart > 0 && sz.QuadPart < 64 * 1024 * 1024) {
                    raw = (uint8_t *)malloc((size_t)sz.QuadPart);
                    DWORD rd = 0;
                    if (raw && ReadFile(hf, raw, (DWORD)sz.QuadPart, &rd, NULL)) len = (size_t)rd;
                }
                CloseHandle(hf);
            }
            free(wpath);
        }
        float w = 0, h = 0;
        int ok = raw && win_decode_image_to_srv(r, raw, len, &e->tex, &e->srv, &w, &h);
        free(raw);
        e->width = w; e->height = h; e->loading = 0;
        carafe_on_image_loaded(url, ok ? w : -1.0, ok ? h : -1.0, NULL);
        win_schedule_redraw();
        return e;
    }

    win_start_http_image_fetch(url);
    return e;
}

// ============================================================================
// Retained Layer Packing, Upload & Rendering
// ============================================================================

static WinLayerEntry *win_layer_for_id(CarafeD3D11Renderer *r, int32_t lid) {
    int freeIdx = -1;
    for (int i = 0; i < CARAFE_MAX_LAYERS; i++) {
        if (r->layers[i].used && r->layers[i].layerId == lid) return &r->layers[i];
        if (!r->layers[i].used && freeIdx < 0) freeIdx = i;
    }
    if (freeIdx < 0) return NULL;
    WinLayerEntry *e = &r->layers[freeIdx];
    memset(e, 0, sizeof(*e));
    e->used = 1; e->layerId = lid; e->contentGen = -1; e->atlasGen = -1;
    e->batchCap = (lid == 0) ? 32 : 8;
    e->batches = (UberBatchCPU *)malloc(sizeof(UberBatchCPU) * (size_t)e->batchCap);
    return e;
}

static int32_t win_pack_ops(
    CarafeD3D11Renderer *r,
    const int32_t *ops, int32_t startOi, int32_t endOi,
    const float *f32s, int32_t f32Count, int32_t *ioFi,
    const int32_t *i32s, int32_t i32Count, int32_t *ioIi,
    char *const *strs, int32_t strCount, float dpr, WinLayerEntry *ent
) {
    int32_t fi = *ioFi, ii = *ioIi, instCount = 0, batchCount = 0, curBatchImgIdx = -1;
    ent->imgSrvCount = 0;
    ent->curOc[0] = ent->curOc[1] = ent->curOc[2] = ent->curOc[3] = 0.0f;
    float invDpr = dpr > 0.0f ? (1.0f / dpr) : 1.0f;
    CarafeDWriteTextRenderer textRenderer;

    for (int32_t oi = startOi; oi < endOi; oi++) {
        int32_t op = ops[oi];
        if (op == 1 && fi + 22 <= f32Count) {
            UberInstCPU q = {};
            memcpy(q.bounds, &f32s[fi], 16);
            memcpy(q.fill, &f32s[fi + 4], 16);
            memcpy(q.borderColor, &f32s[fi + 8], 16);
            memcpy(q.borders, &f32s[fi + 12], 16);
            float qf = f32s[fi + 17];
            q.extra[0] = f32s[fi + 16];
            q.extra[1] = qf == -3.0f ? -3.0f : (qf < -1.5f) ? -2.0f : ((qf < -0.5f) ? -1.0f : 0.0f);
            memcpy(q.clip, &f32s[fi + 18], 16);
            win_push_uber(&r->instScratch, &instCount, &r->instScratchCap,
                          &ent->batches, &batchCount, &ent->batchCap, &curBatchImgIdx, &q, -1, ent->curOc);
            fi += 22;
        } else if (op == 2 && fi + 13 <= f32Count && ii + 3 <= i32Count) {
            float tx = f32s[fi], ty = f32s[fi + 1], tScale = (f32s[fi + 2] > 0.001f) ? f32s[fi + 2] : 1.0f, sz = f32s[fi + 3];
            float cr = f32s[fi + 4], cg = f32s[fi + 5], cb = f32s[fi + 6], ca = f32s[fi + 7];
            float cx = f32s[fi + 8], cy = f32s[fi + 9], cw = f32s[fi + 10], ch = f32s[fi + 11];
            float ls = f32s[fi + 12];
            int32_t sid = i32s[ii], fid = i32s[ii + 1], wt = i32s[ii + 2];
            fi += 13; ii += 3;
            if (sid >= 0 && sid < strCount && ca > 0.001f && strs[sid] && strs[sid][0] != '\0') {
                WinFontFmtEntry *fe = win_get_text_format(fid, sz, wt);
                if (fe && fe->fmt) {
                    int wlen = 0;
                    wchar_t *ws = win_utf8_to_wide(strs[sid], -1, &wlen);
                    if (ws && wlen > 0) {
                        IDWriteTextLayout *layout = NULL;
                        if (SUCCEEDED(g_dwrite->CreateTextLayout(ws, (UINT32)wlen, fe->fmt, 1000000.0f, 1000000.0f, &layout)) && layout) {
                            if (fabsf(ls) > 0.0005f && wlen > 1) {
                                IDWriteTextLayout1 *layout1 = NULL;
                                if (SUCCEEDED(layout->QueryInterface(__uuidof(IDWriteTextLayout1), (void **)&layout1)) && layout1) {
                                    DWRITE_TEXT_RANGE tr = { 0, (UINT32)(wlen - 1) };
                                    layout1->SetCharacterSpacing(0.0f, ls, 0.0f, tr);
                                    layout1->Release();
                                }
                            }
                            float nominalH = sz * 1.44f + 2.0f;
                            float targetBaseOff = (fe->capHeight > sz * 0.25f && fe->capHeight < sz * 1.1f)
                                ? (nominalH * 0.5f + fe->capHeight * 0.5f)
                                : ((nominalH - (fe->ascent + fe->descent)) * 0.5f + fe->ascent);
                            DWRITE_LINE_METRICS lm = {};
                            UINT32 lineCnt = 0;
                            float layoutBase = fe->ascent;
                            if (SUCCEEDED(layout->GetLineMetrics(&lm, 1, &lineCnt)) && lineCnt > 0) {
                                layoutBase = lm.baseline;
                            }
                            CarafeDWriteCtx dctx = {
                                r, ent, &instCount, &batchCount, &curBatchImgIdx,
                                tx, ty + (targetBaseOff - layoutBase) * tScale, tScale, dpr, invDpr,
                                cr, cg, cb, ca, cx, cy, cw, ch
                            };
                            layout->Draw(&dctx, &textRenderer, 0.0f, 0.0f);
                            layout->Release();
                        }
                    }
                    free(ws);
                }
            }
        } else if (op == 3 && fi + 13 <= f32Count) {
            float x1 = f32s[fi], y1 = f32s[fi + 1], x2 = f32s[fi + 2], y2 = f32s[fi + 3], th = f32s[fi + 4];
            float dxL = fabsf(x2 - x1), dyL = fabsf(y2 - y1);
            UberInstCPU q = {};
            memcpy(q.fill, &f32s[fi + 5], 16);
            memcpy(q.clip, &f32s[fi + 9], 16);
            if (dxL >= 0.01f && dyL >= 0.01f) {
                float lp = th * 0.5f + 1.5f, bx = fminf(x1, x2) - lp, by = fminf(y1, y2) - lp;
                q.bounds[0] = bx; q.bounds[1] = by; q.bounds[2] = dxL + lp * 2.0f; q.bounds[3] = dyL + lp * 2.0f;
                q.borders[0] = x1 - bx; q.borders[1] = y1 - by; q.borders[2] = x2 - bx; q.borders[3] = y2 - by;
                q.extra[0] = th * 0.5f; q.extra[1] = 4.0f;
            } else {
                q.bounds[0] = dxL < 0.01f ? (x1 - th * 0.5f) : fminf(x1, x2);
                q.bounds[1] = dyL < 0.01f ? (y1 - th * 0.5f) : fminf(y1, y2);
                q.bounds[2] = fmaxf(dxL, th); q.bounds[3] = fmaxf(dyL, th);
            }
            win_push_uber(&r->instScratch, &instCount, &r->instScratchCap,
                          &ent->batches, &batchCount, &ent->batchCap, &curBatchImgIdx, &q, -1, ent->curOc);
            fi += 13;
        } else if (op == 4 && fi + 14 <= f32Count && ii + 1 <= i32Count) {
            float rad = f32s[fi + 8], alpha = f32s[fi + 9];
            int32_t uid = i32s[ii];
            if (uid >= 0 && uid < strCount && alpha > 0.001f && strs[uid]) {
                WinImgEntry *ie = win_image_entry(r, strs[uid]);
                if (ie && ie->srv && ie->width > 0.0f && ie->height > 0.0f) {
                    int32_t imgIdx = -1;
                    for (int32_t ti = 0; ti < ent->imgSrvCount; ti++) {
                        if (ent->imgSrvs[ti] == ie->srv) { imgIdx = ti; break; }
                    }
                    if (imgIdx < 0) {
                        if (ent->imgSrvCount >= ent->imgSrvCap) {
                            ent->imgSrvCap = ent->imgSrvCap > 0 ? ent->imgSrvCap * 2 : 4;
                            ent->imgSrvs = (ID3D11ShaderResourceView **)realloc(
                                ent->imgSrvs, sizeof(ID3D11ShaderResourceView *) * (size_t)ent->imgSrvCap);
                        }
                        imgIdx = ent->imgSrvCount++;
                        ent->imgSrvs[imgIdx] = ie->srv;
                    }
                    UberInstCPU imgInst = {};
                    memcpy(imgInst.bounds, &f32s[fi], 16);
                    memcpy(imgInst.fill, &f32s[fi + 4], 16);
                    imgInst.borderColor[3] = alpha; imgInst.extra[0] = rad; imgInst.extra[1] = 3.0f;
                    memcpy(imgInst.clip, &f32s[fi + 10], 16);
                    win_push_uber(&r->instScratch, &instCount, &r->instScratchCap,
                                  &ent->batches, &batchCount, &ent->batchCap, &curBatchImgIdx, &imgInst, imgIdx, ent->curOc);
                }
            }
            fi += 14; ii += 1;
        } else if (op == 7 && fi + 13 <= f32Count && ii + 2 <= i32Count) {
            float ix = f32s[fi], iy = f32s[fi + 1], sz = f32s[fi + 2], sw = f32s[fi + 3];
            float cr = f32s[fi + 4], cg = f32s[fi + 5], cb = f32s[fi + 6], ca = f32s[fi + 7], vb = f32s[fi + 8];
            float cx = f32s[fi + 9], cy = f32s[fi + 10], cw = f32s[fi + 11], ch = f32s[fi + 12];
            int32_t sid = i32s[ii], flags = i32s[ii + 1];
            fi += 13; ii += 2;
            if (sid >= 0 && sid < strCount && ca > 0.001f && sz > 0.0f && strs[sid]) {
                WinIconEntry *ie = win_icon_entry(r, strs[sid], sz, sw, vb, flags, dpr);
                if (ie) {
                    UberInstCPU gi = {};
                    gi.bounds[0] = (roundf(ix * dpr) - (float)ie->padLPx) * invDpr;
                    gi.bounds[1] = (roundf(iy * dpr) - (float)ie->padLPx) * invDpr;
                    gi.bounds[2] = ie->logicalW; gi.bounds[3] = ie->logicalH;
                    gi.fill[0] = ie->u0; gi.fill[1] = ie->v0; gi.fill[2] = ie->u1; gi.fill[3] = ie->v1;
                    gi.borderColor[0] = cr; gi.borderColor[1] = cg; gi.borderColor[2] = cb; gi.borderColor[3] = ca;
                    gi.borders[0] = 1.0f; gi.borders[1] = 0.0f;
                    gi.extra[1] = carafe_atlas_page_mode(ie->page);
                    gi.clip[0] = cx; gi.clip[1] = cy; gi.clip[2] = cw; gi.clip[3] = ch;
                    win_push_uber(&r->instScratch, &instCount, &r->instScratchCap,
                                  &ent->batches, &batchCount, &ent->batchCap, &curBatchImgIdx, &gi, -1, ent->curOc);
                }
            }
        } else if (op == 8 && fi + 4 <= f32Count) {
            ent->curOc[0] = f32s[fi]; ent->curOc[1] = f32s[fi + 1]; ent->curOc[2] = f32s[fi + 2]; ent->curOc[3] = f32s[fi + 3];
            fi += 4;
        }
    }
    *ioFi = fi; *ioIi = ii; ent->batchCount = batchCount; ent->count = instCount;
    return instCount;
}

static void win_upload_layer(CarafeD3D11Renderer *r, WinLayerEntry *ent, int32_t gen) {
    if (ent->count <= 0) {
        ent->contentGen = gen; ent->atlasGen = r->atlasEvictionGen; return;
    }
    size_t need = (size_t)ent->count * sizeof(UberInstCPU);
    if (!ent->instBuf || ent->instBufCap < need) {
        if (ent->instSrv) { ent->instSrv->Release(); ent->instSrv = NULL; }
        if (ent->instBuf) { ent->instBuf->Release(); ent->instBuf = NULL; }
        size_t alloc = need < 16384u ? 16384u : need * 2u;
        UINT capCount = (UINT)(alloc / sizeof(UberInstCPU));
        D3D11_BUFFER_DESC bd = {};
        bd.ByteWidth = capCount * (UINT)sizeof(UberInstCPU);
        bd.Usage = D3D11_USAGE_DYNAMIC;
        bd.BindFlags = D3D11_BIND_SHADER_RESOURCE;
        bd.CPUAccessFlags = D3D11_CPU_ACCESS_WRITE;
        bd.MiscFlags = D3D11_RESOURCE_MISC_BUFFER_STRUCTURED;
        bd.StructureByteStride = (UINT)sizeof(UberInstCPU);
        if (SUCCEEDED(r->dev->CreateBuffer(&bd, NULL, &ent->instBuf)) && ent->instBuf) {
            D3D11_SHADER_RESOURCE_VIEW_DESC sd = {};
            sd.Format = DXGI_FORMAT_UNKNOWN;
            sd.ViewDimension = D3D11_SRV_DIMENSION_BUFFER;
            sd.Buffer.FirstElement = 0;
            sd.Buffer.NumElements = capCount;
            r->dev->CreateShaderResourceView(ent->instBuf, &sd, &ent->instSrv);
            ent->instBufCap = bd.ByteWidth;
        }
    }
    if (ent->instBuf) {
        D3D11_MAPPED_SUBRESOURCE ms;
        if (SUCCEEDED(r->ctx->Map(ent->instBuf, 0, D3D11_MAP_WRITE_DISCARD, 0, &ms))) {
            memcpy(ms.pData, r->instScratch, need);
            r->ctx->Unmap(ent->instBuf, 0);
        }
    }
    ent->contentGen = gen; ent->atlasGen = r->atlasEvictionGen;
}

static void win_save_raw_layer(WinLayerEntry *ent, int32_t oi, int32_t opN, int32_t fi, int32_t f32N, int32_t ii, int32_t i32N) {
    free(ent->rawOps); free(ent->rawF32s); free(ent->rawI32s); win_free_strs(ent->rawStrs, ent->rawStrCount);
    ent->rawOps = NULL; ent->rawF32s = NULL; ent->rawI32s = NULL; ent->rawStrs = NULL; ent->rawStrCount = 0;
    ent->rawOpCount = opN; ent->rawF32Count = f32N; ent->rawI32Count = i32N;
    if (opN <= 0) return;
    ent->rawOps = (int32_t *)malloc((size_t)opN * sizeof(int32_t));
    memcpy(ent->rawOps, &g_ops[oi], (size_t)opN * sizeof(int32_t));
    if (f32N > 0) {
        ent->rawF32s = (float *)malloc((size_t)f32N * sizeof(float));
        memcpy(ent->rawF32s, &g_f32s[fi], (size_t)f32N * sizeof(float));
    }
    if (i32N > 0) {
        ent->rawI32s = (int32_t *)malloc((size_t)i32N * sizeof(int32_t));
        memcpy(ent->rawI32s, &g_i32s[ii], (size_t)i32N * sizeof(int32_t));
    }
    // Compact only strings referenced by this layer (O(|ops| + |S_layer|) instead of O(L_dirty * S_total)).
    if (g_str_count > 0 && ent->rawI32s && i32N > 0) {
        static int32_t *s_remap = NULL;
        static int32_t s_remapCap = 0;
        static int32_t *s_touched = NULL;
        static int32_t s_touchedCap = 0;
        if (g_str_count > s_remapCap) {
            int32_t ncap = g_str_count * 2 + 64;
            int32_t *nr = (int32_t *)realloc(s_remap, (size_t)ncap * sizeof(int32_t));
            if (!nr) return;
            for (int32_t k = s_remapCap; k < ncap; k++) nr[k] = -1;
            s_remap = nr;
            s_remapCap = ncap;
        }
        int32_t touchedN = 0, localStrN = 0, localCap = 0;
        char **localStrs = NULL;
        int32_t lfi = 0, lii = 0;
        for (int32_t k = 0; k < opN; k++) {
            int32_t op = ent->rawOps[k];
            int32_t strSlot = -1;
            if (op == 1 && lfi + 22 <= f32N) {
                lfi += 22;
            } else if (op == 2 && lfi + 13 <= f32N && lii + 3 <= i32N) {
                strSlot = lii; lfi += 13; lii += 3;
            } else if (op == 3 && lfi + 13 <= f32N) {
                lfi += 13;
            } else if (op == 4 && lfi + 14 <= f32N && lii + 1 <= i32N) {
                strSlot = lii; lfi += 14; lii += 1;
            } else if (op == 7 && lfi + 13 <= f32N && lii + 2 <= i32N) {
                strSlot = lii; lfi += 13; lii += 2;
            } else if (op == 8 && lfi + 4 <= f32N) {
                lfi += 4;
            }
            if (strSlot >= 0) {
                int32_t sid = ent->rawI32s[strSlot];
                if (sid >= 0 && sid < g_str_count) {
                    int32_t mapped = s_remap[sid];
                    if (mapped < 0) {
                        if (localStrN >= localCap) {
                            int32_t ncap = localCap > 0 ? localCap * 2 : 16;
                            char **ns = (char **)realloc(localStrs, (size_t)ncap * sizeof(char *));
                            if (!ns) { mapped = -1; }
                            else { localStrs = ns; localCap = ncap; }
                        }
                        if (localStrN < localCap) {
                            mapped = localStrN++;
                            localStrs[mapped] = win_strdup(g_strs[sid]);
                            s_remap[sid] = mapped;
                            if (touchedN >= s_touchedCap) {
                                int32_t tcap = s_touchedCap > 0 ? s_touchedCap * 2 : 64;
                                int32_t *nt = (int32_t *)realloc(s_touched, (size_t)tcap * sizeof(int32_t));
                                if (nt) { s_touched = nt; s_touchedCap = tcap; }
                            }
                            if (touchedN < s_touchedCap) s_touched[touchedN++] = sid;
                        }
                    }
                    ent->rawI32s[strSlot] = mapped;
                }
            }
        }
        for (int32_t k = 0; k < touchedN; k++) s_remap[s_touched[k]] = -1;
        ent->rawStrs = localStrs;
        ent->rawStrCount = localStrN;
    }
}

static void win_repack_layer_raw(CarafeD3D11Renderer *r, WinLayerEntry *ent, float dpr) {
    if (!ent->rawOps || ent->rawOpCount <= 0) { ent->atlasGen = r->atlasEvictionGen; return; }
    int32_t preEv = r->atlasEvictionGen, fi = 0, ii = 0;
    win_pack_ops(r, ent->rawOps, 0, ent->rawOpCount, ent->rawF32s, ent->rawF32Count, &fi,
                 ent->rawI32s, ent->rawI32Count, &ii, ent->rawStrs, ent->rawStrCount, dpr, ent);
    if (r->atlasEvictionGen != preEv) {
        fi = 0; ii = 0;
        win_pack_ops(r, ent->rawOps, 0, ent->rawOpCount, ent->rawF32s, ent->rawF32Count, &fi,
                     ent->rawI32s, ent->rawI32Count, &ii, ent->rawStrs, ent->rawStrCount, dpr, ent);
    }
    win_upload_layer(r, ent, ent->contentGen);
}

static void win_push_frame_layer(CarafeD3D11Renderer *r, WinFrameLayer fl) {
    if (r->frameLayerCount >= r->frameLayerCap) {
        r->frameLayerCap = r->frameLayerCap > 0 ? r->frameLayerCap * 2 : 16;
        r->frameLayers = (WinFrameLayer *)realloc(r->frameLayers, sizeof(WinFrameLayer) * (size_t)r->frameLayerCap);
    }
    r->frameLayers[r->frameLayerCount++] = fl;
}

static void win_upload_captured_frame(CarafeD3D11Renderer *r, float w, float h, float dpr) {
    r->frameCounter++; r->frameLayerCount = 0;
    int sameVp = fabsf(w - r->lastW) < 0.01f && fabsf(h - r->lastH) < 0.01f && fabsf(dpr - r->lastDpr) < 0.01f;
    if (g_op_count > 0 && g_ops[0] == 6) {
        int32_t oi = 0, fi = 0, ii = 0;
        while (oi < g_op_count && g_ops[oi] == 6 && fi + 20 <= g_f32_count && ii + 6 <= g_i32_count) {
            WinFrameLayer fl = {
                g_i32s[ii], g_i32s[ii + 5],
                g_f32s[fi + 0], g_f32s[fi + 1], g_f32s[fi + 2], g_f32s[fi + 3],
                g_f32s[fi + 4], g_f32s[fi + 5], g_f32s[fi + 6], g_f32s[fi + 7],
                g_f32s[fi + 10], g_f32s[fi + 11], g_f32s[fi + 12], g_f32s[fi + 13],
                g_f32s[fi + 14], g_f32s[fi + 15], g_f32s[fi + 16], g_f32s[fi + 17], g_f32s[fi + 18], g_f32s[fi + 19]
            };
            int32_t contentGen = g_i32s[ii + 1], pOpN = g_i32s[ii + 2], pF32N = g_i32s[ii + 3], pI32N = g_i32s[ii + 4];
            oi += 1; fi += 20; ii += 6;
            WinLayerEntry *ent = win_layer_for_id(r, fl.layerId);
            if (!ent) { if ((fl.flags & 1) == 0) { oi += pOpN; fi += pF32N; ii += pI32N; } continue; }
            ent->lastFrame = r->frameCounter;
            int isCached = (fl.flags & 1) != 0;
            if (isCached || (sameVp && ent->contentGen == contentGen && ent->atlasGen == r->atlasEvictionGen)) {
                if (ent->atlasGen != r->atlasEvictionGen) {
                    if (ent->contentGen < 0) ent->contentGen = contentGen;
                    win_repack_layer_raw(r, ent, dpr);
                }
                if (!isCached) { oi += pOpN; fi += pF32N; ii += pI32N; }
            } else {
                int32_t endOi = (oi + pOpN < g_op_count) ? (oi + pOpN) : g_op_count;
                int32_t endFi = (fi + pF32N < g_f32_count) ? (fi + pF32N) : g_f32_count;
                int32_t endIi = (ii + pI32N < g_i32_count) ? (ii + pI32N) : g_i32_count;
                win_save_raw_layer(ent, oi, endOi - oi, fi, endFi - fi, ii, endIi - ii);
                int32_t preEv = r->atlasEvictionGen, pfi = fi, pii = ii;
                win_pack_ops(r, g_ops, oi, endOi, g_f32s, g_f32_count, &pfi, g_i32s, g_i32_count, &pii, g_strs, g_str_count, dpr, ent);
                if (r->atlasEvictionGen != preEv) {
                    pfi = fi; pii = ii;
                    win_pack_ops(r, g_ops, oi, endOi, g_f32s, g_f32_count, &pfi, g_i32s, g_i32_count, &pii, g_strs, g_str_count, dpr, ent);
                }
                win_upload_layer(r, ent, contentGen);
                oi = endOi; fi = endFi; ii = endIi;
            }
            win_push_frame_layer(r, fl);
        }
        for (int pass = 0; pass < 2; pass++) {
            int repacked = 0;
            for (int32_t i = 0; i < r->frameLayerCount; i++) {
                WinLayerEntry *ent = win_layer_for_id(r, r->frameLayers[i].layerId);
                if (ent && ent->atlasGen != r->atlasEvictionGen) {
                    win_repack_layer_raw(r, ent, dpr);
                    repacked = 1;
                }
            }
            if (!repacked) break;
        }
    }
    r->lastBgColor = g_bg_color; r->lastW = w; r->lastH = h; r->lastDpr = dpr;
    r->uploadedFrameSeq = g_frame_seq;
    r->replay.active = 0;
    r->replay.elastic.active = 0;
}

static void win_render_to_rtv(
    CarafeD3D11Renderer *r, ID3D11RenderTargetView *rtv, uint32_t pixW, uint32_t pixH,
    uint32_t bgColor, float w, float h, float dpr,
    int compScroll, float cx, float cy, float cw, float ch, float dy, float ty, int inOv,
    const WinElasticState *elastic
) {
    if (!r || !r->dev || !r->ctx || !rtv) return;
    float clearCol[4] = {
        ((bgColor >> 24) & 0xFF) / 255.0f,
        ((bgColor >> 16) & 0xFF) / 255.0f,
        ((bgColor >> 8) & 0xFF) / 255.0f,
        (bgColor & 0xFF) / 255.0f
    };
    r->ctx->OMSetRenderTargets(1, &rtv, NULL);
    r->ctx->ClearRenderTargetView(rtv, clearCol);

    D3D11_VIEWPORT vp = { 0.0f, 0.0f, (float)pixW, (float)pixH, 0.0f, 1.0f };
    r->ctx->RSSetViewports(1, &vp);
    r->ctx->RSSetState(r->raster);
    float bf[4] = { 0, 0, 0, 0 };
    r->ctx->OMSetBlendState(r->blend, bf, 0xFFFFFFFFu);
    r->ctx->IASetInputLayout(NULL);
    r->ctx->IASetPrimitiveTopology(D3D11_PRIMITIVE_TOPOLOGY_TRIANGLESTRIP);
    r->ctx->VSSetShader(r->vs, NULL, 0);
    r->ctx->PSSetShader(r->ps, NULL, 0);
    r->ctx->PSSetSamplers(0, 1, &r->sampler);
    ID3D11ShaderResourceView *psSrvs[4] = {
        r->atlasSrv[0] ? r->atlasSrv[0] : r->dummySrv,
        r->atlasSrv[1] ? r->atlasSrv[1] : r->dummySrv,
        r->dummySrv,
        r->atlasSrv[2] ? r->atlasSrv[2] : r->dummySrv
    };
    r->ctx->PSSetShaderResources(0, 4, psSrvs);

    float bgLum = clearCol[0] * 0.299f + clearCol[1] * 0.587f + clearCol[2] * 0.114f;
    float invDpr = dpr > 0.0f ? (1.0f / dpr) : 1.0f;
    int isCompSlide = compScroll && inOv && cw < -0.5f;
    float scR = cx + cw, scB = cy + ch;
    int hasPromOwner = 0;
    auto matchPromOwner = [&](const WinFrameLayer &f) -> bool {
        int fInOv = (f.layerId == 1) || (f.layerId >= 16 && (f.flags & 64) != 0);
        if (f.layerId < 16 || fInOv != inOv || (f.flags & 128) == 0 || f.op <= 0.001f) return false;
        if (f.bw <= 0.0f || f.bh <= 0.0f) return false;
        float lx0 = f.bx * f.sc + f.tx, ly0 = f.by * f.sc + f.ty;
        float lx1 = (f.bx + f.bw) * f.sc + f.tx, ly1 = (f.by + f.bh) * f.sc + f.ty;
        return lx0 <= cx + 0.5f && lx1 >= scR - 0.5f && ly0 <= cy + 0.5f && ly1 >= scB - 0.5f;
    };
    if (compScroll && !isCompSlide) {
        for (int32_t j = 0; j < r->frameLayerCount; j++) {
            if (matchPromOwner(r->frameLayers[j])) {
                hasPromOwner = 1; break;
            }
        }
    }

    ID3D11ShaderResourceView *boundImg = r->dummySrv;
    for (int32_t i = 0; i < r->frameLayerCount; i++) {
        WinFrameLayer fl = r->frameLayers[i];
        WinLayerEntry *ent = win_layer_for_id(r, fl.layerId);
        if (!ent || fl.op <= 0.001f || ent->count <= 0 || !ent->instSrv) continue;
        float scX = fl.scX, scY = fl.scY, scW = fl.scW, scH = fl.scH, shX = fl.shX, shY = fl.shY;
        const WinElasticState *layerElastic = NULL;
        int isOvSlide = (fl.layerId == 1 || fl.layerId >= 16 || fl.layerId == 2) && (fl.flags & 8) != 0;
        if (isOvSlide) { scX = 0.0f; scY = 0.0f; scW = -1.0f; scH = h; }
        int hasSc = ((fl.flags & 2) != 0) || isOvSlide;
        if (compScroll) {
            int layerInOv = (fl.layerId == 1) || ((fl.layerId >= 16 || fl.layerId == 2) && (fl.flags & 64) != 0);
            if (layerInOv == inOv) {
                isOvSlide = 0; hasSc = 0; scX = scY = scW = scH = shX = shY = 0;
                if (isCompSlide && (fl.layerId == 1 || fl.layerId >= 16 || fl.layerId == 2)) { isOvSlide = 1; hasSc = 1; scW = -1; scH = h; shX = dy; shY = ty; }
                else if (!isCompSlide && !hasPromOwner && (fl.layerId == 0 || fl.layerId == 1)) { hasSc = 1; scX = cx; scY = cy; scW = cw; scH = ch; shX = dy; shY = ty; layerElastic = elastic; }
                else if (!isCompSlide && hasPromOwner && matchPromOwner(fl)) {
                    hasSc = 1; scX = cx; scY = cy; scW = cw; scH = ch; shX = dy; shY = ty; layerElastic = elastic;
                }
                else if (!isCompSlide && (fl.layerId >= 16 || fl.layerId == 2) && (fl.flags & 32) != 0
                    && fl.cx >= cx - 0.5f && fl.cy >= cy - 0.5f && fl.cx + fl.cw <= scR + 0.5f && fl.cy + fl.ch <= scB + 0.5f) {
                    float eDy = (elastic && elastic->active) ? win_sample_elastic_dy(elastic, (fl.by + fl.bh * 0.5f) * fl.sc + fl.ty + dy) : 0.0f;
                    hasSc = 1; scX = cx; scY = cy; scW = cw; scH = ch; shX = dy + eDy; shY = ty;
                }
            }
        }
        float snapShX = hasSc ? (roundf(shX * dpr) * invDpr) : 0.0f;
        float snapShY = (hasSc && scW >= 0.0f && shY > -9000.0f) ? (roundf(shY * dpr) * invDpr) : shY;
        float lcw = ((fl.layerId >= 16 || fl.layerId == 2) && fl.cw > 0.0f) ? fl.cw : 0.0f;
        float snapTx = (fl.sc == 1.0f) ? (roundf(fl.tx * dpr) * invDpr) : fl.tx;
        float snapTy = (fl.sc == 1.0f) ? (roundf(fl.ty * dpr) * invDpr) : fl.ty;

        UniformsCPU uni;
        memset(&uni, 0, sizeof(uni));
        uni.viewport[0] = w; uni.viewport[1] = h;
        uni.dpr = dpr; uni.textGamma = 1.35f;
        uni.scrollClip[0] = hasSc ? scX : 0.0f; uni.scrollClip[1] = hasSc ? scY : 0.0f;
        uni.scrollClip[2] = hasSc ? scW : 0.0f; uni.scrollClip[3] = hasSc ? scH : 0.0f;
        uni.scrollShift[0] = snapShX; uni.scrollShift[1] = hasSc ? snapShY : 0.0f;
        uni.bgLum = bgLum; uni.scrollChild = (fl.flags & 32) ? 1.0f : 0.0f;
        uni.layerXf[0] = snapTx; uni.layerXf[1] = snapTy; uni.layerXf[2] = fl.sc; uni.layerXf[3] = fl.op;
        uni.layerClip[0] = lcw > 0.0f ? fl.cx : 0.0f; uni.layerClip[1] = lcw > 0.0f ? fl.cy : 0.0f;
        uni.layerClip[2] = lcw; uni.layerClip[3] = lcw > 0.0f ? fl.ch : 0.0f;
        win_pack_elastic_uniforms(&uni, (hasSc && scW > 0.0f) ? layerElastic : NULL);
        D3D11_MAPPED_SUBRESOURCE ms;
        if (SUCCEEDED(r->ctx->Map(r->cbuf, 0, D3D11_MAP_WRITE_DISCARD, 0, &ms))) {
            memcpy(ms.pData, &uni, sizeof(uni));
            r->ctx->Unmap(r->cbuf, 0);
        }
        r->ctx->VSSetConstantBuffers(0, 1, &r->cbuf);
        r->ctx->PSSetConstantBuffers(0, 1, &r->cbuf);
        r->ctx->VSSetShaderResources(4, 1, &ent->instSrv);

        int cullSc = hasSc && scW > 0.0f;
        float cullPad = (uni.elasticCount >= 0) ? 200.0f : 2.0f;
        float lscR = scX + scW, lscB = scY + scH;
        int uniOverridden = 0;
        for (int32_t bi = 0; bi < ent->batchCount; bi++) {
            UberBatchCPU b = ent->batches[bi];
            if (b.count <= 0) continue;
            int hasOc = (b.ocW > 0.0f && b.ocH > 0.0f);
            int matchesSc = cullSc && hasOc && fabsf(b.ocX - scX) <= 0.5f && fabsf(b.ocY - scY) <= 0.5f
                && fabsf(b.ocW - scW) <= 0.5f && fabsf(b.ocH - scH) <= 0.5f;
            if (cullSc && !b.hasThumb && (matchesSc || (b.minClipX >= scX - 0.5f && b.minClipY >= scY - 0.5f
                && b.maxClipR <= lscR + 0.5f && b.maxClipB <= lscB + 0.5f))
                && (b.maxY + snapShX < scY - cullPad || b.minY + snapShX > lscB + cullPad)) continue;
            int ocOut = hasOc && (b.minClipY < b.ocY - 0.5f || b.maxClipB > b.ocY + b.ocH + 0.5f);
            if (ocOut) {
                UniformsCPU u2 = uni;
                if (matchesSc) {
                    u2.scrollChild = 1.0f;
                } else {
                    float ox0 = b.ocX * u2.layerXf[2] + u2.layerXf[0], oy0 = b.ocY * u2.layerXf[2] + u2.layerXf[1];
                    float ox1 = ox0 + b.ocW * u2.layerXf[2], oy1 = oy0 + b.ocH * u2.layerXf[2];
                    if (u2.layerClip[2] > 0.0f && u2.layerClip[3] > 0.0f) {
                        if (u2.layerClip[0] > ox0) ox0 = u2.layerClip[0];
                        if (u2.layerClip[1] > oy0) oy0 = u2.layerClip[1];
                        if (u2.layerClip[0] + u2.layerClip[2] < ox1) ox1 = u2.layerClip[0] + u2.layerClip[2];
                        if (u2.layerClip[1] + u2.layerClip[3] < oy1) oy1 = u2.layerClip[1] + u2.layerClip[3];
                    }
                    if (ox1 <= ox0 || oy1 <= oy0) continue;
                    u2.layerClip[0] = ox0; u2.layerClip[1] = oy0; u2.layerClip[2] = ox1 - ox0; u2.layerClip[3] = oy1 - oy0;
                }
                if (SUCCEEDED(r->ctx->Map(r->cbuf, 0, D3D11_MAP_WRITE_DISCARD, 0, &ms))) {
                    memcpy(ms.pData, &u2, sizeof(u2));
                    r->ctx->Unmap(r->cbuf, 0);
                }
                uniOverridden = 1;
            } else if (uniOverridden) {
                if (SUCCEEDED(r->ctx->Map(r->cbuf, 0, D3D11_MAP_WRITE_DISCARD, 0, &ms))) {
                    memcpy(ms.pData, &uni, sizeof(uni));
                    r->ctx->Unmap(r->cbuf, 0);
                }
                uniOverridden = 0;
            }
            ID3D11ShaderResourceView *wantImg = (b.imgIdx >= 0 && b.imgIdx < ent->imgSrvCount) ? ent->imgSrvs[b.imgIdx] : r->dummySrv;
            if (wantImg != boundImg) {
                r->ctx->PSSetShaderResources(2, 1, &wantImg);
                boundImg = wantImg;
            }
            r->ctx->DrawInstanced(4, (UINT)b.count, 0, (UINT)b.start);
        }
    }
}

static CarafeD3D11Renderer *win_renderer_create(HWND hwnd, uint32_t initW, uint32_t initH) {
    CarafeD3D11Renderer *r = (CarafeD3D11Renderer *)calloc(1, sizeof(CarafeD3D11Renderer));
    if (!r) return NULL;
    D3D_FEATURE_LEVEL fl = D3D_FEATURE_LEVEL_11_0;
    UINT flags = D3D11_CREATE_DEVICE_BGRA_SUPPORT;
    HRESULT hr = D3D11CreateDevice(NULL, D3D_DRIVER_TYPE_HARDWARE, NULL, flags, &fl, 1, D3D11_SDK_VERSION, &r->dev, NULL, &r->ctx);
    if (FAILED(hr)) {
        // Automatic WARP fallback for headless Windows CI / VM runners without hardware GPU.
        hr = D3D11CreateDevice(NULL, D3D_DRIVER_TYPE_WARP, NULL, flags, &fl, 1, D3D11_SDK_VERSION, &r->dev, NULL, &r->ctx);
    }
    if (FAILED(hr) || !r->dev || !r->ctx) {
        fprintf(stderr, "carafe: D3D11CreateDevice failed (0x%08lx)\n", (unsigned long)hr);
        free(r);
        return NULL;
    }

    ID3DBlob *vsBlob = NULL, *psBlob = NULL, *errBlob = NULL;
    hr = D3DCompile(kCarafeHlslShaders, strlen(kCarafeHlslShaders), "carafe_uber.hlsl", NULL, NULL,
                    "uber_vs", "vs_5_0", D3DCOMPILE_OPTIMIZATION_LEVEL3, 0, &vsBlob, &errBlob);
    if (FAILED(hr)) {
        fprintf(stderr, "carafe: HLSL VS compile failed: %s\n", errBlob ? (const char *)errBlob->GetBufferPointer() : "");
        if (errBlob) errBlob->Release();
        free(r); return NULL;
    }
    if (errBlob) { errBlob->Release(); errBlob = NULL; }
    hr = D3DCompile(kCarafeHlslShaders, strlen(kCarafeHlslShaders), "carafe_uber.hlsl", NULL, NULL,
                    "uber_fs", "ps_5_0", D3DCOMPILE_OPTIMIZATION_LEVEL3, 0, &psBlob, &errBlob);
    if (FAILED(hr)) {
        fprintf(stderr, "carafe: HLSL PS compile failed: %s\n", errBlob ? (const char *)errBlob->GetBufferPointer() : "");
        if (errBlob) errBlob->Release();
        vsBlob->Release(); free(r); return NULL;
    }
    if (errBlob) errBlob->Release();

    r->dev->CreateVertexShader(vsBlob->GetBufferPointer(), vsBlob->GetBufferSize(), NULL, &r->vs);
    r->dev->CreatePixelShader(psBlob->GetBufferPointer(), psBlob->GetBufferSize(), NULL, &r->ps);
    vsBlob->Release(); psBlob->Release();

    D3D11_BLEND_DESC bd = {};
    bd.RenderTarget[0].BlendEnable = TRUE;
    bd.RenderTarget[0].SrcBlend = D3D11_BLEND_ONE;
    bd.RenderTarget[0].DestBlend = D3D11_BLEND_INV_SRC_ALPHA;
    bd.RenderTarget[0].BlendOp = D3D11_BLEND_OP_ADD;
    bd.RenderTarget[0].SrcBlendAlpha = D3D11_BLEND_ONE;
    bd.RenderTarget[0].DestBlendAlpha = D3D11_BLEND_INV_SRC_ALPHA;
    bd.RenderTarget[0].BlendOpAlpha = D3D11_BLEND_OP_ADD;
    bd.RenderTarget[0].RenderTargetWriteMask = D3D11_COLOR_WRITE_ENABLE_ALL;
    r->dev->CreateBlendState(&bd, &r->blend);

    D3D11_RASTERIZER_DESC rd = {};
    rd.FillMode = D3D11_FILL_SOLID; rd.CullMode = D3D11_CULL_NONE;
    r->dev->CreateRasterizerState(&rd, &r->raster);

    D3D11_SAMPLER_DESC sd = {};
    sd.Filter = D3D11_FILTER_MIN_MAG_MIP_LINEAR;
    sd.AddressU = sd.AddressV = sd.AddressW = D3D11_TEXTURE_ADDRESS_CLAMP;
    r->dev->CreateSamplerState(&sd, &r->sampler);

    D3D11_BUFFER_DESC cbd = {};
    cbd.ByteWidth = sizeof(UniformsCPU);
    cbd.Usage = D3D11_USAGE_DYNAMIC;
    cbd.BindFlags = D3D11_BIND_CONSTANT_BUFFER;
    cbd.CPUAccessFlags = D3D11_CPU_ACCESS_WRITE;
    r->dev->CreateBuffer(&cbd, NULL, &r->cbuf);

    D3D11_TEXTURE2D_DESC dtd = {};
    dtd.Width = 1; dtd.Height = 1; dtd.MipLevels = 1; dtd.ArraySize = 1;
    dtd.Format = DXGI_FORMAT_B8G8R8A8_UNORM; dtd.SampleDesc.Count = 1;
    dtd.Usage = D3D11_USAGE_IMMUTABLE; dtd.BindFlags = D3D11_BIND_SHADER_RESOURCE;
    uint32_t zeroPx = 0;
    D3D11_SUBRESOURCE_DATA dinit = { &zeroPx, 4, 0 };
    r->dev->CreateTexture2D(&dtd, &dinit, &r->dummyTex);
    r->dev->CreateShaderResourceView(r->dummyTex, NULL, &r->dummySrv);

    win_create_atlas_page(r, 0);
    r->glyphTables[0] = (WinGlyphSlot *)calloc(CARAFE_GLYPH_SLOTS, sizeof(WinGlyphSlot));
    r->atlasGen = 1; r->atlasEvictionGen = 1;
    r->cachedDpr = g_cur_dpr > 0.0f ? g_cur_dpr : 1.0f;
    r->instScratchCap = 512;
    r->instScratch = (UberInstCPU *)malloc(sizeof(UberInstCPU) * (size_t)r->instScratchCap);

    if (hwnd) {
        IDXGIDevice *dxgiDev = NULL;
        IDXGIAdapter *adapter = NULL;
        IDXGIFactory2 *factory = NULL;
        if (SUCCEEDED(r->dev->QueryInterface(IID_PPV_ARGS(&dxgiDev))) && dxgiDev) {
            if (SUCCEEDED(dxgiDev->GetAdapter(&adapter)) && adapter) {
                if (SUCCEEDED(adapter->GetParent(IID_PPV_ARGS(&factory))) && factory) {
                    DXGI_SWAP_CHAIN_DESC1 scd = {};
                    scd.Width = initW > 0 ? initW : 1;
                    scd.Height = initH > 0 ? initH : 1;
                    scd.Format = DXGI_FORMAT_B8G8R8A8_UNORM;
                    scd.SampleDesc.Count = 1;
                    scd.BufferUsage = DXGI_USAGE_RENDER_TARGET_OUTPUT;
                    scd.BufferCount = 2;
                    scd.SwapEffect = DXGI_SWAP_EFFECT_FLIP_DISCARD;
                    if (SUCCEEDED(factory->CreateSwapChainForHwnd(r->dev, hwnd, &scd, NULL, NULL, &r->swapChain)) && r->swapChain) {
                        factory->MakeWindowAssociation(hwnd, DXGI_MWA_NO_ALT_ENTER);
                        ID3D11Texture2D *bb = NULL;
                        if (SUCCEEDED(r->swapChain->GetBuffer(0, IID_PPV_ARGS(&bb))) && bb) {
                            r->dev->CreateRenderTargetView(bb, NULL, &r->rtv);
                            bb->Release();
                            r->scW = scd.Width; r->scH = scd.Height;
                        }
                    }
                    factory->Release();
                }
                adapter->Release();
            }
            dxgiDev->Release();
        }
    }
    return r;
}

static void win_renderer_resize(CarafeD3D11Renderer *r, uint32_t w, uint32_t h) {
    if (!r || !r->swapChain || w == 0 || h == 0) return;
    if (r->scW == w && r->scH == h && r->rtv) return;
    r->ctx->OMSetRenderTargets(0, NULL, NULL);
    if (r->rtv) { r->rtv->Release(); r->rtv = NULL; }
    if (SUCCEEDED(r->swapChain->ResizeBuffers(0, w, h, DXGI_FORMAT_UNKNOWN, 0))) {
        ID3D11Texture2D *bb = NULL;
        if (SUCCEEDED(r->swapChain->GetBuffer(0, IID_PPV_ARGS(&bb))) && bb) {
            r->dev->CreateRenderTargetView(bb, NULL, &r->rtv);
            bb->Release();
            r->scW = w; r->scH = h;
        }
    }
}

static int win_render_offscreen_png(const char *outPath, float w, float h, float dpr) {
    win_ensure_dwrite_d2d_wic();
    CarafeD3D11Renderer *r = g_renderer ? g_renderer : win_renderer_create(NULL, 0, 0);
    if (!r) return 1;
    g_renderer = r;

    uint32_t pxW = (uint32_t)ceilf(w * dpr);
    uint32_t pxH = (uint32_t)ceilf(h * dpr);
    D3D11_TEXTURE2D_DESC td = {};
    td.Width = pxW; td.Height = pxH; td.MipLevels = 1; td.ArraySize = 1;
    td.Format = DXGI_FORMAT_B8G8R8A8_UNORM; td.SampleDesc.Count = 1;
    td.Usage = D3D11_USAGE_DEFAULT; td.BindFlags = D3D11_BIND_RENDER_TARGET;
    ID3D11Texture2D *rtTex = NULL;
    ID3D11RenderTargetView *rtv = NULL;
    if (FAILED(r->dev->CreateTexture2D(&td, NULL, &rtTex)) || !rtTex) return 1;
    if (FAILED(r->dev->CreateRenderTargetView(rtTex, NULL, &rtv)) || !rtv) { rtTex->Release(); return 1; }

    win_upload_captured_frame(r, w, h, dpr);
    win_render_to_rtv(r, rtv, pxW, pxH, r->lastBgColor, w, h, dpr, 0, 0, 0, 0, 0, 0, 0, 0, NULL);

    D3D11_TEXTURE2D_DESC std = td;
    std.Usage = D3D11_USAGE_STAGING; std.BindFlags = 0; std.CPUAccessFlags = D3D11_CPU_ACCESS_READ;
    ID3D11Texture2D *stg = NULL;
    int rc = 1;
    if (SUCCEEDED(r->dev->CreateTexture2D(&std, NULL, &stg)) && stg) {
        r->ctx->CopyResource(stg, rtTex);
        D3D11_MAPPED_SUBRESOURCE ms;
        if (SUCCEEDED(r->ctx->Map(stg, 0, D3D11_MAP_READ, 0, &ms))) {
            wchar_t *wout = win_utf8_to_wide(outPath, -1, NULL);
            if (g_wic && wout) {
                IWICStream *stream = NULL;
                if (SUCCEEDED(g_wic->CreateStream(&stream)) && stream) {
                    if (SUCCEEDED(stream->InitializeFromFilename(wout, GENERIC_WRITE))) {
                        IWICBitmapEncoder *enc = NULL;
                        if (SUCCEEDED(g_wic->CreateEncoder(GUID_ContainerFormatPng, NULL, &enc)) && enc) {
                            if (SUCCEEDED(enc->Initialize(stream, WICBitmapEncoderNoCache))) {
                                IWICBitmapFrameEncode *frame = NULL;
                                if (SUCCEEDED(enc->CreateNewFrame(&frame, NULL)) && frame) {
                                    if (SUCCEEDED(frame->Initialize(NULL)) &&
                                        SUCCEEDED(frame->SetSize(pxW, pxH))) {
                                        WICPixelFormatGUID pf = GUID_WICPixelFormat32bppBGRA;
                                        frame->SetPixelFormat(&pf);
                                        if (SUCCEEDED(frame->WritePixels(pxH, ms.RowPitch, ms.RowPitch * pxH, (BYTE *)ms.pData)) &&
                                            SUCCEEDED(frame->Commit()) &&
                                            SUCCEEDED(enc->Commit())) {
                                            rc = 0;
                                        }
                                    }
                                    frame->Release();
                                }
                            }
                            enc->Release();
                        }
                    }
                    stream->Release();
                }
            }
            free(wout);
            r->ctx->Unmap(stg, 0);
        }
        stg->Release();
    }
    rtv->Release();
    rtTex->Release();
    return rc;
}

// ============================================================================
// Async WinHTTP, Streaming SSE, File Handles, Timers, Clipboard, OS Hooks
// ============================================================================

#define MAX_ACTIVE_HTTP 128
#define MAX_ACTIVE_SSE  32
#define MAX_FILE_HANDLES 128

typedef struct {
    int used;
    int32_t reqId;
    HINTERNET hReq;
    int aborted;
} HttpSlot;

typedef struct {
    int used;
    int32_t subId;
    HINTERNET hReq;
    volatile LONG closed;
} SseSlot;

typedef struct {
    int used;
    int32_t id;
    char *path;
} FileHandleSlot;

static SRWLOCK g_http_mu = SRWLOCK_INIT;
static HttpSlot g_http_slots[MAX_ACTIVE_HTTP];
static SseSlot  g_sse_slots[MAX_ACTIVE_SSE];
static SRWLOCK g_fh_mu = SRWLOCK_INIT;
static FileHandleSlot g_fh_slots[MAX_FILE_HANDLES];
static int32_t g_next_fh_id = 1;

static int32_t win_register_file_handle(const char *path) {
    if (!path || !*path) return 0;
    AcquireSRWLockExclusive(&g_fh_mu);
    for (int i = 0; i < MAX_FILE_HANDLES; i++) {
        if (!g_fh_slots[i].used) {
            int32_t hid = g_next_fh_id++;
            if (g_next_fh_id <= 0) g_next_fh_id = 1;
            g_fh_slots[i].used = 1;
            g_fh_slots[i].id = hid;
            g_fh_slots[i].path = win_strdup(path);
            ReleaseSRWLockExclusive(&g_fh_mu);
            return hid;
        }
    }
    ReleaseSRWLockExclusive(&g_fh_mu);
    return 0;
}

static char *win_lookup_file_handle_dup(int32_t hid) {
    AcquireSRWLockShared(&g_fh_mu);
    for (int i = 0; i < MAX_FILE_HANDLES; i++) {
        if (g_fh_slots[i].used && g_fh_slots[i].id == hid) {
            char *p = win_strdup(g_fh_slots[i].path);
            ReleaseSRWLockShared(&g_fh_mu);
            return p;
        }
    }
    ReleaseSRWLockShared(&g_fh_mu);
    return NULL;
}

typedef struct {
    int32_t reqId;
    int isImage;
    char *method;
    char *url;
    char *headersJson;
    uint8_t *body;
    size_t bodyLen;
} HttpThreadArg;

static void win_add_json_headers(HINTERNET hReq, const char *json) {
    if (!json || !*json) return;
    const char *p = json;
    while (*p) {
        const char *k1 = strchr(p, '"'); if (!k1) break;
        const char *k2 = strchr(k1 + 1, '"'); if (!k2) break;
        const char *colon = strchr(k2 + 1, ':'); if (!colon) break;
        const char *v1 = strchr(colon + 1, '"'); if (!v1) break;
        const char *v2 = v1 + 1;
        while (*v2 && !(*v2 == '"' && v2[-1] != '\\')) v2++;
        if (*v2 != '"') break;
        size_t kl = (size_t)(k2 - (k1 + 1)), vl = (size_t)(v2 - (v1 + 1));
        char *line = (char *)malloc(kl + vl + 8);
        if (line) {
            memcpy(line, k1 + 1, kl);
            line[kl] = ':'; line[kl + 1] = ' ';
            memcpy(line + kl + 2, v1 + 1, vl);
            line[kl + 2 + vl] = '\r'; line[kl + 3 + vl] = '\n'; line[kl + 4 + vl] = '\0';
            wchar_t *wline = win_utf8_to_wide(line, -1, NULL);
            if (wline) {
                WinHttpAddRequestHeaders(hReq, wline, (DWORD)-1, WINHTTP_ADDREQ_FLAG_ADD | WINHTTP_ADDREQ_FLAG_REPLACE);
                free(wline);
            }
            free(line);
        }
        p = v2 + 1;
    }
}

static DWORD WINAPI win_http_thread(LPVOID lp) {
    HttpThreadArg *a = (HttpThreadArg *)lp;
    int32_t status = 0;
    uint8_t *respBuf = NULL;
    size_t respLen = 0, respCap = 0;
    int aborted = 0;

    wchar_t *wurl = win_utf8_to_wide(a->url, -1, NULL);
    wchar_t *wmeth = win_utf8_to_wide(a->method ? a->method : "GET", -1, NULL);
    URL_COMPONENTS uc = {};
    uc.dwStructSize = sizeof(uc);
    wchar_t host[256] = {};
    wchar_t path[2048] = {};
    uc.lpszHostName = host; uc.dwHostNameLength = 256;
    uc.lpszUrlPath = path; uc.dwUrlPathLength = 2048;

    HINTERNET hSess = NULL, hConn = NULL, hReq = NULL;
    if (wurl && WinHttpCrackUrl(wurl, 0, 0, &uc)) {
        hSess = WinHttpOpen(L"Carafe/1.0", WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY, NULL, NULL, 0);
        if (hSess) {
            hConn = WinHttpConnect(hSess, host, uc.nPort, 0);
            if (hConn) {
                DWORD flags = (uc.nScheme == INTERNET_SCHEME_HTTPS) ? WINHTTP_FLAG_SECURE : 0;
                hReq = WinHttpOpenRequest(hConn, wmeth ? wmeth : L"GET", path[0] ? path : L"/", NULL, NULL, NULL, flags);
                if (hReq) {
                    if (!a->isImage) {
                        AcquireSRWLockExclusive(&g_http_mu);
                        for (int i = 0; i < MAX_ACTIVE_HTTP; i++) {
                            if (g_http_slots[i].used && g_http_slots[i].reqId == a->reqId) {
                                if (g_http_slots[i].aborted) aborted = 1;
                                else g_http_slots[i].hReq = hReq;
                                break;
                            }
                        }
                        ReleaseSRWLockExclusive(&g_http_mu);
                    }
                    if (!aborted) {
                        win_add_json_headers(hReq, a->headersJson);
                        BOOL sent = WinHttpSendRequest(
                            hReq, WINHTTP_NO_ADDITIONAL_HEADERS, 0,
                            a->bodyLen > 0 ? a->body : WINHTTP_NO_REQUEST_DATA,
                            (DWORD)a->bodyLen, (DWORD)a->bodyLen, 0
                        );
                        if (sent && WinHttpReceiveResponse(hReq, NULL)) {
                            DWORD sc = 0, scSz = sizeof(sc);
                            if (WinHttpQueryHeaders(hReq, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER, NULL, &sc, &scSz, NULL)) {
                                status = (int32_t)sc;
                            }
                            for (;;) {
                                DWORD avail = 0;
                                if (!WinHttpQueryDataAvailable(hReq, &avail) || avail == 0) break;
                                if (respLen + avail + 1 > respCap) {
                                    respCap = (respLen + avail + 1) * 2 + 4096;
                                    respBuf = (uint8_t *)realloc(respBuf, respCap);
                                    if (!respBuf) break;
                                }
                                DWORD rd = 0;
                                if (!WinHttpReadData(hReq, respBuf + respLen, avail, &rd) || rd == 0) break;
                                respLen += (size_t)rd;
                            }
                        }
                    }
                }
            }
        }
    }

    if (!a->isImage) {
        AcquireSRWLockExclusive(&g_http_mu);
        for (int i = 0; i < MAX_ACTIVE_HTTP; i++) {
            if (g_http_slots[i].used && g_http_slots[i].reqId == a->reqId) {
                if (g_http_slots[i].aborted) aborted = 1;
                g_http_slots[i].used = 0;
                g_http_slots[i].hReq = NULL;
                break;
            }
        }
        ReleaseSRWLockExclusive(&g_http_mu);
    }

    if (hReq) WinHttpCloseHandle(hReq);
    if (hConn) WinHttpCloseHandle(hConn);
    if (hSess) WinHttpCloseHandle(hSess);
    free(wurl); free(wmeth);

    if (!aborted) {
        AsyncMsg *m = (AsyncMsg *)calloc(1, sizeof(AsyncMsg));
        if (m) {
            if (a->isImage) {
                m->kind = (status >= 200 && status < 300 && respBuf && respLen > 0) ? ASYNC_IMG_DATA : ASYNC_IMG_FAIL;
                m->s1 = win_strdup(a->url);
                m->bytes = respBuf; m->byteLen = respLen;
                respBuf = NULL;
            } else {
                m->kind = ASYNC_HTTP_RESP;
                m->id = a->reqId;
                m->status = status;
                if (respBuf) { respBuf[respLen] = 0; m->s1 = (char *)respBuf; respBuf = NULL; }
                else m->s1 = win_strdup(status == 0 ? "network error" : "");
            }
            win_post_async(m);
        }
    }
    free(respBuf);
    free(a->method); free(a->url); free(a->headersJson); free(a->body); free(a);
    return 0;
}

static void win_start_http_image_fetch(const char *url) {
    HttpThreadArg *a = (HttpThreadArg *)calloc(1, sizeof(HttpThreadArg));
    if (!a) return;
    a->isImage = 1; a->method = win_strdup("GET"); a->url = win_strdup(url);
    HANDLE th = CreateThread(NULL, 0, win_http_thread, a, 0, NULL);
    if (th) CloseHandle(th); else { free(a->method); free(a->url); free(a); }
}

static void win_http_dispatch(int32_t reqId, const char *method, const char *url, const char *headersJson, const uint8_t *body, size_t bodyLen) {
    AcquireSRWLockExclusive(&g_http_mu);
    for (int i = 0; i < MAX_ACTIVE_HTTP; i++) {
        if (!g_http_slots[i].used) {
            g_http_slots[i].used = 1;
            g_http_slots[i].reqId = reqId;
            g_http_slots[i].hReq = NULL;
            g_http_slots[i].aborted = 0;
            break;
        }
    }
    ReleaseSRWLockExclusive(&g_http_mu);

    HttpThreadArg *a = (HttpThreadArg *)calloc(1, sizeof(HttpThreadArg));
    if (!a) return;
    a->reqId = reqId;
    a->method = win_strdup(method ? method : "GET");
    a->url = win_strdup(url ? url : "");
    a->headersJson = win_strdup(headersJson ? headersJson : "");
    if (body && bodyLen > 0) {
        a->body = (uint8_t *)malloc(bodyLen);
        if (a->body) { memcpy(a->body, body, bodyLen); a->bodyLen = bodyLen; }
    }
    HANDLE th = CreateThread(NULL, 0, win_http_thread, a, 0, NULL);
    if (th) CloseHandle(th);
    else { free(a->method); free(a->url); free(a->headersJson); free(a->body); free(a); }
}

typedef struct { int32_t subId; char *url; } SseThreadArg;

static DWORD WINAPI win_sse_thread(LPVOID lp) {
    SseThreadArg *a = (SseThreadArg *)lp;
    wchar_t *wurl = win_utf8_to_wide(a->url, -1, NULL);
    URL_COMPONENTS uc = {};
    uc.dwStructSize = sizeof(uc);
    wchar_t host[256] = {}, path[2048] = {};
    uc.lpszHostName = host; uc.dwHostNameLength = 256;
    uc.lpszUrlPath = path; uc.dwUrlPathLength = 2048;

    HINTERNET hSess = NULL, hConn = NULL, hReq = NULL;
    int slotIdx = -1;
    AcquireSRWLockExclusive(&g_http_mu);
    for (int i = 0; i < MAX_ACTIVE_SSE; i++) {
        if (g_sse_slots[i].used && g_sse_slots[i].subId == a->subId) { slotIdx = i; break; }
    }
    ReleaseSRWLockExclusive(&g_http_mu);

    if (wurl && slotIdx >= 0 && WinHttpCrackUrl(wurl, 0, 0, &uc)) {
        hSess = WinHttpOpen(L"Carafe/1.0", WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY, NULL, NULL, 0);
        if (hSess) {
            WinHttpSetTimeouts(hSess, 10000, 10000, 30000, 3600000);
            hConn = WinHttpConnect(hSess, host, uc.nPort, 0);
            if (hConn) {
                DWORD flags = (uc.nScheme == INTERNET_SCHEME_HTTPS) ? WINHTTP_FLAG_SECURE : 0;
                hReq = WinHttpOpenRequest(hConn, L"GET", path[0] ? path : L"/", NULL, NULL, NULL, flags);
                if (hReq) {
                    AcquireSRWLockExclusive(&g_http_mu);
                    g_sse_slots[slotIdx].hReq = hReq;
                    ReleaseSRWLockExclusive(&g_http_mu);
                    WinHttpAddRequestHeaders(hReq, L"Accept: text/event-stream\r\n", (DWORD)-1, WINHTTP_ADDREQ_FLAG_ADD);
                    if (WinHttpSendRequest(hReq, NULL, 0, NULL, 0, 0, 0) && WinHttpReceiveResponse(hReq, NULL)) {
                        char buf[4096];
                        while (InterlockedCompareExchange(&g_sse_slots[slotIdx].closed, 0, 0) == 0) {
                            DWORD rd = 0;
                            if (!WinHttpReadData(hReq, buf, sizeof(buf) - 1, &rd) || rd == 0) break;
                            buf[rd] = '\0';
                            AsyncMsg *m = (AsyncMsg *)calloc(1, sizeof(AsyncMsg));
                            if (m) {
                                m->kind = ASYNC_SSE_CHUNK;
                                m->id = a->subId;
                                m->s1 = win_strdup(buf);
                                win_post_async(m);
                            }
                        }
                    }
                }
            }
        }
    }

    int wasClosed = 0;
    AcquireSRWLockExclusive(&g_http_mu);
    if (slotIdx >= 0 && g_sse_slots[slotIdx].used && g_sse_slots[slotIdx].subId == a->subId) {
        wasClosed = g_sse_slots[slotIdx].closed != 0;
        g_sse_slots[slotIdx].used = 0;
        g_sse_slots[slotIdx].hReq = NULL;
    }
    ReleaseSRWLockExclusive(&g_http_mu);

    if (hReq) WinHttpCloseHandle(hReq);
    if (hConn) WinHttpCloseHandle(hConn);
    if (hSess) WinHttpCloseHandle(hSess);
    free(wurl);

    if (!wasClosed) {
        AsyncMsg *m = (AsyncMsg *)calloc(1, sizeof(AsyncMsg));
        if (m) { m->kind = ASYNC_SSE_ERR; m->id = a->subId; m->s1 = win_strdup("sse closed"); win_post_async(m); }
    }
    free(a->url); free(a);
    return 0;
}

typedef struct { int32_t reqId; int multiple; int32_t maxBytes; } PickThreadArg;

static DWORD WINAPI win_pick_files_thread(LPVOID lp) {
    PickThreadArg *a = (PickThreadArg *)lp;
    wchar_t fileBuf[32768] = {};
    OPENFILENAMEW ofn = {};
    ofn.lStructSize = sizeof(ofn);
    ofn.hwndOwner = g_hwnd;
    ofn.lpstrFilter = L"All Files\0*.*\0";
    ofn.lpstrFile = fileBuf;
    ofn.nMaxFile = 32768;
    ofn.Flags = OFN_FILEMUSTEXIST | OFN_EXPLORER | (a->multiple ? OFN_ALLOWMULTISELECT : 0);

    if (!GetOpenFileNameW(&ofn)) {
        AsyncMsg *m = (AsyncMsg *)calloc(1, sizeof(AsyncMsg));
        if (m) {
            m->kind = ASYNC_FILE_PICK; m->id = a->reqId; m->extra = 0;
            m->s1 = win_strdup(""); m->s2 = win_strdup(""); m->s3 = win_strdup("cancelled");
            win_post_async(m);
        }
        free(a);
        return 0;
    }

    auto processOne = [&](const wchar_t *fullW) {
        WIN32_FILE_ATTRIBUTE_DATA fad;
        int32_t size = 0;
        int32_t hid = 0;
        const char *err = "";
        if (!GetFileAttributesExW(fullW, GetFileExInfoStandard, &fad) || (fad.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY)) {
            err = "read failed";
        } else {
            uint64_t fsz = ((uint64_t)fad.nFileSizeHigh << 32) | fad.nFileSizeLow;
            size = (fsz > (uint64_t)INT32_MAX) ? INT32_MAX : (int32_t)fsz;
            if (a->maxBytes >= 0 && fsz > (uint64_t)a->maxBytes) {
                err = "file exceeds size limit";
            } else {
                wchar_t tmpDir[MAX_PATH], tmpFile[MAX_PATH];
                if (GetTempPathW(MAX_PATH, tmpDir) && GetTempFileNameW(tmpDir, L"crf", 0, tmpFile)) {
                    if (CopyFileW(fullW, tmpFile, FALSE)) {
                        char *tmpUtf8 = win_wide_to_utf8(tmpFile, -1, NULL);
                        if (tmpUtf8) { hid = win_register_file_handle(tmpUtf8); free(tmpUtf8); }
                    }
                    if (!hid) { DeleteFileW(tmpFile); err = "read failed"; }
                } else err = "read failed";
            }
        }
        const wchar_t *baseW = PathFindFileNameW(fullW);
        char *nameUtf8 = win_wide_to_utf8(baseW ? baseW : fullW, -1, NULL);
        AsyncMsg *m = (AsyncMsg *)calloc(1, sizeof(AsyncMsg));
        if (m) {
            m->kind = ASYNC_FILE_PICK; m->id = a->reqId; m->status = size; m->extra = hid;
            m->s1 = nameUtf8 ? nameUtf8 : win_strdup("");
            m->s2 = win_strdup("application/octet-stream");
            m->s3 = win_strdup(err);
            win_post_async(m);
        } else free(nameUtf8);
    };

    size_t firstLen = wcslen(fileBuf);
    if (fileBuf[firstLen + 1] == 0) {
        processOne(fileBuf);
    } else {
        const wchar_t *dir = fileBuf;
        const wchar_t *p = fileBuf + firstLen + 1;
        while (*p) {
            wchar_t full[MAX_PATH * 2];
            _snwprintf(full, MAX_PATH * 2, L"%s\\%s", dir, p);
            processOne(full);
            p += wcslen(p) + 1;
        }
    }
    free(a);
    return 0;
}

typedef struct { int32_t reqId; int32_t flags; char *title; char *suggestedName; } PathDialogArg;

static DWORD WINAPI win_open_path_dialog_thread(LPVOID lp) {
    PathDialogArg *a = (PathDialogArg *)lp;
    int multiple = (a->flags & 1) != 0;
    int dirsOnly = (a->flags & 2) != 0;
    wchar_t *wTitle = (a->title && a->title[0]) ? win_utf8_to_wide(a->title, -1, NULL) : NULL;

    if (dirsOnly) {
        CoInitializeEx(NULL, COINIT_APARTMENTTHREADED);
        BROWSEINFOW bi = {};
        bi.hwndOwner = g_hwnd;
        bi.lpszTitle = wTitle ? wTitle : L"Open Folder";
        bi.ulFlags = BIF_RETURNONLYFSDIRS | BIF_NEWDIALOGSTYLE | BIF_USENEWUI;
        PIDLIST_ABSOLUTE pidl = SHBrowseForFolderW(&bi);
        wchar_t dirBuf[MAX_PATH * 2] = {};
        if (pidl && SHGetPathFromIDListW(pidl, dirBuf)) {
            char *u8 = win_wide_to_utf8(dirBuf, -1, NULL);
            AsyncMsg *m = (AsyncMsg *)calloc(1, sizeof(AsyncMsg));
            if (m) {
                m->kind = ASYNC_PATH_DIALOG; m->id = a->reqId; m->extra = 1;
                m->s1 = u8 ? u8 : win_strdup(""); m->s3 = win_strdup("");
                win_post_async(m);
            } else free(u8);
        } else {
            AsyncMsg *m = (AsyncMsg *)calloc(1, sizeof(AsyncMsg));
            if (m) {
                m->kind = ASYNC_PATH_DIALOG; m->id = a->reqId; m->extra = 1;
                m->s1 = win_strdup(""); m->s3 = win_strdup("cancelled");
                win_post_async(m);
            }
        }
        if (pidl) CoTaskMemFree(pidl);
        CoUninitialize();
        free(wTitle); free(a->title); free(a->suggestedName); free(a);
        return 0;
    }

    wchar_t fileBuf[32768] = {};
    OPENFILENAMEW ofn = {};
    ofn.lStructSize = sizeof(ofn);
    ofn.hwndOwner = g_hwnd;
    ofn.lpstrFilter = L"All Files\0*.*\0";
    ofn.lpstrFile = fileBuf;
    ofn.nMaxFile = 32768;
    ofn.lpstrTitle = wTitle;
    ofn.Flags = OFN_FILEMUSTEXIST | OFN_EXPLORER | (multiple ? OFN_ALLOWMULTISELECT : 0);

    if (!GetOpenFileNameW(&ofn)) {
        AsyncMsg *m = (AsyncMsg *)calloc(1, sizeof(AsyncMsg));
        if (m) {
            m->kind = ASYNC_PATH_DIALOG; m->id = a->reqId; m->extra = 1;
            m->s1 = win_strdup(""); m->s3 = win_strdup("cancelled");
            win_post_async(m);
        }
        free(wTitle); free(a->title); free(a->suggestedName); free(a);
        return 0;
    }

    size_t firstLen = wcslen(fileBuf);
    if (fileBuf[firstLen + 1] == 0) {
        char *u8 = win_wide_to_utf8(fileBuf, -1, NULL);
        AsyncMsg *m = (AsyncMsg *)calloc(1, sizeof(AsyncMsg));
        if (m) {
            m->kind = ASYNC_PATH_DIALOG; m->id = a->reqId; m->extra = 1;
            m->s1 = u8 ? u8 : win_strdup(""); m->s3 = win_strdup("");
            win_post_async(m);
        } else free(u8);
    } else {
        const wchar_t *dir = fileBuf;
        const wchar_t *p = fileBuf + firstLen + 1;
        while (*p) {
            const wchar_t *next = p + wcslen(p) + 1;
            wchar_t full[MAX_PATH * 2];
            _snwprintf(full, MAX_PATH * 2, L"%s\\%s", dir, p);
            char *u8 = win_wide_to_utf8(full, -1, NULL);
            AsyncMsg *m = (AsyncMsg *)calloc(1, sizeof(AsyncMsg));
            if (m) {
                m->kind = ASYNC_PATH_DIALOG; m->id = a->reqId; m->extra = (*next == 0) ? 1 : 0;
                m->s1 = u8 ? u8 : win_strdup(""); m->s3 = win_strdup("");
                win_post_async(m);
            } else free(u8);
            p = next;
        }
    }
    free(wTitle); free(a->title); free(a->suggestedName); free(a);
    return 0;
}

static DWORD WINAPI win_save_path_dialog_thread(LPVOID lp) {
    PathDialogArg *a = (PathDialogArg *)lp;
    wchar_t fileBuf[32768] = {};
    if (a->suggestedName && a->suggestedName[0]) {
        wchar_t *wName = win_utf8_to_wide(a->suggestedName, -1, NULL);
        if (wName) {
            wcsncpy(fileBuf, wName, 32767);
            fileBuf[32767] = 0;
            free(wName);
        }
    }
    wchar_t *wTitle = (a->title && a->title[0]) ? win_utf8_to_wide(a->title, -1, NULL) : NULL;
    OPENFILENAMEW ofn = {};
    ofn.lStructSize = sizeof(ofn);
    ofn.hwndOwner = g_hwnd;
    ofn.lpstrFilter = L"All Files\0*.*\0";
    ofn.lpstrFile = fileBuf;
    ofn.nMaxFile = 32768;
    ofn.lpstrTitle = wTitle;
    ofn.Flags = OFN_OVERWRITEPROMPT | OFN_EXPLORER | OFN_PATHMUSTEXIST;

    if (!GetSaveFileNameW(&ofn)) {
        AsyncMsg *m = (AsyncMsg *)calloc(1, sizeof(AsyncMsg));
        if (m) {
            m->kind = ASYNC_PATH_DIALOG; m->id = a->reqId; m->extra = 1;
            m->s1 = win_strdup(""); m->s3 = win_strdup("cancelled");
            win_post_async(m);
        }
    } else {
        char *u8 = win_wide_to_utf8(fileBuf, -1, NULL);
        AsyncMsg *m = (AsyncMsg *)calloc(1, sizeof(AsyncMsg));
        if (m) {
            m->kind = ASYNC_PATH_DIALOG; m->id = a->reqId; m->extra = 1;
            m->s1 = u8 ? u8 : win_strdup(""); m->s3 = win_strdup("");
            win_post_async(m);
        } else free(u8);
    }
    free(wTitle); free(a->title); free(a->suggestedName); free(a);
    return 0;
}

typedef struct { int used; int32_t id; int repeat; } WinTimerEntry;
#define MAX_WIN_TIMERS 128
static WinTimerEntry g_timers[MAX_WIN_TIMERS];

// ============================================================================
// Exported `carafe_host_*` C ABI
// ============================================================================

extern "C" {

void carafe_host_present(
    const void *ops_arr,  int32_t op_count,
    const void *f32s_arr, int32_t f32_count,
    const void *i32s_arr, int32_t i32_count,
    const void *strs_arr, int32_t str_count,
    int32_t bg_color
) {
    const int32_t *src_ops = (const int32_t *)((const char *)ops_arr + 8);
    const float   *src_f32 = (const float   *)((const char *)f32s_arr + 8);
    const int32_t *src_i32 = (const int32_t *)((const char *)i32s_arr + 8);
    const char * const *src_strs = (const char * const *)((const char *)strs_arr + 8);

    if (op_count > g_op_cap) { g_op_cap = op_count * 2 + 256; g_ops = (int32_t *)realloc(g_ops, (size_t)g_op_cap * sizeof(int32_t)); }
    if (op_count > 0) memcpy(g_ops, src_ops, (size_t)op_count * sizeof(int32_t));
    g_op_count = op_count;
    if (f32_count > g_f32_cap) { g_f32_cap = f32_count * 2 + 1024; g_f32s = (float *)realloc(g_f32s, (size_t)g_f32_cap * sizeof(float)); }
    if (f32_count > 0) memcpy(g_f32s, src_f32, (size_t)f32_count * sizeof(float));
    g_f32_count = f32_count;
    if (i32_count > g_i32_cap) { g_i32_cap = i32_count * 2 + 256; g_i32s = (int32_t *)realloc(g_i32s, (size_t)g_i32_cap * sizeof(int32_t)); }
    if (i32_count > 0) memcpy(g_i32s, src_i32, (size_t)i32_count * sizeof(int32_t));
    g_i32_count = i32_count;

    for (int32_t i = 0; i < g_str_count; i++) free(g_strs[i]);
    if (str_count > g_str_cap) { g_str_cap = str_count * 2 + 128; g_strs = (char **)realloc(g_strs, (size_t)g_str_cap * sizeof(char *)); }
    g_str_count = str_count;
    for (int32_t i = 0; i < str_count; i++) {
        const void *sp = src_strs[i];
        if (sp) {
            int64_t slen = 0; memcpy(&slen, sp, 8);
            if (slen > 0) {
                char *s = (char *)malloc((size_t)slen + 1);
                memcpy(s, (const char *)sp + 8, (size_t)slen);
                s[slen] = '\0';
                g_strs[i] = s;
            } else g_strs[i] = win_strdup("");
        } else g_strs[i] = win_strdup("");
    }
    g_bg_color = (uint32_t)bg_color;
    g_frame_seq++;
    if (g_renderer && g_renderer->viewW > 0.0f && g_renderer->viewH > 0.0f && g_renderer->viewDpr > 0.0f) {
        win_upload_captured_frame(g_renderer, g_renderer->viewW, g_renderer->viewH, g_renderer->viewDpr);
    }
}

int32_t carafe_host_present_scroll(
    float clipX, float clipY, float clipW, float clipH,
    float deltaY, float thumbY, int32_t inOverlay
) {
    CarafeD3D11Renderer *r = g_renderer;
    if (!r || !r->rtv || !r->swapChain || r->lastW <= 0.0f) return 0;
    if (r->uploadedFrameSeq != g_frame_seq && g_op_count > 0) {
        win_upload_captured_frame(r, r->lastW, r->lastH, r->lastDpr);
    }
    r->replay.active = 1; r->replay.overlay = (inOverlay != 0);
    r->replay.x = clipX; r->replay.y = clipY; r->replay.w = clipW; r->replay.h = clipH;
    r->replay.dy = deltaY; r->replay.thumb = thumbY;
    r->replay.elastic.active = 0;
    win_render_to_rtv(r, r->rtv, r->scW, r->scH, r->lastBgColor, r->lastW, r->lastH, r->lastDpr,
                      1, clipX, clipY, clipW, clipH, deltaY, thumbY, inOverlay != 0, NULL);
    r->swapChain->Present(1, 0);
    g_presented_scroll = 1;
    return 1;
}

int32_t carafe_host_present_elastic_scroll(
    float clipX, float clipY, float clipW, float clipH,
    float deltaY, float thumbY, int32_t inOverlay,
    const void *bands_arr, int32_t bandCount, float tailDy
) {
    CarafeD3D11Renderer *r = g_renderer;
    if (!r || !r->rtv || !r->swapChain || r->lastW <= 0.0f || bandCount < 0) return 0;
    if (bandCount > CARAFE_MAX_ELASTIC_BANDS) bandCount = CARAFE_MAX_ELASTIC_BANDS;
    const float *src = (bands_arr && bandCount > 0) ? (const float *)((const char *)bands_arr + 8) : NULL;
    if (bandCount > 0 && !src) return 0;
    if (r->uploadedFrameSeq != g_frame_seq && g_op_count > 0) {
        win_upload_captured_frame(r, r->lastW, r->lastH, r->lastDpr);
    }
    memset(&r->replay, 0, sizeof(r->replay));
    r->replay.active = 1; r->replay.overlay = (inOverlay != 0);
    r->replay.x = clipX; r->replay.y = clipY; r->replay.w = clipW; r->replay.h = clipH;
    r->replay.dy = deltaY; r->replay.thumb = thumbY;
    r->replay.elastic.active = 1;
    r->replay.elastic.count = bandCount;
    r->replay.elastic.tailDy = tailDy;
    if (bandCount > 0) memcpy(r->replay.elastic.bands, src, (size_t)bandCount * 2u * sizeof(float));
    win_render_to_rtv(r, r->rtv, r->scW, r->scH, r->lastBgColor, r->lastW, r->lastH, r->lastDpr,
                      1, clipX, clipY, clipW, clipH, deltaY, thumbY, inOverlay != 0, &r->replay.elastic);
    r->swapChain->Present(1, 0);
    g_presented_scroll = 1;
    return 1;
}

void carafe_host_set_cursor(const char *cursor) {
    LPCWSTR id = IDC_ARROW;
    if (cursor) {
        if (strcmp(cursor, "pointer") == 0) id = IDC_HAND;
        else if (strcmp(cursor, "text") == 0) id = IDC_IBEAM;
        else if (strcmp(cursor, "not-allowed") == 0) id = IDC_NO;
        else if (strcmp(cursor, "col-resize") == 0) id = IDC_SIZEWE;
    }
    g_cur_cursor = LoadCursorW(NULL, id);
    if (g_cur_cursor) SetCursor(g_cur_cursor);
}

void carafe_host_focus_ime(int32_t inputId, const char *text, float x, float y, float w, float h, const char *enterKeyHint) {
    (void)inputId; (void)text; (void)enterKeyHint;
    g_ime_x = x; g_ime_y = y; g_ime_w = w; g_ime_h = h; g_ime_active = 1;
    if (g_hwnd) {
        HIMC imc = ImmGetContext(g_hwnd);
        if (imc) {
            COMPOSITIONFORM cf = {};
            cf.dwStyle = CFS_POINT;
            cf.ptCurrentPos.x = (LONG)(x * g_cur_dpr);
            cf.ptCurrentPos.y = (LONG)((y + h) * g_cur_dpr);
            ImmSetCompositionWindow(imc, &cf);
            CANDIDATEFORM cand = {};
            cand.dwStyle = CFS_CANDIDATEPOS;
            cand.ptCurrentPos = cf.ptCurrentPos;
            ImmSetCandidateWindow(imc, &cand);
            ImmReleaseContext(g_hwnd, imc);
        }
    }
}

void carafe_host_blur_ime(void) { g_ime_active = 0; }

void carafe_host_http_send(int32_t reqId, const char *method, const char *url, const char *headersJson, const char *body) {
    size_t len = (body && body[0]) ? strlen(body) : 0;
    win_http_dispatch(reqId, method, url, headersJson, (const uint8_t *)body, len);
}

void carafe_host_http_send_bytes(int32_t reqId, const char *method, const char *url, const char *headersJson, const void *bodyArr, int32_t bodyLen) {
    const uint8_t *raw = bodyArr ? (const uint8_t *)((const char *)bodyArr + 8) : NULL;
    win_http_dispatch(reqId, method, url, headersJson, raw, bodyLen > 0 ? (size_t)bodyLen : 0);
}

void carafe_host_http_send_file_slice(int32_t reqId, const char *method, const char *url, const char *headersJson, int32_t handleId, int32_t offset, int32_t len) {
    char *path = win_lookup_file_handle_dup(handleId);
    if (!path) {
        AsyncMsg *m = (AsyncMsg *)calloc(1, sizeof(AsyncMsg));
        if (m) { m->kind = ASYNC_HTTP_RESP; m->id = reqId; m->status = 0; m->s1 = win_strdup("invalid file handle"); win_post_async(m); }
        return;
    }
    wchar_t *wpath = win_utf8_to_wide(path, -1, NULL);
    free(path);
    uint8_t *buf = NULL; size_t got = 0;
    if (wpath) {
        HANDLE hf = CreateFileW(wpath, GENERIC_READ, FILE_SHARE_READ, NULL, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, NULL);
        if (hf != INVALID_HANDLE_VALUE) {
            LARGE_INTEGER li; li.QuadPart = offset > 0 ? (LONGLONG)offset : 0;
            SetFilePointerEx(hf, li, NULL, FILE_BEGIN);
            if (len > 0) {
                buf = (uint8_t *)malloc((size_t)len);
                DWORD rd = 0;
                if (buf && ReadFile(hf, buf, (DWORD)len, &rd, NULL)) got = (size_t)rd;
            }
            CloseHandle(hf);
        }
        free(wpath);
    }
    win_http_dispatch(reqId, method, url, headersJson, buf, got);
    free(buf);
}

void carafe_host_http_abort(int32_t reqId) {
    HINTERNET toClose = NULL;
    AcquireSRWLockExclusive(&g_http_mu);
    for (int i = 0; i < MAX_ACTIVE_HTTP; i++) {
        if (g_http_slots[i].used && g_http_slots[i].reqId == reqId) {
            g_http_slots[i].aborted = 1;
            toClose = g_http_slots[i].hReq;
            g_http_slots[i].hReq = NULL;
            break;
        }
    }
    ReleaseSRWLockExclusive(&g_http_mu);
    if (toClose) WinHttpCloseHandle(toClose);
}

void carafe_host_file_close(int32_t handleId) {
    char *path = NULL;
    AcquireSRWLockExclusive(&g_fh_mu);
    for (int i = 0; i < MAX_FILE_HANDLES; i++) {
        if (g_fh_slots[i].used && g_fh_slots[i].id == handleId) {
            path = g_fh_slots[i].path;
            g_fh_slots[i].used = 0;
            g_fh_slots[i].path = NULL;
            break;
        }
    }
    ReleaseSRWLockExclusive(&g_fh_mu);
    if (path) {
        wchar_t *wp = win_utf8_to_wide(path, -1, NULL);
        if (wp) { DeleteFileW(wp); free(wp); }
        free(path);
    }
}

const char *carafe_host_file_path(int32_t handleId) {
    static char buf[2048];
    buf[0] = '\0';
    char *p = win_lookup_file_handle_dup(handleId);
    if (p) { snprintf(buf, sizeof(buf), "%s", p); free(p); }
    return buf;
}

void carafe_host_sse_open(int32_t subId, const char *url) {
    AcquireSRWLockExclusive(&g_http_mu);
    for (int i = 0; i < MAX_ACTIVE_SSE; i++) {
        if (!g_sse_slots[i].used) {
            g_sse_slots[i].used = 1;
            g_sse_slots[i].subId = subId;
            g_sse_slots[i].hReq = NULL;
            g_sse_slots[i].closed = 0;
            break;
        }
    }
    ReleaseSRWLockExclusive(&g_http_mu);
    SseThreadArg *a = (SseThreadArg *)calloc(1, sizeof(SseThreadArg));
    if (!a) return;
    a->subId = subId; a->url = win_strdup(url ? url : "");
    HANDLE th = CreateThread(NULL, 0, win_sse_thread, a, 0, NULL);
    if (th) CloseHandle(th); else { free(a->url); free(a); }
}

void carafe_host_sse_close(int32_t subId) {
    HINTERNET toClose = NULL;
    AcquireSRWLockExclusive(&g_http_mu);
    for (int i = 0; i < MAX_ACTIVE_SSE; i++) {
        if (g_sse_slots[i].used && g_sse_slots[i].subId == subId) {
            InterlockedExchange(&g_sse_slots[i].closed, 1);
            toClose = g_sse_slots[i].hReq;
            g_sse_slots[i].hReq = NULL;
            break;
        }
    }
    ReleaseSRWLockExclusive(&g_http_mu);
    if (toClose) WinHttpCloseHandle(toClose);
}

void carafe_host_timer_start(int32_t timerId, int32_t delayMs, int32_t repeat) {
    if (!g_hwnd) return;
    UINT ms = (delayMs < 1) ? 1u : (UINT)delayMs;
    int slot = -1;
    for (int i = 0; i < MAX_WIN_TIMERS; i++) {
        if (g_timers[i].used && g_timers[i].id == timerId) { slot = i; break; }
        if (!g_timers[i].used && slot < 0) slot = i;
    }
    if (slot >= 0) {
        g_timers[slot].used = 1; g_timers[slot].id = timerId; g_timers[slot].repeat = (repeat != 0);
        SetTimer(g_hwnd, (UINT_PTR)(1000 + timerId), ms, NULL);
    }
}

void carafe_host_timer_stop(int32_t timerId) {
    if (g_hwnd) KillTimer(g_hwnd, (UINT_PTR)(1000 + timerId));
    for (int i = 0; i < MAX_WIN_TIMERS; i++) {
        if (g_timers[i].used && g_timers[i].id == timerId) { g_timers[i].used = 0; break; }
    }
}

void carafe_host_clipboard_write_rich(const char *plain, const char *html) {
    (void)html;
    if (!OpenClipboard(g_hwnd)) return;
    EmptyClipboard();
    int wlen = 0;
    wchar_t *ws = win_utf8_to_wide(plain ? plain : "", -1, &wlen);
    if (ws) {
        HGLOBAL hg = GlobalAlloc(GMEM_MOVEABLE, (size_t)(wlen + 1) * sizeof(wchar_t));
        if (hg) {
            void *dst = GlobalLock(hg);
            if (dst) { memcpy(dst, ws, (size_t)(wlen + 1) * sizeof(wchar_t)); GlobalUnlock(hg); }
            SetClipboardData(CF_UNICODETEXT, hg);
        }
        free(ws);
    }
    CloseClipboard();
}

void carafe_host_clipboard_write(const char *text) { carafe_host_clipboard_write_rich(text, NULL); }

void carafe_host_clipboard_read(void) {
    char *utf8 = NULL;
    if (OpenClipboard(g_hwnd)) {
        HANDLE h = GetClipboardData(CF_UNICODETEXT);
        if (h) {
            const wchar_t *ws = (const wchar_t *)GlobalLock(h);
            if (ws) { utf8 = win_wide_to_utf8(ws, -1, NULL); GlobalUnlock(h); }
        }
        CloseClipboard();
    }
    carafe_on_clipboard(utf8 ? utf8 : "", NULL);
    free(utf8);
    win_schedule_redraw();
}

void carafe_host_open_url(const char *url) {
    if (!url || !*url) return;
    wchar_t *wu = win_utf8_to_wide(url, -1, NULL);
    if (wu) { ShellExecuteW(NULL, L"open", wu, NULL, NULL, SW_SHOWNORMAL); free(wu); }
}

void carafe_host_request_redraw(void) { win_schedule_redraw(); }

int32_t carafe_host_reduced_motion(void) {
    BOOL anim = TRUE;
    SystemParametersInfoW(SPI_GETCLIENTAREAANIMATION, 0, &anim, 0);
    return anim ? 0 : 1;
}

int32_t carafe_host_dark_mode(void) {
    DWORD val = 1, sz = sizeof(val);
    if (SHRegGetValueW(HKEY_CURRENT_USER,
            L"Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize",
            L"AppsUseLightTheme", SRRF_RT_REG_DWORD, NULL, &val, &sz) == ERROR_SUCCESS) {
        return val == 0 ? 1 : 0;
    }
    return 0;
}

static COLORREF g_win_bg_color = RGB(255, 255, 255);
static int      g_win_dark_override = -1;

static void win_sync_window_chrome(HWND hwnd) {
    if (!hwnd) return;
    int zoomed = IsZoomed(hwnd) ? 1 : 0;
    carafe_set_window_chrome(2, 0, zoomed, 0.0, 0.0, 0.0, NULL);
}

void carafe_host_window_action(int32_t action) {
    if (!g_hwnd) return;
    if (action == 0) ShowWindow(g_hwnd, SW_MINIMIZE);
    else if (action == 1) ShowWindow(g_hwnd, IsZoomed(g_hwnd) ? SW_RESTORE : SW_MAXIMIZE);
    else if (action == 2) PostMessageW(g_hwnd, WM_CLOSE, 0, 0);
}

void carafe_host_set_window_appearance(int32_t dark, int32_t bgRgba) {
    g_win_dark_override = dark ? 1 : 0;
    uint32_t c = (uint32_t)bgRgba;
    g_win_bg_color = RGB((c >> 24) & 0xFF, (c >> 16) & 0xFF, (c >> 8) & 0xFF);
    if (g_hwnd) {
        BOOL d = dark ? TRUE : FALSE;
        DwmSetWindowAttribute(g_hwnd, DWMWA_USE_IMMERSIVE_DARK_MODE, &d, sizeof(d));
    }
}

const char *carafe_host_render_offscreen_png(
    const void *ops, int32_t op_count, const void *f32s, int32_t f32_count,
    const void *i32s, int32_t i32_count, const void *strs, int32_t str_count,
    int32_t bg_color, float w, float h, float dpr
) {
    (void)ops; (void)op_count; (void)f32s; (void)f32_count;
    (void)i32s; (void)i32_count; (void)strs; (void)str_count;
    (void)bg_color; (void)w; (void)h; (void)dpr;
    return "";
}

int32_t carafe_host_native_input_edit_menu(void) { return 0; }

int32_t carafe_host_modifiers(void) {
    int32_t m = 0;
    if (GetKeyState(VK_MENU) < 0)    m |= 1;
    if (GetKeyState(VK_CONTROL) < 0) m |= 2;
    if (GetKeyState(VK_LWIN) < 0 || GetKeyState(VK_RWIN) < 0) m |= 4;
    if (GetKeyState(VK_SHIFT) < 0)   m |= 8;
    return m;
}

const char *carafe_host_system_locale(void) {
    static char buf[64];
    wchar_t wloc[LOCALE_NAME_MAX_LENGTH] = {};
    if (GetUserDefaultLocaleName(wloc, LOCALE_NAME_MAX_LENGTH) > 0) {
        char *s = win_wide_to_utf8(wloc, -1, NULL);
        if (s) { snprintf(buf, sizeof(buf), "%s", s); free(s); return buf; }
    }
    return "en-US";
}

void carafe_host_pick_files(int32_t reqId, const char *accept, int32_t multiple, int32_t maxBytes) {
    (void)accept;
    PickThreadArg *a = (PickThreadArg *)calloc(1, sizeof(PickThreadArg));
    if (!a) return;
    a->reqId = reqId; a->multiple = (multiple != 0); a->maxBytes = maxBytes;
    HANDLE th = CreateThread(NULL, 0, win_pick_files_thread, a, 0, NULL);
    if (th) CloseHandle(th); else free(a);
}

void carafe_host_open_path_dialog(int32_t reqId, const char *title, int32_t flags) {
    PathDialogArg *a = (PathDialogArg *)calloc(1, sizeof(PathDialogArg));
    if (!a) return;
    a->reqId = reqId; a->flags = flags;
    a->title = title ? win_strdup(title) : NULL;
    HANDLE th = CreateThread(NULL, 0, win_open_path_dialog_thread, a, 0, NULL);
    if (th) CloseHandle(th); else { free(a->title); free(a); }
}

void carafe_host_save_path_dialog(int32_t reqId, const char *title, const char *suggestedName) {
    PathDialogArg *a = (PathDialogArg *)calloc(1, sizeof(PathDialogArg));
    if (!a) return;
    a->reqId = reqId;
    a->title = title ? win_strdup(title) : NULL;
    a->suggestedName = suggestedName ? win_strdup(suggestedName) : NULL;
    HANDLE th = CreateThread(NULL, 0, win_save_path_dialog_thread, a, 0, NULL);
    if (th) CloseHandle(th); else { free(a->title); free(a->suggestedName); free(a); }
}

void carafe_host_add_menu_item(const char *menuTitle, const char *itemTitle, const char *keyEquiv, int32_t modMask, int32_t actionId) {
    (void)menuTitle; (void)itemTitle; (void)keyEquiv; (void)modMask; (void)actionId;
}

void carafe_host_set_file_drop(int32_t enabled, int32_t maxBytes) {
    g_file_drop_max = maxBytes;
    if (g_hwnd) DragAcceptFiles(g_hwnd, enabled != 0);
}

void carafe_host_upload_image(const char *url, const char *dataBase64) {
    if (!url || !*url || !g_renderer) return;
    WinImgEntry *e = win_find_or_alloc_img(g_renderer, url, NULL);
    if (!e) return;
    if (!dataBase64 || !*dataBase64) {
        if (e->srv) { e->srv->Release(); e->srv = NULL; }
        if (e->tex) { e->tex->Release(); e->tex = NULL; }
        e->width = 0; e->height = 0; e->loading = 0;
        carafe_on_image_loaded(url, -1.0, -1.0, NULL);
        win_schedule_redraw();
        return;
    }
    size_t len = 0;
    uint8_t *raw = win_base64_decode(dataBase64, &len);
    float w = 0, h = 0;
    ID3D11Texture2D *tex = NULL; ID3D11ShaderResourceView *srv = NULL;
    int ok = raw && win_decode_image_to_srv(g_renderer, raw, len, &tex, &srv, &w, &h);
    free(raw);
    if (e->srv) e->srv->Release();
    if (e->tex) e->tex->Release();
    e->tex = tex; e->srv = srv; e->width = w; e->height = h; e->loading = 0;
    if (ok) {
        win_invalidate_all_layers(g_renderer);
        carafe_on_image_loaded(url, w, h, NULL);
    } else {
        carafe_on_image_loaded(url, -1.0, -1.0, NULL);
    }
    win_schedule_redraw();
}

void carafe_host_invalidate_fonts(void) {
    for (int i = 0; i < g_fmt_count; i++) { if (g_fmt_cache[i].fmt) g_fmt_cache[i].fmt->Release(); }
    g_fmt_count = 0;
    memset(g_mt_tbl, 0, sizeof(g_mt_tbl));
    if (g_renderer) {
        for (int i = 0; i < g_renderer->fontCount; i++) { if (g_renderer->fonts[i].face) g_renderer->fonts[i].face->Release(); }
        g_renderer->fontCount = 0;
        win_reset_atlas(g_renderer, g_renderer->cachedDpr > 0.0f ? g_renderer->cachedDpr : 1.0f);
    }
    win_schedule_redraw();
}

void carafe_host_configure_font_slot(
    int32_t familyId, const char *familyName, float scale, int32_t weightOffset, int32_t boldWeight
) {
    int32_t slot = carafe_font_slot(familyId);
    CarafeFontSlotCfg *cfg = &g_font_slots[slot];
    if (familyName && familyName[0]) snprintf(cfg->familyName, sizeof(cfg->familyName), "%s", familyName);
    else cfg->familyName[0] = '\0';
    cfg->scale = (scale > 0.0f && isfinite(scale)) ? scale : 1.0f;
    cfg->weightOffset = weightOffset;
    cfg->boldWeight = boldWeight;
    carafe_host_invalidate_fonts();
}

} // extern "C"

// ============================================================================
// Main-Thread Drain, Frame Redraw, Dark Mode & Win32 Window Procedure
// ============================================================================

static void win_drain_async(void) {
    AcquireSRWLockExclusive(&g_async_mu);
    AsyncMsg *list = g_async_head;
    g_async_head = g_async_tail = NULL;
    ReleaseSRWLockExclusive(&g_async_mu);

    int dirty = 0;
    while (list) {
        AsyncMsg *m = list;
        list = m->next;
        if (m->kind == ASYNC_HTTP_RESP) {
            carafe_on_http_response(m->id, m->status, m->s1 ? m->s1 : "", NULL);
            dirty = 1;
        } else if (m->kind == ASYNC_SSE_CHUNK) {
            carafe_on_sse_chunk(m->id, m->s1 ? m->s1 : "", NULL);
            dirty = 1;
        } else if (m->kind == ASYNC_SSE_ERR) {
            carafe_on_sse_error(m->id, m->s1 ? m->s1 : "sse closed", NULL);
            dirty = 1;
        } else if (m->kind == ASYNC_IMG_DATA && g_renderer && m->s1) {
            WinImgEntry *e = win_find_or_alloc_img(g_renderer, m->s1, NULL);
            float w = 0, h = 0;
            ID3D11Texture2D *tex = NULL; ID3D11ShaderResourceView *srv = NULL;
            int ok = e && win_decode_image_to_srv(g_renderer, m->bytes, m->byteLen, &tex, &srv, &w, &h);
            if (e) {
                if (e->srv) e->srv->Release();
                if (e->tex) e->tex->Release();
                e->tex = tex; e->srv = srv; e->width = w; e->height = h; e->loading = 0;
            }
            if (ok) { win_invalidate_all_layers(g_renderer); carafe_on_image_loaded(m->s1, w, h, NULL); }
            else carafe_on_image_loaded(m->s1, -1.0, -1.0, NULL);
            dirty = 1;
        } else if (m->kind == ASYNC_IMG_FAIL && m->s1) {
            carafe_on_image_loaded(m->s1, -1.0, -1.0, NULL);
            dirty = 1;
        } else if (m->kind == ASYNC_FILE_PICK) {
            if (!carafe_on_file_handle("pick", m->id, m->extra, m->s1 ? m->s1 : "", m->s2 ? m->s2 : "", m->status, m->s3 ? m->s3 : "", NULL)) {
                if (m->extra) carafe_host_file_close(m->extra);
                carafe_on_file_picked(m->id, m->s1 ? m->s1 : "", m->s2 ? m->s2 : "", m->status, "", m->s3 ? m->s3 : "", NULL);
            }
            dirty = 1;
        } else if (m->kind == ASYNC_PATH_DIALOG) {
            carafe_on_path_dialog(m->id, m->s1 ? m->s1 : "", m->extra, m->s3 ? m->s3 : "", NULL);
            dirty = 1;
        }
        free(m->s1); free(m->s2); free(m->s3); free(m->bytes); free(m);
    }
    if (dirty) win_schedule_redraw();
}

static void win_redraw(int force) {
    if (!g_renderer || !g_renderer->rtv || g_cur_w <= 0.0f || g_cur_h <= 0.0f) return;
    g_needs_redraw = 0;
    g_presented_scroll = 0;
    g_renderer->viewW = g_cur_w; g_renderer->viewH = g_cur_h; g_renderer->viewDpr = g_cur_dpr;
    uint8_t changed = carafe_step_frame(g_cur_w, g_cur_h, NULL);
    if (g_presented_scroll) return;
    if (!changed && !force) return;
    if (g_renderer->uploadedFrameSeq != g_frame_seq || g_renderer->lastW != g_cur_w ||
        g_renderer->lastH != g_cur_h || fabsf(g_renderer->lastDpr - g_cur_dpr) > 0.01f) {
        win_upload_captured_frame(g_renderer, g_cur_w, g_cur_h, g_cur_dpr);
    }
    win_render_to_rtv(g_renderer, g_renderer->rtv, g_renderer->scW, g_renderer->scH,
                      g_renderer->lastBgColor, g_cur_w, g_cur_h, g_cur_dpr,
                      g_renderer->replay.active, g_renderer->replay.x, g_renderer->replay.y,
                      g_renderer->replay.w, g_renderer->replay.h, g_renderer->replay.dy,
                      g_renderer->replay.thumb, g_renderer->replay.overlay,
                      (g_renderer->replay.active && g_renderer->replay.elastic.active) ? &g_renderer->replay.elastic : NULL);
    g_renderer->swapChain->Present(1, 0);
}

static int win_is_system_dark_mode(void) {
    DWORD val = 1, sz = sizeof(val);
    if (RegGetValueW(HKEY_CURRENT_USER, L"Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize",
                     L"AppsUseLightTheme", RRF_RT_REG_DWORD, NULL, &val, &sz) == ERROR_SUCCESS) {
        return val == 0 ? 1 : 0;
    }
    return 0;
}

static LRESULT CALLBACK carafe_wnd_proc(HWND hwnd, UINT msg, WPARAM wParam, LPARAM lParam) {
    switch (msg) {
        case WM_APP_ASYNC:
            win_drain_async();
            return 0;
        case WM_APP_REDRAW:
            win_redraw(0);
            return 0;
        case WM_NCCALCSIZE: {
            if (wParam == TRUE) {
                if (IsZoomed(hwnd)) {
                    NCCALCSIZE_PARAMS *ncp = (NCCALCSIZE_PARAMS *)lParam;
                    HMONITOR mon = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
                    MONITORINFO mi = {};
                    mi.cbSize = sizeof(mi);
                    if (GetMonitorInfoW(mon, &mi)) {
                        ncp->rgrc[0] = mi.rcWork;
                    }
                }
                return 0;
            }
            break;
        }
        case WM_NCHITTEST: {
            POINT screenPt = { GET_X_LPARAM(lParam), GET_Y_LPARAM(lParam) };
            POINT clientPt = screenPt;
            ScreenToClient(hwnd, &clientPt);
            RECT cr;
            GetClientRect(hwnd, &cr);
            if (!IsZoomed(hwnd)) {
                UINT dpi = GetDpiForWindow(hwnd);
                int frameX = GetSystemMetricsForDpi(SM_CXSIZEFRAME, dpi) + GetSystemMetricsForDpi(SM_CXPADDEDBORDER, dpi);
                int frameY = GetSystemMetricsForDpi(SM_CYSIZEFRAME, dpi) + GetSystemMetricsForDpi(SM_CXPADDEDBORDER, dpi);
                if (frameX < 6) frameX = 6;
                if (frameY < 6) frameY = 6;
                BOOL onLeft   = clientPt.x < frameX;
                BOOL onRight  = clientPt.x >= cr.right - frameX;
                BOOL onTop    = clientPt.y < frameY;
                BOOL onBottom = clientPt.y >= cr.bottom - frameY;
                if (onTop && onLeft)     return HTTOPLEFT;
                if (onTop && onRight)    return HTTOPRIGHT;
                if (onBottom && onLeft)  return HTBOTTOMLEFT;
                if (onBottom && onRight) return HTBOTTOMRIGHT;
                if (onLeft)              return HTLEFT;
                if (onRight)             return HTRIGHT;
                if (onTop)               return HTTOP;
                if (onBottom)            return HTBOTTOM;
            }
            double lx = (double)clientPt.x / (double)g_cur_dpr;
            double ly = (double)clientPt.y / (double)g_cur_dpr;
            if (carafe_window_hit_test(lx, ly, NULL) == 1) {
                return HTCAPTION;
            }
            return HTCLIENT;
        }
        case WM_ERASEBKGND: {
            HDC hdc = (HDC)wParam;
            RECT cr;
            GetClientRect(hwnd, &cr);
            HBRUSH br = CreateSolidBrush(g_win_bg_color);
            FillRect(hdc, &cr, br);
            DeleteObject(br);
            return 1;
        }
        case WM_PAINT: {
            PAINTSTRUCT ps;
            BeginPaint(hwnd, &ps);
            win_redraw(1);
            EndPaint(hwnd, &ps);
            return 0;
        }
        case WM_SIZE: {
            UINT pw = LOWORD(lParam), ph = HIWORD(lParam);
            if (pw > 0 && ph > 0) {
                g_cur_w = (float)pw / g_cur_dpr;
                g_cur_h = (float)ph / g_cur_dpr;
                if (g_renderer) win_renderer_resize(g_renderer, pw, ph);
                win_sync_window_chrome(hwnd);
                win_redraw(1);
            }
            return 0;
        }
        case WM_DPICHANGED: {
            UINT dpi = HIWORD(wParam);
            g_cur_dpr = dpi > 0 ? ((float)dpi / 96.0f) : 1.0f;
            RECT *rc = (RECT *)lParam;
            SetWindowPos(hwnd, NULL, rc->left, rc->top, rc->right - rc->left, rc->bottom - rc->top, SWP_NOZORDER | SWP_NOACTIVATE);
            win_sync_window_chrome(hwnd);
            win_redraw(1);
            return 0;
        }
        case WM_SETCURSOR:
            if (LOWORD(lParam) == HTCLIENT && g_cur_cursor) { SetCursor(g_cur_cursor); return TRUE; }
            break;
        case WM_MOUSEMOVE: {
            double x = (double)GET_X_LPARAM(lParam) / (double)g_cur_dpr;
            double y = (double)GET_Y_LPARAM(lParam) / (double)g_cur_dpr;
            if (wParam & MK_LBUTTON) carafe_pointer_drag(x, y, NULL);
            else carafe_pointer_move(x, y, NULL);
            win_schedule_redraw();
            return 0;
        }
        case WM_LBUTTONDOWN: {
            SetCapture(hwnd);
            double x = (double)GET_X_LPARAM(lParam) / (double)g_cur_dpr;
            double y = (double)GET_Y_LPARAM(lParam) / (double)g_cur_dpr;
            carafe_pointer_down(x, y, NULL);
            win_schedule_redraw();
            return 0;
        }
        case WM_LBUTTONUP: {
            ReleaseCapture();
            double x = (double)GET_X_LPARAM(lParam) / (double)g_cur_dpr;
            double y = (double)GET_Y_LPARAM(lParam) / (double)g_cur_dpr;
            carafe_pointer_up(x, y, NULL);
            win_schedule_redraw();
            return 0;
        }
        case WM_MOUSEWHEEL:
        case WM_MOUSEHWHEEL: {
            POINT pt = { GET_X_LPARAM(lParam), GET_Y_LPARAM(lParam) };
            ScreenToClient(hwnd, &pt);
            double delta = (double)GET_WHEEL_DELTA_WPARAM(wParam) / 120.0 * 48.0;
            double dx = (msg == WM_MOUSEHWHEEL) ? delta : 0.0;
            double dy = (msg == WM_MOUSEWHEEL) ? -delta : 0.0;
            carafe_scroll_wheel((double)pt.x / g_cur_dpr, (double)pt.y / g_cur_dpr, dx, dy, NULL);
            win_schedule_redraw();
            return 0;
        }
        case WM_KEYDOWN: {
            uint8_t shift = (GetKeyState(VK_SHIFT) & 0x8000) ? 1 : 0;
            uint8_t cmd   = (GetKeyState(VK_CONTROL) & 0x8000) ? 1 : 0;
            const char *name = NULL;
            char ascii[2] = { 0, 0 };
            switch (wParam) {
                case VK_TAB:    name = "Tab"; break;
                case VK_BACK:   name = "Backspace"; break;
                case VK_DELETE: name = "Delete"; break;
                case VK_RETURN: name = "Enter"; break;
                case VK_ESCAPE: name = "Escape"; break;
                case VK_LEFT:   name = "ArrowLeft"; break;
                case VK_RIGHT:  name = "ArrowRight"; break;
                case VK_UP:     name = "ArrowUp"; break;
                case VK_DOWN:   name = "ArrowDown"; break;
                case VK_HOME:   name = "Home"; break;
                case VK_END:    name = "End"; break;
                default:
                    if (cmd && wParam >= 'A' && wParam <= 'Z') {
                        ascii[0] = (char)tolower((int)wParam);
                        name = ascii;
                    }
                    break;
            }
            if (name) {
                carafe_key_down(name, shift, cmd, NULL);
                win_schedule_redraw();
            }
            return 0;
        }
        case WM_CHAR: {
            if (GetKeyState(VK_CONTROL) & 0x8000) return 0;
            wchar_t ch = (wchar_t)wParam;
            if (ch < 0x20 || ch == 0x7F) return 0;
            if (ch >= 0xD800 && ch <= 0xDBFF) { g_high_surrogate = ch; return 0; }
            wchar_t buf[3]; int n = 0;
            if (ch >= 0xDC00 && ch <= 0xDFFF && g_high_surrogate) {
                buf[0] = g_high_surrogate; buf[1] = ch; n = 2; g_high_surrogate = 0;
            } else {
                g_high_surrogate = 0; buf[0] = ch; n = 1;
            }
            char *utf8 = win_wide_to_utf8(buf, n, NULL);
            if (utf8 && utf8[0]) {
                carafe_ime_commit(utf8, NULL);
                win_schedule_redraw();
            }
            free(utf8);
            return 0;
        }
        case WM_IME_STARTCOMPOSITION: {
            carafe_host_focus_ime(0, "", g_ime_x, g_ime_y, g_ime_w, g_ime_h, "");
            return DefWindowProcW(hwnd, msg, wParam, lParam);
        }
        case WM_IME_COMPOSITION: {
            HIMC imc = ImmGetContext(hwnd);
            if (imc) {
                if (lParam & GCS_COMPSTR) {
                    LONG bytes = ImmGetCompositionStringW(imc, GCS_COMPSTR, NULL, 0);
                    if (bytes > 0) {
                        wchar_t *wbuf = (wchar_t *)calloc(1, (size_t)bytes + 4);
                        ImmGetCompositionStringW(imc, GCS_COMPSTR, wbuf, (DWORD)bytes);
                        char *u = win_wide_to_utf8(wbuf, bytes / 2, NULL);
                        carafe_ime_preedit(u ? u : "", NULL);
                        free(u); free(wbuf);
                    } else carafe_ime_preedit("", NULL);
                    win_schedule_redraw();
                }
                if (lParam & GCS_RESULTSTR) {
                    LONG bytes = ImmGetCompositionStringW(imc, GCS_RESULTSTR, NULL, 0);
                    if (bytes > 0) {
                        wchar_t *wbuf = (wchar_t *)calloc(1, (size_t)bytes + 4);
                        ImmGetCompositionStringW(imc, GCS_RESULTSTR, wbuf, (DWORD)bytes);
                        char *u = win_wide_to_utf8(wbuf, bytes / 2, NULL);
                        carafe_ime_preedit("", NULL);
                        if (u && u[0]) carafe_ime_commit(u, NULL);
                        free(u); free(wbuf);
                        win_schedule_redraw();
                    }
                }
                ImmReleaseContext(hwnd, imc);
            }
            return 0;
        }
        case WM_IME_ENDCOMPOSITION:
            carafe_ime_preedit("", NULL);
            win_schedule_redraw();
            return DefWindowProcW(hwnd, msg, wParam, lParam);
        case WM_TIMER: {
            if (wParam == 1) {
                // Animation / VSync frame pacing tick
                if (g_needs_redraw || carafe_anim_step_ms(NULL) > 0.0) win_redraw(0);
                return 0;
            }
            int32_t tid = (int32_t)(wParam - 1000);
            for (int i = 0; i < MAX_WIN_TIMERS; i++) {
                if (g_timers[i].used && g_timers[i].id == tid) {
                    if (!g_timers[i].repeat) { g_timers[i].used = 0; KillTimer(hwnd, wParam); }
                    carafe_on_timer(tid, NULL);
                    win_schedule_redraw();
                    break;
                }
            }
            return 0;
        }
        case WM_ACTIVATE:
            carafe_on_lifecycle(LOWORD(wParam) != WA_INACTIVE ? 1 : 0, NULL);
            if (LOWORD(wParam) == WA_INACTIVE) carafe_blur(NULL);
            win_schedule_redraw();
            return 0;
        case WM_SETTINGCHANGE: {
            int dark = win_is_system_dark_mode();
            BOOL d = (g_win_dark_override >= 0 ? g_win_dark_override : dark) ? TRUE : FALSE;
            DwmSetWindowAttribute(hwnd, DWMWA_USE_IMMERSIVE_DARK_MODE, &d, sizeof(d));
            carafe_set_system_dark((uint8_t)dark, NULL);
            win_schedule_redraw();
            return 0;
        }
        case WM_DROPFILES: {
            HDROP hDrop = (HDROP)wParam;
            UINT count = DragQueryFileW(hDrop, 0xFFFFFFFFu, NULL, 0);
            for (UINT i = 0; i < count; i++) {
                wchar_t fpath[MAX_PATH * 2];
                if (DragQueryFileW(hDrop, i, fpath, MAX_PATH * 2)) {
                    char *fullUtf8 = win_wide_to_utf8(fpath, -1, NULL);
                    uint8_t openedDirect = fullUtf8 ? carafe_on_open_file_path(fullUtf8, NULL) : 0;
                    free(fullUtf8);
                    if (openedDirect) continue;
                    WIN32_FILE_ATTRIBUTE_DATA fad;
                    if (GetFileAttributesExW(fpath, GetFileExInfoStandard, &fad) && !(fad.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY)) {
                        uint64_t fsz = ((uint64_t)fad.nFileSizeHigh << 32) | fad.nFileSizeLow;
                        int32_t sz32 = fsz > (uint64_t)INT32_MAX ? INT32_MAX : (int32_t)fsz;
                        wchar_t tmpDir[MAX_PATH], tmpFile[MAX_PATH];
                        int32_t hid = 0;
                        const char *err = "";
                        if (g_file_drop_max > 0 && fsz > (uint64_t)g_file_drop_max) err = "file exceeds size limit";
                        else if (GetTempPathW(MAX_PATH, tmpDir) && GetTempFileNameW(tmpDir, L"crd", 0, tmpFile) && CopyFileW(fpath, tmpFile, FALSE)) {
                            char *u = win_wide_to_utf8(tmpFile, -1, NULL);
                            if (u) { hid = win_register_file_handle(u); free(u); }
                        } else err = "read failed";
                        char *name = win_wide_to_utf8(PathFindFileNameW(fpath), -1, NULL);
                        carafe_on_file_handle("drop", 0, hid, name ? name : "", "application/octet-stream", sz32, err, NULL);
                        free(name);
                    }
                }
            }
            DragFinish(hDrop);
            win_schedule_redraw();
            return 0;
        }
        case WM_DESTROY:
            PostQuitMessage(0);
            return 0;
    }
    return DefWindowProcW(hwnd, msg, wParam, lParam);
}

// ============================================================================
// Main Entry Point (Interactive Win32 + D3D11 Window OR `--smoke` / `--shot`)
// ============================================================================

extern "C" __declspec(dllexport) int carafe_win_main(void) {
    CoInitializeEx(NULL, COINIT_APARTMENTTHREADED);
    SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);

    int wargc = 0;
    LPWSTR *wargv = CommandLineToArgvW(GetCommandLineW(), &wargc);
    char **argv = (char **)calloc((size_t)(wargc > 0 ? wargc : 1), sizeof(char *));
    int argc = 0;
    if (wargv && argv) {
        for (int i = 0; i < wargc; i++) {
            int n = WideCharToMultiByte(CP_UTF8, 0, wargv[i], -1, NULL, 0, NULL, NULL);
            argv[i] = (char *)malloc((size_t)(n > 0 ? n : 1));
            if (argv[i]) {
                if (n > 0) WideCharToMultiByte(CP_UTF8, 0, wargv[i], -1, argv[i], n, NULL, NULL);
                else argv[i][0] = '\0';
            }
        }
        argc = wargc;
    }

    const char *shotPath = NULL;
    int smokeMode = 0;
    double winW = 1040.0, winH = 720.0;
    double clicksX[8], clicksY[8];
    int nClicks = 0;

    for (int i = 1; i < argc; i++) {
        if (strcmp(argv[i], "--shot") == 0 && i + 1 < argc) shotPath = argv[++i];
        else if (strcmp(argv[i], "--smoke") == 0) smokeMode = 1;
        else if (strcmp(argv[i], "--width") == 0 && i + 1 < argc) winW = atof(argv[++i]);
        else if (strcmp(argv[i], "--height") == 0 && i + 1 < argc) winH = atof(argv[++i]);
        else if (strcmp(argv[i], "--click") == 0 && i + 2 < argc && nClicks < 8) {
            clicksX[nClicks] = atof(argv[++i]);
            clicksY[nClicks] = atof(argv[++i]);
            nClicks++;
        }
    }

    carafe_set_system_dark((uint8_t)win_is_system_dark_mode(), NULL);
    carafe_init(winW, winH, NULL);
    carafe_step_frame(winW, winH, NULL);

    if (smokeMode) {
        if (g_op_count <= 0) {
            fprintf(stderr, "carafe --smoke: expected ops > 0, got %d\n", g_op_count);
            return 1;
        }
        uint8_t idle = carafe_step_frame(winW, winH, NULL);
        if (idle != 0) {
            fprintf(stderr, "carafe --smoke: expected 0%%-idle frame skip\n");
            return 1;
        }
        carafe_pointer_move(155.0, 82.0, NULL);
        carafe_pointer_down(155.0, 82.0, NULL);
        carafe_pointer_up(155.0, 82.0, NULL);
        uint8_t updated = carafe_step_frame(winW, winH, NULL);
        if (!updated || g_op_count <= 0) {
            fprintf(stderr, "carafe --smoke: expected dirty redraw after click\n");
            return 1;
        }
        fprintf(stderr, "carafe --smoke: PASS (DirectWrite + D3D11 ABI + 0%%-idle + click redraw, ops=%d)\n", g_op_count);
        return 0;
    }

    if (shotPath) {
        for (int c = 0; c < nClicks; c++) {
            carafe_pointer_move(clicksX[c], clicksY[c], NULL);
            carafe_pointer_down(clicksX[c], clicksY[c], NULL);
            carafe_pointer_up(clicksX[c], clicksY[c], NULL);
            carafe_step_frame(winW, winH, NULL);
        }
        int rc = win_render_offscreen_png(shotPath, (float)winW, (float)winH, 2.0f);
        if (rc == 0) {
            fprintf(stderr, "carafe: wrote D3D11 Retina screenshot to %s (%.0fx%.0f @2x, ops=%d)\n",
                    shotPath, winW, winH, g_op_count);
        }
        return rc;
    }

    HINSTANCE hInst = GetModuleHandleW(NULL);
    WNDCLASSEXW wc = {};
    wc.cbSize = sizeof(wc);
    wc.style = CS_HREDRAW | CS_VREDRAW;
    wc.lpfnWndProc = carafe_wnd_proc;
    wc.hInstance = hInst;
    wc.hIcon = LoadIconW(hInst, MAKEINTRESOURCEW(1));
    if (!wc.hIcon) wc.hIcon = LoadIconW(NULL, IDI_APPLICATION);
    wc.hCursor = LoadCursorW(NULL, IDC_ARROW);
    wc.lpszClassName = L"CarafeWindowClass";
    RegisterClassExW(&wc);

    UINT sysDpi = GetDpiForSystem();
    g_cur_dpr = sysDpi > 0 ? ((float)sysDpi / 96.0f) : 1.0f;
    g_cur_w = (float)winW; g_cur_h = (float)winH;
    int initWinW = (int)ceil(winW * g_cur_dpr);
    int initWinH = (int)ceil(winH * g_cur_dpr);

    const wchar_t *winTitle = L"Loom";
    wchar_t exePath[MAX_PATH];
    if (GetModuleFileNameW(NULL, exePath, MAX_PATH)) {
        const wchar_t *base = PathFindFileNameW(exePath);
        if (base && _wcsnicmp(base, L"carafe", 6) == 0) winTitle = L"Carafe — Pure Sidra GPU UI";
        else if (base && _wcsnicmp(base, L"tamp", 4) == 0) winTitle = L"Tamp";
    }

    g_hwnd = CreateWindowExW(
        0, wc.lpszClassName, winTitle, WS_OVERLAPPEDWINDOW,
        CW_USEDEFAULT, CW_USEDEFAULT, initWinW, initWinH,
        NULL, NULL, hInst, NULL
    );
    if (!g_hwnd) return 1;
    DragAcceptFiles(g_hwnd, TRUE);

    // Extend a 1px DWM frame into the client area to keep Win11 rounded corners, shadow & Aero Snap.
    MARGINS dwmMargins = { 0, 0, 1, 0 };
    DwmExtendFrameIntoClientArea(g_hwnd, &dwmMargins);
    DWORD cornerPref = DWMWCP_ROUND;
    DwmSetWindowAttribute(g_hwnd, DWMWA_WINDOW_CORNER_PREFERENCE, &cornerPref, sizeof(cornerPref));
    UINT wDpi = GetDpiForWindow(g_hwnd);
    if (wDpi > 0) g_cur_dpr = (float)wDpi / 96.0f;
    BOOL dark = (g_win_dark_override >= 0 ? g_win_dark_override : win_is_system_dark_mode()) ? TRUE : FALSE;
    DwmSetWindowAttribute(g_hwnd, DWMWA_USE_IMMERSIVE_DARK_MODE, &dark, sizeof(dark));
    SetWindowPos(g_hwnd, NULL, 0, 0, 0, 0, SWP_FRAMECHANGED | SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE);
    win_sync_window_chrome(g_hwnd);

    RECT cr; GetClientRect(g_hwnd, &cr);
    uint32_t pw = (uint32_t)(cr.right - cr.left), ph = (uint32_t)(cr.bottom - cr.top);
    g_cur_w = (float)pw / g_cur_dpr; g_cur_h = (float)ph / g_cur_dpr;
    g_renderer = win_renderer_create(g_hwnd, pw, ph);
    if (!g_renderer) return 1;

    SetTimer(g_hwnd, 1, 16, NULL);
    ShowWindow(g_hwnd, SW_SHOW);
    UpdateWindow(g_hwnd);
    win_redraw(1);

    MSG msg;
    while (GetMessageW(&msg, NULL, 0, 0) > 0) {
        TranslateMessage(&msg);
        DispatchMessageW(&msg);
    }
    CoUninitialize();
    return 0;
}
