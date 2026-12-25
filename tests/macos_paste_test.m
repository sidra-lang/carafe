// Standalone macOS NSPasteboard file & image paste contract test.
// Links directly against `host/apple/carafe_macos.m` using an isolated unique
// pasteboard so the user's real general pasteboard is never modified.
#import <Cocoa/Cocoa.h>
#import <ImageIO/ImageIO.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#include <stdio.h>
#include <stdlib.h>

extern BOOL carafe_try_deliver_pasteboard_files(NSPasteboard *pb);
extern void carafe_host_file_close(int32_t handleId);
extern const char *carafe_host_file_path(int32_t handleId);

@interface PastedRecord : NSObject
@property (nonatomic, copy) NSString *kind;
@property (nonatomic, assign) int32_t targetId;
@property (nonatomic, assign) int32_t handleId;
@property (nonatomic, copy) NSString *name;
@property (nonatomic, copy) NSString *mime;
@property (nonatomic, assign) int32_t size;
@property (nonatomic, copy) NSString *err;
@property (nonatomic, copy) NSString *b64;
@property (nonatomic, copy) NSString *fileContentCopy;
@end
@implementation PastedRecord
@end

static int32_t g_paste_active = 1;
static int32_t g_paste_node_id = 42;
static int32_t g_paste_max_bytes = 1024 * 1024;
static BOOL g_handle_mode = YES;
static NSMutableArray<PastedRecord *> *g_records = nil;

int32_t carafe_file_paste_info(int32_t field, void *fv) {
    (void)fv;
    if (!g_paste_active) return field == 1 ? -1 : 0;
    if (field == 0) return 1;
    if (field == 1) return g_paste_node_id;
    if (field == 2) return g_paste_max_bytes;
    return 0;
}

uint8_t carafe_on_file_handle(const char *kind, int32_t targetId, int32_t handleId,
                              const char *name, const char *mime, int32_t sz,
                              const char *err, void *fv) {
    (void)fv;
    if (!g_handle_mode) return 0;
    PastedRecord *r = [PastedRecord new];
    r.kind = kind ? [NSString stringWithUTF8String:kind] : @"";
    r.targetId = targetId;
    r.handleId = handleId;
    r.name = name ? [NSString stringWithUTF8String:name] : @"";
    r.mime = mime ? [NSString stringWithUTF8String:mime] : @"";
    r.size = sz;
    r.err = err ? [NSString stringWithUTF8String:err] : @"";
    if (handleId > 0) {
        const char *p = carafe_host_file_path(handleId);
        if (p && p[0]) {
            NSString *path = [NSString stringWithUTF8String:p];
            r.fileContentCopy = [NSString stringWithContentsOfFile:path encoding:NSUTF8StringEncoding error:nil];
        }
        carafe_host_file_close(handleId);
    }
    [g_records addObject:r];
    return 1;
}

void carafe_on_file_pasted(int32_t nodeId, const char *name, const char *mime,
                           int32_t sz, const char *b64, const char *err, void *fv) {
    (void)fv;
    PastedRecord *r = [PastedRecord new];
    r.kind = @"fallback";
    r.targetId = nodeId;
    r.handleId = 0;
    r.name = name ? [NSString stringWithUTF8String:name] : @"";
    r.mime = mime ? [NSString stringWithUTF8String:mime] : @"";
    r.size = sz;
    r.b64 = b64 ? [NSString stringWithUTF8String:b64] : @"";
    r.err = err ? [NSString stringWithUTF8String:err] : @"";
    [g_records addObject:r];
}

void carafe_on_clipboard(const char *txt, void *fv) { (void)txt; (void)fv; }

static void waitForCount(NSUInteger want) {
    NSDate *deadline = [NSDate dateWithTimeIntervalSinceNow:5.0];
    while (g_records.count < want && [deadline timeIntervalSinceNow] > 0) {
        [[NSRunLoop mainRunLoop] runMode:NSDefaultRunLoopMode beforeDate:[NSDate dateWithTimeIntervalSinceNow:0.01]];
    }
}

