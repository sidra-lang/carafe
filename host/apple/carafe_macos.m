// Carafe Native macOS AppKit Shell (`host/apple/carafe_macos.m`)
//
// Thin AppKit window, `NSTextInputClient` CJK IME, `NSPasteboard`, `NSWorkspace`,
// mouse drag/scroll/keyboard, `--smoke`, and Retina Metal `--shot` PNG exporter
// built directly on the shared `carafe_apple_core.h` Metal + CoreText + Async engine.

#import "carafe_apple_core.h"
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#include <sys/time.h>

@interface CarafeMetalView : NSView <NSTextInputClient, NSWindowDelegate> {
    CAMetalLayer *_metalLayer;
    CarafeMetalRenderer *_renderer;
    CADisplayLink *_displayLink;
    BOOL _needsFrame;
    BOOL _forceNextFrame;
    BOOL _presentedScrollThisStep;
    int32_t _idleDisplayTicks;
    NSString *_markedText;
    NSRange _markedSelectedRange;
    NSUInteger _markedOrigin;
    int32_t _lastImeStateGen;
    NSRect _lastImeScreenRect;
    BOOL _handlingKey;
    CGFloat _lastDpr;
    CGFloat _presentedW, _presentedH, _presentedDpr;
    uint64_t _resizeTxGen;
    float _lastPacedHz;
    CFTimeInterval _lastResizeDrawTime;
    BOOL _chromeSynced;
    BOOL _lastChromeFs;
    BOOL _lastChromeZoomed;
    CGFloat _lastChromeInsetTop;
    CGFloat _lastChromeInsetLeft;
}
- (void)syncLayerMetrics;
- (void)redrawIfDirty:(BOOL)force syncTransaction:(BOOL)syncTx;
- (void)redrawForResizeOrBackingChange;
- (int32_t)presentCompScrollClipX:(float)cx clipY:(float)cy clipW:(float)cw clipH:(float)ch deltaY:(float)dy thumbY:(float)ty inOverlay:(int32_t)inOv;
- (int32_t)presentCompElasticScrollClipX:(float)cx clipY:(float)cy clipW:(float)cw clipH:(float)ch deltaY:(float)dy thumbY:(float)ty inOverlay:(int32_t)inOv bands:(const float *)bands bandCount:(int32_t)bandCount tailDy:(float)tailDy;
- (void)wakeDisplayLink;
- (void)onDisplayLink:(CADisplayLink *)link;
- (void)clearMarkedState;
- (void)invalidateImeCoords;
- (void)syncImeCoordsIfNeeded;
- (void)syncWindowChrome;
- (void)syncWindowChromeFullscreen:(BOOL)fs;
- (void)applyWindowAppearanceDark:(int32_t)dark bgRgba:(int32_t)bgRgba;
@end

static CarafeMetalView *g_active_view = nil;
static NSWindow        *g_active_window = nil;
static id               g_app_delegate = nil;
static NSMutableArray<NSDictionary *> *g_pending_menu_items = nil;
static NSMutableDictionary<NSString *, NSNumber *> *g_menu_last_was_update = nil;
static NSMutableDictionary<NSString *, NSNumber *> *g_pending_last_was_update = nil;
static NSRect           g_ime_rect = { {0, 0}, {0, 0} };
static int32_t          g_ime_input_id = -1;
static BOOL             g_ime_active = NO;
static atomic_bool      g_redraw_pending = ATOMIC_VAR_INIT(false);

static BOOL carafe_macos_ime_bridge_available(void) {
    return carafe_ime_info(0, NULL) != -999999;
}

static BOOL carafe_macos_ime_is_focused(void) {
    return carafe_macos_ime_bridge_available() && carafe_ime_info(0, NULL) == 1;
}

static NSRect carafe_macos_clamp_rect_to_bounds(NSRect r, NSRect bounds) {
    if (bounds.size.width <= 0.0 || bounds.size.height <= 0.0) return r;
    CGFloat w = r.size.width > 0.0 ? MIN(r.size.width, bounds.size.width) : 1.0;
    CGFloat h = r.size.height > 0.0 ? MIN(r.size.height, bounds.size.height) : 1.0;
    CGFloat minX = NSMinX(bounds);
    CGFloat maxX = MAX(minX, NSMaxX(bounds) - w);
    CGFloat minY = NSMinY(bounds);
    CGFloat maxY = MAX(minY, NSMaxY(bounds) - h);
    CGFloat x = MIN(MAX(r.origin.x, minX), maxX);
    CGFloat y = MIN(MAX(r.origin.y, minY), maxY);
    return NSMakeRect(x, y, w, h);
}

static NSRect carafe_macos_ime_local_rect(
    NSRange range,
    NSUInteger fallbackU16,
    NSRect fallbackBox,
    NSRect viewBounds,
    BOOL hasCaretBridge,
    NSRange *outActualRange
) {
    NSUInteger startU16 = (range.location == NSNotFound) ? fallbackU16 : range.location;
    NSUInteger lenU16 = (range.location == NSNotFound) ? 0 : range.length;
    if (outActualRange) *outActualRange = NSMakeRange(startU16, lenU16);

    if (hasCaretBridge) {
        double sx = carafe_ime_caret_rect((int32_t)startU16, 0, NULL);
        double sy = carafe_ime_caret_rect((int32_t)startU16, 1, NULL);
        double sh = carafe_ime_caret_rect((int32_t)startU16, 2, NULL);
        if (sh > 0.0) {
            double sw = 1.0;
            if (lenU16 > 0) {
                double ex = carafe_ime_caret_rect((int32_t)(startU16 + lenU16), 0, NULL);
                double ey = carafe_ime_caret_rect((int32_t)(startU16 + lenU16), 1, NULL);
                double eh = carafe_ime_caret_rect((int32_t)(startU16 + lenU16), 2, NULL);
                if (eh > 0.0 && fabs(ey - sy) < 1.0 && ex >= sx) {
                    sw = MAX(1.0, ex - sx);
                }
            }
            return carafe_macos_clamp_rect_to_bounds(NSMakeRect(sx, sy, sw, sh), viewBounds);
        }
    }
    return carafe_macos_clamp_rect_to_bounds(fallbackBox, viewBounds);
}

static void carafe_platform_schedule_redraw(void) {
    if (!g_active_view) return;
    if ([NSThread isMainThread]) {
        [g_active_view wakeDisplayLink];
        return;
    }
    bool expected = false;
    if (!atomic_compare_exchange_strong(&g_redraw_pending, &expected, true)) return;
    dispatch_async(dispatch_get_main_queue(), ^{
        atomic_store(&g_redraw_pending, false);
        if (g_active_view) [g_active_view wakeDisplayLink];
    });
}

static int32_t carafe_platform_present_scroll(
    float clipX, float clipY, float clipW, float clipH,
    float deltaY, float thumbY, int32_t inOverlay
) {
    if (!g_active_view) return 0;
    return [g_active_view presentCompScrollClipX:clipX clipY:clipY clipW:clipW clipH:clipH
                                          deltaY:deltaY thumbY:thumbY inOverlay:inOverlay];
}

static int32_t carafe_platform_present_elastic_scroll(
    float clipX, float clipY, float clipW, float clipH,
    float deltaY, float thumbY, int32_t inOverlay,
    const float *bands, int32_t bandCount, float tailDy
) {
    if (!g_active_view) return 0;
    return [g_active_view presentCompElasticScrollClipX:clipX clipY:clipY clipW:clipW clipH:clipH
                                                 deltaY:deltaY thumbY:thumbY inOverlay:inOverlay
                                                  bands:bands bandCount:bandCount tailDy:tailDy];
}

int32_t carafe_host_reduced_motion(void) {
    return NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion ? 1 : 0;
}

int32_t carafe_host_dark_mode(void) {
    NSAppearance *app = NSApp ? NSApp.effectiveAppearance : nil;
    if (!app) return 0;
    NSAppearanceName best = [app bestMatchFromAppearancesWithNames:@[NSAppearanceNameAqua, NSAppearanceNameDarkAqua]];
    return [best isEqualToString:NSAppearanceNameDarkAqua] ? 1 : 0;
}

int32_t carafe_host_native_input_edit_menu(void) { return 0; }

int32_t carafe_host_modifiers(void) {
    CGEventFlags f = CGEventSourceFlagsState(kCGEventSourceStateCombinedSessionState);
    int32_t m = 0;
    if (f & kCGEventFlagMaskAlternate) m |= 1;
    if (f & kCGEventFlagMaskControl)   m |= 2;
    if (f & kCGEventFlagMaskCommand)   m |= 4;
    if (f & kCGEventFlagMaskShift)     m |= 8;
    return m;
}

static BOOL carafe_uses_custom_window_controls(void) {
    static int cached = -1;
    if (cached < 0) {
        id val = [NSBundle.mainBundle objectForInfoDictionaryKey:@"CarafeCustomWindowControls"];
        cached = [val respondsToSelector:@selector(boolValue)] && [val boolValue] ? 1 : 0;
    }
    return cached == 1;
}

static void carafe_apply_custom_window_controls(NSWindow *win) {
    if (!win || !carafe_uses_custom_window_controls()) return;
    NSWindowButton ids[3] = {
        NSWindowCloseButton,
        NSWindowMiniaturizeButton,
        NSWindowZoomButton,
    };
    for (int i = 0; i < 3; i++) {
        NSButton *btn = [win standardWindowButton:ids[i]];
        if (!btn) continue;
        // Keep `enabled = YES` so `performClose:` / `performZoom:` / Cmd+W / Cmd+M continue working;
        // `hidden = YES` removes the button from both rendering and hit-testing.
        btn.hidden = YES;
        btn.alphaValue = 0.0;
    }
}

void carafe_host_window_action(int32_t action) {
    dispatch_async(dispatch_get_main_queue(), ^{
        NSWindow *win = g_active_window ?: g_active_view.window;
        if (!win) return;
        if (action == 0) [win miniaturize:nil];
        else if (action == 1) [win performZoom:nil];
        else if (action == 2) [win performClose:nil];
        else if (action == 3) [win toggleFullScreen:nil];
    });
}

