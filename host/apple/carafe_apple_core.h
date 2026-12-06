// Carafe Shared Apple Metal + CoreText + OP_IMAGE + Async Network/SSE/Timer Engine
// (`host/apple/carafe_apple_core.h`)
//
// Included by BOTH `carafe_macos.m` (AppKit) and `carafe_ios.m` (UIKit) so macOS & iOS
// share 100% identical 4-primitive Metal rendering, CoreText shaping/glyph atlas,
// async `OP_IMAGE` texture loading, `NSURLSession` HTTP + SSE streaming, and `NSTimer` scheduling.

#import <TargetConditionals.h>
#if TARGET_OS_IPHONE
#import <UIKit/UIKit.h>
#define CARAFE_IOS 1
#else
#import <Cocoa/Cocoa.h>
#define CARAFE_IOS 0
#endif

#import <Metal/Metal.h>
#import <QuartzCore/QuartzCore.h>
#import <CoreText/CoreText.h>
#import <ImageIO/ImageIO.h>
#include <math.h>
#include <stdatomic.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <stdio.h>

// ============================================================================
// Sidra Runtime & Exported Carafe App Entry Points
// ============================================================================

extern void  gc_init_with_stack(int64_t heap_words, void *stack_anchor);
extern void  gc_enable_generational(void);
extern void *gc_alloc_atomic(int64_t bytes);
extern void  __sidra_carafe_boot(void);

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
extern void    carafe_key_down(const void *key, uint8_t shift, uint8_t cmd, void *fv);
extern void    carafe_text_input(const void *txt, void *fv);
extern void    carafe_ime_preedit(const void *pre, void *fv);
extern void    carafe_ime_commit(const void *txt, void *fv);
extern void    carafe_blur(void *fv);
extern void    carafe_on_http_response(int32_t reqId, int32_t status, const void *body, void *fv);
extern void    carafe_on_sse_event(int32_t subId, const void *evType, const void *payload, void *fv);
extern void    carafe_on_sse_error(int32_t subId, const void *err, void *fv);
extern void    carafe_on_timer(int32_t timerId, void *fv);
extern void    carafe_on_clipboard(const void *txt, void *fv);
extern void    carafe_on_image_loaded(const void *url, double w, double h, void *fv);

// Platform-specific hooks implemented by carafe_macos.m / carafe_ios.m
static void carafe_platform_schedule_redraw(void);
int32_t carafe_host_reduced_motion(void);

// Allocate a Sidra GC String (`{ int64_t byte_len; char utf8[len + 1]; }`) from a C string.
static const void *gs_dup_cstr(const char *src) {
    if (!src) src = "";
    size_t len = strlen(src);
    char *dst = (char *)gc_alloc_atomic((int64_t)(8 + len + 1));
    int64_t slen = (int64_t)len;
    memcpy(dst, &slen, 8);
    memcpy(dst + 8, src, len + 1);
    return (const void *)dst;
}

static CGColorSpaceRef carafe_srgb_colorspace(void) {
    static CGColorSpaceRef cs = NULL;
    if (!cs) cs = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    return cs;
}

// ============================================================================
// CoreText Font Cache & Exact Shaping Measurement (`carafe_host_measure_text`)
// ============================================================================

static CTFontRef carafe_ctfont(int32_t familyId, float sizePx, int32_t weight) {
    static NSMutableDictionary<NSNumber *, id> *cache = nil;
    if (!cache) cache = [[NSMutableDictionary alloc] init];
    uint32_t szKey = (uint32_t)llroundf(sizePx * 4.0f);
    uint64_t key = (((uint64_t)(familyId & 0xFF)) << 44)
                 | (((uint64_t)(weight & 0xFFF)) << 32)
                 | (uint64_t)szKey;
    NSNumber *keyObj = @(key);
    id cached = cache[keyObj];
    if (cached) return (__bridge CTFontRef)cached;

#if CARAFE_IOS
    UIFontWeight w = UIFontWeightRegular;
    if (weight >= 700) w = UIFontWeightBold;
    else if (weight >= 600) w = UIFontWeightSemibold;
    else if (weight >= 500) w = UIFontWeightMedium;
    UIFont *f = (familyId == 1)
        ? [UIFont monospacedSystemFontOfSize:(CGFloat)sizePx weight:w]
        : [UIFont systemFontOfSize:(CGFloat)sizePx weight:w];
    if (familyId == 2 && f) {
        UIFontDescriptor *desc = [f.fontDescriptor fontDescriptorWithSymbolicTraits:(f.fontDescriptor.symbolicTraits | UIFontDescriptorTraitItalic)];
        if (desc) {
            UIFont *it = [UIFont fontWithDescriptor:desc size:(CGFloat)sizePx];
            if (it) f = it;
        }
    }
#else
    NSFontWeight w = NSFontWeightRegular;
    if (weight >= 700) w = NSFontWeightBold;
    else if (weight >= 600) w = NSFontWeightSemibold;
    else if (weight >= 500) w = NSFontWeightMedium;
    NSFont *f = (familyId == 1)
        ? [NSFont monospacedSystemFontOfSize:(CGFloat)sizePx weight:w]
        : [NSFont systemFontOfSize:(CGFloat)sizePx weight:w];
    if (familyId == 2 && f) {
        NSFontDescriptor *desc = [f.fontDescriptor fontDescriptorWithSymbolicTraits:(f.fontDescriptor.symbolicTraits | NSFontDescriptorTraitItalic)];
        if (desc) {
            NSFont *it = [NSFont fontWithDescriptor:desc size:(CGFloat)sizePx];
            if (it) f = it;
        }
    }
#endif
    if (f && cache.count < 256) cache[keyObj] = f;
    return (__bridge CTFontRef)f;
}

float carafe_host_measure_text(const char *text, int32_t fontFamilyId, float sizePx, int32_t weight) {
    if (!text || text[0] == '\0') return 0.0f;
    @autoreleasepool {
        NSString *ns = [NSString stringWithUTF8String:text];
        if (!ns || ns.length == 0) return 0.0f;
        CTFontRef font = carafe_ctfont(fontFamilyId, sizePx, weight);
        NSDictionary *attrs = @{ (id)kCTFontAttributeName: (__bridge id)font };
        NSAttributedString *attrStr = [[NSAttributedString alloc] initWithString:ns attributes:attrs];
        CTLineRef line = CTLineCreateWithAttributedString((__bridge CFAttributedStringRef)attrStr);
        if (!line) return 0.0f;
        double width = CTLineGetTypographicBounds(line, NULL, NULL, NULL);
        CFRelease(line);
        return (float)width;
    }
}

// ============================================================================
// Captured Frame Command Buffers (1-Shot Snapshot from Sidra)
// ============================================================================

