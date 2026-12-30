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
#import "carafe_apple_svg.h"
#include <math.h>
#include <stdatomic.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <stdio.h>

// ============================================================================
// Sidra Runtime & Exported Carafe App Entry Points
// ============================================================================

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
__attribute__((weak)) void   carafe_touch_cancel(void *fv) { (void)fv; }
__attribute__((weak)) void   carafe_pinch_touch(int32_t phase, double x1, double y1, double x2, double y2, void *fv) { (void)phase; (void)x1; (void)y1; (void)x2; (void)y2; (void)fv; }
__attribute__((weak)) void   carafe_pinch_zoom(int32_t phase, double x, double y, double scaleDelta, void *fv) { (void)phase; (void)x; (void)y; (void)scaleDelta; (void)fv; }
__attribute__((weak)) double carafe_anim_step_ms(void *fv) { (void)fv; return 0.0; }
__attribute__((weak)) void   carafe_set_safe_area(double t, double r, double b, double l, void *fv) { (void)t; (void)r; (void)b; (void)l; (void)fv; }
__attribute__((weak)) void   carafe_set_keyboard_height(double h, void *fv) { (void)h; (void)fv; }
__attribute__((weak)) void   carafe_set_system_dark(uint8_t dark, void *fv) { (void)dark; (void)fv; }
__attribute__((weak)) void   carafe_set_window_chrome(int32_t kind, int32_t fullscreen, int32_t maximized, double insetTop, double insetLeft, double insetRight, void *fv) { (void)kind; (void)fullscreen; (void)maximized; (void)insetTop; (void)insetLeft; (void)insetRight; (void)fv; }
__attribute__((weak)) int32_t carafe_window_hit_test(double x, double y, void *fv) { (void)x; (void)y; (void)fv; return 0; }
__attribute__((weak)) void   carafe_on_lifecycle(int32_t fg, void *fv) { (void)fg; (void)fv; }
__attribute__((weak)) void   carafe_on_memory_warning(void *fv) { (void)fv; }
extern void                  rc_trim(void) __attribute__((weak_import));
__attribute__((weak)) void   carafe_on_status_bar_tap(void *fv) { (void)fv; }
__attribute__((weak)) uint8_t carafe_on_image_request(const char *url, void *fv) { (void)url; (void)fv; return 0; }
__attribute__((weak)) void   carafe_on_file_picked(int32_t reqId, const char *name, const char *mime, int32_t sz, const char *b64, const char *err, void *fv) { (void)reqId; (void)name; (void)mime; (void)sz; (void)b64; (void)err; (void)fv; }
__attribute__((weak)) uint8_t carafe_on_file_handle(const char *kind, int32_t targetId, int32_t handleId, const char *name, const char *mime, int32_t sz, const char *err, void *fv) { (void)kind; (void)targetId; (void)handleId; (void)name; (void)mime; (void)sz; (void)err; (void)fv; return 0; }
__attribute__((weak)) void    carafe_on_path_dialog(int32_t reqId, const char *path, int32_t isLast, const char *err, void *fv) { (void)reqId; (void)path; (void)isLast; (void)err; (void)fv; }
__attribute__((weak)) uint8_t carafe_on_open_file_path(const char *path, void *fv) { (void)path; (void)fv; return 0; }
__attribute__((weak)) uint8_t carafe_on_menu_action(int32_t actionId, void *fv) { (void)actionId; (void)fv; return 0; }
__attribute__((weak)) int32_t carafe_file_paste_info(int32_t field, void *fv) { (void)field; (void)fv; return 0; }
__attribute__((weak)) void    carafe_on_file_pasted(int32_t nodeId, const char *name, const char *mime, int32_t sz, const char *b64, const char *err, void *fv) { (void)nodeId; (void)name; (void)mime; (void)sz; (void)b64; (void)err; (void)fv; }
__attribute__((weak)) void   carafe_on_sse_chunk(int32_t subId, const char *chunk, void *fv) { (void)subId; (void)chunk; (void)fv; }
extern void    carafe_scroll_wheel(double x, double y, double dx, double dy, void *fv);
__attribute__((weak)) void   carafe_scroll_wheel_end(void *fv) { (void)fv; }
__attribute__((weak)) void   carafe_scroll_wheel_phase(double x, double y, double dx, double dy, int32_t phase, int32_t momentumPhase, void *fv) {
    if (fabs(dx) >= 1e-6 || fabs(dy) >= 1e-6) carafe_scroll_wheel(x, y, dx, dy, fv);
    if (phase == 5 || phase == 6 || momentumPhase == 5 || momentumPhase == 6) carafe_scroll_wheel_end(fv);
}
extern void    carafe_key_down(const char *key, uint8_t shift, uint8_t cmd, void *fv);
extern void    carafe_text_input(const char *txt, void *fv);
extern void    carafe_ime_preedit(const char *pre, void *fv);
extern void    carafe_ime_commit(const char *txt, void *fv);
__attribute__((weak)) int32_t     carafe_ime_info(int32_t field, void *fv) { (void)field; (void)fv; return -999999; }
__attribute__((weak)) const char *carafe_ime_text(void *fv) { (void)fv; return ""; }
__attribute__((weak)) void        carafe_ime_set_selection(int32_t anchorU16, int32_t cursorU16, void *fv) { (void)anchorU16; (void)cursorU16; (void)fv; }
__attribute__((weak)) double      carafe_ime_caret_rect(int32_t u16Pos, int32_t field, void *fv) { (void)u16Pos; (void)field; (void)fv; return -1.0; }
__attribute__((weak)) int32_t     carafe_ime_pos_at_point(double x, double y, void *fv) { (void)x; (void)y; (void)fv; return -1; }
__attribute__((weak)) int32_t     carafe_ime_move_vertical(int32_t u16Pos, int32_t lines, void *fv) { (void)u16Pos; (void)lines; (void)fv; return -1; }
extern void    carafe_blur(void *fv);
extern void    carafe_on_http_response(int32_t reqId, int32_t status, const char *body, void *fv);
extern void    carafe_on_sse_event(int32_t subId, const char *evType, const char *payload, void *fv);
extern void    carafe_on_sse_error(int32_t subId, const char *err, void *fv);
extern void    carafe_on_timer(int32_t timerId, void *fv);
extern void    carafe_on_clipboard(const char *txt, void *fv);
extern void    carafe_on_image_loaded(const char *url, double w, double h, void *fv);

// Platform-specific hooks implemented by carafe_macos.m / carafe_ios.m
static void carafe_platform_schedule_redraw(void);
static int32_t carafe_platform_present_scroll(
    float clipX, float clipY, float clipW, float clipH,
    float deltaY, float thumbY, int32_t inOverlay
);
static int32_t carafe_platform_present_elastic_scroll(
    float clipX, float clipY, float clipW, float clipH,
    float deltaY, float thumbY, int32_t inOverlay,
    const float *bands, int32_t bandCount, float tailDy
);
int32_t carafe_host_reduced_motion(void);
int32_t carafe_host_dark_mode(void);
int32_t carafe_host_native_input_edit_menu(void);
int32_t carafe_host_modifiers(void);
const char *carafe_host_system_locale(void) {
    static char buf[64];
    @autoreleasepool { NSString *l = NSLocale.preferredLanguages.firstObject ?: NSLocale.currentLocale.localeIdentifier ?: @""; strlcpy(buf, l.UTF8String ?: "", sizeof(buf)); }
    return buf;
}

// Adaptive ProMotion frame rate pacing: full 120Hz for interaction/motion, paced down for ambient loops.
static inline void carafe_update_display_link_rate(CADisplayLink *link, float *lastPacedHz) {
    if (!link) return;
    double stepMs = carafe_anim_step_ms(NULL);
    float wantHz = (stepMs >= 25.0) ? fmaxf(10.0f, fminf(60.0f, (float)(1000.0 / stepMs))) : 0.0f;
    if (fabsf(wantHz - *lastPacedHz) > 0.5f) {
        *lastPacedHz = wantHz;
        link.preferredFrameRateRange = (wantHz > 0.0f)
            ? CAFrameRateRangeMake(wantHz, wantHz, wantHz)
            : CAFrameRateRangeMake(80.0f, 120.0f, 120.0f);
    }
}

static CGColorSpaceRef carafe_srgb_colorspace(void) {
    static CGColorSpaceRef cs = NULL; if (!cs) cs = CGColorSpaceCreateWithName(kCGColorSpaceSRGB); return cs;
}

static CGContextRef carafe_create_scratch_bgra_ctx(
    int padW, int padH,
    uint8_t **scratchPtr, size_t *scratchCap,
    uint8_t **outBuf, size_t *outBytesPerRow, BOOL *outUsedTemp
) {
    size_t bytesPerRow = (size_t)padW * 4u;
    size_t needBytes = (size_t)padH * bytesPerRow;
    uint8_t *buf = NULL;
    BOOL usedTemp = NO;
    if (needBytes <= 4u * 1024u * 1024u) {
        if (needBytes > *scratchCap) {
            size_t nextCap = needBytes < 65536u ? 65536u : needBytes;
            uint8_t *nb = (uint8_t *)realloc(*scratchPtr, nextCap);
            if (nb) { *scratchPtr = nb; *scratchCap = nextCap; }
        }
        if (*scratchPtr && *scratchCap >= needBytes) { buf = *scratchPtr; memset(buf, 0, needBytes); }
    }
    if (!buf) { buf = (uint8_t *)calloc((size_t)padH, bytesPerRow); usedTemp = YES; }
    *outBuf = buf;
    *outBytesPerRow = bytesPerRow;
    *outUsedTemp = usedTemp;
    return CGBitmapContextCreate(buf, (size_t)padW, (size_t)padH, 8, bytesPerRow, carafe_srgb_colorspace(),
                                 kCGImageAlphaPremultipliedFirst | kCGBitmapByteOrder32Little);
}

// ============================================================================
// CoreText Font Cache & Exact Shaping Measurement (`carafe_host_measure_text`)
// ============================================================================

typedef struct {
    char    familyName[512];
    float   scale;
    int32_t weightOffset;
    int32_t boldWeight;
} CarafeFontSlotCfg;

static CarafeFontSlotCfg g_font_slots[8] = {
    { "", 1.0f, 0, 0 },
    { "", 1.0f, 0, 0 },
    { "", 1.0f, 0, 0 },
    { "", 1.0f, 0, 0 },
    { "", 1.0f, 0, 0 },
    { "", 1.0f, 0, 0 },
    { "", 1.0f, 0, 0 },
    { "", 1.0f, 0, 0 },
};
static NSMutableDictionary<NSNumber *, id> *g_ctfont_cache = nil;

static inline int32_t carafe_font_slot(int32_t fid) {
    return (fid & 3) | ((fid & 16) >> 2);
}

static inline BOOL carafe_slot_is_default(const CarafeFontSlotCfg *s) {
    return s->familyName[0] == '\0' && s->scale == 1.0f && s->weightOffset == 0 && s->boldWeight == 0;
}

static CarafeFontSlotCfg carafe_effective_font_slot(int32_t slotIdx) {
    CarafeFontSlotCfg s = g_font_slots[slotIdx & 7];
    if (s.familyName[0] != '\0') return s;
    const CarafeFontSlotCfg *fallback = NULL;
    if (slotIdx == 6) {
        if (g_font_slots[4].familyName[0] != '\0') fallback = &g_font_slots[4];
        else if (g_font_slots[2].familyName[0] != '\0') fallback = &g_font_slots[2];
        else if (g_font_slots[0].familyName[0] != '\0') fallback = &g_font_slots[0];
    } else if (slotIdx == 4 || slotIdx == 2) {
        if (g_font_slots[0].familyName[0] != '\0') fallback = &g_font_slots[0];
    } else if (slotIdx == 7) {
        if (g_font_slots[3].familyName[0] != '\0') fallback = &g_font_slots[3];
    }
    if (fallback) {
        if (carafe_slot_is_default(&s)) return *fallback;
        CarafeFontSlotCfg merged = *fallback;
        merged.scale = s.scale;
        merged.weightOffset = s.weightOffset;
        merged.boldWeight = s.boldWeight;
        return merged;
    }
    return s;
}

static inline double carafe_ct_weight_trait(int32_t w) {
    if (w <= 200) return -0.60;
    if (w <= 300) return -0.40;
    if (w <= 450) return 0.0;
    if (w <= 550) return 0.23;
    if (w <= 650) return 0.30;
    if (w <= 750) return 0.40;
    return 0.56;
}

static inline BOOL carafe_is_pure_generic_css_family(NSString *s) {
    NSString *lo = s.lowercaseString;
    return [lo isEqualToString:@"sans-serif"] || [lo isEqualToString:@"serif"]
        || [lo isEqualToString:@"monospace"] || [lo isEqualToString:@"cursive"]
        || [lo isEqualToString:@"fantasy"];
}

static CTFontDescriptorRef carafe_resolve_system_ui_descriptor(NSString *cand, float effSize, int32_t effW, BOOL wantItalic) {
    NSString *lo = cand.lowercaseString;
    int kind = 0; // 1=sans, 2=serif, 3=mono, 4=rounded
    if ([lo isEqualToString:@"ui-serif"]) kind = 2;
    else if ([lo isEqualToString:@"ui-monospace"]) kind = 3;
    else if ([lo isEqualToString:@"ui-rounded"]) kind = 4;
    else if ([lo isEqualToString:@"ui-sans-serif"] || [lo isEqualToString:@"system-ui"]
          || [lo isEqualToString:@"-apple-system"] || [lo isEqualToString:@"blinkmacsystemfont"]) kind = 1;
    else return NULL;

#if CARAFE_IOS
    UIFontWeight w = effW >= 700 ? UIFontWeightBold : effW >= 600 ? UIFontWeightSemibold : effW >= 500 ? UIFontWeightMedium : UIFontWeightRegular;
    UIFont *base = (kind == 3)
        ? [UIFont monospacedSystemFontOfSize:(CGFloat)effSize weight:w]
        : [UIFont systemFontOfSize:(CGFloat)effSize weight:w];
    UIFontDescriptor *d = base.fontDescriptor;
    if (kind == 2 && d) {
        UIFontDescriptor *sd = [d fontDescriptorWithDesign:UIFontDescriptorSystemDesignSerif];
        if (sd) d = sd;
    } else if (kind == 4 && d) {
        UIFontDescriptor *rd = [d fontDescriptorWithDesign:UIFontDescriptorSystemDesignRounded];
        if (rd) d = rd;
    }
    if (wantItalic && d) {
        UIFontDescriptor *idsc = [d fontDescriptorWithSymbolicTraits:(d.symbolicTraits | UIFontDescriptorTraitItalic)];
        if (idsc) d = idsc;
    }
    return d ? (CTFontDescriptorRef)CFRetain((__bridge CTFontDescriptorRef)d) : NULL;
#else
    NSFontWeight w = effW >= 700 ? NSFontWeightBold : effW >= 600 ? NSFontWeightSemibold : effW >= 500 ? NSFontWeightMedium : NSFontWeightRegular;
    NSFont *base = (kind == 3)
        ? [NSFont monospacedSystemFontOfSize:(CGFloat)effSize weight:w]
        : [NSFont systemFontOfSize:(CGFloat)effSize weight:w];
    NSFontDescriptor *d = base.fontDescriptor;
    if (kind == 2 && d) {
        NSFontDescriptor *sd = [d fontDescriptorWithDesign:NSFontDescriptorSystemDesignSerif];
        if (sd) d = sd;
    } else if (kind == 4 && d) {
        NSFontDescriptor *rd = [d fontDescriptorWithDesign:NSFontDescriptorSystemDesignRounded];
        if (rd) d = rd;
    }
    if (wantItalic && d) {
        NSFontDescriptor *idsc = [d fontDescriptorWithSymbolicTraits:(d.symbolicTraits | NSFontDescriptorTraitItalic)];
        if (idsc) d = idsc;
    }
    return d ? (CTFontDescriptorRef)CFRetain((__bridge CTFontDescriptorRef)d) : NULL;
#endif
}

static CTFontRef carafe_resolve_custom_ctfont(const char *familyCsv, float effSize, int32_t effW, BOOL wantItalic, BOOL isTab) {
    if (!familyCsv || familyCsv[0] == '\0') return NULL;
    NSString *csv = [NSString stringWithUTF8String:familyCsv];
    if (!csv || csv.length == 0) return NULL;
    NSCharacterSet *trimSet = [NSCharacterSet characterSetWithCharactersInString:@" \t\r\n\"'"];
    double targetWeight = carafe_ct_weight_trait(effW);
    NSSet *famMand = [NSSet setWithObject:(id)kCTFontFamilyNameAttribute];
    NSSet *psMand = [NSSet setWithObject:(id)kCTFontNameAttribute];

    CTFontDescriptorRef primaryDesc = NULL;
    NSMutableArray *cascadeDescs = nil;
    NSMutableSet<NSString *> *seenPs = nil;

    for (NSString *rawPart in [csv componentsSeparatedByString:@","]) {
        NSString *cand = [rawPart stringByTrimmingCharactersInSet:trimSet];
        if (cand.length == 0 || carafe_is_pure_generic_css_family(cand)) continue;

        CTFontDescriptorRef bestDesc = carafe_resolve_system_ui_descriptor(cand, effSize, effW, wantItalic);

        if (!bestDesc) {
            CTFontDescriptorRef query = CTFontDescriptorCreateWithAttributes((__bridge CFDictionaryRef)@{
                (id)kCTFontFamilyNameAttribute: cand,
            });
            if (query) {
                CFArrayRef matches = CTFontDescriptorCreateMatchingFontDescriptors(query, (__bridge CFSetRef)famMand);
                CFRelease(query);
                if (matches) {
                    CFIndex cnt = CFArrayGetCount(matches);
                    double bestScore = 1e9;
                    for (CFIndex i = 0; i < cnt; i++) {
                        CTFontDescriptorRef md = (CTFontDescriptorRef)CFArrayGetValueAtIndex(matches, i);
                        // Skip non-local MobileAsset downloadable stubs so headless/offline hosts never stall on fontd.
                        NSURL *fontUrl = CFBridgingRelease(CTFontDescriptorCopyAttribute(md, kCTFontURLAttribute));
                        if (!fontUrl) continue;
                        NSDictionary *traits = CFBridgingRelease(CTFontDescriptorCopyAttribute(md, kCTFontTraitsAttribute));
                        double wt = [traits[(id)kCTFontWeightTrait] doubleValue];
                        uint32_t sym = (uint32_t)[traits[(id)kCTFontSymbolicTrait] unsignedIntValue];
                        BOOL isIt = (sym & kCTFontTraitItalic) != 0;
                        double score = fabs(wt - targetWeight) + ((isIt == wantItalic) ? 0.0 : 4.0);
                        if (score < bestScore) {
                            bestScore = score;
                            if (bestDesc) CFRelease(bestDesc);
                            bestDesc = (CTFontDescriptorRef)CFRetain(md);
                        }
                    }
                    CFRelease(matches);
                }
            }
        }

        if (!bestDesc) {
            CTFontDescriptorRef psQuery = CTFontDescriptorCreateWithAttributes((__bridge CFDictionaryRef)@{
                (id)kCTFontNameAttribute: cand,
            });
            if (psQuery) {
                CTFontDescriptorRef md = CTFontDescriptorCreateMatchingFontDescriptor(psQuery, (__bridge CFSetRef)psMand);
                CFRelease(psQuery);
                if (md) {
                    // Also skip non-local MobileAsset stubs on PostScript-name matches so headless hosts never stall on fontd.
                    NSURL *fontUrl = CFBridgingRelease(CTFontDescriptorCopyAttribute(md, kCTFontURLAttribute));
                    if (fontUrl) bestDesc = md;
                    else CFRelease(md);
                }
            }
        }

        if (bestDesc) {
            NSString *psName = CFBridgingRelease(CTFontDescriptorCopyAttribute(bestDesc, kCTFontNameAttribute));
            if (psName.length > 0) {
                if (!seenPs) seenPs = [NSMutableSet set];
                if ([seenPs containsObject:psName]) {
                    CFRelease(bestDesc);
                    continue;
                }
                [seenPs addObject:psName];
            }
            if (!primaryDesc) {
                primaryDesc = bestDesc;
            } else {
                if (!cascadeDescs) cascadeDescs = [NSMutableArray array];
                [cascadeDescs addObject:CFBridgingRelease(bestDesc)];
            }
        }
    }

    if (!primaryDesc) return NULL;

    CTFontDescriptorRef finalDesc = primaryDesc;
    if (isTab || cascadeDescs.count > 0) {
        NSMutableDictionary *extra = [NSMutableDictionary dictionary];
        if (isTab) {
            extra[(id)kCTFontFeatureSettingsAttribute] = @[@{
                (id)kCTFontFeatureTypeIdentifierKey: @(kNumberSpacingType),
                (id)kCTFontFeatureSelectorIdentifierKey: @(kMonospacedNumbersSelector),
            }];
        }
        if (cascadeDescs.count > 0) {
            extra[(id)kCTFontCascadeListAttribute] = cascadeDescs;
        }
        CTFontDescriptorRef modDesc = CTFontDescriptorCreateCopyWithAttributes(primaryDesc, (__bridge CFDictionaryRef)extra);
        if (modDesc) {
            CFRelease(primaryDesc);
            finalDesc = modDesc;
        }
    }
    CTFontRef ct = CTFontCreateWithFontDescriptor(finalDesc, (CGFloat)effSize, NULL);
    CFRelease(finalDesc);
    return ct;
}

