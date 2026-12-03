// Carafe Native macOS GPU Host (`host/apple/carafe_macos.m`)
//
// Zero-dependency Apple Metal + CoreText + AppKit host implementing Carafe's
// unified 4-primitive GPU DisplayList (`OP_QUAD` SDF rounded rects + independent 4-side borders,
// `OP_TEXT` CoreText RGBA8 GPU Glyph Atlas, `OP_LINE` crisp strokes, hardware clip discard),
// full `NSTextInputClient` CJK IME, and offscreen Retina Metal `--shot` PNG capture.

#import <Cocoa/Cocoa.h>
#import <Metal/Metal.h>
#import <QuartzCore/QuartzCore.h>
#import <CoreText/CoreText.h>
#import <ImageIO/ImageIO.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#include <math.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <stdio.h>

// ============================================================================
// Sidra Runtime & Exported Carafe App Entry Points
// ============================================================================

extern void gc_init_with_stack(int64_t heap_words, void *stack_anchor);
extern void gc_enable_generational(void);
extern void *gc_alloc_atomic(int64_t bytes);
extern void __sidra_carafe_boot(void);

extern void    carafe_init(double w, double h, void *fv);
extern uint8_t carafe_step_frame(double w, double h, void *fv);
extern void    carafe_pointer_move(double x, double y, void *fv);
extern void    carafe_pointer_down(double x, double y, void *fv);
extern void    carafe_pointer_up(double x, double y, void *fv);
extern void    carafe_scroll_wheel(double x, double y, double dx, double dy, void *fv);
extern void    carafe_key_down(const char *key, uint8_t shift, uint8_t cmd, void *fv);
extern void    carafe_text_input(const char *txt, void *fv);
extern void    carafe_ime_preedit(const char *pre, void *fv);
extern void    carafe_ime_commit(const char *txt, void *fv);
extern void    carafe_blur(void *fv);

static const char *sdr_dup_cstr(const char *src) {
    if (!src) src = "";
    size_t len = strlen(src);
    char *dst = (char *)gc_alloc_atomic((int64_t)(len + 1));
    memcpy(dst, src, len + 1);
    return dst;
}

// ============================================================================
// CoreText Font Cache & Exact Shaping Measurement (`carafe_host_measure_text`)
// ============================================================================

static NSFont *carafe_nsfont(int32_t familyId, float sizePx, int32_t weight) {
    static NSMutableDictionary<NSNumber *, NSFont *> *cache = nil;
    if (!cache) cache = [[NSMutableDictionary alloc] init];
    uint32_t szKey = (uint32_t)llroundf(sizePx * 4.0f);
    uint64_t key = (((uint64_t)(familyId & 0xFF)) << 44)
                 | (((uint64_t)(weight & 0xFFF)) << 32)
                 | (uint64_t)szKey;
    NSNumber *keyObj = @(key);
    NSFont *cached = cache[keyObj];
    if (cached) return cached;

    NSFontWeight w = NSFontWeightRegular;
    if (weight >= 700) w = NSFontWeightBold;
    else if (weight >= 600) w = NSFontWeightSemibold;
    else if (weight >= 500) w = NSFontWeightMedium;

    NSFont *f = (familyId == 1)
        ? [NSFont monospacedSystemFontOfSize:(CGFloat)sizePx weight:w]
        : [NSFont systemFontOfSize:(CGFloat)sizePx weight:w];
    if (f && cache.count < 256) cache[keyObj] = f;
    return f;
}

float carafe_host_measure_text(const char *text, int32_t fontFamilyId, float sizePx, int32_t weight) {
    if (!text || text[0] == '\0') return 0.0f;
    @autoreleasepool {
        NSString *ns = [NSString stringWithUTF8String:text];
        if (!ns || ns.length == 0) return 0.0f;
        NSFont *font = carafe_nsfont(fontFamilyId, sizePx, weight);
        NSDictionary *attrs = @{ (id)kCTFontAttributeName: font };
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

static NSView  *g_active_view = nil;
static NSRect   g_ime_rect = { {0, 0}, {0, 0} };
static BOOL     g_ime_active = NO;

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
        const char *s = src_strs[i];
        [g_strs addObject:(s ? ([NSString stringWithUTF8String:s] ?: @"") : @"")];
    }
    g_bg_color = (uint32_t)bg_color;
}

void carafe_host_set_cursor(const char *cursor) {
    if (!g_active_view || !cursor) return;
    if (strcmp(cursor, "pointer") == 0) [[NSCursor pointingHandCursor] set];
    else if (strcmp(cursor, "text") == 0) [[NSCursor IBeamCursor] set];
    else if (strcmp(cursor, "not-allowed") == 0) [[NSCursor operationNotAllowedCursor] set];
    else [[NSCursor arrowCursor] set];
}

void carafe_host_focus_ime(int32_t inputId, const char *text, float x, float y, float w, float h) {
    (void)inputId; (void)text;
    g_ime_rect = NSMakeRect(x, y, w, h);
    g_ime_active = YES;
}

void carafe_host_blur_ime(void) {
    g_ime_active = NO;
}

