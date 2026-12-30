// Exercise the shared Metal/CoreText renderer without an application or window.
#import "../host/apple/carafe_apple_core.h"
#include <assert.h>

static void carafe_platform_schedule_redraw(void) {}
static int32_t carafe_platform_present_scroll(float x, float y, float w, float h, float dy, float ty, int32_t ov) { return 0; }
static int32_t carafe_platform_present_elastic_scroll(float x, float y, float w, float h, float dy, float ty, int32_t ov, const float *bands, int32_t bandCount, float tailDy) {
    (void)x; (void)y; (void)w; (void)h; (void)dy; (void)ty; (void)ov; (void)bands; (void)bandCount; (void)tailDy;
    return 0;
}
void carafe_on_image_loaded(const char *url, double w, double h, void *fv) {}
void carafe_on_sse_error(int32_t sid, const char *msg, void *fv) {}

static void testFallbackFonts(void) {
    CarafeMetalRenderer *renderer = [CarafeMetalRenderer new];
    uint32_t ids[2] = {0};
    CGFloat weights[2] = {0};
    // Let each CTLine release its transient fallback before shaping the next.
    // Repeated equivalent runs followed by a weight change exercise address reuse.
    for (int i = 0; i < 300; ++i) @autoreleasepool {
        int bold = (i / 3) % 2;
        CTFontRef primary = carafe_ctfont(0, 14, bold ? 600 : 400);
        NSAttributedString *str = [[NSAttributedString alloc] initWithString:@"建议实施顺序"
            attributes:@{(id)kCTFontAttributeName: (__bridge id)primary}];
        CTLineRef line = CTLineCreateWithAttributedString((__bridge CFAttributedStringRef)str);
        CTRunRef run = CFArrayGetValueAtIndex(CTLineGetGlyphRuns(line), 0);
        CTFontRef font = CFDictionaryGetValue(CTRunGetAttributes(run), kCTFontAttributeName);
        assert(!CFEqual(font, primary));
        CGAffineTransform tm = CTRunGetTextMatrix(run);
        uint32_t fid = [renderer fontIdForFont:font textMatrix:tm hasNonIdTm:!CGAffineTransformIsIdentity(tm) dpr:3];
        if (!ids[bold]) {
            ids[bold] = fid;
            NSDictionary *traits = CFBridgingRelease(CTFontCopyTraits(font));
            weights[bold] = [traits[(id)kCTFontWeightTrait] doubleValue];
        }
        assert(fid == ids[bold]);
        CFRelease(line);
    }
    assert(ids[0] != ids[1] && weights[0] < weights[1]);
    puts("PASS CoreText CJK fallback weights and stable atlas font IDs");
}

static void checkCenter(id<MTLTexture> target, float expected) {
    uint8_t pixels[128][64][4];
    [target getBytes:pixels bytesPerRow:sizeof(pixels[0]) fromRegion:MTLRegionMake2D(0, 0, 64, 128) mipmapLevel:0];
    double sum = 0, moment = 0;
    for (int y = 0; y < 128; ++y) {
        double red = pixels[y][32][2];
        sum += red;
        moment += red * (y + .5);
    }
    printf("Metal center %.2f expected %.2f\n", moment / sum, expected);
    assert(sum > 0 && fabs(moment / sum - expected) < 0.1);
}

static void testLayerScroll(void) {
    id<MTLDevice> device = MTLCreateSystemDefaultDevice();
    if (!device) { puts("SKIP Metal pixel test (no Metal device)"); return; }
    CarafeMetalRenderer *renderer = [[CarafeMetalRenderer alloc] initWithDevice:device];
    MTLTextureDescriptor *desc = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatBGRA8Unorm
        width:64 height:128 mipmapped:NO];
    desc.usage = MTLTextureUsageRenderTarget;
    id<MTLTexture> target = [device newTextureWithDescriptor:desc];
    // Base plus a red promoted dot scaled about (32,80) inside a stationary scroll clip.
    int32_t ops[] = {6,1,6,1};
    int32_t ints[] = {0,1,1,22,0,6, 16,1,1,22,0,32|16|2};
    float floats[] = {
        0,0,64,128, 0,0,1,1, 0,0, 0,0,64,128, 0,8,64,112,-40,10,
        0,0,64,128, 0,0,0,1, 0,0,0,0, 0,0,0,0, 0,0, 0,0,64,128,
        26,74,12,12, 8,20,.75,1, 32,80, 0,8,64,112, 0,8,64,112,-40,10,
        26,74,12,12, 1,0,0,1, 0,0,0,0, 0,0,0,0, 6,0, 0,8,64,112
    };
    g_ops = ops; g_op_count = 4;
    g_i32s = ints; g_i32_count = 12;
    g_f32s = floats; g_f32_count = 84;
    [renderer renderIntoTexture:target logicalW:64 logicalH:128 dpr:1];
    checkCenter(target, 40);
    BOOL ok = [renderer renderCompScrollIntoTexture:target drawable:nil clipX:0 clipY:8 clipW:64 clipH:112
                                           deltaY:-64 thumbY:10 inOverlay:NO];
    assert(ok);
    checkCenter(target, 16);
    // layoutSubviews / a forced macOS draw without a new Sidra frame.
    [renderer renderIntoTexture:target logicalW:64 logicalH:128 dpr:1];
    checkCenter(target, 16);
    // A fresh capture replaces the replay, even with the same geometry.
    g_frame_seq++;
    [renderer renderIntoTexture:target logicalW:64 logicalH:128 dpr:1];
    checkCenter(target, 40);
    g_ops = NULL; g_i32s = NULL; g_f32s = NULL;
    puts("PASS Metal scaled layer scroll and zero-upload replay");
}

// The red cell starts beyond the viewport. Replay it through a fixed
// horizontal mask and a moving cell clip, then scroll the parent vertically.
static void testHorizontalScroll(void) {
    id<MTLDevice> device = MTLCreateSystemDefaultDevice();
    if (!device) { puts("SKIP Metal horizontal scroll (no Metal device)"); return; }
    CarafeMetalRenderer *renderer = [[CarafeMetalRenderer alloc] initWithDevice:device];
    MTLTextureDescriptor *desc = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatBGRA8Unorm
        width:64 height:128 mipmapped:NO];
    desc.usage = MTLTextureUsageRenderTarget;
    id<MTLTexture> target = [device newTextureWithDescriptor:desc];
    int32_t ops[] = {6,1,6,1};
    int32_t ints[] = {0,2,1,22,0,4, 17,2,1,22,0,32};
    float data[] = {
        0,0,64,128, 0,0,1,1, 0,0, 0,0,64,128, 0,0,0,0,0,0,
        0,0,64,128, 0,0,0,1, 0,0,0,0, 0,0,0,0, 0,0, 0,0,64,128,
        8,8,160,112, 0,0,1,1, 0,0, 8,8,48,112, 0,0,0,0,0,0,
        64,72,64,16, 1,0,0,1, 0,0,0,0, 0,0,0,0, 0,0, 72,8,48,112
    };
    g_ops = ops; g_op_count = 4; g_i32s = ints; g_i32_count = 12; g_f32s = data; g_f32_count = 84;
    [renderer renderIntoTexture:target logicalW:64 logicalH:128 dpr:1];
    CarafeMetalLayer *layer = [renderer layerForId:17];
    id<MTLBuffer> original = layer->lastBuf;
    assert(original);
    int32_t cached[] = {6,6};
    int32_t headers[] = {0,2,0,0,0,5, 17,2,0,0,0,33};
    memmove(data + 20, data + 42, 20 * sizeof(float));
    g_ops = cached; g_op_count = 2; g_i32s = headers; g_f32_count = 40;
    for (int step = 0; step < 3; step++) {
        if (step == 2) {
            BOOL ok = [renderer renderCompScrollIntoTexture:target drawable:nil clipX:0 clipY:8 clipW:64 clipH:112
                                                   deltaY:-68 thumbY:10 inOverlay:NO];
            assert(ok);
        } else {
            data[24] = step ? -80 : -48;
            g_frame_seq++;
            [renderer renderIntoTexture:target logicalW:64 logicalH:128 dpr:1];
        }
        assert(layer->lastBuf == original);
        uint8_t pixels[128][64][4];
        [target getBytes:pixels bytesPerRow:sizeof(pixels[0]) fromRegion:MTLRegionMake2D(0, 0, 64, 128) mipmapLevel:0];
        for (int y = 0; y < 128; ++y) for (int x = 0; x < 64; ++x) {
            BOOL red = x >= (step ? 8 : 24) && x < (step ? 40 : 56)
                && y >= (step == 2 ? 8 : 72) && y < (step == 2 ? 20 : 88);
            assert(pixels[y][x][2] == (red ? 255 : 0));
        }
    }
    g_ops = NULL; g_i32s = NULL; g_f32s = NULL;
    puts("PASS Metal retained horizontal cell, stationary viewport and parent scroll");
}

static void testFileHandle(void) {
    NSString *path = [NSTemporaryDirectory() stringByAppendingPathComponent:NSUUID.UUID.UUIDString];
    NSURL *url = [NSURL fileURLWithPath:path];
    NSData *bytes = [@"hello" dataUsingEncoding:NSUTF8StringEncoding];
    assert([bytes writeToURL:url atomically:YES]);
    int32_t size = 0;
    assert(!carafe_copy_for_pick(url, 4, &size));
    NSString *copy = carafe_copy_for_pick(url, 5, &size);
    assert(size == 5 && copy && ![path isEqual:copy]);
    int32_t handle = carafe_register_file_handle_path(copy);
    assert(handle > 0 && [[NSData dataWithContentsOfFile:copy] isEqual:bytes]);
    carafe_host_file_close(handle);
    assert(![[NSFileManager defaultManager] fileExistsAtPath:copy]);
    assert([[NSData dataWithContentsOfURL:url] isEqual:bytes]);
    [[NSFileManager defaultManager] removeItemAtURL:url error:nil];
    puts("PASS bounded file handle owns only its temporary copy");
}

