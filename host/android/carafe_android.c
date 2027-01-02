// Carafe Thin Android GPU Host (`host/android/carafe_android.c`)
//
// Thin EGL + OpenGL ES 3.0 4-primitive renderer + JNI platform IO adapter for Carafe.
// All UI layout, hit-testing, gesture recognition, scroll physics, and state machines
// live in pure Sidra (`src/`). This file strictly executes GPU draw commands and forwards
// raw OS/JNI events and IO primitives declared in `src/host.sdr`.

#include <EGL/egl.h>
#include <GLES3/gl3.h>
#include <android/bitmap.h>
#include <android/log.h>
#include <android/native_window.h>
#include <android/native_window_jni.h>
#include <jni.h>

#include <math.h>
#include <pthread.h>
#include <stdatomic.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "carafe_android_shader.h"

#define LOG_TAG "CarafeAndroid"
#define LOGI(...) __android_log_print(ANDROID_LOG_INFO, LOG_TAG, __VA_ARGS__)
#define LOGE(...) __android_log_print(ANDROID_LOG_ERROR, LOG_TAG, __VA_ARGS__)

// ============================================================================
// Sidra Runtime & Exported Carafe App Entry Points
// ============================================================================

extern void __sidra_carafe_boot(void);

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

// Optional Sidra exports: weak fallback stubs so minimal apps link cleanly.
__attribute__((weak)) void carafe_touch_cancel(void *fv) { (void)fv; }
__attribute__((weak)) void carafe_pinch_touch(int32_t phase, double x1, double y1, double x2, double y2, void *fv) {
    (void)phase; (void)x1; (void)y1; (void)x2; (void)y2; (void)fv;
}
__attribute__((weak)) void carafe_pinch_zoom(int32_t phase, double x, double y, double scaleDelta, void *fv) {
    (void)phase; (void)x; (void)y; (void)scaleDelta; (void)fv;
}
__attribute__((weak)) double carafe_anim_step_ms(void *fv) { (void)fv; return 0.0; }
__attribute__((weak)) void carafe_set_safe_area(double t, double r, double b, double l, void *fv) {
    (void)t; (void)r; (void)b; (void)l; (void)fv;
}
__attribute__((weak)) void carafe_set_keyboard_height(double h, void *fv) { (void)h; (void)fv; }
__attribute__((weak)) void carafe_set_system_dark(uint8_t dark, void *fv) { (void)dark; (void)fv; }
__attribute__((weak)) void carafe_set_reduced_motion(uint8_t enabled, void *fv) { (void)enabled; (void)fv; }
__attribute__((weak)) void carafe_set_system_locale(const char *loc, void *fv) { (void)loc; (void)fv; }
__attribute__((weak)) void carafe_on_lifecycle(int32_t fg, void *fv) { (void)fg; (void)fv; }
__attribute__((weak)) void carafe_on_sse_chunk(int32_t subId, const char *chunk, void *fv) {
    (void)subId; (void)chunk; (void)fv;
}
__attribute__((weak)) void carafe_on_file_picked(
    int32_t reqId, const char *name, const char *mime, int32_t sz, const char *b64, const char *err, void *fv
) {
    (void)reqId; (void)name; (void)mime; (void)sz; (void)b64; (void)err; (void)fv;
}
__attribute__((weak)) int32_t carafe_file_paste_info(int32_t field, void *fv) {
    (void)fv; return field == 1 ? -1 : 0;
}
__attribute__((weak)) void carafe_on_file_pasted(
    int32_t nodeId, const char *name, const char *mime, int32_t sz, const char *b64, const char *err, void *fv
) {
    (void)nodeId; (void)name; (void)mime; (void)sz; (void)b64; (void)err; (void)fv;
}
__attribute__((weak)) uint8_t carafe_on_file_handle(
    const char *kind, int32_t targetId, int32_t handleId, const char *name, const char *mime, int32_t sz, const char *err, void *fv
) {
    (void)kind; (void)targetId; (void)handleId; (void)name; (void)mime; (void)sz; (void)err; (void)fv;
    return 0;
}
__attribute__((weak)) uint8_t carafe_back_action(void *fv) {
    (void)fv; return 0;
}
__attribute__((weak)) int32_t carafe_ime_info(int32_t field, void *fv) { (void)field; (void)fv; return -999999; }
__attribute__((weak)) const char *carafe_ime_text(void *fv) { (void)fv; return ""; }
__attribute__((weak)) void carafe_ime_set_selection(int32_t anchorU16, int32_t cursorU16, void *fv) {
    (void)anchorU16; (void)cursorU16; (void)fv;
}
__attribute__((weak)) uint8_t carafe_on_image_request(const char *url, void *fv) {
    (void)url; (void)fv; return 0;
}
__attribute__((weak)) void carafe_on_open_url(const char *url, void *fv) {
    (void)url; (void)fv;
}
__attribute__((weak)) void carafe_invalidate_gpu_state(void *fv) {
    (void)fv;
}

// ============================================================================
// JNI State & Cached Method IDs (UI Thread + Safe Detached Worker Threads)
// ============================================================================

static JavaVM *g_jvm = NULL;
static pthread_mutex_t g_jni_refs_mu = PTHREAD_MUTEX_INITIALIZER;
static jobject g_app_context = NULL;
static jobject g_activity = NULL;
static jobject g_bridge = NULL;
static jobject g_rasterizer = NULL;
static bool    g_booted = false;
static bool    g_inited = false;
static _Atomic int g_fonts_dirty = 0;
static char    g_files_dir[1024] = {0};
static char    g_cache_dir[1024] = {0};
static char   *g_pending_open_url = NULL;
static bool    g_has_pending_safe_area = false;
static double  g_pending_sa_t = 0.0, g_pending_sa_r = 0.0, g_pending_sa_b = 0.0, g_pending_sa_l = 0.0;
static bool    g_has_pending_keyboard_h = false;
static double  g_pending_keyboard_h = 0.0;
static bool    g_has_pending_dark = false;
static uint8_t g_pending_dark = 0;
static bool    g_has_pending_reduced_motion = false;
static uint8_t g_pending_reduced_motion = 0;
static char   *g_pending_locale = NULL;
static bool    g_has_pending_lifecycle = false;
static int32_t g_pending_lifecycle_fg = 1;
static pthread_key_t  g_jni_detach_key;
static pthread_once_t g_jni_key_once = PTHREAD_ONCE_INIT;

static jmethodID g_m_requestRedraw = NULL;
static jmethodID g_m_focusIme = NULL;
static jmethodID g_m_blurIme = NULL;
static jmethodID g_m_httpSend = NULL;
static jmethodID g_m_httpSendFileSlice = NULL;
static jmethodID g_m_httpAbort = NULL;
static jmethodID g_m_fileClose = NULL;
static jmethodID g_m_filePath = NULL;
static jmethodID g_m_sseOpen = NULL;
static jmethodID g_m_sseClose = NULL;
static jmethodID g_m_timerStart = NULL;
static jmethodID g_m_timerStop = NULL;
static jmethodID g_m_clipboardWrite = NULL;
static jmethodID g_m_clipboardRead = NULL;
static jmethodID g_m_openUrl = NULL;
static jmethodID g_m_reducedMotion = NULL;
static jmethodID g_m_darkMode = NULL;
static jmethodID g_m_systemLocale = NULL;
static jmethodID g_m_setWindowAppearance = NULL;
static jmethodID g_m_fetchImageAsync = NULL;
static jmethodID g_m_uploadImageBase64Async = NULL;
static jmethodID g_m_pickFiles = NULL;

static jmethodID g_m_configureFontSlot = NULL;
static jmethodID g_m_invalidateFonts = NULL;
static jmethodID g_m_registerFontFile = NULL;
static jmethodID g_m_unregisterFontFile = NULL;
static jmethodID g_m_measureText = NULL;
static jmethodID g_m_rasterizeText = NULL;
static jmethodID g_m_rasterizeIcon = NULL;

static void carafe_jni_thread_detach(void *arg) {
    (void)arg;
    if (g_jvm) {
        (*g_jvm)->DetachCurrentThread(g_jvm);
    }
}

static void carafe_jni_init_key(void) {
    pthread_key_create(&g_jni_detach_key, carafe_jni_thread_detach);
}

static JNIEnv *carafe_jni_env(void) {
    if (!g_jvm) return NULL;
    JNIEnv *env = NULL;
    if ((*g_jvm)->GetEnv(g_jvm, (void **)&env, JNI_VERSION_1_6) == JNI_OK) {
        return env;
    }
    if ((*g_jvm)->AttachCurrentThread(g_jvm, &env, NULL) == JNI_OK) {
        pthread_once(&g_jni_key_once, carafe_jni_init_key);
        pthread_setspecific(g_jni_detach_key, (void *)1);
        return env;
    }
    return NULL;
}

static bool carafe_jni_clear_exc(JNIEnv *env, const char *where) {
    if (env && (*env)->ExceptionCheck(env)) {
        LOGE("JNI exception in %s", where ? where : "unknown");
        (*env)->ExceptionDescribe(env);
        (*env)->ExceptionClear(env);
        return true;
    }
    return false;
}

static jobject carafe_acquire_bridge(JNIEnv *env) {
    if (!env) return NULL;
    pthread_mutex_lock(&g_jni_refs_mu);
    jobject ref = g_bridge ? (*env)->NewLocalRef(env, g_bridge) : NULL;
    pthread_mutex_unlock(&g_jni_refs_mu);
    carafe_jni_clear_exc(env, "acquire_bridge");
    return ref;
}

static jobject carafe_acquire_rasterizer(JNIEnv *env) {
    if (!env) return NULL;
    pthread_mutex_lock(&g_jni_refs_mu);
    jobject ref = g_rasterizer ? (*env)->NewLocalRef(env, g_rasterizer) : NULL;
    pthread_mutex_unlock(&g_jni_refs_mu);
    carafe_jni_clear_exc(env, "acquire_rasterizer");
    return ref;
}

// Thin accessors for downstream Android app host bridges linking into the same `.so`.
JavaVM *carafe_android_jvm(void) { return g_jvm; }

jobject carafe_android_app_context_ref(JNIEnv *env) {
    if (!env) return NULL;
    pthread_mutex_lock(&g_jni_refs_mu);
    jobject src = g_app_context ? g_app_context : g_activity;
    jobject ref = src ? (*env)->NewLocalRef(env, src) : NULL;
    pthread_mutex_unlock(&g_jni_refs_mu);
    carafe_jni_clear_exc(env, "app_context_ref");
    return ref;
}

jobject carafe_android_activity_ref(JNIEnv *env) {
    if (!env) return NULL;
    pthread_mutex_lock(&g_jni_refs_mu);
    jobject ref = g_activity ? (*env)->NewLocalRef(env, g_activity) : NULL;
    pthread_mutex_unlock(&g_jni_refs_mu);
    carafe_jni_clear_exc(env, "activity_ref");
    return ref;
}

jobject carafe_android_activity(void) {
    pthread_mutex_lock(&g_jni_refs_mu);
    jobject ref = g_app_context ? g_app_context : g_activity;
    pthread_mutex_unlock(&g_jni_refs_mu);
    return ref;
}

const char *carafe_android_files_dir(void) { return g_files_dir; }
const char *carafe_android_cache_dir(void) { return g_cache_dir; }

// Standard RFC 3629 UTF-8 -> JNI UTF-16 (`NewString`), safe for Emoji & CJK Extension B.
static jstring carafe_utf8_to_jstring_n(JNIEnv *env, const char *utf8, size_t len) {
    if (!env) return NULL;
    if (!utf8 || len == 0) {
        jchar empty = 0;
        jstring s = (*env)->NewString(env, &empty, 0);
        carafe_jni_clear_exc(env, "NewString(empty)");
        return s;
    }
    jchar stackBuf[256];
    jchar *buf = (len <= 256) ? stackBuf : (jchar *)malloc(len * sizeof(jchar));
    if (!buf) return NULL;

    size_t i = 0;
    jsize outLen = 0;
    const uint8_t *p = (const uint8_t *)utf8;
    while (i < len) {
        uint8_t c = p[i];
        if (c < 0x80) {
            buf[outLen++] = (jchar)c;
            i += 1;
        } else if ((c & 0xE0) == 0xC0 && i + 1 < len) {
            uint8_t c1 = p[i + 1];
            if ((c1 & 0xC0) == 0x80) {
                uint32_t cp = ((uint32_t)(c & 0x1F) << 6) | (uint32_t)(c1 & 0x3F);
                if (cp >= 0x80) {
                    buf[outLen++] = (jchar)cp;
                    i += 2;
                    continue;
                }
            }
            buf[outLen++] = 0xFFFD;
            i += 1;
        } else if ((c & 0xF0) == 0xE0 && i + 2 < len) {
            uint8_t c1 = p[i + 1], c2 = p[i + 2];
            if ((c1 & 0xC0) == 0x80 && (c2 & 0xC0) == 0x80) {
                uint32_t cp = ((uint32_t)(c & 0x0F) << 12)
                    | ((uint32_t)(c1 & 0x3F) << 6)
                    | (uint32_t)(c2 & 0x3F);
                if (cp >= 0x800 && !(cp >= 0xD800 && cp <= 0xDFFF)) {
                    buf[outLen++] = (jchar)cp;
                    i += 3;
                    continue;
                }
            }
            buf[outLen++] = 0xFFFD;
            i += 1;
        } else if ((c & 0xF8) == 0xF0 && i + 3 < len) {
            uint8_t c1 = p[i + 1], c2 = p[i + 2], c3 = p[i + 3];
            if ((c1 & 0xC0) == 0x80 && (c2 & 0xC0) == 0x80 && (c3 & 0xC0) == 0x80) {
                uint32_t cp = ((uint32_t)(c & 0x07) << 18)
                    | ((uint32_t)(c1 & 0x3F) << 12)
                    | ((uint32_t)(c2 & 0x3F) << 6)
                    | (uint32_t)(c3 & 0x3F);
                if (cp >= 0x10000 && cp <= 0x10FFFF) {
                    cp -= 0x10000;
                    buf[outLen++] = (jchar)(0xD800u | (cp >> 10));
                    buf[outLen++] = (jchar)(0xDC00u | (cp & 0x3FFu));
                    i += 4;
                    continue;
                }
            }
            buf[outLen++] = 0xFFFD;
            i += 1;
        } else {
            buf[outLen++] = 0xFFFD;
            i += 1;
        }
    }

    jstring s = (*env)->NewString(env, buf, outLen);
    carafe_jni_clear_exc(env, "NewString");
    if (buf != stackBuf) free(buf);
    return s;
}

static jstring carafe_new_jstring(JNIEnv *env, const char *utf8) {
    return carafe_utf8_to_jstring_n(env, utf8, utf8 ? strlen(utf8) : 0);
}

// JNI UTF-16 (`GetStringChars`) -> Standard RFC 3629 UTF-8 (heap-allocated, caller frees).
static char *carafe_jstring_to_utf8(JNIEnv *env, jstring js, size_t *outLen) {
    if (outLen) *outLen = 0;
    if (!env || !js) return NULL;
    jsize u16Len = (*env)->GetStringLength(env, js);
    if (carafe_jni_clear_exc(env, "GetStringLength") || u16Len < 0) return NULL;
    if (u16Len == 0) {
        char *empty = (char *)malloc(1);
        if (empty) empty[0] = '\0';
        return empty;
    }
    const jchar *u16 = (*env)->GetStringChars(env, js, NULL);
    if (carafe_jni_clear_exc(env, "GetStringChars") || !u16) return NULL;

    size_t maxBytes = (size_t)u16Len * 3 + 1;
    char *out = (char *)malloc(maxBytes);
    if (!out) {
        (*env)->ReleaseStringChars(env, js, u16);
        return NULL;
    }
    size_t pos = 0;
    for (jsize i = 0; i < u16Len; ) {
        uint32_t c = u16[i];
        uint32_t cp;
        if (c >= 0xD800u && c <= 0xDBFFu && i + 1 < u16Len) {
            uint32_t c2 = u16[i + 1];
            if (c2 >= 0xDC00u && c2 <= 0xDFFFu) {
                cp = 0x10000u + (((c - 0xD800u) << 10) | (c2 - 0xDC00u));
                i += 2;
            } else {
                cp = 0xFFFDu;
                i += 1;
            }
        } else if (c >= 0xD800u && c <= 0xDFFFu) {
            cp = 0xFFFDu;
            i += 1;
        } else {
            cp = c;
            i += 1;
        }
        if (cp < 0x80u) {
            out[pos++] = (char)cp;
        } else if (cp < 0x800u) {
            out[pos++] = (char)(0xC0u | (cp >> 6));
            out[pos++] = (char)(0x80u | (cp & 0x3Fu));
        } else if (cp < 0x10000u) {
            out[pos++] = (char)(0xE0u | (cp >> 12));
            out[pos++] = (char)(0x80u | ((cp >> 6) & 0x3Fu));
            out[pos++] = (char)(0x80u | (cp & 0x3Fu));
        } else {
            out[pos++] = (char)(0xF0u | (cp >> 18));
            out[pos++] = (char)(0x80u | ((cp >> 12) & 0x3Fu));
            out[pos++] = (char)(0x80u | ((cp >> 6) & 0x3Fu));
            out[pos++] = (char)(0x80u | (cp & 0x3Fu));
        }
    }
    out[pos] = '\0';
    (*env)->ReleaseStringChars(env, js, u16);
    if (outLen) *outLen = pos;
    return out;
}

// ============================================================================
// C Text Measurement Cache (2-Generation 2048-Slot Open-Addressed FNV-1a)
// ============================================================================

#define CARAFE_MT_SLOTS 2048
#define CARAFE_MT_MASK  (CARAFE_MT_SLOTS - 1)
#define CARAFE_MT_MAXB  192

typedef struct {
    uint64_t hash;
    uint32_t styleKey;
    uint16_t len;
    uint8_t  used;
    float    width;
    char     buf[CARAFE_MT_MAXB];
} CarafeMtSlot;

static CarafeMtSlot  g_mt_a[CARAFE_MT_SLOTS];
static CarafeMtSlot  g_mt_b[CARAFE_MT_SLOTS];
static CarafeMtSlot *g_mt_hot = g_mt_a;
static CarafeMtSlot *g_mt_warm = g_mt_b;
static int32_t       g_mt_hot_n = 0;

static void carafe_mt_clear(void) {
    memset(g_mt_a, 0, sizeof(g_mt_a));
    memset(g_mt_b, 0, sizeof(g_mt_b));
    g_mt_hot = g_mt_a;
    g_mt_warm = g_mt_b;
    g_mt_hot_n = 0;
}

static uint64_t carafe_fnv1a(uint64_t seed, const void *data, size_t len) {
    uint64_t h = 14695981039346656037ULL ^ seed;
    h *= 1099511628211ULL;
    const uint8_t *p = (const uint8_t *)data;
    for (size_t i = 0; i < len; i++) {
        h ^= (uint64_t)p[i];
        h *= 1099511628211ULL;
    }
    return h ? h : 1ULL;
}

static int carafe_mt_lookup(CarafeMtSlot *tbl, uint64_t h, uint32_t sk, const char *s, size_t len, float *outW) {
    uint32_t idx = (uint32_t)h & CARAFE_MT_MASK;
    for (uint32_t probe = 0; probe < 12; probe++) {
        CarafeMtSlot *sl = &tbl[(idx + probe) & CARAFE_MT_MASK];
        if (!sl->used) return 0;
        if (sl->hash == h && sl->styleKey == sk && sl->len == (uint16_t)len && memcmp(sl->buf, s, len) == 0) {
            *outW = sl->width;
            return 1;
        }
    }
    return 0;
}

static void carafe_mt_insert(uint64_t h, uint32_t sk, const char *s, size_t len, float w) {
    if (g_mt_hot_n >= 1024) {
        CarafeMtSlot *tmp = g_mt_warm;
        g_mt_warm = g_mt_hot;
        g_mt_hot = tmp;
        memset(g_mt_hot, 0, sizeof(g_mt_a));
        g_mt_hot_n = 0;
    }
    uint32_t idx = (uint32_t)h & CARAFE_MT_MASK;
    for (uint32_t probe = 0; probe < 12; probe++) {
        CarafeMtSlot *sl = &g_mt_hot[(idx + probe) & CARAFE_MT_MASK];
        if (!sl->used || (sl->hash == h && sl->styleKey == sk && sl->len == (uint16_t)len && memcmp(sl->buf, s, len) == 0)) {
            if (!sl->used) g_mt_hot_n++;
            sl->hash = h;
            sl->styleKey = sk;
            sl->len = (uint16_t)len;
            sl->used = 1;
            sl->width = w;
            memcpy(sl->buf, s, len);
            return;
        }
    }
}

// ============================================================================
// OpenGL ES 3.0 + EGL Renderer State
// ============================================================================

#define CARAFE_ATLAS_PAGES 4
#define CARAFE_ATLAS_SIZE  2048
#define CARAFE_GLYPH_CAP   4096
#define CARAFE_ICON_CAP    512
#define CARAFE_IMG_CAP     256
#define CARAFE_MAX_LAYERS  64