// ============================================================================
// Metal Shaders (SDF Rounded Quad + 4-Side Borders & CoreText Glyph Atlas)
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
"struct QuadInstance {\n"
"    float4 bounds;      // x, y, w, h\n"
"    float4 fill;        // r, g, b, a\n"
"    float4 borderColor; // r, g, b, a\n"
"    float4 borders;     // top, right, bottom, left\n"
"    float2 extra;       // radius, flags\n"
"    float2 _pad;\n"
"    float4 clip;        // cx, cy, cw, ch\n"
"};\n"
"\n"
"struct QuadOut {\n"
"    float4 pos [[position]];\n"
"    float2 localPos;\n"
"    float2 screenPos;\n"
"    float4 bounds;\n"
"    float4 fill;\n"
"    float4 borderColor;\n"
"    float4 borders;\n"
"    float  radius;\n"
"    float4 clip;\n"
"};\n"
"\n"
"vertex QuadOut quad_vs(\n"
"    uint vid [[vertex_id]],\n"
"    uint iid [[instance_id]],\n"
"    constant Uniforms &u [[buffer(0)]],\n"
"    constant QuadInstance *insts [[buffer(1)]]\n"
") {\n"
"    QuadInstance q = insts[iid];\n"
"    float2 corner = float2((vid == 1 || vid == 4 || vid == 5) ? 1.0 : 0.0,\n"
"                           (vid == 2 || vid == 3 || vid == 5) ? 1.0 : 0.0);\n"
"    // Expand by 1px for crisp outer anti-aliasing\n"
"    float2 pad = float2(1.0, 1.0);\n"
"    float2 p = (q.bounds.xy - pad) + corner * (q.bounds.zw + pad * 2.0);\n"
"    float2 ndc = float2((p.x / u.viewport.x) * 2.0 - 1.0,\n"
"                        1.0 - (p.y / u.viewport.y) * 2.0);\n"
"    QuadOut o;\n"
"    o.pos = float4(ndc, 0.0, 1.0);\n"
"    o.localPos = p - q.bounds.xy;\n"
"    o.screenPos = p;\n"
"    o.bounds = q.bounds;\n"
"    o.fill = q.fill;\n"
"    o.borderColor = q.borderColor;\n"
"    o.borders = q.borders;\n"
"    o.radius = q.extra.x;\n"
"    o.clip = q.clip;\n"
"    return o;\n"
"}\n"
"\n"
"static float sdRoundedBox(float2 p, float2 halfSize, float r) {\n"
"    float cr = clamp(r, 0.0, min(halfSize.x, halfSize.y));\n"
"    float2 q = abs(p) - halfSize + cr;\n"
"    return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - cr;\n"
"}\n"
"\n"
"fragment float4 quad_fs(QuadOut in [[stage_in]], constant Uniforms &u [[buffer(0)]]) {\n"
"    if (in.screenPos.x < in.clip.x || in.screenPos.x > in.clip.x + in.clip.z ||\n"
"        in.screenPos.y < in.clip.y || in.screenPos.y > in.clip.y + in.clip.w) {\n"
"        discard_fragment();\n"
"    }\n"
"    float aa = 0.65 / max(1.0, u.dpr);\n"
"    float2 halfSz = in.bounds.zw * 0.5;\n"
"    float2 centerP = in.localPos - halfSz;\n"
"    float outerD = sdRoundedBox(centerP, halfSz, in.radius);\n"
"    float outerAlpha = 1.0 - smoothstep(-aa, aa, outerD);\n"
"    if (outerAlpha <= 0.001) discard_fragment();\n"
"\n"
"    float4 col = in.fill;\n"
"    float bT = in.borders.x, bR = in.borders.y, bB = in.borders.z, bL = in.borders.w;\n"
"    if (in.borderColor.a > 0.001 && (bT > 0.0 || bR > 0.0 || bB > 0.0 || bL > 0.0)) {\n"
"        float2 innerMin = float2(bL, bT);\n"
"        float2 innerMax = in.bounds.zw - float2(bR, bB);\n"
"        float2 innerSz = max(float2(0.0), innerMax - innerMin);\n"
"        float2 innerHalf = innerSz * 0.5;\n"
"        float2 innerCenter = innerMin + innerHalf;\n"
"        float minB = max(max(bT, bB), max(bL, bR));\n"
"        float innerR = max(0.0, in.radius - minB);\n"
"        float innerD = sdRoundedBox(in.localPos - innerCenter, innerHalf, innerR);\n"
"        float borderMask = smoothstep(-aa, aa, innerD);\n"
"        col = mix(col, in.borderColor, borderMask);\n"
"    }\n"
"    float a = col.a * outerAlpha;\n"
"    return float4(col.rgb * a, a);\n"
"}\n"
"\n"
"struct GlyphInstance {\n"
"    float4 dst;   // x, y, w, h\n"
"    float4 uv;    // u0, v0, u1, v1\n"
"    float4 color; // tint RGBA (alpha used; RGB from premul atlas)\n"
"    float4 clip;  // cx, cy, cw, ch\n"
"};\n"
"\n"
"struct GlyphOut {\n"
"    float4 pos [[position]];\n"
"    float2 uv;\n"
"    float2 screenPos;\n"
"    float4 clip;\n"
"};\n"
"\n"
"vertex GlyphOut glyph_vs(\n"
"    uint vid [[vertex_id]],\n"
"    uint iid [[instance_id]],\n"
"    constant Uniforms &u [[buffer(0)]],\n"
"    constant GlyphInstance *insts [[buffer(1)]]\n"
") {\n"
"    GlyphInstance g = insts[iid];\n"
"    float2 corner = float2((vid == 1 || vid == 4 || vid == 5) ? 1.0 : 0.0,\n"
"                           (vid == 2 || vid == 3 || vid == 5) ? 1.0 : 0.0);\n"
"    float2 p = g.dst.xy + corner * g.dst.zw;\n"
"    float2 ndc = float2((p.x / u.viewport.x) * 2.0 - 1.0,\n"
"                        1.0 - (p.y / u.viewport.y) * 2.0);\n"
"    GlyphOut o;\n"
"    o.pos = float4(ndc, 0.0, 1.0);\n"
"    o.uv = mix(g.uv.xy, g.uv.zw, corner);\n"
"    o.screenPos = p;\n"
"    o.clip = g.clip;\n"
"    return o;\n"
"}\n"
"\n"
"fragment float4 glyph_fs(\n"
"    GlyphOut in [[stage_in]],\n"
"    texture2d<float> atlas [[texture(0)]],\n"
"    sampler smp [[sampler(0)]]\n"
") {\n"
"    if (in.screenPos.x < in.clip.x || in.screenPos.x > in.clip.x + in.clip.z ||\n"
"        in.screenPos.y < in.clip.y || in.screenPos.y > in.clip.y + in.clip.w) {\n"
"        discard_fragment();\n"
"    }\n"
"    return atlas.sample(smp, in.uv);\n"
"}\n";