static CTFontRef carafe_ctfont(int32_t familyId, float sizePx, int32_t weight) {
    if (!g_ctfont_cache) g_ctfont_cache = [[NSMutableDictionary alloc] init];
    uint64_t key = (((uint64_t)(familyId & 0x17)) << 44) | (((uint64_t)(weight & 0xFFF)) << 32) | (uint64_t)(uint32_t)llroundf(sizePx * 4.0f);
    NSNumber *keyObj = @(key); id cached = g_ctfont_cache[keyObj];
    if (cached) return (__bridge CTFontRef)cached;
    int32_t slotIdx = carafe_font_slot(familyId);
    BOOL isMono = (slotIdx == 1);
    BOOL isItalic = (slotIdx == 2 || slotIdx == 6);
    BOOL isTab = ((familyId & 4) != 0 && !isMono);
    CarafeFontSlotCfg slot = carafe_effective_font_slot(slotIdx);
    float effSize = sizePx * (slot.scale > 0.0f ? slot.scale : 1.0f);
    int32_t effW = (weight >= 600 && slot.boldWeight > 0) ? slot.boldWeight : (weight + slot.weightOffset);
    if (effW < 100) effW = 100;
    if (effW > 900) effW = 900;

    if (slot.familyName[0] != '\0') {
        CTFontRef custom = carafe_resolve_custom_ctfont(slot.familyName, effSize, effW, isItalic, isTab);
        if (custom) {
            id obj = CFBridgingRelease(custom);
            if (g_ctfont_cache.count < 256) g_ctfont_cache[keyObj] = obj;
            return (__bridge CTFontRef)obj;
        }
    }
#if CARAFE_IOS
    UIFontWeight w = effW >= 700 ? UIFontWeightBold : effW >= 600 ? UIFontWeightSemibold : effW >= 500 ? UIFontWeightMedium : UIFontWeightRegular;
    UIFont *f = isMono
        ? [UIFont monospacedSystemFontOfSize:(CGFloat)effSize weight:w]
        : (isTab ? [UIFont monospacedDigitSystemFontOfSize:(CGFloat)effSize weight:w]
                 : [UIFont systemFontOfSize:(CGFloat)effSize weight:w]);
    if (isItalic && f) {
        UIFontDescriptor *d = [f.fontDescriptor fontDescriptorWithSymbolicTraits:(f.fontDescriptor.symbolicTraits | UIFontDescriptorTraitItalic)];
        if (isTab && d) {
            d = [d fontDescriptorByAddingAttributes:@{
                UIFontDescriptorFeatureSettingsAttribute: @[@{
                    UIFontFeatureTypeIdentifierKey: @(kNumberSpacingType),
                    UIFontFeatureSelectorIdentifierKey: @(kMonospacedNumbersSelector),
                }],
            }];
        }
        if (d) { UIFont *it = [UIFont fontWithDescriptor:d size:(CGFloat)effSize]; if (it) f = it; }
    }
#else
    NSFontWeight w = effW >= 700 ? NSFontWeightBold : effW >= 600 ? NSFontWeightSemibold : effW >= 500 ? NSFontWeightMedium : NSFontWeightRegular;
    NSFont *f = isMono
        ? [NSFont monospacedSystemFontOfSize:(CGFloat)effSize weight:w]
        : (isTab ? [NSFont monospacedDigitSystemFontOfSize:(CGFloat)effSize weight:w]
                 : [NSFont systemFontOfSize:(CGFloat)effSize weight:w]);
    if (isItalic && f) {
        NSFontDescriptor *d = [f.fontDescriptor fontDescriptorWithSymbolicTraits:(f.fontDescriptor.symbolicTraits | NSFontDescriptorTraitItalic)];
        if (isTab && d) {
            d = [d fontDescriptorByAddingAttributes:@{
                NSFontFeatureSettingsAttribute: @[@{
                    NSFontFeatureTypeIdentifierKey: @(kNumberSpacingType),
                    NSFontFeatureSelectorIdentifierKey: @(kMonospacedNumbersSelector),
                }],
            }];
        }
        if (d) { NSFont *it = [NSFont fontWithDescriptor:d size:(CGFloat)effSize]; if (it) f = it; }
    }
#endif
    if (f && g_ctfont_cache.count < 256) g_ctfont_cache[keyObj] = f;
    return (__bridge CTFontRef)f;
}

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

static CarafeMtSlot g_mt_a[CARAFE_MT_SLOTS];
static CarafeMtSlot g_mt_b[CARAFE_MT_SLOTS];
static CarafeMtSlot *g_mt_hot = g_mt_a;
static CarafeMtSlot *g_mt_warm = g_mt_b;
static int32_t g_mt_hot_n = 0;

static inline uint64_t carafe_mt_hash(uint32_t styleKey, const char *s, size_t len) {
    uint64_t h = 14695981039346656037ULL ^ (uint64_t)styleKey;
    h *= 1099511628211ULL;
    for (size_t i = 0; i < len; i++) {
        h ^= (uint8_t)s[i];
        h *= 1099511628211ULL;
    }
    return h ? h : 1ULL;
}

static inline int carafe_mt_lookup(CarafeMtSlot *tbl, uint64_t h, uint32_t sk, const char *s, size_t len, float *outW) {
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

static inline void carafe_mt_insert(uint64_t h, uint32_t sk, const char *s, size_t len, float w) {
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
            sl->hash = h; sl->styleKey = sk; sl->len = (uint16_t)len; sl->used = 1; sl->width = w;
            memcpy(sl->buf, s, len);
            return;
        }
    }
}

typedef struct {
    BOOL used;
    int32_t key;
    BOOL nativeAutospace;
    BOOL nativeChws;
    BOOL nativeAsciiStopClose;
    BOOL closeFull;
    BOOL openFull;
    uint8_t quoteMask; // bit 0=U+201C, bit 1=U+2018, bit 2=U+201D, bit 3=U+2019
    BOOL stopFull[5];
    BOOL stopLeft[5];
    float emRatio;
} CarafeCtCjkCaps;

static CarafeCtCjkCaps g_ct_cjk_caps[64];

static inline BOOL carafe_is_autospace_wide(uint32_t c) {
    return (c >= 0x3400u && c <= 0x4DBFu) || (c >= 0x4E00u && c <= 0x9FFFu) || (c >= 0xF900u && c <= 0xFAFFu)
        || (c >= 0x20000u && c <= 0x323AFu) || (c >= 0x3041u && c <= 0x3096u) || (c >= 0x30A1u && c <= 0x30FAu) || c == 0x30FCu;
}
static inline BOOL carafe_is_autospace_narrow(uint32_t c) {
    return (c >= 48u && c <= 57u) || (c >= 65u && c <= 90u) || (c >= 97u && c <= 122u);
}
static inline BOOL carafe_is_autospace_pair(uint32_t a, uint32_t b) {
    return (carafe_is_autospace_wide(a) && carafe_is_autospace_narrow(b))
        || (carafe_is_autospace_narrow(a) && carafe_is_autospace_wide(b));
}
static inline int carafe_cjk_punct_class(uint32_t c) {
    if (c == 0xFF09u || c == 0x300Du || c == 0x300Fu || c == 0x3011u || c == 0x300Bu || c == 0x3009u
        || c == 0x3015u || c == 0x3017u || c == 0xFF3Du || c == 0xFF5Du || c == 0x201Du || c == 0x2019u) return 1;
    if (c == 0xFF08u || c == 0x300Cu || c == 0x300Eu || c == 0x3010u || c == 0x300Au || c == 0x3008u
        || c == 0x3014u || c == 0x3016u || c == 0xFF3Bu || c == 0xFF5Bu || c == 0x201Cu || c == 0x2018u) return 2;
    if (c == 0xFF0Cu || c == 0x3002u || c == 0x3001u || c == 0xFF1Au || c == 0xFF1Bu) return 3;
    return 0;
}
static inline int carafe_cjk_stop_idx(uint32_t c) {
    return c == 0xFF0Cu ? 0 : c == 0x3002u ? 1 : c == 0x3001u ? 2 : c == 0xFF1Au ? 3 : c == 0xFF1Bu ? 4 : -1;
}
static inline BOOL carafe_is_ascii_stop(uint32_t c) {
    return c == 0x2Cu || c == 0x2Eu || c == 0x3Au || c == 0x3Bu || c == 0x21u || c == 0x3Fu;
}
static inline BOOL carafe_ct_punct_is_full(CarafeCtCjkCaps caps, uint32_t c, int cls) {
    if (c == 0x201Cu) return (caps.quoteMask & 1u) != 0;
    if (c == 0x2018u) return (caps.quoteMask & 2u) != 0;
    if (c == 0x201Du) return (caps.quoteMask & 4u) != 0;
    if (c == 0x2019u) return (caps.quoteMask & 8u) != 0;
    if (cls == 1) return caps.closeFull;
    if (cls == 2) return caps.openFull;
    if (cls == 3) {
        int idx = carafe_cjk_stop_idx(c);
        return idx >= 0 && caps.stopFull[idx];
    }
    return NO;
}
static double carafe_raw_ct_width(CTFontRef font, NSString *s) {
    NSDictionary *attrs = @{ (id)kCTFontAttributeName: (__bridge id)font };
    NSAttributedString *as = [[NSAttributedString alloc] initWithString:s attributes:attrs];
    CTLineRef ln = CTLineCreateWithAttributedString((__bridge CFAttributedStringRef)as);
    if (!ln) return 0.0;
    double w = CTLineGetTypographicBounds(ln, NULL, NULL, NULL);
    CFRelease(ln);
    return w;
}
static double carafe_ct_glyph_ink(CTFontRef font, NSString *s, double *outLeft, double *outRight, BOOL *outHasInk) {
    if (outLeft) *outLeft = 0.0;
    if (outRight) *outRight = 0.0;
    if (outHasInk) *outHasInk = NO;
    NSDictionary *attrs = @{ (id)kCTFontAttributeName: (__bridge id)font };
    NSAttributedString *as = [[NSAttributedString alloc] initWithString:s attributes:attrs];
    CTLineRef ln = CTLineCreateWithAttributedString((__bridge CFAttributedStringRef)as);
    if (!ln) return 0.0;
    double w = CTLineGetTypographicBounds(ln, NULL, NULL, NULL);
    CFArrayRef runs = CTLineGetGlyphRuns(ln);
    if (runs && CFArrayGetCount(runs) == 1) {
        CTRunRef run = (CTRunRef)CFArrayGetValueAtIndex(runs, 0);
        if (CTRunGetGlyphCount(run) == 1) {
            CGGlyph g = 0;
            CTRunGetGlyphs(run, CFRangeMake(0, 1), &g);
            CFDictionaryRef ra = CTRunGetAttributes(run);
            CTFontRef rf = ra ? (CTFontRef)CFDictionaryGetValue(ra, kCTFontAttributeName) : font;
            if (!rf) rf = font;
            CGRect bb = CGRectZero;
            CTFontGetBoundingRectsForGlyphs(rf, kCTFontOrientationDefault, &g, &bb, 1);
            if (bb.size.width > 0.0) {
                if (outLeft) *outLeft = bb.origin.x;
                if (outRight) *outRight = bb.origin.x + bb.size.width;
                if (outHasInk) *outHasInk = YES;
            }
        }
    }
    CFRelease(ln);
    return w;
}
static CarafeCtCjkCaps carafe_ct_caps_for(int32_t fidMasked, int32_t wNorm) {
    int32_t key = ((fidMasked & 31) << 11) | (wNorm & 1023);
    for (int i = 0; i < 64; i++) {
        if (g_ct_cjk_caps[i].used && g_ct_cjk_caps[i].key == key) return g_ct_cjk_caps[i];
    }
    const float probeSz = 16.0f;
    CTFontRef pf = carafe_ctfont(fidMasked, probeSz, wNorm);
    CarafeCtCjkCaps c; memset(&c, 0, sizeof(c));
    c.used = YES; c.key = key; c.emRatio = 1.0f;
    if (pf) {
        double wHan = carafe_raw_ct_width(pf, @"国");
        if (wHan <= 0.0) wHan = probeSz;
        double wLat = carafe_raw_ct_width(pf, @"a");
        double wPair = carafe_raw_ct_width(pf, @"国a");
        c.nativeAutospace = (wPair - wHan - wLat) > (probeSz * 0.0625);
        double wClose = carafe_raw_ct_width(pf, @"）");
        double wOpen = carafe_raw_ct_width(pf, @"（");
        double wComma = carafe_raw_ct_width(pf, @"，");
        c.nativeChws = carafe_raw_ct_width(pf, @"），") < (wClose + wComma - wHan * 0.25);
        double wAsciiComma = carafe_raw_ct_width(pf, @",");
        c.nativeAsciiStopClose = carafe_raw_ct_width(pf, @"）,") < (wClose + wAsciiComma - wHan * 0.25);
        c.closeFull = wClose >= wHan * 0.85;
        c.openFull = wOpen >= wHan * 0.85;
        c.emRatio = (float)(wHan / probeSz);
        NSString *stops[5] = { @"，", @"。", @"、", @"：", @"；" };
        for (int k = 0; k < 5; k++) {
            double inkL = 0.0, inkR = 0.0; BOOL hasInk = NO;
            double adv = carafe_ct_glyph_ink(pf, stops[k], &inkL, &inkR, &hasInk);
            c.stopFull[k] = adv >= wHan * 0.85;
            c.stopLeft[k] = c.stopFull[k] && (!hasInk || inkR <= wHan * 0.45);
        }
        NSString *quotes[4] = { @"“", @"‘", @"”", @"’" };
        uint8_t qMask = 0;
        for (int k = 0; k < 4; k++) {
            double inkL = 0.0, inkR = 0.0; BOOL hasInk = NO;
            double adv = carafe_ct_glyph_ink(pf, quotes[k], &inkL, &inkR, &hasInk);
            if (adv >= wHan * 0.85) {
                BOOL halfAligned = !hasInk || (k < 2 ? (inkL >= wHan * 0.45) : (inkR <= wHan * 0.55));
                if (halfAligned) qMask |= (uint8_t)(1u << k);
            }
        }
        c.quoteMask = qMask;
    }
    for (int i = 0; i < 64; i++) {
        if (!g_ct_cjk_caps[i].used) { g_ct_cjk_caps[i] = c; break; }
    }
    return c;
}
static CTLineRef carafe_create_ctline_tracked(NSString *ns, CTFontRef primaryFont, int32_t fid, float sz, int32_t wNorm, float letterSpacing) {
    NSUInteger n = ns.length;
    int32_t slotIdx = carafe_font_slot(fid);
    BOOL noAsp = (slotIdx == 1) || ((fid & 8) != 0);
    BOOL hasTracking = (fabsf(letterSpacing) > 0.0005f) && (n > 1);
    NSUInteger trackLen = 0;
    if (hasTracking) {
        unichar lastCu = [ns characterAtIndex:n - 1];
        trackLen = (lastCu >= 0xDC00u && lastCu <= 0xDFFFu && n >= 2) ? (n - 2) : (n - 1);
        if (trackLen == 0) hasTracking = NO;
    }
    BOOL hasCjk = NO;
    if (n > 1) {
        for (NSUInteger i = 0; i < n; i++) {
            if ([ns characterAtIndex:i] >= 0x2018u) { hasCjk = YES; break; }
        }
    }
    if (!hasCjk) {
        NSDictionary *attrs = @{ (id)kCTFontAttributeName: (__bridge id)primaryFont };
        if (!hasTracking) {
            NSAttributedString *as = [[NSAttributedString alloc] initWithString:ns attributes:attrs];
            return CTLineCreateWithAttributedString((__bridge CFAttributedStringRef)as);
        }
        NSMutableAttributedString *mas = [[NSMutableAttributedString alloc] initWithString:ns attributes:attrs];
        [mas addAttribute:(id)kCTKernAttributeName value:@((double)letterSpacing) range:NSMakeRange(0, trackLen)];
        return CTLineCreateWithAttributedString((__bridge CFAttributedStringRef)mas);
    }
    CarafeCtCjkCaps caps = carafe_ct_caps_for(fid & 0x17, wNorm);
    if ((!noAsp && caps.nativeAutospace && caps.nativeChws && caps.nativeAsciiStopClose)
        || (noAsp && !caps.nativeAutospace)) {
        NSDictionary *attrs = @{ (id)kCTFontAttributeName: (__bridge id)primaryFont };
        if (!hasTracking) {
            NSAttributedString *as = [[NSAttributedString alloc] initWithString:ns attributes:attrs];
            return CTLineCreateWithAttributedString((__bridge CFAttributedStringRef)as);
        }
        NSMutableAttributedString *mas = [[NSMutableAttributedString alloc] initWithString:ns attributes:attrs];
        [mas addAttribute:(id)kCTKernAttributeName value:@((double)letterSpacing) range:NSMakeRange(0, trackLen)];
        return CTLineCreateWithAttributedString((__bridge CFAttributedStringRef)mas);
    }
    NSMutableAttributedString *mas = nil;
    if (hasTracking) {
        NSDictionary *attrs = @{ (id)kCTFontAttributeName: (__bridge id)primaryFont };
        mas = [[NSMutableAttributedString alloc] initWithString:ns attributes:attrs];
        [mas addAttribute:(id)kCTKernAttributeName value:@((double)letterSpacing) range:NSMakeRange(0, trackLen)];
    }
    double gap = (double)sz * 0.125;
    double half = (double)sz * (double)caps.emRatio * 0.5;
    uint32_t prevCp = 0;
    NSUInteger prevStart = 0, prevLen = 0;
    NSUInteger i = 0;
    while (i < n) {
        unichar cu = [ns characterAtIndex:i];
        uint32_t cp = cu;
        NSUInteger step = 1;
        if (cu >= 0xD800u && cu <= 0xDBFFu && i + 1 < n) {
            unichar lo = [ns characterAtIndex:i + 1];
            if (lo >= 0xDC00u && lo <= 0xDFFFu) {
                cp = 0x10000u + (((uint32_t)(cu - 0xD800u)) << 10) + (uint32_t)(lo - 0xDC00u);
                step = 2;
            }
        }
        if (prevCp != 0) {
            double kern = 0.0;
            if (noAsp) {
                if (caps.nativeAutospace && carafe_is_autospace_pair(prevCp, cp)) kern = -gap;
            } else {
                if (!caps.nativeAutospace && carafe_is_autospace_pair(prevCp, cp)) {
                    kern = gap;
                } else {
                    int ma = carafe_cjk_punct_class(prevCp);
                    if (ma == 1 && carafe_is_ascii_stop(cp)) {
                        if (!caps.nativeAsciiStopClose && carafe_ct_punct_is_full(caps, prevCp, 1)) kern = -half;
                    } else if (!caps.nativeChws && ma != 0) {
                        int mb = carafe_cjk_punct_class(cp);
                        if (ma == 2 && mb == 2) {
                            if (carafe_ct_punct_is_full(caps, prevCp, 2) && carafe_ct_punct_is_full(caps, cp, 2)) kern = -half;
                        } else if (mb != 0) {
                            BOOL openAfter = (ma == 1)
                                ? carafe_ct_punct_is_full(caps, prevCp, 1)
                                : (ma == 3 && caps.stopLeft[carafe_cjk_stop_idx(prevCp)]);
                            BOOL nextFull = carafe_ct_punct_is_full(caps, cp, mb);
                            if (openAfter && nextFull) kern = -half;
                        }
                    }
                }
            }
            if (kern != 0.0) {
                if (!mas) {
                    NSDictionary *attrs = @{ (id)kCTFontAttributeName: (__bridge id)primaryFont };
                    mas = [[NSMutableAttributedString alloc] initWithString:ns attributes:attrs];
                }
                double effKern = hasTracking ? ((double)letterSpacing + kern) : kern;
                [mas addAttribute:(id)kCTKernAttributeName value:@(effKern) range:NSMakeRange(prevStart, prevLen)];
            }
        }
        prevCp = cp; prevStart = i; prevLen = step;
        i += step;
    }
    if (mas) return CTLineCreateWithAttributedString((__bridge CFAttributedStringRef)mas);
    NSDictionary *attrs = @{ (id)kCTFontAttributeName: (__bridge id)primaryFont };
    NSAttributedString *as = [[NSAttributedString alloc] initWithString:ns attributes:attrs];
    return CTLineCreateWithAttributedString((__bridge CFAttributedStringRef)as);
}

static CTLineRef carafe_create_ctline(NSString *ns, CTFontRef primaryFont, int32_t fid, float sz, int32_t wNorm) {
    return carafe_create_ctline_tracked(ns, primaryFont, fid, sz, wNorm, 0.0f);
}

