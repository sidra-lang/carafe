// Carafe Native iOS UIKit Shell (`host/apple/carafe_ios.m`)
//
// Thin UIKit host (`UIApplicationDelegate`, `CAMetalLayer`, `<UITextInput>` CJK IME,
// Safe Area insets, keyboard overlap height, `PHPickerViewController` + `UIDocumentPickerViewController`,
// dark mode, lifecycle events, edge-swipe forwarding, `UIPasteboard`, `UIApplication.openURL`) sharing
// 100% of the Metal 4-primitive shader, CoreText Glyph Atlas, `OP_IMAGE`, and `NSURLSession`
// core in `carafe_apple_core.h`.

#import "carafe_apple_core.h"
#import <PhotosUI/PhotosUI.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>

@interface CarafeTextPos : UITextPosition
@property (nonatomic) NSInteger index;
+ (instancetype)pos:(NSInteger)idx;
@end
@implementation CarafeTextPos
+ (instancetype)pos:(NSInteger)idx { CarafeTextPos *p = [CarafeTextPos new]; p.index = idx; return p; }
@end

@interface CarafeTextRng : UITextRange
@property (nonatomic) NSRange range;
+ (instancetype)rng:(NSRange)r;
@end
@implementation CarafeTextRng
+ (instancetype)rng:(NSRange)r { CarafeTextRng *tr = [CarafeTextRng new]; tr.range = r; return tr; }
- (UITextPosition *)start { return [CarafeTextPos pos:(NSInteger)_range.location]; }
- (UITextPosition *)end { return [CarafeTextPos pos:(NSInteger)(_range.location + _range.length)]; }
- (BOOL)isEmpty { return _range.length == 0; }
@end

@interface CarafeIOSView : UIView <UITextInput, UIDocumentPickerDelegate, PHPickerViewControllerDelegate> {
    CarafeMetalRenderer *_renderer;
    CADisplayLink *_displayLink;
    BOOL _needsFrame;
    BOOL _presentedScrollThisStep;
    BOOL _inited;
    CGFloat _lastDpr;
    float _lastPacedHz;
    NSMutableString *_markedText;
    NSRange _markedSel;
    CGRect _imeCaretRect;
    UIReturnKeyType _returnKeyType;
    int32_t _pickReqId;
    int32_t _pickMaxBytes;
}
@property (nonatomic, weak) id<UITextInputDelegate> inputDelegate;
@property (nonatomic, readonly) id<UITextInputTokenizer> tokenizer;
@property (nonatomic, copy) NSDictionary<NSAttributedStringKey, id> *markedTextStyle;
- (void)redrawIfDirty:(BOOL)force;
- (int32_t)presentCompScrollClipX:(float)cx clipY:(float)cy clipW:(float)cw clipH:(float)ch deltaY:(float)dy thumbY:(float)ty inOverlay:(int32_t)inOv;
- (void)wakeDisplayLink;
- (void)onDisplayLink:(CADisplayLink *)link;
- (void)syncSafeAreaAndTheme;
- (void)setImeRect:(CGRect)r enterKeyHint:(NSString *)hint;
- (void)presentFilePickerReqId:(int32_t)reqId accept:(NSString *)accept multiple:(BOOL)multiple maxBytes:(int32_t)maxBytes;
@end

static CarafeIOSView *g_ios_view = nil;
static atomic_bool    g_ios_redraw_pending = ATOMIC_VAR_INIT(false);

static void carafe_platform_schedule_redraw(void) {
    if (!g_ios_view) return;
    if ([NSThread isMainThread]) {
        [g_ios_view wakeDisplayLink];
        return;
    }
    bool expected = false;
    if (!atomic_compare_exchange_strong(&g_ios_redraw_pending, &expected, true)) return;
    dispatch_async(dispatch_get_main_queue(), ^{
        atomic_store(&g_ios_redraw_pending, false);
        if (g_ios_view) [g_ios_view wakeDisplayLink];
    });
}

static int32_t carafe_platform_present_scroll(
    float clipX, float clipY, float clipW, float clipH,
    float deltaY, float thumbY, int32_t inOverlay
) {
    if (!g_ios_view) return 0;
    return [g_ios_view presentCompScrollClipX:clipX clipY:clipY clipW:clipW clipH:clipH
                                       deltaY:deltaY thumbY:thumbY inOverlay:inOverlay];
}

int32_t carafe_host_reduced_motion(void) {
    return UIAccessibilityIsReduceMotionEnabled() ? 1 : 0;
}