static void testOverlaySlideEdgeShadow(void) {
    id<MTLDevice> device = MTLCreateSystemDefaultDevice();
    if (!device) { puts("SKIP Metal overlay slide edge shadow (no Metal device)"); return; }
    CarafeMetalRenderer *renderer = [[CarafeMetalRenderer alloc] initWithDevice:device];
    MTLTextureDescriptor *desc = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatBGRA8Unorm
        width:64 height:64 mipmapped:NO];
    desc.usage = MTLTextureUsageRenderTarget;
    id<MTLTexture> target = [device newTextureWithDescriptor:desc];
    // Base white + overlay (layer 1) containing a full-width white page at x=0..64 with a left-extending outer shadow.
    // sigma = 4 (blur = 8), pad = 13 -> shadow bounds (-13, -13, 90, 90), overlay overhang clip (-64, 0, 192, 64).
    int32_t ops[] = {6,1, 6,1,1};
    int32_t ints[] = {0,1,1,22,0,4, 1,1,2,44,0,8};
    float floats[] = {
        0,0,64,64, 0,0,1,1, 0,0, 0,0,64,64, 0,0,0,0,0,0,
        0,0,64,64, 1,1,1,1, 0,0,0,0, 0,0,0,0, 0,0, 0,0,64,64,
        0,0,64,64, 0,0,1,1, 0,0, 0,0,64,64, 0,0,-1,64,32,1,
        -13,-13,90,90, 0,0,0,0.8f, 13,0,0,0, 0,0,0,4, 0,-3, -64,0,192,64,
        0,0,64,64, 1,1,1,1, 0,0,0,0, 0,0,0,0, 0,0, 0,0,64,64
    };
    g_ops = ops; g_op_count = 5; g_i32s = ints; g_i32_count = 12; g_f32s = floats; g_f32_count = 106;
    [renderer renderIntoTexture:target logicalW:64 logicalH:64 dpr:1];
    uint8_t px[64][64][4];
    [target getBytes:px bytesPerRow:sizeof(px[0]) fromRegion:MTLRegionMake2D(0, 0, 64, 64) mipmapLevel:0];
    uint8_t fullNear = px[32][30][2], fullMid = px[32][24][2], fullFar = px[32][4][2], insidePage = px[32][40][2];
    assert(fullNear < 210 && fullNear < fullMid && fullMid < fullFar && fullFar == 255 && insidePage == 255);
    // Replay at scrimAlpha = 0.5 -> shadow attenuates roughly halfway toward white.
    assert([renderer renderCompScrollIntoTexture:target drawable:nil clipX:0 clipY:0 clipW:-1 clipH:64 deltaY:32 thumbY:0.5f inOverlay:YES]);
    [target getBytes:px bytesPerRow:sizeof(px[0]) fromRegion:MTLRegionMake2D(0, 0, 64, 64) mipmapLevel:0];
    uint8_t halfNear = px[32][30][2];
    assert(halfNear > fullNear + 20 && halfNear < 245 && px[32][40][2] == 255);
    // Replay at scrimAlpha = 0.0 -> shadow fully attenuated, no stray edge.
    assert([renderer renderCompScrollIntoTexture:target drawable:nil clipX:0 clipY:0 clipW:-1 clipH:64 deltaY:32 thumbY:0.0f inOverlay:YES]);
    [target getBytes:px bytesPerRow:sizeof(px[0]) fromRegion:MTLRegionMake2D(0, 0, 64, 64) mipmapLevel:0];
    assert(px[32][30][2] == 255 && px[32][40][2] == 255);
    // Replay at dx = 0, scrimAlpha = 1.0 -> shadow sits offscreen left, zero stray pixels on page.
    assert([renderer renderCompScrollIntoTexture:target drawable:nil clipX:0 clipY:0 clipW:-1 clipH:64 deltaY:0 thumbY:1.0f inOverlay:YES]);
    [target getBytes:px bytesPerRow:sizeof(px[0]) fromRegion:MTLRegionMake2D(0, 0, 64, 64) mipmapLevel:0];
    assert(px[32][0][2] == 255 && px[32][1][2] == 255);
    g_ops = NULL; g_i32s = NULL; g_f32s = NULL;
    puts("PASS Metal overlay-slide left outer shadow and progress attenuation");
}

static void testPromotedOverlaySlideScrim(void) {
    id<MTLDevice> device = MTLCreateSystemDefaultDevice();
    if (!device) { puts("SKIP Metal promoted overlay slide scrim (no Metal device)"); return; }
    CarafeMetalRenderer *renderer = [[CarafeMetalRenderer alloc] initWithDevice:device];
    MTLTextureDescriptor *desc = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatBGRA8Unorm
        width:64 height:64 mipmapped:NO];
    desc.usage = MTLTextureUsageRenderTarget;
    id<MTLTexture> target = [device newTextureWithDescriptor:desc];
    // Base white (layer 0) + promoted overlay drawer layer (layer 17, flags = inOverlay(64)|overlaySlide(8)):
    // full-screen scrim (mode -2, black alpha 0.5) + drawer sheet (x=0..40, pure red).
    // Sliding dx = -20, scrimAlpha = 0.5 -> drawer covers x=0..19; scrim MUST remain full-screen x=20..63
    // (including far right x=60!) and attenuate alpha to 0.5 * 0.5 = 0.25 (~191 on white).
    int32_t ops[] = {6,1, 6,1,1};
    int32_t ints[] = {0,1,1,22,0,4, 17,1,2,44,0,72};
    float floats[] = {
        0,0,64,64, 0,0,1,1, 0,0, 0,0,64,64, 0,0,0,0,0,0,
        0,0,64,64, 1,1,1,1, 0,0,0,0, 0,0,0,0, 0,0, 0,0,64,64,
        0,0,64,64, 0,0,1,1, 0,0, 0,0,64,64, 0,0,-1,64,-20,0.5f,
        0,0,64,64, 0,0,0,0.5f, 0,0,0,0, 0,0,0,0, 0,-2, 0,0,64,64,
        0,0,40,64, 1,0,0,1, 0,0,0,0, 0,0,0,0, 0,0, 0,0,64,64
    };
    g_ops = ops; g_op_count = 5; g_i32s = ints; g_i32_count = 12; g_f32s = floats; g_f32_count = 106;
    [renderer renderIntoTexture:target logicalW:64 logicalH:64 dpr:1];
    uint8_t px[64][64][4];
    [target getBytes:px bytesPerRow:sizeof(px[0]) fromRegion:MTLRegionMake2D(0, 0, 64, 64) mipmapLevel:0];
    // Drawer sheet shifted to x=0..19 (BGRA: B=0, G=0, R=255)
    assert(px[32][10][2] == 255 && px[32][10][1] == 0);
    // Scrim remains pinned full-screen across mid (x=30) AND far right (x=60), attenuated to ~191
    assert(px[32][30][2] >= 184 && px[32][30][2] <= 198 && px[32][30][1] == px[32][30][2]);
    assert(px[32][60][2] == px[32][30][2] && px[32][60][1] == px[32][30][1]);
    // Zero-upload compositor slide replay at dx = -28, scrimAlpha = 0.25 -> drawer x=0..11, scrim ~223 at x=15 & x=60
    assert([renderer renderCompScrollIntoTexture:target drawable:nil clipX:0 clipY:0 clipW:-1 clipH:64 deltaY:-28 thumbY:0.25f inOverlay:YES]);
    [target getBytes:px bytesPerRow:sizeof(px[0]) fromRegion:MTLRegionMake2D(0, 0, 64, 64) mipmapLevel:0];
    assert(px[32][8][2] == 255 && px[32][8][1] == 0);
    assert(px[32][15][2] >= 216 && px[32][15][2] <= 230 && px[32][15][1] == px[32][15][2]);
    assert(px[32][60][2] == px[32][15][2]);
    g_ops = NULL; g_i32s = NULL; g_f32s = NULL;
    puts("PASS Metal promoted overlay-slide scrim stays full-screen and fades cleanly");
}

static void testBilingualAutospaceAndChws(void) {
    // 1. System font (SF Pro + PingFang SC): macOS 27 CoreText natively applies ~1/8 em autospace;
    //    verify Carafe does NOT double-space (gap ~2.0px at 16px, never ~4.0px).
    float wHan = carafe_host_measure_text("国", 0, 16.0f, 400);
    float wLat = carafe_host_measure_text("a", 0, 16.0f, 400);
    float wPair = carafe_host_measure_text("国a", 0, 16.0f, 400);
    float wPairRev = carafe_host_measure_text("a国", 0, 16.0f, 400);
    float gap = wPair - wHan - wLat;
    float gapRev = wPairRev - wHan - wLat;
    assert(gap > 1.5f && gap < 2.5f);
    assert(gapRev > 1.5f && gapRev < 2.5f);
    // Explicit noAutospace flag (bit 3 = 8) suppresses autospace cleanly
    float wNoAsp = carafe_host_measure_text("国a", 8, 16.0f, 400);
    assert(fabsf(wNoAsp - (wHan + wLat)) < 0.35f);
    // Monospace font never autospaces
    float wMonoHan = carafe_host_measure_text("国", 1, 16.0f, 400);
    float wMonoLat = carafe_host_measure_text("a", 1, 16.0f, 400);
    float wMonoPair = carafe_host_measure_text("国a", 1, 16.0f, 400);
    assert(fabsf(wMonoPair - (wMonoHan + wMonoLat)) < 0.25f);

    // 2. Pre-installed local CJK font without native CoreText autospace/chws (Heiti SC):
    //    Carafe supplements exact 1/8 em autospace and 0.5 em chws compression via kCTKernAttributeName.
    carafe_host_configure_font_slot(3, "Heiti SC", 1.0f, 0, 0);
    float wkHan = carafe_host_measure_text("国", 3, 16.0f, 400);
    float wkLat = carafe_host_measure_text("a", 3, 16.0f, 400);
    float wkPair = carafe_host_measure_text("国a", 3, 16.0f, 400);
    float wkNoAsp = carafe_host_measure_text("国a", 3 | 8, 16.0f, 400);
    float wkGap = wkPair - wkHan - wkLat;
    assert(wkGap > 1.5f && wkGap < 2.5f);
    assert(fabsf(wkNoAsp - (wkHan + wkLat)) < 0.35f);
    float wkClose = carafe_host_measure_text("）", 3, 16.0f, 400);
    float wkComma = carafe_host_measure_text("，", 3, 16.0f, 400);
    float wkCloseComma = carafe_host_measure_text("），", 3, 16.0f, 400);
    if (wkClose >= wkHan * 0.85f && wkComma >= wkHan * 0.85f) {
        assert(wkCloseComma < wkClose + wkComma - wkHan * 0.35f);
    }
    carafe_host_configure_font_slot(3, "", 1.0f, 0, 0);
    puts("PASS Apple CoreText autospace (zero double-space), noAutospace flag, mono exemption & custom font chws");
}

static void assertCtLineNoGlyphInkOverlap(const char *label, const char *utf8, int32_t fid, float sz, int32_t wt) {
    NSString *ns = [NSString stringWithUTF8String:utf8];
    int32_t wNorm = (wt >= 700) ? 700 : (wt >= 600) ? 600 : (wt >= 500) ? 500 : 400;
    CTFontRef font = carafe_ctfont(fid, sz, wt);
    assert(font != NULL);
    CTLineRef line = carafe_create_ctline(ns, font, fid, sz, wNorm);
    assert(line != NULL);
    CFArrayRef runs = CTLineGetGlyphRuns(line);
    assert(runs != NULL);
    double prevInkRight = -1e9;
    BOOL havePrev = NO;
    CFIndex runCount = CFArrayGetCount(runs);
    for (CFIndex ri = 0; ri < runCount; ri++) {
        CTRunRef run = (CTRunRef)CFArrayGetValueAtIndex(runs, ri);
        CFIndex gc = CTRunGetGlyphCount(run);
        if (gc <= 0) continue;
        CFDictionaryRef attrs = CTRunGetAttributes(run);
        CTFontRef rf = attrs ? (CTFontRef)CFDictionaryGetValue(attrs, kCTFontAttributeName) : font;
        if (!rf) rf = font;
        CGGlyph glyphs[64];
        CGPoint pos[64];
        CGRect bbs[64];
        assert(gc <= 64);
        CTRunGetGlyphs(run, CFRangeMake(0, gc), glyphs);
        CTRunGetPositions(run, CFRangeMake(0, gc), pos);
        CTFontGetBoundingRectsForGlyphs(rf, kCTFontOrientationDefault, glyphs, bbs, gc);
        for (CFIndex gi = 0; gi < gc; gi++) {
            if (bbs[gi].size.width <= 0.0) continue;
            double inkL = pos[gi].x + bbs[gi].origin.x;
            double inkR = inkL + bbs[gi].size.width;
            if (havePrev && inkL < prevInkRight - 0.05) {
                fprintf(stderr, "FAIL %s (%s w=%d): glyph ink overlap prevR=%.2f nextL=%.2f\n",
                        label, utf8, wt, prevInkRight, inkL);
                assert(0);
            }
            prevInkRight = inkR;
            havePrev = YES;
        }
    }
    CFRelease(line);
}