float carafe_host_measure_text(const char *text, int32_t fontFamilyId, float sizePx, int32_t weight) {
    if (!text || text[0] == '\0') return 0.0f;
    size_t len = strlen(text);
    int32_t wNorm = (weight >= 700) ? 700 : (weight >= 600) ? 600 : (weight >= 500) ? 500 : 400;
    uint32_t sk = ((uint32_t)(fontFamilyId & 31) << 21) | ((uint32_t)(wNorm & 1023) << 11) | ((uint32_t)lrintf(sizePx * 10.0f) & 2047u);
    uint64_t h = 0;
    if (len <= CARAFE_MT_MAXB) {
        h = carafe_mt_hash(sk, text, len);
        float cached = 0.0f;
        if (carafe_mt_lookup(g_mt_hot, h, sk, text, len, &cached)) return cached;
        if (carafe_mt_lookup(g_mt_warm, h, sk, text, len, &cached)) {
            carafe_mt_insert(h, sk, text, len, cached);
            return cached;
        }
    }
    @autoreleasepool {
        NSString *ns = [[NSString alloc] initWithBytes:text length:len encoding:NSUTF8StringEncoding];
        if (!ns || ns.length == 0) return 0.0f;
        CTFontRef font = carafe_ctfont(fontFamilyId, sizePx, weight);
        CTLineRef line = carafe_create_ctline(ns, font, fontFamilyId, sizePx, wNorm);
        if (!line) return 0.0f;
        double width = CTLineGetTypographicBounds(line, NULL, NULL, NULL);
        CFRelease(line);
        float fw = (float)width;
        if (len <= CARAFE_MT_MAXB) carafe_mt_insert(h, sk, text, len, fw);
        return fw;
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
static uint64_t g_frame_seq = 0;
static void carafe_metal_ingest_captured_frame(void);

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
    if (!g_strs) g_strs = [NSMutableArray arrayWithCapacity:128];
    [g_strs removeAllObjects];
    for (int32_t i = 0; i < str_count; i++) {
        const void *sp = src_strs[i]; NSString *ns = @"";
        if (sp) { int64_t slen = 0; memcpy(&slen, sp, 8); if (slen > 0) ns = [[NSString alloc] initWithBytes:((const char *)sp + 8) length:(NSUInteger)slen encoding:NSUTF8StringEncoding] ?: @""; }
        [g_strs addObject:ns];
    }
    g_bg_color = (uint32_t)bg_color; g_frame_seq++;
    carafe_metal_ingest_captured_frame();
}

void carafe_host_request_redraw(void) { carafe_platform_schedule_redraw(); }

int32_t carafe_host_present_scroll(float clipX, float clipY, float clipW, float clipH, float deltaY, float thumbY, int32_t inOverlay) {
    return carafe_platform_present_scroll(clipX, clipY, clipW, clipH, deltaY, thumbY, inOverlay);
}

int32_t carafe_host_present_elastic_scroll(float clipX, float clipY, float clipW, float clipH, float deltaY, float thumbY, int32_t inOverlay, const void *bands_arr, int32_t bandCount, float tailDy) {
    if (bandCount < 0) return 0;
    if (bandCount > 64) bandCount = 64;
    const float *src = (bands_arr && bandCount > 0) ? (const float *)((const char *)bands_arr + 8) : NULL;
    return carafe_platform_present_elastic_scroll(clipX, clipY, clipW, clipH, deltaY, thumbY, inOverlay, src, bandCount, tailDy);
}

// ============================================================================
// Async HTTP (`NSURLSession`), Streaming SSE & Timers (`NSTimer`)
// ============================================================================

@interface CarafeSseStream : NSObject <NSURLSessionDataDelegate> {
    int32_t _subId;
    NSURLSession *_session;
    NSURLSessionDataTask *_task;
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
    if (_closed || data.length == 0) return;
    NSString *chunk = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
    if (!chunk || chunk.length == 0) return;
    carafe_on_sse_chunk(_subId, chunk.UTF8String ?: "", NULL);
    carafe_platform_schedule_redraw();
}

- (void)URLSession:(NSURLSession *)session task:(NSURLSessionTask *)task didCompleteWithError:(NSError *)error {
    (void)session; (void)task;
    if (_closed) return;
    if (error && error.code == NSURLErrorCancelled) return;
    NSString *msg = error ? error.localizedDescription : @"sse closed";
    carafe_on_sse_error(_subId, msg.UTF8String ?: "sse closed", NULL);
    carafe_platform_schedule_redraw();
}
@end

static NSMutableDictionary<NSNumber *, CarafeSseStream *> *g_sse_map = nil;
static NSMutableDictionary<NSNumber *, NSTimer *> *g_timer_map = nil;
static NSMutableDictionary<NSNumber *, NSURLSessionDataTask *> *g_http_tasks = nil;
static NSMutableSet<NSNumber *> *g_aborted_http_reqs = nil;
static NSMutableDictionary<NSNumber *, NSString *> *g_file_handle_paths = nil;
static int32_t g_next_file_handle_id = 1;

static void carafe_ensure_http_maps(void) {
    if (!g_http_tasks) g_http_tasks = [[NSMutableDictionary alloc] init];
    if (!g_aborted_http_reqs) g_aborted_http_reqs = [[NSMutableSet alloc] init];
}

#if !CARAFE_IOS
// The handle registry unlinks on close. Only give it a private snapshot,
// never the user's original file. Do not recursively copy directories.
static NSString *carafe_copy_for_pick(NSURL *url, int32_t limit, int32_t *size) {
    NSFileManager *fm = NSFileManager.defaultManager;
    NSDictionary *attrs = [fm attributesOfItemAtPath:url.path error:NULL];
    if (![attrs[NSFileType] isEqual:NSFileTypeRegular]) return nil;
    *size = (int32_t)MIN(attrs.fileSize, (unsigned long long)INT32_MAX);
    if (limit < 0 || attrs.fileSize > (unsigned long long)limit) return nil;
    NSString *tmp = [NSTemporaryDirectory() stringByAppendingPathComponent:NSUUID.UUID.UUIDString];
    if (![fm copyItemAtPath:url.path toPath:tmp error:NULL]) return nil;
    NSDictionary *copy = [fm attributesOfItemAtPath:tmp error:NULL];
    if (![copy[NSFileType] isEqual:NSFileTypeRegular] || copy.fileSize != attrs.fileSize) {
        [fm removeItemAtPath:tmp error:NULL];
        return nil;
    }
    return tmp;
}
#endif

static int32_t carafe_register_file_handle_path(NSString *path) {
    if (!path || path.length == 0) return 0;
    if (!g_file_handle_paths) g_file_handle_paths = [[NSMutableDictionary alloc] init];
    @synchronized(g_file_handle_paths) {
        int32_t hid = g_next_file_handle_id++;
        if (g_next_file_handle_id <= 0) g_next_file_handle_id = 1;
        g_file_handle_paths[@(hid)] = path;
        return hid;
    }
}

static void carafe_http_send_data(int32_t reqId, const char *method, const char *url, const char *headersJson, NSData *bodyData) {
    NSString *uStr = url ? [NSString stringWithUTF8String:url] : @"";
    NSURL *nsUrl = [NSURL URLWithString:uStr];
    if (!nsUrl) {
        dispatch_async(dispatch_get_main_queue(), ^{
            carafe_on_http_response(reqId, 0, "invalid url", NULL);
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
    if (bodyData && bodyData.length > 0 && ![req.HTTPMethod isEqualToString:@"GET"] && ![req.HTTPMethod isEqualToString:@"HEAD"]) {
        req.HTTPBody = bodyData;
    }
    carafe_ensure_http_maps();
    @synchronized(g_http_tasks) {
        if ([g_aborted_http_reqs containsObject:@(reqId)]) {
            [g_aborted_http_reqs removeObject:@(reqId)];
            return;
        }
    }
    NSURLSessionDataTask *task = [[NSURLSession sharedSession] dataTaskWithRequest:req
        completionHandler:^(NSData *data, NSURLResponse *resp, NSError *err) {
            BOOL wasAborted = NO;
            @synchronized(g_http_tasks) {
                [g_http_tasks removeObjectForKey:@(reqId)];
                if ([g_aborted_http_reqs containsObject:@(reqId)]) {
                    [g_aborted_http_reqs removeObject:@(reqId)];
                    wasAborted = YES;
                }
            }
            if (wasAborted || (err && err.code == NSURLErrorCancelled)) return;
            int32_t status = 0;
            if ([resp isKindOfClass:[NSHTTPURLResponse class]]) {
                status = (int32_t)[(NSHTTPURLResponse *)resp statusCode];
            }
            NSString *resStr = @"";
            if (err) resStr = err.localizedDescription ?: @"network error";
            else if (data) resStr = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding] ?: @"";
            dispatch_async(dispatch_get_main_queue(), ^{
                carafe_on_http_response(reqId, status, resStr.UTF8String ?: "", NULL);
                carafe_platform_schedule_redraw();
            });
        }];
    @synchronized(g_http_tasks) {
        if ([g_aborted_http_reqs containsObject:@(reqId)]) {
            [g_aborted_http_reqs removeObject:@(reqId)];
            return;
        }
        g_http_tasks[@(reqId)] = task;
    }
    [task resume];
}

void carafe_host_http_send(int32_t reqId, const char *method, const char *url, const char *headersJson, const char *body) {
    @autoreleasepool {
        NSData *d = (body && body[0] != '\0') ? [NSData dataWithBytes:body length:strlen(body)] : nil;
        carafe_http_send_data(reqId, method, url, headersJson, d);
    }
}

void carafe_host_http_send_bytes(int32_t reqId, const char *method, const char *url, const char *headersJson, const void *bodyArr, int32_t bodyLen) {
    @autoreleasepool {
        const uint8_t *raw = bodyArr ? (const uint8_t *)((const char *)bodyArr + 8) : NULL;
        NSData *d = (raw && bodyLen > 0) ? [NSData dataWithBytes:raw length:(NSUInteger)bodyLen] : [NSData data];
        carafe_http_send_data(reqId, method, url, headersJson, d);
    }
}

void carafe_host_http_send_file_slice(int32_t reqId, const char *method, const char *url, const char *headersJson, int32_t handleId, int32_t offset, int32_t len) {
    @autoreleasepool {
        NSString *path = nil;
        if (g_file_handle_paths) {
            @synchronized(g_file_handle_paths) {
                path = g_file_handle_paths[@(handleId)];
            }
        }
        if (!path || path.length == 0) {
            dispatch_async(dispatch_get_main_queue(), ^{
                carafe_on_http_response(reqId, 0, "invalid file handle", NULL);
                carafe_platform_schedule_redraw();
            });
            return;
        }
        NSString *mStr = method ? [NSString stringWithUTF8String:method] : @"PUT";
        NSString *uStr = url ? [NSString stringWithUTF8String:url] : @"";
        NSString *hStr = headersJson ? [NSString stringWithUTF8String:headersJson] : @"{}";
        dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
            @autoreleasepool {
                NSFileHandle *fh = [NSFileHandle fileHandleForReadingAtPath:path];
                if (!fh) {
                    dispatch_async(dispatch_get_main_queue(), ^{
                        carafe_on_http_response(reqId, 0, "failed to open file handle", NULL);
                        carafe_platform_schedule_redraw();
                    });
                    return;
                }
                unsigned long long offU = offset > 0 ? (unsigned long long)offset : 0ULL;
                NSUInteger lenU = len > 0 ? (NSUInteger)len : 0U;
                [fh seekToFileOffset:offU];
                NSData *slice = [fh readDataOfLength:lenU];
                [fh closeFile];
                carafe_http_send_data(reqId, mStr.UTF8String ?: "PUT", uStr.UTF8String ?: "", hStr.UTF8String ?: "{}", slice ?: [NSData data]);
            }
        });
    }
}

void carafe_host_http_abort(int32_t reqId) {
    @autoreleasepool {
        carafe_ensure_http_maps();
        NSURLSessionDataTask *task = nil;
        @synchronized(g_http_tasks) {
            [g_aborted_http_reqs addObject:@(reqId)];
            task = g_http_tasks[@(reqId)];
            [g_http_tasks removeObjectForKey:@(reqId)];
        }
        if (task) [task cancel];
    }
}

void carafe_host_file_close(int32_t handleId) {
    @autoreleasepool {
        if (!g_file_handle_paths) return;
        NSString *path = nil;
        @synchronized(g_file_handle_paths) {
            path = g_file_handle_paths[@(handleId)];
            [g_file_handle_paths removeObjectForKey:@(handleId)];
        }
        if (path && path.length > 0) {
            [[NSFileManager defaultManager] removeItemAtPath:path error:nil];
        }
    }
}

const char *carafe_host_file_path(int32_t handleId) {
    static char pathBuf[2048];
    pathBuf[0] = '\0';
    @autoreleasepool {
        if (g_file_handle_paths) {
            NSString *path = nil;
            @synchronized(g_file_handle_paths) {
                path = g_file_handle_paths[@(handleId)];
            }
            if (path && path.length > 0) {
                strlcpy(pathBuf, path.UTF8String ?: "", sizeof(pathBuf));
            }
        }
    }
    return pathBuf;
}

void carafe_host_sse_open(int32_t subId, const char *url) {
    @autoreleasepool {
        if (!g_sse_map) g_sse_map = [[NSMutableDictionary alloc] init];
        g_sse_map[@(subId)] = [[CarafeSseStream alloc] initWithSubId:subId url:(url ? [NSString stringWithUTF8String:url] : @"")];
    }
}

void carafe_host_sse_close(int32_t subId) {
    @autoreleasepool { CarafeSseStream *st = g_sse_map[@(subId)]; if (st) { [st close]; [g_sse_map removeObjectForKey:@(subId)]; } }
}

void carafe_host_timer_start(int32_t timerId, int32_t delayMs, int32_t repeat) {
    @autoreleasepool {
        if (!g_timer_map) g_timer_map = [[NSMutableDictionary alloc] init];
        NSTimeInterval sec = fmax(0.001, (double)delayMs / 1000.0); BOOL rep = repeat != 0;
        NSTimer *tm = [NSTimer scheduledTimerWithTimeInterval:sec repeats:rep block:^(NSTimer *t) {
            (void)t; if (!rep) [g_timer_map removeObjectForKey:@(timerId)];
            carafe_on_timer(timerId, NULL); carafe_platform_schedule_redraw();
        }];
        tm.tolerance = fmin(0.05, sec * 0.1);
        [[NSRunLoop mainRunLoop] addTimer:tm forMode:NSRunLoopCommonModes];
        g_timer_map[@(timerId)] = tm;
    }
}

void carafe_host_timer_stop(int32_t timerId) {
    @autoreleasepool { NSTimer *tm = g_timer_map[@(timerId)]; if (tm) { [tm invalidate]; [g_timer_map removeObjectForKey:@(timerId)]; } }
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
"    float  textGamma;\n"
"    float4 scrollClip;\n"
"    float2 scrollShift;\n"
"    float  bgLum;\n"
"    float  scrollChild;\n"
"    float4 layerXf;\n"
"    float4 layerClip;\n"
"    int    elasticCount;\n"
"    float  elasticTailDy;\n"
"    float2 _elasticPad;\n"
"    float4 elasticCuts[16];\n"
"    float4 elasticDys[16];\n"
"};\n"
"\n"
"struct UberInstance {\n"
"    float4 bounds;      // x, y, w, h\n"
"    float4 fill;        // mode 0: fill rgba; mode 1/2/3: uv (u0, v0, u1, v1)\n"
"    float4 borderColor; // mode 0: border rgba; mode 1/2: tint rgba; mode 3: (0,0,0,alpha)\n"
"    float4 borders;     // mode 0: top, right, bottom, left; mode 1/2: (tinted,0,0,0)\n"
"    float4 extra;       // radius, mode (-1=thumb, 0=quad, 1=atlas0, 2=atlas1, 3=image), 0, 0\n"
"    float4 clip;        // cx, cy, cw, ch\n"
"};\n"
"\n"
"struct UberOut {\n"
"    float4 pos [[position]];\n"
"    float2 uv;\n"
"    float2 localPos;\n"
"    float2 size [[flat]];\n"
"    float4 fill [[flat]];\n"
"    float4 borderColor [[flat]];\n"
"    float4 borders [[flat]];\n"
"    float  radius [[flat]];\n"
"    float  mode [[flat]];\n"
"};\n"
"\n"
"static float sdRoundedBox(float2 p, float2 halfSize, float r) {\n"
"    float minHalf = max(0.0f, min(halfSize.x, halfSize.y));\n"
"    float cr = clamp(r, 0.0f, minHalf);\n"
"    // G2 Apple-matched continuous corner (Scheme A1: piecewise cubic clothoid + 53deg circular arc).\n"
"    // Automatically attenuates by shoulder room so circles & full pills take the exact G1 circle fast path.\n"
"    float room = (cr > 0.001f) ? clamp((minHalf / cr - 1.0f) * 1.90342921f, 0.0f, 1.0f) : 0.0f;\n"
"    if (room < 0.02f) {\n"
"        float2 q = abs(p) - halfSize + cr;\n"
"        return min(max(q.x, q.y), 0.0f) + length(max(q, 0.0f)) - cr;\n"
"    }\n"
"    float2 inP = (halfSize - abs(p)) / cr;\n"
"    float u = max(inP.x, inP.y);\n"
"    float v = min(inP.x, inP.y);\n"
"    if (u >= 1.52536758f) {\n"
"        return -v * cr;\n"
"    }\n"
"    float c = 0.94204524f, Ra = 0.92f, sp = 0.31730466f, cp = 0.94832366f;\n"
"    float p3x = 0.65012495f, p3y = 0.06958748f, L = 1.52536758f;\n"
"    float ax = -1.26039433f, bx = 0.51898590f, cx = -0.13383420f;\n"
"    if (room < 0.9999f) {\n"
"        float s = room, s2 = s * s;\n"
"        float phi = 0.32288591f * s;\n"
"        float dRa = 0.08f * s2;\n"
"        Ra = 1.0f - dRa;\n"
"        float cMinusRa = dRa * 0.29289322f - 0.00138622f * s2;\n"
"        c = Ra + cMinusRa;\n"
"        sp = sin(phi);\n"
"        cp = cos(phi);\n"
"        float sh = sin(phi * 0.5f);\n"
"        p3y = cMinusRa + 2.0f * Ra * sh * sh;\n"
"        p3x = c - Ra * sp;\n"
"        float h = p3y / sp;\n"
"        float x2 = p3x + h * cp;\n"
"        float b = 1.5f * h * h / (Ra * sp);\n"
"        float x1 = x2 + b;\n"
"        L = x1 + 1.70f * b;\n"
"        ax = 3.0f * (x1 - L);\n"
"        bx = 3.0f * (x2 - 2.0f * x1 + L);\n"
"        cx = p3x - 3.0f * x2 + 3.0f * x1 - L;\n"
"    }\n"
"    if (u >= L) {\n"
"        return -v * cr;\n"
"    }\n"
"    if ((p3x - u) * cp + (v - p3y) * sp >= 0.0f) {\n"
"        return (length(float2(u - c, v - c)) - Ra) * cr;\n"
"    }\n"
"    float dx03 = p3x - L;\n"
"    float t = clamp(((u - L) * dx03 + v * p3y) / max(dx03 * dx03 + p3y * p3y, 1e-10f), 0.0f, 1.0f);\n"
"    for (int i = 0; i < 3; i++) {\n"
"        float t2 = t * t;\n"
"        float xt = L + t * (ax + t * (bx + t * cx));\n"
"        float yt = p3y * t2 * t;\n"
"        float dxt = ax + t * (2.0f * bx + 3.0f * cx * t);\n"
"        float dyt = 3.0f * p3y * t2;\n"
"        float ddxt = 2.0f * bx + 6.0f * cx * t;\n"
"        float ddyt = 6.0f * p3y * t;\n"
"        float rx = xt - u, ry = yt - v;\n"
"        float f = rx * dxt + ry * dyt;\n"
"        float spd2 = dxt * dxt + dyt * dyt;\n"
"        float df = spd2 + rx * ddxt + ry * ddyt;\n"
"        t = clamp(t - f / max(df, spd2 * 0.1f), 0.0f, 1.0f);\n"
"    }\n"
"    float t2 = t * t;\n"
"    float xt = L + t * (ax + t * (bx + t * cx));\n"
"    float yt = p3y * t2 * t;\n"
"    float dxt = ax + t * (2.0f * bx + 3.0f * cx * t);\n"
"    float dyt = 3.0f * p3y * t2;\n"
"    float rx = u - xt, ry = v - yt;\n"
"    float sgn = ((-rx * dyt + ry * dxt) >= 0.0f) ? 1.0f : -1.0f;\n"
"    return sgn * length(float2(rx, ry)) * cr;\n"
"}\n"
"\n"
"static float aaCov(float d, float dpr) {\n"
"    return clamp(0.5 - d * dpr, 0.0, 1.0);\n"
"}\n"
"\n"
"vertex UberOut uber_vs(\n"
"    uint vid [[vertex_id]],\n"
"    uint iid [[instance_id]],\n"
"    constant Uniforms &u [[buffer(0)]],\n"
"    constant UberInstance *insts [[buffer(1)]]\n"
") {\n"
"    UberInstance q = insts[iid];\n"
"    float2 corner = float2(float(vid & 1u), float((vid >> 1u) & 1u));\n"
"    float4 b = q.bounds, c = q.clip, fill = q.fill, borderCol = q.borderColor, borders = q.borders;\n"
"    float rad = q.extra.x, mode = q.extra.y;\n"
"    // Classify using retained clips. Scroll and overlay slide run in viewport space after local scale.\n"
"    bool scrollContent = false;\n"
"    if (u.scrollClip.z > 0.0) {\n"
"        float scR = u.scrollClip.x + u.scrollClip.z;\n"
"        float scB = u.scrollClip.y + u.scrollClip.w;\n"
"        // A scroll child can retain horizontal geometry wider than the viewport.\n"
"        bool inScroll = u.scrollChild > 0.5 || ((c.x >= u.scrollClip.x - 0.5) && (c.y >= u.scrollClip.y - 0.5)\n"
"                     && (c.x + c.z <= scR + 0.5) && (c.y + c.w <= scB + 0.5));\n"
"        bool isOwnThumb = (mode < -0.5 && mode > -1.5) && (u.scrollChild < 0.5)\n"
"                       && fabs(c.x - u.scrollClip.x) <= 0.5 && fabs(c.y - u.scrollClip.y) <= 0.5\n"
"                       && fabs(c.z - u.scrollClip.z) <= 0.5 && fabs(c.w - u.scrollClip.w) <= 0.5;\n"
"        if (inScroll) {\n"
"            if (isOwnThumb) { b.y = u.scrollShift.y; }\n"
"            else { scrollContent = true; }\n"
"        }\n"
"    }\n"
"    if (u.layerXf.z != 1.0 || u.layerXf.x != 0.0 || u.layerXf.y != 0.0 || u.layerXf.w < 0.999 || u.layerClip.z > 0.0) {\n"
"        float ls = u.layerXf.z;\n"
"        b.xy = b.xy * ls + u.layerXf.xy; b.zw *= ls;\n"
"        c.xy = c.xy * ls + u.layerXf.xy; c.zw *= ls;\n"
"        rad *= ls;\n"
"        if (mode < -2.5) borderCol.x *= ls;\n"
"        if (mode < 0.5 || (mode > 3.5 && mode < 4.5)) { borders *= ls; fill.a *= u.layerXf.w; borderCol.a *= u.layerXf.w; }\n"
"        else { borderCol.a *= u.layerXf.w; }\n"
"    }\n"
"    if (u.scrollClip.z < -0.5) {\n"
"        if (mode == -2.0) { fill.a *= clamp(u.scrollShift.y, 0.0, 1.0); }\n"
"        else {\n"
"            b.x += u.scrollShift.x; c.x += u.scrollShift.x;\n"
"            if (mode < -2.5) { fill.a *= clamp(u.scrollShift.y, 0.0, 1.0); }\n"
"        }\n"
"    }\n"
"    if (scrollContent) {\n"
"        float totalShift = u.scrollShift.x;\n"
"        if (u.elasticCount >= 0) {\n"
"            float cy = b.y + 0.5f * b.w + u.scrollShift.x;\n"
"            float eDy = u.elasticTailDy;\n"
"            for (int grp = 0; grp < 16; grp++) {\n"
"                int baseIdx = grp << 2;\n"
"                if (baseIdx >= u.elasticCount) break;\n"
"                float4 cv = u.elasticCuts[grp];\n"
"                int lastInGrp = u.elasticCount - baseIdx - 1;\n"
"                if (lastInGrp >= 3 && cy >= cv.w) continue;\n"
"                float4 dv = u.elasticDys[grp];\n"
"                if (cy < cv.x) { eDy = dv.x; break; }\n"
"                if (lastInGrp >= 1 && cy < cv.y) { eDy = dv.y; break; }\n"
"                if (lastInGrp >= 2 && cy < cv.z) { eDy = dv.z; break; }\n"
"                if (lastInGrp >= 3 && cy < cv.w) { eDy = dv.w; break; }\n"
"                break;\n"
"            }\n"
"            totalShift += eDy;\n"
"            if (u.dpr > 0.0f) { totalShift = round(totalShift * u.dpr) / u.dpr; }\n"
"        }\n"
"        b.y += totalShift;\n"
"        // Viewport clip stays fixed; tighter or overscan clips travel with their primitive\n"
"        // and are unconditionally hard-clamped inside u.scrollClip [scX, scY, scW, scH].\n"
"        float scR = u.scrollClip.x + u.scrollClip.z;\n"
"        float scB = u.scrollClip.y + u.scrollClip.w;\n"
"        if (fabs(c.y - u.scrollClip.y) > 0.5f || fabs((c.y + c.w) - scB) > 0.5f) {\n"
"            float ny0 = max(u.scrollClip.y, c.y + totalShift);\n"
"            float ny1 = min(scB, c.y + c.w + totalShift);\n"
"            c.y = ny0; c.w = max(0.0f, ny1 - ny0);\n"
"        } else { c.y = u.scrollClip.y; c.w = u.scrollClip.w; }\n"
"        float cx0 = max(u.scrollClip.x, c.x), cx1 = min(scR, c.x + c.z);\n"
"        float cy0 = max(u.scrollClip.y, c.y), cy1 = min(scB, c.y + c.w);\n"
"        c = float4(cx0, cy0, max(0.0f, cx1 - cx0), max(0.0f, cy1 - cy0));\n"
"    }\n"
"    if (u.layerClip.z > 0.0) {\n"
"        bool shiftLayerClip = (u.scrollClip.z < -0.5) && (mode > -1.5)\n"
"            && (u.layerClip.x > 0.5 || u.layerClip.z < u.viewport.x - 0.5);\n"
"        float lcx = u.layerClip.x + (shiftLayerClip ? u.scrollShift.x : 0.0);\n"
"        float2 c0 = max(c.xy, float2(lcx, u.layerClip.y));\n"
"        float2 c1 = min(c.xy + c.zw, float2(lcx + u.layerClip.z, u.layerClip.y + u.layerClip.w));\n"
"        c = float4(c0, max(float2(0.0), c1 - c0));\n"
"    }\n"
"    float pad = (mode > -2.5 && mode < 0.5 && (rad > 0.001 || borderCol.a > 0.001)) ? 1.0 : 0.0;\n"
"    float2 visMin = max(b.xy - pad, c.xy), visMax = min(b.xy + b.zw + pad, c.xy + c.zw);\n"
"    UberOut o;\n"
"    if (c.z <= 0.0 || c.w <= 0.0 || visMin.x >= visMax.x || visMin.y >= visMax.y) {\n"
"        o.pos = float4(-2.0, -2.0, 0.0, 1.0); o.uv = o.localPos = o.size = float2(0.0);\n"
"        o.fill = o.borderColor = o.borders = float4(0.0); o.radius = o.mode = 0.0; return o;\n"
"    }\n"
"    float2 p = mix(visMin, visMax, corner);\n"
"    o.pos = float4((p.x / u.viewport.x) * 2.0 - 1.0, 1.0 - (p.y / u.viewport.y) * 2.0, 0.0, 1.0);\n"
"    o.localPos = p - b.xy; o.size = b.zw; o.fill = fill; o.borderColor = borderCol; o.borders = borders;\n"
"    o.radius = rad; o.mode = mode;\n"
"    o.uv = mix(q.fill.xy, q.fill.zw, (p - b.xy) / max(b.zw, float2(0.00001)));\n"
"    return o;\n"
"}\n"
"\n"
"fragment float4 uber_fs(\n"
"    UberOut in [[stage_in]],\n"
"    constant Uniforms &u [[buffer(0)]],\n"
"    texture2d<float> atlas0 [[texture(0)]],\n"
"    texture2d<float> atlas1 [[texture(1)]],\n"
"    texture2d<float> imgTex [[texture(2)]],\n"
"    texture2d<float> atlas2 [[texture(3)]],\n"
"    sampler smp [[sampler(0)]]\n"
") {\n"
"    if (in.mode < -2.5) {\n"
"        // Outer shadow. Discard the covered interior before evaluating the Gaussian.\n"
"        float2 pos = in.localPos - in.size * 0.5;\n"
"        float2 extent = in.size * 0.5 - in.borderColor.x;\n"
"        float spread = in.borders.z, sigma = in.borders.w;\n"
"        float aa = 0.65 / max(1.0, u.dpr);\n"
"        float caster = sdRoundedBox(pos + in.borders.xy, extent - spread, in.radius);\n"
"        if (caster <= -aa) discard_fragment();\n"
"        // Broaden tight corners as sigma grows. Approximate the normal survival\n"
"        // function along the SDF normal with the cubic tanh approximation.\n"
"        float r = max(0.0, in.radius + spread);\n"
"        float d = sdRoundedBox(pos, extent, sqrt(r * r + 1.5 * sigma * sigma));\n"
"        float z = clamp(d / max(sigma, aa * 0.5), -4.0, 4.0);\n"
"        float coverage = 0.5 - 0.5 * tanh(0.79788456 * z * (1.0 + 0.044715 * z * z));\n"
"        float al = in.fill.a * coverage * smoothstep(-aa, aa, caster);\n"
"        return float4(in.fill.rgb * al, al);\n"
"    }\n"
"    if (in.mode > 3.5 && in.mode < 4.5) {\n"
"        float2 a = in.borders.xy, ba = in.borders.zw - a, pa = in.localPos - a;\n"
"        float d = length(pa - ba * clamp(dot(pa, ba) / max(dot(ba, ba), 0.00001), 0.0, 1.0)) - in.radius;\n"
"        float al = in.fill.a * aaCov(d, max(0.001, u.dpr));\n"
"        if (al <= 0.001) discard_fragment();\n"
"        return float4(in.fill.rgb * al, al);\n"
"    }\n"
"    if (in.mode < 0.5) {\n"
"        if (in.radius <= 0.001 && in.borderColor.a <= 0.001) {\n"
"            float a = in.fill.a;\n"
"            return float4(in.fill.rgb * a, a);\n"
"        }\n"
"        float dpr = max(0.001, u.dpr);\n"
"        float2 halfSz = in.size * 0.5;\n"
"        float outerR = clamp(in.radius, 0.0, min(halfSz.x, halfSz.y));\n"
"        float outerD = sdRoundedBox(in.localPos - halfSz, halfSz, outerR);\n"
"        float outerCov = aaCov(outerD, dpr);\n"
"        if (outerCov <= 0.001) discard_fragment();\n"
"\n"
"        float4 fillPm = float4(in.fill.rgb * in.fill.a, in.fill.a);\n"
"        float bT = in.borders.x, bR = in.borders.y, bB = in.borders.z, bL = in.borders.w;\n"
"        if (in.borderColor.a > 0.001 && (bT > 0.0 || bR > 0.0 || bB > 0.0 || bL > 0.0)) {\n"
"            float innerCov = 0.0;\n"
"            bool uniformB = (fabs(bT - bR) < 0.0005 && fabs(bT - bB) < 0.0005 && fabs(bT - bL) < 0.0005);\n"
"            if (uniformB && outerR >= bT && bT < min(halfSz.x, halfSz.y)) {\n"
"                innerCov = min(outerCov, aaCov(outerD + bT, dpr));\n"
"            } else {\n"
"                float2 innerMin = float2(bL > 0.0 ? bL : -2.0, bT > 0.0 ? bT : -2.0);\n"
"                float2 innerMax = in.size - float2(bR > 0.0 ? bR : -2.0, bB > 0.0 ? bB : -2.0);\n"
"                if (innerMax.x > innerMin.x && innerMax.y > innerMin.y) {\n"
"                    float2 innerHalf = (innerMax - innerMin) * 0.5;\n"
"                    float2 innerCenter = innerMin + innerHalf;\n"
"                    float maxB = max(max(bT, bB), max(bL, bR));\n"
"                    float innerR = max(0.0, outerR - maxB);\n"
"                    float innerD = sdRoundedBox(in.localPos - innerCenter, innerHalf, innerR);\n"
"                    innerCov = min(outerCov, aaCov(innerD, dpr));\n"
"                }\n"
"            }\n"
"            float borderCov = max(0.0, outerCov - innerCov);\n"
"            float4 borderPm = float4(in.borderColor.rgb * in.borderColor.a, in.borderColor.a);\n"
"            float4 ringPm = borderPm + fillPm * (1.0 - borderPm.a);\n"
"            return fillPm * innerCov + ringPm * borderCov;\n"
"        }\n"
"        return fillPm * outerCov;\n"
"    }\n"
"    bool isImage = (in.mode > 2.5 && in.mode < 3.5);\n"
"    float4 c = isImage\n"
"        ? imgTex.sample(smp, in.uv)\n"
"        : ((in.mode < 1.5) ? atlas0.sample(smp, in.uv)\n"
"           : ((in.mode < 2.5) ? atlas1.sample(smp, in.uv) : atlas2.sample(smp, in.uv)));\n"
"    if (!isImage) {\n"
"        if (in.borders.x > 0.5 && in.borders.y > 0.5 && u.textGamma > 1.01) {\n"
"            float aW = clamp(c.a, 0.0, 1.0);\n"
"            if (aW > 0.001 && aW < 0.999) {\n"
"                float fgLum = dot(in.borderColor.rgb, float3(0.299, 0.587, 0.114));\n"
"                float lightTheme = smoothstep(0.35, 0.65, u.bgLum);\n"
"                float darkWeight = mix(\n"
"                    1.0 - smoothstep(0.08, 0.32, fgLum),\n"
"                    1.0 - smoothstep(0.10, 0.92, fgLum),\n"
"                    lightTheme\n"
"                );\n"
"                float cov = pow(aW, u.textGamma);\n"
"                float aB = 1.0 - pow(max(0.0, 1.0 - cov), 1.0 / u.textGamma);\n"
"                c = float4(mix(aW, aB, darkWeight));\n"
"            }\n"
"        }\n"
"        if (in.borders.x > 0.5) {\n"
"            c *= float4(in.borderColor.rgb * in.borderColor.a, in.borderColor.a);\n"
"        } else {\n"
"            c *= in.borderColor.a;\n"
"        }\n"
"    } else {\n"
"        c *= in.borderColor.a;\n"
"    }\n"
"    if (c.a <= 0.001) discard_fragment();\n"
"    if (in.radius > 0.001) {\n"
"        float2 halfSz = in.size * 0.5;\n"
"        float mask = aaCov(sdRoundedBox(in.localPos - halfSz, halfSz, in.radius), max(0.001, u.dpr));\n"
"        if (mask <= 0.001) discard_fragment();\n"
"        c *= mask;\n"
"    }\n"
"    return c;\n"
"}\n";

// ============================================================================
// Metal GPU Renderer + White-Mask CoreText Atlas + Dual-Layer Ring VBO + Uniform Scroll
// ============================================================================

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

_Static_assert(sizeof(UniformsCPU) == 608, "UniformsCPU must match MSL Uniforms (608 bytes)");

typedef struct {
    BOOL active;
    int32_t count;
    float tailDy;
    float bands[CARAFE_MAX_ELASTIC_BANDS * 2];
} CarafeElasticState;

static inline float carafe_sample_elastic_dy(const CarafeElasticState *el, float cy) {
    if (!el || !el->active) return 0.0f;
    for (int32_t i = 0; i < el->count; i++) {
        if (cy < el->bands[i * 2]) return el->bands[i * 2 + 1];
    }
    return el->tailDy;
}

static inline void carafe_pack_elastic_uniforms(UniformsCPU *uni, const CarafeElasticState *el) {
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

_Static_assert(sizeof(UberInstCPU) == 96, "UberInstCPU must match MSL UberInstance (96 bytes)");

typedef struct {
    int32_t start;
    int32_t count;
    int32_t imgIdx;
    float minY, maxY;
    float minClipX, minClipY, maxClipR, maxClipB;
    float ocX, ocY, ocW, ocH;
    BOOL hasThumb;
} UberBatchCPU;

static inline float carafe_atlas_page_mode(int page) {
    return (page == 0) ? 1.0f : (page == 1) ? 2.0f : 5.0f;
}

static inline void carafe_push_uber(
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
    BOOL isThumb = (mode < -0.5f && mode > -1.5f);
    UberBatchCPU *prev = (*batchCount > 0) ? &(*batches)[*batchCount - 1] : NULL;
    BOOL ocChanged = prev && (prev->ocX != ocX || prev->ocY != ocY || prev->ocW != ocW || prev->ocH != ocH);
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
        if (imgIdx >= 0 && *curBatchImgIdx < 0) {
            cb_->imgIdx = imgIdx;
            *curBatchImgIdx = imgIdx;
        }
        if (iy < cb_->minY) cb_->minY = iy;
        if (iy + ih > cb_->maxY) cb_->maxY = iy + ih;
        if (cx < cb_->minClipX) cb_->minClipX = cx;
        if (cy < cb_->minClipY) cb_->minClipY = cy;
        if (cr > cb_->maxClipR) cb_->maxClipR = cr;
        if (cb > cb_->maxClipB) cb_->maxClipB = cb;
        if (isThumb) cb_->hasThumb = YES;
        cb_->count++;
    }
    (*instBuf)[(*instCount)++] = *inst;
}

@interface CarafeAtlasEntry : NSObject
@property (nonatomic) float u0, v0, u1, v1;
@property (nonatomic) float logicalW, logicalH, baselineOff, adv;
@property (nonatomic) int page, pxTop, padLPx;
@property (nonatomic) BOOL tinted;
@end
@implementation CarafeAtlasEntry
@end

#if CARAFE_IOS
#define CARAFE_IMG_CACHE_BUDGET_BYTES (64u * 1024u * 1024u)
#define CARAFE_IMG_CACHE_MAX_ENTRIES  512u
#else
#define CARAFE_IMG_CACHE_BUDGET_BYTES (256u * 1024u * 1024u)
#define CARAFE_IMG_CACHE_MAX_ENTRIES  1024u
#endif

static inline size_t carafe_mtl_tex_bytes(id<MTLTexture> tex) {
    if (!tex) return 0;
    NSUInteger w = tex.width;
    NSUInteger h = tex.height;
    if (w == 0 || h == 0) return 0;
    if (h > SIZE_MAX / 4u / w) return SIZE_MAX;
    return (size_t)w * (size_t)h * 4u;
}

@interface CarafeImgEntry : NSObject {
@public
    __unsafe_unretained CarafeImgEntry *lruPrev;
    __unsafe_unretained CarafeImgEntry *lruNext;
    NSString *key;
    size_t byteCost;
}
@property (nonatomic, strong) id<MTLTexture> tex;
@property (nonatomic) float width, height;
@property (nonatomic) BOOL loading;
@end
@implementation CarafeImgEntry
@end

#define ATLAS_SIZE 4096
#define CARAFE_ATLAS_PAGES 3
#define CARAFE_MAX_IN_FLIGHT 3
#define CARAFE_GLYPH_SLOTS 16384
#define CARAFE_GLYPH_MASK  (CARAFE_GLYPH_SLOTS - 1)
#define CARAFE_MAX_FONTS   256

typedef struct {
    uint64_t key;
    float    u0, v0, u1, v1;
    int16_t  minXPx, maxYPx, pxW, pxH;
    uint8_t  page, tinted, empty, _pad;
} CarafeGlyphSlot;

typedef struct {
    CTFontRef font;
    CGAffineTransform tm;
    BOOL hasTm;
    uint8_t synthBold;
} CarafeFontEntry;

// Synthesize weight when a bold/semibold run resolves to a single-weight Regular face
// (matching browser `font-synthesis: weight` on Web Canvas for single-weight CJK fonts).
// Returns 0 (none), 1 (semibold ~0.032em stroke), or 2 (bold ~0.040em stroke).
static inline uint8_t carafe_synth_bold_level(CTFontRef runFont, int32_t effW) {
    if (!runFont || effW < 600) return 0;
    CTFontSymbolicTraits sym = CTFontGetSymbolicTraits(runFont);
    if ((sym & (kCTFontTraitBold | kCTFontTraitColorGlyphs)) != 0) return 0;
    NSDictionary *traits = CFBridgingRelease(CTFontCopyTraits(runFont));
    double runWt = [traits[(id)kCTFontWeightTrait] doubleValue];
    if (runWt >= 0.15) return 0;
    return (effW >= 700) ? 2 : 1;
}

typedef struct {
    int32_t layerId, flags;
    float bx, by, bw, bh;
    float tx, ty, sc, op;
    float cx, cy, cw, ch;
    float scX, scY, scW, scH, shX, shY;
} MetalFrameLayer;

static inline BOOL carafe_metal_match_prom_owner(MetalFrameLayer f, BOOL inOv, float cx, float cy, float scR, float scB) {
    BOOL fInOv = (f.layerId == 1) || (f.layerId >= 16 && (f.flags & 64) != 0);
    if (f.layerId < 16 || fInOv != inOv || (f.flags & 128) == 0 || f.op <= 0.001f) return NO;
    if (f.bw <= 0.0f || f.bh <= 0.0f) return NO;
    float lx0 = f.bx * f.sc + f.tx;
    float ly0 = f.by * f.sc + f.ty;
    float lx1 = (f.bx + f.bw) * f.sc + f.tx;
    float ly1 = (f.by + f.bh) * f.sc + f.ty;
    return lx0 <= cx + 0.5f && lx1 >= scR - 0.5f && ly0 <= cy + 0.5f && ly1 >= scB - 0.5f;
}

@interface CarafeMetalLayer : NSObject {
@public
    int32_t layerId, contentGen, atlasGen, count, batchCount, batchCap, ringSlot;
    uint64_t lastFrame;
    id<MTLBuffer> ring[CARAFE_MAX_IN_FLIGHT];
    size_t ringCaps[CARAFE_MAX_IN_FLIGHT];
    id<MTLBuffer> lastBuf;
    UberBatchCPU *batches;
    NSMutableArray<id<MTLTexture>> *imgTexs;
    int32_t *rawOps, rawOpCount, *rawI32s, rawI32Count;
    float *rawF32s;
    int32_t rawF32Count;
    NSArray<NSString *> *rawStrs;
    float curOc[4];
}
@end
@implementation CarafeMetalLayer
- (instancetype)initWithId:(int32_t)lid {
    if (!(self = [super init])) return nil;
    layerId = lid; contentGen = -1; atlasGen = -1;
    batchCap = (lid == 0) ? 32 : 8;
    batches = (UberBatchCPU *)malloc(sizeof(UberBatchCPU) * (size_t)batchCap);
    imgTexs = [NSMutableArray arrayWithCapacity:4];
    return self;
}
- (void)dealloc { free(batches); free(rawOps); free(rawF32s); free(rawI32s); }
@end

@interface CarafeMetalRenderer : NSObject {
    id<MTLDevice> _device;
    id<MTLCommandQueue> _queue;
    id<MTLRenderPipelineState> _uberPipe;
    id<MTLSamplerState> _sampler;
    id<MTLTexture> _atlasTex[CARAFE_ATLAS_PAGES], _dummyTex;
    int _activePage, _shelfX, _shelfY, _shelfH;
    BOOL _pageUsed[CARAFE_ATLAS_PAGES];
    id<MTLCommandBuffer> _pageLastCmd[CARAFE_ATLAS_PAGES];
    int32_t _atlasGen, _atlasEvictionGen;
    NSMutableDictionary<NSString *, CarafeAtlasEntry *> *_textCache[CARAFE_ATLAS_PAGES];
    CarafeGlyphSlot *_glyphTables[CARAFE_ATLAS_PAGES];
    int32_t _glyphCounts[CARAFE_ATLAS_PAGES];
    CarafeFontEntry _fonts[CARAFE_MAX_FONTS];
    int32_t _fontCount;
    uint32_t _lastFontId;
    NSMutableDictionary<NSString *, CarafeImgEntry *> *_imgCache;
    __unsafe_unretained CarafeImgEntry *_imgLruHead;
    __unsafe_unretained CarafeImgEntry *_imgLruTail;
    size_t _imgCacheBytes;
    size_t _imgCacheBudgetBytes;
    NSUInteger _imgCacheMaxEntries;
    // Short immutable CoreText runs recur across cells and overscan refills.
    // Keep shaping independent of atlas coordinates, ink and device scale.
    NSCache<NSArray *, id> *_lines;
    float _cachedDpr;

    dispatch_semaphore_t _inFlightSem;
    NSMutableDictionary<NSNumber *, CarafeMetalLayer *> *_layers;
    MetalFrameLayer *_frameLayers;
    int32_t _frameLayerCount, _frameLayerCap;
    uint64_t _frameCounter;

    float _lastW, _lastH, _lastDpr;
    float _viewW, _viewH, _viewDpr;
    uint32_t _lastBgColor;
    uint64_t _uploadedFrameSeq;
    // Last absolute uniform override for drawable-only redraws.
    struct { BOOL active, overlay; float x, y, w, h, dy, thumb; CarafeElasticState elastic; } _replay;
    id<MTLCommandBuffer> _lastCmd;
    UberInstCPU *_instBuf;
    int32_t _instCap;
    uint8_t *_glyphScratch;
    size_t _glyphScratchCap;
}
@property (nonatomic, readonly) id<MTLDevice> device;
@property (nonatomic) size_t imgCacheBudgetBytes;
@property (nonatomic) NSUInteger imgCacheMaxEntries;
@property (nonatomic, readonly) size_t imgCacheBytes;
@property (nonatomic, readonly) NSUInteger imgCacheCount;
- (instancetype)initWithDevice:(id<MTLDevice>)device;
- (BOOL)canCompScroll:(BOOL)inOverlay;
- (void)setViewportW:(float)w h:(float)h dpr:(float)dpr;
- (BOOL)matchesViewportW:(float)w h:(float)h dpr:(float)dpr;
- (void)ingestCapturedFrame;
- (void)renderIntoTexture:(id<MTLTexture>)target drawable:(id<CAMetalDrawable>)drawable logicalW:(float)w logicalH:(float)h dpr:(float)dpr syncTransaction:(BOOL)syncTx;
- (void)renderIntoTexture:(id<MTLTexture>)target drawable:(id<CAMetalDrawable>)drawable logicalW:(float)w logicalH:(float)h dpr:(float)dpr;
- (void)renderIntoTexture:(id<MTLTexture>)target logicalW:(float)w logicalH:(float)h dpr:(float)dpr;
- (BOOL)renderCompScrollIntoTexture:(id<MTLTexture>)target drawable:(id<CAMetalDrawable>)drawable clipX:(float)cx clipY:(float)cy clipW:(float)cw clipH:(float)ch deltaY:(float)dy thumbY:(float)ty inOverlay:(BOOL)inOv;
- (BOOL)renderCompElasticScrollIntoTexture:(id<MTLTexture>)target drawable:(id<CAMetalDrawable>)drawable clipX:(float)cx clipY:(float)cy clipW:(float)cw clipH:(float)ch deltaY:(float)dy thumbY:(float)ty inOverlay:(BOOL)inOv bands:(const float *)bands bandCount:(int32_t)bandCount tailDy:(float)tailDy;
- (void)uploadImageUrl:(NSString *)urlStr base64:(NSString *)b64;
- (void)invalidateFontCaches;
- (void)clearCachesForMemoryWarning;
@end

static __weak CarafeMetalRenderer *g_active_metal_renderer = nil;

void carafe_host_upload_image(const char *url, const char *dataBase64) {
    if (!url || url[0] == '\0') return;
    @autoreleasepool {
        NSString *u = [NSString stringWithUTF8String:url];
        NSString *b64 = dataBase64 ? [NSString stringWithUTF8String:dataBase64] : @"";
        dispatch_async(dispatch_get_main_queue(), ^{
            CarafeMetalRenderer *r = g_active_metal_renderer;
            if (r) [r uploadImageUrl:u base64:b64];
        });
    }
}

void carafe_host_invalidate_fonts(void) {
    void (^work)(void) = ^{
        [g_ctfont_cache removeAllObjects];
        memset(g_ct_cjk_caps, 0, sizeof(g_ct_cjk_caps));
        memset(g_mt_a, 0, sizeof(g_mt_a));
        memset(g_mt_b, 0, sizeof(g_mt_b));
        g_mt_hot_n = 0;
        CarafeMetalRenderer *r = g_active_metal_renderer;
        if (r) [r invalidateFontCaches];
        carafe_platform_schedule_redraw();
    };
    if ([NSThread isMainThread]) work();
    else dispatch_async(dispatch_get_main_queue(), work);
}

void carafe_host_configure_font_slot(
    int32_t familyId,
    const char *familyName,
    float scale,
    int32_t weightOffset,
    int32_t boldWeight
) {
    int32_t slot = carafe_font_slot(familyId);
    CarafeFontSlotCfg *cfg = &g_font_slots[slot];
    if (familyName && familyName[0] != '\0') {
        size_t n = strlen(familyName);
        if (n >= sizeof(cfg->familyName)) n = sizeof(cfg->familyName) - 1;
        memcpy(cfg->familyName, familyName, n);
        cfg->familyName[n] = '\0';
    } else {
        cfg->familyName[0] = '\0';
    }
    cfg->scale = (scale > 0.0f && isfinite(scale)) ? scale : 1.0f;
    cfg->weightOffset = weightOffset;
    cfg->boldWeight = boldWeight;
    carafe_host_invalidate_fonts();
}

@implementation CarafeMetalRenderer
@synthesize device = _device;

- (size_t)imgCacheBudgetBytes { return _imgCacheBudgetBytes; }
- (void)setImgCacheBudgetBytes:(size_t)budget {
    _imgCacheBudgetBytes = budget;
    [self evictImageCacheToBudget:budget keepEntry:nil];
}
- (NSUInteger)imgCacheMaxEntries { return _imgCacheMaxEntries; }
- (void)setImgCacheMaxEntries:(NSUInteger)maxEntries {
    _imgCacheMaxEntries = maxEntries;
    [self evictImageCacheToBudget:_imgCacheBudgetBytes keepEntry:nil];
}
- (size_t)imgCacheBytes { return _imgCacheBytes; }
- (NSUInteger)imgCacheCount { return _imgCache.count; }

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
    for (int p = 0; p < CARAFE_ATLAS_PAGES; p++) {
        _textCache[p] = [[NSMutableDictionary alloc] initWithCapacity:(p == 0 ? 128 : 64)];
        _glyphTables[p] = (p == 0) ? (CarafeGlyphSlot *)calloc(CARAFE_GLYPH_SLOTS, sizeof(CarafeGlyphSlot)) : NULL;
        _glyphCounts[p] = 0;
        _pageUsed[p] = NO;
        _pageLastCmd[p] = nil;
        _atlasTex[p] = nil;
    }
    memset(_fonts, 0, sizeof(_fonts));
    _fontCount = 0;
    _lastFontId = 0;
    _imgCache = [[NSMutableDictionary alloc] initWithCapacity:64];
    _imgLruHead = nil;
    _imgLruTail = nil;
    _imgCacheBytes = 0;
    _imgCacheBudgetBytes = CARAFE_IMG_CACHE_BUDGET_BYTES;
    _imgCacheMaxEntries = CARAFE_IMG_CACHE_MAX_ENTRIES;
    _lines = [NSCache new];
    _lines.countLimit = 1024;
    _cachedDpr = 0.0f;
    _activePage = 0;
    _atlasGen = 1; _atlasEvictionGen = 1;
    _inFlightSem = dispatch_semaphore_create(CARAFE_MAX_IN_FLIGHT);
    _layers = [[NSMutableDictionary alloc] initWithCapacity:16];
    _frameLayerCap = 16;
    _frameLayers = (MetalFrameLayer *)malloc(sizeof(MetalFrameLayer) * (size_t)_frameLayerCap);
    _frameLayerCount = 0; _frameCounter = 0;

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

    _atlasTex[0] = [self createAtlasTexture];
    for (int p = 1; p < CARAFE_ATLAS_PAGES; p++) _atlasTex[p] = nil;

    MTLTextureDescriptor *dDesc = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatBGRA8Unorm
                                                                                     width:1 height:1 mipmapped:NO];
    dDesc.usage = MTLTextureUsageShaderRead;
    _dummyTex = [device newTextureWithDescriptor:dDesc];
    uint32_t zeroPx = 0;
    [_dummyTex replaceRegion:MTLRegionMake2D(0, 0, 1, 1) mipmapLevel:0 withBytes:&zeroPx bytesPerRow:4];

    _instCap = 512;
    _instBuf = (UberInstCPU *)malloc(sizeof(UberInstCPU) * (size_t)_instCap);
    _glyphScratch = NULL; _glyphScratchCap = 0;
    [self resetAtlasWithDpr:2.0f];
    g_active_metal_renderer = self;
    return self;
}