static int32_t *g_ops = NULL;
static int32_t  g_op_count = 0, g_op_cap = 0;
static float   *g_f32s = NULL;
static int32_t  g_f32_count = 0, g_f32_cap = 0;
static int32_t *g_i32s = NULL;
static int32_t  g_i32_count = 0, g_i32_cap = 0;
static NSMutableArray<NSString *> *g_strs = nil;
static uint32_t g_bg_color = 0xF6F6F4FFu;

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

    if (op_count > g_op_cap) {
        g_op_cap = op_count * 2 + 256;
        g_ops = (int32_t *)realloc(g_ops, (size_t)g_op_cap * sizeof(int32_t));
    }
    if (op_count > 0) memcpy(g_ops, src_ops, (size_t)op_count * sizeof(int32_t));
    g_op_count = op_count;

    if (f32_count > g_f32_cap) {
        g_f32_cap = f32_count * 2 + 1024;
        g_f32s = (float *)realloc(g_f32s, (size_t)g_f32_cap * sizeof(float));
    }
    if (f32_count > 0) memcpy(g_f32s, src_f32, (size_t)f32_count * sizeof(float));
    g_f32_count = f32_count;

    if (i32_count > g_i32_cap) {
        g_i32_cap = i32_count * 2 + 256;
        g_i32s = (int32_t *)realloc(g_i32s, (size_t)g_i32_cap * sizeof(int32_t));
    }
    if (i32_count > 0) memcpy(g_i32s, src_i32, (size_t)i32_count * sizeof(int32_t));
    g_i32_count = i32_count;

    if (!g_strs) g_strs = [NSMutableArray arrayWithCapacity:128];
    [g_strs removeAllObjects];
    for (int32_t i = 0; i < str_count; i++) {
        const void *sp = src_strs[i];
        NSString *ns = @"";
        if (sp) {
            int64_t slen = 0;
            memcpy(&slen, sp, 8);
            if (slen > 0) {
                ns = [[NSString alloc] initWithBytes:((const char *)sp + 8)
                                              length:(NSUInteger)slen
                                            encoding:NSUTF8StringEncoding] ?: @"";
            }
        }
        [g_strs addObject:ns];
    }
    g_bg_color = (uint32_t)bg_color;
}

void carafe_host_request_redraw(void) {
    carafe_platform_schedule_redraw();
}

int32_t carafe_host_present_scroll(
    float clipX, float clipY, float clipW, float clipH,
    float deltaY, float thumbY, int32_t inOverlay
) {
    (void)clipX; (void)clipY; (void)clipW; (void)clipH;
    (void)deltaY; (void)thumbY; (void)inOverlay;
    return 0;
}

// ============================================================================
// Async HTTP (`NSURLSession`), Streaming SSE & Timers (`NSTimer`)
// ============================================================================

@interface CarafeSseStream : NSObject <NSURLSessionDataDelegate> {
    int32_t _subId;
    NSURLSession *_session;
    NSURLSessionDataTask *_task;
    NSMutableString *_buf;
    NSString *_curEvent;
    NSMutableString *_curData;
    BOOL _closed;
}
- (instancetype)initWithSubId:(int32_t)subId url:(NSString *)urlStr;
- (void)close;
@end

@implementation CarafeSseStream
- (instancetype)initWithSubId:(int32_t)subId url:(NSString *)urlStr {
    self = [super init];
    if (!self) return nil;
    _subId = subId;
    _buf = [[NSMutableString alloc] init];
    _curEvent = @"message";
    _curData = [[NSMutableString alloc] init];
    NSURL *u = [NSURL URLWithString:urlStr];
    if (!u) return self;
    NSURLSessionConfiguration *cfg = [NSURLSessionConfiguration defaultSessionConfiguration];
    cfg.timeoutIntervalForRequest = 3600;
    _session = [NSURLSession sessionWithConfiguration:cfg delegate:self delegateQueue:[NSOperationQueue mainQueue]];
    NSMutableURLRequest *req = [NSMutableURLRequest requestWithURL:u];
    [req setValue:@"text/event-stream" forHTTPHeaderField:@"Accept"];
    _task = [_session dataTaskWithRequest:req];
    [_task resume];
    return self;
}

- (void)close {
    _closed = YES;
    [_task cancel];
    [_session invalidateAndCancel];
    _task = nil;
    _session = nil;
}

- (void)URLSession:(NSURLSession *)session dataTask:(NSURLSessionDataTask *)task didReceiveData:(NSData *)data {
    (void)session; (void)task;
    NSString *chunk = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
    if (!chunk) return;
    [_buf appendString:chunk];
    while (YES) {
        NSRange nl = [_buf rangeOfString:@"\n"];
        if (nl.location == NSNotFound) break;
        NSString *line = [_buf substringToIndex:nl.location];
        [_buf deleteCharactersInRange:NSMakeRange(0, nl.location + 1)];
        if ([line hasSuffix:@"\r"]) line = [line substringToIndex:line.length - 1];
        if (line.length == 0) {
            if (_curData.length > 0) {
                NSString *ev = _curEvent ?: @"message";
                NSString *pl = [_curData copy];
                [_curData setString:@""];
                _curEvent = @"message";
                carafe_on_sse_event(_subId, gs_dup_cstr(ev.UTF8String), gs_dup_cstr(pl.UTF8String), NULL);
                carafe_platform_schedule_redraw();
            }
        } else if ([line hasPrefix:@"event:"]) {
            _curEvent = [[line substringFromIndex:6] stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceCharacterSet]];
        } else if ([line hasPrefix:@"data:"]) {
            NSString *val = [line substringFromIndex:5];
            if ([val hasPrefix:@" "]) val = [val substringFromIndex:1];
            if (_curData.length > 0) [_curData appendString:@"\n"];
            [_curData appendString:val];
        }
    }
}

- (void)URLSession:(NSURLSession *)session task:(NSURLSessionTask *)task didCompleteWithError:(NSError *)error {
    (void)session; (void)task;
    if (_closed) return;
    if (error && error.code == NSURLErrorCancelled) return;
    NSString *msg = error ? error.localizedDescription : @"sse closed";
    carafe_on_sse_error(_subId, gs_dup_cstr(msg.UTF8String), NULL);
    carafe_platform_schedule_redraw();
}
@end

static NSMutableDictionary<NSNumber *, CarafeSseStream *> *g_sse_map = nil;
static NSMutableDictionary<NSNumber *, NSTimer *> *g_timer_map = nil;

void carafe_host_http_send(int32_t reqId, const char *method, const char *url, const char *headersJson, const char *body) {
    @autoreleasepool {
        NSString *uStr = url ? [NSString stringWithUTF8String:url] : @"";
        NSURL *nsUrl = [NSURL URLWithString:uStr];
        if (!nsUrl) {
            dispatch_async(dispatch_get_main_queue(), ^{
                carafe_on_http_response(reqId, 0, gs_dup_cstr("invalid url"), NULL);
                carafe_platform_schedule_redraw();
            });
            return;
        }
        NSMutableURLRequest *req = [NSMutableURLRequest requestWithURL:nsUrl];
        req.HTTPMethod = method ? [NSString stringWithUTF8String:method] : @"GET";
        if (headersJson && headersJson[0] != '\0') {
            NSData *hd = [NSData dataWithBytes:headersJson length:strlen(headersJson)];
            id obj = [NSJSONSerialization JSONObjectWithData:hd options:0 error:nil];
            if ([obj isKindOfClass:[NSDictionary class]]) {
                [(NSDictionary *)obj enumerateKeysAndObjectsUsingBlock:^(id k, id v, BOOL *stop) {
                    (void)stop;
                    if ([k isKindOfClass:[NSString class]] && [v isKindOfClass:[NSString class]]) {
                        [req setValue:v forHTTPHeaderField:k];
                    }
                }];
            }
        }
        if (body && body[0] != '\0') {
            req.HTTPBody = [NSData dataWithBytes:body length:strlen(body)];
        }
        NSURLSessionDataTask *task = [[NSURLSession sharedSession] dataTaskWithRequest:req
            completionHandler:^(NSData *data, NSURLResponse *resp, NSError *err) {
                int32_t status = 0;
                if ([resp isKindOfClass:[NSHTTPURLResponse class]]) {
                    status = (int32_t)[(NSHTTPURLResponse *)resp statusCode];
                }
                NSString *resStr = @"";
                if (err) resStr = err.localizedDescription ?: @"network error";
                else if (data) resStr = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding] ?: @"";
                dispatch_async(dispatch_get_main_queue(), ^{
                    carafe_on_http_response(reqId, status, gs_dup_cstr(resStr.UTF8String), NULL);
                    carafe_platform_schedule_redraw();
                });
            }];
        [task resume];
    }
}