static NSData *makeTestImageData(CFStringRef uti) {
    uint32_t px[4] = { 0xFF0000FFu, 0xFF00FF00u, 0xFFFF0000u, 0xFFFFFFFFu };
    CGColorSpaceRef cs = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    CGContextRef ctx = CGBitmapContextCreate(px, 2, 2, 8, 8, cs,
                                             kCGImageAlphaPremultipliedLast | kCGBitmapByteOrder32Big);
    CGImageRef img = CGBitmapContextCreateImage(ctx);
    NSMutableData *out = [NSMutableData data];
    CGImageDestinationRef dest = CGImageDestinationCreateWithData((__bridge CFMutableDataRef)out, uti, 1, NULL);
    CGImageDestinationAddImage(dest, img, NULL);
    CGImageDestinationFinalize(dest);
    CFRelease(dest);
    CGImageRelease(img);
    CGContextRelease(ctx);
    CGColorSpaceRelease(cs);
    return out;
}

static BOOL isPngHeader(NSData *d) {
    const uint8_t sig[8] = { 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A };
    return d.length >= 8 && memcmp(d.bytes, sig, 8) == 0;
}

int main(void) {
    @autoreleasepool {
        g_records = [NSMutableArray array];
        NSPasteboard *pb = [NSPasteboard pasteboardWithUniqueName];
        NSFileManager *fm = NSFileManager.defaultManager;
        NSString *dir = [NSTemporaryDirectory() stringByAppendingPathComponent:
                         [NSString stringWithFormat:@"carafe_macos_paste_test_%@", NSUUID.UUID.UUIDString]];
        [fm createDirectoryAtPath:dir withIntermediateDirectories:YES attributes:nil error:nil];

        int rc = 0;
        void (^cleanup)(void) = ^{
            [fm removeItemAtPath:dir error:nil];
            [pb releaseGlobally];
        };
        #define CHECK(cond, msg) do { if (!(cond)) { fprintf(stderr, "FAIL: %s\n", msg); cleanup(); return 1; } } while (0)

        // 1. Plain text only -> returns NO (falls through to normal text paste).
        [pb clearContents];
        [pb setString:@"hello text" forType:NSPasteboardTypeString];
        CHECK(!carafe_try_deliver_pasteboard_files(pb), "plain text should return NO");

        // 2. Inactive onFilePaste target -> returns NO even for PNG image.
        NSData *png = makeTestImageData((__bridge CFStringRef)UTTypePNG.identifier);
        [pb clearContents];
        [pb setData:png forType:NSPasteboardTypePNG];
        g_paste_active = 0;
        CHECK(!carafe_try_deliver_pasteboard_files(pb), "inactive target should return NO");
        g_paste_active = 1;

        // 3. PNG image paste -> delivers timestamped pasted-image-*.png via file handle.
        [g_records removeAllObjects];
        CHECK(carafe_try_deliver_pasteboard_files(pb), "PNG paste should return YES");
        waitForCount(1);
        CHECK(g_records.count == 1, "PNG paste should deliver 1 record");
        CHECK([g_records[0].kind isEqualToString:@"paste"], "PNG kind should be paste");
        CHECK(g_records[0].targetId == 42, "PNG targetId mismatch");
        CHECK([g_records[0].name hasPrefix:@"pasted-image-"] && [g_records[0].name hasSuffix:@".png"], "PNG timestamped name mismatch");
        CHECK([g_records[0].mime isEqualToString:@"image/png"], "PNG mime mismatch");
        CHECK(g_records[0].size == (int32_t)png.length && g_records[0].err.length == 0, "PNG size/err mismatch");

        // 4. TIFF image paste -> converts to PNG and delivers pasted-image-*.png.
        NSData *tiff = makeTestImageData((__bridge CFStringRef)UTTypeTIFF.identifier);
        [pb clearContents];
        [pb setData:tiff forType:NSPasteboardTypeTIFF];
        [g_records removeAllObjects];
        g_handle_mode = NO; // verify fallback base64 payload contains real PNG bytes
        CHECK(carafe_try_deliver_pasteboard_files(pb), "TIFF paste should return YES");
        waitForCount(1);
        g_handle_mode = YES;
        CHECK(g_records.count == 1, "TIFF paste should deliver 1 record");
        CHECK([g_records[0].kind isEqualToString:@"fallback"], "TIFF fallback kind mismatch");
        CHECK([g_records[0].mime isEqualToString:@"image/png"] && [g_records[0].name hasSuffix:@".png"], "TIFF should convert to PNG");
        NSData *decoded = [[NSData alloc] initWithBase64EncodedString:g_records[0].b64 options:0];
        CHECK(isPngHeader(decoded), "TIFF converted payload must have valid PNG header");

        // 5. JPEG image paste -> keeps image/jpeg and .jpg extension.
        NSData *jpg = makeTestImageData((__bridge CFStringRef)UTTypeJPEG.identifier);
        [pb clearContents];
        [pb setData:jpg forType:UTTypeJPEG.identifier];
        [g_records removeAllObjects];
        CHECK(carafe_try_deliver_pasteboard_files(pb), "JPEG paste should return YES");
        waitForCount(1);
        CHECK([g_records[0].mime isEqualToString:@"image/jpeg"] && [g_records[0].name hasSuffix:@".jpg"], "JPEG mime/ext mismatch");
        CHECK(g_records[0].size == (int32_t)jpg.length && g_records[0].err.length == 0, "JPEG size/err mismatch");

        // 6. Corrupt TIFF + plain text -> returns NO so plain text paste still works.
        [pb clearContents];
        [pb setData:[@"not-a-tiff" dataUsingEncoding:NSUTF8StringEncoding] forType:NSPasteboardTypeTIFF];
        [pb setString:@"fallback text" forType:NSPasteboardTypeString];
        CHECK(!carafe_try_deliver_pasteboard_files(pb), "corrupt TIFF should fall back to text");

        // 7. Oversized PNG -> returns YES and delivers explicit size limit error.
        [pb clearContents];
        [pb setData:png forType:NSPasteboardTypePNG];
        g_paste_max_bytes = 8;
        [g_records removeAllObjects];
        CHECK(carafe_try_deliver_pasteboard_files(pb), "oversized PNG should return YES");
        waitForCount(1);
        g_paste_max_bytes = 1024 * 1024;
        CHECK(g_records.count == 1 && [g_records[0].err isEqualToString:@"file exceeds size limit"], "oversized PNG error mismatch");

        // 8. Finder-style multi-file paste: regular file + directory + symlink + string filename
        //    File URLs must take precedence over NSPasteboardTypeString!
        NSString *f1 = [dir stringByAppendingPathComponent:@"notes.txt"];
        NSString *f2 = [dir stringByAppendingPathComponent:@"data.json"];
        NSString *sub = [dir stringByAppendingPathComponent:@"folder"];
        NSString *link = [dir stringByAppendingPathComponent:@"link.txt"];
        [@"hello finder" writeToFile:f1 atomically:YES encoding:NSUTF8StringEncoding error:nil];
        [@"{\"ok\":true}" writeToFile:f2 atomically:YES encoding:NSUTF8StringEncoding error:nil];
        [fm createDirectoryAtPath:sub withIntermediateDirectories:YES attributes:nil error:nil];
        [fm createSymbolicLinkAtPath:link withDestinationPath:f1 error:nil];

        [pb clearContents];
        [pb writeObjects:@[[NSURL fileURLWithPath:f1], [NSURL fileURLWithPath:sub],
                           [NSURL fileURLWithPath:f2], [NSURL fileURLWithPath:link]]];
        [pb setString:@"notes.txt" forType:NSPasteboardTypeString];
        [g_records removeAllObjects];
        CHECK(carafe_try_deliver_pasteboard_files(pb), "multi-file URL paste should return YES");
        waitForCount(4);
        CHECK(g_records.count == 4, "multi-file paste should deliver 4 records");
        CHECK([g_records[0].name isEqualToString:@"notes.txt"] && [g_records[0].mime isEqualToString:@"text/plain"] &&
              [g_records[0].fileContentCopy isEqualToString:@"hello finder"] && g_records[0].err.length == 0,
              "first file mismatch");
        CHECK([g_records[1].name isEqualToString:@"folder"] &&
              [g_records[1].err isEqualToString:@"directories are not supported"],
              "directory should report explicit error");
        CHECK([g_records[2].name isEqualToString:@"data.json"] && [g_records[2].mime isEqualToString:@"application/json"] &&
              [g_records[2].fileContentCopy isEqualToString:@"{\"ok\":true}"] && g_records[2].err.length == 0,
              "json file mismatch");
        CHECK([g_records[3].name isEqualToString:@"link.txt"] && [g_records[3].mime isEqualToString:@"text/plain"] &&
              [g_records[3].fileContentCopy isEqualToString:@"hello finder"] && g_records[3].err.length == 0,
              "symlink to regular file should resolve and preserve link filename");

        // Originals must never be deleted by carafe_host_file_close.
        CHECK([fm fileExistsAtPath:f1] && [fm fileExistsAtPath:f2] && [fm fileExistsAtPath:link],
              "original files must remain intact after handle close");

        fprintf(stderr, "[PASS] macOS NSPasteboard paste contract (plain text, PNG, TIFF->PNG, JPEG, corrupt TIFF fallback, size limit, multi-file, directory error, symlink)\n");
        cleanup();
        return rc;
    }
}

