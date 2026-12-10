// Carafe Native Apple SVG Rasterizer & RFC 2397 `data:` URL Decoder (`host/apple/carafe_apple_svg.h`)
//
// Zero-dependency, thread-safe CoreGraphics + CoreText + NSXMLParser SVG 1.1 rasterizer shared
// by `carafe_macos.m` (AppKit) and `carafe_ios.m` (UIKit) via `carafe_apple_core.h`.
// Bridges the Apple ImageIO (`CGImageSource`) gap where `image/svg+xml` is not natively decoded.

#ifndef CARAFE_APPLE_SVG_H
#define CARAFE_APPLE_SVG_H

#import <Foundation/Foundation.h>
#import <CoreGraphics/CoreGraphics.h>
#import <CoreText/CoreText.h>
#include <ctype.h>
#include <math.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

// ============================================================================
// RFC 2397 `data:` URL Decoder (supports both `;base64,` and percent-encoded UTF-8)
// ============================================================================

static inline int carafe_svg_hex_val(uint8_t c) {
    if (c >= '0' && c <= '9') return (int)(c - '0');
    if (c >= 'a' && c <= 'f') return (int)(c - 'a' + 10);
    if (c >= 'A' && c <= 'F') return (int)(c - 'A' + 10);
    return -1;
}

static NSData *carafe_percent_decode_utf8_bytes(NSString *payload) {
    if (!payload) return nil;
    NSData *utf8 = [payload dataUsingEncoding:NSUTF8StringEncoding];
    if (!utf8 || utf8.length == 0) return utf8;
    const uint8_t *src = (const uint8_t *)utf8.bytes;
    NSUInteger n = utf8.length;
    uint8_t *out = (uint8_t *)malloc(n);
    if (!out) return nil;
    NSUInteger o = 0;
    for (NSUInteger i = 0; i < n; ) {
        if (src[i] == '%' && i + 2 < n) {
            int hi = carafe_svg_hex_val(src[i + 1]);
            int lo = carafe_svg_hex_val(src[i + 2]);
            if (hi >= 0 && lo >= 0) {
                out[o++] = (uint8_t)((hi << 4) | lo);
                i += 3;
                continue;
            }
        }
        out[o++] = src[i++];
    }
    return [NSData dataWithBytesNoCopy:out length:o freeWhenDone:YES];
}

static NSData *carafe_decode_data_url(NSString *urlStr) {
    if (!urlStr || ![urlStr hasPrefix:@"data:"]) return nil;
    NSRange comma = [urlStr rangeOfString:@","];
    if (comma.location == NSNotFound) return nil;
    NSString *meta = [[urlStr substringWithRange:NSMakeRange(5, comma.location - 5)] lowercaseString];
    NSString *payload = [urlStr substringFromIndex:comma.location + 1];
    BOOL isBase64 = [meta hasSuffix:@";base64"] || [meta isEqualToString:@"base64"] || [meta containsString:@";base64;"];
    if (isBase64) {
        return [[NSData alloc] initWithBase64EncodedString:payload options:NSDataBase64DecodingIgnoreUnknownCharacters];
    }
    return carafe_percent_decode_utf8_bytes(payload);
}

// ============================================================================
// SVG Signature Sniffing
// ============================================================================

static BOOL carafe_is_svg_data(NSData *data) {
    if (!data || data.length < 4) return NO;
    const uint8_t *b = (const uint8_t *)data.bytes;
    NSUInteger n = data.length;
    NSUInteger lim = n < 4096 ? n : 4096;
    NSUInteger i = 0;
    if (n >= 3 && b[0] == 0xEF && b[1] == 0xBB && b[2] == 0xBF) i = 3;
    for (int guard = 0; guard < 16 && i < lim; guard++) {
        while (i < lim && (b[i] == ' ' || b[i] == '\t' || b[i] == '\r' || b[i] == '\n')) i++;
        if (i + 4 <= lim && b[i] == '<') {
            if (b[i + 1] == '?') {
                // Skip XML processing instruction <?...?>
                NSUInteger j = i + 2;
                while (j + 1 < lim && !(b[j] == '?' && b[j + 1] == '>')) j++;
                if (j + 1 >= lim) return NO;
                i = j + 2;
                continue;
            }
            if (i + 4 <= lim && b[i + 1] == '!' && b[i + 2] == '-' && b[i + 3] == '-') {
                // Skip XML comment <!--...-->
                NSUInteger j = i + 4;
                while (j + 2 < lim && !(b[j] == '-' && b[j + 1] == '-' && b[j + 2] == '>')) j++;
                if (j + 2 >= lim) return NO;
                i = j + 3;
                continue;
            }
            if (i + 9 <= lim && b[i + 1] == '!' && strncasecmp((const char *)(b + i + 2), "doctype", 7) == 0) {
                NSUInteger j = i + 9;
                while (j < lim && b[j] != '>') j++;
                if (j >= lim) return NO;
                i = j + 1;
                continue;
            }
            if (strncasecmp((const char *)(b + i), "<svg", 4) == 0) {
                if (i + 4 == n) return YES;
                uint8_t next = b[i + 4];
                return (next == ' ' || next == '\t' || next == '\r' || next == '\n' || next == '>' || next == '/' || next == ':');
            }
            return NO;
        }
        return NO;
    }
    return NO;
}

// ============================================================================
// SVG DOM & CSS Representation
// ============================================================================

@interface CarafeSvgNode : NSObject
@property (nonatomic, copy) NSString *tag;
@property (nonatomic, copy) NSDictionary<NSString *, NSString *> *attrs;
@property (nonatomic, strong) NSMutableArray<CarafeSvgNode *> *children;
@property (nonatomic, strong) NSMutableString *text;
@end

@implementation CarafeSvgNode
- (instancetype)init {
    if ((self = [super init])) {
        _children = [[NSMutableArray alloc] init];
        _text = [[NSMutableString alloc] init];
    }
    return self;
}
@end

@interface CarafeSvgCssRule : NSObject
@property (nonatomic, copy) NSString *selector;
@property (nonatomic, copy) NSDictionary<NSString *, NSString *> *props;
@end

@implementation CarafeSvgCssRule
@end

static NSString *carafe_svg_strip_ns(NSString *name) {
    NSRange colon = [name rangeOfString:@":" options:NSBackwardsSearch];
    NSString *local = (colon.location != NSNotFound) ? [name substringFromIndex:colon.location + 1] : name;
    return [local lowercaseString];
}

static void carafe_svg_parse_style_decls(NSString *css, NSMutableDictionary<NSString *, NSString *> *out) {
    if (!css || css.length == 0) return;
    NSArray<NSString *> *parts = [css componentsSeparatedByString:@";"];
    NSCharacterSet *ws = [NSCharacterSet whitespaceAndNewlineCharacterSet];
    for (NSString *part in parts) {
        NSRange col = [part rangeOfString:@":"];
        if (col.location == NSNotFound) continue;
        NSString *k = [[[part substringToIndex:col.location] stringByTrimmingCharactersInSet:ws] lowercaseString];
        NSString *v = [[part substringFromIndex:col.location + 1] stringByTrimmingCharactersInSet:ws];
        if ([v hasSuffix:@"!important"]) {
            v = [[v substringToIndex:v.length - 10] stringByTrimmingCharactersInSet:ws];
        }
        if (k.length > 0 && v.length > 0) out[k] = v;
    }
}

static void carafe_svg_parse_stylesheet(NSString *css, NSMutableArray<CarafeSvgCssRule *> *rules) {
    if (!css || css.length == 0) return;
    // Strip /* ... */ comments
    NSMutableString *clean = [NSMutableString stringWithCapacity:css.length];
    NSUInteger i = 0, n = css.length;
    while (i < n) {
        if (i + 1 < n && [css characterAtIndex:i] == '/' && [css characterAtIndex:i + 1] == '*') {
            i += 2;
            while (i + 1 < n && !([css characterAtIndex:i] == '*' && [css characterAtIndex:i + 1] == '/')) i++;
            i = (i + 2 <= n) ? (i + 2) : n;
        } else {
            unichar ch = [css characterAtIndex:i++];
            [clean appendFormat:@"%C", ch];
        }
    }
    NSCharacterSet *ws = [NSCharacterSet whitespaceAndNewlineCharacterSet];
    NSUInteger pos = 0, len = clean.length;
    while (pos < len) {
        NSRange ob = [clean rangeOfString:@"{" options:0 range:NSMakeRange(pos, len - pos)];
        if (ob.location == NSNotFound) break;
        NSRange cb = [clean rangeOfString:@"}" options:0 range:NSMakeRange(ob.location + 1, len - ob.location - 1)];
        if (cb.location == NSNotFound) break;
        NSString *selStr = [[clean substringWithRange:NSMakeRange(pos, ob.location - pos)] stringByTrimmingCharactersInSet:ws];
        NSString *bodyStr = [clean substringWithRange:NSMakeRange(ob.location + 1, cb.location - ob.location - 1)];
        pos = cb.location + 1;
        if (selStr.length == 0 || [selStr hasPrefix:@"@"]) continue;
        NSMutableDictionary<NSString *, NSString *> *props = [NSMutableDictionary dictionary];
        carafe_svg_parse_style_decls(bodyStr, props);
        if (props.count == 0) continue;
        for (NSString *rawSel in [selStr componentsSeparatedByString:@","]) {
            NSString *s = [rawSel stringByTrimmingCharactersInSet:ws];
            if (s.length == 0) continue;
            CarafeSvgCssRule *r = [[CarafeSvgCssRule alloc] init];
            r.selector = s;
            r.props = props;
            [rules addObject:r];
        }
    }
}

@interface CarafeSvgParserDelegate : NSObject <NSXMLParserDelegate>
@property (nonatomic, strong) CarafeSvgNode *root;
@property (nonatomic, strong) NSMutableArray<CarafeSvgNode *> *stack;
@property (nonatomic, strong) NSMutableDictionary<NSString *, CarafeSvgNode *> *idMap;
@property (nonatomic, strong) NSMutableArray<CarafeSvgCssRule *> *cssRules;
@property (nonatomic, assign) NSInteger skipDepth;
@end