void carafe_host_set_cursor(const char *cursor) { (void)cursor; }

void carafe_host_focus_ime(int32_t inputId, const char *text, float x, float y, float w, float h, const char *enterKeyHint) {
    (void)inputId; (void)text;
    if (!g_ios_view) return;
    NSString *hint = enterKeyHint ? [NSString stringWithUTF8String:enterKeyHint] : @"";
    [g_ios_view setImeRect:CGRectMake(x, y, w, h) enterKeyHint:hint];
    if (![g_ios_view isFirstResponder]) [g_ios_view becomeFirstResponder];
    else [g_ios_view reloadInputViews];
}

void carafe_host_blur_ime(void) {
    if (g_ios_view) [g_ios_view resignFirstResponder];
}

void carafe_host_clipboard_write_rich(const char *plain, const char *html) {
    NSMutableDictionary *d = [NSMutableDictionary dictionary];
    d[@"public.utf8-plain-text"] = plain ? [NSString stringWithUTF8String:plain] : @"";
    if (html && html[0]) d[@"public.html"] = [NSString stringWithUTF8String:html];
    UIPasteboard.generalPasteboard.items = @[d];
}
void carafe_host_clipboard_write(const char *text) { UIPasteboard.generalPasteboard.string = text ? [NSString stringWithUTF8String:text] : @""; }

void carafe_host_clipboard_read(void) {
    NSString *s = UIPasteboard.generalPasteboard.string ?: @"";
    carafe_on_clipboard(s.UTF8String ?: "", NULL);
    carafe_platform_schedule_redraw();
}

void carafe_host_open_url(const char *url) {
    if (!url || url[0] == '\0') return;
    NSURL *u = [NSURL URLWithString:[NSString stringWithUTF8String:url]];
    if (u) [[UIApplication sharedApplication] openURL:u options:@{} completionHandler:nil];
}

void carafe_host_pick_files(int32_t reqId, const char *accept, int32_t multiple, int32_t maxBytes) {
    if (!g_ios_view) return;
    NSString *acc = accept ? [NSString stringWithUTF8String:accept] : @"";
    dispatch_async(dispatch_get_main_queue(), ^{
        [g_ios_view presentFilePickerReqId:reqId accept:acc multiple:(multiple != 0) maxBytes:maxBytes];
    });
}

void carafe_host_set_file_drop(int32_t enabled, int32_t maxBytes) {
    (void)enabled; (void)maxBytes;
}

@implementation CarafeIOSView

+ (Class)layerClass { return [CAMetalLayer class]; }

- (instancetype)initWithFrame:(CGRect)frame {
    self = [super initWithFrame:frame];
    if (!self) return nil;
    CAMetalLayer *ml = (CAMetalLayer *)self.layer;
    id<MTLDevice> dev = MTLCreateSystemDefaultDevice();
    ml.device = dev;
    ml.pixelFormat = MTLPixelFormatBGRA8Unorm;
    ml.framebufferOnly = YES;
    if (dev) _renderer = [[CarafeMetalRenderer alloc] initWithDevice:dev];
    _inited = NO;
    _lastPacedHz = -1.0f;
    _markedText = [[NSMutableString alloc] init];
    _markedSel = NSMakeRange(0, 0);
    _imeCaretRect = CGRectMake(0, 0, 2, 20);
    _returnKeyType = UIReturnKeyDefault;
    _tokenizer = [[UITextInputStringTokenizer alloc] initWithTextInput:self];

    NSNotificationCenter *nc = [NSNotificationCenter defaultCenter];
    [nc addObserver:self selector:@selector(onKeyboardFrameChange:) name:UIKeyboardWillChangeFrameNotification object:nil];
    [nc addObserver:self selector:@selector(onKeyboardWillHide:) name:UIKeyboardWillHideNotification object:nil];
    return self;
}

- (void)dealloc {
    [[NSNotificationCenter defaultCenter] removeObserver:self];
    if (_displayLink) {
        [_displayLink invalidate];
        _displayLink = nil;
    }
}

- (void)willMoveToWindow:(UIWindow *)newWindow {
    if (!newWindow && _displayLink) {
        [_displayLink invalidate];
        _displayLink = nil;
    }
    [super willMoveToWindow:newWindow];
}