void carafe_host_sse_open(int32_t subId, const char *url) {
    @autoreleasepool {
        if (!g_sse_map) g_sse_map = [[NSMutableDictionary alloc] init];
        NSString *u = url ? [NSString stringWithUTF8String:url] : @"";
        CarafeSseStream *st = [[CarafeSseStream alloc] initWithSubId:subId url:u];
        g_sse_map[@(subId)] = st;
    }
}

void carafe_host_sse_close(int32_t subId) {
    @autoreleasepool {
        CarafeSseStream *st = g_sse_map[@(subId)];
        if (st) {
            [st close];
            [g_sse_map removeObjectForKey:@(subId)];
        }
    }
}

void carafe_host_timer_start(int32_t timerId, int32_t delayMs, int32_t repeat) {
    @autoreleasepool {
        if (!g_timer_map) g_timer_map = [[NSMutableDictionary alloc] init];
        NSTimeInterval sec = fmax(0.001, (double)delayMs / 1000.0);
        BOOL rep = repeat != 0;
        NSTimer *tm = [NSTimer scheduledTimerWithTimeInterval:sec repeats:rep block:^(NSTimer *t) {
            (void)t;
            if (!rep) [g_timer_map removeObjectForKey:@(timerId)];
            carafe_on_timer(timerId, NULL);
            carafe_platform_schedule_redraw();
        }];
        tm.tolerance = fmin(0.05, sec * 0.1);
        [[NSRunLoop mainRunLoop] addTimer:tm forMode:NSRunLoopCommonModes];
        g_timer_map[@(timerId)] = tm;
    }
}

void carafe_host_timer_stop(int32_t timerId) {
    @autoreleasepool {
        NSTimer *tm = g_timer_map[@(timerId)];
        if (tm) {
            [tm invalidate];
            [g_timer_map removeObjectForKey:@(timerId)];
        }
    }
}

// ============================================================================
// Unified Metal Uber Shader (SDF Quad + Dual-Page CoreText Atlas + Rounded OP_IMAGE)
// ============================================================================

static NSString * const kCarafeMetalShaders = @""
"#include <metal_stdlib>\n"
"using namespace metal;\n"
"\n"
"struct Uniforms {\n"
"    float2 viewport;\n"
"    float  dpr;\n"
"    float  _pad;\n"
"};\n"
"\n"
"struct UberInstance {\n"
"    float4 bounds;      // x, y, w, h\n"
"    float4 fill;        // mode 0: fill rgba; mode 1/2/3: uv (u0, v0, u1, v1)\n"
"    float4 borderColor; // mode 0: border rgba\n"
"    float4 borders;     // mode 0: top, right, bottom, left\n"
"    float4 extra;       // radius, mode (0=quad, 1=atlas0, 2=atlas1, 3=image), 0, 0\n"
"    float4 clip;        // cx, cy, cw, ch\n"
"};\n"
"\n"
"struct UberOut {\n"
"    float4 pos [[position]];\n"
"    float2 uv;\n"
"    float2 localPos;\n"
"    float2 screenPos;\n"
"    float4 bounds [[flat]];\n"
"    float4 fill [[flat]];\n"
"    float4 borderColor [[flat]];\n"
"    float4 borders [[flat]];\n"
"    float  radius [[flat]];\n"
"    int    mode [[flat]];\n"
"    float4 clip [[flat]];\n"
"};\n"
"\n"
"static float sdRoundedBox(float2 p, float2 halfSize, float r) {\n"
"    float cr = clamp(r, 0.0, min(halfSize.x, halfSize.y));\n"
"    float2 q = abs(p) - halfSize + cr;\n"
"    return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - cr;\n"
"}\n"
"\n"
"vertex UberOut uber_vs(\n"
"    uint vid [[vertex_id]],\n"
"    uint iid [[instance_id]],\n"
"    constant Uniforms &u [[buffer(0)]],\n"
"    constant UberInstance *insts [[buffer(1)]]\n"
") {\n"
"    UberInstance q = insts[iid];\n"
"    int mode = int(q.extra.y + 0.5);\n"
"    bool isQuad = (mode == 0);\n"
"    bool isFlat = (!isQuad) || (q.extra.x <= 0.001 && q.borderColor.a <= 0.001);\n"
"    float2 pad = isFlat ? float2(0.0, 0.0) : float2(1.0, 1.0);\n"
"    UberOut o;\n"
"    if (q.clip.z <= 0.0 || q.clip.w <= 0.0 ||\n"
"        q.bounds.x + q.bounds.z + pad.x < q.clip.x || q.bounds.x - pad.x > q.clip.x + q.clip.z ||\n"
"        q.bounds.y + q.bounds.w + pad.y < q.clip.y || q.bounds.y - pad.y > q.clip.y + q.clip.w) {\n"
"        o.pos = float4(-2.0, -2.0, 0.0, 1.0);\n"
"        o.uv = float2(0.0);\n"
"        o.localPos = float2(0.0);\n"
"        o.screenPos = float2(-1.0);\n"
"        o.bounds = float4(0.0);\n"
"        o.fill = float4(0.0);\n"
"        o.borderColor = float4(0.0);\n"
"        o.borders = float4(0.0);\n"
"        o.radius = 0.0;\n"
"        o.mode = 0;\n"
"        o.clip = float4(0.0);\n"
"        return o;\n"
"    }\n"
"    float2 corner = float2((vid == 1 || vid == 4 || vid == 5) ? 1.0 : 0.0,\n"
"                           (vid == 2 || vid == 3 || vid == 5) ? 1.0 : 0.0);\n"
"    float2 p = (q.bounds.xy - pad) + corner * (q.bounds.zw + pad * 2.0);\n"
"    float2 ndc = float2((p.x / u.viewport.x) * 2.0 - 1.0,\n"
"                        1.0 - (p.y / u.viewport.y) * 2.0);\n"
"    o.pos = float4(ndc, 0.0, 1.0);\n"
"    o.uv = isQuad ? float2(0.0) : mix(q.fill.xy, q.fill.zw, corner);\n"
"    o.localPos = p - q.bounds.xy;\n"
"    o.screenPos = p;\n"
"    o.bounds = q.bounds;\n"
"    o.fill = q.fill;\n"
"    o.borderColor = q.borderColor;\n"
"    o.borders = q.borders;\n"
"    o.radius = q.extra.x;\n"
"    o.mode = mode;\n"
"    o.clip = q.clip;\n"
"    return o;\n"
"}\n"
"\n"
"fragment float4 uber_fs(\n"
"    UberOut in [[stage_in]],\n"
"    constant Uniforms &u [[buffer(0)]],\n"
"    texture2d<float> atlas0 [[texture(0)]],\n"
"    texture2d<float> atlas1 [[texture(1)]],\n"
"    texture2d<float> imgTex [[texture(2)]],\n"
"    sampler smp [[sampler(0)]]\n"
") {\n"
"    if (in.screenPos.x < in.clip.x || in.screenPos.x > in.clip.x + in.clip.z ||\n"
"        in.screenPos.y < in.clip.y || in.screenPos.y > in.clip.y + in.clip.w) {\n"
"        discard_fragment();\n"
"    }\n"
"    if (in.mode == 0) {\n"
"        if (in.radius <= 0.001 && in.borderColor.a <= 0.001) {\n"
"            float a = in.fill.a;\n"
"            return float4(in.fill.rgb * a, a);\n"
"        }\n"
"        float aa = 0.65 / max(1.0, u.dpr);\n"
"        float2 halfSz = in.bounds.zw * 0.5;\n"
"        float outerD = sdRoundedBox(in.localPos - halfSz, halfSz, in.radius);\n"
"        float outerAlpha = 1.0 - smoothstep(-aa, aa, outerD);\n"
"        if (outerAlpha <= 0.001) discard_fragment();\n"
"\n"
"        float4 col = in.fill;\n"
"        float bT = in.borders.x, bR = in.borders.y, bB = in.borders.z, bL = in.borders.w;\n"
"        if (in.borderColor.a > 0.001 && (bT > 0.0 || bR > 0.0 || bB > 0.0 || bL > 0.0)) {\n"
"            float2 innerMin = float2(bL > 0.0 ? bL : -2.0, bT > 0.0 ? bT : -2.0);\n"
"            float2 innerMax = in.bounds.zw - float2(bR > 0.0 ? bR : -2.0, bB > 0.0 ? bB : -2.0);\n"
"            float2 innerSz = max(float2(0.0), innerMax - innerMin);\n"
"            float2 innerHalf = innerSz * 0.5;\n"
"            float2 innerCenter = innerMin + innerHalf;\n"
"            float maxB = max(max(bT, bB), max(bL, bR));\n"
"            float innerR = max(0.0, in.radius - maxB);\n"
"            float innerD = sdRoundedBox(in.localPos - innerCenter, innerHalf, innerR);\n"
"            float borderMask = smoothstep(-aa, aa, innerD);\n"
"            col = mix(col, in.borderColor, borderMask);\n"
"        }\n"
"        float a = col.a * outerAlpha;\n"
"        return float4(col.rgb * a, a);\n"
"    }\n"
"    float4 c = (in.mode == 1)\n"
"        ? atlas0.sample(smp, in.uv)\n"
"        : ((in.mode == 2) ? atlas1.sample(smp, in.uv) : imgTex.sample(smp, in.uv));\n"
"    c *= in.borderColor.a;\n"
"    if (c.a <= 0.001) discard_fragment();\n"
"    if (in.radius > 0.001) {\n"
"        float aa = 0.65 / max(1.0, u.dpr);\n"
"        float2 halfSz = in.bounds.zw * 0.5;\n"
"        float d = sdRoundedBox(in.localPos - halfSz, halfSz, in.radius);\n"
"        float mask = 1.0 - smoothstep(-aa, aa, d);\n"
"        if (mask <= 0.001) discard_fragment();\n"
"        c *= mask;\n"
"    }\n"
"    return c;\n"
"}\n";