@implementation CarafeSvgParserDelegate
- (instancetype)init {
    if ((self = [super init])) {
        _stack = [[NSMutableArray alloc] init];
        _idMap = [[NSMutableDictionary alloc] init];
        _cssRules = [[NSMutableArray alloc] init];
    }
    return self;
}

- (void)parser:(NSXMLParser *)parser didStartElement:(NSString *)elementName
  namespaceURI:(NSString *)namespaceURI qualifiedName:(NSString *)qName
    attributes:(NSDictionary<NSString *, NSString *> *)attributeDict {
    (void)parser; (void)namespaceURI; (void)qName;
    if (_skipDepth > 0) { _skipDepth++; return; }
    NSString *tag = carafe_svg_strip_ns(elementName);
    if ([tag isEqualToString:@"script"] || [tag isEqualToString:@"title"]
        || [tag isEqualToString:@"desc"] || [tag isEqualToString:@"metadata"]) {
        _skipDepth = 1;
        return;
    }
    CarafeSvgNode *node = [[CarafeSvgNode alloc] init];
    node.tag = tag;
    if (attributeDict.count > 0) {
        NSMutableDictionary<NSString *, NSString *> *norm = [NSMutableDictionary dictionaryWithCapacity:attributeDict.count];
        for (NSString *k in attributeDict) {
            NSString *lk = carafe_svg_strip_ns(k);
            norm[lk] = attributeDict[k];
        }
        node.attrs = norm;
        NSString *nodeId = norm[@"id"];
        if (nodeId.length > 0) _idMap[nodeId] = node;
    } else {
        node.attrs = @{};
    }
    if (_stack.count > 0) {
        [_stack.lastObject.children addObject:node];
    } else if (!_root) {
        _root = node;
    }
    [_stack addObject:node];
}

- (void)parser:(NSXMLParser *)parser foundCharacters:(NSString *)string {
    (void)parser;
    if (_skipDepth > 0 || _stack.count == 0 || !string) return;
    [_stack.lastObject.text appendString:string];
}

- (void)parser:(NSXMLParser *)parser didEndElement:(NSString *)elementName
  namespaceURI:(NSString *)namespaceURI qualifiedName:(NSString *)qName {
    (void)parser; (void)elementName; (void)namespaceURI; (void)qName;
    if (_skipDepth > 0) { _skipDepth--; return; }
    if (_stack.count > 0) {
        CarafeSvgNode *done = _stack.lastObject;
        [_stack removeLastObject];
        if ([done.tag isEqualToString:@"style"] && done.text.length > 0) {
            carafe_svg_parse_stylesheet(done.text, _cssRules);
        }
    }
}
@end

// ============================================================================
// SVG Paint, Color & Style Inheritance
// ============================================================================

typedef enum {
    CarafeSvgPaintNone = 0,
    CarafeSvgPaintColor = 1,
    CarafeSvgPaintCurrentColor = 2,
    CarafeSvgPaintUrl = 3
} CarafeSvgPaintKind;

typedef struct {
    CarafeSvgPaintKind kind;
    CGFloat r, g, b, a;
    char urlId[96];
} CarafeSvgPaint;

typedef struct {
    CarafeSvgPaint fill;
    CarafeSvgPaint stroke;
    CGFloat fillOpacity;
    CGFloat strokeOpacity;
    CGFloat strokeWidth;
    BOOL fillRuleEvenOdd;
    CGLineCap lineCap;
    CGLineJoin lineJoin;
    CGFloat miterLimit;
    CGFloat dash[16];
    int dashCount;
    CGFloat dashOffset;
    CGFloat colorR, colorG, colorB, colorA;
    CGFloat fontSize;
    int fontFamily; // 0 = sans, 1 = mono, 2 = serif
    int fontWeight;
    BOOL fontItalic;
    int textAnchor;       // 0 = start, 1 = middle, 2 = end
    int dominantBaseline; // 0 = auto, 1 = middle/central, 2 = hanging
} CarafeSvgStyle;

static CarafeSvgStyle carafe_svg_default_style(void) {
    CarafeSvgStyle st;
    memset(&st, 0, sizeof(st));
    st.fill.kind = CarafeSvgPaintColor;
    st.fill.r = 0; st.fill.g = 0; st.fill.b = 0; st.fill.a = 1;
    st.stroke.kind = CarafeSvgPaintNone;
    st.fillOpacity = 1.0;
    st.strokeOpacity = 1.0;
    st.strokeWidth = 1.0;
    st.lineCap = kCGLineCapButt;
    st.lineJoin = kCGLineJoinMiter;
    st.miterLimit = 4.0;
    st.colorR = 0; st.colorG = 0; st.colorB = 0; st.colorA = 1;
    st.fontSize = 16.0;
    st.fontFamily = 0;
    st.fontWeight = 400;
    return st;
}

static BOOL carafe_svg_named_color(const char *s, uint32_t *outRgb) {
    typedef struct { const char *name; uint32_t rgb; } NamedCol;
    static const NamedCol table[] = {
        {"aliceblue",0xF0F8FF},{"antiquewhite",0xFAEBD7},{"aqua",0x00FFFF},{"aquamarine",0x7FFFD4},
        {"azure",0xF0FFFF},{"beige",0xF5F5DC},{"bisque",0xFFE4C4},{"black",0x000000},
        {"blue",0x0000FF},{"blueviolet",0x8A2BE2},{"brown",0xA52A2A},{"burlywood",0xDEB887},
        {"cadetblue",0x5F9EA0},{"chartreuse",0x7FFF00},{"chocolate",0xD2691E},{"coral",0xFF7F50},
        {"cornflowerblue",0x6495ED},{"crimson",0xDC143C},{"cyan",0x00FFFF},{"darkblue",0x00008B},
        {"darkcyan",0x008B8B},{"darkgoldenrod",0xB8860B},{"darkgray",0xA9A9A9},{"darkgreen",0x006400},
        {"darkgrey",0xA9A9A9},{"darkkhaki",0xBDB76B},{"darkmagenta",0x8B008B},{"darkolivegreen",0x556B2F},
        {"darkorange",0xFF8C00},{"darkorchid",0x9932CC},{"darkred",0x8B0000},{"darksalmon",0xE9967A},
        {"darkseagreen",0x8FBC8F},{"darkslateblue",0x483D8B},{"darkslategray",0x2F4F4F},{"darkslategrey",0x2F4F4F},
        {"darkturquoise",0x00CED1},{"darkviolet",0x9400D3},{"deeppink",0xFF1493},{"deepskyblue",0x00BFFF},
        {"dimgray",0x696969},{"dimgrey",0x696969},{"dodgerblue",0x1E90FF},{"firebrick",0xB22222},
        {"floralwhite",0xFFFAF0},{"forestgreen",0x228B22},{"fuchsia",0xFF00FF},{"gainsboro",0xDCDCDC},
        {"ghostwhite",0xF8F8FF},{"gold",0xFFD700},{"goldenrod",0xDAA520},{"gray",0x808080},
        {"green",0x008000},{"greenyellow",0xADFF2F},{"grey",0x808080},{"honeydew",0xF0FFF0},
        {"hotpink",0xFF69B4},{"indianred",0xCD5C5C},{"indigo",0x4B0082},{"ivory",0xFFFFF0},
        {"khaki",0xF0E68C},{"lavender",0xE6E6FA},{"lawngreen",0x7CFC00},{"lemonchiffon",0xFFFACD},
        {"lightblue",0xADD8E6},{"lightcoral",0xF08080},{"lightcyan",0xE0FFFF},{"lightgray",0xD3D3D3},
        {"lightgreen",0x90EE90},{"lightgrey",0xD3D3D3},{"lightpink",0xFFB6C1},{"lightsalmon",0xFFA07A},
        {"lightseagreen",0x20B2AA},{"lightskyblue",0x87CEFA},{"lightslategray",0x778899},{"lightsteelblue",0xB0C4DE},
        {"lightyellow",0xFFFFE0},{"lime",0x00FF00},{"limegreen",0x32CD32},{"linen",0xFAF0E6},
        {"magenta",0xFF00FF},{"maroon",0x800000},{"mediumaquamarine",0x66CDAA},{"mediumblue",0x0000CD},
        {"mediumorchid",0xBA55D3},{"mediumpurple",0x9370DB},{"mediumseagreen",0x3CB371},{"mediumslateblue",0x7B68EE},
        {"mediumspringgreen",0x00FA9A},{"mediumturquoise",0x48D1CC},{"mediumvioletred",0xC71585},{"midnightblue",0x191970},
        {"mintcream",0xF5FFFA},{"mistyrose",0xFFE4E1},{"moccasin",0xFFE4B5},{"navy",0x000080},
        {"oldlace",0xFDF5E6},{"olive",0x808000},{"olivedrab",0x6B8E23},{"orange",0xFFA500},
        {"orangered",0xFF4500},{"orchid",0xDA70D6},{"palegoldenrod",0xEEE8AA},{"palegreen",0x98FB98},
        {"paleturquoise",0xAFEEEE},{"palevioletred",0xDB7093},{"papayawhip",0xFFEFD5},{"peachpuff",0xFFDAB9},
        {"peru",0xCD853F},{"pink",0xFFC0CB},{"plum",0xDDA0DD},{"powderblue",0xB0E0E6},
        {"purple",0x800080},{"rebeccapurple",0x663399},{"red",0xFF0000},{"rosybrown",0xBC8F8F},
        {"royalblue",0x4169E1},{"saddlebrown",0x8B4513},{"salmon",0xFA8072},{"sandybrown",0xF4A460},
        {"seagreen",0x2E8B57},{"seashell",0xFFF5EE},{"sienna",0xA0522D},{"silver",0xC0C0C0},
        {"skyblue",0x87CEEB},{"slateblue",0x6A5ACD},{"slategray",0x708090},{"slategrey",0x708090},
        {"snow",0xFFFAFA},{"springgreen",0x00FF7F},{"steelblue",0x4682B4},{"tan",0xD2B48C},
        {"teal",0x008080},{"thistle",0xD8BFD8},{"tomato",0xFF6347},{"turquoise",0x40E0D0},
        {"violet",0xEE82EE},{"wheat",0xF5DEB3},{"white",0xFFFFFF},{"whitesmoke",0xF5F5F5},
        {"yellow",0xFFFF00},{"yellowgreen",0x9ACD32}
    };
    size_t count = sizeof(table) / sizeof(table[0]);
    for (size_t i = 0; i < count; i++) {
        if (strcasecmp(s, table[i].name) == 0) { *outRgb = table[i].rgb; return YES; }
    }
    return NO;
}

