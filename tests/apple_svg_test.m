// Deterministic Native Apple SVG & `data:` URL Unit Test (`tests/apple_svg_test.m`)
// Verifies `carafe_apple_svg.h` (NSXMLParser + CoreGraphics + CoreText) on real SVGs,
// elliptical arcs, nested transforms, percent-encoded & base64 data URLs, text, and gradients.

#import <Foundation/Foundation.h>
#import <CoreGraphics/CoreGraphics.h>
#import <ImageIO/ImageIO.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#import "../host/apple/carafe_apple_svg.h"
#include <assert.h>
#include <stdio.h>
#include <stdlib.h>

static void save_bgra_png(const char *path, const uint8_t *bgra, size_t w, size_t h, CGColorSpaceRef cs) {
    CGDataProviderRef prov = CGDataProviderCreateWithData(NULL, bgra, w * h * 4u, NULL);
    CGImageRef img = CGImageCreate(w, h, 8, 32, w * 4u, cs,
                                   kCGImageAlphaPremultipliedFirst | kCGBitmapByteOrder32Little,
                                   prov, NULL, false, kCGRenderingIntentDefault);
    NSURL *url = [NSURL fileURLWithPath:[NSString stringWithUTF8String:path]];
    CGImageDestinationRef dst = CGImageDestinationCreateWithURL((__bridge CFURLRef)url, (__bridge CFStringRef)UTTypePNG.identifier, 1, NULL);
    if (dst && img) {
        CGImageDestinationAddImage(dst, img, NULL);
        CGImageDestinationFinalize(dst);
    }
    if (dst) CFRelease(dst);
    if (img) CGImageRelease(img);
    if (prov) CGDataProviderRelease(prov);
}

static void px_at(const uint8_t *bgra, size_t w, size_t x, size_t y, uint8_t *r, uint8_t *g, uint8_t *b, uint8_t *a) {
    const uint8_t *p = bgra + (y * w + x) * 4u;
    *b = p[0]; *g = p[1]; *r = p[2]; *a = p[3];
}

static int near_rgb(uint8_t r, uint8_t g, uint8_t b, int er, int eg, int eb, int tol) {
    return abs((int)r - er) <= tol && abs((int)g - eg) <= tol && abs((int)b - eb) <= tol;
}