static void testProportionalCurlyQuotesNoOverlap(void) {
    // 1. Serif & CJK stacks where curly quotes U+201C/201D/2018/2019 are proportional (< 0.85em)
    //    while CJK brackets/stops are full-width (1.0em): never apply -0.5em chws kern across curly quotes,
    //    while keeping -0.5em compression on genuine full-width pairs like 」（, ）, and （「.
    const char *propStacks[] = {
        "Georgia, Songti SC",
        "Songti SC",
    };
    const char *noCompressPairs[] = {
        "”）", "’）", "”」", "”》", "”，", "”。", "”、", "”,", "”.",
        "（“", "「“", "（‘", "“（", "“「", "“‘", "’”", "）”", "。”", "》”",
    };
    const char *fullCompressPairs[] = { "），", "」（", "（「", "）," };
    int weights[] = { 400, 700 };

    for (size_t si = 0; si < sizeof(propStacks) / sizeof(propStacks[0]); si++) {
        carafe_host_configure_font_slot(16, propStacks[si], 1.0f, 0, 700);
        for (size_t wi = 0; wi < 2; wi++) {
            int wt = weights[wi];
            CarafeCtCjkCaps caps = carafe_ct_caps_for(16, wt);
            assert(caps.closeFull && caps.openFull && caps.quoteMask == 0);
            float wHan = carafe_host_measure_text("国", 16, 16.0f, wt);

            // Reported exact repro strings must have zero glyph ink overlap
            assertCtLineNoGlyphInkOverlap(propStacks[si], "（管“不能混进什么”）", 16, 16.0f, wt);
            assertCtLineNoGlyphInkOverlap(propStacks[si], "（管“能请求什么、外层怎么接”）", 16, 16.0f, wt);

            for (size_t pi = 0; pi < sizeof(noCompressPairs) / sizeof(noCompressPairs[0]); pi++) {
                const char *pair = noCompressPairs[pi];
                NSString *ns = [NSString stringWithUTF8String:pair];
                NSString *s0 = [ns substringToIndex:1];
                NSString *s1 = [ns substringFromIndex:1];
                float w0 = carafe_host_measure_text(s0.UTF8String, 16, 16.0f, wt);
                float w1 = carafe_host_measure_text(s1.UTF8String, 16, 16.0f, wt);
                float wp = carafe_host_measure_text(pair, 16, 16.0f, wt);
                assert(fabsf(wp - (w0 + w1)) < 0.25f);
                assertCtLineNoGlyphInkOverlap(propStacks[si], pair, 16, 16.0f, wt);
            }
            for (size_t pi = 0; pi < sizeof(fullCompressPairs) / sizeof(fullCompressPairs[0]); pi++) {
                const char *pair = fullCompressPairs[pi];
                NSString *ns = [NSString stringWithUTF8String:pair];
                NSString *s0 = [ns substringToIndex:1];
                NSString *s1 = [ns substringFromIndex:1];
                float w0 = carafe_host_measure_text(s0.UTF8String, 16, 16.0f, wt);
                float w1 = carafe_host_measure_text(s1.UTF8String, 16, 16.0f, wt);
                float wp = carafe_host_measure_text(pair, 16, 16.0f, wt);
                assert(wp < w0 + w1 - wHan * 0.35f);
                assertCtLineNoGlyphInkOverlap(propStacks[si], pair, 16, 16.0f, wt);
            }
        }
    }

    // 1b. System UI serif & Charter + Songti SC (all pre-installed local fonts):
    //     never overlap curly quotes with CJK punctuation at regular or bold weights.
    const char *mixedStacks[] = {
        "ui-serif, Songti SC",
        "Charter, Songti SC",
    };
    for (size_t si = 0; si < 2; si++) {
        carafe_host_configure_font_slot(16, mixedStacks[si], 1.0f, 0, 700);
        for (size_t wi = 0; wi < 2; wi++) {
            int wt = weights[wi];
            CarafeCtCjkCaps kCaps = carafe_ct_caps_for(16, wt);
            assert(kCaps.quoteMask == 0);
            assertCtLineNoGlyphInkOverlap(mixedStacks[si], "（管“不能混进什么”）", 16, 16.0f, wt);
            assertCtLineNoGlyphInkOverlap(mixedStacks[si], "（“测试”）、（‘单’）", 16, 16.0f, wt);
        }
    }

    // 2. Pure full-width CJK fonts where curly quotes ARE 1.0em with half-aligned ink (Heiti SC / Hiragino Sans GB):
    //    quoteMask is 0xF and adjacent full-width quote+bracket pairs compress cleanly without overlap.
    const char *fullQuoteFonts[] = { "Heiti SC", "Hiragino Sans GB" };
    for (size_t fi = 0; fi < 2; fi++) {
        carafe_host_configure_font_slot(16, fullQuoteFonts[fi], 1.0f, 0, 700);
        for (size_t wi = 0; wi < 2; wi++) {
            int wt = weights[wi];
            CarafeCtCjkCaps hCaps = carafe_ct_caps_for(16, wt);
            if (hCaps.closeFull && hCaps.quoteMask == 0xFu && !hCaps.nativeChws) {
                float wHan = carafe_host_measure_text("国", 16, 16.0f, wt);
                float wQ = carafe_host_measure_text("”", 16, 16.0f, wt);
                float wC = carafe_host_measure_text("）", 16, 16.0f, wt);
                float wQC = carafe_host_measure_text("”）", 16, 16.0f, wt);
                assert(wQC < wQ + wC - wHan * 0.35f);
                assertCtLineNoGlyphInkOverlap(fullQuoteFonts[fi], "（管“不能混进什么”）", 16, 16.0f, wt);
                assertCtLineNoGlyphInkOverlap(fullQuoteFonts[fi], "（“测试”）", 16, 16.0f, wt);
            }
        }
    }

    // 3. Default system sans (ui-sans-serif + PingFang SC): zero ink overlap at 400 and 700
    carafe_host_configure_font_slot(16, "", 1.0f, 0, 0);
    for (size_t wi = 0; wi < 2; wi++) {
        int wt = weights[wi];
        assertCtLineNoGlyphInkOverlap("DefaultSans", "（管“不能混进什么”）", 0, 16.0f, wt);
        assertCtLineNoGlyphInkOverlap("DefaultSans", "（“测试”）、（‘单’）", 0, 16.0f, wt);
    }
    puts("PASS Apple CoreText proportional curly quotes (serif/sans, 400/700) zero ink overlap & full-width chws preserved");
}

static NSString *firstRunPostScriptName(CTFontRef font, NSString *text) {
    NSAttributedString *as = [[NSAttributedString alloc] initWithString:text attributes:@{
        (id)kCTFontAttributeName: (__bridge id)font,
    }];
    CTLineRef ln = CTLineCreateWithAttributedString((__bridge CFAttributedStringRef)as);
    assert(ln != NULL);
    CFArrayRef runs = CTLineGetGlyphRuns(ln);
    assert(runs && CFArrayGetCount(runs) > 0);
    CTRunRef r0 = (CTRunRef)CFArrayGetValueAtIndex(runs, 0);
    CFDictionaryRef attrs = CTRunGetAttributes(r0);
    CTFontRef rf = attrs ? (CTFontRef)CFDictionaryGetValue(attrs, kCTFontAttributeName) : font;
    NSString *ps = rf ? CFBridgingRelease(CTFontCopyPostScriptName(rf)) : @"";
    CFRelease(ln);
    return ps ?: @"";
}

static void testProseAndMonoSlots(void) {
    // 1. Configure FontProse (wire 16) with ui-serif + Songti SC cascade; FontSans (0) must stay untouched.
    carafe_host_configure_font_slot(16, "ui-serif, Songti SC", 1.0f, 0, 600);
    CTFontRef sansFont = carafe_ctfont(0, 14.5f, 400);
    CTFontRef proseFont = carafe_ctfont(16, 14.5f, 400);
    CTFontRef proseItFont = carafe_ctfont(18, 14.5f, 400);
    assert(sansFont != NULL && proseFont != NULL && proseItFont != NULL);

    NSString *sansLat = firstRunPostScriptName(sansFont, @"Hello");
    NSString *proseLat = firstRunPostScriptName(proseFont, @"Hello");
    NSString *proseCjk = firstRunPostScriptName(proseFont, @"世界");
    NSString *proseItLat = firstRunPostScriptName(proseItFont, @"Hello");
    assert(![sansLat isEqualToString:proseLat]);
    assert([proseLat containsString:@"NewYork"]);
    assert([proseCjk containsString:@"Songti"]);
    assert((CTFontGetSymbolicTraits(proseItFont) & kCTFontTraitItalic) != 0);
    assert([proseItLat containsString:@"Italic"]);

    // 2. Hot-switch FontMono (1) to Menlo and verify measurement & font resolution update cleanly, then restore.
    carafe_host_configure_font_slot(1, "Menlo, ui-monospace", 1.0f, 0, 0);
    CTFontRef monoMenlo = carafe_ctfont(1, 13.0f, 400);
    assert(monoMenlo != NULL);
    NSString *monoPs = firstRunPostScriptName(monoMenlo, @"fn()");
    assert([monoPs containsString:@"Menlo"]);

    // 3. Restore defaults and verify FontProse falls back cleanly to system Sans
    carafe_host_configure_font_slot(16, "", 1.0f, 0, 0);
    carafe_host_configure_font_slot(1, "", 1.0f, 0, 0);
    CTFontRef proseReset = carafe_ctfont(16, 14.5f, 400);
    NSString *proseResetLat = firstRunPostScriptName(proseReset, @"Hello");
    assert([proseResetLat isEqualToString:sansLat]);
    puts("PASS Apple CoreText FontProse cascade (ui-serif + Songti SC), FontProseItalic inheritance & FontMono hot-switch");
}