static BOOL carafe_svg_parse_paint(NSString *raw, CarafeSvgPaint *out) {
    if (!raw) return NO;
    NSString *s = [raw stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
    if (s.length == 0) return NO;
    NSString *low = [s lowercaseString];
    if ([low isEqualToString:@"inherit"]) return NO;
    if ([low isEqualToString:@"none"]) {
        memset(out, 0, sizeof(*out));
        out->kind = CarafeSvgPaintNone;
        return YES;
    }
    if ([low isEqualToString:@"transparent"]) {
        memset(out, 0, sizeof(*out));
        out->kind = CarafeSvgPaintColor;
        out->a = 0.0;
        return YES;
    }
    if ([low isEqualToString:@"currentcolor"]) {
        memset(out, 0, sizeof(*out));
        out->kind = CarafeSvgPaintCurrentColor;
        return YES;
    }
    if ([low hasPrefix:@"url("]) {
        NSRange hash = [s rangeOfString:@"#"];
        NSRange close = [s rangeOfString:@")" options:0 range:NSMakeRange(4, s.length - 4)];
        if (hash.location != NSNotFound && close.location != NSNotFound && close.location > hash.location + 1) {
            NSString *gid = [[s substringWithRange:NSMakeRange(hash.location + 1, close.location - hash.location - 1)]
                             stringByTrimmingCharactersInSet:[NSCharacterSet characterSetWithCharactersInString:@" '\" \t"]];
            memset(out, 0, sizeof(*out));
            out->kind = CarafeSvgPaintUrl;
            strlcpy(out->urlId, gid.UTF8String ?: "", sizeof(out->urlId));
            return YES;
        }
        return NO;
    }
    const char *cs = low.UTF8String;
    if (!cs) return NO;
    if (cs[0] == '#') {
        size_t hl = strlen(cs + 1);
        uint32_t r = 0, g = 0, b = 0, a = 255;
        if (hl == 3 || hl == 4) {
            int r0 = carafe_svg_hex_val((uint8_t)cs[1]), g0 = carafe_svg_hex_val((uint8_t)cs[2]), b0 = carafe_svg_hex_val((uint8_t)cs[3]);
            int a0 = (hl == 4) ? carafe_svg_hex_val((uint8_t)cs[4]) : 15;
            if (r0 < 0 || g0 < 0 || b0 < 0 || a0 < 0) return NO;
            r = (uint32_t)(r0 * 17); g = (uint32_t)(g0 * 17); b = (uint32_t)(b0 * 17); a = (uint32_t)(a0 * 17);
        } else if (hl == 6 || hl == 8) {
            int v[8];
            for (size_t k = 0; k < hl; k++) { v[k] = carafe_svg_hex_val((uint8_t)cs[1 + k]); if (v[k] < 0) return NO; }
            r = (uint32_t)((v[0] << 4) | v[1]);
            g = (uint32_t)((v[2] << 4) | v[3]);
            b = (uint32_t)((v[4] << 4) | v[5]);
            if (hl == 8) a = (uint32_t)((v[6] << 4) | v[7]);
        } else {
            return NO;
        }
        memset(out, 0, sizeof(*out));
        out->kind = CarafeSvgPaintColor;
        out->r = (CGFloat)r / 255.0; out->g = (CGFloat)g / 255.0; out->b = (CGFloat)b / 255.0; out->a = (CGFloat)a / 255.0;
        return YES;
    }
    if (strncmp(cs, "rgb(", 4) == 0 || strncmp(cs, "rgba(", 5) == 0) {
        const char *p = strchr(cs, '(');
        if (!p) return NO;
        p++;
        double vals[4] = {0, 0, 0, 1};
        BOOL isPct[4] = {NO, NO, NO, NO};
        int cnt = 0;
        while (*p && *p != ')' && cnt < 4) {
            while (*p == ' ' || *p == '\t' || *p == ',' || *p == '/') p++;
            if (*p == ')' || !*p) break;
            char *end = NULL;
            vals[cnt] = strtod(p, &end);
            if (end == p) break;
            p = end;
            if (*p == '%') { isPct[cnt] = YES; p++; }
            cnt++;
        }
        if (cnt < 3) return NO;
        memset(out, 0, sizeof(*out));
        out->kind = CarafeSvgPaintColor;
        out->r = fmax(0.0, fmin(1.0, isPct[0] ? vals[0] / 100.0 : vals[0] / 255.0));
        out->g = fmax(0.0, fmin(1.0, isPct[1] ? vals[1] / 100.0 : vals[1] / 255.0));
        out->b = fmax(0.0, fmin(1.0, isPct[2] ? vals[2] / 100.0 : vals[2] / 255.0));
        out->a = (cnt >= 4) ? fmax(0.0, fmin(1.0, isPct[3] ? vals[3] / 100.0 : vals[3])) : 1.0;
        return YES;
    }
    uint32_t namedRgb = 0;
    if (carafe_svg_named_color(cs, &namedRgb)) {
        memset(out, 0, sizeof(*out));
        out->kind = CarafeSvgPaintColor;
        out->r = (CGFloat)((namedRgb >> 16) & 0xFF) / 255.0;
        out->g = (CGFloat)((namedRgb >> 8) & 0xFF) / 255.0;
        out->b = (CGFloat)(namedRgb & 0xFF) / 255.0;
        out->a = 1.0;
        return YES;
    }
    return NO;
}

// ============================================================================
// Number, Length & Transform Parsing
// ============================================================================

static double carafe_svg_parse_length(NSString *s, double refLen, double fallback, BOOL *outValid) {
    if (outValid) *outValid = NO;
    if (!s || s.length == 0) return fallback;
    const char *cs = s.UTF8String;
    if (!cs) return fallback;
    while (*cs == ' ' || *cs == '\t' || *cs == '\r' || *cs == '\n') cs++;
    if (!*cs) return fallback;
    char *end = NULL;
    double v = strtod(cs, &end);
    if (end == cs) return fallback;
    while (*end == ' ' || *end == '\t') end++;
    if (*end == '%') {
        if (outValid) *outValid = (refLen > 0.0);
        return (refLen > 0.0) ? (v * 0.01 * refLen) : fallback;
    }
    if (strncasecmp(end, "pt", 2) == 0) v *= (96.0 / 72.0);
    else if (strncasecmp(end, "em", 2) == 0 || strncasecmp(end, "rem", 3) == 0) v *= 16.0;
    else if (strncasecmp(end, "pc", 2) == 0) v *= 16.0;
    else if (strncasecmp(end, "in", 2) == 0) v *= 96.0;
    else if (strncasecmp(end, "cm", 2) == 0) v *= (96.0 / 2.54);
    else if (strncasecmp(end, "mm", 2) == 0) v *= (96.0 / 25.4);
    if (outValid) *outValid = YES;
    return v;
}

static BOOL carafe_svg_read_num(const char **pp, double *outVal) {
    const char *p = *pp;
    while (*p == ' ' || *p == '\t' || *p == '\r' || *p == '\n' || *p == ',') p++;
    if (!*p) { *pp = p; return NO; }
    char *end = NULL;
    double v = strtod(p, &end);
    if (end == p) { *pp = p; return NO; }
    *pp = end;
    *outVal = v;
    return YES;
}

static BOOL carafe_svg_read_flag(const char **pp, int *outFlag) {
    const char *p = *pp;
    while (*p == ' ' || *p == '\t' || *p == '\r' || *p == '\n' || *p == ',') p++;
    if (*p == '0' || *p == '1') {
        *outFlag = (*p == '1') ? 1 : 0;
        *pp = p + 1;
        return YES;
    }
    *pp = p;
    return NO;
}

static void carafe_svg_apply_transform(CGContextRef cg, NSString *tfStr) {
    if (!tfStr || tfStr.length == 0) return;
    const char *p = tfStr.UTF8String;
    if (!p) return;
    while (*p) {
        while (*p == ' ' || *p == '\t' || *p == '\r' || *p == '\n' || *p == ',') p++;
        if (!*p) break;
        const char *nameStart = p;
        while (*p && isalpha((unsigned char)*p)) p++;
        size_t nameLen = (size_t)(p - nameStart);
        while (*p == ' ' || *p == '\t') p++;
        if (*p != '(') break;
        p++;
        double args[6] = {0};
        int argc = 0;
        while (*p && *p != ')' && argc < 6) {
            if (!carafe_svg_read_num(&p, &args[argc])) break;
            argc++;
        }
        while (*p && *p != ')') p++;
        if (*p == ')') p++;

        CGAffineTransform m = CGAffineTransformIdentity;
        if (nameLen == 9 && strncasecmp(nameStart, "translate", 9) == 0 && argc >= 1) {
            m = CGAffineTransformMakeTranslation((CGFloat)args[0], (CGFloat)(argc >= 2 ? args[1] : 0.0));
        } else if (nameLen == 5 && strncasecmp(nameStart, "scale", 5) == 0 && argc >= 1) {
            m = CGAffineTransformMakeScale((CGFloat)args[0], (CGFloat)(argc >= 2 ? args[1] : args[0]));
        } else if (nameLen == 6 && strncasecmp(nameStart, "rotate", 6) == 0 && argc >= 1) {
            CGFloat rad = (CGFloat)(args[0] * M_PI / 180.0);
            if (argc >= 3) {
                CGContextTranslateCTM(cg, (CGFloat)args[1], (CGFloat)args[2]);
                CGContextRotateCTM(cg, rad);
                CGContextTranslateCTM(cg, -(CGFloat)args[1], -(CGFloat)args[2]);
                continue;
            }
            m = CGAffineTransformMakeRotation(rad);
        } else if (nameLen == 5 && strncasecmp(nameStart, "skewx", 5) == 0 && argc >= 1) {
            m = CGAffineTransformMake(1, 0, (CGFloat)tan(args[0] * M_PI / 180.0), 1, 0, 0);
        } else if (nameLen == 5 && strncasecmp(nameStart, "skewy", 5) == 0 && argc >= 1) {
            m = CGAffineTransformMake(1, (CGFloat)tan(args[0] * M_PI / 180.0), 0, 1, 0, 0);
        } else if (nameLen == 6 && strncasecmp(nameStart, "matrix", 6) == 0 && argc >= 6) {
            m = CGAffineTransformMake((CGFloat)args[0], (CGFloat)args[1], (CGFloat)args[2],
                                      (CGFloat)args[3], (CGFloat)args[4], (CGFloat)args[5]);
        }
        CGContextConcatCTM(cg, m);
    }
}

// ============================================================================
// Complete SVG 1.1 Path Parser (including exact W3C F.6 Elliptical Arcs)
// ============================================================================

static double carafe_svg_vec_angle(double ux, double uy, double vx, double vy) {
    double dot = ux * vx + uy * vy;
    double len = sqrt((ux * ux + uy * uy) * (vx * vx + vy * vy));
    if (len < 1e-12) return 0.0;
    double c = fmax(-1.0, fmin(1.0, dot / len));
    double ang = acos(c);
    if (ux * vy - uy * vx < 0.0) ang = -ang;
    return ang;
}

static void carafe_svg_add_arc(
    CGMutablePathRef path,
    double x1, double y1,
    double rxIn, double ryIn,
    double xAxisRotDeg,
    int largeArc, int sweep,
    double x2, double y2
) {
    if (fabs(x1 - x2) < 1e-9 && fabs(y1 - y2) < 1e-9) return;
    double rx = fabs(rxIn), ry = fabs(ryIn);
    if (rx < 1e-6 || ry < 1e-6) {
        CGPathAddLineToPoint(path, NULL, (CGFloat)x2, (CGFloat)y2);
        return;
    }
    double phi = xAxisRotDeg * M_PI / 180.0;
    double cosPhi = cos(phi), sinPhi = sin(phi);
    double dx2 = (x1 - x2) * 0.5, dy2 = (y1 - y2) * 0.5;
    double x1p =  cosPhi * dx2 + sinPhi * dy2;
    double y1p = -sinPhi * dx2 + cosPhi * dy2;

    double rx2 = rx * rx, ry2 = ry * ry;
    double x1p2 = x1p * x1p, y1p2 = y1p * y1p;
    double lam = x1p2 / rx2 + y1p2 / ry2;
    if (lam > 1.0) {
        double s = sqrt(lam);
        rx *= s; ry *= s;
        rx2 = rx * rx; ry2 = ry * ry;
    }

    double num = fmax(0.0, rx2 * ry2 - rx2 * y1p2 - ry2 * x1p2);
    double den = rx2 * y1p2 + ry2 * x1p2;
    double coef = (den > 1e-12) ? sqrt(num / den) : 0.0;
    if (largeArc == sweep) coef = -coef;
    double cxp =  coef * (rx * y1p / ry);
    double cyp = -coef * (ry * x1p / rx);

    double cx = cosPhi * cxp - sinPhi * cyp + (x1 + x2) * 0.5;
    double cy = sinPhi * cxp + cosPhi * cyp + (y1 + y2) * 0.5;

    double ux = (x1p - cxp) / rx, uy = (y1p - cyp) / ry;
    double vx = (-x1p - cxp) / rx, vy = (-y1p - cyp) / ry;
    double theta1 = carafe_svg_vec_angle(1.0, 0.0, ux, uy);
    double dTheta = carafe_svg_vec_angle(ux, uy, vx, vy);
    if (!sweep && dTheta > 0.0) dTheta -= 2.0 * M_PI;
    if (sweep && dTheta < 0.0) dTheta += 2.0 * M_PI;

    int segs = (int)ceil(fabs(dTheta) / (M_PI * 0.5));
    if (segs < 1) segs = 1;
    double delta = dTheta / (double)segs;
    double alpha = (4.0 / 3.0) * tan(delta * 0.25);

    for (int i = 0; i < segs; i++) {
        double t1 = theta1 + i * delta;
        double t2 = t1 + delta;
        double c1u = cos(t1) - alpha * sin(t1), s1u = sin(t1) + alpha * cos(t1);
        double c2u = cos(t2) + alpha * sin(t2), s2u = sin(t2) - alpha * cos(t2);
        double p2u = cos(t2),                   q2u = sin(t2);
        double cp1x = cx + cosPhi * rx * c1u - sinPhi * ry * s1u;
        double cp1y = cy + sinPhi * rx * c1u + cosPhi * ry * s1u;
        double cp2x = cx + cosPhi * rx * c2u - sinPhi * ry * s2u;
        double cp2y = cy + sinPhi * rx * c2u + cosPhi * ry * s2u;
        double epx  = (i == segs - 1) ? x2 : (cx + cosPhi * rx * p2u - sinPhi * ry * q2u);
        double epy  = (i == segs - 1) ? y2 : (cy + sinPhi * rx * p2u + cosPhi * ry * q2u);
        CGPathAddCurveToPoint(path, NULL, (CGFloat)cp1x, (CGFloat)cp1y,
                              (CGFloat)cp2x, (CGFloat)cp2y, (CGFloat)epx, (CGFloat)epy);
    }
}

static CGMutablePathRef carafe_svg_parse_path(NSString *dStr) {
    CGMutablePathRef path = CGPathCreateMutable();
    if (!dStr || dStr.length == 0) return path;
    const char *p = dStr.UTF8String;
    if (!p) return path;

    double cx = 0, cy = 0, sx = 0, sy = 0;
    double lastCtrlX = 0, lastCtrlY = 0;
    char cmd = 0, prevCmd = 0;

    while (*p) {
        while (*p == ' ' || *p == '\t' || *p == '\r' || *p == '\n' || *p == ',') p++;
        if (!*p) break;
        if (isalpha((unsigned char)*p)) {
            cmd = *p++;
        } else if (cmd == 0) {
            break;
        }
        BOOL rel = islower((unsigned char)cmd) != 0;
        char ucmd = (char)toupper((unsigned char)cmd);

        if (ucmd == 'Z') {
            CGPathCloseSubpath(path);
            cx = sx; cy = sy;
            prevCmd = ucmd;
            cmd = 0;
            continue;
        }
        if (ucmd == 'M') {
            double x, y;
            if (!carafe_svg_read_num(&p, &x) || !carafe_svg_read_num(&p, &y)) break;
            if (rel) { x += cx; y += cy; }
            CGPathMoveToPoint(path, NULL, (CGFloat)x, (CGFloat)y);
            cx = sx = x; cy = sy = y;
            prevCmd = 'M';
            cmd = rel ? 'l' : 'L'; // Subsequent coordinate pairs are implicit L/l
        } else if (ucmd == 'L') {
            double x, y;
            if (!carafe_svg_read_num(&p, &x) || !carafe_svg_read_num(&p, &y)) break;
            if (rel) { x += cx; y += cy; }
            CGPathAddLineToPoint(path, NULL, (CGFloat)x, (CGFloat)y);
            cx = x; cy = y;
            prevCmd = 'L';
        } else if (ucmd == 'H') {
            double x;
            if (!carafe_svg_read_num(&p, &x)) break;
            if (rel) x += cx;
            CGPathAddLineToPoint(path, NULL, (CGFloat)x, (CGFloat)cy);
            cx = x;
            prevCmd = 'H';
        } else if (ucmd == 'V') {
            double y;
            if (!carafe_svg_read_num(&p, &y)) break;
            if (rel) y += cy;
            CGPathAddLineToPoint(path, NULL, (CGFloat)cx, (CGFloat)y);
            cy = y;
            prevCmd = 'V';
        } else if (ucmd == 'C') {
            double x1, y1, x2, y2, x, y;
            if (!carafe_svg_read_num(&p, &x1) || !carafe_svg_read_num(&p, &y1)
                || !carafe_svg_read_num(&p, &x2) || !carafe_svg_read_num(&p, &y2)
                || !carafe_svg_read_num(&p, &x) || !carafe_svg_read_num(&p, &y)) break;
            if (rel) { x1 += cx; y1 += cy; x2 += cx; y2 += cy; x += cx; y += cy; }
            CGPathAddCurveToPoint(path, NULL, (CGFloat)x1, (CGFloat)y1, (CGFloat)x2, (CGFloat)y2, (CGFloat)x, (CGFloat)y);
            lastCtrlX = x2; lastCtrlY = y2; cx = x; cy = y;
            prevCmd = 'C';
        } else if (ucmd == 'S') {
            double x2, y2, x, y;
            if (!carafe_svg_read_num(&p, &x2) || !carafe_svg_read_num(&p, &y2)
                || !carafe_svg_read_num(&p, &x) || !carafe_svg_read_num(&p, &y)) break;
            double x1 = (prevCmd == 'C' || prevCmd == 'S') ? (2.0 * cx - lastCtrlX) : cx;
            double y1 = (prevCmd == 'C' || prevCmd == 'S') ? (2.0 * cy - lastCtrlY) : cy;
            if (rel) { x2 += cx; y2 += cy; x += cx; y += cy; }
            CGPathAddCurveToPoint(path, NULL, (CGFloat)x1, (CGFloat)y1, (CGFloat)x2, (CGFloat)y2, (CGFloat)x, (CGFloat)y);
            lastCtrlX = x2; lastCtrlY = y2; cx = x; cy = y;
            prevCmd = 'S';
        } else if (ucmd == 'Q') {
            double x1, y1, x, y;
            if (!carafe_svg_read_num(&p, &x1) || !carafe_svg_read_num(&p, &y1)
                || !carafe_svg_read_num(&p, &x) || !carafe_svg_read_num(&p, &y)) break;
            if (rel) { x1 += cx; y1 += cy; x += cx; y += cy; }
            CGPathAddQuadCurveToPoint(path, NULL, (CGFloat)x1, (CGFloat)y1, (CGFloat)x, (CGFloat)y);
            lastCtrlX = x1; lastCtrlY = y1; cx = x; cy = y;
            prevCmd = 'Q';
        } else if (ucmd == 'T') {
            double x, y;
            if (!carafe_svg_read_num(&p, &x) || !carafe_svg_read_num(&p, &y)) break;
            double x1 = (prevCmd == 'Q' || prevCmd == 'T') ? (2.0 * cx - lastCtrlX) : cx;
            double y1 = (prevCmd == 'Q' || prevCmd == 'T') ? (2.0 * cy - lastCtrlY) : cy;
            if (rel) { x += cx; y += cy; }
            CGPathAddQuadCurveToPoint(path, NULL, (CGFloat)x1, (CGFloat)y1, (CGFloat)x, (CGFloat)y);
            lastCtrlX = x1; lastCtrlY = y1; cx = x; cy = y;
            prevCmd = 'T';
        } else if (ucmd == 'A') {
            double rx, ry, rot, x, y;
            int largeArc = 0, sweep = 0;
            if (!carafe_svg_read_num(&p, &rx) || !carafe_svg_read_num(&p, &ry)
                || !carafe_svg_read_num(&p, &rot)
                || !carafe_svg_read_flag(&p, &largeArc) || !carafe_svg_read_flag(&p, &sweep)
                || !carafe_svg_read_num(&p, &x) || !carafe_svg_read_num(&p, &y)) break;
            if (rel) { x += cx; y += cy; }
            carafe_svg_add_arc(path, cx, cy, rx, ry, rot, largeArc, sweep, x, y);
            cx = x; cy = y;
            prevCmd = 'A';
        } else {
            break;
        }
    }
    return path;
}

static CGMutablePathRef carafe_svg_rounded_rect_path(double x, double y, double w, double h, double rx, double ry) {
    CGMutablePathRef path = CGPathCreateMutable();
    if (w <= 0.0 || h <= 0.0) return path;
    rx = fmax(0.0, fmin(rx, w * 0.5));
    ry = fmax(0.0, fmin(ry, h * 0.5));
    if (rx < 1e-6 || ry < 1e-6) {
        CGPathAddRect(path, NULL, CGRectMake((CGFloat)x, (CGFloat)y, (CGFloat)w, (CGFloat)h));
        return path;
    }
    const double k = 0.5522847498307936;
    double kx = rx * (1.0 - k), ky = ry * (1.0 - k);
    CGPathMoveToPoint(path, NULL, (CGFloat)(x + rx), (CGFloat)y);
    CGPathAddLineToPoint(path, NULL, (CGFloat)(x + w - rx), (CGFloat)y);
    CGPathAddCurveToPoint(path, NULL, (CGFloat)(x + w - kx), (CGFloat)y, (CGFloat)(x + w), (CGFloat)(y + ky), (CGFloat)(x + w), (CGFloat)(y + ry));
    CGPathAddLineToPoint(path, NULL, (CGFloat)(x + w), (CGFloat)(y + h - ry));
    CGPathAddCurveToPoint(path, NULL, (CGFloat)(x + w), (CGFloat)(y + h - ky), (CGFloat)(x + w - kx), (CGFloat)(y + h), (CGFloat)(x + w - rx), (CGFloat)(y + h));
    CGPathAddLineToPoint(path, NULL, (CGFloat)(x + rx), (CGFloat)(y + h));
    CGPathAddCurveToPoint(path, NULL, (CGFloat)(x + kx), (CGFloat)(y + h), (CGFloat)x, (CGFloat)(y + h - ky), (CGFloat)x, (CGFloat)(y + h - ry));
    CGPathAddLineToPoint(path, NULL, (CGFloat)x, (CGFloat)(y + ry));
    CGPathAddCurveToPoint(path, NULL, (CGFloat)x, (CGFloat)(y + ky), (CGFloat)(x + kx), (CGFloat)y, (CGFloat)(x + rx), (CGFloat)y);
    CGPathCloseSubpath(path);
    return path;
}

static CGMutablePathRef carafe_svg_shape_path(CarafeSvgNode *node, double vbW, double vbH) {
    NSString *tag = node.tag;
    NSDictionary<NSString *, NSString *> *a = node.attrs;
    if ([tag isEqualToString:@"path"]) {
        return carafe_svg_parse_path(a[@"d"]);
    }
    if ([tag isEqualToString:@"rect"]) {
        double x = carafe_svg_parse_length(a[@"x"], vbW, 0.0, NULL);
        double y = carafe_svg_parse_length(a[@"y"], vbH, 0.0, NULL);
        double w = carafe_svg_parse_length(a[@"width"], vbW, 0.0, NULL);
        double h = carafe_svg_parse_length(a[@"height"], vbH, 0.0, NULL);
        BOOL hasRx = NO, hasRy = NO;
        double rx = carafe_svg_parse_length(a[@"rx"], vbW, 0.0, &hasRx);
        double ry = carafe_svg_parse_length(a[@"ry"], vbH, 0.0, &hasRy);
        if (hasRx && !hasRy) ry = rx;
        else if (hasRy && !hasRx) rx = ry;
        return carafe_svg_rounded_rect_path(x, y, w, h, rx, ry);
    }
    if ([tag isEqualToString:@"circle"]) {
        double cx = carafe_svg_parse_length(a[@"cx"], vbW, 0.0, NULL);
        double cy = carafe_svg_parse_length(a[@"cy"], vbH, 0.0, NULL);
        double r = carafe_svg_parse_length(a[@"r"], sqrt((vbW * vbW + vbH * vbH) * 0.5), 0.0, NULL);
        CGMutablePathRef path = CGPathCreateMutable();
        if (r > 0.0) CGPathAddEllipseInRect(path, NULL, CGRectMake((CGFloat)(cx - r), (CGFloat)(cy - r), (CGFloat)(r * 2.0), (CGFloat)(r * 2.0)));
        return path;
    }
    if ([tag isEqualToString:@"ellipse"]) {
        double cx = carafe_svg_parse_length(a[@"cx"], vbW, 0.0, NULL);
        double cy = carafe_svg_parse_length(a[@"cy"], vbH, 0.0, NULL);
        double rx = carafe_svg_parse_length(a[@"rx"], vbW, 0.0, NULL);
        double ry = carafe_svg_parse_length(a[@"ry"], vbH, 0.0, NULL);
        CGMutablePathRef path = CGPathCreateMutable();
        if (rx > 0.0 && ry > 0.0) CGPathAddEllipseInRect(path, NULL, CGRectMake((CGFloat)(cx - rx), (CGFloat)(cy - ry), (CGFloat)(rx * 2.0), (CGFloat)(ry * 2.0)));
        return path;
    }
    if ([tag isEqualToString:@"line"]) {
        double x1 = carafe_svg_parse_length(a[@"x1"], vbW, 0.0, NULL);
        double y1 = carafe_svg_parse_length(a[@"y1"], vbH, 0.0, NULL);
        double x2 = carafe_svg_parse_length(a[@"x2"], vbW, 0.0, NULL);
        double y2 = carafe_svg_parse_length(a[@"y2"], vbH, 0.0, NULL);
        CGMutablePathRef path = CGPathCreateMutable();
        CGPathMoveToPoint(path, NULL, (CGFloat)x1, (CGFloat)y1);
        CGPathAddLineToPoint(path, NULL, (CGFloat)x2, (CGFloat)y2);
        return path;
    }
    if ([tag isEqualToString:@"polyline"] || [tag isEqualToString:@"polygon"]) {
        CGMutablePathRef path = CGPathCreateMutable();
        NSString *pts = a[@"points"];
        if (pts.length > 0) {
            const char *p = pts.UTF8String;
            double x = 0, y = 0;
            BOOL first = YES;
            while (p && carafe_svg_read_num(&p, &x) && carafe_svg_read_num(&p, &y)) {
                if (first) { CGPathMoveToPoint(path, NULL, (CGFloat)x, (CGFloat)y); first = NO; }
                else { CGPathAddLineToPoint(path, NULL, (CGFloat)x, (CGFloat)y); }
            }
            if (!first && [tag isEqualToString:@"polygon"]) CGPathCloseSubpath(path);
        }
        return path;
    }
    return NULL;
}

// ============================================================================
// Style Application, Gradients, ClipPath & Recursive Renderer
// ============================================================================

typedef struct {
    CGContextRef cg;
    CGColorSpaceRef cs;
    __unsafe_unretained NSDictionary<NSString *, CarafeSvgNode *> *idMap;
    __unsafe_unretained NSArray<CarafeSvgCssRule *> *cssRules;
    double vbW;
    double vbH;
} CarafeSvgRenderCtx;

static void carafe_svg_apply_prop(CarafeSvgStyle *st, NSString *k, NSString *v, CGFloat *elemOpacity, BOOL *hidden, NSString **clipIdOut) {
    if (!k || !v || v.length == 0) return;
    NSString *low = [[v stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]] lowercaseString];
    if ([low isEqualToString:@"inherit"]) return;

    if ([k isEqualToString:@"display"]) {
        if ([low isEqualToString:@"none"]) *hidden = YES;
    } else if ([k isEqualToString:@"visibility"]) {
        if ([low isEqualToString:@"hidden"] || [low isEqualToString:@"collapse"]) *hidden = YES;
    } else if ([k isEqualToString:@"opacity"]) {
        *elemOpacity = fmax(0.0, fmin(1.0, (CGFloat)strtod(low.UTF8String ?: "1", NULL)));
    } else if ([k isEqualToString:@"color"]) {
        CarafeSvgPaint cp;
        if (carafe_svg_parse_paint(v, &cp) && cp.kind == CarafeSvgPaintColor) {
            st->colorR = cp.r; st->colorG = cp.g; st->colorB = cp.b; st->colorA = cp.a;
        }
    } else if ([k isEqualToString:@"fill"]) {
        CarafeSvgPaint fp;
        if (carafe_svg_parse_paint(v, &fp)) st->fill = fp;
    } else if ([k isEqualToString:@"fill-opacity"]) {
        st->fillOpacity = fmax(0.0, fmin(1.0, (CGFloat)strtod(low.UTF8String ?: "1", NULL)));
    } else if ([k isEqualToString:@"fill-rule"]) {
        st->fillRuleEvenOdd = [low isEqualToString:@"evenodd"];
    } else if ([k isEqualToString:@"stroke"]) {
        CarafeSvgPaint sp;
        if (carafe_svg_parse_paint(v, &sp)) st->stroke = sp;
    } else if ([k isEqualToString:@"stroke-opacity"]) {
        st->strokeOpacity = fmax(0.0, fmin(1.0, (CGFloat)strtod(low.UTF8String ?: "1", NULL)));
    } else if ([k isEqualToString:@"stroke-width"]) {
        BOOL ok = NO;
        double sw = carafe_svg_parse_length(v, 0.0, 1.0, &ok);
        if (ok && sw >= 0.0) st->strokeWidth = (CGFloat)sw;
    } else if ([k isEqualToString:@"stroke-linecap"]) {
        if ([low isEqualToString:@"round"]) st->lineCap = kCGLineCapRound;
        else if ([low isEqualToString:@"square"]) st->lineCap = kCGLineCapSquare;
        else st->lineCap = kCGLineCapButt;
    } else if ([k isEqualToString:@"stroke-linejoin"]) {
        if ([low isEqualToString:@"round"]) st->lineJoin = kCGLineJoinRound;
        else if ([low isEqualToString:@"bevel"]) st->lineJoin = kCGLineJoinBevel;
        else st->lineJoin = kCGLineJoinMiter;
    } else if ([k isEqualToString:@"stroke-miterlimit"]) {
        double ml = strtod(low.UTF8String ?: "4", NULL);
        if (ml >= 1.0) st->miterLimit = (CGFloat)ml;
    } else if ([k isEqualToString:@"stroke-dasharray"]) {
        if ([low isEqualToString:@"none"]) {
            st->dashCount = 0;
        } else {
            const char *p = low.UTF8String;
            int cnt = 0;
            double dv = 0;
            while (p && cnt < 16 && carafe_svg_read_num(&p, &dv)) {
                if (dv >= 0.0) st->dash[cnt++] = (CGFloat)dv;
            }
            st->dashCount = cnt;
        }
    } else if ([k isEqualToString:@"stroke-dashoffset"]) {
        st->dashOffset = (CGFloat)strtod(low.UTF8String ?: "0", NULL);
    } else if ([k isEqualToString:@"font-size"]) {
        BOOL ok = NO;
        double fs = carafe_svg_parse_length(v, st->fontSize, st->fontSize, &ok);
        if (ok && fs > 0.0) st->fontSize = (CGFloat)fs;
    } else if ([k isEqualToString:@"font-family"]) {
        if ([low containsString:@"mono"] || [low containsString:@"menlo"] || [low containsString:@"consolas"] || [low containsString:@"courier"]) {
            st->fontFamily = 1;
        } else if (([low containsString:@"serif"] && ![low containsString:@"sans-serif"])
                   || [low containsString:@"georgia"] || [low containsString:@"times"]) {
            st->fontFamily = 2;
        } else {
            st->fontFamily = 0;
        }
    } else if ([k isEqualToString:@"font-weight"]) {
        if ([low isEqualToString:@"bold"] || [low isEqualToString:@"bolder"]) st->fontWeight = 700;
        else if ([low isEqualToString:@"normal"]) st->fontWeight = 400;
        else { int w = atoi(low.UTF8String ?: "400"); if (w > 0) st->fontWeight = w; }
    } else if ([k isEqualToString:@"font-style"]) {
        st->fontItalic = [low isEqualToString:@"italic"] || [low isEqualToString:@"oblique"];
    } else if ([k isEqualToString:@"text-anchor"]) {
        if ([low isEqualToString:@"middle"]) st->textAnchor = 1;
        else if ([low isEqualToString:@"end"]) st->textAnchor = 2;
        else st->textAnchor = 0;
    } else if ([k isEqualToString:@"dominant-baseline"]) {
        if ([low isEqualToString:@"central"] || [low isEqualToString:@"middle"]) st->dominantBaseline = 1;
        else if ([low isEqualToString:@"hanging"] || [low isEqualToString:@"text-before-edge"]) st->dominantBaseline = 2;
        else st->dominantBaseline = 0;
    } else if ([k isEqualToString:@"clip-path"] && clipIdOut) {
        CarafeSvgPaint cp;
        if (carafe_svg_parse_paint(v, &cp) && cp.kind == CarafeSvgPaintUrl && cp.urlId[0]) {
            *clipIdOut = [NSString stringWithUTF8String:cp.urlId];
        }
    }
}