// ============================================================================
// Metal GPU Renderer + Dynamic CoreText RGBA8 Shelf Atlas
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
    float extra[2];
    float _pad[2];
    float clip[4];
} QuadInstCPU;

typedef struct {
    float dst[4];
    float uv[4];
    float color[4];
    float clip[4];
} GlyphInstCPU;

@interface CarafeAtlasEntry : NSObject
@property (nonatomic) float u0, v0, u1, v1;
@property (nonatomic) float logicalW, logicalH;
@end
@implementation CarafeAtlasEntry
@end

#define ATLAS_SIZE 2048

@interface CarafeMetalRenderer : NSObject {
    id<MTLDevice> _device;
    id<MTLCommandQueue> _queue;
    id<MTLRenderPipelineState> _quadPipe;
    id<MTLRenderPipelineState> _glyphPipe;
    id<MTLSamplerState> _sampler;
    id<MTLTexture> _atlasTex;
    int _shelfX, _shelfY, _shelfH;
    NSMutableDictionary<NSString *, CarafeAtlasEntry *> *_textCache;
    float _cachedDpr;
}
@property (nonatomic, readonly) id<MTLDevice> device;
- (instancetype)initWithDevice:(id<MTLDevice>)device;
- (void)renderIntoTexture:(id<MTLTexture>)target logicalW:(float)w logicalH:(float)h dpr:(float)dpr;
@end

@implementation CarafeMetalRenderer
@synthesize device = _device;

- (instancetype)initWithDevice:(id<MTLDevice>)device {
    self = [super init];
    if (!self) return nil;
    _device = device;
    _queue = [device newCommandQueue];
    _textCache = [[NSMutableDictionary alloc] initWithCapacity:512];
    _cachedDpr = 0.0f;

    NSError *err = nil;
    id<MTLLibrary> lib = [device newLibraryWithSource:kCarafeMetalShaders options:nil error:&err];
    if (!lib) {
        fprintf(stderr, "carafe: Metal shader compile failed: %s\n", err.localizedDescription.UTF8String);
        return nil;
    }

    MTLRenderPipelineDescriptor *qDesc = [[MTLRenderPipelineDescriptor alloc] init];
    qDesc.vertexFunction = [lib newFunctionWithName:@"quad_vs"];
    qDesc.fragmentFunction = [lib newFunctionWithName:@"quad_fs"];
    qDesc.colorAttachments[0].pixelFormat = MTLPixelFormatBGRA8Unorm;
    qDesc.colorAttachments[0].blendingEnabled = YES;
    qDesc.colorAttachments[0].sourceRGBBlendFactor = MTLBlendFactorOne;
    qDesc.colorAttachments[0].destinationRGBBlendFactor = MTLBlendFactorOneMinusSourceAlpha;
    qDesc.colorAttachments[0].sourceAlphaBlendFactor = MTLBlendFactorOne;
    qDesc.colorAttachments[0].destinationAlphaBlendFactor = MTLBlendFactorOneMinusSourceAlpha;
    _quadPipe = [device newRenderPipelineStateWithDescriptor:qDesc error:&err];
    if (!_quadPipe) {
        fprintf(stderr, "carafe: quad pipeline error: %s\n", err.localizedDescription.UTF8String);
        return nil;
    }

    MTLRenderPipelineDescriptor *gDesc = [[MTLRenderPipelineDescriptor alloc] init];
    gDesc.vertexFunction = [lib newFunctionWithName:@"glyph_vs"];
    gDesc.fragmentFunction = [lib newFunctionWithName:@"glyph_fs"];
    gDesc.colorAttachments[0].pixelFormat = MTLPixelFormatBGRA8Unorm;
    gDesc.colorAttachments[0].blendingEnabled = YES;
    gDesc.colorAttachments[0].sourceRGBBlendFactor = MTLBlendFactorOne;
    gDesc.colorAttachments[0].destinationRGBBlendFactor = MTLBlendFactorOneMinusSourceAlpha;
    gDesc.colorAttachments[0].sourceAlphaBlendFactor = MTLBlendFactorOne;
    gDesc.colorAttachments[0].destinationAlphaBlendFactor = MTLBlendFactorOneMinusSourceAlpha;
    _glyphPipe = [device newRenderPipelineStateWithDescriptor:gDesc error:&err];
    if (!_glyphPipe) {
        fprintf(stderr, "carafe: glyph pipeline error: %s\n", err.localizedDescription.UTF8String);
        return nil;
    }

    MTLSamplerDescriptor *sDesc = [[MTLSamplerDescriptor alloc] init];
    sDesc.minFilter = MTLSamplerMinMagFilterLinear;
    sDesc.magFilter = MTLSamplerMinMagFilterLinear;
    _sampler = [device newSamplerStateWithDescriptor:sDesc];

    MTLTextureDescriptor *tDesc = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatBGRA8Unorm
                                                                                     width:ATLAS_SIZE
                                                                                    height:ATLAS_SIZE
                                                                                 mipmapped:NO];
    tDesc.usage = MTLTextureUsageShaderRead;
    _atlasTex = [device newTextureWithDescriptor:tDesc];
    [self resetAtlasWithDpr:2.0f];
    return self;
}