// Unused callbacks referenced by carafe_macos.m
void carafe_init(double w, double h, void *fv) { (void)w; (void)h; (void)fv; abort(); }
uint8_t carafe_step_frame(double w, double h, void *fv) { (void)w; (void)h; (void)fv; abort(); }
void carafe_pointer_move(double x, double y, void *fv) { (void)x; (void)y; (void)fv; abort(); }
void carafe_pointer_drag(double x, double y, void *fv) { (void)x; (void)y; (void)fv; abort(); }
void carafe_pointer_down(double x, double y, void *fv) { (void)x; (void)y; (void)fv; abort(); }
void carafe_pointer_up(double x, double y, void *fv) { (void)x; (void)y; (void)fv; abort(); }
void carafe_scroll_wheel(double x, double y, double dx, double dy, void *fv) { (void)x; (void)y; (void)dx; (void)dy; (void)fv; abort(); }
void carafe_key_down(const char *k, uint8_t s, uint8_t c, void *fv) { (void)k; (void)s; (void)c; (void)fv; abort(); }
void carafe_text_input(const char *t, void *fv) { (void)t; (void)fv; abort(); }
void carafe_ime_preedit(const char *p, void *fv) { (void)p; (void)fv; abort(); }
void carafe_ime_commit(const char *t, void *fv) { (void)t; (void)fv; abort(); }
void carafe_blur(void *fv) { (void)fv; abort(); }
void carafe_on_http_response(int32_t id, int32_t st, const char *b, void *fv) { (void)id; (void)st; (void)b; (void)fv; abort(); }
void carafe_on_sse_event(int32_t id, const char *ev, const char *p, void *fv) { (void)id; (void)ev; (void)p; (void)fv; abort(); }
void carafe_on_sse_error(int32_t id, const char *e, void *fv) { (void)id; (void)e; (void)fv; abort(); }
void carafe_on_timer(int32_t id, void *fv) { (void)id; (void)fv; abort(); }
void carafe_on_image_loaded(const char *u, double w, double h, void *fv) { (void)u; (void)w; (void)h; (void)fv; abort(); }
void gc_init_with_stack(size_t s, void *p) { (void)s; (void)p; abort(); }
void gc_enable_generational(void) { abort(); }
void __sidra_carafe_boot(void) { abort(); }