static void carafe_svg_resolve_style(
    CarafeSvgNode *node,
    const CarafeSvgRenderCtx *ctx,
    CarafeSvgStyle *st,
    CGFloat *elemOpacity,
    BOOL *hidden,
    NSString **clipIdOut
) {
    *elemOpacity = 1.0;
    *hidden = NO;
    if (clipIdOut) *clipIdOut = nil;

    // 1. `<style>` rules (tag, .class, #id)
    if (ctx->cssRules.count > 0) {
        NSString *nodeId = node.attrs[@"id"];
        NSString *clsAttr = node.attrs[@"class"];
        NSArray<NSString *> *classes = clsAttr.length > 0
            ? [clsAttr componentsSeparatedByCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]]
            : nil;
        for (CarafeSvgCssRule *rule in ctx->cssRules) {
            NSString *sel = rule.selector;
            BOOL matched = NO;
            if ([sel hasPrefix:@"#"]) {
                matched = nodeId.length > 0 && [[sel substringFromIndex:1] isEqualToString:nodeId];
            } else if ([sel hasPrefix:@"."]) {
                NSString *want = [sel substringFromIndex:1];
                for (NSString *c in classes) { if ([c isEqualToString:want]) { matched = YES; break; } }
            } else {
                matched = [[sel lowercaseString] isEqualToString:node.tag];
            }
            if (matched) {
                for (NSString *pk in rule.props) {
                    carafe_svg_apply_prop(st, pk, rule.props[pk], elemOpacity, hidden, clipIdOut);
                }
            }
        }
    }

    // 2. Presentation attributes
    for (NSString *k in node.attrs) {
        if ([k isEqualToString:@"style"]) continue;
        carafe_svg_apply_prop(st, k, node.attrs[k], elemOpacity, hidden, clipIdOut);
    }

    // 3. Inline `style="..."`
    NSString *inlineStyle = node.attrs[@"style"];
    if (inlineStyle.length > 0) {
        NSMutableDictionary<NSString *, NSString *> *decls = [NSMutableDictionary dictionary];
        carafe_svg_parse_style_decls(inlineStyle, decls);
        for (NSString *pk in decls) {
            carafe_svg_apply_prop(st, pk, decls[pk], elemOpacity, hidden, clipIdOut);
        }
    }
}