- (void)dealloc {
    if (_lastCmd) { [_lastCmd waitUntilCompleted]; _lastCmd = nil; }
    _imgLruHead = nil;
    _imgLruTail = nil;
    [_imgCache removeAllObjects];
    _imgCacheBytes = 0;
    for (int p = 0; p < CARAFE_ATLAS_PAGES; p++) { free(_glyphTables[p]); _glyphTables[p] = NULL; }
    for (int i = 0; i < _fontCount; i++) { if (_fonts[i].font) CFRelease(_fonts[i].font); }
    free(_instBuf); free(_frameLayers); free(_glyphScratch);
}

- (void)waitForPageIfInFlight:(int)pageIdx {
    if (pageIdx < 0 || pageIdx >= CARAFE_ATLAS_PAGES) return;
    id<MTLCommandBuffer> cmd = _pageLastCmd[pageIdx];
    if (cmd) {
        if (cmd.status < MTLCommandBufferStatusCompleted) [cmd waitUntilCompleted];
        _pageLastCmd[pageIdx] = nil;
    }
}

- (void)invalidateAllLayers {
    for (CarafeMetalLayer *ent in _layers.allValues) { ent->contentGen = -1; ent->atlasGen = -1; }
}

- (void)invalidateFontCaches {
    [_lines removeAllObjects];
    for (int32_t i = 0; i < _fontCount; i++) {
        if (_fonts[i].font) CFRelease(_fonts[i].font);
    }
    memset(_fonts, 0, sizeof(_fonts));
    _fontCount = 0;
    _lastFontId = 0;
    [self resetAtlasWithDpr:(_cachedDpr > 0.0f ? _cachedDpr : 2.0f)];
    [self invalidateAllLayers];
}