- (void)resetAtlasWithDpr:(float)dpr {
    _shelfX = 2;
    _shelfY = 2;
    _shelfH = 0;
    _cachedDpr = dpr;
    [_textCache removeAllObjects];
}

- (CarafeAtlasEntry *)atlasEntryForText:(NSString *)str
                               familyId:(int32_t)fid
                                 sizePx:(float)sz
                                 weight:(int32_t)wt
                                      r:(float)r g:(float)g b:(float)b a:(float)a
                                    dpr:(float)dpr {
    if (!str || str.length == 0) return nil;
    if (fabsf(dpr - _cachedDpr) > 0.01f) {
        [self resetAtlasWithDpr:dpr];
    }
    uint32_t colKey = (((uint32_t)lrintf(r * 255.0f) & 0xFF) << 24)
                    | (((uint32_t)lrintf(g * 255.0f) & 0xFF) << 16)
                    | (((uint32_t)lrintf(b * 255.0f) & 0xFF) << 8)
                    |  ((uint32_t)lrintf(a * 255.0f) & 0xFF);
    NSString *key = [NSString stringWithFormat:@"%d:%.1f:%d:%08x:%@", fid, sz, wt, colKey, str];
    CarafeAtlasEntry *existing = _textCache[key];
    if (existing) return existing;

    NSFont *font = carafe_nsfont(fid, sz, wt);
    NSColor *nsc = [NSColor colorWithSRGBRed:r green:g blue:b alpha:a];
    NSDictionary *attrs = @{
        (id)kCTFontAttributeName: font,
        (id)kCTForegroundColorAttributeName: (__bridge id)nsc.CGColor,
    };
    NSAttributedString *attr = [[NSAttributedString alloc] initWithString:str attributes:attrs];
    CTLineRef line = CTLineCreateWithAttributedString((__bridge CFAttributedStringRef)attr);
    if (!line) return nil;

    CGFloat ascent = 0, descent = 0, leading = 0;
    double adv = CTLineGetTypographicBounds(line, &ascent, &descent, &leading);
    float logicalW = (float)ceil(adv + 2.0);
    float logicalH = (float)ceil(fmax(sz * 1.42, ascent + descent + 2.0));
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
        [self resetAtlasWithDpr:dpr];
    }

    size_t bytesPerRow = (size_t)pxW * 4;
    uint8_t *buf = (uint8_t *)calloc((size_t)pxH, bytesPerRow);
    CGColorSpaceRef cs = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    CGContextRef cg = CGBitmapContextCreate(buf, (size_t)pxW, (size_t)pxH, 8, bytesPerRow, cs,
                                            kCGImageAlphaPremultipliedFirst | kCGBitmapByteOrder32Little);
    CGColorSpaceRelease(cs);
    if (cg) {
        CGContextSetAllowsAntialiasing(cg, true);
        CGContextSetShouldAntialias(cg, true);
        CGContextSetAllowsFontSmoothing(cg, true);
        CGContextSetShouldSmoothFonts(cg, true);
        CGContextScaleCTM(cg, dpr, dpr);
        // Vertically center baseline inside lineHeight box
        float baselineY = (logicalH - (float)(ascent + descent)) * 0.5f + (float)descent;
        CGContextSetTextPosition(cg, 0.5, baselineY);
        CTLineDraw(line, cg);
        CGContextRelease(cg);

        MTLRegion reg = MTLRegionMake2D((NSUInteger)_shelfX, (NSUInteger)_shelfY, (NSUInteger)pxW, (NSUInteger)pxH);
        [_atlasTex replaceRegion:reg mipmapLevel:0 withBytes:buf bytesPerRow:bytesPerRow];
    }
    free(buf);
    CFRelease(line);

    CarafeAtlasEntry *entry = [[CarafeAtlasEntry alloc] init];
    entry.u0 = (float)_shelfX / (float)ATLAS_SIZE;
    entry.v0 = (float)_shelfY / (float)ATLAS_SIZE;
    entry.u1 = (float)(_shelfX + pxW) / (float)ATLAS_SIZE;
    entry.v1 = (float)(_shelfY + pxH) / (float)ATLAS_SIZE;
    entry.logicalW = logicalW;
    entry.logicalH = logicalH;

    _shelfX += pxW + 2;
    if (pxH > _shelfH) _shelfH = pxH;
    _textCache[key] = entry;
    return entry;
}