int main(int argc, char **argv) {
    @autoreleasepool {
        const char *outDir = NULL;
        for (int i = 1; i + 1 < argc; i++) {
            if (strcmp(argv[i], "--out-dir") == 0) outDir = argv[i + 1];
        }

        CGColorSpaceRef cs = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
        assert(cs != NULL);

        // 1. SVG Signature Sniffing
        NSString *iconSvg =
            @"<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 256 256\" width=\"256\" height=\"256\">\n"
            @"  <title>Sidra Icon</title>\n"
            @"  <rect width=\"256\" height=\"256\" rx=\"56\" fill=\"#141312\"/>\n"
            @"  <g transform=\"translate(18, 18) scale(0.859375)\"><path d=\"M 198 76 A 70 46 0 0 0 64 82 C 64 114 94 124 132 132 C 166 139 182 148 182 168 A 54 34 0 0 1 78 176 L 54 188 A 80 54 0 0 0 208 168 C 208 132 178 120 140 112 C 106 105 90 96 90 80 A 44 26 0 0 1 174 86 Z\" fill=\"#FAF8F5\"/><rect x=\"108\" y=\"118\" width=\"40\" height=\"20\" rx=\"10\" fill=\"#D1432A\"/></g>\n"
            @"</svg>";
        NSString *logoSvg =
            @"<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 256 256\" width=\"256\" height=\"256\">\n"
            @"  <title>Sidra</title>\n"
            @"  <path d=\"M 198 76 A 70 46 0 0 0 64 82 C 64 114 94 124 132 132 C 166 139 182 148 182 168 A 54 34 0 0 1 78 176 L 54 188 A 80 54 0 0 0 208 168 C 208 132 178 120 140 112 C 106 105 90 96 90 80 A 44 26 0 0 1 174 86 Z\" fill=\"#141312\"/><rect x=\"108\" y=\"118\" width=\"40\" height=\"20\" rx=\"10\" fill=\"#D1432A\"/>\n"
            @"</svg>";

        NSData *iconData = [iconSvg dataUsingEncoding:NSUTF8StringEncoding];
        NSData *logoData = [logoSvg dataUsingEncoding:NSUTF8StringEncoding];
        assert(carafe_is_svg_data(iconData));
        assert(carafe_is_svg_data(logoData));
        assert(carafe_is_svg_data([@"\xEF\xBB\xBF  <?xml version=\"1.0\"?>\n<!-- hi -->\n<!DOCTYPE svg>\n<svg width=\"10\" height=\"10\"/>" dataUsingEncoding:NSUTF8StringEncoding]));
        assert(!carafe_is_svg_data([@"<!DOCTYPE html><html><svg></svg></html>" dataUsingEncoding:NSUTF8StringEncoding]));
        assert(!carafe_is_svg_data([@"{\"error\":\"not found\"}" dataUsingEncoding:NSUTF8StringEncoding]));
        const uint8_t pngMagic[8] = {0x89, 'P', 'N', 'G', 0x0D, 0x0A, 0x1A, 0x0A};
        assert(!carafe_is_svg_data([NSData dataWithBytes:pngMagic length:8]));

        // 2. RFC 2397 `data:` URL Decoding (percent-encoded UTF-8 + base64 + unescaped '%')
        NSString *pctUrl = @"data:image/svg+xml;charset=utf-8,%3Csvg%20xmlns=%22http://www.w3.org/2000/svg%22%20width=%22100%%22%20viewBox=%220%200%2020%2020%22%3E%3Ctext%3E%E4%B8%AD%E6%96%87%3C/text%3E%3C/svg%3E";
        NSData *pctDec = carafe_decode_data_url(pctUrl);
        assert(pctDec != nil && carafe_is_svg_data(pctDec));
        NSString *pctStr = [[NSString alloc] initWithData:pctDec encoding:NSUTF8StringEncoding];
        assert([pctStr containsString:@"width=\"100%\""]);
        assert([pctStr containsString:@"中文"]);

        NSString *b64Url = [NSString stringWithFormat:@"data:image/svg+xml;base64,%@", [iconData base64EncodedStringWithOptions:0]];
        NSData *b64Dec = carafe_decode_data_url(b64Url);
        assert(b64Dec != nil && [b64Dec isEqualToData:iconData]);

        // 3. Rasterize `icon.svg` (rounded dark rect + transformed S-curve arc/cubic path + red pill)
        size_t pw = 0, ph = 0;
        float lw = 0, lh = 0;
        uint8_t *iconBuf = carafe_svg_rasterize_bgra(iconData, cs, 2.0f, 2048u, &pw, &ph, &lw, &lh);
        assert(iconBuf != NULL && pw == 512 && ph == 512 && fabsf(lw - 256.0f) < 0.1f && fabsf(lh - 256.0f) < 0.1f);
        uint8_t r, g, b, a;
        // Corner outside rx=56 must be transparent
        px_at(iconBuf, pw, 4, 4, &r, &g, &b, &a);
        assert(a == 0);
        // Dark background pixel near top-center-left
        px_at(iconBuf, pw, 120, 40, &r, &g, &b, &a);
        assert(a == 255 && near_rgb(r, g, b, 0x14, 0x13, 0x12, 4));
        // Center red pill (18 + 0.859375 * 128 = 128 -> at 2x = 256)
        px_at(iconBuf, pw, 256, 256, &r, &g, &b, &a);
        assert(a == 255 && near_rgb(r, g, b, 0xD1, 0x43, 0x2A, 5));
        // Count light S-curve pixels (#FAF8F5) in upper and lower halves
        int whiteTop = 0, whiteBot = 0;
        for (size_t y = 0; y < ph; y++) {
            for (size_t x = 0; x < pw; x++) {
                px_at(iconBuf, pw, x, y, &r, &g, &b, &a);
                if (a > 240 && r > 235 && g > 235 && b > 230) {
                    if (y < ph / 2) whiteTop++; else whiteBot++;
                }
            }
        }
        assert(whiteTop > 3000 && whiteBot > 3000);
        if (outDir) {
            char path[512];
            snprintf(path, sizeof(path), "%s/test_icon.png", outDir);
            save_bgra_png(path, iconBuf, pw, ph, cs);
        }
        free(iconBuf);

        // 4. Rasterize `logo.svg` (transparent background + dark S-curve + red pill)
        uint8_t *logoBuf = carafe_svg_rasterize_bgra(logoData, cs, 2.0f, 2048u, &pw, &ph, &lw, &lh);
        assert(logoBuf != NULL && pw == 512 && ph == 512 && fabsf(lw - 256.0f) < 0.1f && fabsf(lh - 256.0f) < 0.1f);
        px_at(logoBuf, pw, 8, 8, &r, &g, &b, &a);
        assert(a == 0);
        px_at(logoBuf, pw, 256, 256, &r, &g, &b, &a);
        assert(a == 255 && near_rgb(r, g, b, 0xD1, 0x43, 0x2A, 5));
        int darkTop = 0, darkBot = 0;
        for (size_t y = 0; y < ph; y++) {
            for (size_t x = 0; x < pw; x++) {
                px_at(logoBuf, pw, x, y, &r, &g, &b, &a);
                if (a > 240 && r < 40 && g < 40 && b < 40) {
                    if (y < ph / 2) darkTop++; else darkBot++;
                }
            }
        }
        assert(darkTop > 4000 && darkBot > 4000);
        if (outDir) {
            char path[512];
            snprintf(path, sizeof(path), "%s/test_logo.png", outDir);
            save_bgra_png(path, logoBuf, pw, ph, cs);
        }
        free(logoBuf);

        // 5. Rasterize Loom-style diagram + math text + CSS + gradient + use + viewBox-only
        NSString *diagSvg =
            @"<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 240 120\">\n"
            @"  <defs>\n"
            @"    <linearGradient id=\"g1\" x1=\"0%\" y1=\"0%\" x2=\"100%\" y2=\"0%\">\n"
            @"      <stop offset=\"0%\" stop-color=\"#3B82F6\"/>\n"
            @"      <stop offset=\"100%\" stop-color=\"#16A34A\"/>\n"
            @"    </linearGradient>\n"
            @"    <circle id=\"dot\" cx=\"0\" cy=\"0\" r=\"6\" fill=\"#D1432A\"/>\n"
            @"  </defs>\n"
            @"  <style>.box { fill: #F8F8FA; stroke: #D4D4D8; stroke-width: 1.5; }</style>\n"
            @"  <rect class=\"box\" x=\"8\" y=\"8\" width=\"224\" height=\"104\" rx=\"8\"/>\n"
            @"  <rect x=\"20\" y=\"20\" width=\"200\" height=\"24\" rx=\"4\" fill=\"url(#g1)\"/>\n"
            @"  <line x1=\"20\" y1=\"60\" x2=\"220\" y2=\"60\" stroke=\"#71717A\" stroke-width=\"1.5\" stroke-dasharray=\"5 3\"/>\n"
            @"  <use href=\"#dot\" x=\"32\" y=\"88\"/>\n"
            @"  <text x=\"128\" y=\"92\" text-anchor=\"middle\" font-size=\"14\" font-weight=\"600\" fill=\"#18181B\">∑ Loom 图形</text>\n"
            @"</svg>";
        uint8_t *diagBuf = carafe_svg_rasterize_bgra([diagSvg dataUsingEncoding:NSUTF8StringEncoding], cs, 2.0f, 2048u, &pw, &ph, &lw, &lh);
        assert(diagBuf != NULL && pw == 480 && ph == 240 && fabsf(lw - 240.0f) < 0.1f && fabsf(lh - 120.0f) < 0.1f);
        // Gradient left (#3B82F6) vs right (#16A34A)
        px_at(diagBuf, pw, 50, 64, &r, &g, &b, &a);
        assert(a == 255 && b > r + 100);
        px_at(diagBuf, pw, 430, 64, &r, &g, &b, &a);
        assert(a == 255 && g > r + 80);
        // `<use href="#dot" x="32" y="88"/>` -> at 2x (64, 176) is red #D1432A
        px_at(diagBuf, pw, 64, 176, &r, &g, &b, &a);
        assert(a == 255 && near_rgb(r, g, b, 0xD1, 0x43, 0x2A, 8));
        // Text region around (150..360, 155..200) must contain dark glyph pixels
        int textPx = 0;
        for (size_t y = 155; y < 205; y++) {
            for (size_t x = 130; x < 380; x++) {
                px_at(diagBuf, pw, x, y, &r, &g, &b, &a);
                if (a > 200 && r < 100 && g < 100 && b < 100) textPx++;
            }
        }
        assert(textPx > 120);
        if (outDir) {
            char path[512];
            snprintf(path, sizeof(path), "%s/test_diag.png", outDir);
            save_bgra_png(path, diagBuf, pw, ph, cs);
        }
        free(diagBuf);

        CGColorSpaceRelease(cs);
        printf("[PASS] Apple native SVG rasterizer & RFC 2397 data: URL test (icon.svg, logo.svg, diagram/text/gradient/use)\n");
    }
    return 0;
}