- (void)resetAtlasWithDpr:(float)dpr {
    for (int p = 0; p < CARAFE_ATLAS_PAGES; p++) {
        if (_pageUsed[p]) [self waitForPageIfInFlight:p];
        _pageUsed[p] = NO;
        [_textCache[p] removeAllObjects];
        if (_glyphTables[p]) memset(_glyphTables[p], 0, sizeof(CarafeGlyphSlot) * CARAFE_GLYPH_SLOTS);
        _glyphCounts[p] = 0;
    }
    _activePage = 0;
    _shelfX = 2; _shelfY = 2; _shelfH = 0; _cachedDpr = dpr;
    _atlasGen++; _atlasEvictionGen++;
    [self invalidateAllLayers];
}

- (void)rotateAtlasPage {
    int nextPage = (_activePage + 1) % CARAFE_ATLAS_PAGES;
    BOOL evicted = NO;
    if (!_atlasTex[nextPage]) {
        _atlasTex[nextPage] = [self createAtlasTexture];
    } else if (_pageUsed[nextPage]) {
        [self waitForPageIfInFlight:nextPage];
        evicted = YES;
    }
    _activePage = nextPage; _pageUsed[nextPage] = NO;
    _shelfX = 2; _shelfY = 2; _shelfH = 0; _atlasGen++;
    if (evicted) _atlasEvictionGen++;
    [_textCache[nextPage] removeAllObjects];
    if (!_glyphTables[nextPage]) {
        _glyphTables[nextPage] = (CarafeGlyphSlot *)calloc(CARAFE_GLYPH_SLOTS, sizeof(CarafeGlyphSlot));
    } else {
        memset(_glyphTables[nextPage], 0, sizeof(CarafeGlyphSlot) * CARAFE_GLYPH_SLOTS);
    }
    _glyphCounts[nextPage] = 0;
}

- (id<MTLTexture>)decodeImageData:(NSData *)data outW:(float *)outW outH:(float *)outH {
    if (!data || data.length == 0) return nil;
    if (carafe_is_svg_data(data)) {
        size_t pixW = 0, pixH = 0;
        float logW = 0.0f, logH = 0.0f;
        float dpr = (_cachedDpr >= 1.0f) ? _cachedDpr : 2.0f;
        uint8_t *buf = carafe_svg_rasterize_bgra(data, carafe_srgb_colorspace(), dpr, 2048u, &pixW, &pixH, &logW, &logH);
        if (!buf || pixW == 0 || pixH == 0) { free(buf); return nil; }
        MTLTextureDescriptor *td = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatBGRA8Unorm
                                                                                      width:pixW
                                                                                     height:pixH
                                                                                  mipmapped:NO];
        td.usage = MTLTextureUsageShaderRead;
        id<MTLTexture> tex = [_device newTextureWithDescriptor:td];
        [tex replaceRegion:MTLRegionMake2D(0, 0, pixW, pixH) mipmapLevel:0 withBytes:buf bytesPerRow:pixW * 4u];
        free(buf);
        if (outW) *outW = logW;
        if (outH) *outH = logH;
        return tex;
    }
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

- (void)imgLruLinkHead:(CarafeImgEntry *)e {
    if (!e) return;
    e->lruPrev = nil;
    e->lruNext = _imgLruHead;
    if (_imgLruHead) _imgLruHead->lruPrev = e;
    else _imgLruTail = e;
    _imgLruHead = e;
}

- (void)imgLruUnlink:(CarafeImgEntry *)e {
    if (!e) return;
    CarafeImgEntry *p = e->lruPrev;
    CarafeImgEntry *n = e->lruNext;
    if (p) p->lruNext = n;
    else if (_imgLruHead == e) _imgLruHead = n;
    if (n) n->lruPrev = p;
    else if (_imgLruTail == e) _imgLruTail = p;
    e->lruPrev = nil;
    e->lruNext = nil;
}

- (void)imgLruTouch:(CarafeImgEntry *)e {
    if (!e || _imgLruHead == e) return;
    [self imgLruUnlink:e];
    [self imgLruLinkHead:e];
}

- (void)imgCacheRemoveEntry:(CarafeImgEntry *)e {
    if (!e) return;
    size_t cost = e->byteCost;
    if (_imgCacheBytes >= cost) _imgCacheBytes -= cost;
    else _imgCacheBytes = 0;
    e->byteCost = 0;
    [self imgLruUnlink:e];
    NSString *k = e->key;
    e->key = nil;
    if (k && _imgCache[k] == e) {
        [_imgCache removeObjectForKey:k];
    }
}

- (void)evictImageCacheToBudget:(size_t)budget keepEntry:(CarafeImgEntry *)keep {
    BOOL clearAll = (budget == 0 && keep == nil);
    CarafeImgEntry *cur = _imgLruTail;
    while (cur && (clearAll || _imgCacheBytes > budget || _imgCache.count > _imgCacheMaxEntries)) {
        CarafeImgEntry *prev = cur->lruPrev;
        if (clearAll || (cur != keep && !cur.loading)) {
            [self imgCacheRemoveEntry:cur];
        }
        cur = prev;
    }
    if (!clearAll && _imgCache.count > _imgCacheMaxEntries) {
        cur = _imgLruTail;
        while (cur && _imgCache.count > _imgCacheMaxEntries) {
            CarafeImgEntry *prev = cur->lruPrev;
            if (cur != keep) {
                [self imgCacheRemoveEntry:cur];
            }
            cur = prev;
        }
    }
}

- (CarafeImgEntry *)imgCacheInsertOrGetEntryForUrl:(NSString *)urlStr created:(BOOL *)outCreated {
    CarafeImgEntry *e = _imgCache[urlStr];
    if (e) {
        [self imgLruTouch:e];
        if (outCreated) *outCreated = NO;
        return e;
    }
    e = [[CarafeImgEntry alloc] init];
    e->key = [urlStr copy];
    e->byteCost = 0;
    _imgCache[e->key] = e;
    [self imgLruLinkHead:e];
    if (outCreated) *outCreated = YES;
    return e;
}

- (void)imgCacheSetTexture:(id<MTLTexture>)tex width:(float)w height:(float)h forEntry:(CarafeImgEntry *)e {
    if (!e || !e->key || _imgCache[e->key] != e) return;
    size_t oldCost = e->byteCost;
    size_t newCost = carafe_mtl_tex_bytes(tex);
    if (_imgCacheBytes >= oldCost) _imgCacheBytes -= oldCost;
    else _imgCacheBytes = 0;
    e.tex = tex;
    e.width = w;
    e.height = h;
    e.loading = NO;
    e->byteCost = newCost;
    if (newCost > SIZE_MAX - _imgCacheBytes) _imgCacheBytes = SIZE_MAX;
    else _imgCacheBytes += newCost;
    [self imgLruTouch:e];
    [self evictImageCacheToBudget:_imgCacheBudgetBytes keepEntry:e];
}

- (void)clearCachesForMemoryWarning {
    if (_lastCmd) {
        if (_lastCmd.status < MTLCommandBufferStatusCompleted) [_lastCmd waitUntilCompleted];
        _lastCmd = nil;
    }
    for (int p = 0; p < CARAFE_ATLAS_PAGES; p++) {
        [self waitForPageIfInFlight:p];
    }

    [self evictImageCacheToBudget:0 keepEntry:nil];

    [g_ctfont_cache removeAllObjects];
    [_lines removeAllObjects];
    for (int32_t i = 0; i < _fontCount; i++) {
        if (_fonts[i].font) { CFRelease(_fonts[i].font); _fonts[i].font = NULL; }
    }
    memset(_fonts, 0, sizeof(_fonts));
    _fontCount = 0;
    _lastFontId = 0;

    for (int p = 0; p < CARAFE_ATLAS_PAGES; p++) {
        _pageUsed[p] = NO;
        [_textCache[p] removeAllObjects];
        if (_glyphTables[p]) {
            if (p == 0) {
                memset(_glyphTables[p], 0, sizeof(CarafeGlyphSlot) * CARAFE_GLYPH_SLOTS);
            } else {
                free(_glyphTables[p]);
                _glyphTables[p] = NULL;
            }
        }
        _glyphCounts[p] = 0;
        _atlasTex[p] = nil;
    }
    _activePage = 0;
    _shelfX = 2; _shelfY = 2; _shelfH = 0;
    _atlasGen++; _atlasEvictionGen++;
    free(_glyphScratch);
    _glyphScratch = NULL;
    _glyphScratchCap = 0;

    NSMutableSet<NSNumber *> *activeIds = [NSMutableSet setWithCapacity:(NSUInteger)_frameLayerCount];
    for (int32_t i = 0; i < _frameLayerCount; i++) {
        [activeIds addObject:@(_frameLayers[i].layerId)];
    }
    NSMutableArray<NSNumber *> *stale = nil;
    for (NSNumber *k in _layers) {
        CarafeMetalLayer *ent = _layers[k];
        if (ent->layerId >= 16 && ![activeIds containsObject:k]) {
            if (!stale) stale = [NSMutableArray array];
            [stale addObject:k];
            continue;
        }
        [ent->imgTexs removeAllObjects];
        for (int s = 0; s < CARAFE_MAX_IN_FLIGHT; s++) {
            ent->ring[s] = nil;
            ent->ringCaps[s] = 0;
        }
        ent->lastBuf = nil;
        ent->batchCount = 0;
        ent->count = 0;
        ent->contentGen = -1;
        ent->atlasGen = -1;
    }
    if (stale) [_layers removeObjectsForKeys:stale];
    _replay.active = NO;
    _replay.elastic.active = NO;
}

- (void)uploadImageUrl:(NSString *)urlStr base64:(NSString *)b64 {
    if (!urlStr || urlStr.length == 0) return;
    CarafeImgEntry *e = [self imgCacheInsertOrGetEntryForUrl:urlStr created:NULL];
    if (!b64 || b64.length == 0) {
        [self imgCacheSetTexture:nil width:0 height:0 forEntry:e];
        carafe_on_image_loaded(urlStr.UTF8String ?: "", -1.0, -1.0, NULL);
        carafe_platform_schedule_redraw();
        return;
    }
    NSData *d = [[NSData alloc] initWithBase64EncodedString:b64 options:NSDataBase64DecodingIgnoreUnknownCharacters];
    float w = 0, h = 0;
    id<MTLTexture> tex = d ? [self decodeImageData:d outW:&w outH:&h] : nil;
    [self imgCacheSetTexture:tex width:w height:h forEntry:e];
    if (tex) {
        [self invalidateAllLayers];
        carafe_on_image_loaded(urlStr.UTF8String ?: "", w, h, NULL);
    } else {
        carafe_on_image_loaded(urlStr.UTF8String ?: "", -1.0, -1.0, NULL);
    }
    carafe_platform_schedule_redraw();
}