- (void)renderIntoTexture:(id<MTLTexture>)target logicalW:(float)w logicalH:(float)h dpr:(float)dpr {
    if (!target || !_quadPipe || !_glyphPipe) return;
    @autoreleasepool {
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
        id<MTLRenderCommandEncoder> enc = [cmd renderCommandEncoderWithDescriptor:pass];
        UniformsCPU uni = { { w, h }, dpr, 0.0f };

        // Walk unified op stream in exact painter's order, batching consecutive quads & glyphs
        int32_t fi = 0, ii = 0;
        __block QuadInstCPU  *qBatch = (QuadInstCPU  *)malloc(sizeof(QuadInstCPU)  * 256);
        __block int32_t       qLen = 0, qCap = 256;
        __block GlyphInstCPU *gBatch = (GlyphInstCPU *)malloc(sizeof(GlyphInstCPU) * 256);
        __block int32_t       gLen = 0, gCap = 256;

        void (^flushQuads)(void) = ^{
            if (qLen <= 0) return;
            [enc setRenderPipelineState:_quadPipe];
            [enc setVertexBytes:&uni length:sizeof(uni) atIndex:0];
            [enc setFragmentBytes:&uni length:sizeof(uni) atIndex:0];
            id<MTLBuffer> buf = [_device newBufferWithBytes:qBatch length:(NSUInteger)qLen * sizeof(QuadInstCPU) options:MTLResourceStorageModeShared];
            [enc setVertexBuffer:buf offset:0 atIndex:1];
            [enc drawPrimitives:MTLPrimitiveTypeTriangle vertexStart:0 vertexCount:6 instanceCount:(NSUInteger)qLen];
            qLen = 0;
        };

        void (^flushGlyphs)(void) = ^{
            if (gLen <= 0) return;
            [enc setRenderPipelineState:_glyphPipe];
            [enc setVertexBytes:&uni length:sizeof(uni) atIndex:0];
            id<MTLBuffer> buf = [_device newBufferWithBytes:gBatch length:(NSUInteger)gLen * sizeof(GlyphInstCPU) options:MTLResourceStorageModeShared];
            [enc setVertexBuffer:buf offset:0 atIndex:1];
            [enc setFragmentTexture:_atlasTex atIndex:0];
            [enc setFragmentSamplerState:_sampler atIndex:0];
            [enc drawPrimitives:MTLPrimitiveTypeTriangle vertexStart:0 vertexCount:6 instanceCount:(NSUInteger)gLen];
            gLen = 0;
        };

        for (int32_t oi = 0; oi < g_op_count; oi++) {
            int32_t op = g_ops[oi];
            if (op == 1 && fi + 22 <= g_f32_count) {
                flushGlyphs();
                if (qLen >= qCap) {
                    qCap *= 2;
                    qBatch = (QuadInstCPU *)realloc(qBatch, (size_t)qCap * sizeof(QuadInstCPU));
                }
                QuadInstCPU q;
                memset(&q, 0, sizeof(q));
                memcpy(q.bounds,      &g_f32s[fi + 0],  16);
                memcpy(q.fill,        &g_f32s[fi + 4],  16);
                memcpy(q.borderColor, &g_f32s[fi + 8],  16);
                memcpy(q.borders,     &g_f32s[fi + 12], 16);
                q.extra[0] = g_f32s[fi + 16];
                q.extra[1] = g_f32s[fi + 17];
                memcpy(q.clip,        &g_f32s[fi + 18], 16);
                qBatch[qLen++] = q;
                fi += 22;
            } else if (op == 2 && fi + 12 <= g_f32_count && ii + 3 <= g_i32_count) {
                flushQuads();
                float tx = g_f32s[fi + 0], ty = g_f32s[fi + 1];
                float sz = g_f32s[fi + 3];
                float r  = g_f32s[fi + 4], g = g_f32s[fi + 5], b = g_f32s[fi + 6], a = g_f32s[fi + 7];
                float cx = g_f32s[fi + 8], cy = g_f32s[fi + 9], cw = g_f32s[fi + 10], ch = g_f32s[fi + 11];
                int32_t sid = g_i32s[ii + 0], fid = g_i32s[ii + 1], wt = g_i32s[ii + 2];
                fi += 12;
                ii += 3;
                if (sid >= 0 && sid < (int32_t)g_strs.count) {
                    CarafeAtlasEntry *e = [self atlasEntryForText:g_strs[(NSUInteger)sid]
                                                         familyId:fid sizePx:sz weight:wt
                                                                r:r g:g b:b a:a dpr:dpr];
                    if (e) {
                        if (gLen >= gCap) {
                            gCap *= 2;
                            gBatch = (GlyphInstCPU *)realloc(gBatch, (size_t)gCap * sizeof(GlyphInstCPU));
                        }
                        GlyphInstCPU gi;
                        gi.dst[0] = tx; gi.dst[1] = ty; gi.dst[2] = e.logicalW; gi.dst[3] = e.logicalH;
                        gi.uv[0]  = e.u0; gi.uv[1] = e.v0; gi.uv[2] = e.u1; gi.uv[3] = e.v1;
                        gi.color[0] = r; gi.color[1] = g; gi.color[2] = b; gi.color[3] = a;
                        gi.clip[0] = cx; gi.clip[1] = cy; gi.clip[2] = cw; gi.clip[3] = ch;
                        gBatch[gLen++] = gi;
                    }
                }
            } else if (op == 3 && fi + 13 <= g_f32_count) {
                flushGlyphs();
                float x1 = g_f32s[fi + 0], y1 = g_f32s[fi + 1];
                float x2 = g_f32s[fi + 2], y2 = g_f32s[fi + 3];
                float thick = g_f32s[fi + 4];
                if (qLen >= qCap) {
                    qCap *= 2;
                    qBatch = (QuadInstCPU *)realloc(qBatch, (size_t)qCap * sizeof(QuadInstCPU));
                }
                QuadInstCPU q;
                memset(&q, 0, sizeof(q));
                q.bounds[0] = fminf(x1, x2);
                q.bounds[1] = fminf(y1, y2) - thick * 0.5f;
                q.bounds[2] = fmaxf(fabsf(x2 - x1), thick);
                q.bounds[3] = fmaxf(fabsf(y2 - y1), thick);
                memcpy(q.fill, &g_f32s[fi + 5], 16);
                memcpy(q.clip, &g_f32s[fi + 9], 16);
                qBatch[qLen++] = q;
                fi += 13;
            }
        }
        flushQuads();
        flushGlyphs();

        free(qBatch);
        free(gBatch);
        [enc endEncoding];
        [cmd commit];
        [cmd waitUntilCompleted];
    }
}
@end