static void testSyntheticBold(void) {
    CarafeMetalRenderer *renderer = [CarafeMetalRenderer new];
    CTFontRef regFont = carafe_ctfont(0, 15.0f, 400);
    CTFontRef semiFont = carafe_ctfont(0, 15.0f, 600);
    CTFontRef boldFont = carafe_ctfont(0, 15.0f, 700);
    assert(regFont != NULL && semiFont != NULL && boldFont != NULL);

    // Real SemiBold/Bold faces never trigger synthetic bold; Regular face triggers level 1 (600) / level 2 (700).
    assert(carafe_synth_bold_level(regFont, 400) == 0);
    assert(carafe_synth_bold_level(regFont, 600) == 1);
    assert(carafe_synth_bold_level(regFont, 700) == 2);
    assert(carafe_synth_bold_level(semiFont, 600) == 0);
    assert(carafe_synth_bold_level(boldFont, 700) == 0);

    // Regular and synthetic-bold variants of the exact same CTFontRef get distinct atlas font IDs.
    uint32_t idReg = [renderer fontIdForFont:regFont textMatrix:CGAffineTransformIdentity hasNonIdTm:NO synthBold:0 dpr:3];
    uint32_t idSb  = [renderer fontIdForFont:regFont textMatrix:CGAffineTransformIdentity hasNonIdTm:NO synthBold:1 dpr:3];
    uint32_t idBd  = [renderer fontIdForFont:regFont textMatrix:CGAffineTransformIdentity hasNonIdTm:NO synthBold:2 dpr:3];
    assert(idReg != idSb && idSb != idBd && idReg != idBd);
    assert([renderer fontIdForFont:regFont textMatrix:CGAffineTransformIdentity hasNonIdTm:NO synthBold:1 dpr:3] == idSb);
    // carafe_host_invalidate_fonts flushes CTFont & measureText caches cleanly for hot font registration.
    (void)carafe_host_measure_text("probe", 0, 15.0f, 400);
    assert(g_ctfont_cache.count > 0 && g_mt_hot_n > 0);
    carafe_host_invalidate_fonts();
    assert(g_ctfont_cache.count == 0 && g_mt_hot_n == 0);
    puts("PASS Apple synthetic bold level gating, distinct atlas font IDs & host font cache invalidation");
}

// A frame emitted via `carafe_host_present` must ingest its inline promoted layers
// synchronously even if no drawable is presented before the next frame emits `LAYER_FLAG_CACHED`.
static void testDroppedDrawablePreservesInlineLayers(void) {
    id<MTLDevice> device = MTLCreateSystemDefaultDevice();
    if (!device) { puts("SKIP Metal dropped-drawable layer ingest test (no Metal device)"); return; }
    CarafeMetalRenderer *renderer = [[CarafeMetalRenderer alloc] initWithDevice:device];
    [renderer setViewportW:64.0f h:128.0f dpr:1.0f];
    MTLTextureDescriptor *desc = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatBGRA8Unorm
        width:64 height:128 mipmapped:NO];
    desc.usage = MTLTextureUsageRenderTarget;
    id<MTLTexture> target = [device newTextureWithDescriptor:desc];

    // Sidra arrays store an 8-byte header before payload elements.
    struct { int64_t hdr; int32_t v[6]; } ops1 = { 0, { 6, 1, 6, 1, 6, 1 } };
    struct { int64_t hdr; int32_t v[18]; } i32s1 = { 0, {
        0, 10, 1, 22, 0, 4,   // Base layer 0 (white background quad)
        1, 11, 1, 22, 0, 0,   // Overlay layer 1 (white canvas quad)
        20, 12, 1, 22, 0, 64, // Promoted overlay layer 20 (red bottom composer quad)
    } };
    struct { int64_t hdr; float v[126]; } f32s1 = { 0, {
        // Layer 0 header + white quad
        0,0,64,128, 0,0,1,1, 32,64, 0,0,64,128, 0,0,0,0,0,0,
        0,0,64,128, 1,1,1,1, 0,0,0,0, 0,0,0,0, 0,0, 0,0,64,128,
        // Layer 1 header + white quad
        0,0,64,128, 0,0,1,1, 32,64, 0,0,64,128, 0,0,0,0,0,0,
        0,0,64,128, 1,1,1,1, 0,0,0,0, 0,0,0,0, 0,0, 0,0,64,128,
        // Layer 20 header + red quad at bottom (y=96..120)
        0,96,64,24, 0,0,1,1, 32,108, 0,0,64,128, 0,0,0,0,0,0,
        4,96,56,24, 1,0,0,1, 0,0,0,0, 0,0,0,0, 0,0, 0,0,64,128,
    } };
    struct { int64_t hdr; const void *v[1]; } strs = { 0, { NULL } };

    // Frame 1: inline layers presented, drawable skipped (no renderIntoTexture call).
    carafe_host_present(&ops1, 6, &f32s1, 126, &i32s1, 18, &strs, 0, (int32_t)0xFFFFFFFFu);

    // Frame 2: next tick overwrites g_ops with cached-only headers (0 payload ops).
    struct { int64_t hdr; int32_t v[3]; } ops2 = { 0, { 6, 6, 6 } };
    struct { int64_t hdr; int32_t v[18]; } i32s2 = { 0, {
        0, 10, 0, 0, 0, 5,
        1, 11, 0, 0, 0, 1,
        20, 12, 0, 0, 0, 65,
    } };
    struct { int64_t hdr; float v[60]; } f32s2 = { 0, {
        0,0,64,128, 0,0,1,1, 32,64, 0,0,64,128, 0,0,0,0,0,0,
        0,0,64,128, 0,0,1,1, 32,64, 0,0,64,128, 0,0,0,0,0,0,
        0,96,64,24, 0,0,1,1, 32,108, 0,0,64,128, 0,0,0,0,0,0,
    } };
    carafe_host_present(&ops2, 3, &f32s2, 60, &i32s2, 18, &strs, 0, (int32_t)0xFFFFFFFFu);

    // First drawable arrives on Frame 2: promoted overlay layer 20 must render solid red.
    [renderer renderIntoTexture:target logicalW:64 logicalH:128 dpr:1];
    uint8_t pixels[128][64][4];
    [target getBytes:pixels bytesPerRow:sizeof(pixels[0]) fromRegion:MTLRegionMake2D(0, 0, 64, 128) mipmapLevel:0];
    assert(pixels[108][32][2] == 255 && pixels[108][32][1] == 0 && pixels[108][32][0] == 0);
    assert(pixels[40][32][2] == 255 && pixels[40][32][1] == 255 && pixels[40][32][0] == 255);
    puts("PASS Metal synchronous carafe_host_present ingestion preserves inline layers across dropped drawables");
}

static void testRoundedBorderAAAndCompositing(void) {
    id<MTLDevice> device = MTLCreateSystemDefaultDevice();
    if (!device) { puts("SKIP Metal rounded border AA test (no Metal device)"); return; }
    CarafeMetalRenderer *renderer = [[CarafeMetalRenderer alloc] initWithDevice:device];
    for (int dpr = 1; dpr <= 2; dpr++) {
        int rw = 96, rh = 96, pw = rw * dpr, ph = rh * dpr;
        [renderer setViewportW:(float)rw h:(float)rh dpr:(float)dpr];
        MTLTextureDescriptor *desc = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatBGRA8Unorm
            width:(NSUInteger)pw height:(NSUInteger)ph mipmapped:NO];
        desc.usage = MTLTextureUsageRenderTarget;
        id<MTLTexture> target = [device newTextureWithDescriptor:desc];

        int32_t ops[] = { 6, 1, 1, 1, 1, 1 };
        int32_t ints[] = { 0, 40 + dpr, 5, 110, 0, 4 };
        float floats[] = {
            0,0,96,96, 0,0,1,1, 0,0, 0,0,96,96, 0,0,0,0,0,0,
            0,0,96,72, 1,1,1,1, 0,0,0,0, 0,0,0,0, 0,0, 0,0,96,96,
            0,72,96,24, 0,0,1,1, 0,0,0,0, 0,0,0,0, 0,0, 0,0,96,96,
            // 1) 1px capsule with unclamped radius=999 on height=46 (x=8..88, y=4..50), #333 border on #FFF fill
            8,4,80,46, 1,1,1,1, 0.2f,0.2f,0.2f,1, 1,1,1,1, 999,0, 0,0,96,96,
            // 2) Hollow outline pill (fill=transparent, border=0.7) at y=54..68
            8,54,80,14, 0,0,0,0, 0.7f,0.7f,0.7f,1, 1,1,1,1, 7,0, 0,0,96,96,
            // 3) Opaque white card with translucent 20% black 1px border over pure blue bg (y=76..92)
            8,76,80,16, 1,1,1,1, 0,0,0,0.2f, 1,1,1,1, 6,0, 0,0,96,96,
        };
        g_ops = ops; g_op_count = 6; g_i32s = ints; g_i32_count = 6; g_f32s = floats; g_f32_count = 130; g_bg_color = 0xFFFFFFFFu;
        [renderer renderIntoTexture:target logicalW:(float)rw logicalH:(float)rh dpr:(float)dpr];

        uint8_t *px = (uint8_t *)calloc((size_t)(pw * ph * 4), 1);
        assert(px != NULL);
        [target getBytes:px bytesPerRow:(NSUInteger)(pw * 4) fromRegion:MTLRegionMake2D(0, 0, (NSUInteger)pw, (NSUInteger)ph) mipmapLevel:0];
        // BGRA8Unorm: index 0=B, 1=G, 2=R, 3=A
        #define PX_R(x, y) (px[((y) * pw + (x)) * 4 + 2])
        #define PX_B(x, y) (px[((y) * pw + (x)) * 4 + 0])
        // 1a) Zero outer halo bleed above top straight edge & crisp border on edge
        assert(PX_R(48 * dpr, 4 * dpr - 1) == 255);
        assert(abs((int)PX_R(48 * dpr, 4 * dpr) - 51) <= 2);
        assert(PX_R(48 * dpr, 5 * dpr) == 255);
        // 1b) 45deg arc ink present
        int ax = (int)floor((65.0 + 22.5 * M_SQRT1_2) * dpr);
        int ay = (int)floor((27.0 - 22.5 * M_SQRT1_2) * dpr);
        int minArcR = 255;
        for (int dy = -1; dy <= 1; dy++) for (int dx = -1; dx <= 1; dx++) {
            int r = PX_R(ax + dx, ay + dy);
            if (r < minArcR) minArcR = r;
        }
        assert(minArcR <= 95);
        // 2) Hollow outline pill: no double-premul dark halo
        for (int y = 53 * dpr; y < 70 * dpr; y++) {
            for (int x = 7 * dpr; x < 90 * dpr; x++) {
                assert(PX_R(x, y) >= 176);
            }
        }
        // 3) Translucent hairline over opaque white on blue bg: no blue background bleed
        int hlR = PX_R(48 * dpr, 76 * dpr);
        int hlB = PX_B(48 * dpr, 76 * dpr);
        assert(abs(hlR - 204) <= 3 && abs(hlB - hlR) <= 3);
        #undef PX_R
        #undef PX_B
        free(px);
    }
    puts("PASS Metal rounded border AA, radius clamping, hollow premul, and translucent hairline Source-Over");
}