static void carafe_svg_draw_gradient(const CarafeSvgRenderCtx *ctx, CarafeSvgNode *gradNode, CGRect bbox, CGFloat opacity) {
    if (!gradNode) return;
    NSMutableArray<NSNumber *> *locs = [NSMutableArray array];
    NSMutableArray<NSNumber *> *comps = [NSMutableArray array];
    for (CarafeSvgNode *child in gradNode.children) {
        if (![child.tag isEqualToString:@"stop"]) continue;
        double off = 0.0;
        NSString *offStr = child.attrs[@"offset"];
        if (offStr.length > 0) {
            const char *cs = offStr.UTF8String;
            char *end = NULL;
            off = strtod(cs ?: "0", &end);
            if (end && *end == '%') off *= 0.01;
            off = fmax(0.0, fmin(1.0, off));
        }
        NSMutableDictionary<NSString *, NSString *> *sProps = [NSMutableDictionary dictionaryWithDictionary:child.attrs];
        if (child.attrs[@"style"].length > 0) carafe_svg_parse_style_decls(child.attrs[@"style"], sProps);
        CarafeSvgPaint sc;
        memset(&sc, 0, sizeof(sc));
        sc.kind = CarafeSvgPaintColor; sc.a = 1.0;
        if (sProps[@"stop-color"]) carafe_svg_parse_paint(sProps[@"stop-color"], &sc);
        CGFloat stopOp = sProps[@"stop-opacity"] ? (CGFloat)fmax(0.0, fmin(1.0, strtod(sProps[@"stop-opacity"].UTF8String ?: "1", NULL))) : 1.0;
        [locs addObject:@(off)];
        [comps addObject:@(sc.r)]; [comps addObject:@(sc.g)]; [comps addObject:@(sc.b)];
        [comps addObject:@(sc.a * stopOp * opacity)];
    }
    if (locs.count == 0) return;
    size_t nStops = locs.count;
    CGFloat *cArr = (CGFloat *)malloc(nStops * 4 * sizeof(CGFloat));
    CGFloat *lArr = (CGFloat *)malloc(nStops * sizeof(CGFloat));
    if (!cArr || !lArr) { free(cArr); free(lArr); return; }
    for (size_t i = 0; i < nStops; i++) {
        lArr[i] = (CGFloat)locs[i].doubleValue;
        cArr[i * 4 + 0] = (CGFloat)comps[i * 4 + 0].doubleValue;
        cArr[i * 4 + 1] = (CGFloat)comps[i * 4 + 1].doubleValue;
        cArr[i * 4 + 2] = (CGFloat)comps[i * 4 + 2].doubleValue;
        cArr[i * 4 + 3] = (CGFloat)comps[i * 4 + 3].doubleValue;
    }
    CGGradientRef grad = CGGradientCreateWithColorComponents(ctx->cs, cArr, lArr, nStops);
    free(cArr); free(lArr);
    if (!grad) return;

    BOOL userSpace = [[gradNode.attrs[@"gradientunits"] lowercaseString] isEqualToString:@"userspaceonuse"];
    double ox = userSpace ? 0.0 : bbox.origin.x;
    double oy = userSpace ? 0.0 : bbox.origin.y;
    double bw = userSpace ? ctx->vbW : bbox.size.width;
    double bh = userSpace ? ctx->vbH : bbox.size.height;

    CGContextSaveGState(ctx->cg);
    if (gradNode.attrs[@"gradienttransform"].length > 0) {
        carafe_svg_apply_transform(ctx->cg, gradNode.attrs[@"gradienttransform"]);
    }
    if ([gradNode.tag isEqualToString:@"lineargradient"]) {
        double x1 = ox + carafe_svg_parse_length(gradNode.attrs[@"x1"] ?: @"0%", bw, 0.0, NULL);
        double y1 = oy + carafe_svg_parse_length(gradNode.attrs[@"y1"] ?: @"0%", bh, 0.0, NULL);
        double x2 = ox + carafe_svg_parse_length(gradNode.attrs[@"x2"] ?: @"100%", bw, bw, NULL);
        double y2 = oy + carafe_svg_parse_length(gradNode.attrs[@"y2"] ?: @"0%", bh, 0.0, NULL);
        CGContextDrawLinearGradient(ctx->cg, grad, CGPointMake((CGFloat)x1, (CGFloat)y1), CGPointMake((CGFloat)x2, (CGFloat)y2),
                                    kCGGradientDrawsBeforeStartLocation | kCGGradientDrawsAfterEndLocation);
    } else if ([gradNode.tag isEqualToString:@"radialgradient"]) {
        double cx = ox + carafe_svg_parse_length(gradNode.attrs[@"cx"] ?: @"50%", bw, bw * 0.5, NULL);
        double cy = oy + carafe_svg_parse_length(gradNode.attrs[@"cy"] ?: @"50%", bh, bh * 0.5, NULL);
        double fx = ox + carafe_svg_parse_length(gradNode.attrs[@"fx"] ?: (gradNode.attrs[@"cx"] ?: @"50%"), bw, bw * 0.5, NULL);
        double fy = oy + carafe_svg_parse_length(gradNode.attrs[@"fy"] ?: (gradNode.attrs[@"cy"] ?: @"50%"), bh, bh * 0.5, NULL);
        double r = carafe_svg_parse_length(gradNode.attrs[@"r"] ?: @"50%", fmax(bw, bh), fmax(bw, bh) * 0.5, NULL);
        CGContextDrawRadialGradient(ctx->cg, grad, CGPointMake((CGFloat)fx, (CGFloat)fy), 0.0,
                                    CGPointMake((CGFloat)cx, (CGFloat)cy), (CGFloat)r,
                                    kCGGradientDrawsBeforeStartLocation | kCGGradientDrawsAfterEndLocation);
    }
    CGContextRestoreGState(ctx->cg);
    CGGradientRelease(grad);
}