- (void)didMoveToWindow {
    [super didMoveToWindow];
    if (self.window && !_displayLink) {
        _displayLink = [CADisplayLink displayLinkWithTarget:self selector:@selector(onDisplayLink:)];
        _displayLink.preferredFrameRateRange = CAFrameRateRangeMake(80.0f, 120.0f, 120.0f);
        _lastPacedHz = 0.0f;
        _displayLink.paused = !_needsFrame;
        [_displayLink addToRunLoop:[NSRunLoop mainRunLoop] forMode:NSRunLoopCommonModes];
    }
    [self syncSafeAreaAndTheme];
}

- (void)syncSafeAreaAndTheme {
    if (!_inited) return;
    UIEdgeInsets sa = self.safeAreaInsets;
    carafe_set_safe_area((double)sa.top, (double)sa.right, (double)sa.bottom, (double)sa.left, NULL);
    uint8_t isDark = (self.traitCollection.userInterfaceStyle == UIUserInterfaceStyleDark) ? 1 : 0;
    carafe_set_system_dark(isDark, NULL);
    carafe_platform_schedule_redraw();
}

- (void)safeAreaInsetsDidChange {
    [super safeAreaInsetsDidChange];
    [self syncSafeAreaAndTheme];
}

- (void)traitCollectionDidChange:(UITraitCollection *)previousTraitCollection {
    [super traitCollectionDidChange:previousTraitCollection];
    if (previousTraitCollection.userInterfaceStyle != self.traitCollection.userInterfaceStyle) {
        [self syncSafeAreaAndTheme];
    }
}

- (void)onKeyboardFrameChange:(NSNotification *)note {
    if (!_inited) return;
    NSValue *endVal = note.userInfo[UIKeyboardFrameEndUserInfoKey];
    if (!endVal) return;
    CGRect endScreen = endVal.CGRectValue;
    CGRect endLocal = [self convertRect:endScreen fromView:nil];
    CGRect inter = CGRectIntersection(self.bounds, endLocal);
    CGFloat kbH = CGRectIsNull(inter) ? 0.0 : inter.size.height;
    carafe_set_keyboard_height((double)kbH, NULL);
    carafe_platform_schedule_redraw();
}

- (void)onKeyboardWillHide:(NSNotification *)note {
    (void)note;
    if (!_inited) return;
    carafe_set_keyboard_height(0.0, NULL);
    carafe_platform_schedule_redraw();
}

- (void)setImeRect:(CGRect)r enterKeyHint:(NSString *)hint {
    _imeCaretRect = r;
    if ([hint isEqualToString:@"send"]) _returnKeyType = UIReturnKeySend;
    else if ([hint isEqualToString:@"search"]) _returnKeyType = UIReturnKeySearch;
    else if ([hint isEqualToString:@"done"]) _returnKeyType = UIReturnKeyDone;
    else if ([hint isEqualToString:@"go"]) _returnKeyType = UIReturnKeyGo;
    else if ([hint isEqualToString:@"next"]) _returnKeyType = UIReturnKeyNext;
    else _returnKeyType = UIReturnKeyDefault;
}

- (UIReturnKeyType)returnKeyType { return _returnKeyType; }

- (UIViewController *)topPresentingVC {
    UIViewController *root = self.window.rootViewController;
    while (root.presentedViewController) root = root.presentedViewController;
    return root;
}