void carafe_host_set_window_appearance(int32_t dark, int32_t bgRgba) {
    if ([NSThread isMainThread]) {
        if (g_active_view) [g_active_view applyWindowAppearanceDark:dark bgRgba:bgRgba];
        return;
    }
    dispatch_async(dispatch_get_main_queue(), ^{
        if (g_active_view) [g_active_view applyWindowAppearanceDark:dark bgRgba:bgRgba];
    });
}

static int g_cursor_kind = 0; // 0=default, 1=pointer, 2=text, 3=not-allowed, 4=col-resize

static NSCursor *carafe_cursor_for_kind(int kind) {
    switch (kind) {
        case 1: return [NSCursor pointingHandCursor];
        case 2: return [NSCursor IBeamCursor];
        case 3: return [NSCursor operationNotAllowedCursor];
        case 4: return [NSCursor resizeLeftRightCursor];
        default: return [NSCursor arrowCursor];
    }
}

void carafe_host_set_cursor(const char *cursor) {
    if (!cursor) return;
    int kind = 0;
    if (strcmp(cursor, "pointer") == 0) kind = 1;
    else if (strcmp(cursor, "text") == 0) kind = 2;
    else if (strcmp(cursor, "not-allowed") == 0) kind = 3;
    else if (strcmp(cursor, "col-resize") == 0) kind = 4;
    g_cursor_kind = kind;
    if (!g_active_view) return;
    if ([NSThread isMainThread]) {
        [carafe_cursor_for_kind(kind) set];
    } else {
        dispatch_async(dispatch_get_main_queue(), ^{
            [carafe_cursor_for_kind(g_cursor_kind) set];
        });
    }
}

void carafe_host_focus_ime(int32_t inputId, const char *text, float x, float y, float w, float h, const char *enterKeyHint) {
    (void)text; (void)enterKeyHint;
    g_ime_rect = NSMakeRect(x, y, w, h);
    BOOL switched = (inputId != g_ime_input_id);
    g_ime_input_id = inputId;
    g_ime_active = YES;
    if (g_active_view) {
        if (switched) [g_active_view clearMarkedState];
        [g_active_view invalidateImeCoords];
    }
}

void carafe_host_blur_ime(void) {
    g_ime_active = NO;
    g_ime_input_id = -1;
    if (g_active_view) {
        [g_active_view clearMarkedState];
        [g_active_view invalidateImeCoords];
    }
}

void carafe_host_clipboard_write_rich(const char *plain, const char *html) {
    @autoreleasepool {
        NSPasteboard *pb = [NSPasteboard generalPasteboard]; [pb clearContents];
        if (html && html[0]) [pb setString:[NSString stringWithUTF8String:html] forType:NSPasteboardTypeHTML];
        [pb setString:(plain ? [NSString stringWithUTF8String:plain] : @"") forType:NSPasteboardTypeString];
    }
}
void carafe_host_clipboard_write(const char *text) { carafe_host_clipboard_write_rich(text, NULL); }

static NSString *carafe_timestamped_paste_name(NSString *ext) {
    struct timeval tv;
    gettimeofday(&tv, NULL);
    struct tm tm;
    localtime_r(&tv.tv_sec, &tm);
    int ms = (int)(tv.tv_usec / 1000);
    return [NSString stringWithFormat:@"pasted-image-%04d%02d%02d-%02d%02d%02d-%03d.%@",
            tm.tm_year + 1900, tm.tm_mon + 1, tm.tm_mday,
            tm.tm_hour, tm.tm_min, tm.tm_sec, ms, ext];
}

static NSData *carafe_convert_tiff_to_png(NSData *tiffData) {
    if (!tiffData || tiffData.length == 0) return nil;
    CGImageSourceRef src = CGImageSourceCreateWithData((__bridge CFDataRef)tiffData, NULL);
    if (!src) return nil;
    CGImageRef img = CGImageSourceCreateImageAtIndex(src, 0, NULL);
    CFRelease(src);
    if (!img) return nil;
    NSMutableData *png = [NSMutableData data];
    CGImageDestinationRef dest = CGImageDestinationCreateWithData(
        (__bridge CFMutableDataRef)png, (__bridge CFStringRef)UTTypePNG.identifier, 1, NULL);
    BOOL ok = NO;
    if (dest) {
        CGImageDestinationAddImage(dest, img, NULL);
        ok = CGImageDestinationFinalize(dest);
        CFRelease(dest);
    }
    CGImageRelease(img);
    return (ok && png.length > 0) ? png : nil;
}

static void carafe_deliver_paste_result(
    int32_t nid, NSString *name, NSString *mime, int32_t sz,
    int32_t hid, NSData *fallbackData, NSString *err
) {
    const char *nameC = name.UTF8String ?: "";
    const char *mimeC = mime.UTF8String ?: "application/octet-stream";
    const char *errC = err.UTF8String ?: "";
    if (carafe_on_file_handle("paste", nid, hid, nameC, mimeC, sz, errC, NULL)) {
        carafe_platform_schedule_redraw();
        return;
    }
    if (hid > 0) carafe_host_file_close(hid);
    if (err.length > 0) {
        carafe_on_file_pasted(nid, nameC, mimeC, sz, "", errC, NULL);
    } else if (fallbackData && fallbackData.length > 0) {
        NSString *b64 = [fallbackData base64EncodedStringWithOptions:0];
        carafe_on_file_pasted(nid, nameC, mimeC, sz, b64.UTF8String ?: "", "", NULL);
    } else {
        carafe_on_file_pasted(nid, nameC, mimeC, sz, "", hid > 0 ? "file handles unsupported" : "read failed", NULL);
    }
    carafe_platform_schedule_redraw();
}

BOOL carafe_try_deliver_pasteboard_files(NSPasteboard *pb) {
    if (!pb || carafe_file_paste_info(0, NULL) <= 0) return NO;
    int32_t nid = carafe_file_paste_info(1, NULL);
    int32_t maxBytes = carafe_file_paste_info(2, NULL);
    if (maxBytes <= 0) maxBytes = 72 * 1024 * 1024;

    // 1. Prefer Finder / file URLs (preserves real files & names over filename text or icon TIFF).
    NSArray *rawObjs = [pb readObjectsForClasses:@[[NSURL class]]
                                         options:@{NSPasteboardURLReadingFileURLsOnlyKey: @YES}];
    NSMutableArray<NSURL *> *fileURLs = [NSMutableArray array];
    for (id obj in rawObjs) {
        if ([obj isKindOfClass:[NSURL class]]) {
            NSURL *u = (NSURL *)obj;
            if (u.isFileURL && u.path.length > 0) [fileURLs addObject:u];
        }
    }
    if (fileURLs.count > 0) {
        NSArray<NSURL *> *urlsCopy = [fileURLs copy];
        dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
            NSFileManager *fm = NSFileManager.defaultManager;
            for (NSURL *url in urlsCopy) @autoreleasepool {
                BOOL scoped = [url startAccessingSecurityScopedResource];
                NSURL *resolved = [url URLByResolvingSymlinksInPath] ?: url;
                NSDictionary *attrs = [fm attributesOfItemAtPath:resolved.path error:NULL];
                NSString *name = url.lastPathComponent.length > 0
                    ? url.lastPathComponent
                    : (resolved.lastPathComponent.length > 0 ? resolved.lastPathComponent : @"pasted-file");
                if ([attrs[NSFileType] isEqual:NSFileTypeDirectory]) {
                    if (scoped) [url stopAccessingSecurityScopedResource];
                    dispatch_async(dispatch_get_main_queue(), ^{
                        carafe_deliver_paste_result(nid, name, @"inode/directory", 0, 0, nil, @"directories are not supported");
                    });
                    continue;
                }
                int32_t size = 0;
                NSString *tmp = carafe_copy_for_pick(resolved, maxBytes, &size);
                if (scoped) [url stopAccessingSecurityScopedResource];
                NSString *ext = url.pathExtension.length > 0 ? url.pathExtension : resolved.pathExtension;
                NSString *mime = (ext.length > 0 ? [UTType typeWithFilenameExtension:ext].preferredMIMEType : nil)
                    ?: @"application/octet-stream";
                dispatch_async(dispatch_get_main_queue(), ^{
                    int32_t hid = tmp ? carafe_register_file_handle_path(tmp) : 0;
                    NSString *err = hid ? @"" : (size > maxBytes ? @"file exceeds size limit" : @"read failed");
                    carafe_deliver_paste_result(nid, name, mime, size, hid, nil, err);
                });
            }
        });
        return YES;
    }

    // 2. Next check clipboard image payloads (screenshots, browser Copy Image, Preview, etc.).
    NSData *imgData = nil;
    NSString *ext = @"png";
    NSString *mime = @"image/png";
    if ((imgData = [pb dataForType:NSPasteboardTypePNG]) && imgData.length > 0) {
        ext = @"png"; mime = @"image/png";
    } else if ((imgData = [pb dataForType:UTTypeJPEG.identifier]) && imgData.length > 0) {
        ext = @"jpg"; mime = @"image/jpeg";
    } else if ((imgData = [pb dataForType:UTTypeGIF.identifier]) && imgData.length > 0) {
        ext = @"gif"; mime = @"image/gif";
    } else if ((imgData = [pb dataForType:UTTypeWebP.identifier]) && imgData.length > 0) {
        ext = @"webp"; mime = @"image/webp";
    } else {
        NSData *tiffData = [pb dataForType:NSPasteboardTypeTIFF];
        if (tiffData && tiffData.length > 0) {
            imgData = carafe_convert_tiff_to_png(tiffData);
            ext = @"png"; mime = @"image/png";
        }
    }
    if (!imgData || imgData.length == 0) return NO;

    NSString *name = carafe_timestamped_paste_name(ext);
    unsigned long long fsize = (unsigned long long)imgData.length;
    int32_t sz = (fsize > (unsigned long long)INT32_MAX) ? INT32_MAX : (int32_t)fsize;
    if (fsize > (unsigned long long)maxBytes) {
        dispatch_async(dispatch_get_main_queue(), ^{
            carafe_deliver_paste_result(nid, name, mime, sz, 0, nil, @"file exceeds size limit");
        });
        return YES;
    }
    NSData *dataCopy = imgData;
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
        @autoreleasepool {
            NSString *tmpName = [NSString stringWithFormat:@"carafe_paste_%@.%@", NSUUID.UUID.UUIDString, ext];
            NSString *tmpPath = [NSTemporaryDirectory() stringByAppendingPathComponent:tmpName];
            BOOL wrote = [dataCopy writeToFile:tmpPath atomically:YES];
            dispatch_async(dispatch_get_main_queue(), ^{
                int32_t hid = wrote ? carafe_register_file_handle_path(tmpPath) : 0;
                NSString *err = hid ? @"" : @"write failed";
                carafe_deliver_paste_result(nid, name, mime, sz, hid, dataCopy, err);
            });
        }
    });
    return YES;
}