// ============================================================================
// Offscreen Retina Metal Screenshot Exporter (`--shot out.png`)
// ============================================================================

static int render_offscreen_png(const char *outPath, float w, float h, float dpr) {
    id<MTLDevice> dev = MTLCreateSystemDefaultDevice();
    if (!dev) {
        fprintf(stderr, "carafe: no Metal device available\n");
        return 1;
    }
    CarafeMetalRenderer *renderer = [[CarafeMetalRenderer alloc] initWithDevice:dev];
    if (!renderer) return 1;

    int pxW = (int)ceilf(w * dpr);
    int pxH = (int)ceilf(h * dpr);
    MTLTextureDescriptor *td = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatBGRA8Unorm
                                                                                  width:(NSUInteger)pxW
                                                                                 height:(NSUInteger)pxH
                                                                              mipmapped:NO];
    td.usage = MTLTextureUsageRenderTarget | MTLTextureUsageShaderRead;
    td.storageMode = MTLStorageModeManaged;
    id<MTLTexture> tex = [dev newTextureWithDescriptor:td];

    [renderer renderIntoTexture:tex logicalW:w logicalH:h dpr:dpr];

    size_t bpr = (size_t)pxW * 4;
    uint8_t *pixels = (uint8_t *)malloc(bpr * (size_t)pxH);
    [tex getBytes:pixels bytesPerRow:bpr fromRegion:MTLRegionMake2D(0, 0, (NSUInteger)pxW, (NSUInteger)pxH) mipmapLevel:0];

    CGColorSpaceRef cs = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    CGDataProviderRef prov = CGDataProviderCreateWithData(NULL, pixels, bpr * (size_t)pxH, NULL);
    CGImageRef img = CGImageCreate((size_t)pxW, (size_t)pxH, 8, 32, bpr, cs,
                                   kCGImageAlphaPremultipliedFirst | kCGBitmapByteOrder32Little,
                                   prov, NULL, false, kCGRenderingIntentDefault);
    CGColorSpaceRelease(cs);
    CGDataProviderRelease(prov);

    NSURL *url = [NSURL fileURLWithPath:[NSString stringWithUTF8String:outPath]];
    CGImageDestinationRef dest = CGImageDestinationCreateWithURL((__bridge CFURLRef)url,
                                                                 (__bridge CFStringRef)UTTypePNG.identifier,
                                                                 1, NULL);
    int rc = 1;
    if (dest && img) {
        CGImageDestinationAddImage(dest, img, NULL);
        if (CGImageDestinationFinalize(dest)) rc = 0;
    }
    if (dest) CFRelease(dest);
    if (img) CGImageRelease(img);
    free(pixels);
    return rc;
}

// ============================================================================
// Interactive AppKit Metal View + NSTextInputClient CJK IME
// ============================================================================

@interface CarafeMetalView : NSView <NSTextInputClient> {
    CAMetalLayer *_metalLayer;
    CarafeMetalRenderer *_renderer;
    NSString *_markedText;
    BOOL _handlingKey;
}
- (void)redrawIfDirty:(BOOL)force;
@end

@implementation CarafeMetalView

- (instancetype)initWithFrame:(NSRect)frame {
    self = [super initWithFrame:frame];
    if (!self) return nil;
    self.wantsLayer = YES;
    _metalLayer = [CAMetalLayer layer];
    id<MTLDevice> dev = MTLCreateSystemDefaultDevice();
    _metalLayer.device = dev;
    _metalLayer.pixelFormat = MTLPixelFormatBGRA8Unorm;
    _metalLayer.framebufferOnly = YES;
    self.layer = _metalLayer;
    _renderer = [[CarafeMetalRenderer alloc] initWithDevice:dev];
    _markedText = @"";

    NSTrackingArea *ta = [[NSTrackingArea alloc] initWithRect:NSZeroRect
                                                      options:(NSTrackingMouseMoved | NSTrackingActiveAlways | NSTrackingInVisibleRect)
                                                        owner:self
                                                     userInfo:nil];
    [self addTrackingArea:ta];
    return self;
}

- (BOOL)isFlipped { return YES; }
- (BOOL)acceptsFirstResponder { return YES; }

- (void)redrawIfDirty:(BOOL)force {
    NSSize sz = self.bounds.size;
    if (sz.width <= 0 || sz.height <= 0) return;
    CGFloat dpr = self.window ? self.window.backingScaleFactor : 2.0;
    if (dpr < 1.0) dpr = 1.0;
    _metalLayer.contentsScale = dpr;
    _metalLayer.drawableSize = CGSizeMake(sz.width * dpr, sz.height * dpr);

    uint8_t changed = carafe_step_frame(sz.width, sz.height, NULL);
    if (!changed && !force) return;

    id<CAMetalDrawable> drawable = [_metalLayer nextDrawable];
    if (!drawable) return;
    [_renderer renderIntoTexture:drawable.texture logicalW:(float)sz.width logicalH:(float)sz.height dpr:(float)dpr];
    [drawable present];
}

- (void)setFrameSize:(NSSize)newSize {
    [super setFrameSize:newSize];
    [self redrawIfDirty:YES];
}

- (NSPoint)localPt:(NSEvent *)ev {
    return [self convertPoint:ev.locationInWindow fromView:nil];
}

- (void)mouseMoved:(NSEvent *)ev {
    NSPoint p = [self localPt:ev];
    carafe_pointer_move(p.x, p.y, NULL);
    [self redrawIfDirty:NO];
}