- (CarafeImgEntry *)imageEntryForUrl:(NSString *)urlStr {
    if (!urlStr || urlStr.length == 0) return nil;
    BOOL created = NO;
    CarafeImgEntry *e = [self imgCacheInsertOrGetEntryForUrl:urlStr created:&created];
    if (!created) return e;
    e.loading = YES;

    if (![urlStr hasPrefix:@"data:"] && carafe_on_image_request(urlStr.UTF8String ?: "", NULL) != 0) {
        [self evictImageCacheToBudget:_imgCacheBudgetBytes keepEntry:e];
        return e;
    }

    // Synchronously load local files & data: URIs so offscreen `--shot` works deterministically!
    if ([urlStr hasPrefix:@"data:"]) {
        NSData *d = carafe_decode_data_url(urlStr);
        float w = 0, h = 0;
        id<MTLTexture> tex = d ? [self decodeImageData:d outW:&w outH:&h] : nil;
        [self imgCacheSetTexture:tex width:w height:h forEntry:e];
        BOOL ok = (tex != nil && w > 0.0f && h > 0.0f);
        dispatch_async(dispatch_get_main_queue(), ^{
            carafe_on_image_loaded(urlStr.UTF8String ?: "", ok ? w : -1.0, ok ? h : -1.0, NULL);
            carafe_platform_schedule_redraw();
        });
        return e;
    } else if ([urlStr hasPrefix:@"/"] || [urlStr hasPrefix:@"file://"]) {
        NSString *path = [urlStr hasPrefix:@"file://"] ? [[NSURL URLWithString:urlStr] path] : urlStr;
        NSData *d = [NSData dataWithContentsOfFile:path];
        float w = 0, h = 0;
        id<MTLTexture> tex = d ? [self decodeImageData:d outW:&w outH:&h] : nil;
        [self imgCacheSetTexture:tex width:w height:h forEntry:e];
        BOOL ok = (tex != nil && w > 0.0f && h > 0.0f);
        dispatch_async(dispatch_get_main_queue(), ^{
            carafe_on_image_loaded(urlStr.UTF8String ?: "", ok ? w : -1.0, ok ? h : -1.0, NULL);
            carafe_platform_schedule_redraw();
        });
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
                CarafeMetalRenderer *s = weakSelf;
                if (!s || s->_imgCache[urlStr] != e) return;
                [s imgCacheSetTexture:tex width:w height:h forEntry:e];
                if (tex) {
                    [s invalidateAllLayers];
                    carafe_on_image_loaded(urlStr.UTF8String ?: "", w, h, NULL);
                } else {
                    carafe_on_image_loaded(urlStr.UTF8String ?: "", -1.0, -1.0, NULL);
                }
                carafe_platform_schedule_redraw();
            });
        }] resume];
    } else {
        [self imgCacheSetTexture:nil width:0 height:0 forEntry:e];
    }
    return e;
}

- (uint32_t)fontIdForFont:(CTFontRef)runFont textMatrix:(CGAffineTransform)tm hasNonIdTm:(BOOL)nonIdTm dpr:(float)dpr {
    return [self fontIdForFont:runFont textMatrix:tm hasNonIdTm:nonIdTm synthBold:0 dpr:dpr];
}

- (uint32_t)fontIdForFont:(CTFontRef)runFont textMatrix:(CGAffineTransform)tm hasNonIdTm:(BOOL)nonIdTm synthBold:(uint8_t)synthBold dpr:(float)dpr {
    // CFEqual runs may have distinct, short-lived CTFont objects. Only compare
    // addresses against the retained entry, never the previous line's borrowed font.
    if (!nonIdTm && synthBold == 0 && _lastFontId && _fonts[_lastFontId - 1].font == runFont && _fonts[_lastFontId - 1].synthBold == 0) return _lastFontId;
    for (int32_t i = 0; i < _fontCount; i++) {
        if (_fonts[i].hasTm != nonIdTm || _fonts[i].synthBold != synthBold) continue;
        if (nonIdTm && !CGAffineTransformEqualToTransform(_fonts[i].tm, tm)) continue;
        if (_fonts[i].font == runFont || CFEqual(_fonts[i].font, runFont)) {
            uint32_t fid = (uint32_t)(i + 1);
            if (!nonIdTm && synthBold == 0) _lastFontId = fid;
            return fid;
        }
    }
    if (_fontCount >= CARAFE_MAX_FONTS) {
        for (int32_t i = 0; i < _fontCount; i++) { if (_fonts[i].font) CFRelease(_fonts[i].font); }
        memset(_fonts, 0, sizeof(_fonts));
        _fontCount = 0; _lastFontId = 0;
        [self resetAtlasWithDpr:dpr];
    }
    int32_t idx = _fontCount++;
    _fonts[idx].font = (CTFontRef)CFRetain(runFont);
    _fonts[idx].tm = tm;
    _fonts[idx].hasTm = nonIdTm;
    _fonts[idx].synthBold = synthBold;
    uint32_t fid = (uint32_t)(idx + 1);
    if (!nonIdTm && synthBold == 0) _lastFontId = fid;
    return fid;
}

- (const CarafeGlyphSlot *)glyphSlotForFont:(CTFontRef)runFont fontId:(uint32_t)fontId glyph:(CGGlyph)glyph
                                 textMatrix:(CGAffineTransform)tm hasNonIdTm:(BOOL)nonIdTm
                                    isColor:(BOOL)isColor synthBold:(uint8_t)synthBold dpr:(float)dpr {
    if (fabsf(dpr - _cachedDpr) > 0.01f) [self resetAtlasWithDpr:dpr];
    uint64_t key = ((uint64_t)fontId << 16) | (uint64_t)glyph;
    uint32_t startIdx = (uint32_t)((key * 11400714819323198485ULL) >> 48) & CARAFE_GLYPH_MASK;
    for (int p = 0; p < CARAFE_ATLAS_PAGES; p++) {
        int pg = (_activePage + p) % CARAFE_ATLAS_PAGES;
        CarafeGlyphSlot *tbl = _glyphTables[pg];
        if (!tbl) continue;
        for (uint32_t probe = 0; probe < CARAFE_GLYPH_SLOTS; probe++) {
            CarafeGlyphSlot *sl = &tbl[(startIdx + probe) & CARAFE_GLYPH_MASK];
            if (sl->key == 0) break;
            if (sl->key == key) return sl;
        }
    }

    CGRect bb = CGRectZero;
    CTFontGetBoundingRectsForGlyphs(runFont, kCTFontOrientationDefault, &glyph, &bb, 1);
    if (nonIdTm) bb = CGRectApplyAffineTransform(bb, tm);

    if (bb.size.width <= 0.001 || bb.size.height <= 0.001) {
        if (!_glyphTables[_activePage] || _glyphCounts[_activePage] >= 12000) [self rotateAtlasPage];
        CarafeGlyphSlot *tbl = _glyphTables[_activePage];
        if (!tbl) return NULL;
        for (uint32_t probe = 0; probe < CARAFE_GLYPH_SLOTS; probe++) {
            CarafeGlyphSlot *sl = &tbl[(startIdx + probe) & CARAFE_GLYPH_MASK];
            if (sl->key == 0 || sl->key == key) {
                if (sl->key == 0) _glyphCounts[_activePage]++;
                memset(sl, 0, sizeof(*sl));
                sl->key = key; sl->empty = 1; sl->page = (uint8_t)_activePage;
                return sl;
            }
        }
        return NULL;
    }

    float invDpr = dpr > 0.0f ? (1.0f / dpr) : 1.0f;
    float synthStroke = (synthBold == 2) ? ((float)CTFontGetSize(runFont) * 0.040f)
        : (synthBold == 1 ? ((float)CTFontGetSize(runFont) * 0.032f) : 0.0f);
    int padPx = (int)fmaxf(2.0f, ceilf((1.5f + synthStroke) * dpr));
    int minXPx = (int)floorf((float)bb.origin.x * dpr) - padPx;
    int maxXPx = (int)ceilf((float)(bb.origin.x + bb.size.width) * dpr) + padPx;
    int minYPx = (int)floorf((float)bb.origin.y * dpr) - padPx;
    int maxYPx = (int)ceilf((float)(bb.origin.y + bb.size.height) * dpr) + padPx;
    int pxW = maxXPx - minXPx;
    int pxH = maxYPx - minYPx;
    if (pxW <= 0 || pxH <= 0 || pxW > ATLAS_SIZE - 4 || pxH > ATLAS_SIZE - 4) return NULL;

    if (!_glyphTables[_activePage] || _glyphCounts[_activePage] >= 12000) [self rotateAtlasPage];
    if (_shelfX + pxW + 2 >= ATLAS_SIZE) {
        _shelfX = 2; _shelfY += _shelfH + 2; _shelfH = 0;
    }
    if (_shelfY + pxH + 2 >= ATLAS_SIZE) [self rotateAtlasPage];

    int padW = pxW + 2, padH = pxH + 2;
    size_t bytesPerRow = 0;
    uint8_t *buf = NULL;
    BOOL usedTemp = NO;
    CGContextRef cg = carafe_create_scratch_bgra_ctx(padW, padH, &_glyphScratch, &_glyphScratchCap,
                                                      &buf, &bytesPerRow, &usedTemp);
    if (cg) {
        CGContextSetAllowsAntialiasing(cg, true);
        CGContextSetShouldAntialias(cg, true);
        CGContextSetAllowsFontSmoothing(cg, false);
        CGContextSetShouldSmoothFonts(cg, false);
        CGContextClipToRect(cg, CGRectMake(1.0, 1.0, (CGFloat)pxW, (CGFloat)pxH));
        CGContextTranslateCTM(cg, 1.0, 1.0);
        CGContextScaleCTM(cg, dpr, dpr);
        CGContextSetRGBFillColor(cg, 1.0, 1.0, 1.0, 1.0);
        if (synthStroke > 0.0f) {
            CGContextSetRGBStrokeColor(cg, 1.0, 1.0, 1.0, 1.0);
            CGContextSetLineWidth(cg, (CGFloat)synthStroke);
            CGContextSetLineJoin(cg, kCGLineJoinRound);
            CGContextSetTextDrawingMode(cg, kCGTextFillStroke);
        }
        CGPoint origin = CGPointMake((CGFloat)(-minXPx) * invDpr, (CGFloat)(-minYPx) * invDpr);
        if (nonIdTm) {
            CGContextTranslateCTM(cg, origin.x, origin.y);
            CGContextConcatCTM(cg, tm);
            CGPoint zeroPt = CGPointZero;
            CTFontDrawGlyphs(runFont, &glyph, &zeroPt, 1, cg);
        } else {
            CTFontDrawGlyphs(runFont, &glyph, &origin, 1, cg);
        }
        CGContextRelease(cg);

        MTLRegion reg = MTLRegionMake2D((NSUInteger)(_shelfX - 1), (NSUInteger)(_shelfY - 1), (NSUInteger)padW, (NSUInteger)padH);
        if (!_atlasTex[_activePage]) _atlasTex[_activePage] = [self createAtlasTexture];
        [_atlasTex[_activePage] replaceRegion:reg mipmapLevel:0 withBytes:buf bytesPerRow:bytesPerRow];
        _pageUsed[_activePage] = YES;
    }
    if (usedTemp) free(buf);

    CarafeGlyphSlot *tbl = _glyphTables[_activePage];
    CarafeGlyphSlot *outSlot = NULL;
    for (uint32_t probe = 0; probe < CARAFE_GLYPH_SLOTS; probe++) {
        CarafeGlyphSlot *sl = &tbl[(startIdx + probe) & CARAFE_GLYPH_MASK];
        if (sl->key == 0 || sl->key == key) { outSlot = sl; break; }
    }
    if (!outSlot) return NULL;
    if (outSlot->key == 0) _glyphCounts[_activePage]++;
    outSlot->key = key;
    outSlot->u0 = (float)_shelfX / (float)ATLAS_SIZE;
    outSlot->v0 = (float)_shelfY / (float)ATLAS_SIZE;
    outSlot->u1 = (float)(_shelfX + pxW) / (float)ATLAS_SIZE;
    outSlot->v1 = (float)(_shelfY + pxH) / (float)ATLAS_SIZE;
    outSlot->minXPx = (int16_t)minXPx;
    outSlot->maxYPx = (int16_t)maxYPx;
    outSlot->pxW = (int16_t)pxW;
    outSlot->pxH = (int16_t)pxH;
    outSlot->page = (uint8_t)_activePage;
    outSlot->tinted = isColor ? 0 : 1;
    outSlot->empty = 0;
    _shelfX += pxW + 2;
    if (pxH > _shelfH) _shelfH = pxH;
    return outSlot;
}

- (CarafeAtlasEntry *)atlasEntryForIconPath:(NSString *)pathD
                                     sizePx:(float)sz
                                   strokePx:(float)sw
                                    viewBox:(float)vb
                                      flags:(int32_t)flags
                                        dpr:(float)dpr {
    if (!pathD || pathD.length == 0 || sz <= 0.0f) return nil;
    if (fabsf(dpr - _cachedDpr) > 0.01f) [self resetAtlasWithDpr:dpr];
    float effVb = (vb > 0.0f) ? vb : 24.0f;
    int iconPx = (int)fmaxf(1.0f, roundf(sz * dpr));
    int stKey = (int)lrintf(fmaxf(0.0f, sw) * 20.0f);
    NSString *key = [NSString stringWithFormat:@"I%d:%d:%d:%d:%@", iconPx, stKey, (int)lrintf(effVb * 4.0f), flags, pathD];
    for (int p = 0; p < CARAFE_ATLAS_PAGES; p++) {
        CarafeAtlasEntry *existing = _textCache[(_activePage + p) % CARAFE_ATLAS_PAGES][key];
        if (existing) return existing;
    }

    float invDpr = dpr > 0.0f ? (1.0f / dpr) : 1.0f;
    int padPx = (int)fmaxf(1.0f, ceilf(fmaxf(1.0f, sw * 0.5f) * dpr));
    int pxW = iconPx + padPx * 2, pxH = iconPx + padPx * 2;
    if (pxW <= 0 || pxH <= 0 || pxW > ATLAS_SIZE - 4 || pxH > ATLAS_SIZE - 4) return nil;

    if (_shelfX + pxW + 2 >= ATLAS_SIZE) {
        _shelfX = 2; _shelfY += _shelfH + 2; _shelfH = 0;
    }
    if (_shelfY + pxH + 2 >= ATLAS_SIZE) [self rotateAtlasPage];

    int padW = pxW + 2, padH = pxH + 2;
    size_t bytesPerRow = 0;
    uint8_t *buf = NULL;
    BOOL usedTemp = NO;
    CGContextRef cg = carafe_create_scratch_bgra_ctx(padW, padH, &_glyphScratch, &_glyphScratchCap,
                                                      &buf, &bytesPerRow, &usedTemp);
    if (cg) {
        CGContextSetAllowsAntialiasing(cg, true);
        CGContextSetShouldAntialias(cg, true);
        CGContextClipToRect(cg, CGRectMake(1.0, 1.0, (CGFloat)pxW, (CGFloat)pxH));
        // SVG viewBox is Y-down; CoreGraphics bitmap context is Y-up.
        CGFloat sc = (CGFloat)iconPx / (CGFloat)effVb;
        CGContextTranslateCTM(cg, 1.0 + (CGFloat)padPx, 1.0 + (CGFloat)padPx + (CGFloat)iconPx);
        CGContextScaleCTM(cg, sc, -sc);
        CGContextSetRGBStrokeColor(cg, 1.0, 1.0, 1.0, 1.0);
        CGContextSetRGBFillColor(cg, 1.0, 1.0, 1.0, 1.0);
        CGContextSetLineCap(cg, kCGLineCapRound);
        CGContextSetLineJoin(cg, kCGLineJoinRound);
        CGContextSetLineWidth(cg, (sc > 0.0001) ? ((CGFloat)(sw * dpr) / sc) : (CGFloat)sw);
        CGMutablePathRef path = carafe_svg_parse_path(pathD);
        if (path) {
            if (flags == 1 || flags == 2) {
                CGContextAddPath(cg, path);
                CGContextFillPath(cg);
            }
            if (flags != 1 && sw > 0.001f) {
                CGContextAddPath(cg, path);
                CGContextStrokePath(cg);
            }
            CGPathRelease(path);
        }
        CGContextRelease(cg);

        MTLRegion reg = MTLRegionMake2D((NSUInteger)(_shelfX - 1), (NSUInteger)(_shelfY - 1), (NSUInteger)padW, (NSUInteger)padH);
        if (!_atlasTex[_activePage]) _atlasTex[_activePage] = [self createAtlasTexture];
        [_atlasTex[_activePage] replaceRegion:reg mipmapLevel:0 withBytes:buf bytesPerRow:bytesPerRow];
        _pageUsed[_activePage] = YES;
    }
    if (usedTemp) free(buf);

    CarafeAtlasEntry *entry = [[CarafeAtlasEntry alloc] init];
    entry.u0 = (float)_shelfX / (float)ATLAS_SIZE;
    entry.v0 = (float)_shelfY / (float)ATLAS_SIZE;
    entry.u1 = (float)(_shelfX + pxW) / (float)ATLAS_SIZE;
    entry.v1 = (float)(_shelfY + pxH) / (float)ATLAS_SIZE;
    entry.logicalW = (float)pxW * invDpr; entry.logicalH = (float)pxH * invDpr;
    entry.padLPx = padPx; entry.page = _activePage; entry.tinted = YES;
    _shelfX += pxW + 2;
    if (pxH > _shelfH) _shelfH = pxH;
    _textCache[_activePage][key] = entry;
    return entry;
}

- (CarafeMetalLayer *)layerForId:(int32_t)lid {
    NSNumber *k = @(lid);
    CarafeMetalLayer *ent = _layers[k];
    if (!ent) { ent = [[CarafeMetalLayer alloc] initWithId:lid]; _layers[k] = ent; }
    return ent;
}

// Shape `fullStr` via CoreText `CTLine` once (preserving exact kerning, OpenType chws/halt CJK
// punctuation width, CJK-Latin inter-script spacing, ligatures, emoji & BiDi) and emit per-glyph
// quads from the 3-page Metal glyph atlas at exact CoreText positions.
- (void)emitShapedLine:(NSString *)fullStr fid:(int32_t)fid sz:(float)sz wt:(int32_t)wt
                     r:(float)r g:(float)g b:(float)b a:(float)a
                    tx:(float)tx ty:(float)ty tScale:(float)tScale letterSpacing:(float)ls
                   dpr:(float)dpr invDpr:(float)invDpr
                    cx:(float)cx cy:(float)cy cw:(float)cw ch:(float)ch
                 layer:(CarafeMetalLayer *)ent
             instCount:(int32_t *)ioInstCount batchCount:(int32_t *)ioBatchCount curBatchImgIdx:(int32_t *)ioCurBatchImgIdx {
    if (!fullStr || fullStr.length == 0) return;
    CTFontRef primaryFont = carafe_ctfont(fid, sz, wt);
    if (!primaryFont) return;
    // Lock italic & CJK-emphasis companion baselines to their primary upright slot (Sans=0, Prose=16) so mixed runs never jitter vertically.
    int32_t slotIdx = carafe_font_slot(fid);
    CarafeFontSlotCfg slot = carafe_effective_font_slot(slotIdx);
    int32_t effW = (wt >= 600 && slot.boldWeight > 0) ? slot.boldWeight : (wt + slot.weightOffset);
    if (effW < 100) effW = 100;
    if (effW > 900) effW = 900;
    CTFontRef metricFont = (slotIdx == 2 || slotIdx == 3) ? carafe_ctfont(0, sz, wt)
        : (slotIdx == 6 || slotIdx == 7) ? carafe_ctfont(16, sz, wt)
        : primaryFont;
    if (!metricFont) metricFont = primaryFont;
    CGFloat fontAsc = CTFontGetAscent(metricFont);
    CGFloat fontDesc = CTFontGetDescent(metricFont);
    CGFloat capH = CTFontGetCapHeight(metricFont);
    float nominalH = sz * 1.44f + 2.0f;
    float baselineOff = (capH > sz * 0.25 && capH < sz * 1.1)
        ? (nominalH * 0.5f + (float)capH * 0.5f)
        : ((nominalH - (float)(fontAsc + fontDesc)) * 0.5f + (float)fontAsc);

    int32_t wNorm = (wt >= 700) ? 700 : (wt >= 600) ? 600 : (wt >= 500) ? 500 : 400;
    int32_t lsKey = (int32_t)lrintf(ls * 100.0f);
    NSArray *key = fullStr.length <= CARAFE_MT_MAXB ? @[fullStr, (__bridge id)primaryFont, @(fid & 8), @(lsKey)] : nil;
    __attribute__((objc_precise_lifetime)) id shaped = key ? [_lines objectForKey:key] : nil;
    if (!shaped) {
        shaped = CFBridgingRelease(carafe_create_ctline_tracked(fullStr, primaryFont, fid, sz, wNorm, ls));
        if (!shaped) return;
        if (key) [_lines setObject:shaped forKey:key];
    }
    CTLineRef line = (__bridge CTLineRef)shaped;
    CFArrayRef runs = CTLineGetGlyphRuns(line);
    CFIndex runCount = CFArrayGetCount(runs);
    CGGlyph gStack[128];
    CGPoint pStack[128];

    for (CFIndex ri = 0; ri < runCount; ri++) {
        CTRunRef run = (CTRunRef)CFArrayGetValueAtIndex(runs, ri);
        CFIndex gc = CTRunGetGlyphCount(run);
        if (gc <= 0) continue;
        CFDictionaryRef runAttrs = CTRunGetAttributes(run);
        CTFontRef runFont = runAttrs ? (CTFontRef)CFDictionaryGetValue(runAttrs, kCTFontAttributeName) : primaryFont;
        if (!runFont) runFont = primaryFont;
        CGAffineTransform tm = CTRunGetTextMatrix(run);
        BOOL nonIdTm = !CGAffineTransformIsIdentity(tm);
        BOOL isColor = (CTFontGetSymbolicTraits(runFont) & kCTFontTraitColorGlyphs) != 0;
        uint8_t synthBold = isColor ? 0 : carafe_synth_bold_level(runFont, effW);
        uint32_t fontId = [self fontIdForFont:runFont textMatrix:tm hasNonIdTm:nonIdTm synthBold:synthBold dpr:dpr];

        const CGGlyph *glyphs = CTRunGetGlyphsPtr(run);
        CGGlyph *gHeap = NULL;
        if (!glyphs) {
            CGGlyph *dst = (gc <= 128) ? gStack : (gHeap = (CGGlyph *)malloc(sizeof(CGGlyph) * (size_t)gc));
            if (dst) { CTRunGetGlyphs(run, CFRangeMake(0, gc), dst); glyphs = dst; }
        }
        const CGPoint *positions = CTRunGetPositionsPtr(run);
        CGPoint *pHeap = NULL;
        if (!positions) {
            CGPoint *dst = (gc <= 128) ? pStack : (pHeap = (CGPoint *)malloc(sizeof(CGPoint) * (size_t)gc));
            if (dst) { CTRunGetPositions(run, CFRangeMake(0, gc), dst); positions = dst; }
        }
        if (glyphs && positions) {
            for (CFIndex giIdx = 0; giIdx < gc; giIdx++) {
                const CarafeGlyphSlot *sl = [self glyphSlotForFont:runFont fontId:fontId glyph:glyphs[giIdx]
                                                        textMatrix:tm hasNonIdTm:nonIdTm isColor:isColor synthBold:synthBold dpr:dpr];
                if (!sl || sl->empty) continue;
                float drawX = tx + (float)positions[giIdx].x * tScale;
                float drawBaseY = ty + (baselineOff - (float)positions[giIdx].y) * tScale;
                UberInstCPU gi; memset(&gi, 0, sizeof(gi));
                if (tScale == 1.0f) {
                    gi.bounds[0] = (roundf(drawX * dpr) + (float)sl->minXPx) * invDpr;
                    gi.bounds[1] = (roundf(drawBaseY * dpr) - (float)sl->maxYPx) * invDpr;
                    gi.bounds[2] = (float)sl->pxW * invDpr;
                    gi.bounds[3] = (float)sl->pxH * invDpr;
                } else {
                    gi.bounds[0] = drawX + (float)sl->minXPx * invDpr * tScale;
                    gi.bounds[1] = drawBaseY - (float)sl->maxYPx * invDpr * tScale;
                    gi.bounds[2] = (float)sl->pxW * invDpr * tScale;
                    gi.bounds[3] = (float)sl->pxH * invDpr * tScale;
                }
                gi.fill[0] = sl->u0; gi.fill[1] = sl->v0; gi.fill[2] = sl->u1; gi.fill[3] = sl->v1;
                gi.borderColor[0] = sl->tinted ? r : 1.0f; gi.borderColor[1] = sl->tinted ? g : 1.0f;
                gi.borderColor[2] = sl->tinted ? b : 1.0f; gi.borderColor[3] = a;
                gi.borders[0] = sl->tinted ? 1.0f : 0.0f; gi.borders[1] = 1.0f;
                gi.extra[1] = carafe_atlas_page_mode(sl->page);
                gi.clip[0] = cx; gi.clip[1] = cy; gi.clip[2] = cw; gi.clip[3] = ch;
                carafe_push_uber(&_instBuf, ioInstCount, &_instCap, &ent->batches, ioBatchCount, &ent->batchCap, ioCurBatchImgIdx, &gi, -1, ent->curOc);
            }
        }
        free(gHeap);
        free(pHeap);
    }
}