void carafe_host_clipboard_read(void) {
    @autoreleasepool {
        NSPasteboard *pb = [NSPasteboard generalPasteboard];
        if (carafe_try_deliver_pasteboard_files(pb)) {
            carafe_on_clipboard("", NULL);
            carafe_platform_schedule_redraw();
            return;
        }
        NSString *s = [pb stringForType:NSPasteboardTypeString] ?: @"";
        carafe_on_clipboard(s.UTF8String ?: "", NULL);
        carafe_platform_schedule_redraw();
    }
}

void carafe_host_open_url(const char *url) {
    @autoreleasepool {
        if (!url || url[0] == '\0') return;
        NSURL *u = [NSURL URLWithString:[NSString stringWithUTF8String:url]];
        if (u) [[NSWorkspace sharedWorkspace] openURL:u];
    }
}

void carafe_host_pick_files(int32_t reqId, const char *accept, int32_t multiple, int32_t maxBytes) {
    NSString *types = accept ? [NSString stringWithUTF8String:accept] : @"";
    dispatch_async(dispatch_get_main_queue(), ^{
        NSOpenPanel *panel = NSOpenPanel.openPanel;
        panel.canChooseDirectories = NO;
        panel.allowsMultipleSelection = multiple != 0;
        NSMutableArray<UTType *> *allowed = [NSMutableArray array];
        for (NSString *item in [types componentsSeparatedByString:@","]) {
            NSString *type = [[item stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceCharacterSet] lowercaseString];
            if (!type.length || [type isEqual:@"*/*"] || [type isEqual:@"public.item"]) { [allowed removeAllObjects]; break; }
            UTType *ut = [type hasPrefix:@"."] ? [UTType typeWithFilenameExtension:[type substringFromIndex:1]]
                : [type isEqual:@"image/*"] ? UTTypeImage : [type isEqual:@"video/*"] ? UTTypeMovie
                : [type isEqual:@"audio/*"] ? UTTypeAudio : [UTType typeWithMIMEType:type];
            if (ut) [allowed addObject:ut];
        }
        if (allowed.count) panel.allowedContentTypes = allowed;
        [panel beginWithCompletionHandler:^(NSModalResponse result) {
            if (result != NSModalResponseOK) {
                if (!carafe_on_file_handle("pick", reqId, 0, "", "", 0, "cancelled", NULL))
                    carafe_on_file_picked(reqId, "", "", 0, "", "cancelled", NULL);
                carafe_platform_schedule_redraw();
                return;
            }
            NSArray<NSURL *> *files = panel.URLs;
            dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
                for (NSURL *url in files) @autoreleasepool {
                    BOOL scoped = [url startAccessingSecurityScopedResource];
                    int32_t size = 0;
                    NSString *tmp = carafe_copy_for_pick(url, maxBytes, &size);
                    if (scoped) [url stopAccessingSecurityScopedResource];
                    NSString *mime = [UTType typeWithFilenameExtension:url.pathExtension].preferredMIMEType ?: @"application/octet-stream";
                    dispatch_async(dispatch_get_main_queue(), ^{
                        int32_t hid = tmp ? carafe_register_file_handle_path(tmp) : 0;
                        const char *err = hid ? "" : (size > maxBytes ? "file exceeds size limit" : "read failed");
                        const char *name = url.lastPathComponent.UTF8String;
                        if (!carafe_on_file_handle("pick", reqId, hid, name, mime.UTF8String, size, err, NULL)) {
                            if (hid) carafe_host_file_close(hid);
                            carafe_on_file_picked(reqId, name, mime.UTF8String, size, "", hid ? "file handles unsupported" : err, NULL);
                        }
                        carafe_platform_schedule_redraw();
                    });
                }
            });
        }];
    });
}

void carafe_host_set_file_drop(int32_t enabled, int32_t maxBytes) {
    (void)enabled; (void)maxBytes;
}

void carafe_host_open_path_dialog(int32_t reqId, const char *title, int32_t flags) {
    NSString *titleStr = (title && title[0]) ? [NSString stringWithUTF8String:title] : nil;
    BOOL multiple = (flags & 1) != 0;
    BOOL dirsOnly = (flags & 2) != 0;
    dispatch_async(dispatch_get_main_queue(), ^{
        NSOpenPanel *panel = NSOpenPanel.openPanel;
        panel.canChooseFiles = !dirsOnly;
        panel.canChooseDirectories = dirsOnly;
        panel.allowsMultipleSelection = dirsOnly ? NO : multiple;
        panel.resolvesAliases = YES;
        if (titleStr.length > 0) panel.title = titleStr;
        [NSApp activateIgnoringOtherApps:YES];
        [panel beginWithCompletionHandler:^(NSModalResponse result) {
            if (result != NSModalResponseOK || panel.URLs.count == 0) {
                carafe_on_path_dialog(reqId, "", 1, "cancelled", NULL);
                carafe_platform_schedule_redraw();
                return;
            }
            NSArray<NSURL *> *urls = panel.URLs;
            NSUInteger count = urls.count;
            for (NSUInteger i = 0; i < count; i++) {
                NSString *p = urls[i].path ?: @"";
                int32_t isLast = (i + 1 == count) ? 1 : 0;
                carafe_on_path_dialog(reqId, p.UTF8String ?: "", isLast, "", NULL);
            }
            carafe_platform_schedule_redraw();
        }];
    });
}

void carafe_host_save_path_dialog(int32_t reqId, const char *title, const char *suggestedName) {
    NSString *titleStr = (title && title[0]) ? [NSString stringWithUTF8String:title] : nil;
    NSString *nameStr = (suggestedName && suggestedName[0]) ? [NSString stringWithUTF8String:suggestedName] : nil;
    dispatch_async(dispatch_get_main_queue(), ^{
        NSSavePanel *panel = NSSavePanel.savePanel;
        panel.canCreateDirectories = YES;
        if (titleStr.length > 0) panel.title = titleStr;
        if (nameStr.length > 0) panel.nameFieldStringValue = nameStr;
        [NSApp activateIgnoringOtherApps:YES];
        [panel beginWithCompletionHandler:^(NSModalResponse result) {
            if (result == NSModalResponseOK && panel.URL.path.length > 0) {
                carafe_on_path_dialog(reqId, panel.URL.path.UTF8String ?: "", 1, "", NULL);
            } else {
                carafe_on_path_dialog(reqId, "", 1, "cancelled", NULL);
            }
            carafe_platform_schedule_redraw();
        }];
    });
}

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

@implementation CarafeMetalView

- (instancetype)initWithFrame:(NSRect)frame {
    self = [super initWithFrame:frame];
    if (!self) return nil;
    self.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
    self.layerContentsRedrawPolicy = NSViewLayerContentsRedrawDuringViewResize;
    self.layerContentsPlacement = NSViewLayerContentsPlacementTopLeft;
    self.wantsLayer = YES;
    _metalLayer = [CAMetalLayer layer];
    id<MTLDevice> dev = MTLCreateSystemDefaultDevice();
    _metalLayer.device = dev;
    _metalLayer.pixelFormat = MTLPixelFormatBGRA8Unorm;
    _metalLayer.framebufferOnly = YES;
    _metalLayer.opaque = YES;
    // Prevent non-uniform stretching of any stale drawable during resize bursts (e.g. tiling WMs).
    _metalLayer.contentsGravity = kCAGravityTopLeft;
    _metalLayer.presentsWithTransaction = NO;
    self.layer = _metalLayer;
    _renderer = [[CarafeMetalRenderer alloc] initWithDevice:dev];
    _markedText = @"";
    _markedSelectedRange = NSMakeRange(0, 0);
    _markedOrigin = NSNotFound;
    _lastImeStateGen = -1;
    _lastImeScreenRect = NSZeroRect;
    _lastPacedHz = -1.0f;
    _forceNextFrame = YES;
    [self syncLayerMetrics];

    NSTrackingArea *ta = [[NSTrackingArea alloc] initWithRect:NSZeroRect
                                                      options:(NSTrackingMouseMoved | NSTrackingMouseEnteredAndExited | NSTrackingCursorUpdate | NSTrackingActiveAlways | NSTrackingInVisibleRect)
                                                        owner:self
                                                     userInfo:nil];
    [self addTrackingArea:ta];
    [self registerForDraggedTypes:@[NSPasteboardTypeFileURL]];
    return self;
}

- (CGFloat)currentBackingScale {
    CGFloat dpr = 0.0;
    if (self.window) {
        dpr = self.window.backingScaleFactor;
        if (dpr < 1.0 && self.window.screen) dpr = self.window.screen.backingScaleFactor;
    }
    if (dpr < 1.0 && NSScreen.mainScreen) dpr = NSScreen.mainScreen.backingScaleFactor;
    if (dpr < 1.0) dpr = 2.0;
    return dpr;
}

- (void)syncLayerMetrics {
    CGFloat dpr = [self currentBackingScale];
    if (fabs(_metalLayer.contentsScale - dpr) > 0.001) _metalLayer.contentsScale = dpr;
    NSSize sz = self.bounds.size;
    if (sz.width > 0 && sz.height > 0) {
        CGSize wantPx = carafe_metal_pixel_size(sz, dpr);
        if (!CGSizeEqualToSize(_metalLayer.drawableSize, wantPx)) _metalLayer.drawableSize = wantPx;
    }
}

- (BOOL)viewportMismatchForSize:(NSSize)sz dpr:(CGFloat)dpr {
    return fabs(sz.width - _presentedW) > 0.01 ||
           fabs(sz.height - _presentedH) > 0.01 ||
           fabs(dpr - _presentedDpr) > 0.01;
}

- (void)dealloc {
    if (g_active_view == self) g_active_view = nil;
    if (_displayLink) {
        [_displayLink invalidate];
        _displayLink = nil;
    }
}