typedef struct {
    GLuint tex;
    int32_t colX;
    int32_t colW;
    int32_t shelfX;
    int32_t shelfY;
    int32_t shelfH;
} CarafeAtlasPage;

typedef struct {
    uint8_t  used;
    uint64_t hash;
    uint32_t styleKey;
    uint32_t colorKey;
    uint8_t  isEmoji;
    int32_t  page;
    float    u0, v0, u1, v1;
    float    logicalW, logicalH;
    float    adv, baselineOff;
    int32_t  pxTop, padLPx;
    uint16_t textLen;
    char    *text;
} CarafeGlyphEntry;

typedef struct {
    uint8_t  used;
    uint64_t hash;
    int32_t  iconPx;
    int32_t  stKey;
    int32_t  vbKey;
    int32_t  flags;
    int32_t  page;
    float    u0, v0, u1, v1;
    float    logicalW, logicalH;
    int32_t  padPx;
    uint16_t pathLen;
    char    *pathD;
} CarafeIconEntry;

typedef struct {
    uint8_t  used;
    uint8_t  loading;
    GLuint   tex;
    int32_t  width;
    int32_t  height;
    uint64_t lastUsedFrame;
    char    *url;
} CarafeImageEntry;

typedef struct {
    int32_t start;
    int32_t count;
    GLuint  imgTex;
    float   minY, maxY;
    float   minClipX, minClipY, maxClipR, maxClipB;
    uint8_t hasThumb;
    float   ocX, ocY, ocW, ocH;
} CarafeBatch;

typedef struct {
    int32_t *ops;
    int32_t  opCount;
    float   *f32s;
    int32_t  f32Count;
    int32_t *i32s;
    int32_t  i32Count;
    char   **strs;
    int32_t  strCount;
} CarafeRawLayer;

typedef struct {
    uint8_t  used;
    int32_t  id;
    GLuint   vao;
    GLuint   vbo;
    int32_t  capFloats;
    int32_t  attrOffset;
    int32_t  count;
    CarafeBatch *batches;
    int32_t  batchCount;
    int32_t  batchCap;
    int32_t  contentGen;
    int32_t  atlasGen;
    uint64_t lastFrame;
    uint8_t  hasPendingImages;
    CarafeRawLayer raw;
} CarafeLayerEntry;

typedef struct {
    CarafeLayerEntry *ent;
    float   bx, by, bw, bh;
    float   tx, ty, sc, op;
    float   cx, cy, cw, ch;
    float   scX, scY, scW, scH;
    float   shX, shY;
    int32_t flags;
    uint8_t hasElastic;
    int32_t elasticCount;
    float   elasticBands[128];
    float   elasticTailDy;
} CarafeFrameLayer;

typedef struct {
    EGLDisplay display;
    EGLConfig  config;
    EGLContext context;
    EGLSurface surface;
    ANativeWindow *window;
    bool glReady;

    int32_t pixelW;
    int32_t pixelH;
    float   logicalW;
    float   logicalH;
    float   dpr;
    float   cachedDpr;

    GLuint prog;
    GLint  uViewport, uDpr, uTextGamma, uBgLum;
    GLint  uScrollClip, uScrollShift, uScrollChild;
    GLint  uElasticCount, uElasticCuts, uElasticDys, uElasticTailDy;
    GLint  uLayerXf, uLayerClip, uBlitRect, uBlitColor;
    GLint  uAtlas0, uAtlas1, uAtlas2, uAtlas3, uImage;

    GLuint dummyTex;
    GLuint boundAtlas[CARAFE_ATLAS_PAGES];
    GLuint boundImg;
    int32_t glViewportW, glViewportH;
    uint32_t glClearBg;
    bool glClearBgValid;
    bool glScrollActive;
    bool glElasticActive;
    bool glLayerXfActive;

    CarafeAtlasPage pages[CARAFE_ATLAS_PAGES];
    int32_t activePage;
    int32_t atlasSize;
    int32_t atlasInvalidationGen;
    int32_t atlasEvictions;

    CarafeGlyphEntry glyphs[CARAFE_GLYPH_CAP];
    CarafeIconEntry  icons[CARAFE_ICON_CAP];
    CarafeImageEntry images[CARAFE_IMG_CAP];
    CarafeLayerEntry layers[CARAFE_MAX_LAYERS];

    CarafeFrameLayer activeFrameLayers[CARAFE_MAX_LAYERS];
    int32_t activeFrameLayerCount;
    uint32_t lastBgColor;
    uint64_t frameSeq;

    float  *packBuf;
    int32_t packCap;
    bool    presentedScrollThisStep;
} CarafeAndroidGl;

static CarafeAndroidGl g_gl = {
    .display = EGL_NO_DISPLAY,
    .context = EGL_NO_CONTEXT,
    .surface = EGL_NO_SURFACE,
};

// ============================================================================
// UTF-8 & Text Segmentation Helpers (Aligned with `host/web/carafe.js`)
// ============================================================================

static uint32_t utf8_decode(const char *s, size_t len, size_t *pos) {
    size_t i = *pos;
    if (i >= len) return 0;
    uint8_t c = (uint8_t)s[i];
    if (c < 0x80) { *pos = i + 1; return c; }
    if ((c & 0xE0) == 0xC0 && i + 1 < len) {
        *pos = i + 2;
        return ((uint32_t)(c & 0x1F) << 6) | (uint32_t)((uint8_t)s[i + 1] & 0x3F);
    }
    if ((c & 0xF0) == 0xE0 && i + 2 < len) {
        *pos = i + 3;
        return ((uint32_t)(c & 0x0F) << 12)
             | ((uint32_t)((uint8_t)s[i + 1] & 0x3F) << 6)
             | (uint32_t)((uint8_t)s[i + 2] & 0x3F);
    }
    if ((c & 0xF8) == 0xF0 && i + 3 < len) {
        *pos = i + 4;
        return ((uint32_t)(c & 0x07) << 18)
             | ((uint32_t)((uint8_t)s[i + 1] & 0x3F) << 12)
             | ((uint32_t)((uint8_t)s[i + 2] & 0x3F) << 6)
             | (uint32_t)((uint8_t)s[i + 3] & 0x3F);
    }
    *pos = i + 1;
    return c;
}

static inline int is_cjk_punct(uint32_t c) {
    return (c >= 0x3000 && c <= 0x303F) || (c >= 0xFF00 && c <= 0xFF65)
        || c == 0x2013 || c == 0x2014 || c == 0x2018 || c == 0x2019
        || c == 0x201C || c == 0x201D || c == 0x2026 || c == 0x00B7 || c == 0x30FB;
}

static inline int is_cjk_single(uint32_t c) {
    return !is_cjk_punct(c)
        && ((c >= 0x3040 && c <= 0x9FFF) || (c >= 0xAC00 && c <= 0xD7AF)
         || (c >= 0xF900 && c <= 0xFAFF) || (c >= 0xFF66 && c <= 0xFFEF));
}

static inline int is_token_break(uint32_t c) {
    return c == '/' || c == '.' || c == ':' || c == '-' || c == '_' || c == ',' || c == ';'
        || c == '(' || c == ')' || c == '[' || c == ']' || c == '{' || c == '}';
}

static inline int is_complex_cp(uint32_t c) {
    return (c >= 0x0300 && c <= 0x036F) || (c >= 0x0590 && c <= 0x0EFF)
        || (c >= 0x1000 && c <= 0x109F) || (c >= 0x1100 && c <= 0x11FF)
        || (c >= 0x1780 && c <= 0x17FF) || c == 0x200D || (c >= 0xFE00 && c <= 0xFE0F);
}

static inline int32_t font_slot_of(int32_t fid) {
    return (fid & 3) | ((fid & 16) >> 2);
}

static inline GLenum atlas_tex_unit(int32_t pageIdx) {
    return (GLenum)(GL_TEXTURE0 + (pageIdx >= 2 ? pageIdx + 1 : pageIdx));
}

static inline float atlas_page_mode(int32_t pageIdx) {
    return pageIdx == 0 ? 1.0f : pageIdx == 1 ? 2.0f : pageIdx == 2 ? 5.0f : 6.0f;
}

// ============================================================================
// GL Shader, Atlas & Resource Lifecycle
// ============================================================================

static GLuint gl_compile_shader(GLenum type, const char *src) {
    GLuint sh = glCreateShader(type);
    glShaderSource(sh, 1, &src, NULL);
    glCompileShader(sh);
    GLint ok = 0;
    glGetShaderiv(sh, GL_COMPILE_STATUS, &ok);
    if (!ok) {
        char log[1024];
        glGetShaderInfoLog(sh, sizeof(log), NULL, log);
        LOGE("Shader compile error (%u): %s", (unsigned)type, log);
        glDeleteShader(sh);
        return 0;
    }
    return sh;
}

static void gl_free_raw_layer(CarafeRawLayer *raw) {
    free(raw->ops);
    free(raw->f32s);
    free(raw->i32s);
    if (raw->strs) {
        for (int32_t i = 0; i < raw->strCount; i++) free(raw->strs[i]);
        free(raw->strs);
    }
    memset(raw, 0, sizeof(*raw));
}

static void gl_clear_glyph_cache(int32_t onlyPage) {
    for (int32_t i = 0; i < CARAFE_GLYPH_CAP; i++) {
        if (g_gl.glyphs[i].used && (onlyPage < 0 || g_gl.glyphs[i].page == onlyPage)) {
            free(g_gl.glyphs[i].text);
            memset(&g_gl.glyphs[i], 0, sizeof(g_gl.glyphs[i]));
        }
    }
    for (int32_t i = 0; i < CARAFE_ICON_CAP; i++) {
        if (g_gl.icons[i].used && (onlyPage < 0 || g_gl.icons[i].page == onlyPage)) {
            free(g_gl.icons[i].pathD);
            memset(&g_gl.icons[i], 0, sizeof(g_gl.icons[i]));
        }
    }
}

static void gl_init_atlas_page(int32_t idx) {
    CarafeAtlasPage *p = &g_gl.pages[idx];
    if (p->tex == 0) {
        glGenTextures(1, &p->tex);
    }
    glActiveTexture(atlas_tex_unit(idx));
    glBindTexture(GL_TEXTURE_2D, p->tex);
    g_gl.boundAtlas[idx] = p->tex;
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_LINEAR);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_LINEAR);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA8, g_gl.atlasSize, g_gl.atlasSize, 0, GL_RGBA, GL_UNSIGNED_BYTE, NULL);
    p->colX = 0;
    p->colW = g_gl.atlasSize < 1024 ? g_gl.atlasSize : 1024;
    p->shelfX = 2;
    p->shelfY = 2;
    p->shelfH = 0;
}

static void gl_reset_all_pages(float dpr) {
    for (int32_t i = 0; i < CARAFE_ATLAS_PAGES; i++) {
        if (g_gl.pages[i].tex != 0) gl_init_atlas_page(i);
    }
    g_gl.activePage = 0;
    g_gl.cachedDpr = dpr;
    gl_clear_glyph_cache(-1);
    g_gl.atlasInvalidationGen++;
    for (int32_t i = 0; i < CARAFE_MAX_LAYERS; i++) {
        if (g_gl.layers[i].used) {
            g_gl.layers[i].contentGen = -1;
            g_gl.layers[i].atlasGen = -1;
        }
    }
}

static CarafeAtlasPage *gl_rotate_page(void) {
    int32_t nextIdx = (g_gl.activePage + 1) % CARAFE_ATLAS_PAGES;
    bool evicted = (g_gl.pages[nextIdx].tex != 0);
    gl_init_atlas_page(nextIdx);
    if (evicted) {
        g_gl.atlasEvictions++;
        g_gl.atlasInvalidationGen++;
        gl_clear_glyph_cache(nextIdx);
    }
    g_gl.activePage = nextIdx;
    return &g_gl.pages[nextIdx];
}

static CarafeAtlasPage *gl_alloc_atlas_rect(int32_t pxW, int32_t pxH, int32_t *outX, int32_t *outY) {
    CarafeAtlasPage *p = &g_gl.pages[g_gl.activePage];
    if (p->tex == 0) gl_init_atlas_page(g_gl.activePage);
    int32_t colW = p->colW;
    if (pxW + 4 <= colW) {
        if (p->shelfX + pxW + 2 >= p->colX + colW) {
            p->shelfX = p->colX + 2;
            p->shelfY += p->shelfH + 2;
            p->shelfH = 0;
        }
        if (p->shelfY + pxH + 2 >= g_gl.atlasSize) {
            if (p->colX + colW * 2 <= g_gl.atlasSize) {
                p->colX += colW;
                p->shelfX = p->colX + 2;
                p->shelfY = 2;
                p->shelfH = 0;
            } else {
                p = gl_rotate_page();
            }
        }
        *outX = p->shelfX;
        *outY = p->shelfY;
        return p;
    }
    if (p->colX > 0) p = gl_rotate_page();
    else if (p->shelfX + pxW + 2 >= g_gl.atlasSize) {
        p->shelfX = 2;
        p->shelfY += p->shelfH + 2;
        p->shelfH = 0;
    }
    if (p->shelfY + pxH + 2 >= g_gl.atlasSize) p = gl_rotate_page();
    *outX = p->shelfX;
    *outY = p->shelfY;
    return p;
}

static void gl_setup_layer_vao(CarafeLayerEntry *ent, int32_t initFloats) {
    if (ent->vao == 0) glGenVertexArrays(1, &ent->vao);
    if (ent->vbo == 0) glGenBuffers(1, &ent->vbo);
    glBindVertexArray(ent->vao);
    glBindBuffer(GL_ARRAY_BUFFER, ent->vbo);
    glBufferData(GL_ARRAY_BUFFER, (GLsizeiptr)((size_t)initFloats * sizeof(float)), NULL, GL_DYNAMIC_DRAW);
    GLsizei stride = 22 * (GLsizei)sizeof(float);
    const int sizes[6] = {4, 4, 4, 4, 2, 4};
    const int offs[6] = {0, 4, 8, 12, 16, 18};
    for (int loc = 0; loc < 6; loc++) {
        glEnableVertexAttribArray((GLuint)loc);
        glVertexAttribPointer((GLuint)loc, sizes[loc], GL_FLOAT, GL_FALSE, stride, (const void *)((uintptr_t)offs[loc] * sizeof(float)));
        glVertexAttribDivisor((GLuint)loc, 1);
    }
    glBindVertexArray(0);
    ent->capFloats = initFloats;
    ent->attrOffset = 0;
}

static void gl_set_attr_base(CarafeLayerEntry *ent, int32_t baseInst) {
    if (ent->attrOffset == baseInst) return;
    ent->attrOffset = baseInst;
    GLsizei stride = 22 * (GLsizei)sizeof(float);
    uintptr_t b = (uintptr_t)baseInst * (uintptr_t)stride;
    glVertexAttribPointer(0, 4, GL_FLOAT, GL_FALSE, stride, (const void *)(b + 0));
    glVertexAttribPointer(1, 4, GL_FLOAT, GL_FALSE, stride, (const void *)(b + 16));
    glVertexAttribPointer(2, 4, GL_FLOAT, GL_FALSE, stride, (const void *)(b + 32));
    glVertexAttribPointer(3, 4, GL_FLOAT, GL_FALSE, stride, (const void *)(b + 48));
    glVertexAttribPointer(4, 2, GL_FLOAT, GL_FALSE, stride, (const void *)(b + 64));
    glVertexAttribPointer(5, 4, GL_FLOAT, GL_FALSE, stride, (const void *)(b + 72));
}

static bool gl_init_resources(void) {
    GLuint vs = gl_compile_shader(GL_VERTEX_SHADER, CARAFE_GLES3_VS);
    GLuint fs = gl_compile_shader(GL_FRAGMENT_SHADER, CARAFE_GLES3_FS);
    if (!vs || !fs) {
        if (vs) glDeleteShader(vs);
        if (fs) glDeleteShader(fs);
        return false;
    }
    g_gl.prog = glCreateProgram();
    glAttachShader(g_gl.prog, vs);
    glAttachShader(g_gl.prog, fs);
    glLinkProgram(g_gl.prog);
    glDeleteShader(vs);
    glDeleteShader(fs);
    GLint linked = 0;
    glGetProgramiv(g_gl.prog, GL_LINK_STATUS, &linked);
    if (!linked) {
        char log[1024];
        glGetProgramInfoLog(g_gl.prog, sizeof(log), NULL, log);
        LOGE("Program link error: %s", log);
        glDeleteProgram(g_gl.prog);
        g_gl.prog = 0;
        return false;
    }

    g_gl.uViewport     = glGetUniformLocation(g_gl.prog, "u_viewport");
    g_gl.uDpr          = glGetUniformLocation(g_gl.prog, "u_dpr");
    g_gl.uTextGamma    = glGetUniformLocation(g_gl.prog, "u_textGamma");
    g_gl.uBgLum        = glGetUniformLocation(g_gl.prog, "u_bgLum");
    g_gl.uScrollClip   = glGetUniformLocation(g_gl.prog, "u_scrollClip");
    g_gl.uScrollShift  = glGetUniformLocation(g_gl.prog, "u_scrollShift");
    g_gl.uScrollChild  = glGetUniformLocation(g_gl.prog, "u_scrollChild");
    g_gl.uElasticCount = glGetUniformLocation(g_gl.prog, "u_elasticCount");
    g_gl.uElasticCuts  = glGetUniformLocation(g_gl.prog, "u_elasticCuts");
    g_gl.uElasticDys   = glGetUniformLocation(g_gl.prog, "u_elasticDys");
    g_gl.uElasticTailDy = glGetUniformLocation(g_gl.prog, "u_elasticTailDy");
    g_gl.uLayerXf      = glGetUniformLocation(g_gl.prog, "u_layerXf");
    g_gl.uLayerClip    = glGetUniformLocation(g_gl.prog, "u_layerClip");
    g_gl.uBlitRect     = glGetUniformLocation(g_gl.prog, "u_blitRect");
    g_gl.uBlitColor    = glGetUniformLocation(g_gl.prog, "u_blitColor");
    g_gl.uAtlas0       = glGetUniformLocation(g_gl.prog, "u_atlas0");
    g_gl.uAtlas1       = glGetUniformLocation(g_gl.prog, "u_atlas1");
    g_gl.uAtlas2       = glGetUniformLocation(g_gl.prog, "u_atlas2");
    g_gl.uAtlas3       = glGetUniformLocation(g_gl.prog, "u_atlas3");
    g_gl.uImage        = glGetUniformLocation(g_gl.prog, "u_image");

    GLint maxTex = 2048;
    glGetIntegerv(GL_MAX_TEXTURE_SIZE, &maxTex);
    g_gl.atlasSize = maxTex < CARAFE_ATLAS_SIZE ? maxTex : CARAFE_ATLAS_SIZE;

    glGenTextures(1, &g_gl.dummyTex);
    glActiveTexture(GL_TEXTURE2);
    glBindTexture(GL_TEXTURE_2D, g_gl.dummyTex);
    g_gl.boundImg = g_gl.dummyTex;
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
    uint8_t zeroPx[4] = {0, 0, 0, 0};
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA8, 1, 1, 0, GL_RGBA, GL_UNSIGNED_BYTE, zeroPx);

    memset(g_gl.pages, 0, sizeof(g_gl.pages));
    memset(g_gl.boundAtlas, 0, sizeof(g_gl.boundAtlas));
    gl_init_atlas_page(0);
    g_gl.activePage = 0;
    g_gl.cachedDpr = 0.0f;
    g_gl.atlasInvalidationGen++;

    glEnable(GL_BLEND);
    glBlendFunc(GL_ONE, GL_ONE_MINUS_SRC_ALPHA);
    glPixelStorei(GL_UNPACK_ALIGNMENT, 4);

    glUseProgram(g_gl.prog);
    glUniform1i(g_gl.uAtlas0, 0);
    glUniform1i(g_gl.uAtlas1, 1);
    glUniform1i(g_gl.uImage, 2);
    glUniform1i(g_gl.uAtlas2, 3);
    glUniform1i(g_gl.uAtlas3, 4);
    glUniform1f(g_gl.uTextGamma, 1.0f);
    glUniform1f(g_gl.uBgLum, 1.0f);
    glUniform4f(g_gl.uLayerXf, 0.0f, 0.0f, 1.0f, 1.0f);
    glUniform4f(g_gl.uLayerClip, 0.0f, 0.0f, 0.0f, 0.0f);
    glUniform4f(g_gl.uBlitRect, 0.0f, 0.0f, 0.0f, 0.0f);
    glUniform4f(g_gl.uBlitColor, 0.0f, 0.0f, 0.0f, 1.0f);
    glUniform4f(g_gl.uScrollClip, 0.0f, 0.0f, 0.0f, 0.0f);
    glUniform2f(g_gl.uScrollShift, 0.0f, 0.0f);
    glUniform1f(g_gl.uScrollChild, 0.0f);
    glUniform1i(g_gl.uElasticCount, -1);

    // Discard any stale image entries left over from between surfaceDestroyed and surfaceCreated.
    for (int32_t i = 0; i < CARAFE_IMG_CAP; i++) {
        if (g_gl.images[i].used) {
            free(g_gl.images[i].url);
            memset(&g_gl.images[i], 0, sizeof(g_gl.images[i]));
        }
    }

    g_gl.glViewportW = -1;
    g_gl.glViewportH = -1;
    g_gl.glClearBgValid = false;
    g_gl.glScrollActive = false;
    g_gl.glElasticActive = false;
    g_gl.glLayerXfActive = false;
    g_gl.activeFrameLayerCount = 0;
    g_gl.glReady = true;
    return true;
}