static void testContinuousG2CornersAndExactCircles(void) {
    id<MTLDevice> device = MTLCreateSystemDefaultDevice();
    if (!device) { puts("SKIP Metal continuous G2 corner test (no Metal device)"); return; }
    CarafeMetalRenderer *renderer = [[CarafeMetalRenderer alloc] initWithDevice:device];

    // 1) 120x120 R=24 quad with 1px black border on white fill @ 4x DPR (room == 1.0)
    {
        int dpr = 4, rw = 136, rh = 136, pw = rw * dpr, ph = rh * dpr;
        [renderer setViewportW:(float)rw h:(float)rh dpr:(float)dpr];
        MTLTextureDescriptor *desc = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatBGRA8Unorm
            width:(NSUInteger)pw height:(NSUInteger)ph mipmapped:NO];
        desc.usage = MTLTextureUsageRenderTarget;
        id<MTLTexture> target = [device newTextureWithDescriptor:desc];

        int32_t ops[] = { 6, 1, 1 };
        int32_t ints[] = { 0, 50, 2, 44, 0, 4 };
        float floats[] = {
            0,0,136,136, 0,0,1,1, 0,0, 0,0,136,136, 0,0,0,0,0,0,
            0,0,136,136, 1,1,1,1, 0,0,0,0, 0,0,0,0, 0,0, 0,0,136,136,
            8,8,120,120, 1,1,1,1, 0,0,0,1, 1,1,1,1, 24,0, 0,0,136,136,
        };
        g_ops = ops; g_op_count = 3; g_i32s = ints; g_i32_count = 6; g_f32s = floats; g_f32_count = 64; g_bg_color = 0xFFFFFFFFu; g_frame_seq++;
        [renderer renderIntoTexture:target logicalW:(float)rw logicalH:(float)rh dpr:(float)dpr];
        uint8_t *px = (uint8_t *)calloc((size_t)(pw * ph * 4), 1);
        assert(px != NULL);
        [target getBytes:px bytesPerRow:(NSUInteger)(pw * 4) fromRegion:MTLRegionMake2D(0, 0, (NSUInteger)pw, (NSUInteger)ph) mipmapLevel:0];

        double (^bilin)(double, double) = ^double(double lx, double ly) {
            double fx = lx * dpr - 0.5, fy = ly * dpr - 0.5;
            int ix = (int)floor(fx), iy = (int)floor(fy);
            double tx = fx - ix, ty = fy - iy;
            double i00 = 1.0 - px[(iy * pw + ix) * 4 + 2] / 255.0;
            double i10 = 1.0 - px[(iy * pw + ix + 1) * 4 + 2] / 255.0;
            double i01 = 1.0 - px[((iy + 1) * pw + ix) * 4 + 2] / 255.0;
            double i11 = 1.0 - px[((iy + 1) * pw + ix + 1) * 4 + 2] / 255.0;
            return (1.0 - tx) * (1.0 - ty) * i00 + tx * (1.0 - ty) * i10
                 + (1.0 - tx) * ty * i01 + tx * ty * i11;
        };
        // 1a) Shoulder contour matches A1 (v=0.459px @ u=21.33px, distinctly separated from G1's 0.149px)
        double sx = 128.0 - 21.33, yA1 = 8.0;
        for (double y = 7.5; y <= 9.5; y += 0.01) {
            if (bilin(sx, y) >= 0.5) { yA1 = y; break; }
        }
        assert(fabs(yA1 - (8.0 + 0.459)) <= 0.08);

        // 1b) 0..90 deg 1px border width uniformity <= 0.01px along exact A1 normals
        double c = 0.94204524, Ra = 0.92, L = 1.52536758, p3y = 0.06958748;
        double ax = -1.26039433, bx = 0.51898590, cx = -0.13383420, R = 24.0;
        double (^stripW)(double, double, double, double) = ^double(double lx0, double ly0, double inx, double iny) {
            double tx = -iny, ty = inx, tot = 0.0;
            for (int k = 0; k < 8; k++) {
                double off = ((k - 3.5) / 8.0) * (M_SQRT2 / dpr), acc = 0.0;
                for (double s = -1.0; s <= 2.0001; s += 0.025) acc += bilin(lx0 + off * tx + s * inx, ly0 + off * ty + s * iny);
                tot += acc * 0.025;
            }
            return tot / 8.0;
        };
        double pts[6][4];
        pts[0][0] = 2.0; pts[0][1] = 0.0; pts[0][2] = 0.0; pts[0][3] = -1.0;
        double ts[2] = { 0.4, 0.7 };
        for (int i = 0; i < 2; i++) {
            double t = ts[i];
            double dxt = ax + t * (2.0 * bx + 3.0 * cx * t), dyt = 3.0 * p3y * t * t, spd = hypot(dxt, dyt);
            pts[1 + i][0] = L + t * (ax + t * (bx + t * cx));
            pts[1 + i][1] = p3y * t * t * t;
            pts[1 + i][2] = -dyt / spd;
            pts[1 + i][3] = dxt / spd;
        }
        double degs[3] = { 25.0, 35.0, 45.0 };
        for (int i = 0; i < 3; i++) {
            double th = degs[i] * M_PI / 180.0;
            pts[3 + i][0] = c - Ra * sin(th); pts[3 + i][1] = c - Ra * cos(th);
            pts[3 + i][2] = -sin(th); pts[3 + i][3] = -cos(th);
        }
        for (int i = 0; i < 6; i++) {
            double w1 = stripW(128.0 - pts[i][0] * R, 8.0 + pts[i][1] * R, pts[i][2], -pts[i][3]);
            double w2 = stripW(128.0 - pts[i][1] * R, 8.0 + pts[i][0] * R, pts[i][3], -pts[i][2]);
            assert(fabs(w1 - 1.0) <= 0.01 && fabs(w2 - 1.0) <= 0.01);
        }
        free(px);
    }

    // 2) Exact 34px/36px circles & 120x48 R=24 pill match FP64 analytical circle <= 1/255
    struct { int cid; float w, h, r; } exactCases[3] = {
        { 51, 34, 34, 17 }, { 52, 36, 36, 18 }, { 53, 120, 48, 24 },
    };
    for (int ci = 0; ci < 3; ci++) {
        int dpr = 2, rw = 136, rh = 64, pw = rw * dpr, ph = rh * dpr;
        [renderer setViewportW:(float)rw h:(float)rh dpr:(float)dpr];
        MTLTextureDescriptor *desc = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatBGRA8Unorm
            width:(NSUInteger)pw height:(NSUInteger)ph mipmapped:NO];
        desc.usage = MTLTextureUsageRenderTarget;
        id<MTLTexture> target = [device newTextureWithDescriptor:desc];
        int32_t ops[] = { 6, 1, 1 };
        int32_t ints[] = { 0, exactCases[ci].cid, 2, 44, 0, 4 };
        float floats[] = {
            0,0,136,64, 0,0,1,1, 0,0, 0,0,136,64, 0,0,0,0,0,0,
            0,0,136,64, 1,1,1,1, 0,0,0,0, 0,0,0,0, 0,0, 0,0,136,64,
            8,8,exactCases[ci].w,exactCases[ci].h, 0.9255f,0.9255f,0.9255f,1, 0,0,0,0, 0,0,0,0, exactCases[ci].r,0, 0,0,136,64,
        };
        g_ops = ops; g_op_count = 3; g_i32s = ints; g_i32_count = 6; g_f32s = floats; g_f32_count = 64; g_bg_color = 0xFFFFFFFFu; g_frame_seq++;
        [renderer renderIntoTexture:target logicalW:(float)rw logicalH:(float)rh dpr:(float)dpr];
        uint8_t *px = (uint8_t *)calloc((size_t)(pw * ph * 4), 1);
        assert(px != NULL);
        [target getBytes:px bytesPerRow:(NSUInteger)(pw * 4) fromRegion:MTLRegionMake2D(0, 0, (NSUInteger)pw, (NSUInteger)ph) mipmapLevel:0];
        double hx = exactCases[ci].w * 0.5, hy = exactCases[ci].h * 0.5, br = exactCases[ci].r;
        double cx0 = 8.0 + hx, cy0 = 8.0 + hy;
        for (int py = 0; py < ph; py++) for (int pxx = 0; pxx < pw; pxx++) {
            double lx = (pxx + 0.5) / dpr, ly = (py + 0.5) / dpr;
            double qx = fabs(lx - cx0) - hx + br, qy = fabs(ly - cy0) - hy + br;
            double sd = fmin(fmax(qx, qy), 0.0) + hypot(fmax(qx, 0.0), fmax(qy, 0.0)) - br;
            double cov = fmax(0.0, fmin(1.0, 0.5 - sd * dpr));
            int exp = (int)llround(255.0 * (1.0 - cov) + 0.9255 * 255.0 * cov);
            int got = px[(py * pw + pxx) * 4 + 2];
            assert(abs(got - exp) <= 1);
        }
        free(px);
    }

    // 3) Dynamic height growth (48 -> 48.05 -> 56 -> 140, W=120, R=24): zero glitches, smooth border ink
    float heights[4] = { 48.0f, 48.05f, 56.0f, 140.0f };
    double prevInk = 0.0;
    for (int hi = 0; hi < 4; hi++) {
        int dpr = 2, rw = 136, rh = 156, pw = rw * dpr, ph = rh * dpr;
        float H = heights[hi];
        [renderer setViewportW:(float)rw h:(float)rh dpr:(float)dpr];
        MTLTextureDescriptor *desc = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatBGRA8Unorm
            width:(NSUInteger)pw height:(NSUInteger)ph mipmapped:NO];
        desc.usage = MTLTextureUsageRenderTarget;
        id<MTLTexture> target = [device newTextureWithDescriptor:desc];
        int32_t ops[] = { 6, 1, 1 };
        int32_t ints[] = { 0, 60 + hi, 2, 44, 0, 4 };
        float floats[] = {
            0,0,136,156, 0,0,1,1, 0,0, 0,0,136,156, 0,0,0,0,0,0,
            0,0,136,156, 1,1,1,1, 0,0,0,0, 0,0,0,0, 0,0, 0,0,136,156,
            8,8,120,H, 1,1,1,1, 0,0,0,1, 1,1,1,1, 24,0, 0,0,136,156,
        };
        g_ops = ops; g_op_count = 3; g_i32s = ints; g_i32_count = 6; g_f32s = floats; g_f32_count = 64; g_bg_color = 0xFFFFFFFFu; g_frame_seq++;
        [renderer renderIntoTexture:target logicalW:(float)rw logicalH:(float)rh dpr:(float)dpr];
        uint8_t *px = (uint8_t *)calloc((size_t)(pw * ph * 4), 1);
        assert(px != NULL);
        [target getBytes:px bytesPerRow:(NSUInteger)(pw * 4) fromRegion:MTLRegionMake2D(0, 0, (NSUInteger)pw, (NSUInteger)ph) mipmapLevel:0];
        assert(px[((int)llround((8.0 + H * 0.5) * dpr) * pw + 68 * dpr) * 4 + 2] == 255);
        assert(px[(7 * dpr * pw + 68 * dpr) * 4 + 2] == 255);
        double inkSum = 0.0;
        for (int i = 0; i < pw * ph; i++) inkSum += (255 - px[i * 4 + 2]) / 255.0;
        double inkArea = inkSum / (dpr * dpr);
        if (prevInk > 0.0) {
            assert(inkArea >= prevInk - 0.1);
            if (hi == 1) assert(fabs(inkArea - prevInk) <= 1.0);
        }
        prevInk = inkArea;
        free(px);
    }
    puts("PASS Metal G2 continuous corners (A1 silhouette, <=0.01px 0..90deg border, exact 34/36px circles & pill, smooth H=48..140)");
}