- (void)viewWillMoveToWindow:(NSWindow *)newWindow {
    if (!newWindow && _displayLink) {
        [_displayLink invalidate];
        _displayLink = nil;
    }
    [super viewWillMoveToWindow:newWindow];
}

- (void)viewDidMoveToWindow {
    [super viewDidMoveToWindow];
    if (self.window && !g_active_view) g_active_view = self;
    [self syncLayerMetrics];
    if (self.window && !_displayLink) {
        _displayLink = [self displayLinkWithTarget:self selector:@selector(onDisplayLink:)];
        _displayLink.preferredFrameRateRange = CAFrameRateRangeMake(80.0f, 120.0f, 120.0f);
        _lastPacedHz = 0.0f;
        _displayLink.paused = !(_needsFrame || _forceNextFrame);
        [_displayLink addToRunLoop:[NSRunLoop mainRunLoop] forMode:NSRunLoopCommonModes];
    }
    if (self.window && [self viewportMismatchForSize:self.bounds.size dpr:[self currentBackingScale]]) {
        _forceNextFrame = YES;
        [self wakeDisplayLink];
    }
}

- (void)viewDidChangeBackingProperties {
    [super viewDidChangeBackingProperties];
    [self syncLayerMetrics];
    if ([self viewportMismatchForSize:self.bounds.size dpr:[self currentBackingScale]]) {
        _forceNextFrame = YES;
        [self redrawForResizeOrBackingChange];
    }
}

- (void)layout {
    [super layout];
    [self syncLayerMetrics];
    NSSize sz = self.bounds.size;
    if (sz.width > 0 && sz.height > 0 && [self viewportMismatchForSize:sz dpr:[self currentBackingScale]]) {
        [self redrawForResizeOrBackingChange];
    }
}

- (void)wakeDisplayLink {
    _needsFrame = YES;
    _idleDisplayTicks = 0;
    if (_displayLink) {
        carafe_update_display_link_rate(_displayLink, &_lastPacedHz);
        if (_displayLink.paused) _displayLink.paused = NO;
    } else {
        bool expected = false;
        if (atomic_compare_exchange_strong(&g_redraw_pending, &expected, true)) {
            dispatch_async(dispatch_get_main_queue(), ^{
                atomic_store(&g_redraw_pending, false);
                [self redrawIfDirty:NO syncTransaction:NO];
            });
        }
    }
}

- (void)onDisplayLink:(CADisplayLink *)link {
    if (!_forceNextFrame) {
        CFTimeInterval frameDur = link.targetTimestamp - link.timestamp;
        if (frameDur > 0.0 && (CACurrentMediaTime() - _lastResizeDrawTime) < frameDur) return;
    }
    if (!_needsFrame && !_forceNextFrame) {
        // Keep CADisplayLink hot for 4 VSyncs with 0 CPU/GPU work across inter-event gaps
        // (e.g. continuous macOS trackpad scrollWheel / elastic overscroll) to eliminate
        // CoreAnimation pause/unpause VSync misses that halve frame rate.
        if (++_idleDisplayTicks >= 4) {
            link.paused = YES;
        }
        return;
    }
    _idleDisplayTicks = 0;
    _needsFrame = NO;
    [self redrawIfDirty:NO syncTransaction:NO];
    if (_needsFrame || _forceNextFrame) {
        carafe_update_display_link_rate(link, &_lastPacedHz);
    }
}

- (BOOL)isFlipped { return YES; }
- (BOOL)acceptsFirstResponder { return YES; }

- (int32_t)presentCompScrollClipX:(float)cx clipY:(float)cy clipW:(float)cw clipH:(float)ch
                           deltaY:(float)dy thumbY:(float)ty inOverlay:(int32_t)inOv {
    if (_metalLayer.presentsWithTransaction || _forceNextFrame) return 0;
    NSSize sz = self.bounds.size;
    CGFloat dpr = [self currentBackingScale];
    if ([self viewportMismatchForSize:sz dpr:dpr]) return 0;
    return carafe_metal_present_scroll(_renderer, _metalLayer, sz, dpr, &_lastDpr,
                                       &_presentedScrollThisStep, cx, cy, cw, ch, dy, ty, inOv);
}

- (int32_t)presentCompElasticScrollClipX:(float)cx clipY:(float)cy clipW:(float)cw clipH:(float)ch
                                  deltaY:(float)dy thumbY:(float)ty inOverlay:(int32_t)inOv
                                   bands:(const float *)bands bandCount:(int32_t)bandCount tailDy:(float)tailDy {
    if (_metalLayer.presentsWithTransaction || _forceNextFrame) return 0;
    NSSize sz = self.bounds.size;
    CGFloat dpr = [self currentBackingScale];
    if ([self viewportMismatchForSize:sz dpr:dpr]) return 0;
    return carafe_metal_present_elastic_scroll(_renderer, _metalLayer, sz, dpr, &_lastDpr,
                                               &_presentedScrollThisStep, cx, cy, cw, ch, dy, ty, inOv,
                                               bands, bandCount, tailDy);
}

- (void)redrawIfDirty:(BOOL)force syncTransaction:(BOOL)syncTx {
    NSSize sz = self.bounds.size;
    if (sz.width <= 0 || sz.height <= 0) return;
    CGFloat dpr = [self currentBackingScale];
    CGSize wantPx = carafe_metal_pixel_size(sz, dpr);
    if (fabs(_metalLayer.contentsScale - dpr) > 0.001) _metalLayer.contentsScale = dpr;
    if (!CGSizeEqualToSize(_metalLayer.drawableSize, wantPx)) _metalLayer.drawableSize = wantPx;

    BOOL vpMismatch = [self viewportMismatchForSize:sz dpr:dpr];
    BOOL needDraw = force || vpMismatch || _forceNextFrame;

    _presentedScrollThisStep = NO;
    if (_renderer) [_renderer setViewportW:(float)sz.width h:(float)sz.height dpr:(float)dpr];
    uint8_t changed = carafe_step_frame(sz.width, sz.height, NULL);
    [self syncImeCoordsIfNeeded];
    if (_presentedScrollThisStep) {
        _presentedW = sz.width;
        _presentedH = sz.height;
        _presentedDpr = dpr;
        _forceNextFrame = NO;
        return;
    }
    if (!changed && !needDraw) return;

    id<CAMetalDrawable> drawable = carafe_metal_next_drawable(_metalLayer, sz, dpr, &_lastDpr);
    if (!drawable ||
        drawable.texture.width != (NSUInteger)wantPx.width ||
        drawable.texture.height != (NSUInteger)wantPx.height) {
        // Never discard a resize/DPR redraw after carafe_step_frame has consumed the dirty bit.
        _forceNextFrame = YES;
        [self wakeDisplayLink];
        return;
    }
    BOOL effectiveSyncTx = syncTx || _metalLayer.presentsWithTransaction;
    [_renderer renderIntoTexture:drawable.texture drawable:drawable logicalW:(float)sz.width logicalH:(float)sz.height dpr:(float)dpr syncTransaction:effectiveSyncTx];
    _presentedW = sz.width;
    _presentedH = sz.height;
    _presentedDpr = dpr;
    _forceNextFrame = NO;
}

- (void)redrawForResizeOrBackingChange {
    NSSize sz = self.bounds.size;
    if (sz.width <= 0 || sz.height <= 0) return;
    _resizeTxGen++;
    uint64_t gen = _resizeTxGen;
    BOOL liveResize = self.inLiveResize;
    [CATransaction begin];
    [CATransaction setDisableActions:YES];
    // Keep presentsWithTransaction enabled across live resize and enclosing AppKit transactions
    // so drag ticks and back-to-back tiling WM resizes stay paired with layer bounds without flip-flopping.
    _metalLayer.presentsWithTransaction = YES;
    [self redrawIfDirty:YES syncTransaction:YES];
    [CATransaction commit];
    _lastResizeDrawTime = CACurrentMediaTime();
    if (!liveResize) {
        __weak CarafeMetalView *weakSelf = self;
        dispatch_async(dispatch_get_main_queue(), ^{
            CarafeMetalView *strongSelf = weakSelf;
            if (!strongSelf) return;
            if (!strongSelf.inLiveResize && strongSelf->_resizeTxGen == gen) {
                strongSelf->_metalLayer.presentsWithTransaction = NO;
                if (strongSelf->_forceNextFrame ||
                    [strongSelf viewportMismatchForSize:strongSelf.bounds.size dpr:[strongSelf currentBackingScale]]) {
                    [strongSelf redrawIfDirty:YES syncTransaction:NO];
                }
            }
        });
    }
}

- (void)setFrameSize:(NSSize)newSize {
    [super setFrameSize:newSize];
    [self syncLayerMetrics];
    if (newSize.width > 0 && newSize.height > 0 &&
        (_forceNextFrame || [self viewportMismatchForSize:newSize dpr:[self currentBackingScale]])) {
        [self redrawForResizeOrBackingChange];
    }
}

- (void)syncWindowChromeFullscreen:(BOOL)fs {
    NSWindow *win = self.window ?: g_active_window;
    if (!win) return;
    BOOL zoomed = win.isZoomed;
    CGFloat insetTop = 0.0;
    CGFloat insetLeft = 0.0;
    carafe_apply_custom_window_controls(win);
    if (!fs) {
        NSRect lr = win.contentLayoutRect;
        insetTop = MAX(0.0, NSHeight(self.bounds) - NSMaxY(lr));
        if (insetTop < 1.0 && win.contentView) {
            insetTop = MAX(0.0, NSHeight(win.contentView.bounds) - NSMaxY(lr));
        }
        if (!carafe_uses_custom_window_controls()) {
            NSButton *zoomBtn = [win standardWindowButton:NSWindowZoomButton];
            if (zoomBtn && zoomBtn.superview) {
                NSRect zr = [zoomBtn convertRect:zoomBtn.bounds toView:self];
                insetLeft = MAX(0.0, ceil(NSMaxX(zr)) + 12.0);
            }
        }
    }
    if (_chromeSynced && fs == _lastChromeFs && zoomed == _lastChromeZoomed &&
        fabs(insetTop - _lastChromeInsetTop) <= 0.25 &&
        fabs(insetLeft - _lastChromeInsetLeft) <= 0.25) {
        return;
    }
    _chromeSynced = YES;
    _lastChromeFs = fs;
    _lastChromeZoomed = zoomed;
    _lastChromeInsetTop = insetTop;
    _lastChromeInsetLeft = insetLeft;
    carafe_set_window_chrome(1, fs ? 1 : 0, zoomed ? 1 : 0, (double)insetTop, (double)insetLeft, 0.0, NULL);
    carafe_platform_schedule_redraw();
}