// ============================================================================
// Metal GPU Renderer + Dual-Page CoreText Atlas + Triple-Buffered Ring VBO
// ============================================================================

typedef struct {
    float viewport[2];
    float dpr;
    float _pad;
} UniformsCPU;

typedef struct {
    float bounds[4];
    float fill[4];
    float borderColor[4];
    float borders[4];
    float extra[4];
    float clip[4];
} UberInstCPU;

_Static_assert(sizeof(UberInstCPU) == 96, "UberInstCPU must match MSL UberInstance (96 bytes)");

typedef struct {
    int32_t start;
    int32_t count;
    int32_t imgIdx;
} UberBatchCPU;

static inline void carafe_push_uber(
    UberInstCPU **instBuf, int32_t *instCount, int32_t *instCap,
    UberBatchCPU **batches, int32_t *batchCount, int32_t *batchCap,
    int32_t *curBatchImgIdx, const UberInstCPU *inst, int32_t imgIdx
) {
    if (*instCount >= *instCap) {
        *instCap = (*instCap > 0) ? (*instCap * 2) : 512;
        *instBuf = (UberInstCPU *)realloc(*instBuf, (size_t)(*instCap) * sizeof(UberInstCPU));
    }
    if (*batchCount == 0 || (imgIdx >= 0 && *curBatchImgIdx >= 0 && imgIdx != *curBatchImgIdx)) {
        if (*batchCount >= *batchCap) {
            *batchCap = (*batchCap > 0) ? (*batchCap * 2) : 32;
            *batches = (UberBatchCPU *)realloc(*batches, (size_t)(*batchCap) * sizeof(UberBatchCPU));
        }
        (*batches)[*batchCount].start = *instCount;
        (*batches)[*batchCount].count = 1;
        (*batches)[*batchCount].imgIdx = imgIdx;
        (*batchCount)++;
        *curBatchImgIdx = imgIdx;
    } else {
        if (imgIdx >= 0 && *curBatchImgIdx < 0) {
            (*batches)[*batchCount - 1].imgIdx = imgIdx;
            *curBatchImgIdx = imgIdx;
        }
        (*batches)[*batchCount - 1].count++;
    }
    (*instBuf)[(*instCount)++] = *inst;
}

@interface CarafeAtlasEntry : NSObject
@property (nonatomic) float u0, v0, u1, v1;
@property (nonatomic) float logicalW, logicalH;
@property (nonatomic) int page;
@end
@implementation CarafeAtlasEntry
@end

@interface CarafeImgEntry : NSObject
@property (nonatomic, strong) id<MTLTexture> tex;
@property (nonatomic) float width, height;
@property (nonatomic) BOOL loading;
@end
@implementation CarafeImgEntry
@end

#if CARAFE_IOS
#define ATLAS_SIZE 2048
#else
#define ATLAS_SIZE 4096
#endif
#define CARAFE_MAX_IN_FLIGHT 3

@interface CarafeMetalRenderer : NSObject {
    id<MTLDevice> _device;
    id<MTLCommandQueue> _queue;
    id<MTLRenderPipelineState> _uberPipe;
    id<MTLSamplerState> _sampler;
    id<MTLTexture> _atlasTex[2];
    id<MTLTexture> _dummyTex;
    int _activePage;
    BOOL _pageUsed[2];
    int _shelfX, _shelfY, _shelfH;
    NSMutableDictionary<NSString *, CarafeAtlasEntry *> *_textCache[2];
    NSMutableDictionary<NSString *, CarafeImgEntry *> *_imgCache;
    float _cachedDpr;

    dispatch_semaphore_t _inFlightSem;
    id<MTLBuffer> _ringBufs[CARAFE_MAX_IN_FLIGHT];
    size_t _ringCaps[CARAFE_MAX_IN_FLIGHT];
    int _ringSlot;
    id<MTLCommandBuffer> _lastCmd;