static void gl_destroy_resources(void) {
    if (!g_gl.glReady) return;
    gl_clear_glyph_cache(-1);
    for (int32_t i = 0; i < CARAFE_ATLAS_PAGES; i++) {
        if (g_gl.pages[i].tex) {
            glDeleteTextures(1, &g_gl.pages[i].tex);
            g_gl.pages[i].tex = 0;
        }
    }
    for (int32_t i = 0; i < CARAFE_IMG_CAP; i++) {
        if (g_gl.images[i].used) {
            if (g_gl.images[i].tex) glDeleteTextures(1, &g_gl.images[i].tex);
            free(g_gl.images[i].url);
            memset(&g_gl.images[i], 0, sizeof(g_gl.images[i]));
        }
    }
    for (int32_t i = 0; i < CARAFE_MAX_LAYERS; i++) {
        if (g_gl.layers[i].used) {
            if (g_gl.layers[i].vao) glDeleteVertexArrays(1, &g_gl.layers[i].vao);
            if (g_gl.layers[i].vbo) glDeleteBuffers(1, &g_gl.layers[i].vbo);
            free(g_gl.layers[i].batches);
            gl_free_raw_layer(&g_gl.layers[i].raw);
            memset(&g_gl.layers[i], 0, sizeof(g_gl.layers[i]));
        }
    }
    if (g_gl.dummyTex) {
        glDeleteTextures(1, &g_gl.dummyTex);
        g_gl.dummyTex = 0;
    }
    if (g_gl.prog) {
        glDeleteProgram(g_gl.prog);
        g_gl.prog = 0;
    }
    g_gl.activeFrameLayerCount = 0;
    g_gl.glReady = false;
}

// ============================================================================
// Atlas Rasterization via Android `Bitmap` + `AndroidBitmap_lockPixels`
// ============================================================================

static void gl_upload_bitmap_subrect(int32_t pageIdx, int32_t dstX, int32_t dstY, int32_t pxW, int32_t pxH, JNIEnv *env, jobject bitmap) {
    AndroidBitmapInfo info;
    if (AndroidBitmap_getInfo(env, bitmap, &info) != ANDROID_BITMAP_RESULT_SUCCESS) return;
    void *pixels = NULL;
    if (AndroidBitmap_lockPixels(env, bitmap, &pixels) != ANDROID_BITMAP_RESULT_SUCCESS || !pixels) return;

    CarafeAtlasPage *p = &g_gl.pages[pageIdx];
    glActiveTexture(atlas_tex_unit(pageIdx));
    glBindTexture(GL_TEXTURE_2D, p->tex);
    g_gl.boundAtlas[pageIdx] = p->tex;

    glPixelStorei(GL_UNPACK_ROW_LENGTH, (GLint)(info.stride / 4));
    glTexSubImage2D(GL_TEXTURE_2D, 0, dstX, dstY, pxW, pxH, GL_RGBA, GL_UNSIGNED_BYTE, pixels);
    glPixelStorei(GL_UNPACK_ROW_LENGTH, 0);

    AndroidBitmap_unlockPixels(env, bitmap);
}

static CarafeGlyphEntry *gl_get_glyph(
    const char *str, size_t len, int32_t fid, float sizePx, int32_t weight,
    float r, float g, float b, float dpr, bool isEmoji
) {
    if (!str || len == 0 || !g_gl.glReady) return NULL;
    if (g_gl.cachedDpr == 0.0f) g_gl.cachedDpr = dpr;
    else if (fabsf(dpr - g_gl.cachedDpr) > 0.01f) gl_reset_all_pages(dpr);

    int32_t slotIdx = font_slot_of(fid);
    int32_t wNorm = weight >= 700 ? 700 : weight >= 600 ? 600 : weight >= 500 ? 500 : 400;
    uint32_t styleKey = ((uint32_t)(slotIdx & 7) << 21) | ((uint32_t)(wNorm & 1023) << 11) | ((uint32_t)lrintf(sizePx * 10.0f) & 2047u);
    uint32_t colorKey = isEmoji
        ? (((uint32_t)lrintf(r * 255.0f) << 16) | ((uint32_t)lrintf(g * 255.0f) << 8) | (uint32_t)lrintf(b * 255.0f))
        : 0u;
    uint64_t seed = ((uint64_t)styleKey << 32) ^ (uint64_t)colorKey ^ (isEmoji ? 0x55AAULL : 0ULL);
    uint64_t h = carafe_fnv1a(seed, str, len);

    uint32_t mask = CARAFE_GLYPH_CAP - 1;
    uint32_t idx = (uint32_t)h & mask;
    int32_t freeSlot = -1;
    for (uint32_t probe = 0; probe < 24; probe++) {
        uint32_t si = (idx + probe) & mask;
        CarafeGlyphEntry *e = &g_gl.glyphs[si];
        if (!e->used) {
            if (freeSlot < 0) freeSlot = (int32_t)si;
            break;
        }
        if (e->hash == h && e->styleKey == styleKey && e->colorKey == colorKey && e->isEmoji == (uint8_t)isEmoji
            && e->textLen == (uint16_t)len && memcmp(e->text, str, len) == 0) {
            return e;
        }
    }
    if (freeSlot < 0) {
        freeSlot = (int32_t)(idx & mask);
        free(g_gl.glyphs[freeSlot].text);
        memset(&g_gl.glyphs[freeSlot], 0, sizeof(CarafeGlyphEntry));
    }

    JNIEnv *env = carafe_jni_env();
    jobject rast = carafe_acquire_rasterizer(env);
    if (!env || !rast || !g_m_rasterizeText) {
        if (rast) (*env)->DeleteLocalRef(env, rast);
        return NULL;
    }

    char *tmp = (char *)malloc(len + 1);
    if (!tmp) {
        (*env)->DeleteLocalRef(env, rast);
        return NULL;
    }
    memcpy(tmp, str, len);
    tmp[len] = '\0';
    jstring jText = carafe_utf8_to_jstring_n(env, str, len);
    jfloatArray jOut = (*env)->NewFloatArray(env, 6);
    if (carafe_jni_clear_exc(env, "gl_get_glyph.alloc") || !jText || !jOut) {
        if (jText) (*env)->DeleteLocalRef(env, jText);
        if (jOut) (*env)->DeleteLocalRef(env, jOut);
        (*env)->DeleteLocalRef(env, rast);
        free(tmp);
        return NULL;
    }

    jobject bmp = (*env)->CallObjectMethod(
        env, rast, g_m_rasterizeText,
        jText, (jint)(fid & 19), (jfloat)sizePx, (jint)wNorm, (jfloat)dpr,
        (jboolean)(isEmoji ? JNI_TRUE : JNI_FALSE),
        (jint)lrintf(r * 255.0f), (jint)lrintf(g * 255.0f), (jint)lrintf(b * 255.0f),
        jOut
    );
    if (carafe_jni_clear_exc(env, "rasterizeText")) {
        if (bmp) (*env)->DeleteLocalRef(env, bmp);
        bmp = NULL;
    }
    jfloat m[6] = {0};
    if (bmp) {
        (*env)->GetFloatArrayRegion(env, jOut, 0, 6, m);
        if (carafe_jni_clear_exc(env, "rasterizeText.GetFloatArrayRegion")) {
            (*env)->DeleteLocalRef(env, bmp);
            bmp = NULL;
        }
    }
    (*env)->DeleteLocalRef(env, jText);
    (*env)->DeleteLocalRef(env, jOut);
    (*env)->DeleteLocalRef(env, rast);

    if (!bmp) {
        free(tmp);
        return NULL;
    }

    int32_t pxW = (int32_t)m[2], pxH = (int32_t)m[3];
    int32_t pxTop = (int32_t)m[4], padLPx = (int32_t)m[5];
    if (pxW <= 0 || pxH <= 0 || pxW > g_gl.atlasSize - 4 || pxH > g_gl.atlasSize - 4) {
        (*env)->DeleteLocalRef(env, bmp);
        free(tmp);
        return NULL;
    }

    int32_t ax = 0, ay = 0;
    CarafeAtlasPage *p = gl_alloc_atlas_rect(pxW, pxH, &ax, &ay);
    int32_t pgIdx = g_gl.activePage;
    gl_upload_bitmap_subrect(pgIdx, ax, ay, pxW, pxH, env, bmp);
    (*env)->DeleteLocalRef(env, bmp);

    p->shelfX += pxW + 2;
    if (pxH > p->shelfH) p->shelfH = pxH;

    float invAtlas = 1.0f / (float)g_gl.atlasSize;
    float invDpr = dpr > 0.0f ? (1.0f / dpr) : 1.0f;

    CarafeGlyphEntry *e = &g_gl.glyphs[freeSlot];
    e->used = 1;
    e->hash = h;
    e->styleKey = styleKey;
    e->colorKey = colorKey;
    e->isEmoji = (uint8_t)isEmoji;
    e->page = pgIdx;
    e->u0 = (float)ax * invAtlas;
    e->v0 = (float)ay * invAtlas;
    e->u1 = (float)(ax + pxW) * invAtlas;
    e->v1 = (float)(ay + pxH) * invAtlas;
    e->logicalW = (float)pxW * invDpr;
    e->logicalH = (float)pxH * invDpr;
    e->adv = m[0];
    e->baselineOff = m[1];
    e->pxTop = pxTop;
    e->padLPx = padLPx;
    e->textLen = (uint16_t)len;
    e->text = tmp;
    return e;
}

static CarafeIconEntry *gl_get_icon(
    const char *pathD, size_t len, float sizePx, float strokePx, float viewBox, int32_t flags, float dpr
) {
    if (!pathD || len == 0 || sizePx <= 0.0f || !g_gl.glReady) return NULL;
    if (g_gl.cachedDpr == 0.0f) g_gl.cachedDpr = dpr;
    else if (fabsf(dpr - g_gl.cachedDpr) > 0.01f) gl_reset_all_pages(dpr);

    float vb = viewBox > 0.0f ? viewBox : 24.0f;
    int32_t iconPx = (int32_t)lrintf(sizePx * dpr);
    if (iconPx < 1) iconPx = 1;
    int32_t stKey = (int32_t)lrintf(fmaxf(0.0f, strokePx) * 20.0f);
    int32_t vbKey = (int32_t)lrintf(vb * 4.0f);
    uint64_t seed = ((uint64_t)(uint32_t)iconPx << 32) ^ ((uint64_t)(uint32_t)stKey << 16) ^ ((uint64_t)(uint32_t)vbKey << 4) ^ (uint64_t)(uint32_t)flags;
    uint64_t h = carafe_fnv1a(seed, pathD, len);

    uint32_t mask = CARAFE_ICON_CAP - 1;
    uint32_t idx = (uint32_t)h & mask;
    int32_t freeSlot = -1;
    for (uint32_t probe = 0; probe < 16; probe++) {
        uint32_t si = (idx + probe) & mask;
        CarafeIconEntry *e = &g_gl.icons[si];
        if (!e->used) {
            if (freeSlot < 0) freeSlot = (int32_t)si;
            break;
        }
        if (e->hash == h && e->iconPx == iconPx && e->stKey == stKey && e->vbKey == vbKey
            && e->flags == flags && e->pathLen == (uint16_t)len && memcmp(e->pathD, pathD, len) == 0) {
            return e;
        }
    }
    if (freeSlot < 0) {
        freeSlot = (int32_t)(idx & mask);
        free(g_gl.icons[freeSlot].pathD);
        memset(&g_gl.icons[freeSlot], 0, sizeof(CarafeIconEntry));
    }

    JNIEnv *env = carafe_jni_env();
    jobject rast = carafe_acquire_rasterizer(env);
    if (!env || !rast || !g_m_rasterizeIcon) {
        if (rast) (*env)->DeleteLocalRef(env, rast);
        return NULL;
    }

    char *tmp = (char *)malloc(len + 1);
    if (!tmp) {
        (*env)->DeleteLocalRef(env, rast);
        return NULL;
    }
    memcpy(tmp, pathD, len);
    tmp[len] = '\0';
    jstring jPath = carafe_utf8_to_jstring_n(env, pathD, len);
    jfloatArray jOut = (*env)->NewFloatArray(env, 3);
    if (carafe_jni_clear_exc(env, "gl_get_icon.alloc") || !jPath || !jOut) {
        if (jPath) (*env)->DeleteLocalRef(env, jPath);
        if (jOut) (*env)->DeleteLocalRef(env, jOut);
        (*env)->DeleteLocalRef(env, rast);
        free(tmp);
        return NULL;
    }

    jobject bmp = (*env)->CallObjectMethod(
        env, rast, g_m_rasterizeIcon,
        jPath, (jfloat)sizePx, (jfloat)strokePx, (jfloat)vb, (jint)flags, (jfloat)dpr, jOut
    );
    if (carafe_jni_clear_exc(env, "rasterizeIcon")) {
        if (bmp) (*env)->DeleteLocalRef(env, bmp);
        bmp = NULL;
    }
    jfloat m[3] = {0};
    if (bmp) {
        (*env)->GetFloatArrayRegion(env, jOut, 0, 3, m);
        if (carafe_jni_clear_exc(env, "rasterizeIcon.GetFloatArrayRegion")) {
            (*env)->DeleteLocalRef(env, bmp);
            bmp = NULL;
        }
    }
    (*env)->DeleteLocalRef(env, jPath);
    (*env)->DeleteLocalRef(env, jOut);
    (*env)->DeleteLocalRef(env, rast);

    if (!bmp) {
        free(tmp);
        return NULL;
    }

    int32_t pxW = (int32_t)m[0], pxH = (int32_t)m[1], padPx = (int32_t)m[2];
    if (pxW <= 0 || pxH <= 0 || pxW > g_gl.atlasSize - 4 || pxH > g_gl.atlasSize - 4) {
        (*env)->DeleteLocalRef(env, bmp);
        free(tmp);
        return NULL;
    }

    int32_t ax = 0, ay = 0;
    CarafeAtlasPage *p = gl_alloc_atlas_rect(pxW, pxH, &ax, &ay);
    int32_t pgIdx = g_gl.activePage;
    gl_upload_bitmap_subrect(pgIdx, ax, ay, pxW, pxH, env, bmp);
    (*env)->DeleteLocalRef(env, bmp);

    p->shelfX += pxW + 2;
    if (pxH > p->shelfH) p->shelfH = pxH;

    float invAtlas = 1.0f / (float)g_gl.atlasSize;
    float invDpr = dpr > 0.0f ? (1.0f / dpr) : 1.0f;

    CarafeIconEntry *e = &g_gl.icons[freeSlot];
    e->used = 1;
    e->hash = h;
    e->iconPx = iconPx;
    e->stKey = stKey;
    e->vbKey = vbKey;
    e->flags = flags;
    e->page = pgIdx;
    e->u0 = (float)ax * invAtlas;
    e->v0 = (float)ay * invAtlas;
    e->u1 = (float)(ax + pxW) * invAtlas;
    e->v1 = (float)(ay + pxH) * invAtlas;
    e->logicalW = (float)pxW * invDpr;
    e->logicalH = (float)pxH * invDpr;
    e->padPx = padPx;
    e->pathLen = (uint16_t)len;
    e->pathD = tmp;
    return e;
}

// ============================================================================
// Image Cache (`OP_IMAGE` & `carafe_host_upload_image`)
// ============================================================================

static void gl_invalidate_layers_using_tex(GLuint tex) {
    if (tex == 0) return;
    for (int32_t i = 0; i < CARAFE_MAX_LAYERS; i++) {
        CarafeLayerEntry *ent = &g_gl.layers[i];
        if (!ent->used) continue;
        for (int32_t bi = 0; bi < ent->batchCount; bi++) {
            if (ent->batches[bi].imgTex == tex) {
                ent->contentGen = -1;
                break;
            }
        }
    }
}

static void gl_release_image_entry(CarafeImageEntry *e) {
    if (!e || !e->used) return;
    if (e->tex) {
        GLuint oldTex = e->tex;
        gl_invalidate_layers_using_tex(oldTex);
        if (g_gl.boundImg == oldTex) g_gl.boundImg = 0;
        if (g_gl.glReady) glDeleteTextures(1, &oldTex);
    }
    free(e->url);
    memset(e, 0, sizeof(*e));
}

static CarafeImageEntry *gl_find_image(const char *url) {
    if (!url || url[0] == '\0') return NULL;
    for (int32_t i = 0; i < CARAFE_IMG_CAP; i++) {
        if (g_gl.images[i].used && g_gl.images[i].url && strcmp(g_gl.images[i].url, url) == 0) {
            g_gl.images[i].lastUsedFrame = g_gl.frameSeq;
            return &g_gl.images[i];
        }
    }
    return NULL;
}

static CarafeImageEntry *gl_find_or_alloc_image(const char *url, bool *outCreated) {
    if (outCreated) *outCreated = false;
    if (!url || url[0] == '\0') return NULL;
    int32_t freeIdx = -1;
    int32_t lruIdleIdx = -1;
    uint64_t lruIdleFrame = UINT64_MAX;
    int32_t lruAnyIdx = -1;
    uint64_t lruAnyFrame = UINT64_MAX;

    for (int32_t i = 0; i < CARAFE_IMG_CAP; i++) {
        CarafeImageEntry *cur = &g_gl.images[i];
        if (cur->used) {
            if (cur->url && strcmp(cur->url, url) == 0) {
                cur->lastUsedFrame = g_gl.frameSeq;
                return cur;
            }
            if (!cur->loading && cur->lastUsedFrame < lruIdleFrame) {
                lruIdleFrame = cur->lastUsedFrame;
                lruIdleIdx = i;
            }
            if (cur->lastUsedFrame < lruAnyFrame) {
                lruAnyFrame = cur->lastUsedFrame;
                lruAnyIdx = i;
            }
        } else if (freeIdx < 0) {
            freeIdx = i;
        }
    }

    int32_t slot = freeIdx;
    if (slot < 0) {
        slot = (lruIdleIdx >= 0) ? lruIdleIdx : lruAnyIdx;
        if (slot < 0) return NULL;
        gl_release_image_entry(&g_gl.images[slot]);
    }

    CarafeImageEntry *e = &g_gl.images[slot];
    memset(e, 0, sizeof(*e));
    e->used = 1;
    e->loading = 1;
    e->lastUsedFrame = g_gl.frameSeq;
    e->url = strdup(url);
    if (outCreated) *outCreated = true;
    return e;
}

static void gl_upload_image_bitmap(CarafeImageEntry *e, JNIEnv *env, jobject bitmap, int32_t natW, int32_t natH) {
    if (!e) return;
    if (!g_gl.glReady) {
        // Surface is currently destroyed: drop the slot cleanly so it is re-fetched after recreation.
        free(e->url);
        memset(e, 0, sizeof(*e));
        return;
    }
    e->loading = 0;
    e->lastUsedFrame = g_gl.frameSeq;
    if (!bitmap || natW <= 0 || natH <= 0) {
        if (e->tex) {
            gl_invalidate_layers_using_tex(e->tex);
            glDeleteTextures(1, &e->tex);
            e->tex = 0;
        }
        e->width = 0;
        e->height = 0;
        return;
    }
    AndroidBitmapInfo info;
    if (AndroidBitmap_getInfo(env, bitmap, &info) != ANDROID_BITMAP_RESULT_SUCCESS) return;
    void *pixels = NULL;
    if (AndroidBitmap_lockPixels(env, bitmap, &pixels) != ANDROID_BITMAP_RESULT_SUCCESS || !pixels) return;

    if (e->tex == 0) glGenTextures(1, &e->tex);
    glActiveTexture(GL_TEXTURE2);
    glBindTexture(GL_TEXTURE_2D, e->tex);
    g_gl.boundImg = e->tex;
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_LINEAR);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_LINEAR);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
    glPixelStorei(GL_UNPACK_ROW_LENGTH, (GLint)(info.stride / 4));
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA8, (GLsizei)info.width, (GLsizei)info.height, 0, GL_RGBA, GL_UNSIGNED_BYTE, pixels);
    glPixelStorei(GL_UNPACK_ROW_LENGTH, 0);
    AndroidBitmap_unlockPixels(env, bitmap);

    e->width = natW;
    e->height = natH;
    for (int32_t i = 0; i < CARAFE_MAX_LAYERS; i++) {
        if (g_gl.layers[i].used && g_gl.layers[i].hasPendingImages) {
            g_gl.layers[i].contentGen = -1;
        }
    }
}