- (void)syncWindowChrome {
    NSWindow *win = self.window ?: g_active_window;
    if (!win) return;
    BOOL fs = (win.styleMask & NSWindowStyleMaskFullScreen) != 0;
    [self syncWindowChromeFullscreen:fs];
}

- (void)applyWindowAppearanceDark:(int32_t)dark bgRgba:(int32_t)bgRgba {
    NSWindow *win = self.window ?: g_active_window;
    NSAppearanceName name = dark ? NSAppearanceNameDarkAqua : NSAppearanceNameAqua;
    NSAppearance *app = [NSAppearance appearanceNamed:name];
    if (win && win.appearance != app) {
        win.appearance = app;
    }
    uint32_t c = (uint32_t)bgRgba;
    CGFloat r = ((c >> 24) & 0xFF) / 255.0;
    CGFloat g = ((c >> 16) & 0xFF) / 255.0;
    CGFloat b = ((c >> 8) & 0xFF) / 255.0;
    CGFloat a = (c & 0xFF) / 255.0;
    if (a < 0.01) a = 1.0;
    if (win) {
        win.backgroundColor = [NSColor colorWithSRGBRed:r green:g blue:b alpha:a];
    }
    if (_metalLayer) {
        CGColorRef cg = CGColorCreateSRGB(r, g, b, a);
        _metalLayer.backgroundColor = cg;
        CGColorRelease(cg);
    }
}

- (void)windowWillEnterFullScreen:(NSNotification *)note {
    (void)note;
    [self syncWindowChromeFullscreen:YES];
}

- (void)windowDidEnterFullScreen:(NSNotification *)note {
    (void)note;
    [self syncWindowChromeFullscreen:YES];
}

- (void)windowWillExitFullScreen:(NSNotification *)note {
    (void)note;
    [self syncWindowChromeFullscreen:NO];
}

- (void)windowDidExitFullScreen:(NSNotification *)note {
    (void)note;
    [self syncWindowChromeFullscreen:NO];
}

- (void)windowDidBecomeKey:(NSNotification *)note {
    carafe_apply_custom_window_controls(self.window ?: g_active_window);
}

- (void)windowDidResize:(NSNotification *)note {
    (void)note;
    [self syncLayerMetrics];
    NSSize sz = self.bounds.size;
    if (sz.width > 0 && sz.height > 0 &&
        (_forceNextFrame || [self viewportMismatchForSize:sz dpr:[self currentBackingScale]])) {
        [self redrawForResizeOrBackingChange];
    }
    [self syncWindowChrome];
    [self invalidateImeCoords];
}

- (void)windowDidMove:(NSNotification *)note {
    (void)note;
    [self invalidateImeCoords];
}

- (void)windowWillStartLiveResize:(NSNotification *)note {
    (void)note;
    _resizeTxGen++;
    _metalLayer.presentsWithTransaction = YES;
}

- (void)windowDidEndLiveResize:(NSNotification *)note {
    (void)note;
    [self syncLayerMetrics];
    if (_forceNextFrame || [self viewportMismatchForSize:self.bounds.size dpr:[self currentBackingScale]]) {
        [self redrawForResizeOrBackingChange];
    } else {
        _resizeTxGen++;
        _metalLayer.presentsWithTransaction = NO;
    }
}

- (void)windowDidChangeBackingProperties:(NSNotification *)note {
    (void)note;
    [self viewDidChangeBackingProperties];
}

- (NSPoint)localPt:(NSEvent *)ev {
    return [self convertPoint:ev.locationInWindow fromView:nil];
}

- (void)cursorUpdate:(NSEvent *)ev {
    (void)ev;
    [carafe_cursor_for_kind(g_cursor_kind) set];
}

- (void)mouseEntered:(NSEvent *)ev {
    NSPoint p = [self localPt:ev];
    carafe_pointer_move(p.x, p.y, NULL);
    [carafe_cursor_for_kind(g_cursor_kind) set];
    carafe_platform_schedule_redraw();
}

- (void)mouseExited:(NSEvent *)ev {
    (void)ev;
    [[NSCursor arrowCursor] set];
}

- (void)mouseMoved:(NSEvent *)ev {
    NSPoint p = [self localPt:ev];
    carafe_pointer_move(p.x, p.y, NULL);
    [carafe_cursor_for_kind(g_cursor_kind) set];
    carafe_platform_schedule_redraw();
}

- (void)mouseDown:(NSEvent *)ev {
    [self.window makeFirstResponder:self];
    NSPoint p = [self localPt:ev];
    if (self.window && carafe_window_hit_test(p.x, p.y, NULL) == 1) {
        if (ev.clickCount == 2) {
            NSString *act = [NSUserDefaults.standardUserDefaults stringForKey:@"AppleActionOnDoubleClick"];
            if ([act isEqualToString:@"Minimize"]) [self.window performMiniaturize:nil];
            else if (![act isEqualToString:@"None"]) [self.window performZoom:nil];
            return;
        }
        [self.window performWindowDragWithEvent:ev];
        return;
    }
    carafe_pointer_down(p.x, p.y, NULL);
    carafe_platform_schedule_redraw();
}

- (void)mouseDragged:(NSEvent *)ev {
    NSPoint p = [self localPt:ev];
    carafe_pointer_drag(p.x, p.y, NULL);
    carafe_platform_schedule_redraw();
}

- (void)mouseUp:(NSEvent *)ev {
    NSPoint p = [self localPt:ev];
    carafe_pointer_up(p.x, p.y, NULL);
    carafe_platform_schedule_redraw();
}

static inline int32_t carafe_ns_phase_code(NSEventPhase p) {
    if (p == NSEventPhaseMayBegin) return 1;
    if (p == NSEventPhaseBegan) return 2;
    if (p == NSEventPhaseChanged) return 3;
    if (p == NSEventPhaseStationary) return 4;
    if (p == NSEventPhaseEnded) return 5;
    if (p == NSEventPhaseCancelled) return 6;
    return 0;
}

- (void)scrollWheel:(NSEvent *)ev {
    double dy = ev.hasPreciseScrollingDeltas ? -ev.scrollingDeltaY : -ev.scrollingDeltaY * 14.0;
    double dx = ev.hasPreciseScrollingDeltas ? -ev.scrollingDeltaX : -ev.scrollingDeltaX * 14.0;
    int32_t ph = carafe_ns_phase_code(ev.phase);
    int32_t mph = carafe_ns_phase_code(ev.momentumPhase);
    BOOL hasDelta = (fabs(dx) >= 1e-6 || fabs(dy) >= 1e-6);
    if (!hasDelta && ph == 0 && mph == 0) return;
    NSPoint p = [self localPt:ev];
    carafe_scroll_wheel_phase(p.x, p.y, dx, dy, ph, mph, NULL);
    carafe_platform_schedule_redraw();
}

- (void)magnifyWithEvent:(NSEvent *)ev {
    NSPoint p = [self localPt:ev];
    int32_t phase = 1;
    if (ev.phase == NSEventPhaseBegan) phase = 0;
    else if (ev.phase == NSEventPhaseEnded) phase = 2;
    else if (ev.phase == NSEventPhaseCancelled) phase = 3;
    double factor = 1.0 + (double)ev.magnification;
    if (factor < 0.25) factor = 0.25;
    carafe_pinch_zoom(phase, p.x, p.y, factor, NULL);
    carafe_platform_schedule_redraw();
}

- (void)keyDown:(NSEvent *)ev {
    NSEventModifierFlags flags = ev.modifierFlags;
    uint8_t shift = (flags & NSEventModifierFlagShift) ? 1 : 0;
    uint8_t cmd   = ((flags & NSEventModifierFlagCommand) || (flags & NSEventModifierFlagControl)) ? 1 : 0;
    BOOL opt      = (flags & NSEventModifierFlagOption) != 0;

    if ((g_ime_active || carafe_macos_ime_is_focused()) && !cmd) {
        _handlingKey = YES;
        [self interpretKeyEvents:@[ev]];
        _handlingKey = NO;
        carafe_platform_schedule_redraw();
        return;
    }
    if (cmd && !opt && carafe_ime_info(0, NULL) == 0 && ev.charactersIgnoringModifiers.length > 0 &&
        [[ev.charactersIgnoringModifiers lowercaseString] isEqualToString:@"v"]) {
        if (carafe_try_deliver_pasteboard_files([NSPasteboard generalPasteboard])) {
            carafe_platform_schedule_redraw();
            return;
        }
    }
    [self dispatchSpecialKey:ev shift:shift cmd:cmd];
    carafe_platform_schedule_redraw();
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
    if (name) carafe_key_down(name, shift, cmd, NULL);
}

- (void)clearMarkedState {
    _markedText = @"";
    _markedSelectedRange = NSMakeRange(0, 0);
    _markedOrigin = NSNotFound;
}

- (void)invalidateImeCoords {
    if (![NSThread isMainThread]) {
        dispatch_async(dispatch_get_main_queue(), ^{
            [self invalidateImeCoords];
        });
        return;
    }
    if (self.window && self.inputContext) [self.inputContext invalidateCharacterCoordinates];
}

- (NSUInteger)currentMarkedOrigin {
    if (carafe_macos_ime_is_focused()) {
        int32_t cur = carafe_ime_info(6, NULL);
        if (cur >= 0) return (NSUInteger)cur;
    }
    return (_markedOrigin == NSNotFound) ? 0 : _markedOrigin;
}

- (NSUInteger)currentImeCaretU16 {
    if (_markedText.length > 0) {
        NSUInteger origin = [self currentMarkedOrigin];
        NSUInteger rel = MIN(_markedSelectedRange.location, _markedText.length);
        return origin + rel;
    }
    if (carafe_macos_ime_is_focused()) {
        int32_t cur = carafe_ime_info(6, NULL);
        if (cur >= 0) return (NSUInteger)cur;
    }
    return 0;
}