    UberInstCPU *_instBuf;
    int32_t _instCap;
    UberBatchCPU *_batches;
    int32_t _batchCap;
    uint8_t *_glyphScratch;
    size_t _glyphScratchCap;
}
@property (nonatomic, readonly) id<MTLDevice> device;
- (instancetype)initWithDevice:(id<MTLDevice>)device;
- (void)renderIntoTexture:(id<MTLTexture>)target drawable:(id<CAMetalDrawable>)drawable logicalW:(float)w logicalH:(float)h dpr:(float)dpr;
- (void)renderIntoTexture:(id<MTLTexture>)target logicalW:(float)w logicalH:(float)h dpr:(float)dpr;
@end

@implementation CarafeMetalRenderer
@synthesize device = _device;

- (id<MTLTexture>)createAtlasTexture {
    MTLTextureDescriptor *tDesc = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatBGRA8Unorm
                                                                                     width:ATLAS_SIZE
                                                                                    height:ATLAS_SIZE
                                                                                 mipmapped:NO];
    tDesc.usage = MTLTextureUsageShaderRead;
    return [_device newTextureWithDescriptor:tDesc];
}

- (instancetype)initWithDevice:(id<MTLDevice>)device {
    self = [super init];
    if (!self) return nil;
    _device = device;
    _queue = [device newCommandQueue];
    _textCache[0] = [[NSMutableDictionary alloc] initWithCapacity:512];
    _textCache[1] = [[NSMutableDictionary alloc] initWithCapacity:256];
    _imgCache = [[NSMutableDictionary alloc] initWithCapacity:64];
    _cachedDpr = 0.0f;
    _activePage = 0;
    _pageUsed[0] = NO;
    _pageUsed[1] = NO;
    _inFlightSem = dispatch_semaphore_create(CARAFE_MAX_IN_FLIGHT);
    _ringSlot = 0;
    for (int i = 0; i < CARAFE_MAX_IN_FLIGHT; i++) {
        _ringBufs[i] = nil;
        _ringCaps[i] = 0;
    }

    NSError *err = nil;
    id<MTLLibrary> lib = [device newLibraryWithSource:kCarafeMetalShaders options:nil error:&err];
    if (!lib) {
        fprintf(stderr, "carafe: Metal shader compile failed: %s\n", err.localizedDescription.UTF8String);
        return nil;
    }

    MTLRenderPipelineDescriptor *uDesc = [[MTLRenderPipelineDescriptor alloc] init];
    uDesc.vertexFunction = [lib newFunctionWithName:@"uber_vs"];
    uDesc.fragmentFunction = [lib newFunctionWithName:@"uber_fs"];
    uDesc.colorAttachments[0].pixelFormat = MTLPixelFormatBGRA8Unorm;
    uDesc.colorAttachments[0].blendingEnabled = YES;
    uDesc.colorAttachments[0].sourceRGBBlendFactor = MTLBlendFactorOne;
    uDesc.colorAttachments[0].destinationRGBBlendFactor = MTLBlendFactorOneMinusSourceAlpha;
    uDesc.colorAttachments[0].sourceAlphaBlendFactor = MTLBlendFactorOne;
    uDesc.colorAttachments[0].destinationAlphaBlendFactor = MTLBlendFactorOneMinusSourceAlpha;
    _uberPipe = [device newRenderPipelineStateWithDescriptor:uDesc error:&err];
    if (!_uberPipe) {
        fprintf(stderr, "carafe: Metal pipeline create failed: %s\n", err.localizedDescription.UTF8String);
        return nil;
    }

    MTLSamplerDescriptor *sDesc = [[MTLSamplerDescriptor alloc] init];
    sDesc.minFilter = MTLSamplerMinMagFilterLinear;
    sDesc.magFilter = MTLSamplerMinMagFilterLinear;
    _sampler = [device newSamplerStateWithDescriptor:sDesc];

    // Page 0 allocated eagerly; Page 1 allocated lazily on first rotation
    _atlasTex[0] = [self createAtlasTexture];
    _atlasTex[1] = nil;

    MTLTextureDescriptor *dDesc = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatBGRA8Unorm
                                                                                     width:1
                                                                                    height:1
                                                                                 mipmapped:NO];
    dDesc.usage = MTLTextureUsageShaderRead;
    _dummyTex = [device newTextureWithDescriptor:dDesc];
    uint32_t zeroPx = 0;
    [_dummyTex replaceRegion:MTLRegionMake2D(0, 0, 1, 1) mipmapLevel:0 withBytes:&zeroPx bytesPerRow:4];

    _instCap = 512;
    _instBuf = (UberInstCPU *)malloc(sizeof(UberInstCPU) * (size_t)_instCap);
    _batchCap = 32;
    _batches = (UberBatchCPU *)malloc(sizeof(UberBatchCPU) * (size_t)_batchCap);
    _glyphScratch = NULL;
    _glyphScratchCap = 0;
    [self resetAtlasWithDpr:2.0f];
    return self;
}

- (void)dealloc {
    if (_lastCmd) {
        [_lastCmd waitUntilCompleted];
        _lastCmd = nil;
    }
    free(_instBuf);
    free(_batches);
    free(_glyphScratch);
}

- (void)waitForPendingGpuBeforeAtlasOverwrite {
    if (_lastCmd) {
        [_lastCmd waitUntilCompleted];
        _lastCmd = nil;
    }
}

- (void)resetAtlasWithDpr:(float)dpr {
    if (_pageUsed[0] || _pageUsed[1]) {
        [self waitForPendingGpuBeforeAtlasOverwrite];
    }
    _activePage = 0;
    _pageUsed[0] = NO;
    _pageUsed[1] = NO;
    _shelfX = 2;
    _shelfY = 2;
    _shelfH = 0;
    _cachedDpr = dpr;
    [_textCache[0] removeAllObjects];
    [_textCache[1] removeAllObjects];
}

- (void)rotateAtlasPage {
    int nextPage = 1 - _activePage;
    if (!_atlasTex[nextPage]) {
        _atlasTex[nextPage] = [self createAtlasTexture];
    } else if (_pageUsed[nextPage]) {
        [self waitForPendingGpuBeforeAtlasOverwrite];
    }
    _activePage = nextPage;
    _pageUsed[nextPage] = NO;
    _shelfX = 2;
    _shelfY = 2;
    _shelfH = 0;
    [_textCache[nextPage] removeAllObjects];
}

- (id<MTLTexture>)decodeImageData:(NSData *)data outW:(float *)outW outH:(float *)outH {
    if (!data || data.length == 0) return nil;
    CGImageSourceRef src = CGImageSourceCreateWithData((__bridge CFDataRef)data, NULL);
    if (!src) return nil;
    CGImageRef cgImg = CGImageSourceCreateImageAtIndex(src, 0, NULL);
    CFRelease(src);
    if (!cgImg) return nil;
    size_t w = CGImageGetWidth(cgImg);
    size_t h = CGImageGetHeight(cgImg);
    if (w == 0 || h == 0) { CGImageRelease(cgImg); return nil; }
    size_t bpr = w * 4;
    uint8_t *buf = (uint8_t *)calloc(h, bpr);
    CGContextRef cg = CGBitmapContextCreate(buf, w, h, 8, bpr, carafe_srgb_colorspace(),
                                            kCGImageAlphaPremultipliedFirst | kCGBitmapByteOrder32Little);
    if (cg) {
        CGContextDrawImage(cg, CGRectMake(0, 0, (CGFloat)w, (CGFloat)h), cgImg);
        CGContextRelease(cg);
    }
    CGImageRelease(cgImg);
    MTLTextureDescriptor *td = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatBGRA8Unorm
                                                                                  width:w
                                                                                 height:h
                                                                              mipmapped:NO];
    td.usage = MTLTextureUsageShaderRead;
    id<MTLTexture> tex = [_device newTextureWithDescriptor:td];
    [tex replaceRegion:MTLRegionMake2D(0, 0, w, h) mipmapLevel:0 withBytes:buf bytesPerRow:bpr];
    free(buf);
    if (outW) *outW = (float)w;
    if (outH) *outH = (float)h;
    return tex;
}