static CarafeImageEntry *gl_get_image(const char *url) {
    bool created = false;
    CarafeImageEntry *e = gl_find_or_alloc_image(url, &created);
    if (!e || !created) return e;
    if (g_inited && carafe_on_image_request(url, NULL) != 0) {
        return e;
    }
    JNIEnv *env = carafe_jni_env();
    jobject br = carafe_acquire_bridge(env);
    if (env && br && g_m_fetchImageAsync) {
        jstring ju = carafe_new_jstring(env, url);
        if (ju) {
            (*env)->CallVoidMethod(env, br, g_m_fetchImageAsync, ju);
            carafe_jni_clear_exc(env, "fetchImageAsync");
            (*env)->DeleteLocalRef(env, ju);
        }
    }
    if (br) (*env)->DeleteLocalRef(env, br);
    return e;
}

// ============================================================================
// Layer Packing & Compositing (Exact Parity with `host/web/carafe.js`)
// ============================================================================

static float *gl_ensure_pack(int32_t needed) {
    if (needed <= g_gl.packCap) return g_gl.packBuf;
    int32_t cap = g_gl.packCap > 0 ? g_gl.packCap : (22 * 1024);
    while (cap < needed) cap *= 2;
    float *next = (float *)realloc(g_gl.packBuf, (size_t)cap * sizeof(float));
    if (!next) return NULL;
    g_gl.packBuf = next;
    g_gl.packCap = cap;
    return next;
}

static CarafeLayerEntry *gl_get_or_create_layer(int32_t layerId) {
    int32_t freeIdx = -1;
    for (int32_t i = 0; i < CARAFE_MAX_LAYERS; i++) {
        if (g_gl.layers[i].used) {
            if (g_gl.layers[i].id == layerId) return &g_gl.layers[i];
        } else if (freeIdx < 0) {
            freeIdx = i;
        }
    }
    if (freeIdx < 0) return NULL;
    CarafeLayerEntry *ent = &g_gl.layers[freeIdx];
    memset(ent, 0, sizeof(*ent));
    ent->used = 1;
    ent->id = layerId;
    ent->contentGen = -1;
    ent->atlasGen = -1;
    gl_setup_layer_vao(ent, layerId == 0 ? (22 * 1024) : (22 * 128));
    return ent;
}

static void gl_save_raw_layer(
    CarafeLayerEntry *ent,
    const int32_t *ops, int32_t startOi, int32_t endOi,
    const float *f32s, int32_t startFi, int32_t endFi,
    const int32_t *i32s, int32_t startIi, int32_t endIi,
    const char *const *strs, int32_t strCount
) {
    gl_free_raw_layer(&ent->raw);
    int32_t opN = endOi - startOi;
    int32_t fN = endFi - startFi;
    int32_t iN = endIi - startIi;
    if (opN <= 0) return;
    ent->raw.ops = (int32_t *)malloc((size_t)opN * sizeof(int32_t));
    if (ent->raw.ops) memcpy(ent->raw.ops, ops + startOi, (size_t)opN * sizeof(int32_t));
    ent->raw.opCount = opN;
    if (fN > 0) {
        ent->raw.f32s = (float *)malloc((size_t)fN * sizeof(float));
        if (ent->raw.f32s) memcpy(ent->raw.f32s, f32s + startFi, (size_t)fN * sizeof(float));
        ent->raw.f32Count = fN;
    }
    if (iN > 0) {
        ent->raw.i32s = (int32_t *)malloc((size_t)iN * sizeof(int32_t));
        if (ent->raw.i32s) memcpy(ent->raw.i32s, i32s + startIi, (size_t)iN * sizeof(int32_t));
        ent->raw.i32Count = iN;
    }
    // Compact only strings referenced by this layer (O(|ops| + |S_layer|) instead of O(L_dirty * S_total)).
    if (strCount > 0 && ent->raw.ops && ent->raw.i32s && iN > 0) {
        static int32_t *s_remap = NULL;
        static int32_t s_remapCap = 0;
        static int32_t *s_touched = NULL;
        static int32_t s_touchedCap = 0;
        if (strCount > s_remapCap) {
            int32_t ncap = strCount * 2 + 64;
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
            int32_t op = ent->raw.ops[k];
            int32_t strSlot = -1;
            if (op == 1 && lfi + 22 <= fN) {
                lfi += 22;
            } else if (op == 2 && lfi + 13 <= fN && lii + 3 <= iN) {
                strSlot = lii;
                lfi += 13; lii += 3;
            } else if (op == 3 && lfi + 13 <= fN) {
                lfi += 13;
            } else if (op == 4 && lfi + 14 <= fN && lii + 1 <= iN) {
                strSlot = lii;
                lfi += 14; lii += 1;
            } else if (op == 5 && lii + 4 <= iN) {
                lii += 4;
            } else if (op == 7 && lfi + 13 <= fN && lii + 2 <= iN) {
                strSlot = lii;
                lfi += 13; lii += 2;
            } else if (op == 8 && lfi + 4 <= fN) {
                lfi += 4;
            }
            if (strSlot >= 0) {
                int32_t sid = ent->raw.i32s[strSlot];
                if (sid >= 0 && sid < strCount) {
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
                            localStrs[mapped] = strdup(strs[sid] ? strs[sid] : "");
                            s_remap[sid] = mapped;
                            if (touchedN >= s_touchedCap) {
                                int32_t tcap = s_touchedCap > 0 ? s_touchedCap * 2 : 64;
                                int32_t *nt = (int32_t *)realloc(s_touched, (size_t)tcap * sizeof(int32_t));
                                if (nt) { s_touched = nt; s_touchedCap = tcap; }
                            }
                            if (touchedN < s_touchedCap) s_touched[touchedN++] = sid;
                        }
                    }
                    ent->raw.i32s[strSlot] = mapped;
                }
            }
        }
        for (int32_t k = 0; k < touchedN; k++) s_remap[s_touched[k]] = -1;
        ent->raw.strs = localStrs;
        ent->raw.strCount = localStrN;
    }
}

static void gl_push_batch_inst(
    CarafeLayerEntry *ent, int32_t instIdx, const float *inst,
    GLuint imgTex, float curOcX, float curOcY, float curOcW, float curOcH
) {
    float iy = inst[1], ih = inst[3], mode = inst[17];
    float cx = inst[18], cy = inst[19], cr = cx + inst[20], cb = cy + inst[21];
    uint8_t isThumb = (mode < -0.5f && mode > -1.5f) ? 1 : 0;

    CarafeBatch *cur = (ent->batchCount > 0) ? &ent->batches[ent->batchCount - 1] : NULL;
    bool ocChanged = cur && (cur->ocX != curOcX || cur->ocY != curOcY || cur->ocW != curOcW || cur->ocH != curOcH);
    bool clipWidens = cur && (cx < cur->minClipX - 0.5f || cy < cur->minClipY - 0.5f
        || cr > cur->maxClipR + 0.5f || cb > cur->maxClipB + 0.5f);
    bool chromeToScroll = cur && cur->minClipY <= 0.5f && cy > cur->minClipY + 1.0f && cur->count <= 32;
    bool bandOverflow = cur && cur->count >= 96
        && (fmaxf(cur->maxY, iy + ih) - fminf(cur->minY, iy)) > 512.0f;

    if (!cur || (imgTex && cur->imgTex && cur->imgTex != imgTex)
        || isThumb != cur->hasThumb || ocChanged || clipWidens || chromeToScroll || bandOverflow) {
        if (ent->batchCount >= ent->batchCap) {
            int32_t ncap = ent->batchCap > 0 ? ent->batchCap * 2 : 16;
            CarafeBatch *nb = (CarafeBatch *)realloc(ent->batches, (size_t)ncap * sizeof(CarafeBatch));
            if (!nb) return;
            ent->batches = nb;
            ent->batchCap = ncap;
        }
        CarafeBatch *b = &ent->batches[ent->batchCount++];
        b->start = instIdx;
        b->count = 1;
        b->imgTex = imgTex;
        b->minY = iy;
        b->maxY = iy + ih;
        b->minClipX = cx;
        b->minClipY = cy;
        b->maxClipR = cr;
        b->maxClipB = cb;
        b->hasThumb = isThumb;
        b->ocX = curOcX;
        b->ocY = curOcY;
        b->ocW = curOcW;
        b->ocH = curOcH;
    } else {
        if (imgTex && !cur->imgTex) cur->imgTex = imgTex;
        if (iy < cur->minY) cur->minY = iy;
        if (iy + ih > cur->maxY) cur->maxY = iy + ih;
        if (cx < cur->minClipX) cur->minClipX = cx;
        if (cy < cur->minClipY) cur->minClipY = cy;
        if (cr > cur->maxClipR) cur->maxClipR = cr;
        if (cb > cur->maxClipB) cur->maxClipB = cb;
        if (isThumb) cur->hasThumb = 1;
        cur->count++;
    }
}

static void gl_pack_and_upload_layer(
    CarafeLayerEntry *ent,
    const int32_t *ops, int32_t startOi, int32_t endOi,
    const float *f32s, int32_t f32Count, int32_t startFi,
    const int32_t *i32s, int32_t i32Count, int32_t startIi,
    const char *const *strs, int32_t strCount,
    float dpr, int32_t contentGen
) {
    ent->batchCount = 0;
    ent->hasPendingImages = 0;
    int32_t len = 0;
    float curOcX = 0, curOcY = 0, curOcW = 0, curOcH = 0;
    float invDpr = dpr > 0.0f ? (1.0f / dpr) : 1.0f;

    int32_t fi = startFi, ii = startIi;
    for (int32_t oi = startOi; oi < endOi; oi++) {
        int32_t op = ops[oi];
        if (op == 1 && fi + 22 <= f32Count) {
            float *b = gl_ensure_pack(len + 22);
            if (!b) break;
            memcpy(b + len, f32s + fi, 22 * sizeof(float));
            float qf = f32s[fi + 17];
            b[len + 17] = (qf == -3.0f) ? -3.0f : (qf < -1.5f ? -2.0f : (qf < -0.5f ? -1.0f : 0.0f));
            gl_push_batch_inst(ent, len / 22, b + len, 0, curOcX, curOcY, curOcW, curOcH);
            len += 22;
            fi += 22;
        } else if (op == 2 && fi + 13 <= f32Count && ii + 3 <= i32Count) {
            float tx = f32s[fi], ty = f32s[fi + 1];
            float tScale = f32s[fi + 2] > 0.001f ? f32s[fi + 2] : 1.0f;
            float sz = f32s[fi + 3];
            float r = f32s[fi + 4], g = f32s[fi + 5], bl = f32s[fi + 6], a = f32s[fi + 7];
            float cx = f32s[fi + 8], cy = f32s[fi + 9], cw = f32s[fi + 10], ch = f32s[fi + 11];
            float ls = f32s[fi + 12];
            int32_t sid = i32s[ii], fid = i32s[ii + 1], wt = i32s[ii + 2];
            fi += 13;
            ii += 3;
            bool hasLs = fabsf(ls) > 0.0005f;
            if (sid >= 0 && sid < strCount && a > 0.001f && strs[sid] && strs[sid][0] != '\0') {
                const char *full = strs[sid];
                size_t flen = strlen(full);
                bool hasComplex = false;
                for (size_t p = 0; p < flen; ) {
                    uint32_t cp = utf8_decode(full, flen, &p);
                    if (is_complex_cp(cp)) { hasComplex = true; break; }
                }
                float curX = tx;
                if (hasComplex) {
                    CarafeGlyphEntry *e = gl_get_glyph(full, flen, fid, sz, wt, r, g, bl, dpr, false);
                    if (e) {
                        float *b = gl_ensure_pack(len + 22);
                        if (b) {
                            float snapX = (tScale == 1.0f) ? (roundf(curX * dpr) * invDpr) : curX;
                            float finalX = (tScale == 1.0f) ? (snapX - (float)e->padLPx * invDpr) : (curX - (float)e->padLPx * invDpr * tScale);
                            float finalY = (tScale == 1.0f)
                                ? ((roundf((ty + e->baselineOff) * dpr) - (float)e->pxTop) * invDpr)
                                : (ty + (e->baselineOff - (float)e->pxTop * invDpr) * tScale);
                            b[len + 0] = finalX; b[len + 1] = finalY; b[len + 2] = e->logicalW * tScale; b[len + 3] = e->logicalH * tScale;
                            b[len + 4] = e->u0; b[len + 5] = e->v0; b[len + 6] = e->u1; b[len + 7] = e->v1;
                            b[len + 8] = r; b[len + 9] = g; b[len + 10] = bl; b[len + 11] = a;
                            b[len + 12] = 1.0f; b[len + 13] = 1.0f; b[len + 14] = 0.0f; b[len + 15] = 0.0f;
                            b[len + 16] = 0.0f; b[len + 17] = atlas_page_mode(e->page);
                            b[len + 18] = cx; b[len + 19] = cy; b[len + 20] = cw; b[len + 21] = ch;
                            gl_push_batch_inst(ent, len / 22, b + len, 0, curOcX, curOcY, curOcW, curOcH);
                            len += 22;
                        }
                    }
                } else {
                    float spaceW = -1.0f;
                    size_t pos = 0;
                    while (pos < flen) {
                        size_t nextPos = pos;
                        uint32_t cp = utf8_decode(full, flen, &nextPos);
                        if (cp == ' ') {
                            size_t spaces = 1;
                            if (!hasLs) {
                                while (nextPos < flen && full[nextPos] == ' ') { nextPos++; spaces++; }
                            }
                            if (spaceW < 0.0f) {
                                extern float carafe_host_measure_text(const char *, int32_t, float, int32_t);
                                spaceW = carafe_host_measure_text(" ", fid & 19, sz, wt);
                            }
                            curX += (spaceW * (float)spaces + (hasLs && nextPos < flen ? ls : 0.0f)) * tScale;
                            pos = nextPos;
                            continue;
                        }
                        size_t tokEnd = nextPos;
                        bool isEmoji = (cp > 0xFFFF);
                        if (!hasLs && !isEmoji && !is_cjk_single(cp) && !is_cjk_punct(cp)) {
                            int chars = 1;
                            while (tokEnd < flen && chars < 20) {
                                size_t peek = tokEnd;
                                uint32_t ncp = utf8_decode(full, flen, &peek);
                                if (ncp == ' ' || ncp > 0xFFFF || is_cjk_single(ncp) || is_cjk_punct(ncp)) break;
                                tokEnd = peek;
                                chars++;
                                if (chars >= 4 && is_token_break(ncp)) break;
                            }
                        }
                        CarafeGlyphEntry *e = gl_get_glyph(full + pos, tokEnd - pos, fid, sz, wt, r, g, bl, dpr, isEmoji);
                        if (e) {
                            float *b = gl_ensure_pack(len + 22);
                            if (b) {
                                float snapX = (tScale == 1.0f) ? (roundf(curX * dpr) * invDpr) : curX;
                                float finalX = (tScale == 1.0f) ? (snapX - (float)e->padLPx * invDpr) : (curX - (float)e->padLPx * invDpr * tScale);
                                float finalY = (tScale == 1.0f)
                                    ? ((roundf((ty + e->baselineOff) * dpr) - (float)e->pxTop) * invDpr)
                                    : (ty + (e->baselineOff - (float)e->pxTop * invDpr) * tScale);
                                b[len + 0] = finalX; b[len + 1] = finalY; b[len + 2] = e->logicalW * tScale; b[len + 3] = e->logicalH * tScale;
                                b[len + 4] = e->u0; b[len + 5] = e->v0; b[len + 6] = e->u1; b[len + 7] = e->v1;
                                b[len + 8] = isEmoji ? 1.0f : r; b[len + 9] = isEmoji ? 1.0f : g; b[len + 10] = isEmoji ? 1.0f : bl; b[len + 11] = a;
                                b[len + 12] = isEmoji ? 0.0f : 1.0f; b[len + 13] = 1.0f; b[len + 14] = 0.0f; b[len + 15] = 0.0f;
                                b[len + 16] = 0.0f; b[len + 17] = atlas_page_mode(e->page);
                                b[len + 18] = cx; b[len + 19] = cy; b[len + 20] = cw; b[len + 21] = ch;
                                gl_push_batch_inst(ent, len / 22, b + len, 0, curOcX, curOcY, curOcW, curOcH);
                                len += 22;
                            }
                            curX += (e->adv + (hasLs && tokEnd < flen ? ls : 0.0f)) * tScale;
                        }
                        pos = tokEnd;
                    }
                }
            }
        } else if (op == 3 && fi + 13 <= f32Count) {
            float *b = gl_ensure_pack(len + 22);
            if (!b) break;
            float x1 = f32s[fi], y1 = f32s[fi + 1], x2 = f32s[fi + 2], y2 = f32s[fi + 3], th = f32s[fi + 4];
            float dxL = fabsf(x2 - x1), dyL = fabsf(y2 - y1);
            b[len + 4] = f32s[fi + 5]; b[len + 5] = f32s[fi + 6]; b[len + 6] = f32s[fi + 7]; b[len + 7] = f32s[fi + 8];
            b[len + 8] = 0; b[len + 9] = 0; b[len + 10] = 0; b[len + 11] = 0;
            b[len + 18] = f32s[fi + 9]; b[len + 19] = f32s[fi + 10]; b[len + 20] = f32s[fi + 11]; b[len + 21] = f32s[fi + 12];
            if (dxL >= 0.01f && dyL >= 0.01f) {
                float lp = th * 0.5f + 1.5f;
                float bx = fminf(x1, x2) - lp, by = fminf(y1, y2) - lp;
                b[len + 0] = bx; b[len + 1] = by; b[len + 2] = dxL + lp * 2.0f; b[len + 3] = dyL + lp * 2.0f;
                b[len + 12] = x1 - bx; b[len + 13] = y1 - by; b[len + 14] = x2 - bx; b[len + 15] = y2 - by;
                b[len + 16] = th * 0.5f; b[len + 17] = 4.0f;
            } else {
                b[len + 0] = dxL < 0.01f ? (x1 - th * 0.5f) : fminf(x1, x2);
                b[len + 1] = dyL < 0.01f ? (y1 - th * 0.5f) : fminf(y1, y2);
                b[len + 2] = fmaxf(dxL, th); b[len + 3] = fmaxf(dyL, th);
                b[len + 12] = 0; b[len + 13] = 0; b[len + 14] = 0; b[len + 15] = 0;
                b[len + 16] = 0; b[len + 17] = 0;
            }
            gl_push_batch_inst(ent, len / 22, b + len, 0, curOcX, curOcY, curOcW, curOcH);
            len += 22;
            fi += 13;
        } else if (op == 4 && fi + 14 <= f32Count && ii + 1 <= i32Count) {
            float rad = f32s[fi + 8], alpha = f32s[fi + 9];
            int32_t uid = i32s[ii];
            if (uid >= 0 && uid < strCount && alpha > 0.001f && strs[uid]) {
                CarafeImageEntry *ie = gl_get_image(strs[uid]);
                if (ie && ie->tex && ie->width > 0 && ie->height > 0) {
                    float *b = gl_ensure_pack(len + 22);
                    if (b) {
                        b[len + 0] = f32s[fi]; b[len + 1] = f32s[fi + 1]; b[len + 2] = f32s[fi + 2]; b[len + 3] = f32s[fi + 3];
                        b[len + 4] = f32s[fi + 4]; b[len + 5] = f32s[fi + 5]; b[len + 6] = f32s[fi + 6]; b[len + 7] = f32s[fi + 7];
                        b[len + 8] = 0; b[len + 9] = 0; b[len + 10] = 0; b[len + 11] = alpha;
                        b[len + 12] = 0; b[len + 13] = 0; b[len + 14] = 0; b[len + 15] = 0;
                        b[len + 16] = rad; b[len + 17] = 3.0f;
                        b[len + 18] = f32s[fi + 10]; b[len + 19] = f32s[fi + 11]; b[len + 20] = f32s[fi + 12]; b[len + 21] = f32s[fi + 13];
                        gl_push_batch_inst(ent, len / 22, b + len, ie->tex, curOcX, curOcY, curOcW, curOcH);
                        len += 22;
                    }
                } else if (ie && ie->loading) {
                    ent->hasPendingImages = 1;
                }
            }
            fi += 14;
            ii += 1;
        } else if (op == 7 && fi + 13 <= f32Count && ii + 2 <= i32Count) {
            float ix = f32s[fi], iy = f32s[fi + 1], sz = f32s[fi + 2], sw = f32s[fi + 3];
            float r = f32s[fi + 4], g = f32s[fi + 5], bl = f32s[fi + 6], a = f32s[fi + 7], vb = f32s[fi + 8];
            float cx = f32s[fi + 9], cy = f32s[fi + 10], cw = f32s[fi + 11], ch = f32s[fi + 12];
            int32_t sid = i32s[ii], flags = i32s[ii + 1];
            fi += 13;
            ii += 2;
            if (sid >= 0 && sid < strCount && a > 0.001f && sz > 0.0f && strs[sid]) {
                CarafeIconEntry *e = gl_get_icon(strs[sid], strlen(strs[sid]), sz, sw, vb, flags, dpr);
                if (e) {
                    float *b = gl_ensure_pack(len + 22);
                    if (b) {
                        b[len + 0] = (roundf(ix * dpr) - (float)e->padPx) * invDpr;
                        b[len + 1] = (roundf(iy * dpr) - (float)e->padPx) * invDpr;
                        b[len + 2] = e->logicalW; b[len + 3] = e->logicalH;
                        b[len + 4] = e->u0; b[len + 5] = e->v0; b[len + 6] = e->u1; b[len + 7] = e->v1;
                        b[len + 8] = r; b[len + 9] = g; b[len + 10] = bl; b[len + 11] = a;
                        b[len + 12] = 1.0f; b[len + 13] = 0.0f; b[len + 14] = 0.0f; b[len + 15] = 0.0f;
                        b[len + 16] = 0.0f; b[len + 17] = atlas_page_mode(e->page);
                        b[len + 18] = cx; b[len + 19] = cy; b[len + 20] = cw; b[len + 21] = ch;
                        gl_push_batch_inst(ent, len / 22, b + len, 0, curOcX, curOcY, curOcW, curOcH);
                        len += 22;
                    }
                }
            }
        } else if (op == 8 && fi + 4 <= f32Count) {
            curOcX = f32s[fi]; curOcY = f32s[fi + 1]; curOcW = f32s[fi + 2]; curOcH = f32s[fi + 3];
            fi += 4;
        } else if (op == 5 && ii + 4 <= i32Count) {
            ii += 4;
        }
    }

    ent->count = len / 22;
    if (len > 0) {
        glBindBuffer(GL_ARRAY_BUFFER, ent->vbo);
        if (len > ent->capFloats) {
            ent->capFloats = g_gl.packCap;
            glBufferData(GL_ARRAY_BUFFER, (GLsizeiptr)((size_t)ent->capFloats * sizeof(float)), NULL, GL_DYNAMIC_DRAW);
        }
        glBufferSubData(GL_ARRAY_BUFFER, 0, (GLsizeiptr)((size_t)len * sizeof(float)), g_gl.packBuf);
    }
    ent->contentGen = contentGen;
    ent->atlasGen = g_gl.atlasInvalidationGen;
}