- (void)deliverPickedFileURL:(NSURL *)url data:(NSData *)d name:(NSString *)name mime:(NSString *)mime reqId:(int32_t)reqId maxBytes:(int32_t)maxBytes {
    NSString *nm = name.length > 0 ? name : @"file";
    NSString *mt = mime.length > 0 ? mime : @"application/octet-stream";
    unsigned long long fsize = 0;
    BOOL hasFile = NO;
    if (url && url.isFileURL) {
        NSDictionary *attrs = [[NSFileManager defaultManager] attributesOfItemAtPath:url.path error:nil];
        if (attrs && attrs[NSFileSize]) {
            fsize = [attrs[NSFileSize] unsignedLongLongValue];
            hasFile = YES;
        }
    }
    if (!hasFile && d) {
        fsize = (unsigned long long)d.length;
        hasFile = YES;
    }
    int32_t sz = (fsize > (unsigned long long)INT32_MAX) ? INT32_MAX : (int32_t)fsize;
    NSString *err = !hasFile ? @"read failed" : (fsize > (unsigned long long)maxBytes ? @"file exceeds size limit" : @"");
    NSString *tmpPath = nil;
    int32_t hid = 0;
    if (err.length == 0) {
        NSString *tmpName = [NSString stringWithFormat:@"carafe_pick_%@.bin", [[NSUUID UUID] UUIDString]];
        tmpPath = [NSTemporaryDirectory() stringByAppendingPathComponent:tmpName];
        BOOL copied = NO;
        if (url && url.isFileURL) {
            copied = [[NSFileManager defaultManager] copyItemAtURL:url toURL:[NSURL fileURLWithPath:tmpPath] error:nil];
        }
        if (!copied && d) {
            copied = [d writeToFile:tmpPath atomically:YES];
        }
        if (copied) {
            hid = carafe_register_file_handle_path(tmpPath);
        } else {
            tmpPath = nil;
        }
    }
    void (^send)(void) = ^{
        if ((err.length > 0 || hid > 0) && carafe_on_file_handle("pick", reqId, hid, nm.UTF8String ?: "", mt.UTF8String ?: "", sz, err.UTF8String ?: "", NULL)) {
            carafe_platform_schedule_redraw();
            return;
        }
        NSData *raw = d ?: (tmpPath ? [NSData dataWithContentsOfFile:tmpPath] : (url ? [NSData dataWithContentsOfURL:url] : nil));
        if (hid > 0) carafe_host_file_close(hid);
        NSString *b64 = (err.length == 0 && raw) ? [raw base64EncodedStringWithOptions:0] : @"";
        carafe_on_file_picked(reqId, nm.UTF8String ?: "", mt.UTF8String ?: "", sz, b64.UTF8String ?: "", err.UTF8String ?: "", NULL);
        carafe_platform_schedule_redraw();
    };
    if ([NSThread isMainThread]) send();
    else dispatch_async(dispatch_get_main_queue(), send);
}

- (void)presentPhotoPickerFilter:(PHPickerFilter *)filter multiple:(BOOL)multiple {
    PHPickerConfiguration *cfg = [[PHPickerConfiguration alloc] init];
    cfg.selectionLimit = multiple ? 0 : 1;
    cfg.preferredAssetRepresentationMode = PHPickerConfigurationAssetRepresentationModeCompatible;
    if (filter) cfg.filter = filter;
    PHPickerViewController *picker = [[PHPickerViewController alloc] initWithConfiguration:cfg];
    picker.delegate = self;
    [[self topPresentingVC] presentViewController:picker animated:YES completion:nil];
}

- (void)presentDocumentPickerAccept:(NSString *)accept multiple:(BOOL)multiple {
    NSMutableArray<UTType *> *types = [NSMutableArray array];
    BOOL any = (accept.length == 0);
    for (NSString *raw in [accept componentsSeparatedByString:@","]) {
        NSString *t = [[raw stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]] lowercaseString];
        if (t.length == 0) continue;
        if ([t isEqualToString:@"*/*"]) { any = YES; break; }
        UTType *u = [t hasPrefix:@"."] ? [UTType typeWithFilenameExtension:[t substringFromIndex:1]]
            : ([t isEqualToString:@"image/*"] ? UTTypeImage
            : ([t isEqualToString:@"video/*"] ? UTTypeMovie
            : ([t isEqualToString:@"audio/*"] ? UTTypeAudio : [UTType typeWithMIMEType:t])));
        if (u) [types addObject:u]; else { any = YES; break; }
    }
    if (any || types.count == 0) { [types removeAllObjects]; [types addObject:UTTypeItem]; }
    UIDocumentPickerViewController *picker = [[UIDocumentPickerViewController alloc] initForOpeningContentTypes:types asCopy:YES];
    picker.delegate = self;
    picker.allowsMultipleSelection = multiple;
    [[self topPresentingVC] presentViewController:picker animated:YES completion:nil];
}