- (void)mouseDown:(NSEvent *)ev {
    [self.window makeFirstResponder:self];
    NSPoint p = [self localPt:ev];
    carafe_pointer_down(p.x, p.y, NULL);
    [self redrawIfDirty:NO];
}

- (void)mouseUp:(NSEvent *)ev {
    NSPoint p = [self localPt:ev];
    carafe_pointer_up(p.x, p.y, NULL);
    [self redrawIfDirty:NO];
}

- (void)scrollWheel:(NSEvent *)ev {
    NSPoint p = [self localPt:ev];
    double dy = ev.hasPreciseScrollingDeltas ? -ev.scrollingDeltaY : -ev.scrollingDeltaY * 14.0;
    double dx = ev.hasPreciseScrollingDeltas ? -ev.scrollingDeltaX : -ev.scrollingDeltaX * 14.0;
    carafe_scroll_wheel(p.x, p.y, dx, dy, NULL);
    [self redrawIfDirty:NO];
}

- (void)keyDown:(NSEvent *)ev {
    NSEventModifierFlags flags = ev.modifierFlags;
    uint8_t shift = (flags & NSEventModifierFlagShift) ? 1 : 0;
    uint8_t cmd   = ((flags & NSEventModifierFlagCommand) || (flags & NSEventModifierFlagControl)) ? 1 : 0;

    if (g_ime_active && !cmd) {
        // Route through AppKit IME input context first when a text input is focused
        _handlingKey = YES;
        [self interpretKeyEvents:@[ev]];
        _handlingKey = NO;
        [self redrawIfDirty:NO];
        return;
    }
    [self dispatchSpecialKey:ev shift:shift cmd:cmd];
    [self redrawIfDirty:NO];
}

- (void)dispatchSpecialKey:(NSEvent *)ev shift:(uint8_t)shift cmd:(uint8_t)cmd {
    unsigned short kc = ev.keyCode;
    const char *name = NULL;
    if (kc == 48) name = "Tab";
    else if (kc == 51) name = "Backspace";
    else if (kc == 117) name = "Delete";
    else if (kc == 36 || kc == 76) name = "Enter";
    else if (kc == 53) name = "Escape";
    else if (kc == 123) name = "ArrowLeft";
    else if (kc == 124) name = "ArrowRight";
    else if (kc == 126) name = "ArrowUp";
    else if (kc == 125) name = "ArrowDown";
    else if (kc == 115) name = "Home";
    else if (kc == 119) name = "End";
    else if (ev.charactersIgnoringModifiers.length > 0) {
        name = ev.charactersIgnoringModifiers.UTF8String;
    }
    if (name) {
        carafe_key_down(sdr_dup_cstr(name), shift, cmd, NULL);
    }
}

// NSTextInputClient implementation for native macOS CJK IME
- (void)insertText:(id)string replacementRange:(NSRange)replacementRange {
    (void)replacementRange;
    NSString *s = [string isKindOfClass:[NSAttributedString class]] ? [(NSAttributedString *)string string] : (NSString *)string;
    _markedText = @"";
    if (s.length > 0) {
        carafe_ime_commit(sdr_dup_cstr(s.UTF8String), NULL);
    }
    [self redrawIfDirty:NO];
}

- (void)setMarkedText:(id)string selectedRange:(NSRange)selectedRange replacementRange:(NSRange)replacementRange {
    (void)selectedRange; (void)replacementRange;
    NSString *s = [string isKindOfClass:[NSAttributedString class]] ? [(NSAttributedString *)string string] : (NSString *)string;
    _markedText = s ?: @"";
    carafe_ime_preedit(sdr_dup_cstr(_markedText.UTF8String), NULL);
    [self redrawIfDirty:NO];
}

- (void)unmarkText {
    _markedText = @"";
    carafe_ime_preedit(sdr_dup_cstr(""), NULL);
    [self redrawIfDirty:NO];
}

- (NSRange)selectedRange { return NSMakeRange(0, 0); }
- (NSRange)markedRange { return _markedText.length > 0 ? NSMakeRange(0, _markedText.length) : NSMakeRange(NSNotFound, 0); }
- (BOOL)hasMarkedText { return _markedText.length > 0; }
- (NSAttributedString *)attributedSubstringForProposedRange:(NSRange)range actualRange:(NSRangePointer)actualRange {
    (void)range; (void)actualRange; return nil;
}
- (NSArray<NSAttributedStringKey> *)validAttributesForMarkedText { return @[]; }
- (NSUInteger)characterIndexForPoint:(NSPoint)point { (void)point; return 0; }

- (NSRect)firstRectForCharacterRange:(NSRange)range actualRange:(NSRangePointer)actualRange {
    (void)range; (void)actualRange;
    if (!self.window) return NSZeroRect;
    NSRect winRect = [self convertRect:g_ime_rect toView:nil];
    return [self.window convertRectToScreen:winRect];
}