static void gl_repack_raw_layer(CarafeLayerEntry *ent, float dpr) {
    if (!ent || !ent->raw.ops || ent->raw.opCount <= 0) {
        if (ent) ent->atlasGen = g_gl.atlasInvalidationGen;
        return;
    }
    int32_t preEv = g_gl.atlasEvictions;
    gl_pack_and_upload_layer(
        ent,
        ent->raw.ops, 0, ent->raw.opCount,
        ent->raw.f32s, ent->raw.f32Count, 0,
        ent->raw.i32s, ent->raw.i32Count, 0,
        (const char *const *)ent->raw.strs, ent->raw.strCount,
        dpr, ent->contentGen
    );
    if (g_gl.atlasEvictions != preEv) {
        gl_pack_and_upload_layer(
            ent,
            ent->raw.ops, 0, ent->raw.opCount,
            ent->raw.f32s, ent->raw.f32Count, 0,
            ent->raw.i32s, ent->raw.i32Count, 0,
            (const char *const *)ent->raw.strs, ent->raw.strCount,
            dpr, ent->contentGen
        );
    }
}

static void gl_set_scroll_uniform(bool active, float x, float y, float w, float h, float dy, float ty, bool child) {
    if (!active) {
        if (!g_gl.glScrollActive) return;
        glUniform4f(g_gl.uScrollClip, 0.0f, 0.0f, 0.0f, 0.0f);
        glUniform2f(g_gl.uScrollShift, 0.0f, 0.0f);
        glUniform1f(g_gl.uScrollChild, 0.0f);
        g_gl.glScrollActive = false;
        return;
    }
    glUniform4f(g_gl.uScrollClip, x, y, w, h);
    glUniform2f(g_gl.uScrollShift, dy, ty);
    glUniform1f(g_gl.uScrollChild, child ? 1.0f : 0.0f);
    g_gl.glScrollActive = true;
}

static void gl_set_elastic_uniform(const CarafeFrameLayer *fl) {
    if (!fl || !fl->hasElastic) {
        if (!g_gl.glElasticActive) return;
        glUniform1i(g_gl.uElasticCount, -1);
        g_gl.glElasticActive = false;
        return;
    }
    int32_t n = fl->elasticCount;
    if (n < 0) n = 0;
    if (n > 64) n = 64;
    float cuts[64] = {0}, dys[64] = {0};
    for (int32_t i = 0; i < n; i++) {
        cuts[i] = fl->elasticBands[i * 2];
        dys[i] = fl->elasticBands[i * 2 + 1];
    }
    glUniform1i(g_gl.uElasticCount, n);
    if (n > 0) {
        glUniform4fv(g_gl.uElasticCuts, 16, cuts);
        glUniform4fv(g_gl.uElasticDys, 16, dys);
    }
    glUniform1f(g_gl.uElasticTailDy, fl->elasticTailDy);
    g_gl.glElasticActive = true;
}

static void gl_set_layer_uniform(bool active, float tx, float ty, float sc, float op, float cx, float cy, float cw, float ch) {
    if (!active) {
        if (!g_gl.glLayerXfActive) return;
        glUniform4f(g_gl.uLayerXf, 0.0f, 0.0f, 1.0f, 1.0f);
        glUniform4f(g_gl.uLayerClip, 0.0f, 0.0f, 0.0f, 0.0f);
        g_gl.glLayerXfActive = false;
        return;
    }
    glUniform4f(g_gl.uLayerXf, tx, ty, sc, op);
    glUniform4f(g_gl.uLayerClip, cx, cy, cw, ch);
    g_gl.glLayerXfActive = true;
}

static void gl_bind_atlas_textures(void) {
    for (int32_t i = 0; i < CARAFE_ATLAS_PAGES; i++) {
        GLuint tex = g_gl.pages[i].tex ? g_gl.pages[i].tex : g_gl.dummyTex;
        if (g_gl.boundAtlas[i] != tex) {
            glActiveTexture(atlas_tex_unit(i));
            glBindTexture(GL_TEXTURE_2D, tex);
            g_gl.boundAtlas[i] = tex;
        }
    }
    if (g_gl.boundImg == 0) {
        glActiveTexture(GL_TEXTURE2);
        glBindTexture(GL_TEXTURE_2D, g_gl.dummyTex);
        g_gl.boundImg = g_gl.dummyTex;
    }
}

static void gl_draw_layer_batches(
    CarafeLayerEntry *ent,
    float scX, float scY, float scW, float scH, float shiftY, bool baseChild,
    float lTx, float lTy, float lSc, float lOp, float lCx, float lCy, float lCw, float lCh, bool hasBaseXf
) {
    if (!ent || ent->batchCount <= 0) return;
    bool cullScroll = (scW > 0.0f && scH > 0.0f);
    float scR = scX + scW, scB = scY + scH;
    float cullPad = g_gl.glElasticActive ? 200.0f : 2.0f;
    bool curChild = baseChild;
    bool ocOverridden = false;

    glBindVertexArray(ent->vao);
    glBindBuffer(GL_ARRAY_BUFFER, ent->vbo);
    for (int32_t bi = 0; bi < ent->batchCount; bi++) {
        const CarafeBatch *bt = &ent->batches[bi];
        if (bt->count <= 0) continue;
        bool hasOc = (bt->ocW > 0.0f && bt->ocH > 0.0f);
        bool matchesSc = cullScroll && hasOc
            && fabsf(bt->ocX - scX) <= 0.5f && fabsf(bt->ocY - scY) <= 0.5f
            && fabsf(bt->ocW - scW) <= 0.5f && fabsf(bt->ocH - scH) <= 0.5f;
        if (cullScroll && !bt->hasThumb
            && (matchesSc || (bt->minClipX >= scX - 0.5f && bt->minClipY >= scY - 0.5f
                              && bt->maxClipR <= scR + 0.5f && bt->maxClipB <= scB + 0.5f))
            && (bt->maxY + shiftY < scY - cullPad || bt->minY + shiftY > scB + cullPad)) {
            continue;
        }
        bool ocOut = hasOc && (bt->minClipY < bt->ocY - 0.5f || bt->maxClipB > bt->ocY + bt->ocH + 0.5f);
        bool wantChild = (matchesSc && ocOut) ? true : baseChild;
        if (wantChild != curChild) {
            glUniform1f(g_gl.uScrollChild, wantChild ? 1.0f : 0.0f);
            curChild = wantChild;
        }
        if (!matchesSc && ocOut) {
            float ox0 = bt->ocX * lSc + lTx, oy0 = bt->ocY * lSc + lTy;
            float ox1 = ox0 + bt->ocW * lSc, oy1 = oy0 + bt->ocH * lSc;
            if (lCw > 0.0f && lCh > 0.0f) {
                ox0 = fmaxf(ox0, lCx); oy0 = fmaxf(oy0, lCy);
                ox1 = fminf(ox1, lCx + lCw); oy1 = fminf(oy1, lCy + lCh);
            }
            if (ox1 <= ox0 || oy1 <= oy0) continue;
            gl_set_layer_uniform(true, lTx, lTy, lSc, lOp, ox0, oy0, ox1 - ox0, oy1 - oy0);
            ocOverridden = true;
        } else if (ocOverridden) {
            gl_set_layer_uniform(hasBaseXf, lTx, lTy, lSc, lOp, lCx, lCy, lCw, lCh);
            ocOverridden = false;
        }
        GLuint wantImg = bt->imgTex ? bt->imgTex : g_gl.dummyTex;
        if (wantImg != g_gl.boundImg) {
            glActiveTexture(GL_TEXTURE2);
            glBindTexture(GL_TEXTURE_2D, wantImg);
            g_gl.boundImg = wantImg;
        }
        gl_set_attr_base(ent, bt->start);
        glDrawArraysInstanced(GL_TRIANGLE_STRIP, 0, 4, bt->count);
    }
    if (curChild != baseChild) glUniform1f(g_gl.uScrollChild, baseChild ? 1.0f : 0.0f);
    if (ocOverridden) gl_set_layer_uniform(hasBaseXf, lTx, lTy, lSc, lOp, lCx, lCy, lCw, lCh);
}

static void gl_composite_layers(const CarafeFrameLayer *layers, int32_t count, uint32_t bgColor) {
    if (!g_gl.glReady || g_gl.display == EGL_NO_DISPLAY || g_gl.surface == EGL_NO_SURFACE) return;

    int32_t pxW = g_gl.pixelW > 0 ? g_gl.pixelW : 1;
    int32_t pxH = g_gl.pixelH > 0 ? g_gl.pixelH : 1;
    float dpr = g_gl.dpr > 0.0f ? g_gl.dpr : 1.0f;
    float invDpr = 1.0f / dpr;
    float vpW = (float)pxW * invDpr;
    float vpH = (float)pxH * invDpr;

    glUseProgram(g_gl.prog);
    if (g_gl.glViewportW != pxW || g_gl.glViewportH != pxH) {
        glViewport(0, 0, pxW, pxH);
        g_gl.glViewportW = pxW;
        g_gl.glViewportH = pxH;
    }
    if (!g_gl.glClearBgValid || g_gl.glClearBg != bgColor) {
        float br = (float)((bgColor >> 24) & 255u) / 255.0f;
        float bg = (float)((bgColor >> 16) & 255u) / 255.0f;
        float bb = (float)((bgColor >> 8) & 255u) / 255.0f;
        float ba = (float)(bgColor & 255u) / 255.0f;
        glClearColor(br, bg, bb, ba);
        glUniform1f(g_gl.uBgLum, br * 0.299f + bg * 0.587f + bb * 0.114f);
        g_gl.glClearBg = bgColor;
        g_gl.glClearBgValid = true;
    }
    glClear(GL_COLOR_BUFFER_BIT);
    glUniform2f(g_gl.uViewport, vpW, vpH);
    glUniform1f(g_gl.uDpr, dpr);
    glUniform4f(g_gl.uBlitRect, 0.0f, 0.0f, 0.0f, 0.0f);
    gl_bind_atlas_textures();

    for (int32_t i = 0; i < count; i++) {
        const CarafeFrameLayer *fl = &layers[i];
        CarafeLayerEntry *ent = fl->ent;
        if (!ent || fl->op <= 0.001f || ent->count <= 0) continue;
        bool isOvSlide = (ent->id == 1) && ((fl->flags & 8) != 0);
        bool isPromSlide = (ent->id >= 16 || ent->id == 2) && ((fl->flags & 8) != 0);
        bool isSlide = isOvSlide || isPromSlide;
        bool isScroll = (fl->flags & 2) != 0;

        float scX = isSlide ? 0.0f : fl->scX;
        float scY = isSlide ? 0.0f : fl->scY;
        float scW = isSlide ? -1.0f : fl->scW;
        float scH = isSlide ? vpH : fl->scH;
        float snapShX = (isScroll || isSlide) ? (roundf(fl->shX * dpr) * invDpr) : 0.0f;
        float snapShY = (isScroll && scW >= 0.0f && fl->shY > -9000.0f) ? (roundf(fl->shY * dpr) * invDpr) : fl->shY;

        gl_set_elastic_uniform((isScroll && fl->hasElastic) ? fl : NULL);
        gl_set_scroll_uniform(isScroll || isSlide, scX, scY, scW, scH, snapShX, snapShY, (fl->flags & 32) != 0);

        float snapTx = (fl->sc == 1.0f) ? (roundf(fl->tx * dpr) * invDpr) : fl->tx;
        float snapTy = (fl->sc == 1.0f) ? (roundf(fl->ty * dpr) * invDpr) : fl->ty;
        bool hasClip = (fl->cw > 0.0f && (ent->id >= 16 || ent->id == 2));
        bool hasXf = (snapTx != 0.0f || snapTy != 0.0f || fl->sc != 1.0f || fl->op < 0.999f || hasClip);
        float lCx = hasClip ? fl->cx : 0.0f, lCy = hasClip ? fl->cy : 0.0f;
        float lCw = hasClip ? fl->cw : 0.0f, lCh = hasClip ? fl->ch : 0.0f;
        gl_set_layer_uniform(hasXf, snapTx, snapTy, fl->sc, fl->op, lCx, lCy, lCw, lCh);

        gl_draw_layer_batches(
            ent,
            isScroll ? fl->scX : 0.0f, isScroll ? fl->scY : 0.0f,
            isScroll ? fl->scW : 0.0f, isScroll ? fl->scH : 0.0f,
            isScroll ? snapShX : 0.0f, (fl->flags & 32) != 0,
            snapTx, snapTy, fl->sc, fl->op, lCx, lCy, lCw, lCh, hasXf
        );
    }

    gl_set_elastic_uniform(NULL);
    gl_set_layer_uniform(false, 0, 0, 1, 1, 0, 0, 0, 0);
    gl_set_scroll_uniform(false, 0, 0, 0, 0, 0, 0, false);
    glBindVertexArray(0);
    eglSwapBuffers(g_gl.display, g_gl.surface);
}

static float sample_elastic_dy(const float *bands, int32_t bandCount, float tailDy, float cy) {
    for (int32_t i = 0; i < bandCount; i++) {
        if (cy < bands[i * 2]) return bands[i * 2 + 1];
    }
    return tailDy;
}

static int32_t gl_present_comp_scroll(
    float clipX, float clipY, float clipW, float clipH,
    float deltaY, float thumbY, int32_t inOverlay,
    const float *bands, int32_t bandCount, float tailDy
) {
    if (!g_gl.glReady || g_gl.activeFrameLayerCount <= 0) return 0;
    bool inOv = (inOverlay != 0);
    bool isSlide = inOv && (clipW < -0.5f);
    float scR = clipX + clipW, scB = clipY + clipH;

    bool hasTarget = false;
    bool hasPromOwner = false;
    for (int32_t i = 0; i < g_gl.activeFrameLayerCount; i++) {
        const CarafeFrameLayer *fl = &g_gl.activeFrameLayers[i];
        int32_t id = fl->ent->id;
        bool layerInOv = (id == 1) || ((id >= 16 || id == 2) && (fl->flags & 64) != 0);
        if (layerInOv == inOv && fl->ent->count > 0 && fl->ent->batchCount > 0) {
            if (id == 0 || id == 1 || (fl->flags & 128) != 0 || (inOv && (fl->flags & 8) != 0)) {
                hasTarget = true;
            }
        }
        if (!isSlide && id >= 16 && layerInOv == inOv && (fl->flags & 128) != 0 && fl->op > 0.001f
            && fl->bw > 0.0f && fl->bh > 0.0f) {
            float lx0 = fl->bx * fl->sc + fl->tx, ly0 = fl->by * fl->sc + fl->ty;
            float lx1 = (fl->bx + fl->bw) * fl->sc + fl->tx, ly1 = (fl->by + fl->bh) * fl->sc + fl->ty;
            if (lx0 <= clipX + 0.5f && lx1 >= scR - 0.5f && ly0 <= clipY + 0.5f && ly1 >= scB - 0.5f) {
                hasPromOwner = true;
            }
        }
    }
    if (!hasTarget) return 0;

    CarafeFrameLayer next[CARAFE_MAX_LAYERS];
    int32_t n = g_gl.activeFrameLayerCount;
    for (int32_t i = 0; i < n; i++) {
        next[i] = g_gl.activeFrameLayers[i];
        CarafeFrameLayer *fl = &next[i];
        int32_t id = fl->ent->id;
        bool layerInOv = (id == 1) || ((id >= 16 || id == 2) && (fl->flags & 64) != 0);
        if (layerInOv != inOv) continue;

        bool isPromOwner = false;
        if (!isSlide && hasPromOwner && id >= 16 && (fl->flags & 128) != 0 && fl->op > 0.001f && fl->bw > 0.0f && fl->bh > 0.0f) {
            float lx0 = fl->bx * fl->sc + fl->tx, ly0 = fl->by * fl->sc + fl->ty;
            float lx1 = (fl->bx + fl->bw) * fl->sc + fl->tx, ly1 = (fl->by + fl->bh) * fl->sc + fl->ty;
            isPromOwner = (lx0 <= clipX + 0.5f && lx1 >= scR - 0.5f && ly0 <= clipY + 0.5f && ly1 >= scB - 0.5f);
        }

        if (isSlide && id == 1) {
            fl->flags = (fl->flags & ~2) | 8 | 16;
            fl->scX = 0; fl->scY = 0; fl->scW = -1.0f; fl->scH = g_gl.logicalH;
            fl->shX = deltaY; fl->shY = thumbY; fl->hasElastic = 0;
        } else if (isSlide && (id >= 16 || id == 2)) {
            fl->flags = (fl->flags & ~2) | 8;
            fl->scX = 0; fl->scY = 0; fl->scW = -1.0f; fl->scH = g_gl.logicalH;
            fl->shX = deltaY; fl->shY = thumbY; fl->hasElastic = 0;
        } else if (!isSlide && ((!hasPromOwner && (id == 0 || id == 1)) || isPromOwner)) {
            fl->flags = (fl->flags & ~8) | 2;
            fl->scX = clipX; fl->scY = clipY; fl->scW = clipW; fl->scH = clipH;
            fl->shX = deltaY; fl->shY = thumbY;
            if (bands && bandCount >= 0) {
                int32_t bc = bandCount > 64 ? 64 : bandCount;
                fl->hasElastic = 1;
                fl->elasticCount = bc;
                if (bc > 0) memcpy(fl->elasticBands, bands, (size_t)bc * 2 * sizeof(float));
                fl->elasticTailDy = tailDy;
            } else {
                fl->hasElastic = 0;
            }
        } else if (!isSlide && (id >= 16 || id == 2) && (fl->flags & 32) != 0
                   && fl->cx >= clipX - 0.5f && fl->cy >= clipY - 0.5f
                   && fl->cx + fl->cw <= scR + 0.5f && fl->cy + fl->ch <= scB + 0.5f) {
            float eDy = (bands && bandCount >= 0)
                ? sample_elastic_dy(bands, bandCount > 64 ? 64 : bandCount, tailDy, (fl->by + fl->bh * 0.5f) * fl->sc + fl->ty + deltaY)
                : 0.0f;
            fl->flags = (fl->flags & ~8) | 2;
            fl->scX = clipX; fl->scY = clipY; fl->scW = clipW; fl->scH = clipH;
            fl->shX = deltaY + eDy; fl->shY = thumbY; fl->hasElastic = 0;
        } else {
            fl->flags &= ~10;
            fl->scX = fl->scY = fl->scW = fl->scH = fl->shX = fl->shY = 0.0f;
            fl->hasElastic = 0;
        }
    }

    gl_composite_layers(next, n, g_gl.lastBgColor);
    g_gl.presentedScrollThisStep = true;
    return 1;
}

// ============================================================================
// Carafe Host ABI Extern Implementations (`src/host.sdr`)
// ============================================================================

static void carafe_flush_pending_fonts_ui(void) {
    if (atomic_exchange_explicit(&g_fonts_dirty, 0, memory_order_acq_rel) != 0) {
        carafe_mt_clear();
        if (g_gl.glReady && g_gl.cachedDpr > 0.0f) {
            gl_reset_all_pages(g_gl.cachedDpr);
        }
    }
}