static CTFontRef carafe_svg_create_ctfont(const CarafeSvgStyle *st) {
    CGFloat sz = (st->fontSize > 0.5) ? st->fontSize : 12.0;
    CTFontRef base = NULL;
    if (st->fontFamily == 1) {
        base = CTFontCreateWithName(CFSTR("Menlo"), sz, NULL);
    } else if (st->fontFamily == 2) {
        base = CTFontCreateWithName(CFSTR("Georgia"), sz, NULL);
    } else {
        base = CTFontCreateUIFontForLanguage(kCTFontUIFontSystem, sz, NULL);
    }
    if (!base) base = CTFontCreateWithName(CFSTR("Helvetica"), sz, NULL);
    if (!base) return NULL;
    CTFontSymbolicTraits want = 0;
    if (st->fontWeight >= 600) want |= kCTFontTraitBold;
    if (st->fontItalic) want |= kCTFontTraitItalic;
    if (want != 0) {
        CTFontRef styled = CTFontCreateCopyWithSymbolicTraits(base, sz, NULL, want, want);
        if (styled) { CFRelease(base); base = styled; }
    }
    return base;
}

static void carafe_svg_collect_text(CarafeSvgNode *node, NSMutableString *out) {
    if (node.text.length > 0) [out appendString:node.text];
    for (CarafeSvgNode *ch in node.children) {
        if ([ch.tag isEqualToString:@"tspan"]) carafe_svg_collect_text(ch, out);
    }
}