- (void)presentFilePickerReqId:(int32_t)reqId accept:(NSString *)accept multiple:(BOOL)multiple maxBytes:(int32_t)maxBytes {
    _pickReqId = reqId;
    _pickMaxBytes = maxBytes > 0 ? maxBytes : (16 * 1024 * 1024);
    NSString *trimmed = [accept stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]] ?: @"";
    BOOL wantsImg = NO, wantsVid = NO, wantsOther = NO;
    if (trimmed.length == 0 || [trimmed isEqualToString:@"*/*"]) {
        wantsImg = wantsVid = wantsOther = YES;
    } else {
        for (NSString *raw in [trimmed componentsSeparatedByString:@","]) {
            NSString *tok = [[raw stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]] lowercaseString];
            if (tok.length == 0) continue;
            if ([tok isEqualToString:@"*/*"]) wantsImg = wantsVid = wantsOther = YES;
            else if ([tok hasPrefix:@"image/"]) wantsImg = YES;
            else if ([tok hasPrefix:@"video/"]) wantsVid = YES;
            else wantsOther = YES;
        }
    }
    if ((wantsImg || wantsVid) && !wantsOther) {
        PHPickerFilter *f = (wantsImg && wantsVid)
            ? [PHPickerFilter anyFilterMatchingSubfilters:@[[PHPickerFilter imagesFilter], [PHPickerFilter videosFilter]]]
            : (wantsImg ? [PHPickerFilter imagesFilter] : [PHPickerFilter videosFilter]);
        [self presentPhotoPickerFilter:f multiple:multiple];
        return;
    }
    if (!wantsImg && !wantsVid) { [self presentDocumentPickerAccept:trimmed multiple:multiple]; return; }
    BOOL isZh = [[NSLocale preferredLanguages].firstObject hasPrefix:@"zh"];
    UIAlertController *sheet = [UIAlertController alertControllerWithTitle:nil message:nil preferredStyle:UIAlertControllerStyleActionSheet];
    __weak typeof(self) weakSelf = self;
    [sheet addAction:[UIAlertAction actionWithTitle:(isZh ? @"照片与视频" : @"Photos & Videos") style:UIAlertActionStyleDefault handler:^(UIAlertAction *a) {
        (void)a; [weakSelf presentPhotoPickerFilter:nil multiple:multiple];
    }]];
    [sheet addAction:[UIAlertAction actionWithTitle:(isZh ? @"选取文件" : @"Choose Files") style:UIAlertActionStyleDefault handler:^(UIAlertAction *a) {
        (void)a; [weakSelf presentDocumentPickerAccept:trimmed multiple:multiple];
    }]];
    [sheet addAction:[UIAlertAction actionWithTitle:(isZh ? @"取消" : @"Cancel") style:UIAlertActionStyleCancel handler:nil]];
    UIPopoverPresentationController *pop = sheet.popoverPresentationController;
    if (pop) {
        pop.sourceView = self;
        pop.sourceRect = CGRectMake(CGRectGetMidX(self.bounds), CGRectGetMaxY(self.bounds) - 64.0, 1.0, 1.0);
        pop.permittedArrowDirections = UIPopoverArrowDirectionDown;
    }
    [[self topPresentingVC] presentViewController:sheet animated:YES completion:nil];
}

- (void)picker:(PHPickerViewController *)picker didFinishPicking:(NSArray<PHPickerResult *> *)results {
    [picker dismissViewControllerAnimated:YES completion:nil];
    if (results.count == 0) { carafe_platform_schedule_redraw(); return; }
    int32_t reqId = _pickReqId, maxBytes = _pickMaxBytes;
    __weak typeof(self) weakSelf = self;
    for (PHPickerResult *res in results) {
        NSItemProvider *p = res.itemProvider;
        NSString *typeId = [p hasItemConformingToTypeIdentifier:UTTypeMovie.identifier] ? UTTypeMovie.identifier
            : ([p hasItemConformingToTypeIdentifier:UTTypeGIF.identifier] ? UTTypeGIF.identifier
            : ([p hasItemConformingToTypeIdentifier:UTTypeImage.identifier] ? UTTypeImage.identifier
            : (p.registeredTypeIdentifiers.firstObject ?: UTTypeData.identifier)));
        [p loadFileRepresentationForTypeIdentifier:typeId completionHandler:^(NSURL *url, NSError *err) {
            NSURL *effUrl = (!err && url) ? url : nil;
            NSString *ext = url.pathExtension.length > 0 ? url.pathExtension : ([UTType typeWithIdentifier:typeId].preferredFilenameExtension ?: @"bin");
            NSString *name = p.suggestedName.length > 0 ? p.suggestedName : (url.lastPathComponent ?: @"media");
            if (ext.length > 0 && ![name.pathExtension.lowercaseString isEqualToString:ext.lowercaseString]) {
                if (name.pathExtension.length > 0 && [UTType typeWithFilenameExtension:name.pathExtension])
                    name = [name.stringByDeletingPathExtension stringByAppendingPathExtension:ext];
                else
                    name = [name stringByAppendingPathExtension:ext];
            }
            UTType *ut = [UTType typeWithFilenameExtension:name.pathExtension] ?: [UTType typeWithIdentifier:typeId];
            [weakSelf deliverPickedFileURL:effUrl data:nil name:name mime:(ut.preferredMIMEType ?: @"application/octet-stream") reqId:reqId maxBytes:maxBytes];
        }];
    }
}