int32_t carafe_android_register_font_file(const char *path) {
    if (!path || path[0] == '\0') return -1;
    JNIEnv *env = carafe_jni_env();
    jobject rast = carafe_acquire_rasterizer(env);
    if (!env || !rast || !g_m_registerFontFile) {
        if (rast) (*env)->DeleteLocalRef(env, rast);
        return -1;
    }
    jstring jp = carafe_new_jstring(env, path);
    if (!jp) {
        (*env)->DeleteLocalRef(env, rast);
        return -1;
    }
    jint rc = (*env)->CallIntMethod(env, rast, g_m_registerFontFile, jp);
    if (carafe_jni_clear_exc(env, "registerFontFile")) rc = -1;
    (*env)->DeleteLocalRef(env, jp);
    (*env)->DeleteLocalRef(env, rast);
    if (rc == 0) {
        atomic_store_explicit(&g_fonts_dirty, 1, memory_order_release);
    }
    return (int32_t)rc;
}

int32_t carafe_android_unregister_font_file(const char *path) {
    if (!path || path[0] == '\0') return -1;
    JNIEnv *env = carafe_jni_env();
    jobject rast = carafe_acquire_rasterizer(env);
    if (!env || !rast || !g_m_unregisterFontFile) {
        if (rast) (*env)->DeleteLocalRef(env, rast);
        return -1;
    }
    jstring jp = carafe_new_jstring(env, path);
    if (!jp) {
        (*env)->DeleteLocalRef(env, rast);
        return -1;
    }
    jint rc = (*env)->CallIntMethod(env, rast, g_m_unregisterFontFile, jp);
    if (carafe_jni_clear_exc(env, "unregisterFontFile")) rc = -1;
    (*env)->DeleteLocalRef(env, jp);
    (*env)->DeleteLocalRef(env, rast);
    if (rc == 0) {
        atomic_store_explicit(&g_fonts_dirty, 1, memory_order_release);
    }
    return (int32_t)rc;
}

float carafe_host_measure_text(const char *text, int32_t fontFamilyId, float sizePx, int32_t weight) {
    if (!text || text[0] == '\0') return 0.0f;
    carafe_flush_pending_fonts_ui();
    size_t len = strlen(text);
    int32_t wNorm = weight >= 700 ? 700 : weight >= 600 ? 600 : weight >= 500 ? 500 : 400;
    uint32_t sk = ((uint32_t)(fontFamilyId & 31) << 21) | ((uint32_t)(wNorm & 1023) << 11) | ((uint32_t)lrintf(sizePx * 10.0f) & 2047u);
    uint64_t h = 0;
    if (len <= CARAFE_MT_MAXB) {
        h = carafe_fnv1a((uint64_t)sk, text, len);
        float cached = 0.0f;
        if (carafe_mt_lookup(g_mt_hot, h, sk, text, len, &cached)) return cached;
        if (carafe_mt_lookup(g_mt_warm, h, sk, text, len, &cached)) {
            carafe_mt_insert(h, sk, text, len, cached);
            return cached;
        }
    }
    JNIEnv *env = carafe_jni_env();
    jobject rast = carafe_acquire_rasterizer(env);
    if (!env || !rast || !g_m_measureText) {
        if (rast) (*env)->DeleteLocalRef(env, rast);
        return (float)len * sizePx * 0.55f;
    }
    jstring js = carafe_utf8_to_jstring_n(env, text, len);
    if (!js) {
        (*env)->DeleteLocalRef(env, rast);
        return (float)len * sizePx * 0.55f;
    }
    jfloat w = (*env)->CallFloatMethod(env, rast, g_m_measureText, js, (jint)fontFamilyId, (jfloat)sizePx, (jint)wNorm);
    bool exc = carafe_jni_clear_exc(env, "measureText");
    (*env)->DeleteLocalRef(env, js);
    (*env)->DeleteLocalRef(env, rast);
    if (exc) return (float)len * sizePx * 0.55f;
    if (len <= CARAFE_MT_MAXB) carafe_mt_insert(h, sk, text, len, (float)w);
    return (float)w;
}

void carafe_host_present(
    const void *ops_arr,  int32_t op_count,
    const void *f32s_arr, int32_t f32_count,
    const void *i32s_arr, int32_t i32_count,
    const void *strs_arr, int32_t str_count,
    int32_t bg_color
) {
    if (!g_gl.glReady) return;
    const int32_t *ops = ops_arr ? (const int32_t *)((const char *)ops_arr + 8) : NULL;
    const float   *f32s = f32s_arr ? (const float *)((const char *)f32s_arr + 8) : NULL;
    const int32_t *i32s = i32s_arr ? (const int32_t *)((const char *)i32s_arr + 8) : NULL;
    const char *const *raw_strs = strs_arr ? (const char *const *)((const char *)strs_arr + 8) : NULL;

    // Extract null-terminated C strings from Sidra String pointers (`+8` bytes payload)
    const char **strs = NULL;
    if (str_count > 0 && raw_strs) {
        strs = (const char **)malloc((size_t)str_count * sizeof(const char *));
        for (int32_t i = 0; i < str_count; i++) {
            const void *sp = raw_strs[i];
            if (sp) {
                int64_t slen = 0;
                memcpy(&slen, sp, 8);
                strs[i] = (slen > 0) ? ((const char *)sp + 8) : "";
            } else {
                strs[i] = "";
            }
        }
    }

    g_gl.frameSeq++;
    float dpr = g_gl.dpr > 0.0f ? g_gl.dpr : 1.0f;
    g_gl.activeFrameLayerCount = 0;

    if (op_count > 0 && ops && ops[0] == 6) {
        int32_t oi = 0, fi = 0, ii = 0;
        while (oi < op_count && ops[oi] == 6 && fi + 20 <= f32_count && ii + 6 <= i32_count) {
            float bx = f32s[fi], by = f32s[fi + 1], bw = f32s[fi + 2], bh = f32s[fi + 3];
            float tx = f32s[fi + 4], ty = f32s[fi + 5], sc = f32s[fi + 6], op = f32s[fi + 7];
            float cx = f32s[fi + 10], cy = f32s[fi + 11], cw = f32s[fi + 12], ch = f32s[fi + 13];
            float scX = f32s[fi + 14], scY = f32s[fi + 15], scW = f32s[fi + 16], scH = f32s[fi + 17];
            float shX = f32s[fi + 18], shY = f32s[fi + 19];
            int32_t layerId = i32s[ii], contentGen = i32s[ii + 1];
            int32_t pOpN = i32s[ii + 2], pF32N = i32s[ii + 3], pI32N = i32s[ii + 4], flags = i32s[ii + 5];
            oi += 1; fi += 20; ii += 6;

            CarafeLayerEntry *ent = gl_get_or_create_layer(layerId);
            if (!ent) {
                if ((flags & 1) == 0) { oi += pOpN; fi += pF32N; ii += pI32N; }
                continue;
            }
            ent->lastFrame = g_gl.frameSeq;
            bool isCached = (flags & 1) != 0;
            if (isCached || (ent->contentGen == contentGen && ent->atlasGen == g_gl.atlasInvalidationGen)) {
                if (ent->atlasGen != g_gl.atlasInvalidationGen) gl_repack_raw_layer(ent, dpr);
                if (!isCached) { oi += pOpN; fi += pF32N; ii += pI32N; }
            } else {
                int32_t endOi = oi + pOpN <= op_count ? oi + pOpN : op_count;
                int32_t endFi = fi + pF32N <= f32_count ? fi + pF32N : f32_count;
                int32_t endIi = ii + pI32N <= i32_count ? ii + pI32N : i32_count;
                gl_save_raw_layer(ent, ops, oi, endOi, f32s, fi, endFi, i32s, ii, endIi, strs, str_count);
                int32_t preEv = g_gl.atlasEvictions;
                gl_pack_and_upload_layer(ent, ops, oi, endOi, f32s, f32_count, fi, i32s, i32_count, ii, strs, str_count, dpr, contentGen);
                if (g_gl.atlasEvictions != preEv) {
                    gl_pack_and_upload_layer(ent, ops, oi, endOi, f32s, f32_count, fi, i32s, i32_count, ii, strs, str_count, dpr, contentGen);
                }
                oi = endOi; fi = endFi; ii = endIi;
            }
            if (g_gl.activeFrameLayerCount < CARAFE_MAX_LAYERS) {
                CarafeFrameLayer *fl = &g_gl.activeFrameLayers[g_gl.activeFrameLayerCount++];
                memset(fl, 0, sizeof(*fl));
                fl->ent = ent;
                fl->bx = bx; fl->by = by; fl->bw = bw; fl->bh = bh;
                fl->tx = tx; fl->ty = ty; fl->sc = sc; fl->op = op;
                fl->cx = cx; fl->cy = cy; fl->cw = cw; fl->ch = ch;
                fl->scX = scX; fl->scY = scY; fl->scW = scW; fl->scH = scH;
                fl->shX = shX; fl->shY = shY; fl->flags = flags;
            }
        }
        for (int pass = 0; pass < 2; pass++) {
            bool repacked = false;
            for (int32_t i = 0; i < g_gl.activeFrameLayerCount; i++) {
                if (g_gl.activeFrameLayers[i].ent->atlasGen != g_gl.atlasInvalidationGen) {
                    gl_repack_raw_layer(g_gl.activeFrameLayers[i].ent, dpr);
                    repacked = true;
                }
            }
            if (!repacked) break;
        }
    }

    free(strs);
    g_gl.lastBgColor = (uint32_t)bg_color;
    gl_composite_layers(g_gl.activeFrameLayers, g_gl.activeFrameLayerCount, g_gl.lastBgColor);
}

int32_t carafe_host_present_scroll(
    float clipX, float clipY, float clipW, float clipH,
    float deltaY, float thumbY, int32_t inOverlay
) {
    return gl_present_comp_scroll(clipX, clipY, clipW, clipH, deltaY, thumbY, inOverlay, NULL, -1, 0.0f);
}

int32_t carafe_host_present_elastic_scroll(
    float clipX, float clipY, float clipW, float clipH,
    float deltaY, float thumbY, int32_t inOverlay,
    const void *bands_arr, int32_t bandCount, float tailDy
) {
    if (bandCount < 0) return 0;
    if (bandCount > 64) bandCount = 64;
    const float *src = (bands_arr && bandCount > 0) ? (const float *)((const char *)bands_arr + 8) : NULL;
    return gl_present_comp_scroll(clipX, clipY, clipW, clipH, deltaY, thumbY, inOverlay, src, bandCount, tailDy);
}

void carafe_host_set_cursor(const char *cursor) { (void)cursor; }

void carafe_host_focus_ime(int32_t inputId, const char *text, float x, float y, float w, float h, const char *enterKeyHint) {
    JNIEnv *env = carafe_jni_env();
    jobject br = carafe_acquire_bridge(env);
    if (!env || !br || !g_m_focusIme) {
        if (br) (*env)->DeleteLocalRef(env, br);
        return;
    }
    jstring jt = carafe_new_jstring(env, text);
    jstring jh = carafe_new_jstring(env, enterKeyHint);
    if (jt && jh) {
        (*env)->CallVoidMethod(env, br, g_m_focusIme, (jint)inputId, jt, (jfloat)x, (jfloat)y, (jfloat)w, (jfloat)h, jh);
        carafe_jni_clear_exc(env, "focusIme");
    }
    if (jt) (*env)->DeleteLocalRef(env, jt);
    if (jh) (*env)->DeleteLocalRef(env, jh);
    (*env)->DeleteLocalRef(env, br);
}

void carafe_host_blur_ime(void) {
    JNIEnv *env = carafe_jni_env();
    jobject br = carafe_acquire_bridge(env);
    if (!env || !br || !g_m_blurIme) {
        if (br) (*env)->DeleteLocalRef(env, br);
        return;
    }
    (*env)->CallVoidMethod(env, br, g_m_blurIme);
    carafe_jni_clear_exc(env, "blurIme");
    (*env)->DeleteLocalRef(env, br);
}

void carafe_host_http_send(int32_t reqId, const char *method, const char *url, const char *headersJson, const char *body) {
    JNIEnv *env = carafe_jni_env();
    jobject br = carafe_acquire_bridge(env);
    if (!env || !br || !g_m_httpSend) {
        if (br) (*env)->DeleteLocalRef(env, br);
        return;
    }
    jstring jm = carafe_new_jstring(env, method);
    jstring ju = carafe_new_jstring(env, url);
    jstring jh = carafe_new_jstring(env, headersJson);
    jbyteArray jb = NULL;
    if (body && body[0] != '\0') {
        jsize blen = (jsize)strlen(body);
        jb = (*env)->NewByteArray(env, blen);
        if (!carafe_jni_clear_exc(env, "httpSend.NewByteArray") && jb) {
            (*env)->SetByteArrayRegion(env, jb, 0, blen, (const jbyte *)body);
            carafe_jni_clear_exc(env, "httpSend.SetByteArrayRegion");
        }
    }
    if (jm && ju && jh) {
        (*env)->CallVoidMethod(env, br, g_m_httpSend, (jint)reqId, jm, ju, jh, jb);
        carafe_jni_clear_exc(env, "httpSend");
    }
    if (jm) (*env)->DeleteLocalRef(env, jm);
    if (ju) (*env)->DeleteLocalRef(env, ju);
    if (jh) (*env)->DeleteLocalRef(env, jh);
    if (jb) (*env)->DeleteLocalRef(env, jb);
    (*env)->DeleteLocalRef(env, br);
}

void carafe_host_http_send_bytes(int32_t reqId, const char *method, const char *url, const char *headersJson, const void *bodyArr, int32_t bodyLen) {
    JNIEnv *env = carafe_jni_env();
    jobject br = carafe_acquire_bridge(env);
    if (!env || !br || !g_m_httpSend) {
        if (br) (*env)->DeleteLocalRef(env, br);
        return;
    }
    jstring jm = carafe_new_jstring(env, method);
    jstring ju = carafe_new_jstring(env, url);
    jstring jh = carafe_new_jstring(env, headersJson);
    jbyteArray jb = NULL;
    if (bodyArr && bodyLen > 0) {
        const jbyte *raw = (const jbyte *)((const char *)bodyArr + 8);
        jb = (*env)->NewByteArray(env, (jsize)bodyLen);
        if (!carafe_jni_clear_exc(env, "httpSendBytes.NewByteArray") && jb) {
            (*env)->SetByteArrayRegion(env, jb, 0, (jsize)bodyLen, raw);
            carafe_jni_clear_exc(env, "httpSendBytes.SetByteArrayRegion");
        }
    }
    if (jm && ju && jh) {
        (*env)->CallVoidMethod(env, br, g_m_httpSend, (jint)reqId, jm, ju, jh, jb);
        carafe_jni_clear_exc(env, "httpSendBytes");
    }
    if (jm) (*env)->DeleteLocalRef(env, jm);
    if (ju) (*env)->DeleteLocalRef(env, ju);
    if (jh) (*env)->DeleteLocalRef(env, jh);
    if (jb) (*env)->DeleteLocalRef(env, jb);
    (*env)->DeleteLocalRef(env, br);
}

void carafe_host_http_send_file_slice(
    int32_t reqId, const char *method, const char *url, const char *headersJson,
    int32_t fileHandleId, int32_t offset, int32_t len
) {
    JNIEnv *env = carafe_jni_env();
    jobject br = carafe_acquire_bridge(env);
    if (!env || !br || !g_m_httpSendFileSlice) {
        if (br) (*env)->DeleteLocalRef(env, br);
        return;
    }
    jstring jm = carafe_new_jstring(env, method);
    jstring ju = carafe_new_jstring(env, url);
    jstring jh = carafe_new_jstring(env, headersJson);
    if (jm && ju && jh) {
        (*env)->CallVoidMethod(env, br, g_m_httpSendFileSlice, (jint)reqId, jm, ju, jh, (jint)fileHandleId, (jint)offset, (jint)len);
        carafe_jni_clear_exc(env, "httpSendFileSlice");
    }
    if (jm) (*env)->DeleteLocalRef(env, jm);
    if (ju) (*env)->DeleteLocalRef(env, ju);
    if (jh) (*env)->DeleteLocalRef(env, jh);
    (*env)->DeleteLocalRef(env, br);
}

void carafe_host_http_abort(int32_t reqId) {
    JNIEnv *env = carafe_jni_env();
    jobject br = carafe_acquire_bridge(env);
    if (!env || !br || !g_m_httpAbort) {
        if (br) (*env)->DeleteLocalRef(env, br);
        return;
    }
    (*env)->CallVoidMethod(env, br, g_m_httpAbort, (jint)reqId);
    carafe_jni_clear_exc(env, "httpAbort");
    (*env)->DeleteLocalRef(env, br);
}

void carafe_host_file_close(int32_t fileHandleId) {
    JNIEnv *env = carafe_jni_env();
    jobject br = carafe_acquire_bridge(env);
    if (!env || !br || !g_m_fileClose) {
        if (br) (*env)->DeleteLocalRef(env, br);
        return;
    }
    (*env)->CallVoidMethod(env, br, g_m_fileClose, (jint)fileHandleId);
    carafe_jni_clear_exc(env, "fileClose");
    (*env)->DeleteLocalRef(env, br);
}

const char *carafe_host_file_path(int32_t fileHandleId) {
    static char pathBuf[2048];
    pathBuf[0] = '\0';
    JNIEnv *env = carafe_jni_env();
    jobject br = carafe_acquire_bridge(env);
    if (!env || !br || !g_m_filePath) {
        if (br) (*env)->DeleteLocalRef(env, br);
        return pathBuf;
    }
    jstring jp = (jstring)(*env)->CallObjectMethod(env, br, g_m_filePath, (jint)fileHandleId);
    if (!carafe_jni_clear_exc(env, "filePath") && jp) {
        char *u = carafe_jstring_to_utf8(env, jp, NULL);
        if (u) {
            snprintf(pathBuf, sizeof(pathBuf), "%s", u);
            free(u);
        }
        (*env)->DeleteLocalRef(env, jp);
    } else if (jp) {
        (*env)->DeleteLocalRef(env, jp);
    }
    (*env)->DeleteLocalRef(env, br);
    return pathBuf;
}

void carafe_host_sse_open(int32_t subId, const char *url) {
    JNIEnv *env = carafe_jni_env();
    jobject br = carafe_acquire_bridge(env);
    if (!env || !br || !g_m_sseOpen) {
        if (br) (*env)->DeleteLocalRef(env, br);
        return;
    }
    jstring ju = carafe_new_jstring(env, url);
    if (ju) {
        (*env)->CallVoidMethod(env, br, g_m_sseOpen, (jint)subId, ju);
        carafe_jni_clear_exc(env, "sseOpen");
        (*env)->DeleteLocalRef(env, ju);
    }
    (*env)->DeleteLocalRef(env, br);
}

void carafe_host_sse_close(int32_t subId) {
    JNIEnv *env = carafe_jni_env();
    jobject br = carafe_acquire_bridge(env);
    if (!env || !br || !g_m_sseClose) {
        if (br) (*env)->DeleteLocalRef(env, br);
        return;
    }
    (*env)->CallVoidMethod(env, br, g_m_sseClose, (jint)subId);
    carafe_jni_clear_exc(env, "sseClose");
    (*env)->DeleteLocalRef(env, br);
}

void carafe_host_timer_start(int32_t timerId, int32_t delayMs, int32_t repeat) {
    JNIEnv *env = carafe_jni_env();
    jobject br = carafe_acquire_bridge(env);
    if (!env || !br || !g_m_timerStart) {
        if (br) (*env)->DeleteLocalRef(env, br);
        return;
    }
    (*env)->CallVoidMethod(env, br, g_m_timerStart, (jint)timerId, (jint)delayMs, (jboolean)(repeat != 0 ? JNI_TRUE : JNI_FALSE));
    carafe_jni_clear_exc(env, "timerStart");
    (*env)->DeleteLocalRef(env, br);
}

void carafe_host_timer_stop(int32_t timerId) {
    JNIEnv *env = carafe_jni_env();
    jobject br = carafe_acquire_bridge(env);
    if (!env || !br || !g_m_timerStop) {
        if (br) (*env)->DeleteLocalRef(env, br);
        return;
    }
    (*env)->CallVoidMethod(env, br, g_m_timerStop, (jint)timerId);
    carafe_jni_clear_exc(env, "timerStop");
    (*env)->DeleteLocalRef(env, br);
}

void carafe_host_clipboard_write(const char *text) {
    JNIEnv *env = carafe_jni_env();
    jobject br = carafe_acquire_bridge(env);
    if (!env || !br || !g_m_clipboardWrite) {
        if (br) (*env)->DeleteLocalRef(env, br);
        return;
    }
    jstring jp = carafe_new_jstring(env, text);
    jstring jh = carafe_new_jstring(env, "");
    if (jp && jh) {
        (*env)->CallVoidMethod(env, br, g_m_clipboardWrite, jp, jh);
        carafe_jni_clear_exc(env, "clipboardWrite");
    }
    if (jp) (*env)->DeleteLocalRef(env, jp);
    if (jh) (*env)->DeleteLocalRef(env, jh);
    (*env)->DeleteLocalRef(env, br);
}