static void carafe_svg_draw_text_node(const CarafeSvgRenderCtx *ctx, CarafeSvgNode *node, const CarafeSvgStyle *st) {
    NSMutableString *txt = [NSMutableString string];
    carafe_svg_collect_text(node, txt);
    // Collapse XML newlines/tabs to spaces like SVG default whitespace handling
    NSString *trimmed = [[txt stringByReplacingOccurrencesOfString:@"\n" withString:@" "]
                         stringByReplacingOccurrencesOfString:@"\t" withString:@" "];
    if (trimmed.length == 0) return;
    if (st->fill.kind == CarafeSvgPaintNone) return;

    CGFloat r = st->fill.kind == CarafeSvgPaintCurrentColor ? st->colorR : st->fill.r;
    CGFloat g = st->fill.kind == CarafeSvgPaintCurrentColor ? st->colorG : st->fill.g;
    CGFloat b = st->fill.kind == CarafeSvgPaintCurrentColor ? st->colorB : st->fill.b;
    CGFloat a = (st->fill.kind == CarafeSvgPaintCurrentColor ? st->colorA : st->fill.a) * st->fillOpacity;
    if (a <= 0.001) return;

    CTFontRef font = carafe_svg_create_ctfont(st);
    if (!font) return;
    CGFloat comps[4] = { r, g, b, a };
    CGColorRef cgCol = CGColorCreate(ctx->cs, comps);
    NSDictionary *attrs = @{
        (__bridge id)kCTFontAttributeName: (__bridge id)font,
        (__bridge id)kCTForegroundColorAttributeName: (__bridge id)cgCol,
    };
    NSAttributedString *as = [[NSAttributedString alloc] initWithString:trimmed attributes:attrs];
    CTLineRef line = CTLineCreateWithAttributedString((__bridge CFAttributedStringRef)as);
    CGColorRelease(cgCol);
    CFRelease(font);
    if (!line) return;

    CGFloat ascent = 0, descent = 0, leading = 0;
    double lineW = CTLineGetTypographicBounds(line, &ascent, &descent, &leading);
    double x = carafe_svg_parse_length(node.attrs[@"x"], ctx->vbW, 0.0, NULL)
             + carafe_svg_parse_length(node.attrs[@"dx"], ctx->vbW, 0.0, NULL);
    double y = carafe_svg_parse_length(node.attrs[@"y"], ctx->vbH, 0.0, NULL)
             + carafe_svg_parse_length(node.attrs[@"dy"], ctx->vbH, 0.0, NULL);

    if (st->textAnchor == 1) x -= lineW * 0.5;
    else if (st->textAnchor == 2) x -= lineW;
    if (st->dominantBaseline == 1) y += (ascent - descent) * 0.5;
    else if (st->dominantBaseline == 2) y += ascent;

    CGContextSaveGState(ctx->cg);
    CGContextTranslateCTM(ctx->cg, (CGFloat)x, (CGFloat)y);
    CGContextScaleCTM(ctx->cg, 1.0, -1.0);
    CGContextSetTextPosition(ctx->cg, 0.0, 0.0);
    CTLineDraw(line, ctx->cg);
    CGContextRestoreGState(ctx->cg);
    CFRelease(line);
}

static void carafe_svg_render_node(const CarafeSvgRenderCtx *ctx, CarafeSvgNode *node, CarafeSvgStyle parentStyle, int depth) {
    if (!node || depth > 32) return;
    NSString *tag = node.tag;
    if ([tag isEqualToString:@"defs"] || [tag isEqualToString:@"style"]
        || [tag isEqualToString:@"clippath"] || [tag isEqualToString:@"lineargradient"]
        || [tag isEqualToString:@"radialgradient"] || [tag isEqualToString:@"mask"]
        || [tag isEqualToString:@"filter"] || [tag isEqualToString:@"symbol"]) {
        return;
    }

    CarafeSvgStyle st = parentStyle;
    CGFloat elemOpacity = 1.0;
    BOOL hidden = NO;
    NSString *clipId = nil;
    carafe_svg_resolve_style(node, ctx, &st, &elemOpacity, &hidden, &clipId);
    if (hidden || elemOpacity <= 0.001) return;

    CGContextSaveGState(ctx->cg);
    BOOL usedLayer = NO;
    if (elemOpacity < 0.999) {
        CGContextSetAlpha(ctx->cg, elemOpacity);
        if ([tag isEqualToString:@"g"] || [tag isEqualToString:@"svg"] || [tag isEqualToString:@"use"]) {
            CGContextBeginTransparencyLayer(ctx->cg, NULL);
            usedLayer = YES;
        }
    }

    if (node.attrs[@"transform"].length > 0) {
        carafe_svg_apply_transform(ctx->cg, node.attrs[@"transform"]);
    }

    if (clipId.length > 0) {
        CarafeSvgNode *clipNode = ctx->idMap[clipId];
        if (clipNode && [clipNode.tag isEqualToString:@"clippath"]) {
            CGMutablePathRef clipPath = CGPathCreateMutable();
            for (CarafeSvgNode *cc in clipNode.children) {
                CGMutablePathRef sp = carafe_svg_shape_path(cc, ctx->vbW, ctx->vbH);
                if (sp) { CGPathAddPath(clipPath, NULL, sp); CGPathRelease(sp); }
            }
            if (!CGPathIsEmpty(clipPath)) {
                CGContextAddPath(ctx->cg, clipPath);
                CGContextClip(ctx->cg);
            }
            CGPathRelease(clipPath);
        }
    }

    if ([tag isEqualToString:@"g"] || [tag isEqualToString:@"svg"] || [tag isEqualToString:@"a"]) {
        if ([tag isEqualToString:@"svg"] && depth > 0) {
            double nx = carafe_svg_parse_length(node.attrs[@"x"], ctx->vbW, 0.0, NULL);
            double ny = carafe_svg_parse_length(node.attrs[@"y"], ctx->vbH, 0.0, NULL);
            if (nx != 0.0 || ny != 0.0) CGContextTranslateCTM(ctx->cg, (CGFloat)nx, (CGFloat)ny);
        }
        for (CarafeSvgNode *child in node.children) {
            carafe_svg_render_node(ctx, child, st, depth + 1);
        }
    } else if ([tag isEqualToString:@"use"]) {
        NSString *href = node.attrs[@"href"];
        if (href.length > 1 && [href hasPrefix:@"#"]) {
            CarafeSvgNode *target = ctx->idMap[[href substringFromIndex:1]];
            if (target) {
                double ux = carafe_svg_parse_length(node.attrs[@"x"], ctx->vbW, 0.0, NULL);
                double uy = carafe_svg_parse_length(node.attrs[@"y"], ctx->vbH, 0.0, NULL);
                if (ux != 0.0 || uy != 0.0) CGContextTranslateCTM(ctx->cg, (CGFloat)ux, (CGFloat)uy);
                if ([target.tag isEqualToString:@"symbol"]) {
                    for (CarafeSvgNode *sc in target.children) carafe_svg_render_node(ctx, sc, st, depth + 1);
                } else {
                    carafe_svg_render_node(ctx, target, st, depth + 1);
                }
            }
        }
    } else if ([tag isEqualToString:@"text"]) {
        carafe_svg_draw_text_node(ctx, node, &st);
    } else {
        CGMutablePathRef path = carafe_svg_shape_path(node, ctx->vbW, ctx->vbH);
        if (path) {
            if (!CGPathIsEmpty(path)) {
                // Fill
                if (st.fill.kind == CarafeSvgPaintColor || st.fill.kind == CarafeSvgPaintCurrentColor) {
                    CGFloat r = st.fill.kind == CarafeSvgPaintCurrentColor ? st.colorR : st.fill.r;
                    CGFloat g = st.fill.kind == CarafeSvgPaintCurrentColor ? st.colorG : st.fill.g;
                    CGFloat b = st.fill.kind == CarafeSvgPaintCurrentColor ? st.colorB : st.fill.b;
                    CGFloat a = (st.fill.kind == CarafeSvgPaintCurrentColor ? st.colorA : st.fill.a) * st.fillOpacity;
                    if (a > 0.001) {
                        CGFloat comps[4] = { r, g, b, a };
                        CGContextSetFillColor(ctx->cg, comps);
                        CGContextAddPath(ctx->cg, path);
                        if (st.fillRuleEvenOdd) CGContextEOFillPath(ctx->cg);
                        else CGContextFillPath(ctx->cg);
                    }
                } else if (st.fill.kind == CarafeSvgPaintUrl && st.fill.urlId[0]) {
                    CarafeSvgNode *gn = ctx->idMap[[NSString stringWithUTF8String:st.fill.urlId]];
                    if (gn) {
                        CGRect bbox = CGPathGetBoundingBox(path);
                        CGContextSaveGState(ctx->cg);
                        CGContextAddPath(ctx->cg, path);
                        if (st.fillRuleEvenOdd) CGContextEOClip(ctx->cg);
                        else CGContextClip(ctx->cg);
                        carafe_svg_draw_gradient(ctx, gn, bbox, st.fillOpacity);
                        CGContextRestoreGState(ctx->cg);
                    }
                }
                // Stroke
                if (st.stroke.kind != CarafeSvgPaintNone && st.strokeWidth > 0.001) {
                    CGFloat sr = st.stroke.kind == CarafeSvgPaintCurrentColor ? st.colorR : st.stroke.r;
                    CGFloat sg = st.stroke.kind == CarafeSvgPaintCurrentColor ? st.colorG : st.stroke.g;
                    CGFloat sb = st.stroke.kind == CarafeSvgPaintCurrentColor ? st.colorB : st.stroke.b;
                    CGFloat sa = (st.stroke.kind == CarafeSvgPaintCurrentColor ? st.colorA : st.stroke.a) * st.strokeOpacity;
                    if (st.stroke.kind != CarafeSvgPaintUrl && sa > 0.001) {
                        CGFloat scomps[4] = { sr, sg, sb, sa };
                        CGContextSetStrokeColor(ctx->cg, scomps);
                        CGContextSetLineWidth(ctx->cg, st.strokeWidth);
                        CGContextSetLineCap(ctx->cg, st.lineCap);
                        CGContextSetLineJoin(ctx->cg, st.lineJoin);
                        CGContextSetMiterLimit(ctx->cg, st.miterLimit);
                        if (st.dashCount > 0) CGContextSetLineDash(ctx->cg, st.dashOffset, st.dash, (size_t)st.dashCount);
                        else CGContextSetLineDash(ctx->cg, 0.0, NULL, 0);
                        CGContextAddPath(ctx->cg, path);
                        CGContextStrokePath(ctx->cg);
                    }
                }
            }
            CGPathRelease(path);
        }
    }

    if (usedLayer) CGContextEndTransparencyLayer(ctx->cg);
    CGContextRestoreGState(ctx->cg);
}