- (void)documentPicker:(UIDocumentPickerViewController *)controller didPickDocumentsAtURLs:(NSArray<NSURL *> *)urls {
    (void)controller;
    for (NSURL *u in urls) {
        NSString *name = u.lastPathComponent ?: @"file";
        UTType *ut = [UTType typeWithFilenameExtension:u.pathExtension ?: @""];
        NSString *mime = ut.preferredMIMEType ?: @"application/octet-stream";
        [self deliverPickedFileURL:u data:nil name:name mime:mime reqId:_pickReqId maxBytes:_pickMaxBytes];
    }
}

- (void)documentPickerWasCancelled:(UIDocumentPickerViewController *)controller {
    (void)controller;
    carafe_platform_schedule_redraw();
}

- (void)wakeDisplayLink {
    _needsFrame = YES;
    if (_displayLink) {
        carafe_update_display_link_rate(_displayLink, &_lastPacedHz);
        if (_displayLink.paused) _displayLink.paused = NO;
    } else {
        bool expected = false;
        if (atomic_compare_exchange_strong(&g_ios_redraw_pending, &expected, true)) {
            dispatch_async(dispatch_get_main_queue(), ^{
                atomic_store(&g_ios_redraw_pending, false);
                [self redrawIfDirty:NO];
            });
        }
    }
}

- (void)onDisplayLink:(CADisplayLink *)link {
    _needsFrame = NO;
    [self redrawIfDirty:NO];
    if (_needsFrame) carafe_update_display_link_rate(link, &_lastPacedHz);
    else link.paused = YES;
}

- (BOOL)canBecomeFirstResponder { return YES; }

- (void)layoutSubviews {
    [super layoutSubviews];
    [self redrawIfDirty:YES];
    [self syncSafeAreaAndTheme];
}

- (int32_t)presentCompScrollClipX:(float)cx clipY:(float)cy clipW:(float)cw clipH:(float)ch
                           deltaY:(float)dy thumbY:(float)ty inOverlay:(int32_t)inOv {
    CGFloat dpr = self.window.screen.scale > 0 ? self.window.screen.scale : [UIScreen mainScreen].scale;
    if (dpr < 1.0) dpr = 2.0;
    return carafe_metal_present_scroll(_renderer, (CAMetalLayer *)self.layer, self.bounds.size, dpr, &_lastDpr,
                                       &_presentedScrollThisStep, cx, cy, cw, ch, dy, ty, inOv);
}

- (void)redrawIfDirty:(BOOL)force {
    CGSize sz = self.bounds.size;
    if (sz.width <= 0 || sz.height <= 0) return;
    CGFloat dpr = self.window.screen.scale > 0 ? self.window.screen.scale : [UIScreen mainScreen].scale;
    if (dpr < 1.0) dpr = 2.0;

    if (!_inited) {
        _inited = YES;
        carafe_init((double)sz.width, (double)sz.height, NULL);
        [self syncSafeAreaAndTheme];
    }

    BOOL dprChanged = (fabs(dpr - _lastDpr) > 0.01);
    _presentedScrollThisStep = NO;
    uint8_t changed = carafe_step_frame((double)sz.width, (double)sz.height, NULL);
    if (_presentedScrollThisStep) return;
    if (!changed && !force && !dprChanged) return;
    if (!_renderer) return;

    id<CAMetalDrawable> drawable = carafe_metal_next_drawable((CAMetalLayer *)self.layer, sz, dpr, &_lastDpr);
    if (!drawable) return;
    [_renderer renderIntoTexture:drawable.texture drawable:drawable logicalW:(float)sz.width logicalH:(float)sz.height dpr:(float)dpr];
}

- (void)touchesBegan:(NSSet<UITouch *> *)touches withEvent:(UIEvent *)event {
    (void)event;
    UITouch *t = [touches anyObject];
    if (!t) return;
    CGPoint p = [t locationInView:self];
    carafe_touch_start((double)p.x, (double)p.y, NULL);
    carafe_platform_schedule_redraw();
}

- (void)touchesMoved:(NSSet<UITouch *> *)touches withEvent:(UIEvent *)event {
    (void)event;
    UITouch *t = [touches anyObject];
    if (!t) return;
    CGPoint p = [t locationInView:self];
    carafe_touch_move((double)p.x, (double)p.y, NULL);
    carafe_platform_schedule_redraw();
}

- (void)touchesEnded:(NSSet<UITouch *> *)touches withEvent:(UIEvent *)event {
    (void)event;
    UITouch *t = [touches anyObject];
    if (!t) return;
    CGPoint p = [t locationInView:self];
    carafe_touch_end((double)p.x, (double)p.y, NULL);
    carafe_platform_schedule_redraw();
}