static void testAdjacentPromotedLayerDoesNotHijackBaseScroll(void) {
    id<MTLDevice> device = MTLCreateSystemDefaultDevice();
    if (!device) { puts("SKIP Metal adjacent promoted layer scroll (no Metal device)"); return; }
    CarafeMetalRenderer *renderer = [[CarafeMetalRenderer alloc] initWithDevice:device];
    MTLTextureDescriptor *desc = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatBGRA8Unorm
        width:64 height:128 mipmapped:NO];
    desc.usage = MTLTextureUsageRenderTarget;
    id<MTLTexture> target = [device newTextureWithDescriptor:desc];
    // Base (Layer 0) has a left scroll viewport (0, 8, 32, 112) containing a red quad at x=4..28, y=48..64.
    // Layer 17 is an adjacent right sibling promoted layer (bx=32 == scR, bw=32, flags=128 LAYER_FLAG_HAS_SCROLL_CONTAINER)
    // containing a green quad at x=36..60, y=48..64 (exact layout of Loom Desktop Chat + Live Pane).
    // Layer 18 is a nested child promoted layer (flags=32|128) strictly inside Base's scroll viewport at x=4..28, y=80..96 (blue).
    int32_t ops[] = { 6, 1, 1, 6, 1, 6, 1 };
    int32_t ints[] = {
        0, 1, 2, 44, 0, 4,
        17, 1, 1, 22, 0, 128,
        18, 1, 1, 22, 0, 32 | 128,
    };
    float floats[] = {
        // Layer 0 header + black bg + red quad inside scrollClip(0,8,32,112)
        0,0,64,128, 0,0,1,1, 0,0, 0,0,64,128, 0,0,0,0,0,0,
        0,0,64,128, 0,0,0,1, 0,0,0,0, 0,0,0,0, 0,0, 0,0,64,128,
        4,48,24,16, 1,0,0,1, 0,0,0,0, 0,0,0,0, 0,0, 0,8,32,112,
        // Layer 17 header (adjacent sibling bx=32, by=0, bw=32, bh=128, flags=128) + green quad
        32,0,32,128, 0,0,1,1, 0,0, 32,0,32,128, 0,0,0,0,0,0,
        36,48,24,16, 0,1,0,1, 0,0,0,0, 0,0,0,0, 0,0, 32,8,32,112,
        // Layer 18 header (nested child inside scrollClip(0,8,32,112), flags=32|128) + blue quad
        4,80,24,16, 0,0,1,1, 0,0, 0,8,32,112, 0,0,0,0,0,0,
        4,80,24,16, 0,0,1,1, 0,0,0,0, 0,0,0,0, 0,0, 0,8,32,112,
    };
    g_ops = ops; g_op_count = 7; g_i32s = ints; g_i32_count = 18; g_f32s = floats; g_f32_count = 148;
    g_bg_color = 0x000000FFu; g_frame_seq++;
    [renderer renderIntoTexture:target logicalW:64 logicalH:128 dpr:1];

    // 1) Scrolling Base's left viewport (0,8,32,112) by deltaY=-20 MUST move Base red (48..64 -> 28..44)
    //    AND nested child Layer 18 blue (80..96 -> 60..76), while adjacent sibling Layer 17 green stays at 48..64!
    assert([renderer renderCompScrollIntoTexture:target drawable:nil clipX:0 clipY:8 clipW:32 clipH:112
                                          deltaY:-20 thumbY:10 inOverlay:NO]);
    uint8_t px[128][64][4];
    [target getBytes:px bytesPerRow:sizeof(px[0]) fromRegion:MTLRegionMake2D(0, 0, 64, 128) mipmapLevel:0];
    // Red moved to y=36 (BGRA: R=[2]), cleared at y=56
    assert(px[36][16][2] == 255 && px[56][16][2] == 0);
    // Blue nested child moved to y=68 (BGRA: B=[0]), cleared at y=88
    assert(px[68][16][0] == 255 && px[88][16][0] == 0);
    // Adjacent sibling green stayed at y=56 (BGRA: G=[1]), NOT moved to y=36
    assert(px[56][48][1] == 255 && px[36][48][1] == 0);

    // 2) Scrolling inside sibling Layer 17's own viewport (32,8,32,112) by deltaY=-16 MUST move Layer 17 green (48..64 -> 32..48)
    //    while Base red stays at 48..64 and Layer 18 blue stays at 80..96!
    assert([renderer renderCompScrollIntoTexture:target drawable:nil clipX:32 clipY:8 clipW:32 clipH:112
                                          deltaY:-16 thumbY:10 inOverlay:NO]);
    [target getBytes:px bytesPerRow:sizeof(px[0]) fromRegion:MTLRegionMake2D(0, 0, 64, 128) mipmapLevel:0];
    assert(px[40][48][1] == 255 && px[56][48][1] == 0);
    assert(px[56][16][2] == 255 && px[36][16][2] == 0);
    assert(px[88][16][0] == 255 && px[68][16][0] == 0);

    g_ops = NULL; g_i32s = NULL; g_f32s = NULL;
    puts("PASS Metal adjacent/nested promoted layers never hijack Base compScroll");
}