void carafe_host_clipboard_write_rich(const char *plain, const char *html) {
    JNIEnv *env = carafe_jni_env();
    jobject br = carafe_acquire_bridge(env);
    if (!env || !br || !g_m_clipboardWrite) {
        if (br) (*env)->DeleteLocalRef(env, br);
        return;
    }
    jstring jp = carafe_new_jstring(env, plain);
    jstring jh = carafe_new_jstring(env, html);
    if (jp && jh) {
        (*env)->CallVoidMethod(env, br, g_m_clipboardWrite, jp, jh);
        carafe_jni_clear_exc(env, "clipboardWriteRich");
    }
    if (jp) (*env)->DeleteLocalRef(env, jp);
    if (jh) (*env)->DeleteLocalRef(env, jh);
    (*env)->DeleteLocalRef(env, br);
}

void carafe_host_clipboard_read(void) {
    JNIEnv *env = carafe_jni_env();
    jobject br = carafe_acquire_bridge(env);
    if (!env || !br || !g_m_clipboardRead) {
        if (br) (*env)->DeleteLocalRef(env, br);
        return;
    }
    (*env)->CallVoidMethod(env, br, g_m_clipboardRead);
    carafe_jni_clear_exc(env, "clipboardRead");
    (*env)->DeleteLocalRef(env, br);
}

void carafe_host_open_url(const char *url) {
    JNIEnv *env = carafe_jni_env();
    jobject br = carafe_acquire_bridge(env);
    if (!env || !br || !g_m_openUrl) {
        if (br) (*env)->DeleteLocalRef(env, br);
        return;
    }
    jstring ju = carafe_new_jstring(env, url);
    if (ju) {
        (*env)->CallVoidMethod(env, br, g_m_openUrl, ju);
        carafe_jni_clear_exc(env, "openUrl");
        (*env)->DeleteLocalRef(env, ju);
    }
    (*env)->DeleteLocalRef(env, br);
}

void carafe_host_request_redraw(void) {
    JNIEnv *env = carafe_jni_env();
    jobject br = carafe_acquire_bridge(env);
    if (!env || !br || !g_m_requestRedraw) {
        if (br) (*env)->DeleteLocalRef(env, br);
        return;
    }
    (*env)->CallVoidMethod(env, br, g_m_requestRedraw);
    carafe_jni_clear_exc(env, "requestRedraw");
    (*env)->DeleteLocalRef(env, br);
}

int32_t carafe_host_reduced_motion(void) {
    JNIEnv *env = carafe_jni_env();
    jobject br = carafe_acquire_bridge(env);
    if (!env || !br || !g_m_reducedMotion) {
        if (br) (*env)->DeleteLocalRef(env, br);
        return 0;
    }
    jint v = (*env)->CallIntMethod(env, br, g_m_reducedMotion);
    if (carafe_jni_clear_exc(env, "reducedMotion")) v = 0;
    (*env)->DeleteLocalRef(env, br);
    return (int32_t)v;
}

int32_t carafe_host_dark_mode(void) {
    JNIEnv *env = carafe_jni_env();
    jobject br = carafe_acquire_bridge(env);
    if (!env || !br || !g_m_darkMode) {
        if (br) (*env)->DeleteLocalRef(env, br);
        return 0;
    }
    jint v = (*env)->CallIntMethod(env, br, g_m_darkMode);
    if (carafe_jni_clear_exc(env, "darkMode")) v = 0;
    (*env)->DeleteLocalRef(env, br);
    return (int32_t)v;
}

int32_t carafe_host_native_input_edit_menu(void) { return 0; }

int32_t carafe_host_modifiers(void) { return 0; }

const char *carafe_host_system_locale(void) {
    static char locBuf[64] = "en-US";
    JNIEnv *env = carafe_jni_env();
    jobject br = carafe_acquire_bridge(env);
    if (!env || !br || !g_m_systemLocale) {
        if (br) (*env)->DeleteLocalRef(env, br);
        return locBuf;
    }
    jstring jl = (jstring)(*env)->CallObjectMethod(env, br, g_m_systemLocale);
    if (!carafe_jni_clear_exc(env, "systemLocale") && jl) {
        char *u = carafe_jstring_to_utf8(env, jl, NULL);
        if (u) {
            snprintf(locBuf, sizeof(locBuf), "%s", u);
            free(u);
        }
        (*env)->DeleteLocalRef(env, jl);
    } else if (jl) {
        (*env)->DeleteLocalRef(env, jl);
    }
    (*env)->DeleteLocalRef(env, br);
    return locBuf;
}

void carafe_host_pick_files(int32_t reqId, const char *accept, int32_t multiple, int32_t maxBytes) {
    JNIEnv *env = carafe_jni_env();
    jobject br = carafe_acquire_bridge(env);
    if (!env || !br || !g_m_pickFiles) {
        if (br) (*env)->DeleteLocalRef(env, br);
        return;
    }
    jstring ja = carafe_new_jstring(env, accept);
    if (ja) {
        (*env)->CallVoidMethod(env, br, g_m_pickFiles, (jint)reqId, ja, (jboolean)(multiple != 0 ? JNI_TRUE : JNI_FALSE), (jint)maxBytes);
        carafe_jni_clear_exc(env, "pickFiles");
        (*env)->DeleteLocalRef(env, ja);
    }
    (*env)->DeleteLocalRef(env, br);
}

void carafe_host_set_file_drop(int32_t enabled, int32_t maxBytes) {
    (void)enabled; (void)maxBytes;
}

void carafe_host_open_path_dialog(int32_t reqId, const char *title, int32_t multiple) {
    (void)reqId; (void)title; (void)multiple;
}

void carafe_host_save_path_dialog(int32_t reqId, const char *title, const char *suggestedName) {
    (void)reqId; (void)title; (void)suggestedName;
}

void carafe_host_add_menu_item(const char *menuTitle, const char *itemTitle, const char *keyEquiv, int32_t modMask, int32_t actionId) {
    (void)menuTitle; (void)itemTitle; (void)keyEquiv; (void)modMask; (void)actionId;
}

void carafe_host_upload_image(const char *url, const char *dataBase64) {
    if (!url || url[0] == '\0') return;
    // Empty data releases the cached GPU texture and frees the LRU slot immediately.
    if (!dataBase64 || dataBase64[0] == '\0') {
        CarafeImageEntry *existing = gl_find_image(url);
        if (existing) gl_release_image_entry(existing);
        return;
    }
    if (!g_gl.glReady) {
        // Surface destroyed: do not record a dead tex=0 entry; image will re-upload after surfaceCreated.
        return;
    }
    CarafeImageEntry *e = gl_find_or_alloc_image(url, NULL);
    if (!e) return;
    e->loading = 1;
    e->lastUsedFrame = g_gl.frameSeq;

    JNIEnv *env = carafe_jni_env();
    jobject br = carafe_acquire_bridge(env);
    if (env && br && g_m_uploadImageBase64Async) {
        jstring ju = carafe_new_jstring(env, url);
        jstring jd = carafe_new_jstring(env, dataBase64);
        if (ju && jd) {
            (*env)->CallVoidMethod(env, br, g_m_uploadImageBase64Async, ju, jd);
            carafe_jni_clear_exc(env, "uploadImageBase64Async");
        }
        if (ju) (*env)->DeleteLocalRef(env, ju);
        if (jd) (*env)->DeleteLocalRef(env, jd);
        (*env)->DeleteLocalRef(env, br);
        return;
    }
    if (br) (*env)->DeleteLocalRef(env, br);
    gl_release_image_entry(e);
    carafe_on_image_loaded(url, -1.0, -1.0, NULL);
}

void carafe_host_configure_font_slot(
    int32_t familyId, const char *familyName, float scale, int32_t weightOffset, int32_t boldWeight
) {
    JNIEnv *env = carafe_jni_env();
    jobject rast = carafe_acquire_rasterizer(env);
    if (env && rast && g_m_configureFontSlot) {
        jstring jf = carafe_new_jstring(env, familyName);
        if (jf) {
            (*env)->CallVoidMethod(
                env, rast, g_m_configureFontSlot,
                (jint)familyId, jf, (jfloat)scale, (jint)weightOffset, (jint)boldWeight
            );
            carafe_jni_clear_exc(env, "configureFontSlot");
            (*env)->DeleteLocalRef(env, jf);
        }
    }
    if (rast) (*env)->DeleteLocalRef(env, rast);
    atomic_store_explicit(&g_fonts_dirty, 0, memory_order_release);
    carafe_mt_clear();
    if (g_gl.glReady && g_gl.cachedDpr > 0.0f) gl_reset_all_pages(g_gl.cachedDpr);
}

void carafe_host_invalidate_fonts(void) {
    JNIEnv *env = carafe_jni_env();
    jobject rast = carafe_acquire_rasterizer(env);
    if (env && rast && g_m_invalidateFonts) {
        (*env)->CallVoidMethod(env, rast, g_m_invalidateFonts);
        carafe_jni_clear_exc(env, "invalidateFonts");
    }
    if (rast) (*env)->DeleteLocalRef(env, rast);
    atomic_store_explicit(&g_fonts_dirty, 0, memory_order_release);
    carafe_mt_clear();
    if (g_gl.glReady && g_gl.cachedDpr > 0.0f) gl_reset_all_pages(g_gl.cachedDpr);
}

void carafe_host_window_action(int32_t action) { (void)action; }