- (void)touchesCancelled:(NSSet<UITouch *> *)touches withEvent:(UIEvent *)event {
    (void)touches; (void)event;
    carafe_touch_cancel(NULL);
    carafe_platform_schedule_redraw();
}

// UITextInput + UIKeyInput for iOS CJK marked-text IME & system keyboards
- (BOOL)hasText { return YES; }

- (void)insertText:(NSString *)text {
    if (_markedText.length > 0) {
        [_markedText setString:@""];
        _markedSel = NSMakeRange(0, 0);
        carafe_ime_preedit("", NULL);
    }
    if ([text isEqualToString:@"\n"]) {
        carafe_key_down("Enter", 0, 0, NULL);
    } else if (text.length > 0) {
        carafe_ime_commit(text.UTF8String ?: "", NULL);
    }
    [self redrawIfDirty:NO];
}

- (void)deleteBackward {
    if (_markedText.length > 0) {
        [_markedText deleteCharactersInRange:NSMakeRange(_markedText.length - 1, 1)];
        carafe_ime_preedit(_markedText.UTF8String ?: "", NULL);
    } else {
        carafe_key_down("Backspace", 0, 0, NULL);
    }
    [self redrawIfDirty:NO];
}

- (UITextRange *)markedTextRange {
    return _markedText.length > 0 ? [CarafeTextRng rng:NSMakeRange(0, _markedText.length)] : nil;
}
- (void)setMarkedText:(NSString *)markedText selectedRange:(NSRange)selectedRange {
    [_markedText setString:(markedText ?: @"")];
    _markedSel = selectedRange;
    carafe_ime_preedit(_markedText.UTF8String ?: "", NULL);
    carafe_platform_schedule_redraw();
}
- (void)unmarkText {
    if (_markedText.length > 0) {
        NSString *committed = [_markedText copy];
        [_markedText setString:@""];
        _markedSel = NSMakeRange(0, 0);
        carafe_ime_preedit("", NULL);
        carafe_ime_commit(committed.UTF8String ?: "", NULL);
        carafe_platform_schedule_redraw();
    }
}
- (NSString *)textInRange:(UITextRange *)range {
    NSRange r = ((CarafeTextRng *)range).range;
    if (r.location + r.length <= _markedText.length) return [_markedText substringWithRange:r];
    return @"";
}
- (void)replaceRange:(UITextRange *)range withText:(NSString *)text { (void)range; [self insertText:text]; }
- (UITextRange *)selectedTextRange { return [CarafeTextRng rng:_markedSel]; }
- (void)setSelectedTextRange:(UITextRange *)selectedTextRange { _markedSel = ((CarafeTextRng *)selectedTextRange).range; }
- (UITextPosition *)beginningOfDocument { return [CarafeTextPos pos:0]; }
- (UITextPosition *)endOfDocument { return [CarafeTextPos pos:(NSInteger)_markedText.length]; }
- (UITextRange *)textRangeFromPosition:(UITextPosition *)from toPosition:(UITextPosition *)to {
    NSInteger a = ((CarafeTextPos *)from).index, b = ((CarafeTextPos *)to).index;
    return [CarafeTextRng rng:NSMakeRange((NSUInteger)MIN(a, b), (NSUInteger)labs(b - a))];
}
- (UITextPosition *)positionFromPosition:(UITextPosition *)pos offset:(NSInteger)offset {
    NSInteger v = ((CarafeTextPos *)pos).index + offset;
    if (v < 0 || v > (NSInteger)_markedText.length) return nil;
    return [CarafeTextPos pos:v];
}
- (UITextPosition *)positionFromPosition:(UITextPosition *)pos inDirection:(UITextLayoutDirection)dir offset:(NSInteger)off {
    return [self positionFromPosition:pos offset:(dir == UITextLayoutDirectionLeft ? -off : off)];
}
- (NSComparisonResult)comparePosition:(UITextPosition *)p1 toPosition:(UITextPosition *)p2 {
    NSInteger a = ((CarafeTextPos *)p1).index, b = ((CarafeTextPos *)p2).index;
    return a < b ? NSOrderedAscending : (a > b ? NSOrderedDescending : NSOrderedSame);
}
- (NSInteger)offsetFromPosition:(UITextPosition *)from toPosition:(UITextPosition *)to {
    return ((CarafeTextPos *)to).index - ((CarafeTextPos *)from).index;
}
- (UITextPosition *)positionWithinRange:(UITextRange *)range farthestInDirection:(UITextLayoutDirection)dir {
    return (dir == UITextLayoutDirectionLeft) ? range.start : range.end;
}
- (UITextRange *)characterRangeByExtendingPosition:(UITextPosition *)pos inDirection:(UITextLayoutDirection)dir {
    (void)dir; return [CarafeTextRng rng:NSMakeRange((NSUInteger)((CarafeTextPos *)pos).index, 0)];
}
- (NSWritingDirection)baseWritingDirectionForPosition:(UITextPosition *)pos inDirection:(UITextStorageDirection)dir {
    (void)pos; (void)dir; return NSWritingDirectionLeftToRight;
}
- (void)setBaseWritingDirection:(NSWritingDirection)writingDirection forRange:(UITextRange *)range { (void)writingDirection; (void)range; }
- (CGRect)firstRectForRange:(UITextRange *)range { (void)range; return _imeCaretRect; }
- (CGRect)caretRectForPosition:(UITextPosition *)position { (void)position; return _imeCaretRect; }
- (NSArray<UITextSelectionRect *> *)selectionRectsForRange:(UITextRange *)range { (void)range; return @[]; }
- (UITextPosition *)closestPositionToPoint:(CGPoint)point { (void)point; return self.endOfDocument; }
- (UITextPosition *)closestPositionToPoint:(CGPoint)point withinRange:(UITextRange *)range { (void)point; return range.end; }
- (UITextRange *)characterRangeAtPoint:(CGPoint)point { (void)point; return nil; }