- (void)syncImeCoordsIfNeeded {
    if (!g_ime_active && !carafe_macos_ime_is_focused()) {
        _lastImeStateGen = -1;
        _lastImeScreenRect = NSZeroRect;
        return;
    }
    int32_t gen = carafe_macos_ime_bridge_available() ? carafe_ime_info(8, NULL) : -1;
    NSRect cur = [self firstRectForCharacterRange:NSMakeRange([self currentImeCaretU16], 0) actualRange:NULL];
    if (gen != _lastImeStateGen ||
        fabs(cur.origin.x - _lastImeScreenRect.origin.x) > 0.5 ||
        fabs(cur.origin.y - _lastImeScreenRect.origin.y) > 0.5 ||
        fabs(cur.size.height - _lastImeScreenRect.size.height) > 0.5) {
        _lastImeStateGen = gen;
        _lastImeScreenRect = cur;
        [self invalidateImeCoords];
    }
}

- (void)insertText:(id)string replacementRange:(NSRange)replacementRange {
    (void)replacementRange;
    NSString *s = [string isKindOfClass:[NSAttributedString class]] ? [(NSAttributedString *)string string] : (NSString *)string;
    [self clearMarkedState];
    if (s.length > 0) carafe_ime_commit(s.UTF8String ?: "", NULL);
    [self invalidateImeCoords];
    carafe_platform_schedule_redraw();
}

- (void)setMarkedText:(id)string selectedRange:(NSRange)selectedRange replacementRange:(NSRange)replacementRange {
    (void)replacementRange;
    NSString *s = [string isKindOfClass:[NSAttributedString class]] ? [(NSAttributedString *)string string] : (NSString *)string;
    NSString *next = s ?: @"";
    if (next.length == 0) {
        [self clearMarkedState];
    } else {
        if (_markedText.length == 0) {
            _markedOrigin = carafe_macos_ime_is_focused() ? (NSUInteger)MAX(0, carafe_ime_info(6, NULL)) : 0;
        }
        _markedText = next;
        NSUInteger loc = (selectedRange.location == NSNotFound) ? next.length : MIN(selectedRange.location, next.length);
        NSUInteger len = (selectedRange.location == NSNotFound) ? 0 : MIN(selectedRange.length, next.length - loc);
        _markedSelectedRange = NSMakeRange(loc, len);
    }
    carafe_ime_preedit(_markedText.UTF8String ?: "", NULL);
    [self invalidateImeCoords];
    carafe_platform_schedule_redraw();
}

- (void)unmarkText {
    [self clearMarkedState];
    carafe_ime_preedit("", NULL);
    [self invalidateImeCoords];
    carafe_platform_schedule_redraw();
}

- (NSRange)selectedRange {
    if (_markedText.length > 0) {
        NSUInteger origin = [self currentMarkedOrigin];
        NSUInteger loc = MIN(_markedSelectedRange.location, _markedText.length);
        NSUInteger len = MIN(_markedSelectedRange.length, _markedText.length - loc);
        return NSMakeRange(origin + loc, len);
    }
    if (carafe_macos_ime_is_focused()) {
        int32_t selStart = MAX(0, carafe_ime_info(2, NULL));
        int32_t selEnd = MAX(selStart, carafe_ime_info(3, NULL));
        return NSMakeRange((NSUInteger)selStart, (NSUInteger)(selEnd - selStart));
    }
    return NSMakeRange(0, 0);
}

- (NSRange)markedRange {
    if (_markedText.length > 0) {
        return NSMakeRange([self currentMarkedOrigin], _markedText.length);
    }
    return NSMakeRange(NSNotFound, 0);
}

- (BOOL)hasMarkedText { return _markedText.length > 0; }
- (NSAttributedString *)attributedSubstringForProposedRange:(NSRange)range actualRange:(NSRangePointer)actualRange {
    (void)range; (void)actualRange; return nil;
}
- (NSArray<NSAttributedStringKey> *)validAttributesForMarkedText { return @[]; }
- (NSUInteger)characterIndexForPoint:(NSPoint)point { (void)point; return 0; }

- (NSRect)firstRectForCharacterRange:(NSRange)range actualRange:(NSRangePointer)actualRange {
    if (!self.window) {
        if (actualRange) *actualRange = NSMakeRange(NSNotFound, 0);
        return NSZeroRect;
    }
    BOOL hasCaretBridge = carafe_macos_ime_is_focused();
    NSRect localRect = carafe_macos_ime_local_rect(
        range,
        [self currentImeCaretU16],
        g_ime_rect,
        self.bounds,
        hasCaretBridge,
        actualRange
    );
    NSRect winRect = [self convertRect:localRect toView:nil];
    return [self.window convertRectToScreen:winRect];
}

- (void)doCommandBySelector:(SEL)sel {
    NSEvent *ev = NSApp.currentEvent;
    uint8_t shift = (ev && (ev.modifierFlags & NSEventModifierFlagShift)) ? 1 : 0;
    uint8_t cmd   = (ev && ((ev.modifierFlags & NSEventModifierFlagCommand) || (ev.modifierFlags & NSEventModifierFlagControl))) ? 1 : 0;
    if (sel == @selector(deleteBackward:)) carafe_key_down("Backspace", shift, cmd, NULL);
    else if (sel == @selector(deleteForward:)) carafe_key_down("Delete", shift, cmd, NULL);
    else if (sel == @selector(insertNewline:)) carafe_key_down("Enter", shift, cmd, NULL);
    else if (sel == @selector(insertTab:)) carafe_key_down("Tab", 0, 0, NULL);
    else if (sel == @selector(insertBacktab:)) carafe_key_down("Tab", 1, 0, NULL);
    else if (sel == @selector(cancelOperation:)) carafe_key_down("Escape", 0, 0, NULL);
    else if (sel == @selector(moveLeft:) || sel == @selector(moveLeftAndModifySelection:))
        carafe_key_down("ArrowLeft", sel == @selector(moveLeftAndModifySelection:) ? 1 : 0, 0, NULL);
    else if (sel == @selector(moveRight:) || sel == @selector(moveRightAndModifySelection:))
        carafe_key_down("ArrowRight", sel == @selector(moveRightAndModifySelection:) ? 1 : 0, 0, NULL);
    else if (sel == @selector(moveUp:) || sel == @selector(moveUpAndModifySelection:))
        carafe_key_down("ArrowUp", sel == @selector(moveUpAndModifySelection:) ? 1 : 0, 0, NULL);
    else if (sel == @selector(moveDown:) || sel == @selector(moveDownAndModifySelection:))
        carafe_key_down("ArrowDown", sel == @selector(moveDownAndModifySelection:) ? 1 : 0, 0, NULL);
    else if (sel == @selector(moveToBeginningOfLine:) || sel == @selector(moveToBeginningOfDocument:))
        carafe_key_down("Home", 0, 0, NULL);
    else if (sel == @selector(moveToEndOfLine:) || sel == @selector(moveToEndOfDocument:))
        carafe_key_down("End", 0, 0, NULL);
}

// Standard Edit responder actions so native macOS Edit menu shortcuts route to
// CarafeMetalView when active while leaving NSOpenPanel/NSSavePanel text fields untouched.
- (void)undo:(id)sender { (void)sender; carafe_key_down("z", 0, 1, NULL); carafe_platform_schedule_redraw(); }
- (void)redo:(id)sender { (void)sender; carafe_key_down("z", 1, 1, NULL); carafe_platform_schedule_redraw(); }
- (void)cut:(id)sender { (void)sender; carafe_key_down("x", 0, 1, NULL); carafe_platform_schedule_redraw(); }
- (void)copy:(id)sender { (void)sender; carafe_key_down("c", 0, 1, NULL); carafe_platform_schedule_redraw(); }
- (void)paste:(id)sender {
    (void)sender;
    if (carafe_ime_info(0, NULL) == 0 && carafe_try_deliver_pasteboard_files([NSPasteboard generalPasteboard])) {
        carafe_platform_schedule_redraw();
        return;
    }
    carafe_key_down("v", 0, 1, NULL);
    carafe_platform_schedule_redraw();
}
- (void)selectAll:(id)sender { (void)sender; carafe_key_down("a", 0, 1, NULL); carafe_platform_schedule_redraw(); }

// Native macOS Drag-and-Drop of local files onto the window.
- (NSDragOperation)draggingEntered:(id<NSDraggingInfo>)sender {
    NSPasteboard *pb = sender.draggingPasteboard;
    if ([pb canReadObjectForClasses:@[[NSURL class]]
                            options:@{NSPasteboardURLReadingFileURLsOnlyKey: @YES}]) {
        return NSDragOperationCopy;
    }
    return NSDragOperationNone;
}

- (BOOL)performDragOperation:(id<NSDraggingInfo>)sender {
    NSPasteboard *pb = sender.draggingPasteboard;
    NSArray *raw = [pb readObjectsForClasses:@[[NSURL class]]
                                     options:@{NSPasteboardURLReadingFileURLsOnlyKey: @YES}];
    BOOL anyHandled = NO;
    for (id obj in raw) {
        if (![obj isKindOfClass:[NSURL class]]) continue;
        NSURL *u = (NSURL *)obj;
        if (!u.isFileURL || u.path.length == 0) continue;
        if (carafe_on_open_file_path(u.path.UTF8String ?: "", NULL)) {
            anyHandled = YES;
        }
    }
    if (anyHandled) {
        [g_active_window makeKeyAndOrderFront:nil];
        [NSApp activateIgnoringOtherApps:YES];
        carafe_platform_schedule_redraw();
    }
    return anyHandled;
}

@end

// ============================================================================
// Native macOS Application Delegate (Finder "Open With", Dock Drop, Menu Bar)
// ============================================================================

@interface CarafeAppDelegate : NSObject <NSApplicationDelegate> {
    NSMutableArray<NSString *> *_pendingOpenPaths;
    BOOL _ready;
}
- (void)markReadyAndFlush;
@end

@implementation CarafeAppDelegate

- (instancetype)init {
    self = [super init];
    if (self) {
        _pendingOpenPaths = [[NSMutableArray alloc] init];
        _ready = NO;
    }
    return self;
}