- (int32_t)packOps:(const int32_t *)ops startOi:(int32_t)startOi endOi:(int32_t)endOi
              f32s:(const float *)f32s f32Count:(int32_t)f32Count startFi:(int32_t *)ioFi
              i32s:(const int32_t *)i32s i32Count:(int32_t)i32Count startIi:(int32_t *)ioIi
              strs:(NSArray<NSString *> *)strs dpr:(float)dpr layer:(CarafeMetalLayer *)ent {
    int32_t fi = *ioFi, ii = *ioIi, instCount = 0, batchCount = 0, curBatchImgIdx = -1;
    int32_t strCount = (int32_t)strs.count;
    [ent->imgTexs removeAllObjects];
    ent->curOc[0] = ent->curOc[1] = ent->curOc[2] = ent->curOc[3] = 0.0f;
    float invDpr = dpr > 0.0f ? (1.0f / dpr) : 1.0f;

    for (int32_t oi = startOi; oi < endOi; oi++) {
        int32_t op = ops[oi];
        if (op == 1 && fi + 22 <= f32Count) {
            UberInstCPU q; memset(&q, 0, sizeof(q));
            memcpy(q.bounds, &f32s[fi], 16); memcpy(q.fill, &f32s[fi + 4], 16);
            memcpy(q.borderColor, &f32s[fi + 8], 16); memcpy(q.borders, &f32s[fi + 12], 16);
            float qf = f32s[fi + 17];
            q.extra[0] = f32s[fi + 16]; q.extra[1] = qf == -3.0f ? -3.0f : (qf < -1.5f) ? -2.0f : ((qf < -0.5f) ? -1.0f : 0.0f);
            memcpy(q.clip, &f32s[fi + 18], 16);
            carafe_push_uber(&_instBuf, &instCount, &_instCap, &ent->batches, &batchCount, &ent->batchCap, &curBatchImgIdx, &q, -1, ent->curOc);
            fi += 22;
        } else if (op == 2 && fi + 13 <= f32Count && ii + 3 <= i32Count) {
            float tx = f32s[fi], ty = f32s[fi + 1], tScale = (f32s[fi + 2] > 0.001f) ? f32s[fi + 2] : 1.0f, sz = f32s[fi + 3];
            float r = f32s[fi + 4], g = f32s[fi + 5], b = f32s[fi + 6], a = f32s[fi + 7];
            float cx = f32s[fi + 8], cy = f32s[fi + 9], cw = f32s[fi + 10], ch = f32s[fi + 11];
            float ls = f32s[fi + 12];
            int32_t sid = i32s[ii], fid = i32s[ii + 1], wt = i32s[ii + 2];
            fi += 13; ii += 3;
            if (sid >= 0 && sid < strCount && a > 0.001f) {
                NSString *fullStr = strs[(NSUInteger)sid];
                if (fullStr.length > 0) {
                    [self emitShapedLine:fullStr fid:fid sz:sz wt:wt r:r g:g b:b a:a
                                      tx:tx ty:ty tScale:tScale letterSpacing:ls dpr:dpr invDpr:invDpr cx:cx cy:cy cw:cw ch:ch
                                   layer:ent instCount:&instCount batchCount:&batchCount curBatchImgIdx:&curBatchImgIdx];
                }
            }
        } else if (op == 3 && fi + 13 <= f32Count) {
            float x1 = f32s[fi], y1 = f32s[fi + 1], x2 = f32s[fi + 2], y2 = f32s[fi + 3], th = f32s[fi + 4];
            float dxL = fabsf(x2 - x1), dyL = fabsf(y2 - y1);
            UberInstCPU q; memset(&q, 0, sizeof(q));
            memcpy(q.fill, &f32s[fi + 5], 16); memcpy(q.clip, &f32s[fi + 9], 16);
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
            carafe_push_uber(&_instBuf, &instCount, &_instCap, &ent->batches, &batchCount, &ent->batchCap, &curBatchImgIdx, &q, -1, ent->curOc);
            fi += 13;
        } else if (op == 4 && fi + 14 <= f32Count && ii + 1 <= i32Count) {
            float rad = f32s[fi + 8], alpha = f32s[fi + 9];
            int32_t uid = i32s[ii];
            if (uid >= 0 && uid < strCount && alpha > 0.001f) {
                CarafeImgEntry *ie = [self imageEntryForUrl:strs[(NSUInteger)uid]];
                if (ie && ie.tex && ie.width > 0.0f && ie.height > 0.0f) {
                    int32_t imgIdx = -1;
                    for (NSUInteger ti = 0; ti < ent->imgTexs.count; ti++) if (ent->imgTexs[ti] == ie.tex) { imgIdx = (int32_t)ti; break; }
                    if (imgIdx < 0) { imgIdx = (int32_t)ent->imgTexs.count; [ent->imgTexs addObject:ie.tex]; }
                    UberInstCPU imgInst; memset(&imgInst, 0, sizeof(imgInst));
                    memcpy(imgInst.bounds, &f32s[fi], 16);
                    memcpy(imgInst.fill, &f32s[fi + 4], 16);
                    imgInst.borderColor[3] = alpha; imgInst.extra[0] = rad; imgInst.extra[1] = 3.0f;
                    memcpy(imgInst.clip, &f32s[fi + 10], 16);
                    carafe_push_uber(&_instBuf, &instCount, &_instCap, &ent->batches, &batchCount, &ent->batchCap, &curBatchImgIdx, &imgInst, imgIdx, ent->curOc);
                }
            }
            fi += 14; ii += 1;
        } else if (op == 7 && fi + 13 <= f32Count && ii + 2 <= i32Count) {
            float ix = f32s[fi], iy = f32s[fi + 1], sz = f32s[fi + 2], sw = f32s[fi + 3];
            float r = f32s[fi + 4], g = f32s[fi + 5], b = f32s[fi + 6], a = f32s[fi + 7], vb = f32s[fi + 8];
            float cx = f32s[fi + 9], cy = f32s[fi + 10], cw = f32s[fi + 11], ch = f32s[fi + 12];
            int32_t sid = i32s[ii], flags = i32s[ii + 1];
            fi += 13; ii += 2;
            if (sid >= 0 && sid < strCount && a > 0.001f && sz > 0.0f) {
                CarafeAtlasEntry *e = [self atlasEntryForIconPath:strs[(NSUInteger)sid] sizePx:sz strokePx:sw viewBox:vb flags:flags dpr:dpr];
                if (e) {
                    UberInstCPU gi; memset(&gi, 0, sizeof(gi));
                    gi.bounds[0] = (roundf(ix * dpr) - (float)e.padLPx) * invDpr;
                    gi.bounds[1] = (roundf(iy * dpr) - (float)e.padLPx) * invDpr;
                    gi.bounds[2] = e.logicalW; gi.bounds[3] = e.logicalH;
                    gi.fill[0] = e.u0; gi.fill[1] = e.v0; gi.fill[2] = e.u1; gi.fill[3] = e.v1;
                    gi.borderColor[0] = r; gi.borderColor[1] = g; gi.borderColor[2] = b; gi.borderColor[3] = a;
                    gi.borders[0] = 1.0f; gi.borders[1] = 0.0f; gi.extra[1] = carafe_atlas_page_mode(e.page);
                    gi.clip[0] = cx; gi.clip[1] = cy; gi.clip[2] = cw; gi.clip[3] = ch;
                    carafe_push_uber(&_instBuf, &instCount, &_instCap, &ent->batches, &batchCount, &ent->batchCap, &curBatchImgIdx, &gi, -1, ent->curOc);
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

- (void)uploadLayer:(CarafeMetalLayer *)ent contentGen:(int32_t)gen {
    if (ent->count <= 0) { ent->lastBuf = nil; ent->contentGen = gen; ent->atlasGen = _atlasEvictionGen; return; }
    int slot = ent->ringSlot; ent->ringSlot = (slot + 1) % CARAFE_MAX_IN_FLIGHT;
    size_t needBytes = (size_t)ent->count * sizeof(UberInstCPU);
    if (!ent->ring[slot] || ent->ringCaps[slot] < needBytes) {
        size_t allocBytes = needBytes < 16384u ? 16384u : needBytes * 2u;
        ent->ring[slot] = [_device newBufferWithLength:allocBytes options:MTLResourceStorageModeShared];
        ent->ringCaps[slot] = ent->ring[slot] ? allocBytes : 0;
    }
    if (ent->ring[slot]) memcpy([ent->ring[slot] contents], _instBuf, needBytes);
    ent->lastBuf = ent->ring[slot]; ent->contentGen = gen; ent->atlasGen = _atlasEvictionGen;
}

- (void)saveRawLayer:(CarafeMetalLayer *)ent oi:(int32_t)oi opN:(int32_t)opN fi:(int32_t)fi f32N:(int32_t)f32N ii:(int32_t)ii i32N:(int32_t)i32N {
    free(ent->rawOps); free(ent->rawF32s); free(ent->rawI32s);
    ent->rawOps = NULL; ent->rawF32s = NULL; ent->rawI32s = NULL; ent->rawStrs = nil;
    ent->rawOpCount = opN; ent->rawF32Count = f32N; ent->rawI32Count = i32N;
    if (opN <= 0) return;
    ent->rawOps = (int32_t *)malloc((size_t)opN * sizeof(int32_t)); memcpy(ent->rawOps, &g_ops[oi], (size_t)opN * sizeof(int32_t));
    if (f32N > 0) { ent->rawF32s = (float *)malloc((size_t)f32N * sizeof(float)); memcpy(ent->rawF32s, &g_f32s[fi], (size_t)f32N * sizeof(float)); }
    if (i32N > 0) { ent->rawI32s = (int32_t *)malloc((size_t)i32N * sizeof(int32_t)); memcpy(ent->rawI32s, &g_i32s[ii], (size_t)i32N * sizeof(int32_t)); }
    // Slice rawStrs to only the strings referenced by this layer (remapping rawI32s indices locally)
    int32_t gStrCount = (int32_t)(g_strs ? g_strs.count : 0);
    NSMutableArray<NSString *> *localStrs = [NSMutableArray array];
    if (ent->rawI32s && i32N > 0 && gStrCount > 0) {
        NSMutableDictionary<NSNumber *, NSNumber *> *sidMap = [NSMutableDictionary dictionary];
        int32_t li = 0;
        for (int32_t k = 0; k < opN; k++) {
            int32_t op = ent->rawOps[k];
            int32_t stride = (op == 2) ? 3 : (op == 4) ? 1 : (op == 7) ? 2 : 0;
            if (stride > 0 && li + stride <= i32N) {
                int32_t gSid = ent->rawI32s[li];
                if (gSid >= 0 && gSid < gStrCount) {
                    NSNumber *gk = @(gSid);
                    NSNumber *mapped = sidMap[gk];
                    int32_t lSid;
                    if (mapped) {
                        lSid = mapped.intValue;
                    } else {
                        lSid = (int32_t)localStrs.count;
                        [localStrs addObject:g_strs[(NSUInteger)gSid]];
                        sidMap[gk] = @(lSid);
                    }
                    ent->rawI32s[li] = lSid;
                }
                li += stride;
            }
        }
    }
    ent->rawStrs = localStrs;
}

- (void)repackLayerRaw:(CarafeMetalLayer *)ent dpr:(float)dpr {
    if (!ent->rawOps || ent->rawOpCount <= 0) { ent->atlasGen = _atlasEvictionGen; return; }
    int32_t preEv = _atlasEvictionGen, fi = 0, ii = 0;
    [self packOps:ent->rawOps startOi:0 endOi:ent->rawOpCount f32s:ent->rawF32s f32Count:ent->rawF32Count startFi:&fi
             i32s:ent->rawI32s i32Count:ent->rawI32Count startIi:&ii strs:ent->rawStrs dpr:dpr layer:ent];
    if (_atlasEvictionGen != preEv) {
        fi = 0; ii = 0;
        [self packOps:ent->rawOps startOi:0 endOi:ent->rawOpCount f32s:ent->rawF32s f32Count:ent->rawF32Count startFi:&fi
                 i32s:ent->rawI32s i32Count:ent->rawI32Count startIi:&ii strs:ent->rawStrs dpr:dpr layer:ent];
    }
    [self uploadLayer:ent contentGen:ent->contentGen];
}

- (void)pushFrameLayer:(MetalFrameLayer)fl {
    if (_frameLayerCount >= _frameLayerCap) {
        _frameLayerCap = _frameLayerCap > 0 ? _frameLayerCap * 2 : 16;
        _frameLayers = (MetalFrameLayer *)realloc(_frameLayers, sizeof(MetalFrameLayer) * (size_t)_frameLayerCap);
    }
    _frameLayers[_frameLayerCount++] = fl;
}

- (void)encodeLayer:(id<MTLRenderCommandEncoder>)enc layer:(CarafeMetalLayer *)ent
           boundImg:(id<MTLTexture> __strong *)boundImg
               uni:(const UniformsCPU *)baseUni
               scX:(float)scX scY:(float)scY scW:(float)scW scH:(float)scH shiftY:(float)shiftY {
    if (!ent->lastBuf || ent->batchCount <= 0) return;
    BOOL cullScroll = (scW > 0.0f && scH > 0.0f);
    float scR = scX + scW, scB = scY + scH;
    float cullPad = (baseUni && baseUni->elasticCount >= 0) ? 200.0f : 2.0f;
    BOOL uniOverridden = NO;
    [enc setVertexBuffer:ent->lastBuf offset:0 atIndex:1];
    for (int32_t bi = 0; bi < ent->batchCount; bi++) {
        UberBatchCPU b = ent->batches[bi];
        if (b.count <= 0) continue;
        BOOL hasOc = (b.ocW > 0.0f && b.ocH > 0.0f);
        BOOL matchesSc = cullScroll && hasOc && fabsf(b.ocX - scX) <= 0.5f && fabsf(b.ocY - scY) <= 0.5f
            && fabsf(b.ocW - scW) <= 0.5f && fabsf(b.ocH - scH) <= 0.5f;
        if (cullScroll && !b.hasThumb && (matchesSc || (b.minClipX >= scX - 0.5f && b.minClipY >= scY - 0.5f
            && b.maxClipR <= scR + 0.5f && b.maxClipB <= scB + 0.5f))
            && (b.maxY + shiftY < scY - cullPad || b.minY + shiftY > scB + cullPad)) continue;
        BOOL ocOut = hasOc && (b.minClipY < b.ocY - 0.5f || b.maxClipB > b.ocY + b.ocH + 0.5f);
        if (ocOut && baseUni) {
            UniformsCPU u2 = *baseUni;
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
            [enc setVertexBytes:&u2 length:sizeof(u2) atIndex:0];
            uniOverridden = YES;
        } else if (uniOverridden && baseUni) {
            [enc setVertexBytes:baseUni length:sizeof(*baseUni) atIndex:0];
            uniOverridden = NO;
        }
        id<MTLTexture> wantImg = (b.imgIdx >= 0 && b.imgIdx < (int32_t)ent->imgTexs.count) ? ent->imgTexs[(NSUInteger)b.imgIdx] : _dummyTex;
        if (wantImg != *boundImg) { [enc setFragmentTexture:wantImg atIndex:2]; *boundImg = wantImg; }
        [enc setVertexBufferOffset:(NSUInteger)b.start * sizeof(UberInstCPU) atIndex:1];
        [enc drawPrimitives:MTLPrimitiveTypeTriangleStrip vertexStart:0 vertexCount:4 instanceCount:(NSUInteger)b.count];
    }
    if (uniOverridden && baseUni) [enc setVertexBytes:baseUni length:sizeof(*baseUni) atIndex:0];
}

- (void)submitTarget:(id<MTLTexture>)target drawable:(id<CAMetalDrawable>)drawable
             bgColor:(uint32_t)bgColor w:(float)w h:(float)h dpr:(float)dpr
         compScroll:(BOOL)compScroll clipX:(float)cx clipY:(float)cy clipW:(float)cw clipH:(float)ch
             deltaY:(float)dy thumbY:(float)ty inOverlay:(BOOL)inOv
            elastic:(const CarafeElasticState *)elastic syncTransaction:(BOOL)syncTx {
    MTLRenderPassDescriptor *pass = [MTLRenderPassDescriptor renderPassDescriptor];
    pass.colorAttachments[0].texture = target;
    pass.colorAttachments[0].loadAction = MTLLoadActionClear;
    pass.colorAttachments[0].storeAction = MTLStoreActionStore;
    pass.colorAttachments[0].clearColor = MTLClearColorMake(
        ((bgColor >> 24) & 0xFF) / 255.0, ((bgColor >> 16) & 0xFF) / 255.0,
        ((bgColor >> 8) & 0xFF) / 255.0, (bgColor & 0xFF) / 255.0);

    id<MTLCommandBuffer> cmd = [_queue commandBuffer];
    if (!cmd) { dispatch_semaphore_signal(_inFlightSem); return; }
    id<MTLRenderCommandEncoder> enc = [cmd renderCommandEncoderWithDescriptor:pass];
    [enc setRenderPipelineState:_uberPipe];
    [enc setFragmentSamplerState:_sampler atIndex:0];
    [enc setFragmentTexture:(_atlasTex[0] ?: _dummyTex) atIndex:0];
    [enc setFragmentTexture:(_atlasTex[1] ?: _dummyTex) atIndex:1];
    [enc setFragmentTexture:_dummyTex atIndex:2];
    [enc setFragmentTexture:(_atlasTex[2] ?: _dummyTex) atIndex:3];

    float bgR = ((bgColor >> 24) & 0xFF) / 255.0f;
    float bgG = ((bgColor >> 16) & 0xFF) / 255.0f;
    float bgB = ((bgColor >> 8) & 0xFF) / 255.0f;
    float bgLum = bgR * 0.299f + bgG * 0.587f + bgB * 0.114f;
    UniformsCPU uniFrag;
    memset(&uniFrag, 0, sizeof(uniFrag));
    uniFrag.viewport[0] = w; uniFrag.viewport[1] = h;
    uniFrag.dpr = dpr; uniFrag.textGamma = 1.0f; uniFrag.bgLum = bgLum;
    uniFrag.layerXf[2] = 1.0f; uniFrag.layerXf[3] = 1.0f;
    uniFrag.elasticCount = -1;
    [enc setFragmentBytes:&uniFrag length:sizeof(uniFrag) atIndex:0];
    id<MTLTexture> boundImg = _dummyTex;
    float invDpr = dpr > 0.0f ? (1.0f / dpr) : 1.0f;
    BOOL isCompSlide = compScroll && inOv && cw < -0.5f;
    float scR = cx + cw, scB = cy + ch;
    BOOL hasPromOwner = NO;
    if (compScroll && !isCompSlide) {
        for (int32_t j = 0; j < _frameLayerCount; j++) {
            if (carafe_metal_match_prom_owner(_frameLayers[j], inOv, cx, cy, scR, scB)) {
                hasPromOwner = YES;
                break;
            }
        }
    }

    for (int32_t i = 0; i < _frameLayerCount; i++) {
        MetalFrameLayer fl = _frameLayers[i];
        CarafeMetalLayer *ent = _layers[@(fl.layerId)];
        if (!ent || fl.op <= 0.001f || ent->count <= 0 || !ent->lastBuf) continue;
        float scX = fl.scX, scY = fl.scY, scW = fl.scW, scH = fl.scH, shX = fl.shX, shY = fl.shY;
        const CarafeElasticState *layerElastic = NULL;
        BOOL isOvSlide = (fl.layerId == 1 || fl.layerId >= 16 || fl.layerId == 2) && (fl.flags & 8) != 0;
        if (isOvSlide) { scX = 0.0f; scY = 0.0f; scW = -1.0f; scH = h; }
        BOOL hasSc = ((fl.flags & 2) != 0) || isOvSlide;
        if (compScroll) {
            BOOL layerInOv = (fl.layerId == 1) || ((fl.layerId >= 16 || fl.layerId == 2) && (fl.flags & 64) != 0);
            if (layerInOv == inOv) {
                isOvSlide = NO; hasSc = NO; scX = scY = scW = scH = shX = shY = 0;
                if (isCompSlide && (fl.layerId == 1 || fl.layerId >= 16 || fl.layerId == 2)) { isOvSlide = YES; hasSc = YES; scW = -1; scH = h; shX = dy; shY = ty; }
                else if (!isCompSlide && !hasPromOwner && (fl.layerId == 0 || fl.layerId == 1)) { hasSc = YES; scX = cx; scY = cy; scW = cw; scH = ch; shX = dy; shY = ty; layerElastic = elastic; }
                else if (!isCompSlide && hasPromOwner && carafe_metal_match_prom_owner(fl, inOv, cx, cy, scR, scB)) {
                    hasSc = YES; scX = cx; scY = cy; scW = cw; scH = ch; shX = dy; shY = ty; layerElastic = elastic;
                }
                else if (!isCompSlide && (fl.layerId >= 16 || fl.layerId == 2) && (fl.flags & 32) != 0 && fl.cx >= cx - 0.5f && fl.cy >= cy - 0.5f && fl.cx + fl.cw <= scR + 0.5f && fl.cy + fl.ch <= scB + 0.5f) {
                    float eDy = (elastic && elastic->active) ? carafe_sample_elastic_dy(elastic, (fl.by + fl.bh * 0.5f) * fl.sc + fl.ty + dy) : 0.0f;
                    hasSc = YES; scX = cx; scY = cy; scW = cw; scH = ch; shX = dy + eDy; shY = ty;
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
        uni.dpr = dpr; uni.textGamma = 1.0f;
        uni.scrollClip[0] = hasSc ? scX : 0.0f; uni.scrollClip[1] = hasSc ? scY : 0.0f;
        uni.scrollClip[2] = hasSc ? scW : 0.0f; uni.scrollClip[3] = hasSc ? scH : 0.0f;
        uni.scrollShift[0] = snapShX; uni.scrollShift[1] = hasSc ? snapShY : 0.0f;
        uni.bgLum = bgLum; uni.scrollChild = (fl.flags & 32) ? 1.0f : 0.0f;
        uni.layerXf[0] = snapTx; uni.layerXf[1] = snapTy; uni.layerXf[2] = fl.sc; uni.layerXf[3] = fl.op;
        uni.layerClip[0] = lcw > 0.0f ? fl.cx : 0.0f; uni.layerClip[1] = lcw > 0.0f ? fl.cy : 0.0f;
        uni.layerClip[2] = lcw; uni.layerClip[3] = lcw > 0.0f ? fl.ch : 0.0f;
        carafe_pack_elastic_uniforms(&uni, (hasSc && scW > 0.0f) ? layerElastic : NULL);
        [enc setVertexBytes:&uni length:sizeof(uni) atIndex:0];
        BOOL cullSc = hasSc && scW > 0.0f;
        [self encodeLayer:enc layer:ent boundImg:&boundImg uni:&uni scX:(cullSc ? scX : 0) scY:(cullSc ? scY : 0)
                      scW:(cullSc ? scW : 0) scH:(cullSc ? scH : 0) shiftY:(cullSc ? snapShX : 0)];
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
    [cmd addCompletedHandler:^(id<MTLCommandBuffer> cb) { (void)cb; dispatch_semaphore_signal(sem); }];
    for (int p = 0; p < CARAFE_ATLAS_PAGES; p++) {
        if (_pageUsed[p]) _pageLastCmd[p] = cmd;
    }
    if (drawable) {
        if (syncTx) { _lastCmd = cmd; [cmd commit]; [cmd waitUntilScheduled]; [drawable present]; }
        else { [cmd presentDrawable:drawable]; _lastCmd = cmd; [cmd commit]; }
    } else { _lastCmd = nil; [cmd commit]; [cmd waitUntilCompleted]; }
}

- (BOOL)canCompScroll:(BOOL)inOverlay {
    if (_uploadedFrameSeq != g_frame_seq && g_op_count > 0 && _lastW > 0.0f) return YES;
    CarafeMetalLayer *ent = _layers[inOverlay ? @(1) : @(0)];
    if (ent && ent->count > 0 && ent->lastBuf != nil && ent->batchCount > 0) return YES;
    for (int32_t i = 0; i < _frameLayerCount; i++) {
        MetalFrameLayer fl = _frameLayers[i];
        BOOL layerInOv = (fl.layerId == 1) || (fl.layerId >= 16 && (fl.flags & 64) != 0);
        if (fl.layerId >= 16 && layerInOv == inOverlay && ((fl.flags & 128) != 0 || (inOverlay && (fl.flags & 8) != 0))) {
            CarafeMetalLayer *pe = _layers[@(fl.layerId)];
            if (pe && pe->count > 0 && pe->lastBuf != nil && pe->batchCount > 0) return YES;
        }
    }
    return NO;
}

- (void)uploadCapturedFrameW:(float)w h:(float)h dpr:(float)dpr {
    _frameCounter++; _frameLayerCount = 0;
    BOOL sameVp = fabsf(w - _lastW) < 0.01f && fabsf(h - _lastH) < 0.01f && fabsf(dpr - _lastDpr) < 0.01f;
    if (g_op_count > 0 && g_ops[0] == 6) {
        int32_t oi = 0, fi = 0, ii = 0;
        while (oi < g_op_count && g_ops[oi] == 6 && fi + 20 <= g_f32_count && ii + 6 <= g_i32_count) {
            MetalFrameLayer fl = {
                g_i32s[ii], g_i32s[ii + 5],
                g_f32s[fi + 0], g_f32s[fi + 1], g_f32s[fi + 2], g_f32s[fi + 3],
                g_f32s[fi + 4], g_f32s[fi + 5], g_f32s[fi + 6], g_f32s[fi + 7],
                g_f32s[fi + 10], g_f32s[fi + 11], g_f32s[fi + 12], g_f32s[fi + 13],
                g_f32s[fi + 14], g_f32s[fi + 15], g_f32s[fi + 16], g_f32s[fi + 17], g_f32s[fi + 18], g_f32s[fi + 19]
            };
            int32_t contentGen = g_i32s[ii + 1], pOpN = g_i32s[ii + 2], pF32N = g_i32s[ii + 3], pI32N = g_i32s[ii + 4];
            oi += 1; fi += 20; ii += 6;
            CarafeMetalLayer *ent = [self layerForId:fl.layerId];
            ent->lastFrame = _frameCounter;
            BOOL isCached = (fl.flags & 1) != 0;
            if (isCached || (sameVp && ent->contentGen == contentGen && ent->atlasGen == _atlasEvictionGen)) {
                if (ent->atlasGen != _atlasEvictionGen) {
                    if (ent->contentGen < 0) ent->contentGen = contentGen;
                    [self repackLayerRaw:ent dpr:dpr];
                }
                if (!isCached) { oi += pOpN; fi += pF32N; ii += pI32N; }
            } else {
                int32_t endOi = (oi + pOpN < g_op_count) ? (oi + pOpN) : g_op_count;
                int32_t endFi = (fi + pF32N < g_f32_count) ? (fi + pF32N) : g_f32_count;
                int32_t endIi = (ii + pI32N < g_i32_count) ? (ii + pI32N) : g_i32_count;
                [self saveRawLayer:ent oi:oi opN:(endOi - oi) fi:fi f32N:(endFi - fi) ii:ii i32N:(endIi - ii)];
                int32_t preEv = _atlasEvictionGen, pfi = fi, pii = ii;
                [self packOps:g_ops startOi:oi endOi:endOi f32s:g_f32s f32Count:g_f32_count startFi:&pfi
                         i32s:g_i32s i32Count:g_i32_count startIi:&pii strs:g_strs dpr:dpr layer:ent];
                if (_atlasEvictionGen != preEv) {
                    pfi = fi; pii = ii;
                    [self packOps:g_ops startOi:oi endOi:endOi f32s:g_f32s f32Count:g_f32_count startFi:&pfi
                             i32s:g_i32s i32Count:g_i32_count startIi:&pii strs:g_strs dpr:dpr layer:ent];
                }
                [self uploadLayer:ent contentGen:contentGen];
                oi = endOi; fi = endFi; ii = endIi;
            }
            [self pushFrameLayer:fl];
        }
        for (int pass = 0; pass < 2; pass++) {
            BOOL repacked = NO;
            for (int32_t i = 0; i < _frameLayerCount; i++) {
                CarafeMetalLayer *ent = _layers[@(_frameLayers[i].layerId)];
                if (ent && ent->atlasGen != _atlasEvictionGen) {
                    [self repackLayerRaw:ent dpr:dpr];
                    repacked = YES;
                }
            }
            if (!repacked) break;
        }
        if ((_frameCounter & 63u) == 0) {
            NSMutableArray<NSNumber *> *stale = nil;
            for (NSNumber *k in _layers) {
                CarafeMetalLayer *e = _layers[k];
                if (e->layerId >= 16 && _frameCounter - e->lastFrame > 60) { if (!stale) stale = [NSMutableArray array]; [stale addObject:k]; }
            }
            if (stale) [_layers removeObjectsForKeys:stale];
        }
    }
    _lastBgColor = g_bg_color; _lastW = w; _lastH = h; _lastDpr = dpr;
    _uploadedFrameSeq = g_frame_seq;
    _replay.active = NO;
    _replay.elastic.active = NO;
}

- (BOOL)renderCompScrollIntoTexture:(id<MTLTexture>)target drawable:(id<CAMetalDrawable>)drawable
                              clipX:(float)cx clipY:(float)cy clipW:(float)cw clipH:(float)ch
                             deltaY:(float)dy thumbY:(float)ty inOverlay:(BOOL)inOv {
    if (!target || !_uberPipe || ![self canCompScroll:inOv]) return NO;
    @autoreleasepool {
        dispatch_semaphore_wait(_inFlightSem, DISPATCH_TIME_FOREVER);
        if (_uploadedFrameSeq != g_frame_seq && g_op_count > 0 && _lastW > 0.0f) [self uploadCapturedFrameW:_lastW h:_lastH dpr:_lastDpr];
        if (![self canCompScroll:inOv]) { dispatch_semaphore_signal(_inFlightSem); return NO; }
        memset(&_replay, 0, sizeof(_replay));
        _replay.active = YES; _replay.overlay = inOv;
        _replay.x = cx; _replay.y = cy; _replay.w = cw; _replay.h = ch; _replay.dy = dy; _replay.thumb = ty;
        _replay.elastic.active = NO;
        [self submitTarget:target drawable:drawable bgColor:_lastBgColor w:_lastW h:_lastH dpr:_lastDpr
                compScroll:YES clipX:cx clipY:cy clipW:cw clipH:ch deltaY:dy thumbY:ty inOverlay:inOv
                   elastic:NULL syncTransaction:NO];
        return YES;
    }
}

- (BOOL)renderCompElasticScrollIntoTexture:(id<MTLTexture>)target drawable:(id<CAMetalDrawable>)drawable
                                     clipX:(float)cx clipY:(float)cy clipW:(float)cw clipH:(float)ch
                                    deltaY:(float)dy thumbY:(float)ty inOverlay:(BOOL)inOv
                                     bands:(const float *)bands bandCount:(int32_t)bandCount tailDy:(float)tailDy {
    if (!target || !_uberPipe || ![self canCompScroll:inOv]) return NO;
    if (bandCount < 0) return NO;
    if (bandCount > CARAFE_MAX_ELASTIC_BANDS) bandCount = CARAFE_MAX_ELASTIC_BANDS;
    if (bandCount > 0 && !bands) return NO;
    @autoreleasepool {
        dispatch_semaphore_wait(_inFlightSem, DISPATCH_TIME_FOREVER);
        if (_uploadedFrameSeq != g_frame_seq && g_op_count > 0 && _lastW > 0.0f) [self uploadCapturedFrameW:_lastW h:_lastH dpr:_lastDpr];
        if (![self canCompScroll:inOv]) { dispatch_semaphore_signal(_inFlightSem); return NO; }
        memset(&_replay, 0, sizeof(_replay));
        _replay.active = YES; _replay.overlay = inOv;
        _replay.x = cx; _replay.y = cy; _replay.w = cw; _replay.h = ch; _replay.dy = dy; _replay.thumb = ty;
        _replay.elastic.active = YES;
        _replay.elastic.count = bandCount;
        _replay.elastic.tailDy = tailDy;
        if (bandCount > 0) memcpy(_replay.elastic.bands, bands, (size_t)bandCount * 2u * sizeof(float));
        [self submitTarget:target drawable:drawable bgColor:_lastBgColor w:_lastW h:_lastH dpr:_lastDpr
                compScroll:YES clipX:cx clipY:cy clipW:cw clipH:ch deltaY:dy thumbY:ty inOverlay:inOv
                   elastic:&_replay.elastic syncTransaction:NO];
        return YES;
    }
}

- (void)setViewportW:(float)w h:(float)h dpr:(float)dpr {
    _viewW = w; _viewH = h; _viewDpr = dpr;
}

- (BOOL)matchesViewportW:(float)w h:(float)h dpr:(float)dpr {
    return fabsf(_lastW - w) < 0.01f && fabsf(_lastH - h) < 0.01f && fabsf(_lastDpr - dpr) < 0.01f;
}

// Synchronously ingest every `carafe_host_present` frame into retained Metal layers
// (matching WebGL `carafe.js`) so a dropped drawable or multi-step frame loop can never
// lose an inline layer payload before the next frame emits `LAYER_FLAG_CACHED`.
- (void)ingestCapturedFrame {
    float w = (_viewW > 0.0f) ? _viewW : _lastW;
    float h = (_viewH > 0.0f) ? _viewH : _lastH;
    float dpr = (_viewDpr > 0.0f) ? _viewDpr : _lastDpr;
    if (!_uberPipe || w <= 0.0f || h <= 0.0f || dpr <= 0.0f || g_op_count <= 0) return;
    if (_uploadedFrameSeq == g_frame_seq && fabsf(_lastW - w) < 0.01f && fabsf(_lastH - h) < 0.01f && fabsf(_lastDpr - dpr) < 0.01f) return;
    @autoreleasepool {
        dispatch_semaphore_wait(_inFlightSem, DISPATCH_TIME_FOREVER);
        if (_uploadedFrameSeq != g_frame_seq || fabsf(_lastW - w) >= 0.01f || fabsf(_lastH - h) >= 0.01f || fabsf(_lastDpr - dpr) >= 0.01f) {
            [self uploadCapturedFrameW:w h:h dpr:dpr];
        }
        dispatch_semaphore_signal(_inFlightSem);
    }
}

- (void)renderIntoTexture:(id<MTLTexture>)target logicalW:(float)w logicalH:(float)h dpr:(float)dpr {
    [self renderIntoTexture:target drawable:nil logicalW:w logicalH:h dpr:dpr syncTransaction:NO];
}

- (void)renderIntoTexture:(id<MTLTexture>)target drawable:(id<CAMetalDrawable>)drawable logicalW:(float)w logicalH:(float)h dpr:(float)dpr {
    [self renderIntoTexture:target drawable:drawable logicalW:w logicalH:h dpr:dpr syncTransaction:NO];
}

- (void)renderIntoTexture:(id<MTLTexture>)target drawable:(id<CAMetalDrawable>)drawable logicalW:(float)w logicalH:(float)h dpr:(float)dpr syncTransaction:(BOOL)syncTx {
    if (!target || !_uberPipe) return;
    _viewW = w; _viewH = h; _viewDpr = dpr;
    @autoreleasepool {
        dispatch_semaphore_wait(_inFlightSem, DISPATCH_TIME_FOREVER);
        // layoutSubviews and AppKit may request another drawable without
        // a new command stream. Re-decoding it would restore pre-replay uniforms.
        if (_uploadedFrameSeq != g_frame_seq || _lastW != w || _lastH != h || _lastDpr != dpr) {
            [self uploadCapturedFrameW:w h:h dpr:dpr];
        }
        [self submitTarget:target drawable:drawable bgColor:_lastBgColor w:w h:h dpr:dpr
                compScroll:_replay.active clipX:_replay.x clipY:_replay.y clipW:_replay.w clipH:_replay.h
                deltaY:_replay.dy thumbY:_replay.thumb inOverlay:_replay.overlay
                   elastic:(_replay.active && _replay.elastic.active ? &_replay.elastic : NULL)
           syncTransaction:syncTx];
    }
}
@end

static void carafe_metal_ingest_captured_frame(void) {
    CarafeMetalRenderer *r = g_active_metal_renderer;
    if (r) [r ingestCapturedFrame];
}

static inline CGSize carafe_metal_pixel_size(CGSize sz, CGFloat dpr) {
    return CGSizeMake(fmax(1.0, round(sz.width * dpr)), fmax(1.0, round(sz.height * dpr)));
}

static inline id<CAMetalDrawable> carafe_metal_next_drawable(CAMetalLayer *ml, CGSize sz, CGFloat dpr, CGFloat *lastDpr) {
    CGSize wantSize = carafe_metal_pixel_size(sz, dpr);
    if (fabs(ml.contentsScale - dpr) > 0.001) ml.contentsScale = dpr;
    if (!CGSizeEqualToSize(ml.drawableSize, wantSize)) ml.drawableSize = wantSize;
    *lastDpr = dpr;
    return [ml nextDrawable];
}

static inline int32_t carafe_metal_present_scroll(
    CarafeMetalRenderer *renderer, CAMetalLayer *ml, CGSize sz, CGFloat dpr, CGFloat *lastDpr,
    BOOL *presentedFlag, float cx, float cy, float cw, float ch, float dy, float ty, int32_t inOv
) {
    if (sz.width <= 0 || sz.height <= 0 || !renderer || ![renderer canCompScroll:(inOv != 0)]) return 0;
#if !CARAFE_IOS
    if (ml.presentsWithTransaction) return 0;
#endif
    if (![renderer matchesViewportW:(float)sz.width h:(float)sz.height dpr:(float)dpr]) return 0;
    CGSize wantSize = carafe_metal_pixel_size(sz, dpr);
    id<CAMetalDrawable> drawable = carafe_metal_next_drawable(ml, sz, dpr, lastDpr);
    if (!drawable) return 0;
    if (drawable.texture.width != (NSUInteger)wantSize.width ||
        drawable.texture.height != (NSUInteger)wantSize.height) {
        return 0;
    }
    if ([renderer renderCompScrollIntoTexture:drawable.texture drawable:drawable
                                        clipX:cx clipY:cy clipW:cw clipH:ch
                                       deltaY:dy thumbY:ty inOverlay:(inOv != 0)]) {
        *presentedFlag = YES;
        return 1;
    }
    return 0;
}

static inline int32_t carafe_metal_present_elastic_scroll(
    CarafeMetalRenderer *renderer, CAMetalLayer *ml, CGSize sz, CGFloat dpr, CGFloat *lastDpr,
    BOOL *presentedFlag, float cx, float cy, float cw, float ch, float dy, float ty, int32_t inOv,
    const float *bands, int32_t bandCount, float tailDy
) {
    if (sz.width <= 0 || sz.height <= 0 || !renderer || ![renderer canCompScroll:(inOv != 0)]) return 0;
#if !CARAFE_IOS
    if (ml.presentsWithTransaction) return 0;
#endif
    if (![renderer matchesViewportW:(float)sz.width h:(float)sz.height dpr:(float)dpr]) return 0;
    CGSize wantSize = carafe_metal_pixel_size(sz, dpr);
    id<CAMetalDrawable> drawable = carafe_metal_next_drawable(ml, sz, dpr, lastDpr);
    if (!drawable) return 0;
    if (drawable.texture.width != (NSUInteger)wantSize.width ||
        drawable.texture.height != (NSUInteger)wantSize.height) {
        return 0;
    }
    if ([renderer renderCompElasticScrollIntoTexture:drawable.texture drawable:drawable
                                               clipX:cx clipY:cy clipW:cw clipH:ch
                                              deltaY:dy thumbY:ty inOverlay:(inOv != 0)
                                               bands:bands bandCount:bandCount tailDy:tailDy]) {
        *presentedFlag = YES;
        return 1;
    }
    return 0;
}