// ============================================================================
// Public Entrypoint: Rasterize SVG `NSData` into Premultiplied BGRA8 Buffer
// ============================================================================

static uint8_t *carafe_svg_rasterize_bgra(
    NSData *data,
    CGColorSpaceRef colorSpace,
    float dpr,
    size_t maxPixDim,
    size_t *outPixW,
    size_t *outPixH,
    float *outLogicalW,
    float *outLogicalH
) {
    if (!data || data.length == 0 || !colorSpace) return NULL;
    CarafeSvgParserDelegate *del = [[CarafeSvgParserDelegate alloc] init];
    NSXMLParser *parser = [[NSXMLParser alloc] initWithData:data];
    parser.shouldProcessNamespaces = NO;
    parser.shouldReportNamespacePrefixes = NO;
    parser.shouldResolveExternalEntities = NO;
    parser.delegate = del;
    [parser parse];

    CarafeSvgNode *root = del.root;
    if (!root || ![root.tag isEqualToString:@"svg"]) return NULL;

    // Parse viewBox="minX minY vbW vbH"
    BOOL hasVb = NO;
    double vbX = 0, vbY = 0, vbW = 0, vbH = 0;
    NSString *vbStr = root.attrs[@"viewbox"];
    if (vbStr.length > 0) {
        const char *p = vbStr.UTF8String;
        if (p && carafe_svg_read_num(&p, &vbX) && carafe_svg_read_num(&p, &vbY)
            && carafe_svg_read_num(&p, &vbW) && carafe_svg_read_num(&p, &vbH)
            && vbW > 0.0 && vbH > 0.0) {
            hasVb = YES;
        }
    }

    BOOL hasW = NO, hasH = NO;
    double attrW = carafe_svg_parse_length(root.attrs[@"width"], 0.0, 0.0, &hasW);
    double attrH = carafe_svg_parse_length(root.attrs[@"height"], 0.0, 0.0, &hasH);
    if (attrW <= 0.0) hasW = NO;
    if (attrH <= 0.0) hasH = NO;

    double svgW = 300.0, svgH = 150.0;
    if (hasW && hasH) { svgW = attrW; svgH = attrH; }
    else if (hasW && hasVb) { svgW = attrW; svgH = attrW * vbH / vbW; }
    else if (hasH && hasVb) { svgH = attrH; svgW = attrH * vbW / vbH; }
    else if (hasVb) { svgW = vbW; svgH = vbH; }
    else if (hasW) { svgW = attrW; svgH = attrW; }
    else if (hasH) { svgW = attrH; svgH = attrH; }

    svgW = fmax(1.0, fmin(svgW, 4096.0));
    svgH = fmax(1.0, fmin(svgH, 4096.0));
    if (!hasVb) { vbX = 0.0; vbY = 0.0; vbW = svgW; vbH = svgH; }

    float scale = (dpr >= 2.0f) ? fminf(dpr, 3.0f) : 2.0f;
    double pixWf = ceil(svgW * (double)scale);
    double pixHf = ceil(svgH * (double)scale);
    double cap = (double)(maxPixDim > 0 ? maxPixDim : 2048);
    if (pixWf > cap || pixHf > cap) {
        double k = cap / fmax(pixWf, pixHf);
        pixWf = fmax(1.0, floor(pixWf * k));
        pixHf = fmax(1.0, floor(pixHf * k));
    }
    size_t pixW = (size_t)pixWf;
    size_t pixH = (size_t)pixHf;
    if (pixW == 0 || pixH == 0) return NULL;

    size_t bpr = pixW * 4u;
    uint8_t *buf = (uint8_t *)calloc(pixH, bpr);
    if (!buf) return NULL;

    CGContextRef cg = CGBitmapContextCreate(buf, pixW, pixH, 8, bpr, colorSpace,
                                            kCGImageAlphaPremultipliedFirst | kCGBitmapByteOrder32Little);
    if (!cg) { free(buf); return NULL; }

    CGContextSetAllowsAntialiasing(cg, true);
    CGContextSetShouldAntialias(cg, true);
    CGContextSetInterpolationQuality(cg, kCGInterpolationHigh);
    CGContextSetFillColorSpace(cg, colorSpace);
    CGContextSetStrokeColorSpace(cg, colorSpace);

    // Map SVG Y-down (0..svgW, 0..svgH) to CGBitmapContext top-down memory rows
    CGContextTranslateCTM(cg, 0.0, (CGFloat)pixH);
    CGContextScaleCTM(cg, (CGFloat)pixW / (CGFloat)svgW, -(CGFloat)pixH / (CGFloat)svgH);

    if (hasVb && vbW > 0.0 && vbH > 0.0) {
        NSString *par = [[root.attrs[@"preserveaspectratio"] ?: @"xMidYMid meet" lowercaseString]
                         stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
        if ([par isEqualToString:@"none"]) {
            CGContextScaleCTM(cg, (CGFloat)(svgW / vbW), (CGFloat)(svgH / vbH));
            CGContextTranslateCTM(cg, (CGFloat)(-vbX), (CGFloat)(-vbY));
        } else {
            double sx = svgW / vbW, sy = svgH / vbH;
            BOOL slice = [par containsString:@"slice"];
            double s = slice ? fmax(sx, sy) : fmin(sx, sy);
            double tx = (svgW - vbW * s) * 0.5;
            double ty = (svgH - vbH * s) * 0.5;
            if ([par containsString:@"xmin"]) tx = 0.0;
            else if ([par containsString:@"xmax"]) tx = svgW - vbW * s;
            if ([par containsString:@"ymin"]) ty = 0.0;
            else if ([par containsString:@"ymax"]) ty = svgH - vbH * s;
            CGContextTranslateCTM(cg, (CGFloat)tx, (CGFloat)ty);
            CGContextScaleCTM(cg, (CGFloat)s, (CGFloat)s);
            CGContextTranslateCTM(cg, (CGFloat)(-vbX), (CGFloat)(-vbY));
        }
    }

    CarafeSvgRenderCtx rctx;
    rctx.cg = cg;
    rctx.cs = colorSpace;
    rctx.idMap = del.idMap;
    rctx.cssRules = del.cssRules;
    rctx.vbW = vbW;
    rctx.vbH = vbH;

    carafe_svg_render_node(&rctx, root, carafe_svg_default_style(), 0);
    CGContextRelease(cg);

    if (outPixW) *outPixW = pixW;
    if (outPixH) *outPixH = pixH;
    if (outLogicalW) *outLogicalW = (float)svgW;
    if (outLogicalH) *outLogicalH = (float)svgH;
    return buf;
}

#endif // CARAFE_APPLE_SVG_H