- (CarafeImgEntry *)imageEntryForUrl:(NSString *)urlStr {
    if (!urlStr || urlStr.length == 0) return nil;
    CarafeImgEntry *e = _imgCache[urlStr];
    if (e) return e;

    e = [[CarafeImgEntry alloc] init];
    e.loading = YES;
    _imgCache[urlStr] = e;

    // Synchronously load local files & data: URIs so offscreen `--shot` works deterministically!
    if ([urlStr hasPrefix:@"data:"]) {
        NSRange comma = [urlStr rangeOfString:@","];
        if (comma.location != NSNotFound) {
            NSString *b64 = [urlStr substringFromIndex:comma.location + 1];
            NSData *d = [[NSData alloc] initWithBase64EncodedString:b64 options:NSDataBase64DecodingIgnoreUnknownCharacters];
            float w = 0, h = 0;
            e.tex = [self decodeImageData:d outW:&w outH:&h];
            e.width = w; e.height = h; e.loading = NO;
            return e;
        }
    } else if ([urlStr hasPrefix:@"/"] || [urlStr hasPrefix:@"file://"]) {
        NSString *path = [urlStr hasPrefix:@"file://"] ? [[NSURL URLWithString:urlStr] path] : urlStr;
        NSData *d = [NSData dataWithContentsOfFile:path];
        float w = 0, h = 0;
        e.tex = [self decodeImageData:d outW:&w outH:&h];
        e.width = w; e.height = h; e.loading = NO;
        return e;
    }

    // Async HTTP/HTTPS fetch: decode & upload Metal texture on background queue, publish on main queue
    NSURL *u = [NSURL URLWithString:urlStr];
    if (u) {
        __weak typeof(self) weakSelf = self;
        [[[NSURLSession sharedSession] dataTaskWithURL:u completionHandler:^(NSData *d, NSURLResponse *r, NSError *err) {
            (void)r;
            CarafeMetalRenderer *strongSelf = weakSelf;
            if (!strongSelf) return;
            float w = 0, h = 0;
            id<MTLTexture> tex = (!err && d) ? [strongSelf decodeImageData:d outW:&w outH:&h] : nil;
            dispatch_async(dispatch_get_main_queue(), ^{
                e.tex = tex;
                e.width = w;
                e.height = h;
                e.loading = NO;
                if (tex) {
                    carafe_on_image_loaded(gs_dup_cstr(urlStr.UTF8String), w, h, NULL);
                    carafe_platform_schedule_redraw();
                }
            });
        }] resume];
    }
    return e;
}

- (CarafeAtlasEntry *)atlasEntryForText:(NSString *)str
                               familyId:(int32_t)fid
                                 sizePx:(float)sz
                                 weight:(int32_t)wt
                                      r:(float)r g:(float)g b:(float)b a:(float)a
                                    dpr:(float)dpr {
    if (!str || str.length == 0) return nil;
    if (fabsf(dpr - _cachedDpr) > 0.01f) [self resetAtlasWithDpr:dpr];
    uint32_t colKey = (((uint32_t)lrintf(r * 255.0f) & 0xFF) << 24)
                    | (((uint32_t)lrintf(g * 255.0f) & 0xFF) << 16)
                    | (((uint32_t)lrintf(b * 255.0f) & 0xFF) << 8)
                    |  ((uint32_t)lrintf(a * 255.0f) & 0xFF);
    NSString *key = [NSString stringWithFormat:@"%d:%.1f:%d:%08x:%@", fid, sz, wt, colKey, str];
    CarafeAtlasEntry *existing = _textCache[_activePage][key];
    if (existing) return existing;
    existing = _textCache[1 - _activePage][key];
    if (existing) return existing;

    CTFontRef font = carafe_ctfont(fid, sz, wt);
    CGColorSpaceRef srgb = carafe_srgb_colorspace();
    CGFloat comps[4] = { r, g, b, a };
    CGColorRef fgCol = CGColorCreate(srgb, comps);

    NSDictionary *attrs = @{
        (id)kCTFontAttributeName: (__bridge id)font,
        (id)kCTForegroundColorAttributeName: (__bridge id)fgCol,
    };
    NSAttributedString *attr = [[NSAttributedString alloc] initWithString:str attributes:attrs];
    CGColorRelease(fgCol);
    CTLineRef line = CTLineCreateWithAttributedString((__bridge CFAttributedStringRef)attr);
    if (!line) return nil;

    CGFloat ascent = 0, descent = 0, leading = 0;
    double adv = CTLineGetTypographicBounds(line, &ascent, &descent, &leading);
    float logicalW = (float)ceil(adv + 2.0);
    float logicalH = (float)ceil(fmax(sz * 1.44 + 2.0, ascent + descent + 2.0));
    int pxW = (int)ceilf(logicalW * dpr);
    int pxH = (int)ceilf(logicalH * dpr);
    if (pxW <= 0 || pxH <= 0 || pxW > ATLAS_SIZE - 4 || pxH > ATLAS_SIZE - 4) {
        CFRelease(line);
        return nil;
    }

    if (_shelfX + pxW + 2 >= ATLAS_SIZE) {
        _shelfX = 2;
        _shelfY += _shelfH + 2;
        _shelfH = 0;
    }
    if (_shelfY + pxH + 2 >= ATLAS_SIZE) {
        [self rotateAtlasPage];
    }

    // Rasterize inside a 1-texel transparent gutter `[1..pxW, 1..pxH]` of `(pxW+2) x (pxH+2)`
    // and upload at `(_shelfX - 1, _shelfY - 1)` so Metal linear filtering edge taps always
    // sample pure transparent black (0,0,0,0) even after atlas page rotation.
    int padW = pxW + 2;
    int padH = pxH + 2;
    size_t bytesPerRow = (size_t)padW * 4;
    size_t needBytes = (size_t)padH * bytesPerRow;
    uint8_t *buf = NULL;
    BOOL usedTemp = NO;
    if (needBytes <= 4u * 1024u * 1024u) {
        if (needBytes > _glyphScratchCap) {
            size_t nextCap = needBytes < 65536u ? 65536u : needBytes;
            uint8_t *nb = (uint8_t *)realloc(_glyphScratch, nextCap);
            if (nb) {
                _glyphScratch = nb;
                _glyphScratchCap = nextCap;
            }
        }
        if (_glyphScratch && _glyphScratchCap >= needBytes) {
            buf = _glyphScratch;
            memset(buf, 0, needBytes);
        }
    }
    if (!buf) {
        buf = (uint8_t *)calloc((size_t)padH, bytesPerRow);
        usedTemp = YES;
    }
    CGContextRef cg = CGBitmapContextCreate(buf, (size_t)padW, (size_t)padH, 8, bytesPerRow, srgb,
                                            kCGImageAlphaPremultipliedFirst | kCGBitmapByteOrder32Little);
    if (cg) {
        CGContextSetAllowsAntialiasing(cg, true);
        CGContextSetShouldAntialias(cg, true);
        CGContextSetAllowsFontSmoothing(cg, true);
        CGContextSetShouldSmoothFonts(cg, true);
        CGContextClipToRect(cg, CGRectMake(1.0, 1.0, (CGFloat)pxW, (CGFloat)pxH));
        CGContextTranslateCTM(cg, 1.0, 1.0);
        CGContextScaleCTM(cg, dpr, dpr);
        float baselineY = (logicalH - (float)(ascent + descent)) * 0.5f + (float)descent;
        CGContextSetTextPosition(cg, 0.5, baselineY);
        CTLineDraw(line, cg);
        CGContextRelease(cg);

        MTLRegion reg = MTLRegionMake2D((NSUInteger)(_shelfX - 1), (NSUInteger)(_shelfY - 1), (NSUInteger)padW, (NSUInteger)padH);
        [_atlasTex[_activePage] replaceRegion:reg mipmapLevel:0 withBytes:buf bytesPerRow:bytesPerRow];
        _pageUsed[_activePage] = YES;
    }
    if (usedTemp) free(buf);
    CFRelease(line);

    CarafeAtlasEntry *entry = [[CarafeAtlasEntry alloc] init];
    entry.u0 = (float)_shelfX / (float)ATLAS_SIZE;
    entry.v0 = (float)_shelfY / (float)ATLAS_SIZE;
    entry.u1 = (float)(_shelfX + pxW) / (float)ATLAS_SIZE;
    entry.v1 = (float)(_shelfY + pxH) / (float)ATLAS_SIZE;
    entry.logicalW = logicalW;
    entry.logicalH = logicalH;
    entry.page = _activePage;

    _shelfX += pxW + 2;
    if (pxH > _shelfH) _shelfH = pxH;
    _textCache[_activePage][key] = entry;
    return entry;
}