@end

@interface CarafeSceneDelegate : UIResponder <UIWindowSceneDelegate>
@property (strong, nonatomic) UIWindow *window;
@end

@implementation CarafeSceneDelegate

- (void)scene:(UIScene *)scene willConnectToSession:(UISceneSession *)session options:(UISceneConnectionOptions *)opts {
    (void)session; (void)opts;
    if (![scene isKindOfClass:[UIWindowScene class]]) return;
    UIWindowScene *ws = (UIWindowScene *)scene;
    CGRect bounds = ws.coordinateSpace.bounds;
    self.window = [[UIWindow alloc] initWithWindowScene:ws];
    UIViewController *vc = [[UIViewController alloc] init];
    CarafeIOSView *view = [[CarafeIOSView alloc] initWithFrame:bounds];
    view.autoresizingMask = UIViewAutoresizingFlexibleWidth | UIViewAutoresizingFlexibleHeight;
    g_ios_view = view;
    vc.view = view;
    self.window.rootViewController = vc;
    [self.window makeKeyAndVisible];
    [view syncSafeAreaAndTheme];
    [view redrawIfDirty:YES];
}

- (void)sceneWillEnterForeground:(UIScene *)scene {
    (void)scene;
    carafe_on_lifecycle(1, NULL);
    carafe_platform_schedule_redraw();
}

- (void)sceneDidEnterBackground:(UIScene *)scene {
    (void)scene;
    carafe_on_lifecycle(0, NULL);
}

@end

@interface CarafeIOSAppDelegate : UIResponder <UIApplicationDelegate>
@property (strong, nonatomic) UIWindow *window;
@end

@implementation CarafeIOSAppDelegate

- (UISceneConfiguration *)application:(UIApplication *)application configurationForConnectingSceneSession:(UISceneSession *)session options:(UISceneConnectionOptions *)opts {
    (void)application; (void)opts;
    UISceneConfiguration *cfg = [[UISceneConfiguration alloc] initWithName:@"Default Configuration" sessionRole:session.role];
    cfg.delegateClass = [CarafeSceneDelegate class];
    return cfg;
}

- (BOOL)application:(UIApplication *)application didFinishLaunchingWithOptions:(NSDictionary *)launchOptions {
    (void)application; (void)launchOptions;
    return YES;
}

- (void)applicationWillEnterForeground:(UIApplication *)application {
    (void)application;
    carafe_on_lifecycle(1, NULL);
    carafe_platform_schedule_redraw();
}

- (void)applicationDidEnterBackground:(UIApplication *)application {
    (void)application;
    carafe_on_lifecycle(0, NULL);
}

@end

int main(int argc, char *argv[]) {
    int stack_anchor = 0;
    gc_init_with_stack(4 * 1024 * 1024, &stack_anchor);
    gc_enable_generational();
    __sidra_carafe_boot();
    @autoreleasepool {
        return UIApplicationMain(argc, argv, nil, NSStringFromClass([CarafeIOSAppDelegate class]));
    }
}