static void testMetalElasticOverscrollGpu(void) {
    id<MTLDevice> device = MTLCreateSystemDefaultDevice();
    if (!device) { puts("SKIP Metal GPU elastic overscroll (no Metal device)"); return; }
    CarafeMetalRenderer *renderer = [[CarafeMetalRenderer alloc] initWithDevice:device];
    MTLTextureDescriptor *desc = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatBGRA8Unorm
        width:64 height:128 mipmapped:NO];
    desc.usage = MTLTextureUsageRenderTarget;
    id<MTLTexture> target = [device newTextureWithDescriptor:desc];
    // Base (Layer 0) has two red bars inside scrollClip(0,8,64,112):
    //   top bar y=20..30 (center 25) and bottom bar y=80..90 (center 85).
    // Layer 19 is a promoted child (flags=32) at x=36..56, y=80..90 (green).
    int32_t ops[] = { 6, 1, 1, 1, 6, 1 };
    int32_t ints[] = { 0, 1, 3, 66, 0, 4, 19, 1, 1, 22, 0, 32 };
    float floats[] = {
        0,0,64,128, 0,0,1,1, 0,0, 0,0,64,128, 0,0,0,0,0,0,
        0,0,64,128, 0,0,0,1, 0,0,0,0, 0,0,0,0, 0,0, 0,0,64,128,
        8,20,20,10, 1,0,0,1, 0,0,0,0, 0,0,0,0, 0,0, 0,8,64,112,
        8,80,20,10, 1,0,0,1, 0,0,0,0, 0,0,0,0, 0,0, 0,8,64,112,
        36,80,20,10, 0,0,1,1, 0,0, 0,8,64,112, 0,0,0,0,0,0,
        36,80,20,10, 0,1,0,1, 0,0,0,0, 0,0,0,0, 0,0, 0,8,64,112,
    };
    g_ops = ops; g_op_count = 6; g_i32s = ints; g_i32_count = 12; g_f32s = floats; g_f32_count = 128;
    g_bg_color = 0x000000FFu; g_frame_seq++;
    [renderer renderIntoTexture:target logicalW:64 logicalH:128 dpr:1];
    CarafeMetalLayer *baseLayer = [renderer layerForId:0];
    id<MTLBuffer> origBuf = baseLayer->lastBuf;
    assert(origBuf != nil);

    // Elastic band: cut=55 -> dy=+12 (top bar 20..30 -> 32..42), tailDy=+4 (bottom red & green 80..90 -> 84..94)
    float bands[2] = { 55.0f, 12.0f };
    assert([renderer renderCompElasticScrollIntoTexture:target drawable:nil clipX:0 clipY:8 clipW:64 clipH:112
                                                 deltaY:0 thumbY:10 inOverlay:NO bands:bands bandCount:1 tailDy:4.0f]);
    assert(baseLayer->lastBuf == origBuf); // 0-upload GPU path
    uint8_t px[128][64][4];
    [target getBytes:px bytesPerRow:sizeof(px[0]) fromRegion:MTLRegionMake2D(0, 0, 64, 128) mipmapLevel:0];
    assert(px[37][16][2] == 255 && px[24][16][2] == 0);   // top red shifted +12 -> 32..42
    assert(px[89][16][2] == 255 && px[81][16][2] == 0);   // bottom red shifted +4 -> 84..94
    assert(px[89][46][1] == 255 && px[81][46][1] == 0);   // child promoted green shifted +4 -> 84..94

    // Drawable-only redraw without a new Sidra frame preserves elastic replay state
    [renderer renderIntoTexture:target logicalW:64 logicalH:128 dpr:1];
    [target getBytes:px bytesPerRow:sizeof(px[0]) fromRegion:MTLRegionMake2D(0, 0, 64, 128) mipmapLevel:0];
    assert(px[37][16][2] == 255 && px[89][46][1] == 255);

    // Verify 1:1 rigid pixel height preservation (0% vertical distortion) during active elastic shift
    int topRedRows = 0, botRedRows = 0, topFirst = -1, topLast = -1, botFirst = -1;
    for (int y = 8; y < 120; y++) {
        if (px[y][16][2] == 255 && px[y][16][0] == 0) {
            if (y < 60) { topRedRows++; if (topFirst < 0) topFirst = y; topLast = y; }
            else { botRedRows++; if (botFirst < 0) botFirst = y; }
        }
    }
    assert(topRedRows == 10 && botRedRows == 10); // strictly 1:1 height (10px -> 10px, 0% scaling!)
    assert(topFirst == 32 && topLast == 41 && botFirst == 84); // top shifted +12, bottom +4

    // Normal compScroll cleanly clears elastic state back to original rest positions
    assert([renderer renderCompScrollIntoTexture:target drawable:nil clipX:0 clipY:8 clipW:64 clipH:112
                                          deltaY:0 thumbY:10 inOverlay:NO]);
    [target getBytes:px bytesPerRow:sizeof(px[0]) fromRegion:MTLRegionMake2D(0, 0, 64, 128) mipmapLevel:0];
    assert(px[25][16][2] == 255 && px[37][16][2] == 0);
    assert(px[85][16][2] == 255 && px[85][46][1] == 255);

    // Now test bottom-edge pull widening gap (top -12 -> 8..18, bottom -4 -> 76..86: gap 50px -> 58px!)
    float botBands[2] = { 55.0f, -12.0f };
    assert([renderer renderCompElasticScrollIntoTexture:target drawable:nil clipX:0 clipY:8 clipW:64 clipH:112
                                                 deltaY:0 thumbY:10 inOverlay:NO bands:botBands bandCount:1 tailDy:-4.0f]);
    [target getBytes:px bytesPerRow:sizeof(px[0]) fromRegion:MTLRegionMake2D(0, 0, 64, 128) mipmapLevel:0];
    int bTopRows = 0, bBotRows = 0, bTopLast = -1, bBotFirst = -1;
    for (int y = 8; y < 120; y++) {
        if (px[y][16][2] == 255 && px[y][16][0] == 0) {
            if (y < 50) { bTopRows++; bTopLast = y; }
            else { bBotRows++; if (bBotFirst < 0) bBotFirst = y; }
        }
    }
    assert(bTopRows == 10 && bBotRows == 10); // 0% vertical distortion
    assert((bBotFirst - (bTopLast + 1)) == 58); // gap expanded from 50px -> 58px (no overlap!)

    // Strict top-header & bottom-dock viewport clipping during elastic overscroll:
    // Fixed blue header at y=0..24, fixed blue footer at y=104..128, scrollClip=(0,24,64,80).
    // Include an OP_SCROLL_CLIP overscan batch (q.clip.y=0) + promoted child (flags=32) pushed upward -20px into header!
    int32_t clipOps[] = { 6, 1, 1, 1, 8, 1, 8, 6, 1 };
    int32_t clipInts[] = { 0, 2, 6, 22 * 4 + 8, 0, 4, 20, 2, 1, 22, 0, 32 };
    float clipFloats[] = {
        0,0,64,128, 0,0,1,1, 0,0, 0,0,64,128, 0,0,0,0,0,0,
        0,0,64,24, 0,0,1,1, 0,0,0,0, 0,0,0,0, 0,0, 0,0,64,128,       // fixed blue top header (0..24)
        0,104,64,24, 0,0,1,1, 0,0,0,0, 0,0,0,0, 0,0, 0,0,64,128,     // fixed blue bottom dock (104..128)
        4,26,20,16, 1,0,0,1, 0,0,0,0, 0,0,0,0, 0,0, 0,24,64,80,      // Base red item near top of scrollClip
        0,24,64,80,                                                  // OP_SCROLL_CLIP open
        28,26,14,16, 1,1,0,1, 0,0,0,0, 0,0,0,0, 0,0, 0,0,64,128,     // Overscan yellow item with q.clip.y=0
        0,0,0,0,                                                     // OP_SCROLL_CLIP close
        46,26,14,16, 0,0,1,1, 0,0, 0,24,64,80, 0,0,0,0,0,0,          // Promoted child green item
        46,26,14,16, 0,1,0,1, 0,0,0,0, 0,0,0,0, 0,0, 0,0,64,128,
    };
    g_ops = clipOps; g_op_count = 9; g_i32s = clipInts; g_i32_count = 12; g_f32s = clipFloats; g_f32_count = 158;
    g_bg_color = 0x000000FFu; g_frame_seq++;
    [renderer renderIntoTexture:target logicalW:64 logicalH:128 dpr:1];
    float clipBands[2] = { 60.0f, -20.0f }; // pull upward -20px so y=26..42 -> y=6..22 (completely into header!)
    assert([renderer renderCompElasticScrollIntoTexture:target drawable:nil clipX:0 clipY:24 clipW:64 clipH:80
                                                 deltaY:0 thumbY:30 inOverlay:NO bands:clipBands bandCount:1 tailDy:-4.0f]);
    [target getBytes:px bytesPerRow:sizeof(px[0]) fromRegion:MTLRegionMake2D(0, 0, 64, 128) mipmapLevel:0];
    // Every pixel in top header (y=0..23) across Base red, overscan yellow, and promoted green MUST remain pure blue!
    for (int y = 0; y < 24; y++) {
        assert(px[y][14][0] == 255 && px[y][14][1] == 0 && px[y][14][2] == 0); // BGRA blue over red item
        assert(px[y][34][0] == 255 && px[y][34][1] == 0 && px[y][34][2] == 0); // BGRA blue over overscan yellow item
        assert(px[y][52][0] == 255 && px[y][52][1] == 0 && px[y][52][2] == 0); // BGRA blue over promoted green item
    }
    // Push downward +20px into bottom dock: every pixel in footer (y=104..127) MUST remain pure blue!
    float botClipBands[2] = { 60.0f, 90.0f };
    assert([renderer renderCompElasticScrollIntoTexture:target drawable:nil clipX:0 clipY:24 clipW:64 clipH:80
                                                 deltaY:0 thumbY:30 inOverlay:NO bands:botClipBands bandCount:1 tailDy:90.0f]);
    [target getBytes:px bytesPerRow:sizeof(px[0]) fromRegion:MTLRegionMake2D(0, 0, 64, 128) mipmapLevel:0];
    for (int y = 104; y < 128; y++) {
        assert(px[y][14][0] == 255 && px[y][14][1] == 0 && px[y][14][2] == 0);
        assert(px[y][34][0] == 255 && px[y][34][1] == 0 && px[y][34][2] == 0);
        assert(px[y][52][0] == 255 && px[y][52][1] == 0 && px[y][52][2] == 0);
    }

    g_ops = NULL; g_i32s = NULL; g_f32s = NULL;
    puts("PASS Metal zero-upload 64-band GPU elastic overscroll + 1:1 height + gap widening + strict header/footer clip");
}

// Off-screen overscan quota bar whose fill quad uses a local clip (y < scrollClip.y)
// must stay hidden behind the fixed header at rest and appear with exact fill + track
// proportions when GPU compScroll shifts it back into the scroll viewport.
static void testOverscanPushClipBarCompScroll(void) {
    id<MTLDevice> device = MTLCreateSystemDefaultDevice();
    if (!device) { puts("SKIP Metal overscan pushClip bar test (no Metal device)"); return; }
    CarafeMetalRenderer *renderer = [[CarafeMetalRenderer alloc] initWithDevice:device];
    MTLTextureDescriptor *desc = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatBGRA8Unorm
        width:64 height:128 mipmapped:NO];
    desc.usage = MTLTextureUsageRenderTarget;
    id<MTLTexture> target = [device newTextureWithDescriptor:desc];

    // Layer 0 (Base): white header (0..24) + OP_SCROLL_CLIP [0, 24, 64, 80] containing:
    //   Bar A (overscan above viewport at y=-40..-36): light-gray track (x=8..56) + dark fill clipped to x=8..44 (75%)
    //   Bar B (on-screen at y=60..64): light-gray track (x=8..56) + dark fill clipped to x=8..44 (75%)
    int32_t ops[] = { 6, 1, 8, 1, 1, 1, 1, 8 };
    int32_t ints[] = { 0, 1, 7, 22 * 5 + 8, 0, 4 };
    float floats[] = {
        0,0,64,128, 0,0,1,1, 0,0, 0,0,64,128, 0,0,0,0,0,0,
        // Header (white, y=0..24)
        0,0,64,24, 1,1,1,1, 0,0,0,0, 0,0,0,0, 0,0, 0,0,64,128,
        // OP_SCROLL_CLIP open [0, 24, 64, 80]
        0,24,64,80,
        // Bar A track (red=0.9, green=0.9, blue=0.9) at y=-40..h=4, clip=[8, 24, 48, 80]
        8,-40,48,4, 0.9f,0.9f,0.9f,1, 0,0,0,0, 0,0,0,0, 0,0, 8,24,48,80,
        // Bar A fill (dark blue-gray 0.2, 0.2, 0.3) at y=-40..h=4, local overscan clip=[8, -40, 36, 4]
        8,-40,48,4, 0.2f,0.2f,0.3f,1, 0,0,0,0, 0,0,0,0, 0,0, 8,-40,36,4,
        // Bar B track at y=60..h=4, clip=[8, 60, 48, 4]
        8,60,48,4, 0.9f,0.9f,0.9f,1, 0,0,0,0, 0,0,0,0, 0,0, 8,60,48,4,
        // Bar B fill at y=60..h=4, clip=[8, 60, 36, 4]
        8,60,48,4, 0.2f,0.2f,0.3f,1, 0,0,0,0, 0,0,0,0, 0,0, 8,60,36,4,
        // OP_SCROLL_CLIP close
        0,0,0,0,
    };
    g_ops = ops; g_op_count = 8; g_i32s = ints; g_i32_count = 6; g_f32s = floats; g_f32_count = 138;
    g_bg_color = 0xFFFFFFFFu; g_frame_seq++;
    [renderer renderIntoTexture:target logicalW:64 logicalH:128 dpr:1];

    uint8_t px[128][64][4];
    [target getBytes:px bytesPerRow:sizeof(px[0]) fromRegion:MTLRegionMake2D(0, 0, 64, 128) mipmapLevel:0];
    // At rest: header stays pure white; Bar B (y=62) is dark on x=20 (filled) and light-gray on x=50 (track)
    for (int y = 0; y < 24; y++) {
        assert(px[y][20][0] == 255 && px[y][20][1] == 255 && px[y][20][2] == 255);
    }
    assert(px[62][20][2] < 70 && px[62][50][2] > 210);

    // GPU compScroll down +80px: Bar A moves from y=-40..-36 into y=40..44 (strictly inside viewport 24..104)
    assert([renderer renderCompScrollIntoTexture:target drawable:nil clipX:0 clipY:24 clipW:64 clipH:80
                                          deltaY:80 thumbY:24 inOverlay:NO]);
    [target getBytes:px bytesPerRow:sizeof(px[0]) fromRegion:MTLRegionMake2D(0, 0, 64, 128) mipmapLevel:0];
    // Header still pure white (zero bleed)
    for (int y = 0; y < 24; y++) {
        assert(px[y][20][0] == 255 && px[y][20][1] == 255 && px[y][20][2] == 255);
    }
    // Bar A at y=42 MUST show dark fill on x=20 (inside 8..44) and light track on x=50 (inside 44..56)!
    assert(px[42][20][2] < 70 && px[42][50][2] > 210);

    g_ops = NULL; g_i32s = NULL; g_f32s = NULL;
    puts("PASS Metal overscan pushClip quota bar compScroll preserves fill & clips cleanly");
}

static void testLetterSpacingCoreText(void) {
    NSString *s = @"$24,580";
    CTFontRef font = carafe_ctfont(0, 24.0f, 600);
    assert(font != NULL);
    CTLineRef l0 = carafe_create_ctline_tracked(s, font, 0, 24.0f, 600, 0.0f);
    CTLineRef lWide = carafe_create_ctline_tracked(s, font, 0, 24.0f, 600, 3.0f);
    CTLineRef lTight = carafe_create_ctline_tracked(s, font, 0, 24.0f, 600, -0.5f);
    double w0 = CTLineGetTypographicBounds(l0, NULL, NULL, NULL);
    double wWide = CTLineGetTypographicBounds(lWide, NULL, NULL, NULL);
    double wTight = CTLineGetTypographicBounds(lTight, NULL, NULL, NULL);
    CFRelease(l0); CFRelease(lWide); CFRelease(lTight);
    // 7 chars -> 6 inter-char gaps: +18.0 and -3.0
    assert(fabs((wWide - w0) - 18.0) < 0.25);
    assert(fabs((wTight - w0) - (-3.0)) < 0.25);
    puts("PASS CoreText letterSpacing tracking bounds (+3.0 / -0.5)");
}