- (void)doCommandBySelector:(SEL)sel {
    NSEvent *ev = NSApp.currentEvent;
    uint8_t shift = (ev && (ev.modifierFlags & NSEventModifierFlagShift)) ? 1 : 0;
    uint8_t cmd   = (ev && ((ev.modifierFlags & NSEventModifierFlagCommand) || (ev.modifierFlags & NSEventModifierFlagControl))) ? 1 : 0;
    if (sel == @selector(deleteBackward:)) carafe_key_down(sdr_dup_cstr("Backspace"), shift, cmd, NULL);
    else if (sel == @selector(deleteForward:)) carafe_key_down(sdr_dup_cstr("Delete"), shift, cmd, NULL);
    else if (sel == @selector(insertNewline:)) carafe_key_down(sdr_dup_cstr("Enter"), shift, cmd, NULL);
    else if (sel == @selector(insertTab:)) carafe_key_down(sdr_dup_cstr("Tab"), 0, 0, NULL);
    else if (sel == @selector(insertBacktab:)) carafe_key_down(sdr_dup_cstr("Tab"), 1, 0, NULL);
    else if (sel == @selector(cancelOperation:)) carafe_key_down(sdr_dup_cstr("Escape"), 0, 0, NULL);
    else if (sel == @selector(moveLeft:) || sel == @selector(moveLeftAndModifySelection:))
        carafe_key_down(sdr_dup_cstr("ArrowLeft"), sel == @selector(moveLeftAndModifySelection:) ? 1 : 0, 0, NULL);
    else if (sel == @selector(moveRight:) || sel == @selector(moveRightAndModifySelection:))
        carafe_key_down(sdr_dup_cstr("ArrowRight"), sel == @selector(moveRightAndModifySelection:) ? 1 : 0, 0, NULL);
    else if (sel == @selector(moveToBeginningOfLine:) || sel == @selector(moveToBeginningOfDocument:))
        carafe_key_down(sdr_dup_cstr("Home"), 0, 0, NULL);
    else if (sel == @selector(moveToEndOfLine:) || sel == @selector(moveToEndOfDocument:))
        carafe_key_down(sdr_dup_cstr("End"), 0, 0, NULL);
}

@end

// ============================================================================
// Main Entry Point (Interactive AppKit Window OR Headless Metal `--shot`)
// ============================================================================

int main(int argc, char **argv) {
    int stack_anchor = 0;
    gc_init_with_stack(4 * 1024 * 1024, &stack_anchor);
    gc_enable_generational();
    __sidra_carafe_boot();

    const char *shotPath = NULL;
    int smokeMode = 0;
    double winW = 1040.0, winH = 720.0;
    double clickX = -1.0, clickY = -1.0;

    for (int i = 1; i < argc; i++) {
        if (strcmp(argv[i], "--shot") == 0 && i + 1 < argc) shotPath = argv[++i];
        else if (strcmp(argv[i], "--smoke") == 0) smokeMode = 1;
        else if (strcmp(argv[i], "--width") == 0 && i + 1 < argc) winW = atof(argv[++i]);
        else if (strcmp(argv[i], "--height") == 0 && i + 1 < argc) winH = atof(argv[++i]);
        else if (strcmp(argv[i], "--click") == 0 && i + 2 < argc) {
            clickX = atof(argv[++i]);
            clickY = atof(argv[++i]);
        }
    }

    @autoreleasepool {
        carafe_init(winW, winH, NULL);
        carafe_step_frame(winW, winH, NULL);

        if (smokeMode) {
            if (g_op_count <= 0) {
                fprintf(stderr, "carafe --smoke: expected ops > 0, got %d\n", g_op_count);
                return 1;
            }
            // Verify idle dirty-driven skip returns 0
            uint8_t idle = carafe_step_frame(winW, winH, NULL);
            if (idle != 0) {
                fprintf(stderr, "carafe --smoke: expected 0%%-idle frame skip\n");
                return 1;
            }
            // Click AutoForm tab and verify frame updates cleanly
            carafe_pointer_move(155.0, 82.0, NULL);
            carafe_pointer_down(155.0, 82.0, NULL);
            carafe_pointer_up(155.0, 82.0, NULL);
            uint8_t updated = carafe_step_frame(winW, winH, NULL);
            if (!updated || g_op_count <= 0) {
                fprintf(stderr, "carafe --smoke: expected dirty redraw after click\n");
                return 1;
            }
            fprintf(stderr, "carafe --smoke: PASS (CoreText + native ABI + 0%%-idle + click redraw, ops=%d)\n", g_op_count);
            return 0;
        }

        if (shotPath) {
            if (clickX >= 0.0 && clickY >= 0.0) {
                carafe_pointer_move(clickX, clickY, NULL);
                carafe_pointer_down(clickX, clickY, NULL);
                carafe_pointer_up(clickX, clickY, NULL);
                carafe_step_frame(winW, winH, NULL);
            }
            int rc = render_offscreen_png(shotPath, (float)winW, (float)winH, 2.0f);
            if (rc == 0) {
                fprintf(stderr, "carafe: wrote Metal Retina screenshot to %s (%.0fx%.0f @2x, ops=%d)\n",
                        shotPath, winW, winH, g_op_count);
            }
            return rc;
        }

        [NSApplication sharedApplication];
        [NSApp setActivationPolicy:NSApplicationActivationPolicyRegular];

        NSRect rect = NSMakeRect(120, 120, winW, winH);
        NSWindow *win = [[NSWindow alloc]
            initWithContentRect:rect
                      styleMask:(NSWindowStyleMaskTitled | NSWindowStyleMaskClosable |
                                 NSWindowStyleMaskMiniaturizable | NSWindowStyleMaskResizable)
                        backing:NSBackingStoreBuffered
                          defer:NO];
        [win setTitle:@"Carafe — Pure Sidra GPU UI"];
        [win setAcceptsMouseMovedEvents:YES];

        CarafeMetalView *view = [[CarafeMetalView alloc] initWithFrame:NSMakeRect(0, 0, winW, winH)];
        g_active_view = view;
        [win setContentView:view];
        [win makeFirstResponder:view];
        [win makeKeyAndOrderFront:nil];
        [NSApp activateIgnoringOtherApps:YES];

        [view redrawIfDirty:YES];
        [NSApp run];
    }
    return 0;
}