- (void)renderIntoTexture:(id<MTLTexture>)target logicalW:(float)w logicalH:(float)h dpr:(float)dpr {
    [self renderIntoTexture:target drawable:nil logicalW:w logicalH:h dpr:dpr];
}

- (void)renderIntoTexture:(id<MTLTexture>)target drawable:(id<CAMetalDrawable>)drawable logicalW:(float)w logicalH:(float)h dpr:(float)dpr {
    if (!target || !_uberPipe) return;
    @autoreleasepool {
        int32_t fi = 0, ii = 0;
        int32_t instCount = 0;
        int32_t batchCount = 0;
        int32_t curBatchImgIdx = -1;
        NSMutableArray<id<MTLTexture>> *frameImgTexs = nil;

        for (int32_t oi = 0; oi < g_op_count; oi++) {
            int32_t op = g_ops[oi];
            if (op == 1 && fi + 22 <= g_f32_count) {
                UberInstCPU q;
                memset(&q, 0, sizeof(q));
                memcpy(q.bounds,      &g_f32s[fi + 0],  16);
                memcpy(q.fill,        &g_f32s[fi + 4],  16);
                memcpy(q.borderColor, &g_f32s[fi + 8],  16);
                memcpy(q.borders,     &g_f32s[fi + 12], 16);
                q.extra[0] = g_f32s[fi + 16];
                q.extra[1] = 0.0f;
                memcpy(q.clip,        &g_f32s[fi + 18], 16);
                carafe_push_uber(&_instBuf, &instCount, &_instCap, &_batches, &batchCount, &_batchCap, &curBatchImgIdx, &q, -1);
                fi += 22;
            } else if (op == 2 && fi + 12 <= g_f32_count && ii + 3 <= g_i32_count) {
                float tx = g_f32s[fi + 0], ty = g_f32s[fi + 1];
                float tScale = (g_f32s[fi + 2] > 0.001f) ? g_f32s[fi + 2] : 1.0f;
                float sz = g_f32s[fi + 3];
                float r  = g_f32s[fi + 4], g = g_f32s[fi + 5], b = g_f32s[fi + 6], a = g_f32s[fi + 7];
                float cx = g_f32s[fi + 8], cy = g_f32s[fi + 9], cw = g_f32s[fi + 10], ch = g_f32s[fi + 11];
                int32_t sid = g_i32s[ii + 0], fid = g_i32s[ii + 1], wt = g_i32s[ii + 2];
                fi += 12;
                ii += 3;
                if (sid >= 0 && sid < (int32_t)g_strs.count && a > 0.001f) {
                    // Rasterize opaque glyphs once in atlas and modulate alpha on GPU (zero atlas churn during fades).
                    CarafeAtlasEntry *e = [self atlasEntryForText:g_strs[(NSUInteger)sid]
                                                         familyId:fid sizePx:sz weight:wt
                                                                r:r g:g b:b a:1.0f dpr:dpr];
                    if (e) {
                        UberInstCPU gi;
                        memset(&gi, 0, sizeof(gi));
                        gi.bounds[0] = tx; gi.bounds[1] = ty;
                        gi.bounds[2] = e.logicalW * tScale; gi.bounds[3] = e.logicalH * tScale;
                        gi.fill[0]   = e.u0; gi.fill[1] = e.v0; gi.fill[2] = e.u1; gi.fill[3] = e.v1;
                        gi.borderColor[3] = a;
                        gi.extra[0]  = 0.0f;
                        gi.extra[1]  = (float)(1 + e.page);
                        gi.clip[0]   = cx; gi.clip[1] = cy; gi.clip[2] = cw; gi.clip[3] = ch;
                        carafe_push_uber(&_instBuf, &instCount, &_instCap, &_batches, &batchCount, &_batchCap, &curBatchImgIdx, &gi, -1);
                    }
                }
            } else if (op == 3 && fi + 13 <= g_f32_count) {
                float x1 = g_f32s[fi + 0], y1 = g_f32s[fi + 1];
                float x2 = g_f32s[fi + 2], y2 = g_f32s[fi + 3];
                float thick = g_f32s[fi + 4];
                UberInstCPU q;
                memset(&q, 0, sizeof(q));
                q.bounds[0] = fminf(x1, x2);
                q.bounds[1] = fminf(y1, y2) - thick * 0.5f;
                q.bounds[2] = fmaxf(fabsf(x2 - x1), thick);
                q.bounds[3] = fmaxf(fabsf(y2 - y1), thick);
                memcpy(q.fill, &g_f32s[fi + 5], 16);
                q.extra[1] = 0.0f;
                memcpy(q.clip, &g_f32s[fi + 9], 16);
                carafe_push_uber(&_instBuf, &instCount, &_instCap, &_batches, &batchCount, &_batchCap, &curBatchImgIdx, &q, -1);
                fi += 13;
            } else if (op == 5 && ii + 4 <= g_i32_count) {
                ii += 4;
            } else if (op == 4 && fi + 10 <= g_f32_count && ii + 2 <= g_i32_count) {
                float ix = g_f32s[fi + 0], iy = g_f32s[fi + 1], iw = g_f32s[fi + 2], ih = g_f32s[fi + 3];
                float rad = g_f32s[fi + 4], alpha = g_f32s[fi + 5];
                float cx = g_f32s[fi + 6], cy = g_f32s[fi + 7], cw = g_f32s[fi + 8], ch = g_f32s[fi + 9];
                int32_t uid = g_i32s[ii + 0], fit = g_i32s[ii + 1];
                fi += 10;
                ii += 2;
                if (uid >= 0 && uid < (int32_t)g_strs.count && alpha > 0.001f) {
                    CarafeImgEntry *ie = [self imageEntryForUrl:g_strs[(NSUInteger)uid]];
                    if (ie && ie.tex && ie.width > 0.0f && ie.height > 0.0f) {
                        float dx = ix, dy = iy, dw = iw, dh = ih;
                        float u0 = 0.0f, v0 = 0.0f, u1 = 1.0f, v1 = 1.0f;
                        float srcAsp = ie.width / ie.height;
                        float dstAsp = (ih > 0.0f) ? (iw / ih) : 1.0f;
                        if (fit == 0) {
                            if (srcAsp > dstAsp) {
                                dh = iw / srcAsp;
                                dy = iy + (ih - dh) * 0.5f;
                            } else {
                                dw = ih * srcAsp;
                                dx = ix + (iw - dw) * 0.5f;
                            }
                        } else if (fit == 1) {
                            if (srcAsp > dstAsp) {
                                float keep = dstAsp / srcAsp;
                                u0 = (1.0f - keep) * 0.5f; u1 = 1.0f - u0;
                            } else {
                                float keep = srcAsp / dstAsp;
                                v0 = (1.0f - keep) * 0.5f; v1 = 1.0f - v0;
                            }
                        }
                        if (!frameImgTexs) frameImgTexs = [NSMutableArray arrayWithCapacity:4];
                        int32_t imgIdx = -1;
                        for (NSUInteger ti = 0; ti < frameImgTexs.count; ti++) {
                            if (frameImgTexs[ti] == ie.tex) { imgIdx = (int32_t)ti; break; }
                        }
                        if (imgIdx < 0) {
                            imgIdx = (int32_t)frameImgTexs.count;
                            [frameImgTexs addObject:ie.tex];
                        }
                        UberInstCPU imgInst;
                        memset(&imgInst, 0, sizeof(imgInst));
                        imgInst.bounds[0] = dx; imgInst.bounds[1] = dy; imgInst.bounds[2] = dw; imgInst.bounds[3] = dh;
                        imgInst.fill[0]   = u0; imgInst.fill[1] = v0; imgInst.fill[2] = u1; imgInst.fill[3] = v1;
                        imgInst.borderColor[3] = alpha;
                        imgInst.extra[0]  = rad;
                        imgInst.extra[1]  = 3.0f;
                        imgInst.clip[0]   = cx; imgInst.clip[1] = cy; imgInst.clip[2] = cw; imgInst.clip[3] = ch;
                        carafe_push_uber(&_instBuf, &instCount, &_instCap, &_batches, &batchCount, &_batchCap, &curBatchImgIdx, &imgInst, imgIdx);
                    }
                }
            }
        }

        dispatch_semaphore_wait(_inFlightSem, DISPATCH_TIME_FOREVER);
        int slot = _ringSlot;
        _ringSlot = (_ringSlot + 1) % CARAFE_MAX_IN_FLIGHT;

        id<MTLBuffer> ringBuf = nil;
        if (instCount > 0) {
            size_t needBytes = (size_t)instCount * sizeof(UberInstCPU);
            if (!_ringBufs[slot] || _ringCaps[slot] < needBytes) {
                size_t allocBytes = needBytes < 65536u ? 65536u : needBytes * 2u;
                _ringBufs[slot] = [_device newBufferWithLength:allocBytes options:MTLResourceStorageModeShared];
                _ringCaps[slot] = _ringBufs[slot] ? allocBytes : 0;
            }
            ringBuf = _ringBufs[slot];
            if (ringBuf) {
                memcpy([ringBuf contents], _instBuf, needBytes);
            }
        }

        MTLRenderPassDescriptor *pass = [MTLRenderPassDescriptor renderPassDescriptor];
        pass.colorAttachments[0].texture = target;
        pass.colorAttachments[0].loadAction = MTLLoadActionClear;
        pass.colorAttachments[0].storeAction = MTLStoreActionStore;
        double bgR = ((g_bg_color >> 24) & 0xFF) / 255.0;
        double bgG = ((g_bg_color >> 16) & 0xFF) / 255.0;
        double bgB = ((g_bg_color >> 8)  & 0xFF) / 255.0;
        double bgA = (g_bg_color & 0xFF) / 255.0;
        pass.colorAttachments[0].clearColor = MTLClearColorMake(bgR, bgG, bgB, bgA);

        id<MTLCommandBuffer> cmd = [_queue commandBuffer];
        if (!cmd) {
            dispatch_semaphore_signal(_inFlightSem);
            return;
        }
        id<MTLRenderCommandEncoder> enc = [cmd renderCommandEncoderWithDescriptor:pass];
        if (instCount > 0 && ringBuf) {
            UniformsCPU uni = { { w, h }, dpr, 0.0f };
            [enc setRenderPipelineState:_uberPipe];
            [enc setVertexBytes:&uni length:sizeof(uni) atIndex:0];
            [enc setFragmentBytes:&uni length:sizeof(uni) atIndex:0];
            [enc setFragmentSamplerState:_sampler atIndex:0];
            [enc setFragmentTexture:_atlasTex[0] atIndex:0];
            [enc setFragmentTexture:(_atlasTex[1] ?: _dummyTex) atIndex:1];
            [enc setFragmentTexture:_dummyTex atIndex:2];
            [enc setVertexBuffer:ringBuf offset:0 atIndex:1];

            id<MTLTexture> boundImg = _dummyTex;
            for (int32_t bi = 0; bi < batchCount; bi++) {
                UberBatchCPU b = _batches[bi];
                if (b.count <= 0) continue;
                id<MTLTexture> wantImg = (b.imgIdx >= 0 && frameImgTexs) ? frameImgTexs[(NSUInteger)b.imgIdx] : _dummyTex;
                if (wantImg != boundImg) {
                    [enc setFragmentTexture:wantImg atIndex:2];
                    boundImg = wantImg;
                }
                if (bi > 0) {
                    [enc setVertexBufferOffset:(NSUInteger)b.start * sizeof(UberInstCPU) atIndex:1];
                }
                [enc drawPrimitives:MTLPrimitiveTypeTriangle vertexStart:0 vertexCount:6 instanceCount:(NSUInteger)b.count];
            }
        }
        [enc endEncoding];

#if !CARAFE_IOS
        if (!drawable && target.storageMode == MTLStorageModeManaged) {
            id<MTLBlitCommandEncoder> blit = [cmd blitCommandEncoder];
            [blit synchronizeResource:target];
            [blit endEncoding];
        }
#endif

        dispatch_semaphore_t sem = _inFlightSem;
        [cmd addCompletedHandler:^(id<MTLCommandBuffer> cb) {
            (void)cb;
            dispatch_semaphore_signal(sem);
        }];

        if (drawable) {
            [cmd presentDrawable:drawable];
            _lastCmd = cmd;
            [cmd commit];
        } else {
            _lastCmd = nil;
            [cmd commit];
            [cmd waitUntilCompleted];
        }
    }
}
@end