#import <objc/runtime.h>

static id testIvarObj(id obj, const char *name) {
    Ivar iv = class_getInstanceVariable([obj class], name);
    assert(iv != NULL);
    return object_getIvar(obj, iv);
}

static BOOL testRendererHasAnyAtlasTex(CarafeMetalRenderer *r) {
    Ivar iv = class_getInstanceVariable([r class], "_atlasTex");
    assert(iv != NULL);
    const void *const *arr = (const void *const *)((const char *)(__bridge const void *)r + ivar_getOffset(iv));
    for (int i = 0; i < CARAFE_ATLAS_PAGES; i++) if (arr[i] != NULL) return YES;
    return NO;
}

static size_t testRendererGlyphScratchCap(CarafeMetalRenderer *r) {
    Ivar iv = class_getInstanceVariable([r class], "_glyphScratchCap");
    assert(iv != NULL);
    return *(const size_t *)((const char *)(__bridge const void *)r + ivar_getOffset(iv));
}

static id<MTLTexture> makeSolidTexture(id<MTLDevice> device, NSUInteger w, NSUInteger h) {
    MTLTextureDescriptor *td = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatBGRA8Unorm
                                                                                  width:w
                                                                                 height:h
                                                                              mipmapped:NO];
    td.usage = MTLTextureUsageShaderRead;
    return [device newTextureWithDescriptor:td];
}

static void testImageCacheLruAndMemoryWarning(void) {
    id<MTLDevice> device = MTLCreateSystemDefaultDevice();
    if (!device) { puts("SKIP Metal image cache LRU test (no Metal device)"); return; }
    CarafeMetalRenderer *renderer = [[CarafeMetalRenderer alloc] initWithDevice:device];
    assert(renderer.imgCacheBudgetBytes == (256u * 1024u * 1024u));
    assert(renderer.imgCacheBytes == 0 && renderer.imgCacheCount == 0);

    // 1. DPR-scaled SVG byte cost must track pixel dimensions (width * height * 4), not logical outW * outH.
    NSString *svg = @"<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"100\" height=\"100\" viewBox=\"0 0 100 100\"><rect width=\"100\" height=\"100\" fill=\"#ff0000\"/></svg>";
    NSData *svgData = [svg dataUsingEncoding:NSUTF8StringEncoding];
    [renderer resetAtlasWithDpr:3.0f];
    float logW = 0, logH = 0;
    id<MTLTexture> svgTex = [renderer decodeImageData:svgData outW:&logW outH:&logH];
    assert(svgTex != nil && logW == 100.0f && logH == 100.0f);
    assert(svgTex.width == 300 && svgTex.height == 300);
    assert(carafe_mtl_tex_bytes(svgTex) == 300u * 300u * 4u);
    assert(carafe_mtl_tex_bytes(svgTex) > (size_t)(logW * logH * 4.0f));

    // 2. Byte-budget LRU eviction & hit promotion.
    const size_t oneTex = 64u * 64u * 4u; // 16 KiB
    renderer.imgCacheBudgetBytes = oneTex * 2u;
    renderer.imgCacheMaxEntries = 16u;

    CarafeImgEntry *ea = [renderer imgCacheInsertOrGetEntryForUrl:@"img://a" created:NULL];
    [renderer imgCacheSetTexture:makeSolidTexture(device, 64, 64) width:64 height:64 forEntry:ea];
    CarafeImgEntry *eb = [renderer imgCacheInsertOrGetEntryForUrl:@"img://b" created:NULL];
    [renderer imgCacheSetTexture:makeSolidTexture(device, 64, 64) width:64 height:64 forEntry:eb];
    assert(renderer.imgCacheCount == 2 && renderer.imgCacheBytes == oneTex * 2u);

    // Touch A so B becomes least recently used.
    CarafeImgEntry *hitA = [renderer imageEntryForUrl:@"img://a"];
    assert(hitA == ea);

    NSDictionary *imgCache = testIvarObj(renderer, "_imgCache");
    // Insert C: must evict B, retaining A and C.
    CarafeImgEntry *ec = [renderer imgCacheInsertOrGetEntryForUrl:@"img://c" created:NULL];
    [renderer imgCacheSetTexture:makeSolidTexture(device, 64, 64) width:64 height:64 forEntry:ec];
    assert(renderer.imgCacheCount == 2 && renderer.imgCacheBytes == oneTex * 2u);
    assert(imgCache[@"img://a"] == ea);
    assert(imgCache[@"img://b"] == nil);
    assert(imgCache[@"img://c"] == ec);

    // Lowering budget immediately evicts oldest entry (A), leaving C.
    renderer.imgCacheBudgetBytes = oneTex;
    assert(renderer.imgCacheCount == 1 && renderer.imgCacheBytes == oneTex);
    assert(imgCache[@"img://a"] == nil);
    assert(imgCache[@"img://c"] == ec);

    // Oversized single image evicts all older entries without looping.
    CarafeImgEntry *ebig = [renderer imgCacheInsertOrGetEntryForUrl:@"img://big" created:NULL];
    [renderer imgCacheSetTexture:makeSolidTexture(device, 128, 128) width:128 height:128 forEntry:ebig];
    assert(renderer.imgCacheCount == 1 && renderer.imgCacheBytes == 128u * 128u * 4u);
    assert(imgCache[@"img://big"] == ebig);

    // Clearing an existing entry with empty base64 drops byteCost to 0.
    [renderer uploadImageUrl:@"img://big" base64:@""];
    assert(renderer.imgCacheBytes == 0 && ebig->byteCost == 0 && ebig.tex == nil);

    // 3. Entry-count cap bounds zero-byte / failed entries.
    renderer.imgCacheBudgetBytes = 1024u * 1024u;
    renderer.imgCacheMaxEntries = 2u;
    for (int i = 0; i < 4; i++) {
        NSString *u = [NSString stringWithFormat:@"img://empty-%d", i];
        CarafeImgEntry *em = [renderer imgCacheInsertOrGetEntryForUrl:u created:NULL];
        [renderer imgCacheSetTexture:nil width:0 height:0 forEntry:em];
    }
    assert(renderer.imgCacheCount == 2);
    assert(imgCache[@"img://empty-0"] == nil);
    assert(imgCache[@"img://empty-1"] == nil);
    assert(imgCache[@"img://empty-2"] != nil);
    assert(imgCache[@"img://empty-3"] != nil);

    // 4. Memory warning clears image cache, atlas textures, glyph scratch, and layer buffers/imgTexs,
    //    then a rect-only redraw succeeds safely with nil _atlasTex[0..2].
    renderer.imgCacheMaxEntries = 16u;
    CarafeImgEntry *ew = [renderer imgCacheInsertOrGetEntryForUrl:@"img://warm" created:NULL];
    [renderer imgCacheSetTexture:makeSolidTexture(device, 64, 64) width:64 height:64 forEntry:ew];
    MTLTextureDescriptor *desc = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatBGRA8Unorm
        width:64 height:64 mipmapped:NO];
    desc.usage = MTLTextureUsageRenderTarget;
    id<MTLTexture> target = [device newTextureWithDescriptor:desc];
    int32_t ops[] = {6, 1};
    int32_t ints[] = {0, 1, 1, 22, 0, 4};
    float floats[] = {
        0,0,64,64, 0,0,1,1, 0,0, 0,0,64,64, 0,0,0,0,0,0,
        0,0,64,64, 1,0,0,1, 0,0,0,0, 0,0,0,0, 0,0, 0,0,64,64
    };
    g_ops = ops; g_op_count = 2; g_i32s = ints; g_i32_count = 6; g_f32s = floats; g_f32_count = 42;
    g_frame_seq++;
    [renderer renderIntoTexture:target logicalW:64 logicalH:64 dpr:1];
    CarafeMetalLayer *l0 = [renderer layerForId:0];
    [l0->imgTexs addObject:ew.tex];
    CarafeMetalLayer *stale = [renderer layerForId:42];
    (void)stale;
    assert(testRendererHasAnyAtlasTex(renderer));

    [renderer clearCachesForMemoryWarning];
    NSDictionary *layers = testIvarObj(renderer, "_layers");
    assert(renderer.imgCacheCount == 0 && renderer.imgCacheBytes == 0);
    assert(testIvarObj(renderer, "_imgLruHead") == nil && testIvarObj(renderer, "_imgLruTail") == nil);
    assert(!testRendererHasAnyAtlasTex(renderer));
    assert(testRendererGlyphScratchCap(renderer) == 0);
    assert(l0->imgTexs.count == 0 && l0->lastBuf == nil && l0->count == 0 && l0->batchCount == 0);
    assert(layers[@(42)] == nil);

    // Next frame must repack & render cleanly even with _atlasTex[0..2] == nil.
    g_frame_seq++;
    [renderer renderIntoTexture:target logicalW:64 logicalH:64 dpr:1];
    uint8_t px[4] = {0};
    [target getBytes:px bytesPerRow:4 fromRegion:MTLRegionMake2D(32, 32, 1, 1) mipmapLevel:0];
    assert(px[2] == 255 && px[0] == 0);

    // Subsequent glyph shaping must lazily recreate _atlasTex[0] without crashing.
    const CarafeGlyphSlot *gs = [renderer glyphSlotForFont:carafe_ctfont(0, 14.0f, 400) fontId:1 glyph:'A'
                                                textMatrix:CGAffineTransformIdentity hasNonIdTm:NO
                                                   isColor:NO synthBold:0 dpr:2.0f];
    assert(gs != NULL && testRendererHasAnyAtlasTex(renderer));

    g_ops = NULL; g_i32s = NULL; g_f32s = NULL;
    puts("PASS Metal image cache byte-budget LRU, SVG pixel accounting, and memory warning clear");
}

int main(void) {
    setvbuf(stdout, NULL, _IONBF, 0);
    @autoreleasepool {
        testFileHandle();
        testFallbackFonts();
        testBilingualAutospaceAndChws();
        testProportionalCurlyQuotesNoOverlap();
        testProseAndMonoSlots();
        testSyntheticBold();
        testLayerScroll();
        testHorizontalScroll();
        testOverlaySlideEdgeShadow();
        testPromotedOverlaySlideScrim();
        testDroppedDrawablePreservesInlineLayers();
        testRoundedBorderAAAndCompositing();
        testContinuousG2CornersAndExactCircles();
        testAdjacentPromotedLayerDoesNotHijackBaseScroll();
        testMetalElasticOverscrollGpu();
        testOverscanPushClipBarCompScroll();
        testLetterSpacingCoreText();
        testImageCacheLruAndMemoryWarning();
    }
}