- (void)deliverOpenPath:(NSString *)path {
    if (path.length == 0) return;
    if (!_ready) {
        [_pendingOpenPaths addObject:path];
        return;
    }
    if (carafe_on_open_file_path(path.UTF8String ?: "", NULL)) {
        [g_active_window makeKeyAndOrderFront:nil];
        [NSApp activateIgnoringOtherApps:YES];
        carafe_platform_schedule_redraw();
    }
}

- (void)markReadyAndFlush {
    _ready = YES;
    if (_pendingOpenPaths.count == 0) return;
    NSArray<NSString *> *paths = [_pendingOpenPaths copy];
    [_pendingOpenPaths removeAllObjects];
    for (NSString *p in paths) {
        [self deliverOpenPath:p];
    }
}

- (void)application:(NSApplication *)application openURLs:(NSArray<NSURL *> *)urls {
    (void)application;
    for (NSURL *u in urls) {
        if (u.isFileURL && u.path.length > 0) {
            [self deliverOpenPath:u.path];
        }
    }
}

- (BOOL)applicationShouldHandleReopen:(NSApplication *)sender hasVisibleWindows:(BOOL)flag {
    (void)sender;
    if (!flag && g_active_window) {
        [g_active_window makeKeyAndOrderFront:nil];
        [NSApp activateIgnoringOtherApps:YES];
    }
    return YES;
}

- (void)carafeMenuNew:(id)sender {
    (void)sender;
    if (g_active_window) [g_active_window makeKeyAndOrderFront:nil];
    carafe_key_down("n", 0, 1, NULL);
    carafe_platform_schedule_redraw();
}

- (void)carafeMenuOpen:(id)sender {
    (void)sender;
    if (g_active_window) [g_active_window makeKeyAndOrderFront:nil];
    carafe_key_down("o", 0, 1, NULL);
    carafe_platform_schedule_redraw();
}

- (void)carafeMenuOpenFolder:(id)sender {
    (void)sender;
    if (g_active_window) [g_active_window makeKeyAndOrderFront:nil];
    carafe_key_down("o", 1, 1, NULL);
    carafe_platform_schedule_redraw();
}

- (void)carafeMenuSave:(id)sender {
    (void)sender;
    if (NSApp.keyWindow && NSApp.keyWindow != g_active_window) return;
    carafe_key_down("s", 0, 1, NULL);
    carafe_platform_schedule_redraw();
}

- (void)carafeMenuSaveAs:(id)sender {
    (void)sender;
    if (NSApp.keyWindow && NSApp.keyWindow != g_active_window) return;
    carafe_key_down("s", 1, 1, NULL);
    carafe_platform_schedule_redraw();
}

- (void)carafeMenuClose:(id)sender {
    NSWindow *kw = NSApp.keyWindow;
    if (kw && kw != g_active_window) {
        [kw performClose:sender];
        return;
    }
    carafe_key_down("w", 0, 1, NULL);
    carafe_platform_schedule_redraw();
}

- (void)carafeMenuFind:(id)sender {
    (void)sender;
    if (NSApp.keyWindow && NSApp.keyWindow != g_active_window) return;
    carafe_key_down("f", 0, 1, NULL);
    carafe_platform_schedule_redraw();
}

- (void)carafeMenuSettings:(id)sender {
    (void)sender;
    if (g_active_window) [g_active_window makeKeyAndOrderFront:nil];
    carafe_key_down(",", 0, 1, NULL);
    carafe_platform_schedule_redraw();
}

- (void)carafeCustomMenuAction:(id)sender {
    NSMenuItem *item = [sender isKindOfClass:[NSMenuItem class]] ? (NSMenuItem *)sender : nil;
    if (!item) return;
    if (g_active_window) [g_active_window makeKeyAndOrderFront:nil];
    carafe_on_menu_action((int32_t)item.tag, NULL);
    carafe_platform_schedule_redraw();
}

@end

static NSEventModifierFlags carafe_mod_mask_to_ns(int32_t modMask) {
    NSEventModifierFlags f = 0;
    if (modMask & 1) f |= NSEventModifierFlagOption;
    if (modMask & 2) f |= NSEventModifierFlagControl;
    if (modMask & 4) f |= NSEventModifierFlagCommand;
    if (modMask & 8) f |= NSEventModifierFlagShift;
    return f;
}

static void carafe_insert_menu_item_now(NSString *menuTitle, NSString *itemTitle, NSString *keyEquiv, int32_t modMask, int32_t actionId) {
    NSMenu *mainMenu = NSApp ? NSApp.mainMenu : nil;
    if (!mainMenu || menuTitle.length == 0 || itemTitle.length == 0) return;
    if (!g_menu_last_was_update) g_menu_last_was_update = [[NSMutableDictionary alloc] init];

    NSMenu *targetSub = nil;
    NSInteger winIdx = -1;
    for (NSInteger i = 0; i < mainMenu.numberOfItems; i++) {
        NSMenuItem *top = [mainMenu itemAtIndex:i];
        if ([top.title isEqualToString:menuTitle] && top.submenu) {
            targetSub = top.submenu;
            break;
        }
        if ([top.title isEqualToString:@"Window"]) {
            winIdx = i;
        }
    }
    if (!targetSub) {
        NSMenuItem *topItem = [[NSMenuItem alloc] initWithTitle:menuTitle action:nil keyEquivalent:@""];
        targetSub = [[NSMenu alloc] initWithTitle:menuTitle];
        topItem.submenu = targetSub;
        if (winIdx >= 0) [mainMenu insertItem:topItem atIndex:winIdx];
        else [mainMenu addItem:topItem];
    }

    if ([itemTitle isEqualToString:@"-"]) {
        if ([g_menu_last_was_update[menuTitle] boolValue]) return;
        if (targetSub.numberOfItems == 0) return;
        if ([targetSub itemAtIndex:targetSub.numberOfItems - 1].isSeparatorItem) return;
        [targetSub addItem:[NSMenuItem separatorItem]];
        g_menu_last_was_update[menuTitle] = @NO;
        return;
    }

    NSString *ke = keyEquiv ?: @"";
    for (NSMenuItem *existing in targetSub.itemArray) {
        if (!existing.isSeparatorItem &&
            existing.action == @selector(carafeCustomMenuAction:) &&
            [existing.title isEqualToString:itemTitle]) {
            existing.tag = (NSInteger)actionId;
            existing.target = g_app_delegate;
            existing.keyEquivalent = ke;
            existing.keyEquivalentModifierMask = (ke.length > 0 && modMask != 0) ? carafe_mod_mask_to_ns(modMask) : 0;
            g_menu_last_was_update[menuTitle] = @YES;
            return;
        }
    }

    NSMenuItem *mi = [targetSub addItemWithTitle:itemTitle
                                          action:@selector(carafeCustomMenuAction:)
                                   keyEquivalent:ke];
    mi.tag = (NSInteger)actionId;
    mi.target = g_app_delegate;
    if (ke.length > 0 && modMask != 0) {
        mi.keyEquivalentModifierMask = carafe_mod_mask_to_ns(modMask);
    }
    g_menu_last_was_update[menuTitle] = @NO;
}

void carafe_host_add_menu_item(const char *menuTitle, const char *itemTitle, const char *keyEquiv, int32_t modMask, int32_t actionId) {
    NSString *mt = (menuTitle && menuTitle[0]) ? [NSString stringWithUTF8String:menuTitle] : @"";
    NSString *it = (itemTitle && itemTitle[0]) ? [NSString stringWithUTF8String:itemTitle] : @"";
    NSString *ke = (keyEquiv && keyEquiv[0]) ? [NSString stringWithUTF8String:keyEquiv] : @"";
    if (mt.length == 0 || it.length == 0) return;
    if (NSApp && NSApp.mainMenu) {
        if ([NSThread isMainThread]) {
            carafe_insert_menu_item_now(mt, it, ke, modMask, actionId);
        } else {
            dispatch_async(dispatch_get_main_queue(), ^{
                carafe_insert_menu_item_now(mt, it, ke, modMask, actionId);
            });
        }
    } else {
        if (!g_pending_menu_items) g_pending_menu_items = [[NSMutableArray alloc] init];
        if (!g_pending_last_was_update) g_pending_last_was_update = [[NSMutableDictionary alloc] init];
        if ([it isEqualToString:@"-"]) {
            if ([g_pending_last_was_update[mt] boolValue]) return;
            NSString *lastForMenu = nil;
            for (NSDictionary *d in g_pending_menu_items) {
                if ([d[@"menu"] isEqualToString:mt]) lastForMenu = d[@"item"];
            }
            if (!lastForMenu || [lastForMenu isEqualToString:@"-"]) return;
            [g_pending_menu_items addObject:@{
                @"menu": mt,
                @"item": it,
                @"key": ke,
                @"mods": @(modMask),
                @"id": @(actionId),
            }];
            g_pending_last_was_update[mt] = @NO;
            return;
        }
        NSDictionary *entry = @{
            @"menu": mt,
            @"item": it,
            @"key": ke,
            @"mods": @(modMask),
            @"id": @(actionId),
        };
        for (NSUInteger i = 0; i < g_pending_menu_items.count; i++) {
            NSDictionary *d = g_pending_menu_items[i];
            if ([d[@"menu"] isEqualToString:mt] && [d[@"item"] isEqualToString:it]) {
                g_pending_menu_items[i] = entry;
                g_pending_last_was_update[mt] = @YES;
                return;
            }
        }
        [g_pending_menu_items addObject:entry];
        g_pending_last_was_update[mt] = @NO;
    }
}