void carafe_host_set_window_appearance(int32_t dark, int32_t bgRgba) {
    JNIEnv *env = carafe_jni_env();
    jobject br = carafe_acquire_bridge(env);
    if (!env || !br || !g_m_setWindowAppearance) {
        if (br) (*env)->DeleteLocalRef(env, br);
        return;
    }
    (*env)->CallVoidMethod(env, br, g_m_setWindowAppearance, (jboolean)(dark != 0 ? JNI_TRUE : JNI_FALSE), (jint)bgRgba);
    carafe_jni_clear_exc(env, "setWindowAppearance");
    (*env)->DeleteLocalRef(env, br);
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

// ============================================================================
// JNI Exported Entry Points (`org.sidralang.carafe.CarafeNative`)
// ============================================================================

JNIEXPORT jint JNICALL JNI_OnLoad(JavaVM *vm, void *reserved) {
    (void)reserved;
    g_jvm = vm;
    return JNI_VERSION_1_6;
}

JNIEXPORT void JNICALL Java_org_sidralang_carafe_CarafeNative_nativeSetAppContext(
    JNIEnv *env, jclass cls, jobject activity, jstring filesDir, jstring cacheDir
) {
    (void)cls;
    jobject newActGlobal = activity ? (*env)->NewGlobalRef(env, activity) : NULL;
    carafe_jni_clear_exc(env, "nativeSetAppContext.NewGlobalRef(act)");

    jobject newAppCtxGlobal = NULL;
    if (activity) {
        jclass actCls = (*env)->GetObjectClass(env, activity);
        if (!carafe_jni_clear_exc(env, "nativeSetAppContext.GetObjectClass") && actCls) {
            jmethodID mGetApp = (*env)->GetMethodID(env, actCls, "getApplicationContext", "()Landroid/content/Context;");
            if (!carafe_jni_clear_exc(env, "nativeSetAppContext.getApplicationContext.mid") && mGetApp) {
                jobject appCtx = (*env)->CallObjectMethod(env, activity, mGetApp);
                if (!carafe_jni_clear_exc(env, "nativeSetAppContext.getApplicationContext") && appCtx) {
                    newAppCtxGlobal = (*env)->NewGlobalRef(env, appCtx);
                    carafe_jni_clear_exc(env, "nativeSetAppContext.NewGlobalRef(appCtx)");
                    (*env)->DeleteLocalRef(env, appCtx);
                }
            }
            (*env)->DeleteLocalRef(env, actCls);
        }
    }

    jobject oldAct = NULL;
    jobject oldAppCtx = NULL;
    pthread_mutex_lock(&g_jni_refs_mu);
    oldAct = g_activity;
    g_activity = newActGlobal;
    if (newAppCtxGlobal) {
        if (!g_app_context) {
            g_app_context = newAppCtxGlobal;
        } else {
            oldAppCtx = newAppCtxGlobal;
        }
    }
    pthread_mutex_unlock(&g_jni_refs_mu);

    if (oldAct) (*env)->DeleteGlobalRef(env, oldAct);
    if (oldAppCtx) (*env)->DeleteGlobalRef(env, oldAppCtx);

    if (filesDir) {
        char *u = carafe_jstring_to_utf8(env, filesDir, NULL);
        if (u) {
            snprintf(g_files_dir, sizeof(g_files_dir), "%s", u);
            if (u[0] != '\0') setenv("HOME", u, 1);
            free(u);
        }
    }
    if (cacheDir) {
        char *u = carafe_jstring_to_utf8(env, cacheDir, NULL);
        if (u) {
            snprintf(g_cache_dir, sizeof(g_cache_dir), "%s", u);
            if (u[0] != '\0') setenv("TMPDIR", u, 1);
            free(u);
        }
    }
}

JNIEXPORT void JNICALL Java_org_sidralang_carafe_CarafeNative_nativeDetachActivity(
    JNIEnv *env, jclass cls, jobject activity
) {
    (void)cls;
    jobject oldAct = NULL;
    pthread_mutex_lock(&g_jni_refs_mu);
    if (g_activity && (!activity || (*env)->IsSameObject(env, g_activity, activity))) {
        oldAct = g_activity;
        g_activity = NULL;
    }
    pthread_mutex_unlock(&g_jni_refs_mu);
    carafe_jni_clear_exc(env, "nativeDetachActivity");
    if (oldAct) (*env)->DeleteGlobalRef(env, oldAct);
}

JNIEXPORT void JNICALL Java_org_sidralang_carafe_CarafeNative_nativeOnOpenUrl(
    JNIEnv *env, jclass cls, jstring url
) {
    (void)cls;
    if (!url) return;
    char *u = carafe_jstring_to_utf8(env, url, NULL);
    if (!u) return;
    if (g_inited) {
        carafe_on_open_url(u, NULL);
        free(u);
    } else {
        free(g_pending_open_url);
        g_pending_open_url = u;
    }
}

JNIEXPORT void JNICALL Java_org_sidralang_carafe_CarafeNative_nativeBoot(
    JNIEnv *env, jclass cls, jobject bridge, jobject rasterizer
) {
    (void)cls;
    // Resolve all MethodIDs before publishing GlobalRefs under lock to prevent any init race.
    jclass bCls = bridge ? (*env)->GetObjectClass(env, bridge) : NULL;
    if (!carafe_jni_clear_exc(env, "nativeBoot.bCls") && bCls) {
        g_m_requestRedraw       = (*env)->GetMethodID(env, bCls, "requestRedraw", "()V");
        g_m_focusIme            = (*env)->GetMethodID(env, bCls, "focusIme", "(ILjava/lang/String;FFFFLjava/lang/String;)V");
        g_m_blurIme             = (*env)->GetMethodID(env, bCls, "blurIme", "()V");
        g_m_httpSend            = (*env)->GetMethodID(env, bCls, "httpSend", "(ILjava/lang/String;Ljava/lang/String;Ljava/lang/String;[B)V");
        g_m_httpSendFileSlice   = (*env)->GetMethodID(env, bCls, "httpSendFileSlice", "(ILjava/lang/String;Ljava/lang/String;Ljava/lang/String;III)V");
        g_m_httpAbort           = (*env)->GetMethodID(env, bCls, "httpAbort", "(I)V");
        g_m_fileClose           = (*env)->GetMethodID(env, bCls, "fileClose", "(I)V");
        g_m_filePath            = (*env)->GetMethodID(env, bCls, "filePath", "(I)Ljava/lang/String;");
        g_m_sseOpen             = (*env)->GetMethodID(env, bCls, "sseOpen", "(ILjava/lang/String;)V");
        g_m_sseClose            = (*env)->GetMethodID(env, bCls, "sseClose", "(I)V");
        g_m_timerStart          = (*env)->GetMethodID(env, bCls, "timerStart", "(IIZ)V");
        g_m_timerStop           = (*env)->GetMethodID(env, bCls, "timerStop", "(I)V");
        g_m_clipboardWrite      = (*env)->GetMethodID(env, bCls, "clipboardWrite", "(Ljava/lang/String;Ljava/lang/String;)V");
        g_m_clipboardRead       = (*env)->GetMethodID(env, bCls, "clipboardRead", "()V");
        g_m_openUrl             = (*env)->GetMethodID(env, bCls, "openUrl", "(Ljava/lang/String;)V");
        g_m_reducedMotion       = (*env)->GetMethodID(env, bCls, "reducedMotion", "()I");
        g_m_darkMode            = (*env)->GetMethodID(env, bCls, "darkMode", "()I");
        g_m_systemLocale        = (*env)->GetMethodID(env, bCls, "systemLocale", "()Ljava/lang/String;");
        g_m_setWindowAppearance    = (*env)->GetMethodID(env, bCls, "setWindowAppearance", "(ZI)V");
        g_m_fetchImageAsync        = (*env)->GetMethodID(env, bCls, "fetchImageAsync", "(Ljava/lang/String;)V");
        g_m_uploadImageBase64Async = (*env)->GetMethodID(env, bCls, "uploadImageBase64Async", "(Ljava/lang/String;Ljava/lang/String;)V");
        g_m_pickFiles              = (*env)->GetMethodID(env, bCls, "pickFiles", "(ILjava/lang/String;ZI)V");
        carafe_jni_clear_exc(env, "nativeBoot.bridgeMethods");
        (*env)->DeleteLocalRef(env, bCls);
    }

    jclass rCls = rasterizer ? (*env)->GetObjectClass(env, rasterizer) : NULL;
    if (!carafe_jni_clear_exc(env, "nativeBoot.rCls") && rCls) {
        g_m_configureFontSlot  = (*env)->GetMethodID(env, rCls, "configureFontSlot", "(ILjava/lang/String;FII)V");
        g_m_invalidateFonts    = (*env)->GetMethodID(env, rCls, "invalidateFonts", "()V");
        g_m_registerFontFile   = (*env)->GetMethodID(env, rCls, "registerFontFile", "(Ljava/lang/String;)I");
        g_m_unregisterFontFile = (*env)->GetMethodID(env, rCls, "unregisterFontFile", "(Ljava/lang/String;)I");
        g_m_measureText        = (*env)->GetMethodID(env, rCls, "measureText", "(Ljava/lang/String;IFI)F");
        g_m_rasterizeText      = (*env)->GetMethodID(env, rCls, "rasterizeText", "(Ljava/lang/String;IFIFZIII[F)Landroid/graphics/Bitmap;");
        g_m_rasterizeIcon      = (*env)->GetMethodID(env, rCls, "rasterizeIcon", "(Ljava/lang/String;FFFIF[F)Landroid/graphics/Bitmap;");
        carafe_jni_clear_exc(env, "nativeBoot.rasterizerMethods");
        (*env)->DeleteLocalRef(env, rCls);
    }

    jobject newBr = bridge ? (*env)->NewGlobalRef(env, bridge) : NULL;
    jobject newRast = rasterizer ? (*env)->NewGlobalRef(env, rasterizer) : NULL;
    carafe_jni_clear_exc(env, "nativeBoot.NewGlobalRef");

    jobject oldBr = NULL;
    jobject oldRast = NULL;
    pthread_mutex_lock(&g_jni_refs_mu);
    oldBr = g_bridge;
    oldRast = g_rasterizer;
    g_bridge = newBr;
    g_rasterizer = newRast;
    pthread_mutex_unlock(&g_jni_refs_mu);

    if (oldBr) (*env)->DeleteGlobalRef(env, oldBr);
    if (oldRast) (*env)->DeleteGlobalRef(env, oldRast);

    if (!g_booted) {
        g_booted = true;
        __sidra_carafe_boot();
    }
}

JNIEXPORT jboolean JNICALL Java_org_sidralang_carafe_CarafeNative_nativeSurfaceCreated(
    JNIEnv *env, jclass cls, jobject surface, jint pixelW, jint pixelH, jfloat dpr
) {
    (void)cls;
    if (g_gl.surface != EGL_NO_SURFACE && g_gl.display != EGL_NO_DISPLAY) {
        eglMakeCurrent(g_gl.display, EGL_NO_SURFACE, EGL_NO_SURFACE, EGL_NO_CONTEXT);
        eglDestroySurface(g_gl.display, g_gl.surface);
        g_gl.surface = EGL_NO_SURFACE;
    }
    if (g_gl.window) {
        ANativeWindow_release(g_gl.window);
        g_gl.window = NULL;
    }
    g_gl.window = ANativeWindow_fromSurface(env, surface);
    if (!g_gl.window) {
        LOGE("ANativeWindow_fromSurface failed");
        return JNI_FALSE;
    }

    if (g_gl.display == EGL_NO_DISPLAY) {
        g_gl.display = eglGetDisplay(EGL_DEFAULT_DISPLAY);
        if (g_gl.display == EGL_NO_DISPLAY || !eglInitialize(g_gl.display, NULL, NULL)) {
            LOGE("eglInitialize failed");
            return JNI_FALSE;
        }
        const EGLint cfgAttribs[] = {
            EGL_RENDERABLE_TYPE, EGL_OPENGL_ES3_BIT,
            EGL_SURFACE_TYPE, EGL_WINDOW_BIT,
            EGL_RED_SIZE, 8,
            EGL_GREEN_SIZE, 8,
            EGL_BLUE_SIZE, 8,
            EGL_ALPHA_SIZE, 8,
            EGL_NONE
        };
        EGLint numCfg = 0;
        if (!eglChooseConfig(g_gl.display, cfgAttribs, &g_gl.config, 1, &numCfg) || numCfg < 1) {
            LOGE("eglChooseConfig failed");
            return JNI_FALSE;
        }
        const EGLint ctxAttribs[] = { EGL_CONTEXT_CLIENT_VERSION, 3, EGL_NONE };
        g_gl.context = eglCreateContext(g_gl.display, g_gl.config, EGL_NO_CONTEXT, ctxAttribs);
        if (g_gl.context == EGL_NO_CONTEXT) {
            LOGE("eglCreateContext failed");
            return JNI_FALSE;
        }
    }

    g_gl.surface = eglCreateWindowSurface(g_gl.display, g_gl.config, g_gl.window, NULL);
    if (g_gl.surface == EGL_NO_SURFACE) {
        LOGE("eglCreateWindowSurface failed");
        return JNI_FALSE;
    }
    if (!eglMakeCurrent(g_gl.display, g_gl.surface, g_gl.surface, g_gl.context)) {
        LOGE("eglMakeCurrent failed");
        return JNI_FALSE;
    }
    eglSwapInterval(g_gl.display, 1);

    g_gl.pixelW = pixelW > 0 ? pixelW : 1;
    g_gl.pixelH = pixelH > 0 ? pixelH : 1;
    g_gl.dpr = dpr > 0.0f ? dpr : 1.0f;
    g_gl.logicalW = (float)g_gl.pixelW / g_gl.dpr;
    g_gl.logicalH = (float)g_gl.pixelH / g_gl.dpr;

    if (!g_gl.glReady && !gl_init_resources()) {
        return JNI_FALSE;
    }
    if (g_inited) {
        // EGL/GLES resources were destroyed on surfaceDestroyed(): invalidate Sidra
        // frame-dedup hash and all cached compositor layers so the next frame does a
        // complete non-cached re-upload and present instead of staying blank.
        g_gl.activeFrameLayerCount = 0;
        carafe_invalidate_gpu_state(NULL);
    }
    return JNI_TRUE;
}

JNIEXPORT void JNICALL Java_org_sidralang_carafe_CarafeNative_nativeSurfaceChanged(
    JNIEnv *env, jclass cls, jint pixelW, jint pixelH, jfloat dpr
) {
    (void)env; (void)cls;
    g_gl.pixelW = pixelW > 0 ? pixelW : 1;
    g_gl.pixelH = pixelH > 0 ? pixelH : 1;
    g_gl.dpr = dpr > 0.0f ? dpr : 1.0f;
    g_gl.logicalW = (float)g_gl.pixelW / g_gl.dpr;
    g_gl.logicalH = (float)g_gl.pixelH / g_gl.dpr;
}

JNIEXPORT void JNICALL Java_org_sidralang_carafe_CarafeNative_nativeSurfaceDestroyed(JNIEnv *env, jclass cls) {
    (void)env; (void)cls;
    if (g_gl.display != EGL_NO_DISPLAY) {
        if (g_gl.context != EGL_NO_CONTEXT && g_gl.surface != EGL_NO_SURFACE) {
            eglMakeCurrent(g_gl.display, g_gl.surface, g_gl.surface, g_gl.context);
            gl_destroy_resources();
        }
        eglMakeCurrent(g_gl.display, EGL_NO_SURFACE, EGL_NO_SURFACE, EGL_NO_CONTEXT);
        if (g_gl.surface != EGL_NO_SURFACE) {
            eglDestroySurface(g_gl.display, g_gl.surface);
            g_gl.surface = EGL_NO_SURFACE;
        }
        if (g_gl.context != EGL_NO_CONTEXT) {
            eglDestroyContext(g_gl.display, g_gl.context);
            g_gl.context = EGL_NO_CONTEXT;
        }
        eglTerminate(g_gl.display);
        g_gl.display = EGL_NO_DISPLAY;
    }
    if (g_gl.window) {
        ANativeWindow_release(g_gl.window);
        g_gl.window = NULL;
    }
}

JNIEXPORT jboolean JNICALL Java_org_sidralang_carafe_CarafeNative_nativeStepFrame(
    JNIEnv *env, jclass cls, jdouble logicalW, jdouble logicalH, jfloat dpr
) {
    (void)env; (void)cls;
    if (!g_gl.glReady || logicalW <= 0.0 || logicalH <= 0.0) return JNI_FALSE;
    g_gl.logicalW = (float)logicalW;
    g_gl.logicalH = (float)logicalH;
    g_gl.dpr = dpr > 0.0f ? dpr : 1.0f;
    if (!g_inited) {
        g_inited = true;
        carafe_init((double)logicalW, (double)logicalH, NULL);
        // Replay all cold-start system traits, insets, lifecycle, and deep-link state captured before `g_inited`.
        if (g_has_pending_dark) {
            g_has_pending_dark = false;
            carafe_set_system_dark(g_pending_dark, NULL);
        }
        if (g_has_pending_reduced_motion) {
            g_has_pending_reduced_motion = false;
            carafe_set_reduced_motion(g_pending_reduced_motion, NULL);
        }
        if (g_pending_locale) {
            char *loc = g_pending_locale;
            g_pending_locale = NULL;
            carafe_set_system_locale(loc, NULL);
            free(loc);
        }
        if (g_has_pending_safe_area) {
            g_has_pending_safe_area = false;
            carafe_set_safe_area(g_pending_sa_t, g_pending_sa_r, g_pending_sa_b, g_pending_sa_l, NULL);
        }
        if (g_has_pending_keyboard_h) {
            g_has_pending_keyboard_h = false;
            carafe_set_keyboard_height(g_pending_keyboard_h, NULL);
        }
        if (g_has_pending_lifecycle) {
            g_has_pending_lifecycle = false;
            carafe_on_lifecycle(g_pending_lifecycle_fg, NULL);
        }
        if (g_pending_open_url) {
            char *pending = g_pending_open_url;
            g_pending_open_url = NULL;
            carafe_on_open_url(pending, NULL);
            free(pending);
        }
    }
    carafe_flush_pending_fonts_ui();
    g_gl.presentedScrollThisStep = false;
    uint8_t changed = carafe_step_frame((double)logicalW, (double)logicalH, NULL);
    return (changed || g_gl.presentedScrollThisStep) ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jdouble JNICALL Java_org_sidralang_carafe_CarafeNative_nativeAnimStepMs(JNIEnv *env, jclass cls) {
    (void)env; (void)cls;
    return g_inited ? (jdouble)carafe_anim_step_ms(NULL) : 0.0;
}

JNIEXPORT void JNICALL Java_org_sidralang_carafe_CarafeNative_nativeTouchStart(JNIEnv *env, jclass cls, jdouble x, jdouble y) {
    (void)env; (void)cls;
    if (g_inited) carafe_touch_start((double)x, (double)y, NULL);
}

JNIEXPORT void JNICALL Java_org_sidralang_carafe_CarafeNative_nativeTouchMove(JNIEnv *env, jclass cls, jdouble x, jdouble y) {
    (void)env; (void)cls;
    if (g_inited) carafe_touch_move((double)x, (double)y, NULL);
}

JNIEXPORT void JNICALL Java_org_sidralang_carafe_CarafeNative_nativeTouchEnd(JNIEnv *env, jclass cls, jdouble x, jdouble y) {
    (void)env; (void)cls;
    if (g_inited) carafe_touch_end((double)x, (double)y, NULL);
}

JNIEXPORT void JNICALL Java_org_sidralang_carafe_CarafeNative_nativeTouchCancel(JNIEnv *env, jclass cls) {
    (void)env; (void)cls;
    if (g_inited) carafe_touch_cancel(NULL);
}

JNIEXPORT void JNICALL Java_org_sidralang_carafe_CarafeNative_nativePinchTouch(
    JNIEnv *env, jclass cls, jint phase, jdouble x1, jdouble y1, jdouble x2, jdouble y2
) {
    (void)env; (void)cls;
    if (g_inited) carafe_pinch_touch((int32_t)phase, (double)x1, (double)y1, (double)x2, (double)y2, NULL);
}

JNIEXPORT void JNICALL Java_org_sidralang_carafe_CarafeNative_nativePointerMove(JNIEnv *env, jclass cls, jdouble x, jdouble y) {
    (void)env; (void)cls;
    if (g_inited) carafe_pointer_move((double)x, (double)y, NULL);
}

JNIEXPORT void JNICALL Java_org_sidralang_carafe_CarafeNative_nativeScrollWheel(
    JNIEnv *env, jclass cls, jdouble x, jdouble y, jdouble dx, jdouble dy
) {
    (void)env; (void)cls;
    if (g_inited) carafe_scroll_wheel((double)x, (double)y, (double)dx, (double)dy, NULL);
}

JNIEXPORT void JNICALL Java_org_sidralang_carafe_CarafeNative_nativeKeyDown(
    JNIEnv *env, jclass cls, jstring key, jboolean shift, jboolean cmd
) {
    (void)cls;
    if (!g_inited || !key) return;
    char *u = carafe_jstring_to_utf8(env, key, NULL);
    if (u) {
        carafe_key_down(u, shift ? 1 : 0, cmd ? 1 : 0, NULL);
        free(u);
    }
}

JNIEXPORT void JNICALL Java_org_sidralang_carafe_CarafeNative_nativeTextInput(JNIEnv *env, jclass cls, jstring txt) {
    (void)cls;
    if (!g_inited || !txt) return;
    char *u = carafe_jstring_to_utf8(env, txt, NULL);
    if (u) {
        carafe_text_input(u, NULL);
        free(u);
    }
}

JNIEXPORT void JNICALL Java_org_sidralang_carafe_CarafeNative_nativeImePreedit(JNIEnv *env, jclass cls, jstring pre) {
    (void)cls;
    if (!g_inited) return;
    char *u = pre ? carafe_jstring_to_utf8(env, pre, NULL) : NULL;
    carafe_ime_preedit(u ? u : "", NULL);
    free(u);
}

JNIEXPORT void JNICALL Java_org_sidralang_carafe_CarafeNative_nativeImeCommit(JNIEnv *env, jclass cls, jstring txt) {
    (void)cls;
    if (!g_inited) return;
    char *u = txt ? carafe_jstring_to_utf8(env, txt, NULL) : NULL;
    carafe_ime_commit(u ? u : "", NULL);
    free(u);
}

JNIEXPORT jint JNICALL Java_org_sidralang_carafe_CarafeNative_nativeImeInfo(JNIEnv *env, jclass cls, jint field) {
    (void)env; (void)cls;
    return g_inited ? (jint)carafe_ime_info((int32_t)field, NULL) : -999999;
}

JNIEXPORT jstring JNICALL Java_org_sidralang_carafe_CarafeNative_nativeImeText(JNIEnv *env, jclass cls) {
    (void)cls;
    const char *s = g_inited ? carafe_ime_text(NULL) : "";
    return carafe_new_jstring(env, s);
}

JNIEXPORT void JNICALL Java_org_sidralang_carafe_CarafeNative_nativeImeSetSelection(
    JNIEnv *env, jclass cls, jint anchorU16, jint cursorU16
) {
    (void)env; (void)cls;
    if (g_inited) carafe_ime_set_selection((int32_t)anchorU16, (int32_t)cursorU16, NULL);
}

JNIEXPORT jboolean JNICALL Java_org_sidralang_carafe_CarafeNative_nativeOnBackPressed(JNIEnv *env, jclass cls) {
    (void)env; (void)cls;
    if (!g_inited) return JNI_FALSE;
    return carafe_back_action(NULL) != 0 ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT void JNICALL Java_org_sidralang_carafe_CarafeNative_nativeBlur(JNIEnv *env, jclass cls) {
    (void)env; (void)cls;
    if (g_inited) carafe_blur(NULL);
}

JNIEXPORT jint JNICALL Java_org_sidralang_carafe_CarafeNative_nativeFilePasteInfo(JNIEnv *env, jclass cls, jint field) {
    (void)env; (void)cls;
    return g_inited ? (jint)carafe_file_paste_info((int32_t)field, NULL) : (field == 1 ? -1 : 0);
}

JNIEXPORT void JNICALL Java_org_sidralang_carafe_CarafeNative_nativeOnFilePasted(
    JNIEnv *env, jclass cls, jint nodeId, jstring name, jstring mime, jint sz, jstring b64, jstring err
) {
    (void)cls;
    if (!g_inited) return;
    char *un = name ? carafe_jstring_to_utf8(env, name, NULL) : NULL;
    char *um = mime ? carafe_jstring_to_utf8(env, mime, NULL) : NULL;
    char *ub = b64 ? carafe_jstring_to_utf8(env, b64, NULL) : NULL;
    char *ue = err ? carafe_jstring_to_utf8(env, err, NULL) : NULL;
    carafe_on_file_pasted((int32_t)nodeId, un ? un : "", um ? um : "", (int32_t)sz, ub ? ub : "", ue ? ue : "", NULL);
    free(un);
    free(um);
    free(ub);
    free(ue);
}

JNIEXPORT jboolean JNICALL Java_org_sidralang_carafe_CarafeNative_nativeOnFileHandle(
    JNIEnv *env, jclass cls, jstring kind, jint targetId, jint handleId, jstring name, jstring mime, jint sz, jstring err
) {
    (void)cls;
    if (!g_inited) return JNI_FALSE;
    char *uk = kind ? carafe_jstring_to_utf8(env, kind, NULL) : NULL;
    char *un = name ? carafe_jstring_to_utf8(env, name, NULL) : NULL;
    char *um = mime ? carafe_jstring_to_utf8(env, mime, NULL) : NULL;
    char *ue = err ? carafe_jstring_to_utf8(env, err, NULL) : NULL;
    uint8_t handled = carafe_on_file_handle(
        uk ? uk : "", (int32_t)targetId, (int32_t)handleId,
        un ? un : "", um ? um : "", (int32_t)sz, ue ? ue : "", NULL
    );
    free(uk);
    free(un);
    free(um);
    free(ue);
    return handled != 0 ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT void JNICALL Java_org_sidralang_carafe_CarafeNative_nativeSetSafeArea(
    JNIEnv *env, jclass cls, jdouble top, jdouble right, jdouble bottom, jdouble left
) {
    (void)env; (void)cls;
    if (g_inited) {
        carafe_set_safe_area((double)top, (double)right, (double)bottom, (double)left, NULL);
    } else {
        g_has_pending_safe_area = true;
        g_pending_sa_t = (double)top;
        g_pending_sa_r = (double)right;
        g_pending_sa_b = (double)bottom;
        g_pending_sa_l = (double)left;
    }
}

JNIEXPORT void JNICALL Java_org_sidralang_carafe_CarafeNative_nativeSetKeyboardHeight(
    JNIEnv *env, jclass cls, jdouble heightDp
) {
    (void)env; (void)cls;
    if (g_inited) {
        carafe_set_keyboard_height((double)heightDp, NULL);
    } else {
        g_has_pending_keyboard_h = true;
        g_pending_keyboard_h = (double)heightDp;
    }
}

JNIEXPORT void JNICALL Java_org_sidralang_carafe_CarafeNative_nativeSetSystemDark(JNIEnv *env, jclass cls, jboolean dark) {
    (void)env; (void)cls;
    uint8_t v = dark ? 1 : 0;
    if (g_inited) {
        carafe_set_system_dark(v, NULL);
    } else {
        g_has_pending_dark = true;
        g_pending_dark = v;
    }
}

JNIEXPORT void JNICALL Java_org_sidralang_carafe_CarafeNative_nativeSetReducedMotion(JNIEnv *env, jclass cls, jboolean reduced) {
    (void)env; (void)cls;
    uint8_t v = reduced ? 1 : 0;
    if (g_inited) {
        carafe_set_reduced_motion(v, NULL);
    } else {
        g_has_pending_reduced_motion = true;
        g_pending_reduced_motion = v;
    }
}

JNIEXPORT void JNICALL Java_org_sidralang_carafe_CarafeNative_nativeSetSystemLocale(JNIEnv *env, jclass cls, jstring loc) {
    (void)cls;
    if (!loc) return;
    char *u = carafe_jstring_to_utf8(env, loc, NULL);
    if (!u) return;
    if (g_inited) {
        carafe_set_system_locale(u, NULL);
        free(u);
    } else {
        free(g_pending_locale);
        g_pending_locale = u;
    }
}

JNIEXPORT void JNICALL Java_org_sidralang_carafe_CarafeNative_nativeOnLifecycle(JNIEnv *env, jclass cls, jboolean fg) {
    (void)env; (void)cls;
    int32_t v = fg ? 1 : 0;
    if (g_inited) {
        carafe_on_lifecycle(v, NULL);
    } else {
        g_has_pending_lifecycle = true;
        g_pending_lifecycle_fg = v;
    }
}

JNIEXPORT void JNICALL Java_org_sidralang_carafe_CarafeNative_nativeOnHttpResponse(
    JNIEnv *env, jclass cls, jint reqId, jint status, jstring body
) {
    (void)cls;
    if (!g_inited) return;
    char *u = body ? carafe_jstring_to_utf8(env, body, NULL) : NULL;
    carafe_on_http_response((int32_t)reqId, (int32_t)status, u ? u : "", NULL);
    free(u);
}

JNIEXPORT void JNICALL Java_org_sidralang_carafe_CarafeNative_nativeOnSseChunk(
    JNIEnv *env, jclass cls, jint subId, jstring chunk
) {
    (void)cls;
    if (!g_inited || !chunk) return;
    char *u = carafe_jstring_to_utf8(env, chunk, NULL);
    if (u) {
        carafe_on_sse_chunk((int32_t)subId, u, NULL);
        free(u);
    }
}

JNIEXPORT void JNICALL Java_org_sidralang_carafe_CarafeNative_nativeOnSseError(
    JNIEnv *env, jclass cls, jint subId, jstring err
) {
    (void)cls;
    if (!g_inited) return;
    char *u = err ? carafe_jstring_to_utf8(env, err, NULL) : NULL;
    carafe_on_sse_error((int32_t)subId, u ? u : "sse error", NULL);
    free(u);
}

JNIEXPORT void JNICALL Java_org_sidralang_carafe_CarafeNative_nativeOnTimer(JNIEnv *env, jclass cls, jint timerId) {
    (void)env; (void)cls;
    if (g_inited) carafe_on_timer((int32_t)timerId, NULL);
}

JNIEXPORT void JNICALL Java_org_sidralang_carafe_CarafeNative_nativeOnClipboard(JNIEnv *env, jclass cls, jstring txt) {
    (void)cls;
    if (!g_inited) return;
    char *u = txt ? carafe_jstring_to_utf8(env, txt, NULL) : NULL;
    carafe_on_clipboard(u ? u : "", NULL);
    free(u);
}

JNIEXPORT void JNICALL Java_org_sidralang_carafe_CarafeNative_nativeOnImageBitmap(
    JNIEnv *env, jclass cls, jstring url, jobject bitmap, jint naturalW, jint naturalH
) {
    (void)cls;
    if (!url) return;
    if (!g_gl.glReady) {
        // Discard stale pending bitmap arriving while EGL surface is destroyed so it never poisons `g_gl.images[]`.
        return;
    }
    char *u = carafe_jstring_to_utf8(env, url, NULL);
    if (!u) return;
    CarafeImageEntry *e = gl_find_or_alloc_image(u, NULL);
    if (e) gl_upload_image_bitmap(e, env, bitmap, (int32_t)naturalW, (int32_t)naturalH);
    if (g_inited) carafe_on_image_loaded(u, (double)naturalW, (double)naturalH, NULL);
    free(u);
}

JNIEXPORT void JNICALL Java_org_sidralang_carafe_CarafeNative_nativeOnFilePicked(
    JNIEnv *env, jclass cls, jint reqId, jstring name, jstring mime, jint sz, jstring b64, jstring err
) {
    (void)cls;
    if (!g_inited) return;
    char *un = name ? carafe_jstring_to_utf8(env, name, NULL) : NULL;
    char *um = mime ? carafe_jstring_to_utf8(env, mime, NULL) : NULL;
    char *ub = b64 ? carafe_jstring_to_utf8(env, b64, NULL) : NULL;
    char *ue = err ? carafe_jstring_to_utf8(env, err, NULL) : NULL;
    carafe_on_file_picked((int32_t)reqId, un ? un : "", um ? um : "", (int32_t)sz, ub ? ub : "", ue ? ue : "", NULL);
    free(un);
    free(um);
    free(ub);
    free(ue);
}