static void carafe_setup_main_menu(CarafeAppDelegate *delegate, NSString *appName) {
    NSMenu *mainMenu = [[NSMenu alloc] initWithTitle:@""];

    // App Menu
    NSMenuItem *appMenuItem = [[NSMenuItem alloc] initWithTitle:appName action:nil keyEquivalent:@""];
    NSMenu *appMenu = [[NSMenu alloc] initWithTitle:appName];
    [appMenu addItemWithTitle:[NSString stringWithFormat:@"About %@", appName]
                       action:@selector(orderFrontStandardAboutPanel:)
                keyEquivalent:@""];
    [appMenu addItem:[NSMenuItem separatorItem]];
    NSMenuItem *settingsItem = [appMenu addItemWithTitle:@"Settings…"
                                                  action:@selector(carafeMenuSettings:)
                                           keyEquivalent:@","];
    settingsItem.target = delegate;
    [appMenu addItem:[NSMenuItem separatorItem]];
    [appMenu addItemWithTitle:[NSString stringWithFormat:@"Hide %@", appName]
                       action:@selector(hide:)
                keyEquivalent:@"h"];
    NSMenuItem *hideOthers = [appMenu addItemWithTitle:@"Hide Others"
                                                action:@selector(hideOtherApplications:)
                                         keyEquivalent:@"h"];
    hideOthers.keyEquivalentModifierMask = NSEventModifierFlagOption | NSEventModifierFlagCommand;
    [appMenu addItemWithTitle:@"Show All" action:@selector(unhideAllApplications:) keyEquivalent:@""];
    [appMenu addItem:[NSMenuItem separatorItem]];
    [appMenu addItemWithTitle:[NSString stringWithFormat:@"Quit %@", appName]
                       action:@selector(terminate:)
                keyEquivalent:@"q"];
    appMenuItem.submenu = appMenu;
    [mainMenu addItem:appMenuItem];

    // File Menu
    NSMenuItem *fileMenuItem = [[NSMenuItem alloc] initWithTitle:@"File" action:nil keyEquivalent:@""];
    NSMenu *fileMenu = [[NSMenu alloc] initWithTitle:@"File"];
    NSMenuItem *newItem = [fileMenu addItemWithTitle:@"New Tab" action:@selector(carafeMenuNew:) keyEquivalent:@"n"];
    newItem.target = delegate;
    NSMenuItem *openItem = [fileMenu addItemWithTitle:@"Open…" action:@selector(carafeMenuOpen:) keyEquivalent:@"o"];
    openItem.target = delegate;
    NSMenuItem *openFolderItem = [fileMenu addItemWithTitle:@"Open Folder…" action:@selector(carafeMenuOpenFolder:) keyEquivalent:@"O"];
    openFolderItem.keyEquivalentModifierMask = NSEventModifierFlagCommand | NSEventModifierFlagShift;
    openFolderItem.target = delegate;
    [fileMenu addItem:[NSMenuItem separatorItem]];
    NSMenuItem *saveItem = [fileMenu addItemWithTitle:@"Save" action:@selector(carafeMenuSave:) keyEquivalent:@"s"];
    saveItem.target = delegate;
    NSMenuItem *saveAsItem = [fileMenu addItemWithTitle:@"Save As…" action:@selector(carafeMenuSaveAs:) keyEquivalent:@"S"];
    saveAsItem.keyEquivalentModifierMask = NSEventModifierFlagCommand | NSEventModifierFlagShift;
    saveAsItem.target = delegate;
    [fileMenu addItem:[NSMenuItem separatorItem]];
    NSMenuItem *closeItem = [fileMenu addItemWithTitle:@"Close Tab" action:@selector(carafeMenuClose:) keyEquivalent:@"w"];
    closeItem.target = delegate;
    fileMenuItem.submenu = fileMenu;
    [mainMenu addItem:fileMenuItem];

    // Edit Menu (targets nil = first responder so NSOpenPanel/NSSavePanel text fields keep native shortcuts)
    NSMenuItem *editMenuItem = [[NSMenuItem alloc] initWithTitle:@"Edit" action:nil keyEquivalent:@""];
    NSMenu *editMenu = [[NSMenu alloc] initWithTitle:@"Edit"];
    [editMenu addItemWithTitle:@"Undo" action:@selector(undo:) keyEquivalent:@"z"];
    NSMenuItem *redoItem = [editMenu addItemWithTitle:@"Redo" action:@selector(redo:) keyEquivalent:@"Z"];
    redoItem.keyEquivalentModifierMask = NSEventModifierFlagCommand | NSEventModifierFlagShift;
    [editMenu addItem:[NSMenuItem separatorItem]];
    [editMenu addItemWithTitle:@"Cut" action:@selector(cut:) keyEquivalent:@"x"];
    [editMenu addItemWithTitle:@"Copy" action:@selector(copy:) keyEquivalent:@"c"];
    [editMenu addItemWithTitle:@"Paste" action:@selector(paste:) keyEquivalent:@"v"];
    [editMenu addItemWithTitle:@"Select All" action:@selector(selectAll:) keyEquivalent:@"a"];
    [editMenu addItem:[NSMenuItem separatorItem]];
    NSMenuItem *findItem = [editMenu addItemWithTitle:@"Find…" action:@selector(carafeMenuFind:) keyEquivalent:@"f"];
    findItem.target = delegate;
    editMenuItem.submenu = editMenu;
    [mainMenu addItem:editMenuItem];

    // Window Menu
    NSMenuItem *winMenuItem = [[NSMenuItem alloc] initWithTitle:@"Window" action:nil keyEquivalent:@""];
    NSMenu *winMenu = [[NSMenu alloc] initWithTitle:@"Window"];
    [winMenu addItemWithTitle:@"Minimize" action:@selector(performMiniaturize:) keyEquivalent:@"m"];
    [winMenu addItemWithTitle:@"Zoom" action:@selector(performZoom:) keyEquivalent:@""];
    [winMenu addItem:[NSMenuItem separatorItem]];
    NSMenuItem *fsItem = [winMenu addItemWithTitle:@"Enter Full Screen" action:@selector(toggleFullScreen:) keyEquivalent:@"f"];
    fsItem.keyEquivalentModifierMask = NSEventModifierFlagControl | NSEventModifierFlagCommand;
    winMenuItem.submenu = winMenu;
    [mainMenu addItem:winMenuItem];

    [NSApp setMainMenu:mainMenu];
    [NSApp setWindowsMenu:winMenu];

    if (g_pending_menu_items.count > 0) {
        NSArray<NSDictionary *> *items = [g_pending_menu_items copy];
        [g_pending_menu_items removeAllObjects];
        [g_pending_last_was_update removeAllObjects];
        for (NSDictionary *d in items) {
            carafe_insert_menu_item_now(d[@"menu"], d[@"item"], d[@"key"], [d[@"mods"] intValue], [d[@"id"] intValue]);
        }
    }
}

// ============================================================================
// Main Entry Point (Interactive AppKit Window OR `--smoke` / Metal `--shot`)
// ============================================================================

int main(int argc, char **argv) {
    __sidra_carafe_boot();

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

    @autoreleasepool {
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
            fprintf(stderr, "carafe --smoke: PASS (CoreText + M2 ABI + 0%%-idle + click redraw, ops=%d)\n", g_op_count);
            return 0;
        }

        if (shotPath) {
            for (int c = 0; c < nClicks; c++) {
                carafe_pointer_move(clicksX[c], clicksY[c], NULL);
                carafe_pointer_down(clicksX[c], clicksY[c], NULL);
                carafe_pointer_up(clicksX[c], clicksY[c], NULL);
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
        NSString *iconFile = [NSBundle.mainBundle objectForInfoDictionaryKey:@"CFBundleIconFile"];
        if ([iconFile isKindOfClass:[NSString class]] && iconFile.length > 0) {
            NSString *iconBase = [iconFile hasSuffix:@".icns"] ? [iconFile stringByDeletingPathExtension] : iconFile;
            NSString *iconPath = [NSBundle.mainBundle pathForResource:iconBase ofType:@"icns"]
                ?: [NSBundle.mainBundle pathForResource:iconFile ofType:nil];
            if (iconPath.length > 0) {
                NSImage *appIcon = [[NSImage alloc] initWithContentsOfFile:iconPath];
                if (appIcon) [NSApp setApplicationIconImage:appIcon];
            }
        }
        NSString *bundleName = [NSBundle.mainBundle objectForInfoDictionaryKey:@"CFBundleName"] ?: @"Carafe";
        CarafeAppDelegate *appDelegate = [[CarafeAppDelegate alloc] init];
        g_app_delegate = appDelegate;
        [NSApp setDelegate:appDelegate];
        carafe_setup_main_menu(appDelegate, bundleName);

        NSRect rect = NSMakeRect(120, 120, winW, winH);
        NSWindow *win = [[NSWindow alloc]
            initWithContentRect:rect
                      styleMask:(NSWindowStyleMaskTitled | NSWindowStyleMaskClosable |
                                 NSWindowStyleMaskMiniaturizable | NSWindowStyleMaskResizable |
                                 NSWindowStyleMaskFullSizeContentView)
                        backing:NSBackingStoreBuffered
                          defer:NO];
        [win setTitle:bundleName];
        [win setTitlebarAppearsTransparent:YES];
        [win setTitleVisibility:NSWindowTitleHidden];
        [win setTitlebarSeparatorStyle:NSTitlebarSeparatorStyleNone];
        [win setMovableByWindowBackground:NO];
        NSToolbar *tb = [[NSToolbar alloc] initWithIdentifier:@"CarafeImmersiveTitlebar"];
        tb.showsBaselineSeparator = NO;
        tb.displayMode = NSToolbarDisplayModeIconOnly;
        win.toolbar = tb;
        win.toolbarStyle = NSWindowToolbarStyleUnified;
        for (NSString *name in @[NSApplicationDidBecomeActiveNotification, NSApplicationDidResignActiveNotification]) {
            [NSNotificationCenter.defaultCenter addObserverForName:name object:NSApp queue:NSOperationQueue.mainQueue
                usingBlock:^(NSNotification *note) {
                    carafe_on_lifecycle([note.name isEqual:NSApplicationDidBecomeActiveNotification], NULL);
                    carafe_platform_schedule_redraw();
                }];
        }
        [win setAcceptsMouseMovedEvents:YES];

        CarafeMetalView *view = [[CarafeMetalView alloc] initWithFrame:NSMakeRect(0, 0, winW, winH)];
        g_active_view = view;
        g_active_window = win;
        [win setDelegate:view];
        [win setContentView:view];
        [win makeFirstResponder:view];
        [view syncWindowChrome];
        [win makeKeyAndOrderFront:nil];
        carafe_apply_custom_window_controls(win);
        [NSApp activateIgnoringOtherApps:YES];

        [view syncWindowChrome];
        [view syncLayerMetrics];
        [appDelegate markReadyAndFlush];
        [view redrawIfDirty:YES syncTransaction:NO];
        [NSApp run];
    }
    return 0;
}
